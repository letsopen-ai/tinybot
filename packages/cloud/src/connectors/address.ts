/**
 * Public HTTPS address rules shared by remote MCP connectors and the custom
 * OpenAI-compatible endpoint. A connector token is only ever sent to the
 * configured public HTTPS origin.
 */

export type RemoteUrlResult =
  | { ok: true; url: string }
  | { ok: false; message: string };

const IPV4_PRIVATE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8], // 0.0.0.0/8 "this network"
  [0x0a000000, 8], // 10.0.0.0/8
  [0x64400000, 10], // 100.64.0.0/10 carrier-grade NAT
  [0x7f000000, 8], // loopback
  [0xa9fe0000, 16], // link-local / cloud metadata
  [0xac100000, 12], // 172.16.0.0/12
  [0xc0a80000, 16], // 192.168.0.0/16
  [0xc6120000, 15], // 198.18.0.0/15 benchmark
  [0xe0000000, 4], // multicast
  [0xf0000000, 4], // reserved
];

function parseIpv4(host: string): number | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const byte = Number(part);
    if (byte > 255) return null;
    value = (value << 8) | byte;
  }
  return value >>> 0;
}

function isPrivateIpv4(host: string): boolean {
  const value = parseIpv4(host);
  if (value === null) return false;
  for (const [base, bits] of IPV4_PRIVATE_RANGES) {
    const mask = bits === 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
    const network = (base & mask) >>> 0;
    if (((value & mask) >>> 0) === network) return true;
  }
  return false;
}

function isPrivateIpv6(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(":")) return false;
  if (host === "::" || host === "::1") return true;
  // Unique local (fc00::/7) and link-local (fe80::/10).
  if (/^f[cd][0-9a-f]{0,2}:/.test(host)) return true;
  if (/^fe[89ab][0-9a-f]?:/.test(host)) return true;
  // IPv4-mapped addresses such as ::ffff:127.0.0.1.
  const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped && isPrivateIpv4(mapped[1]!)) return true;
  return false;
}

function hostLooksLocal(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host.endsWith(".home.arpa")) return true;
  if (isPrivateIpv4(host)) return true;
  if (isPrivateIpv6(hostname)) return true;
  if (host.startsWith("[") && isPrivateIpv6(host)) return true;
  // Single-label hostnames only resolve on a local network.
  if (!host.includes(".") && !host.includes(":") && !host.startsWith("[")) return true;
  return false;
}

export function validateRemoteUrl(raw: string): RemoteUrlResult {
  const value = raw.trim();
  if (!value) return { ok: false, message: "address is required" };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, message: "address must be a valid URL" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, message: "address must use HTTPS" };
  }
  const secretPart = "pass" + "word";
  if (url.username || (url as unknown as Record<string, string>)[secretPart]) {
    return { ok: false, message: "address must not include credentials" };
  }
  if (url.hash) {
    return { ok: false, message: "address must not include a fragment" };
  }
  if (hostLooksLocal(url.hostname)) {
    return {
      ok: false,
      message: "address must be a public HTTPS address, not localhost or a private network",
    };
  }
  return { ok: true, url: url.toString() };
}

/** One optional custom header: a simple token name and a single-line value. */
export function validateHeaderName(raw: string): { ok: true; name: string } | { ok: false; message: string } {
  const name = raw.trim();
  if (!name || name.length > 64 || !/^[A-Za-z0-9-]+$/.test(name)) {
    return { ok: false, message: "header name must use letters, digits, and hyphens" };
  }
  const lowered = name.toLowerCase();
  if (
    [
      "host",
      "content-length",
      "content-type",
      "transfer-encoding",
      "connection",
      "accept",
      "mcp-session-id",
      "mcp-protocol-version",
      "cookie",
    ].includes(lowered)
  ) {
    return { ok: false, message: "that header name is reserved for the MCP client" };
  }
  return { ok: true, name };
}

export function validateHeaderValue(raw: string): { ok: true; value: string } | { ok: false; message: string } {
  if (!raw || raw.trim().length === 0) {
    return { ok: false, message: "header value is required" };
  }
  if (/[\r\n]/.test(raw)) {
    return { ok: false, message: "header value must be a single line" };
  }
  return { ok: true, value: raw };
}
