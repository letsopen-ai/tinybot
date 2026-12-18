import { DurableObject } from "cloudflare:workers";
import { parseFrameJson, type Frame, type ToolDescriptor } from "@tinybot/protocol";
import type { Env } from "./env";

/**
 * Singleton Hub Durable Object (v7 §3).
 *
 * Owns SQLite primary data, machine registry, reported tool-list cache,
 * Tool Broker, per-machine queues, and outbound node WebSocket sessions.
 */
export class HubDO extends DurableObject<Env> {
  private readonly cachedTools = new Map<string, readonly ToolDescriptor[]>();

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") {
      return Response.json({
        ok: true,
        object: "HubDO",
        cachedMachines: this.cachedTools.size,
      });
    }
    return new Response("Not Found", { status: 404 });
  }

  /**
   * Validates an incoming thin-envelope text frame from a desktop node.
   */
  parseNodeMessage(raw: string): Frame {
    return parseFrameJson(raw);
  }
}
