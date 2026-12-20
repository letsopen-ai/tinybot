/**
 * Push service endpoints come from a browser. Accept only public HTTPS URLs,
 * never follow a redirect, and reuse the same local-address rules as remote
 * connectors and custom model endpoints.
 */
import { validateRemoteUrl } from "../connectors/address";

const MAX_ENDPOINT_LENGTH = 2048;

export type PushEndpointResult =
  | { ok: true; endpoint: string; origin: string }
  | { ok: false; message: string };

export function validatePushEndpoint(raw: string): PushEndpointResult {
  if (typeof raw !== "string" || raw.length === 0) {
    return { ok: false, message: "push endpoint is required" };
  }
  if (raw.length > MAX_ENDPOINT_LENGTH) {
    return { ok: false, message: "push endpoint is too long" };
  }
  const checked = validateRemoteUrl(raw);
  if (!checked.ok) {
    return { ok: false, message: checked.message };
  }
  const url = new URL(checked.url);
  if (url.protocol !== "https:") {
    return { ok: false, message: "push endpoint must use HTTPS" };
  }
  return { ok: true, endpoint: url.toString(), origin: url.origin };
}
