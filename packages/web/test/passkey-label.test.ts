import { describe, expect, it } from "vitest";
import { passkeyDeviceLabel } from "../src/lib/passkey-label";

const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const IPAD_SAFARI =
  "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const MAC_CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const WINDOWS_FIREFOX =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";
const WINDOWS_EDGE =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

describe("passkey device labels", () => {
  it("names common browsers and platforms in a short display label", () => {
    expect(passkeyDeviceLabel(IPHONE_SAFARI)).toBe("Safari on iPhone");
    expect(passkeyDeviceLabel(IPHONE_CHROME)).toBe("Chrome on iPhone");
    expect(passkeyDeviceLabel(IPAD_SAFARI)).toBe("Safari on iPad");
    expect(passkeyDeviceLabel(MAC_CHROME)).toBe("Chrome on Mac");
    expect(passkeyDeviceLabel(WINDOWS_FIREFOX)).toBe("Firefox on Windows");
    expect(passkeyDeviceLabel(WINDOWS_EDGE)).toBe("Edge on Windows");
    expect(passkeyDeviceLabel(ANDROID_CHROME)).toBe("Chrome on Android");
  });

  it("uses a plain fallback for an unknown or empty user agent", () => {
    expect(passkeyDeviceLabel("")).toBe("Passkey browser");
    expect(passkeyDeviceLabel("something-else")).toBe("Passkey browser");
  });
});
