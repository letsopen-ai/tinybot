import type { ApiImage } from "@tinybots/protocol";

/** The most one shown image may weigh, matching the screenshot frame cap. */
export const MAX_IMAGE_BYTES = 1024 * 1024;
export const MAX_IMAGES_PER_REPLY = 4;
export const MAX_IMAGES_PER_BOT_BYTES = 100 * 1024 * 1024;
/** Only the newest screenshots stay in memory for the model and show_image. */
export const MAX_CACHED_IMAGES_PER_RUN = 8;
/** Working images are not validated, so also cap their total in-memory size. */
export const MAX_CACHED_IMAGE_BYTES_PER_RUN = 32 * 1024 * 1024;

export type ImageMimeType = ApiImage["mimeType"];

export interface DecodedImage {
  bytes: Uint8Array;
  mimeType: ImageMimeType;
  width: number;
  height: number;
}

export type DecodeImageResult = ({ ok: true } & DecodedImage) | { ok: false; error: string };

function base64FromDataUrl(value: string): { data: string; declared: string | null } {
  const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/is.exec(value);
  if (!match) return { data: value, declared: null };
  return { data: match[2] ?? "", declared: (match[1] ?? "").toLowerCase() };
}

function decodeBase64(value: string): Uint8Array | null {
  const compact = value.replace(/\s+/g, "");
  if (!compact) return new Uint8Array();
  if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return null;
  try {
    const binary = atob(compact);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) * 0x1000000 +
      ((bytes[offset + 1] ?? 0) << 16) +
      ((bytes[offset + 2] ?? 0) << 8) +
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] ?? 0) +
      ((bytes[offset + 1] ?? 0) << 8) +
      ((bytes[offset + 2] ?? 0) << 16) +
      (bytes[offset + 3] ?? 0) * 0x1000000) >>>
    0
  );
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) + ((bytes[offset + 1] ?? 0) << 8);
}

function readU24LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) + ((bytes[offset + 1] ?? 0) << 8) + ((bytes[offset + 2] ?? 0) << 16);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let text = "";
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(bytes[offset + index] ?? 0);
  }
  return text;
}

/** Reads dimensions from the image's own bytes; no image library is needed. */
function dimensions(
  bytes: Uint8Array,
  mimeType: ImageMimeType,
): { width: number; height: number } | null {
  if (mimeType === "image/png") {
    if (bytes.length < 24 || ascii(bytes, 12, 4) !== "IHDR") return null;
    return { width: readU32BE(bytes, 16), height: readU32BE(bytes, 20) };
  }
  if (mimeType === "image/gif") {
    if (bytes.length < 10) return null;
    return { width: readU16LE(bytes, 6), height: readU16LE(bytes, 8) };
  }
  if (mimeType === "image/jpeg") {
    let offset = 2;
    while (offset + 3 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1] ?? 0;
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 1 >= bytes.length) return null;
      const length = (bytes[offset]! << 8) + bytes[offset + 1]!;
      if (length < 2 || offset + length > bytes.length) return null;
      const isStartOfFrame =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isStartOfFrame) {
        if (length < 7 || offset + 7 > bytes.length) return null;
        const height = (bytes[offset + 3]! << 8) + bytes[offset + 4]!;
        const width = (bytes[offset + 5]! << 8) + bytes[offset + 6]!;
        return { width, height };
      }
      offset += length;
    }
    return null;
  }
  // WebP
  if (bytes.length < 30 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WEBP") {
    return null;
  }
  const chunk = ascii(bytes, 12, 4);
  if (chunk === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return { width: readU16LE(bytes, 26) & 0x3fff, height: readU16LE(bytes, 28) & 0x3fff };
  }
  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f) return null;
    const bits = readU32LE(bytes, 21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    return { width: readU24LE(bytes, 24) + 1, height: readU24LE(bytes, 27) + 1 };
  }
  return null;
}

function sniffMime(bytes: Uint8Array): ImageMimeType | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 6) {
    const header = ascii(bytes, 0, 6);
    if (header === "GIF87a" || header === "GIF89a") return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    ascii(bytes, 0, 4) === "RIFF" &&
    ascii(bytes, 8, 4) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

/**
 * Validates the bytes themselves (not a filename or declared type), caps the
 * size and reads the dimensions used to reserve space in the chat.
 */
export function decodeImageBase64(
  value: string,
  options: { maxBytes?: number } = {},
): DecodeImageResult {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const { data, declared } = base64FromDataUrl(value);
  const bytes = decodeBase64(data);
  if (!bytes) return { ok: false, error: "The image data is not valid base64." };
  if (bytes.length === 0) return { ok: false, error: "The image is empty." };
  if (bytes.length > maxBytes) {
    return { ok: false, error: `The image is larger than ${Math.round(maxBytes / 1024)} KiB.` };
  }
  const mimeType = sniffMime(bytes);
  if (!mimeType) {
    return { ok: false, error: "Only PNG, JPEG, WebP and GIF images are accepted." };
  }
  if (declared && declared !== mimeType && declared !== "image/jpg") {
    return { ok: false, error: "The image type does not match its bytes." };
  }
  const size = dimensions(bytes, mimeType);
  if (!size || size.width <= 0 || size.height <= 0) {
    return { ok: false, error: "The image dimensions could not be read." };
  }
  return { ok: true, bytes, mimeType, width: size.width, height: size.height };
}

export interface CachedRunImage {
  id: string;
  runId: string;
  sessionId: string;
  data: string;
  mimeType: string;
  source: ApiImage["source"];
  sourceLabel: string;
  createdAt: number;
}

export interface RegisterRunImageInput {
  runId: string;
  sessionId: string;
  data: string;
  mimeType: string;
  source: ApiImage["source"];
  sourceLabel: string;
}

export type RegisterRunImageResult =
  | { ok: true; image: CachedRunImage }
  | { ok: false; error: string };

/**
 * Run-scoped image cache. It is memory only: the Bot DO stores bytes only
 * after the model calls show_image, so ordinary screenshots stay transient.
 */
function approximateBase64Bytes(data: string): number {
  const compact = data.replace(/\s+/g, "");
  const padding = compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((compact.length * 3) / 4) - padding);
}

export class RunImageCache {
  readonly #runs = new Map<string, Map<string, CachedRunImage>>();
  readonly #maxImages: number;
  readonly #maxBytes: number;

  constructor(
    options: { maxImages?: number; maxBytes?: number } = {},
  ) {
    this.#maxImages = Math.max(1, options.maxImages ?? MAX_CACHED_IMAGES_PER_RUN);
    this.#maxBytes = Math.max(1, options.maxBytes ?? MAX_CACHED_IMAGE_BYTES_PER_RUN);
  }

  add(input: RegisterRunImageInput): RegisterRunImageResult {
    // Working images are cached exactly as the tool returned them. Type, size
    // and dimension checks belong to show_image, not to what the model sees.
    const image: CachedRunImage = {
      id: `img_${crypto.randomUUID()}`,
      runId: input.runId,
      sessionId: input.sessionId,
      data: input.data,
      mimeType: input.mimeType,
      source: input.source,
      sourceLabel: input.sourceLabel,
      createdAt: Date.now(),
    };
    let images = this.#runs.get(input.runId);
    if (!images) {
      images = new Map();
      this.#runs.set(input.runId, images);
    }
    images.set(image.id, image);
    const totalBytes = () => {
      let total = 0;
      for (const cached of images!.values()) total += approximateBase64Bytes(cached.data);
      return total;
    };
    while (
      images.size > this.#maxImages ||
      (images.size > 0 && totalBytes() > this.#maxBytes)
    ) {
      const oldest = images.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      images.delete(oldest);
    }
    return { ok: true, image };
  }

  get(runId: string, id: string): CachedRunImage | null {
    return this.#runs.get(runId)?.get(id) ?? null;
  }

  clearRun(runId: string): void {
    this.#runs.delete(runId);
  }
}

export function toApiImage(input: {
  id: string;
  mimeType: ImageMimeType;
  width: number;
  height: number;
  caption?: string | null;
  source: ApiImage["source"];
  sourceLabel: string;
  createdAt: number;
}): ApiImage {
  return {
    id: input.id,
    mimeType: input.mimeType,
    width: input.width,
    height: input.height,
    ...(input.caption ? { caption: input.caption } : {}),
    source: input.source,
    sourceLabel: input.sourceLabel,
    createdAt: input.createdAt,
  };
}
