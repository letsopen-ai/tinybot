/**
 * The destination a reply link may open, or null when it may not be used.
 * Only `https:` and `mailto:` are allowed. The returned string is what the
 * owner is shown beside the label, so a label can never disguise where a link
 * goes.
 */
export function linkDestination(url: string): string | null {
  // URL() silently strips tabs, newlines and surrounding spaces, so reject them.
  if (!/^(?:https:\/\/|mailto:)[^\s\\\p{Cc}\p{Cf}]+$/iu.test(url)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol === "https:") {
    // user@host forms read like another site.
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    return parsed.host;
  }
  if (parsed.protocol !== "mailto:") return null;
  // Extra headers such as to/cc/bcc would add recipients the owner cannot see.
  for (const key of parsed.searchParams.keys()) {
    if (key !== "subject" && key !== "body") return null;
  }
  let address: string;
  try {
    address = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  return /^[^\s@,;<>\p{Cc}\p{Cf}]+@[^\s@,;<>\p{Cc}\p{Cf}]+$/u.test(address) ? address : null;
}
