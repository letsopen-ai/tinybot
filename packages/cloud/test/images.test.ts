import { describe, expect, it } from "vitest";
import {
  decodeImageBase64,
  MAX_IMAGE_BYTES,
  RunImageCache,
} from "../src/bot/images";

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l8K0WQAAAABJRU5ErkJggg==";
const GIF_1X1 = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

describe("shown image decoding", () => {
  it("accepts PNG and GIF bytes and reads their dimensions", () => {
    const png = decodeImageBase64(PNG_1X1);
    expect(png.ok).toBe(true);
    if (png.ok) {
      expect(png.mimeType).toBe("image/png");
      expect(png.width).toBe(1);
      expect(png.height).toBe(1);
    }
    const gif = decodeImageBase64(GIF_1X1);
    expect(gif.ok).toBe(true);
    if (gif.ok) {
      expect(gif.mimeType).toBe("image/gif");
      expect(gif.width).toBe(1);
      expect(gif.height).toBe(1);
    }
    const dataUrl = decodeImageBase64(`data:image/png;base64,${PNG_1X1}`);
    expect(dataUrl.ok).toBe(true);
  });

  it("rejects SVG and other non-raster bytes", () => {
    const svg = toBase64(
      new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
      ),
    );
    const result = decodeImageBase64(svg);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/only png, jpeg, webp and gif/i);
  });

  it("rejects invalid base64 and images over the cap", () => {
    expect(decodeImageBase64("not base64!!").ok).toBe(false);
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const result = decodeImageBase64(toBase64(big));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/larger than 1024 KiB/);
  });

  it("caches working images without applying the show_image type or size rules", () => {
    const cache = new RunImageCache();
    const svg = toBase64(
      new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>',
      ),
    );
    const added = cache.add({
      runId: "run_svg",
      sessionId: "sess_svg",
      data: svg,
      mimeType: "image/svg+xml",
      source: "connector",
      sourceLabel: "vector connector",
    });
    expect(added.ok).toBe(true);
    if (added.ok) {
      expect(cache.get("run_svg", added.image.id)?.mimeType).toBe("image/svg+xml");
    }
  });

  it("bounds the in-memory cache by its byte budget as well as its count", () => {
    const cache = new RunImageCache({ maxImages: 8, maxBytes: 80 });
    const add = (n: number) =>
      cache.add({
        runId: "run_bytes",
        sessionId: "sess_bytes",
        data: "A".repeat(100),
        mimeType: "image/png",
        source: "computer",
        sourceLabel: `mbp-${n}`,
      });
    const first = add(1);
    const second = add(2);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(cache.get("run_bytes", first.image.id)).toBeNull();
    expect(cache.get("run_bytes", second.image.id)).not.toBeNull();
  });

  it("evicts only the oldest cached image for one run", () => {
    const cache = new RunImageCache();
    const ids: string[] = [];
    for (let index = 0; index < 9; index += 1) {
      const added = cache.add({
        runId: "run_1",
        sessionId: "sess_1",
        data: PNG_1X1,
        mimeType: "image/png",
        source: "computer",
        sourceLabel: "mbp",
      });
      expect(added.ok).toBe(true);
      if (added.ok) ids.push(added.image.id);
    }
    expect(cache.get("run_1", ids[0]!)).toBeNull();
    expect(cache.get("run_1", ids[1]!)).not.toBeNull();
    cache.clearRun("run_1");
    expect(cache.get("run_1", ids[8]!)).toBeNull();
  });
});
