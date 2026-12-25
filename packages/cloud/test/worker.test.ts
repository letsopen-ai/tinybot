import { describe, expect, it } from "vitest";
import worker, { BotDO, HubDO } from "../src/index";
import type { Env } from "../src/env";

describe("@tinybots/cloud Worker skeleton", () => {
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
      service: "tinybots-cloud",
      protocolFrames: 14,
      passkeyReset: true,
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

  it("exports HubDO and BotDO classes", () => {
    expect(typeof HubDO).toBe("function");
    expect(typeof BotDO).toBe("function");
  });
});
