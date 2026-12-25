import type { ApiLearnedSoul, ApiWorkPage } from "@tinybots/protocol";
import type { getHub } from "../auth/session";
import type { Env } from "../env";
import { type DeckCursor, decodeCursor } from "./cursor";

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function fail(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

/** For an expected refusal: 404 when it is gone, 409 when it is no longer possible. */
export function deckFailure(result: { code: string; message: string }): Response {
  return fail(result.code.endsWith("_not_found") ? 404 : 409, result.code, result.message);
}

interface BotDeckRpc {
  listWork(
    botId: string,
    input: { cursor: DeckCursor | null; limit?: number },
  ): Promise<ApiWorkPage>;
  applyUnknownResolution(botId: string, id: string): Promise<void>;
  recordSoulUndo(botId: string, runId: string, change: ApiLearnedSoul): Promise<void>;
}

/**
 * `/api/bots/:botId/{work,inbox,learned,soul-changes}`. The Worker has already
 * authenticated the owner's device.
 */
export async function handleDeckApi(
  request: Request,
  env: Env,
  hub: ReturnType<typeof getHub>,
  parts: string[],
): Promise<Response | null> {
  const [, , botId = "", section = "", rawId, action] = parts;
  if (!["work", "inbox", "learned", "soul-changes"].includes(section)) return null;
  if (!(await hub.getBot(botId))) {
    return fail(404, "bot_not_found", `bot ${botId} does not exist`);
  }
  const bot = env.BOT.get(env.BOT.idFromName(botId)) as unknown as BotDeckRpc;

  if (parts.length === 4 && section !== "soul-changes") {
    if (request.method !== "GET") return fail(405, "method_not_allowed", "method not allowed");
    const query = new URL(request.url).searchParams;
    const cursor = decodeCursor(query.get("cursor"));
    if (query.has("cursor") && !cursor) return fail(400, "invalid_cursor", "invalid cursor");
    const rawLimit = query.get("limit");
    const page = { botId, cursor, ...(rawLimit ? { limit: Number(rawLimit) } : {}) };
    if (section === "work") return json(await bot.listWork(botId, page));
    return json(section === "inbox" ? await hub.listInbox(page) : await hub.listLearned(page));
  }

  let id: string;
  try {
    id = decodeURIComponent(rawId ?? "");
  } catch {
    return fail(404, "not_found", "not found");
  }

  if (section === "inbox" && parts.length === 5) {
    if (request.method !== "POST") return fail(405, "method_not_allowed", "method not allowed");
    const body = (await request.json().catch(() => null)) as { decision?: unknown } | null;
    const decision = body?.decision;
    if (decision !== "happened" && decision !== "retry") {
      return fail(400, "invalid_decision", "decision must be happened or retry");
    }
    const result = await hub.resolveUnknownResult(botId, id, decision);
    if (!result.ok) return deckFailure(result);
    try {
      await bot.applyUnknownResolution(botId, id);
    } catch {
      // The answer is saved. Sending the same answer again finishes the job.
      return fail(503, "bot_unreachable", "Saved, but the bot did not hear it yet. Try again.");
    }
    return json(result.value);
  }

  if (section === "soul-changes" && parts.length === 6 && action === "undo") {
    if (request.method !== "POST") return fail(405, "method_not_allowed", "method not allowed");
    const result = await hub.undoSoulChange(botId, id);
    if (!result.ok) return deckFailure(result);
    const { change, runId } = result.value;
    // Other open pages learn it from this event; the soul itself is already back.
    await bot.recordSoulUndo(botId, runId, change).catch(() => undefined);
    return json({ change, soul: change.previousSoul });
  }
  return fail(404, "not_found", "not found");
}
