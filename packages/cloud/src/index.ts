import { FRAME_TYPES } from "@tinybot/protocol";
import { BotDO } from "./bot-do";
import type { Env } from "./env";
import { HubDO } from "./hub-do";

export { BotDO, HubDO };
export type { Env };

export function createHealthResponse(): Response {
  return Response.json({
    ok: true,
    service: "tinybot-cloud",
    protocolFrames: FRAME_TYPES.length,
  });
}

const worker: ExportedHandler<Env> = {
  async fetch(request: Request, _env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/healthz") {
      return createHealthResponse();
    }
    return new Response("Not Found", { status: 404 });
  },
};

export default worker;
