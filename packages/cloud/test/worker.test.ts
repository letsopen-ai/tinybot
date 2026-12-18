import { describe, expect, it } from "vitest";
import wranglerSource from "../wrangler.jsonc?raw";
import worker, { BotDO, HubDO } from "../src/index";
import type { Env } from "../src/env";

function stripJsonComments(input: string): string {
  return input
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
}

describe("@tinybot/cloud Worker skeleton", () => {
  it("serves GET /healthz with protocol frame count", async () => {
    const request = new Request("https://tinybot.example/healthz");
    const response = await worker.fetch!(
      request as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
      { PUBLIC_HOST: "tinybot.example" } as Env,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: true,
      service: "tinybot-cloud",
      protocolFrames: 10,
    });
  });

  it("returns 404 for unknown routes", async () => {
    const request = new Request("https://tinybot.example/unknown");
    const response = await worker.fetch!(
      request as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
      { PUBLIC_HOST: "tinybot.example" } as Env,
      {} as ExecutionContext,
    );

    expect(response.status).toBe(404);
  });

  it("serves the built web app as static assets with SPA fallback and workers.dev off", () => {
    const config = JSON.parse(stripJsonComments(wranglerSource)) as Record<string, unknown>;
    expect(config.workers_dev).toBe(false);
    expect(config.assets).toEqual({
      directory: "../web/dist",
      binding: "ASSETS",
      not_found_handling: "single-page-application",
      run_worker_first: true,
    });
  });

  it("exports HubDO and BotDO classes", () => {
    expect(typeof HubDO).toBe("function");
    expect(typeof BotDO).toBe("function");
  });

  it("configures only HubDO and BotDO SQLite bindings in wrangler.jsonc (v7 §3.1)", () => {
    const config = JSON.parse(stripJsonComments(wranglerSource)) as Record<string, unknown>;

    const durableObjects = config.durable_objects as {
      bindings: Array<{ name: string; class_name: string }>;
    };
    expect(durableObjects.bindings).toEqual([
      { name: "HUB", class_name: "HubDO" },
      { name: "BOT", class_name: "BotDO" },
    ]);

    const migrations = config.migrations as Array<{
      tag: string;
      new_sqlite_classes: string[];
    }>;
    expect(migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["HubDO", "BotDO"] }]);

    // The AI binding is required by the Cloudflare AI Gateway connection.
    expect(config.ai).toEqual({ binding: "AI" });

    const forbiddenBindings = [
      "d1_databases",
      "kv_namespaces",
      "r2_buckets",
      "queues",
      "triggers",
      "containers",
      "workflows",
      "vectorize",
    ];
    for (const key of forbiddenBindings) {
      expect(config[key]).toBeUndefined();
    }
  });
});
