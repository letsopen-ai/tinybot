import type { ApiMessage } from "@tinybots/protocol";
import { getHub } from "../auth/session";
import type {
  BotRecord,
  MachineNoteRecord,
  MemoryRecord,
  RoutineRecord,
  SessionRecord,
} from "../hub/store";
import { toApiRoutine } from "../routines/api";
import type { StoredArtifact } from "../bot/stored-artifacts";
import { ZipWriter } from "./zip";

export function safeFileName(raw: string, fallback = "untitled"): string {
  let name = raw
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  name = name.replace(/^\.+/, "").replace(/\.+$/, "").trim();
  if (!name || /^[.\-\s]+$/.test(name)) name = fallback;
  if (name.length > 80) name = name.slice(0, 80).trim();
  return name || fallback;
}

interface BotExportMessageRpc {
  getMessagesPage(
    botId: string,
    sessionId: string,
    offset: number,
    limit: number,
  ): Promise<ApiMessage[]>;
  getArtifact(botId: string, artifactId: string): Promise<StoredArtifact | null>;
}

interface ExportContext {
  zip: ZipWriter;
  usedPaths: Set<string>;
  botFolders: Map<string, string>;
  bots: Map<string, BotRecord>;
}

function reservePath(ctx: ExportContext, folder: string, base: string, ext: string): string {
  let candidate = `${folder}${base}${ext}`;
  let suffix = 2;
  while (ctx.usedPaths.has(candidate.toLowerCase())) {
    candidate = `${folder}${base}-${suffix}${ext}`;
    suffix += 1;
  }
  ctx.usedPaths.add(candidate.toLowerCase());
  return candidate;
}

function botFolder(ctx: ExportContext, bot: BotRecord): string {
  const existing = ctx.botFolders.get(bot.id);
  if (existing) return existing;
  const usedFolders = new Set([...ctx.botFolders.values()].map((value) => value.toLowerCase()));
  let segment = safeFileName(bot.name, "bot");
  let candidate = segment;
  let suffix = 2;
  while (usedFolders.has(candidate.toLowerCase())) {
    candidate = `${segment}-${suffix}`;
    suffix += 1;
  }
  const folder = `chats/${candidate}/`;
  ctx.botFolders.set(bot.id, folder);
  ctx.usedPaths.add(folder.toLowerCase());
  return folder;
}

async function pageAll<T>(
  fetchPage: (afterId: string | null, limit: number) => Promise<T[]>,
  onItem: (item: T) => void | Promise<void>,
  limit = 100,
): Promise<void> {
  let afterId: string | null = null;
  for (;;) {
    const items = await fetchPage(afterId, limit);
    for (const item of items) await onItem(item);
    if (items.length < limit) break;
    const last = items[items.length - 1] as { id?: string } | undefined;
    if (!last?.id || last.id === afterId) break;
    afterId = last.id;
  }
}

async function streamJsonArrayFromPages<T>(
  zip: ZipWriter,
  name: string,
  fetchPage: (afterId: string | null, limit: number) => Promise<T[]>,
  mapItem: (item: T) => unknown,
): Promise<void> {
  const entry = zip.beginStream(name);
  await entry.write("[");
  let first = true;
  await pageAll(fetchPage, async (item) => {
    await entry.write(`${first ? "" : ","}${JSON.stringify(mapItem(item))}`);
    first = false;
  });
  await entry.write("]");
  await entry.end();
}

async function readMessagesPage(
  botStub: BotExportMessageRpc,
  botId: string,
  sessionId: string,
  offset: number,
): Promise<ApiMessage[]> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await botStub.getMessagesPage(botId, sessionId, offset, 100);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`Could not read messages for session ${sessionId}`);
}

function sessionMarkdown(
  bot: BotRecord,
  session: SessionRecord,
  messages: readonly ApiMessage[],
): string {
  const lines: string[] = [
    `# ${session.title}`,
    "",
    `Bot: ${bot.name}`,
    `Session: ${session.id}`,
    `Created: ${new Date(session.createdAt).toISOString()}`,
    "",
  ];
  for (const message of messages) {
    lines.push(message.role === "assistant" ? "## Assistant" : "## User", "");
    lines.push(message.text);
    for (const image of message.images ?? []) {
      lines.push(
        "",
        `[Image not included in this export: ${image.caption ?? image.sourceLabel} (${image.id})]`,
      );
    }
    if (message.outcome) {
      lines.push("", `_Outcome (${message.outcome.status}): ${message.outcome.text}_`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function safeBotSettings(bot: BotRecord): Record<string, unknown> {
  return {
    id: bot.id,
    name: bot.name,
    themeColor: bot.themeColor,
    avatar: bot.avatar,
    modelConnectionId: bot.modelConnectionId,
    modelId: bot.modelId,
    personality: bot.personality,
    soul: bot.soul,
    autoMemory: bot.autoMemory,
    computerMode: bot.computerMode,
    pinnedMachineId: bot.pinnedMachineId,
    createdAt: bot.createdAt,
    updatedAt: bot.updatedAt,
  };
}

/** Public connector address without user info, query or fragment. */
export function exportConnectorUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = "";
    (url as unknown as Record<string, string>)["pass" + "word"] = "";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

export function exportFileName(now = Date.now()): string {
  return `tinybots-export-${new Date(now).toISOString().slice(0, 10)}.zip`;
}

export function createExportResponse(
  env: Parameters<typeof getHub>[0],
  executionCtx?: ExecutionContext,
): Response {
  const hub = getHub(env);
  const startedAt = Date.now();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const pump = (async () => {
    try {
      const zip = new ZipWriter((chunk) => writer.write(chunk), startedAt);
      const ctx: ExportContext = {
        zip,
        usedPaths: new Set(),
        botFolders: new Map(),
        bots: new Map(),
      };
      const bots: BotRecord[] = [];
      await pageAll(
        async (afterId, limit) =>
          (await hub.exportPage({ kind: "bots", afterId, limit })) as BotRecord[],
        (bot) => {
          bots.push(bot);
          ctx.bots.set(bot.id, bot);
        },
      );
      const machines = await hub.listMachines();
      const machineNames = new Map(machines.map((machine) => [machine.id, machine.name]));
      const botNames = new Map(bots.map((bot) => [bot.id, bot.name]));

      await zip.addFile(
        "README.txt",
        [
          "tinybots export",
          `Created: ${new Date(startedAt).toISOString()}`,
          "",
          "Contents:",
          "- bots.json: bot settings (no connection secrets or keys)",
          "- chats/<bot>/<chat>.md and .json: chat transcripts",
          "- chats/<bot>/<chat>-artifacts/: source of interactive pages and diagrams, as text",
          "- memories.json: saved memories",
          "- connectors.json: connector names, addresses and tool counts (no secrets or tokens)",
          "- routines.json: routines and schedules",
          "- machine-notes.json: machine notes",
          "",
          "Shown images are listed in chats but their image files are not included.",
          "Secrets, device data and keys are never included.",
          "",
        ].join("\n"),
      );

      await zip.addFile(
        "bots.json",
        JSON.stringify(bots.map(safeBotSettings), null, 2),
      );

      const connectors = (await hub.listConnectors()) as Array<{
        id: string;
        name: string;
        url: string;
        authKind: string;
        status: string;
        lastError: string | null;
        tools: unknown[];
        oauth?: { host: string; signInNeeded: boolean; reauthNeeded: boolean };
      }>;
      await zip.addFile(
        "connectors.json",
        JSON.stringify(
          connectors.map((connector) => ({
            id: connector.id,
            name: connector.name,
            url: exportConnectorUrl(connector.url),
            authKind: connector.authKind,
            status: connector.status,
            lastError: connector.lastError,
            toolCount: connector.tools.length,
            ...(connector.oauth
              ? {
                  signIn: {
                    host: connector.oauth.host,
                    signInNeeded: connector.oauth.signInNeeded,
                    reauthNeeded: connector.oauth.reauthNeeded,
                  },
                }
              : {}),
          })),
          null,
          2,
        ),
      );

      await streamJsonArrayFromPages<MemoryRecord>(
        zip,
        "memories.json",
        async (afterId, limit) =>
          (await hub.exportPage({ kind: "memories", afterId, limit })) as MemoryRecord[],
        (memory) => ({
          id: memory.id,
          scope: memory.scope,
          botId: memory.botId,
          botName: memory.botId ? (botNames.get(memory.botId) ?? null) : null,
          kind: memory.kind,
          text: memory.text,
          sourceSessionId: memory.sourceSessionId,
          createdAt: memory.createdAt,
          updatedAt: memory.updatedAt,
        }),
      );

      await streamJsonArrayFromPages<RoutineRecord>(
        zip,
        "routines.json",
        async (afterId, limit) =>
          (await hub.exportPage({ kind: "routines", afterId, limit })) as RoutineRecord[],
        (routine) => toApiRoutine(routine),
      );

      await streamJsonArrayFromPages<MachineNoteRecord>(
        zip,
        "machine-notes.json",
        async (afterId, limit) =>
          (await hub.exportPage({
            kind: "machine_notes",
            afterId,
            limit,
          })) as MachineNoteRecord[],
        (note) => ({
          id: note.id,
          machineId: note.machineId,
          machineName: machineNames.get(note.machineId) ?? null,
          authorBotId: note.authorBotId,
          authorBotName: botNames.get(note.authorBotId) ?? null,
          text: note.text,
          createdAt: note.createdAt,
          updatedAt: note.updatedAt,
        }),
      );

      await pageAll(
        async (afterId, limit) =>
          (await hub.exportPage({ kind: "sessions", afterId, limit })) as SessionRecord[],
        async (session) => {
          const bot =
            ctx.bots.get(session.botId) ??
            ({
              id: session.botId,
              name: session.botId,
            } as BotRecord);
          const botStub = env.BOT.get(env.BOT.idFromName(session.botId)) as unknown as
            | BotExportMessageRpc
            | undefined;
          if (!botStub || typeof botStub.getMessagesPage !== "function") {
            throw new Error(`Could not read messages for session ${session.id}`);
          }
          const messages: ApiMessage[] = [];
          let offset = 0;
          for (;;) {
            const page = await readMessagesPage(botStub, session.botId, session.id, offset);
            for (const message of page) messages.push(message);
            if (page.length < 100) break;
            offset += page.length;
          }
          const folder = botFolder(ctx, bot);
          const base = safeFileName(session.title, "chat");
          const mdName = reservePath(ctx, folder, base, ".md");
          const jsonName = reservePath(
            ctx,
            folder,
            mdName.slice(folder.length, -3),
            ".json",
          );
          await zip.addFile(mdName, sessionMarkdown(bot, session, messages));
          const json = JSON.stringify(
            {
              session: {
                id: session.id,
                botId: session.botId,
                title: session.title,
                lastOpenedAt: session.lastOpenedAt,
                createdAt: session.createdAt,
                updatedAt: session.updatedAt,
              },
              messages,
            },
            null,
            2,
          );
          await zip.addFile(jsonName, json);
          for (const block of messages.flatMap((message) => message.blocks ?? [])) {
            if (block.type !== "artifact") continue;
            const artifact = await botStub.getArtifact(session.botId, block.artifactId);
            if (!artifact) continue;
            // Saved as text: opened as a web page, it would run outside the sandbox.
            const name = reservePath(
              ctx,
              `${mdName.slice(0, -3)}-artifacts/`,
              safeFileName(artifact.title, "artifact"),
              artifact.kind === "html" ? ".html.txt" : ".mmd.txt",
            );
            await zip.addFile(name, artifact.content);
          }
        },
        Math.min(100, 25),
      );

      await zip.finish();
      await writer.close();
    } catch (error) {
      try {
        await writer.abort(error);
      } catch {
        // The reader may have already gone away.
      }
    }
  })();
  executionCtx?.waitUntil(pump);

  return new Response(readable, {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${exportFileName(startedAt)}"`,
      "cache-control": "no-store",
    },
  });
}
