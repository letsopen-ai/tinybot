/**
 * A short, display-only label for a passkey sign-in device, for example
 * "Safari on iPhone" or "Chrome on Mac". The server still cleans the value and
 * never uses it for authentication.
 */
export function passkeyDeviceLabel(userAgent?: string): string {
  const ua = (
    userAgent ??
    (typeof navigator === "undefined" ? "" : navigator.userAgent)
  ).toLowerCase();
  if (!ua) return "Passkey browser";

  const isIphone = /iphone|ipod/.test(ua);
  const isIpad = /ipad/.test(ua) || (/macintosh/.test(ua) && /mobile/.test(ua));
  const os = isIphone
    ? "iPhone"
    : isIpad
      ? "iPad"
      : /android/.test(ua)
        ? "Android"
        : /cros/.test(ua)
          ? "Chromebook"
          : /windows|win32|win64/.test(ua)
            ? "Windows"
            : /macintosh|mac os x/.test(ua)
              ? "Mac"
              : /linux/.test(ua)
                ? "Linux"
                : "";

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
