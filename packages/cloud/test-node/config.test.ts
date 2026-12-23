import { afterEach, describe, expect, it, vi } from "vitest";

interface ConfigValue {
  worker: {
    name: string;
    entrypoint: string;
    compatibilityDate: string;
    compatibilityFlags: string[];
    workersDev: boolean;
    domains?: string[];
    observability?: Record<string, unknown>;
    assets: Record<string, unknown>;
    env: Record<string, Record<string, unknown>>;
    exports: Record<string, Record<string, unknown>>;
  };
}

type ConfigModule = {
  default: ConfigValue | ((ctx: { mode?: string; isPreview?: boolean }) => ConfigValue);
};

async function loadConfig(
  env: Record<string, string> = {},
  mode = "production",
): Promise<ConfigValue> {
  vi.resetModules();
  const previous = {
    PUBLIC_HOST: process.env.PUBLIC_HOST,
    TINYBOTS_ENTRY: process.env.TINYBOTS_ENTRY,
    TINYBOT_ENTRY: process.env.TINYBOT_ENTRY,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
    AI_GATEWAY_ID: process.env.AI_GATEWAY_ID,
  };
  delete process.env.PUBLIC_HOST;
  delete process.env.TINYBOTS_ENTRY;
  delete process.env.TINYBOT_ENTRY;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.AI_GATEWAY_ID;
  Object.assign(process.env, env);
  try {
    const module = (await import("../cloudflare.config")) as unknown as ConfigModule;
    const value = module.default;
    return typeof value === "function" ? value({ mode, isPreview: false }) : value;
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

afterEach(() => {
  vi.resetModules();
});

describe("cloudflare.config.ts", () => {
  it("configures the Worker, SQLite Durable Objects, AI binding and static asset routing", async () => {
    const config = await loadConfig();
    const worker = config.worker;

    expect(worker.name).toBe("tinybots-cloud");
    expect(worker.entrypoint).toBe("src/index.ts");
    expect(worker.compatibilityDate).toBe("2026-12-01");
    expect(worker.compatibilityFlags).toEqual(["nodejs_compat"]);
    expect(worker.workersDev).toBe(false);
    expect(worker.domains).toBeUndefined();
    expect(worker.observability).toEqual({
      logs: {
        enabled: true,
        headSamplingRate: 1,
        invocationLogs: true,
        persist: true,
      },
      traces: { enabled: false },
      issues: { enabled: true },
    });
    expect(worker.assets).toEqual({
      notFoundHandling: "single-page-application",
      runWorkerFirst: true,
    });

    expect(worker.exports).toEqual({
      HubDO: { type: "durable-object", storage: "sqlite" },
      BotDO: { type: "durable-object", storage: "sqlite" },
    });
    expect(worker.env.HUB).toEqual({
      type: "durable-object",
      worker: "tinybots-cloud",
      exportName: "HubDO",
    });
    expect(worker.env.BOT).toEqual({
      type: "durable-object",
      worker: "tinybots-cloud",
      exportName: "BotDO",
    });
    expect(worker.env.AI).toEqual({ type: "ai" });
    expect(worker.env.ASSETS).toEqual({ type: "assets" });
    expect(worker.env.SESSION_SIGNING_KEY).toEqual({ type: "secret" });
    expect(worker.env.CONNECTOR_MASTER_KEY).toEqual({ type: "secret" });

    // v7 §3.1: no D1, KV, R2, Queues, Cron triggers, or other bindings.
    const allowedEnv = new Set([
      "HUB",
      "BOT",
      "AI",
      "ASSETS",
      "SESSION_SIGNING_KEY",
      "CONNECTOR_MASTER_KEY",
      "PUBLIC_HOST",
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_API_TOKEN",
      "AI_GATEWAY_ID",
    ]);
    for (const key of Object.keys(worker.env)) {
      expect(allowedEnv.has(key)).toBe(true);
    }
    for (const key of ["triggers", "containers", "limits", "placement", "cache"]) {
      expect((worker as Record<string, unknown>)[key]).toBeUndefined();
    }
  });

  it("uses PUBLIC_HOST for the custom domain and Worker variable during deploy", async () => {
    const config = await loadConfig({ PUBLIC_HOST: "hub.example.test" });

    expect(config.worker.domains).toEqual(["hub.example.test"]);
    expect(config.worker.env.PUBLIC_HOST).toEqual({
      type: "text",
      value: "hub.example.test",
    });
    expect(config.worker.workersDev).toBe(false);
  });

  it("declares optional Cloudflare account and token bindings only for optional gateway discovery", async () => {
    const productionWithout = await loadConfig();
    expect(productionWithout.worker.env.CLOUDFLARE_ACCOUNT_ID).toBeUndefined();
    expect(productionWithout.worker.env.CLOUDFLARE_API_TOKEN).toBeUndefined();

    const production = await loadConfig({ CLOUDFLARE_ACCOUNT_ID: "acct_live" });
    expect(production.worker.env.CLOUDFLARE_ACCOUNT_ID).toEqual({
      type: "text",
      value: "acct_live",
    });
    // The token remains an optional externally stored secret, not a deploy gate.
    expect(production.worker.env.CLOUDFLARE_API_TOKEN).toBeUndefined();

    const developmentWithout = await loadConfig({}, "development");
    expect(developmentWithout.worker.env.CLOUDFLARE_ACCOUNT_ID).toBeUndefined();
    expect(developmentWithout.worker.env.CLOUDFLARE_API_TOKEN).toEqual({ type: "secret" });

    const development = await loadConfig(
      { CLOUDFLARE_ACCOUNT_ID: "acct_dev" },
      "development",
    );
    expect(development.worker.env.CLOUDFLARE_ACCOUNT_ID).toEqual({
      type: "text",
      value: "acct_dev",
    });
    expect(development.worker.env.CLOUDFLARE_API_TOKEN).toEqual({ type: "secret" });
  });

  it("declares the optional AI_GATEWAY_ID text binding only when set, including development", async () => {
    const productionWithout = await loadConfig();
    expect(productionWithout.worker.env.AI_GATEWAY_ID).toBeUndefined();

    const production = await loadConfig({ AI_GATEWAY_ID: "tinybot" });
    expect(production.worker.env.AI_GATEWAY_ID).toEqual({ type: "text", value: "tinybot" });

    const developmentWithout = await loadConfig({}, "development");
    expect(developmentWithout.worker.env.AI_GATEWAY_ID).toBeUndefined();

    const development = await loadConfig({ AI_GATEWAY_ID: "tinybot-dev" }, "development");
    expect(development.worker.env.AI_GATEWAY_ID).toEqual({
      type: "text",
      value: "tinybot-dev",
    });
  });

  it("uses local development bindings, no AI binding, and an optional entry file", async () => {
    const config = await loadConfig({ TINYBOTS_ENTRY: "dev-entry.ts" }, "development");
    expect(config.worker.entrypoint).toBe("dev-entry.ts");
    expect(config.worker.env.AI).toBeUndefined();
    expect(config.worker.env.SESSION_SIGNING_KEY).toEqual({ type: "secret" });
    expect(config.worker.env.CONNECTOR_MASTER_KEY).toEqual({ type: "secret" });
    expect(config.worker.env.CUSTOM_API_KEY).toEqual({ type: "secret" });
    expect(config.worker.env.BOOTSTRAP_CODE_HASH).toEqual({ type: "secret" });
    expect(config.worker.env.CLOUDFLARE_API_TOKEN).toEqual({ type: "secret" });
  });

  it("allows the local rehearsal mode to use its own entry and optional secrets", async () => {
    const config = await loadConfig({ TINYBOTS_ENTRY: "rehearsal-dev-entry.ts" }, "rehearsal");
    expect(config.worker.entrypoint).toBe("rehearsal-dev-entry.ts");
    expect(config.worker.env.AI).toBeUndefined();
    expect(config.worker.env.SESSION_SIGNING_KEY).toEqual({ type: "secret" });
    expect(config.worker.env.CONNECTOR_MASTER_KEY).toEqual({ type: "secret" });
    expect(config.worker.env.CUSTOM_API_KEY).toEqual({ type: "secret" });
    expect(config.worker.env.BOOTSTRAP_CODE_HASH).toEqual({ type: "secret" });
  });

  it("still accepts the pre-rebrand TINYBOT_ENTRY in local development", async () => {
    const config = await loadConfig({ TINYBOT_ENTRY: "legacy-dev-entry.ts" }, "development");
    expect(config.worker.entrypoint).toBe("legacy-dev-entry.ts");
  });

  it("ignores TINYBOTS_ENTRY outside local development", async () => {
    const production = await loadConfig({ TINYBOTS_ENTRY: "dev-entry.ts" }, "production");
    expect(production.worker.entrypoint).toBe("src/index.ts");
    const tests = await loadConfig({ TINYBOTS_ENTRY: "dev-entry.ts" }, "test");
    expect(tests.worker.entrypoint).toBe("src/index.ts");
    const development = await loadConfig({ TINYBOTS_ENTRY: "dev-entry.ts" }, "development");
    expect(development.worker.entrypoint).toBe("dev-entry.ts");
  });
});
