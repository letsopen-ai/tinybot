/** Whoever can deploy can always take tinybots back with this. */
export const RESET_PASSKEYS_COMMAND = "pnpm run deploy -- --reset-passkeys";

export type PasskeyPlatform =
  | "iPhone"
  | "iPad"
  | "Android"
  | "Chromebook"
  | "Windows"
  | "Mac"
  | "Linux"
  | "";

function platformOf(ua: string): PasskeyPlatform {
  if (/iphone|ipod/.test(ua)) return "iPhone";
  if (/ipad/.test(ua) || (/macintosh/.test(ua) && /mobile/.test(ua))) return "iPad";
  if (/android/.test(ua)) return "Android";
  if (/cros/.test(ua)) return "Chromebook";
  if (/windows|win32|win64/.test(ua)) return "Windows";
  if (/macintosh|mac os x/.test(ua)) return "Mac";
  return /linux/.test(ua) ? "Linux" : "";
}

function currentUserAgent(userAgent?: string): string {
  return (
    userAgent ?? (typeof navigator === "undefined" ? "" : navigator.userAgent)
  ).toLowerCase();
}

/** What to call the thing in the owner's hands: "this Mac", "this phone". */
export function deviceNoun(userAgent?: string): string {
  const platform = platformOf(currentUserAgent(userAgent));
  if (platform === "Android") return "phone";
  if (platform === "Windows") return "PC";
  if (platform === "Linux") return "computer";
  return platform || "device";
}

/** The built-in check people know by name. Null where there is no one name. */
export function screenLockName(userAgent?: string): string | null {
  switch (platformOf(currentUserAgent(userAgent))) {
    case "Mac":
    case "iPad":
      return "Touch ID";
    case "iPhone":
      return "Face ID";
    case "Windows":
      return "Windows Hello";
    default:
      return null;
  }
}

/**
 * A short, display-only label for a passkey sign-in device, for example
 * "Safari on iPhone" or "Chrome on Mac". The server still cleans the value and
 * never uses it for authentication.
 */
export function passkeyDeviceLabel(userAgent?: string): string {
  const ua = currentUserAgent(userAgent);
  if (!ua) return "Passkey browser";
  const os = platformOf(ua);

  let browser = "";
  if (/edg\//.test(ua) || /edgios|edga/.test(ua)) browser = "Edge";
  else if (/opr\/|opios/.test(ua)) browser = "Opera";
  else if (/chrome|crios/.test(ua)) browser = "Chrome";
  else if (/firefox|fxios/.test(ua)) browser = "Firefox";
  else if (/safari/.test(ua)) browser = "Safari";

  if (browser && os) return `${browser} on ${os}`;
  if (browser) return browser;
  if (os) return os;
  return "Passkey browser";
}
