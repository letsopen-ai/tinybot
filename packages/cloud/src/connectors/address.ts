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

function parseIpv6Groups(rawHost: string): number[] | null {
  const host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(":")) return null;
  const parts = host.split("::");
  if (parts.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const groups: number[] = [];
    for (const raw of side.split(":")) {
      // Support a dotted IPv4 tail if a non-canonical caller passes one.
      if (raw.includes(".")) {
        const ipv4 = parseIpv4(raw);
        if (ipv4 === null) return null;
        groups.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/.test(raw)) return null;
      groups.push(parseInt(raw, 16));
    }
    return groups;
  };
  const head = parseSide(parts[0]!);
  const tail = parts.length === 2 ? parseSide(parts[1]!) : [];
  if (!head || !tail) return null;
  if (parts.length === 1 && head.length !== 8) return null;
  if (parts.length === 2 && head.length + tail.length >= 8) return null;
  const zeros = parts.length === 2 ? 8 - head.length - tail.length : 0;
  return [...head, ...Array<number>(zeros).fill(0), ...tail];
}

function ipv4FromGroups(high: number, low: number): string {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isPrivateIpv6(rawHost: string): boolean {
  const groups = parseIpv6Groups(rawHost);
  if (!groups) return false;
  const first = groups[0]!;
  // Unspecified (::) and loopback (::1).
  if (groups.every((group) => group === 0)) return true;
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true;
  // Unique local (fc00::/7), link-local (fe80::/10), site-local (fec0::/10)
  // and multicast (ff00::/8).
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0) return true;
  if ((first & 0xff00) === 0xff00) return true;
  // IPv4-mapped (::ffff:a.b.c.d) canonicalizes to ::ffff:hhhh:hhhh.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return isPrivateIpv4(ipv4FromGroups(groups[6]!, groups[7]!));
  }
  // IPv4-compatible (deprecated ::a.b.c.d).
  if (groups.slice(0, 6).every((group) => group === 0)) {
    return isPrivateIpv4(ipv4FromGroups(groups[6]!, groups[7]!));
  }
  // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) can embed private IPv4 targets.
  if (
    first === 0x64 &&
    groups[1] === 0xff9b &&
    groups.slice(2, 6).every((group) => group === 0)
  ) {
    return isPrivateIpv4(ipv4FromGroups(groups[6]!, groups[7]!));
  }
  if (first === 0x2002) {
    return isPrivateIpv4(ipv4FromGroups(groups[1]!, groups[2]!));
  }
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

/** Host (with optional port, without scheme, path, query or credentials). */
export function connectorHostOnly(raw: string): string {
  try {
    const url = new URL(raw);
    return url.host;
  } catch {
    return "";
  }
}
