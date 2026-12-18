import { describe, expect, it } from "vitest";
import { validateRemoteUrl } from "../src/connectors/address";

describe("validateRemoteUrl public HTTPS checks", () => {
  it.each([
    ["loopback IPv4", "https://127.0.0.1/mcp"],
    ["loopback IPv6", "https://[::1]/mcp"],
    ["mapped loopback (dotted)", "https://[::ffff:127.0.0.1]/mcp"],
    ["mapped loopback (canonical hex)", "https://[::ffff:7f00:1]/mcp"],
    ["mapped metadata", "https://[::ffff:169.254.169.254]/mcp"],
    ["mapped private network", "https://[::ffff:192.168.1.10]/mcp"],
    ["IPv4-compatible loopback", "https://[::127.0.0.1]/mcp"],
    ["NAT64 metadata", "https://[64:ff9b::a9fe:a9fe]/mcp"],
    ["6to4 private", "https://[2002:c0a8:0101::1]/mcp"],
    ["unique local IPv6", "https://[fd00::1]/mcp"],
    ["link-local IPv6", "https://[fe80::1]/mcp"],
    ["multicast IPv6", "https://[ff02::1]/mcp"],
    ["localhost with trailing dot", "https://localhost./mcp"],
    ["decimal IPv4 loopback", "https://2130706433/mcp"],
    ["hex IPv4 loopback", "https://0x7f000001/mcp"],
    ["private IPv4 network suffix", "https://10.0.0.5/mcp"],
  ])("rejects %s", (_label, url) => {
    const result = validateRemoteUrl(url);
    expect(result.ok).toBe(false);
  });

  it("accepts ordinary public HTTPS addresses and public IPv6", () => {
    expect(validateRemoteUrl("https://mcp.example.com/mcp").ok).toBe(true);
    expect(validateRemoteUrl("https://[2606:4700:4700::1111]/mcp").ok).toBe(true);
    expect(validateRemoteUrl("http://mcp.example.com/mcp").ok).toBe(false);
  });
});
