import { describe, expect, it } from "vitest";
import {
  SECRET_TEMPLATES,
  detectKeyShape,
  findKeyInText,
  imitatedBrand,
  isReservedSecretName,
  mismatchedKeyProvider,
  secretTemplateForUrl,
} from "../src";

const FILL = "NOTREAL0000000000000000000000000000";
const KEYS: Array<[string, string]> = [
  [`ghp_${FILL}`, "GitHub"],
  [`github_pat_${FILL}`, "GitHub"],
  [`sk-ant-api03-${FILL}`, "Anthropic"],
  [`sk-or-v1-${FILL}`, "OpenRouter"],
  [`sk-proj-${FILL}`, "OpenAI"],
  [`lin_api_${FILL}`, "Linear"],
  [`AIza${FILL}`, "Google"],
  [`xoxb-${FILL}`, "Slack"],
  [`sntryu_${FILL}`, "Sentry"],
];

describe("key shapes", () => {
  it.each(KEYS)("recognises %s", (key, provider) => {
    expect(detectKeyShape(key)?.provider).toBe(provider);
    expect(detectKeyShape(`Bearer ${key}`)?.provider).toBe(provider);
    expect(findKeyInText(`here it is: ${key}, thanks`)?.provider).toBe(provider);
    expect(mismatchedKeyProvider(key, "gateway.example.com")).toBe(provider);
  });

  it("stays quiet for plain sk- keys, prose and code", () => {
    for (const text of ["sk-abcdefghijklmnopqrstuvwxyz123456", "a ghp_ token", "npm i sk-ant-design", "risk-proj-plan-for-next-year", ""]) {
      expect(findKeyInText(text), text).toBeNull();
    }
  });

  it("accepts a key at its own provider's template", () => {
    const at = (id: string) => new URL(SECRET_TEMPLATES.find((item) => item.id === id)!.url).hostname;
    expect(mismatchedKeyProvider(`ghp_${FILL}`, at("github"))).toBeNull();
    expect(mismatchedKeyProvider(`sk-ant-api03-${FILL}`, at("anthropic"))).toBeNull();
    expect(mismatchedKeyProvider(`sk-ant-api03-${FILL}`, at("openai"))).toBe("Anthropic");
    expect(mismatchedKeyProvider(`lin_api_${FILL}`, at("linear"))).toBeNull();
  });
});

describe("destinations", () => {
  it("verifies only the exact template origin", () => {
    expect(secretTemplateForUrl("https://mcp.linear.app/other", "connector")?.id).toBe("linear");
    for (const url of [
      "https://mcp.linear.app.example.com/mcp",
      "https://linear.app/mcp",
      "https://mcp.linear.app:8443/mcp",
      "http://mcp.linear.app/mcp",
      "nonsense",
    ]) {
      expect(secretTemplateForUrl(url, "connector"), url).toBeNull();
    }
    expect(secretTemplateForUrl("https://mcp.linear.app/mcp", "model")).toBeNull();
  });

  it("notices imitated brands, including lookalike letters", () => {
    expect(imitatedBrand("GitHub", "tools.example.com")).toBe("GitHub");
    expect(imitatedBrand("Gіt Hub", "tools.example.com")).toBe("GitHub");
    expect(imitatedBrand("0penAI", "tools.example.com")).toBe("OpenAI");
    expect(imitatedBrand("My tools", "github.example.com")).toBe("GitHub");
    expect(imitatedBrand("GitHub", "api.github.com")).toBeNull();
    expect(imitatedBrand("Laws and rules", "laws.example.com")).toBeNull();
    expect(imitatedBrand("Team wiki", "wiki.example.com")).toBeNull();
  });

  it("reserves dangerous names", () => {
    for (const name of ["PATH", "path", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "NODE_OPTIONS", "CONNECTOR_MASTER_KEY", "tinybots.owner"]) {
      expect(isReservedSecretName(name), name).toBe(true);
    }
    for (const name of ["X-Api-Key", "Path finder", "GitHub"]) expect(isReservedSecretName(name), name).toBe(false);
  });
});
