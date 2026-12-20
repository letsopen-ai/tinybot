/** Small bodies only: passkey choices and known-use lists are short. */
export const MAX_OPTIONAL_JSON_BYTES = 64 * 1024;

export interface OptionalJsonBody {
  present: boolean;
  body: Record<string, unknown> | null;
}

/**
 * Reads an optional JSON object without trusting Content-Length. The byte
 * count is enforced while the stream is read so a chunked body cannot grow
 * past the limit before it is rejected.
 */
export async function readOptionalJsonBody(
  request: Request,
  maxBytes = MAX_OPTIONAL_JSON_BYTES,
): Promise<OptionalJsonBody> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return { present: true, body: null };
  }
  const reader = request.body?.getReader();
  if (!reader) return { present: false, body: {} };

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { present: true, body: null };
      }
      chunks.push(value);
    }
  } catch {
    return { present: true, body: null };
  }
  if (total === 0) return { present: false, body: {} };

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(bytes);
  if (!text.trim()) return { present: false, body: {} };
  try {
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { present: true, body: null };
    }
    return { present: true, body: raw as Record<string, unknown> };
  } catch {
    return { present: true, body: null };
  }
}
