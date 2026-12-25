/** Shared by the Deck suites: one real Hub, real Bot objects and a scripted model. */
import { expect } from "vitest";
import { createExecutionContext, env, runInDurableObject } from "cloudflare:test";
import type { ApiEvent, ApiInboxPage, ApiWorkItem, ApiWorkPage } from "@tinybots/protocol";
import { workElapsedMs } from "@tinybots/protocol";
import type { BotDO } from "../src/bot-do";
import { handleApi } from "../src/api/index";
import type { UnknownResultInput } from "../src/deck/store";
import { hubStub } from "./helpers";

export type Raw = ReturnType<typeof env.BOT.get>;

export async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`condition not met within ${timeoutMs}ms`);
}

export function api(
  path: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
): Promise<Response> {
  const request = new Request(`https://tinybot.test${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return handleApi(request, env, createExecutionContext(), { deviceId: "dev_deck" });
}

export const get = async <T>(path: string): Promise<T> => {
  const response = await api(path);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};

export async function setupBot(name: string, sessions = ["main"]) {
  const hub = hubStub("hub");
  const botId = `bot_deck_${name}`;
  await hub.upsertModelConnection({
    id: "ai_gateway",
    kind: "ai_gateway",
    label: "Cloudflare AI Gateway",
    configJson: JSON.stringify({ gatewayId: "test-gateway", modelId: "fake-model" }),
    status: "ready",
  });
  await hub.createBot({
    id: botId,
    name: `Deck ${name}`,
    modelConnectionId: "ai_gateway",
    modelId: "fake-model",
  });
  const raw = env.BOT.get(env.BOT.idFromName(botId));
  const ids: Record<string, string> = {};
  for (const title of sessions) {
    ids[title] = `sess_${name}_${title}`;
    await hub.createSession({ id: ids[title]!, botId, title });
  }
  await inBot(raw, async (bot) => {
    await bot.configureTestModel({ turns: [] });
    for (const title of sessions) await bot.ensureSession(botId, ids[title]!, title);
  });
  const send = async (title: string, text = "Go") => {
    const result = (await inBot(raw, (bot) =>
      bot.sendMessage({ botId, sessionId: ids[title]!, sessionTitle: title, text }),
    )) as { accepted: boolean; run: { id: string } };
    expect(result.accepted).toBe(true);
    return result.run.id;
  };
  const work = (query = "") => get<ApiWorkPage>(`/api/bots/${botId}/work${query}`);
  const find = async (runId: string): Promise<ApiWorkItem | undefined> => {
    const page = await work();
    return [...page.active, ...page.finished].find((item) => item.runId === runId);
  };
  const events = async (after = 0) =>
    (await inBot(raw, (bot) => bot.listEvents(botId, after))) as ApiEvent[];
  const inbox = (query = "") => get<ApiInboxPage>(`/api/bots/${botId}/inbox${query}`);
  return { hub, botId, raw, ids, send, work, find, events, inbox };
}

export type Setup = Awaited<ReturnType<typeof setupBot>>;

export function inBot<T>(raw: Raw, fn: (bot: BotDO, state: DurableObjectState) => Promise<T> | T): Promise<T> {
  return runInDurableObject(raw as never, async (bot: BotDO, state: DurableObjectState) =>
    fn(bot, state),
  ) as Promise<T>;
}

/** Moves the running clock back, as if `ms` had passed. */
export const rewind = (s: Setup, runId: string, ms: number) =>
  inBot(s.raw, (_bot, state) => {
    state.storage.sql.exec(
      "UPDATE bot_runs SET clock_started_at = clock_started_at - ? WHERE id = ?",
      ms,
      runId,
    );
  });

export const elapsed = (item: ApiWorkItem) => workElapsedMs(item, Date.now())!;

/** One run per chat, each parked on a held tool so it stays active. */
export async function startHeld(s: Setup, title: string): Promise<string> {
  await inBot(s.raw, async (bot) => {
    await bot.setHoldTool(null, true);
    await bot.scriptTurns([
      { kind: "toolCall", name: "current_time", args: {}, id: `call_${title}` },
      { kind: "text", text: `**${title}** is done.\nMore detail.` },
    ]);
  });
  const runId = await s.send(title);
  await waitUntil(async () => {
    const parked = await inBot(s.raw, (bot) => bot.getDebugState(s.botId));
    return parked.parkedTools.some((tool: { runId: string }) => tool.runId === runId);
  });
  return runId;
}

export const unknown = (s: Setup, n: number, extra: Partial<UnknownResultInput> = {}) => ({
  // Run ids are unique across bots, and these tests share one Hub.
  runId: `run_${s.botId}_${n}`,
  callId: `call|${n}`,
  botId: s.botId,
  sessionId: Object.values(s.ids)[0]!,
  toolName: "send_email",
  target: { kind: "connector" as const, id: "con_mail", name: "Mail" },
  summary: "Send email in Mail",
  reason: "disconnected" as const,
  createdAt: 1_000 + n,
  ...extra,
});
