import { DurableObject } from "cloudflare:workers";
import type { Origin } from "@tinybot/protocol";
import type { Env } from "./env";

/**
 * Per-bot Durable Object (v7 §3, addendum 2026-12-16).
 *
 * Hosts the TypeScript Pi harness agent loop for a single bot and isolates
 * its SQLite transcript, sessions, and execution context.
 */
export class BotDO extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") {
      return Response.json({
        ok: true,
        object: "BotDO",
        supportedOrigins: ["chat", "routine"] satisfies readonly Origin[],
      });
    }
    return new Response("Not Found", { status: 404 });
  }
}
