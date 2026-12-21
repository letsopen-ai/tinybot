// Small fake OpenAI-compatible model server used only by scripts/rehearse.mjs.
// It listens on 127.0.0.1 and returns scripted text or tool calls per request.
// Production address checks stay untouched: the temporary dev entry redirects
// the fake public test origin to this loopback server.

import http from "node:http";

function sseChunk(delta, finishReason = null) {
  return {
    id: "chatcmpl-rehearsal",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "fake-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

function usageChunk(usage) {
  return {
    id: "chatcmpl-rehearsal",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "fake-model",
    choices: [],
    usage,
  };
}

function textEvents(text, chunks, usage) {
  const events = [sseChunk({ role: "assistant" })];
  const pieces = Array.isArray(chunks) && chunks.length > 0
    ? chunks
    : String(text ?? "").match(/.{1,18}/gs) ?? [String(text ?? "")];
  for (const piece of pieces) events.push(sseChunk({ content: piece }));
  events.push(sseChunk({}, "stop"));
  events.push(usageChunk(usage));
  return events;
}

function toolEvents(calls, usage) {
  const events = [sseChunk({ role: "assistant" })];
  events.push(
    sseChunk({
      tool_calls: calls.map((call, index) => ({
        index,
        id: call.id || `call_${Date.now()}_${index}`,
        type: "function",
        function: {
          name: call.name,
          arguments:
            typeof call.args === "string" ? call.args : JSON.stringify(call.args ?? {}),
        },
      })),
    }),
  );
  events.push(sseChunk({}, "tool_calls"));
  events.push(usageChunk(usage));
  return events;
}

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && part.type === "text" ? part.text : ""))
      .join("");
  }
  return "";
}

function resolveTurn(turn, body) {
  if (turn.kind !== "echoLastToolResult" && turn.kind !== "echoLastToolSnippet") return turn;
  const toolResults = (body.messages || []).filter((message) => message.role === "tool");
  const last = toolResults.at(-1);
  const content = last ? textOfContent(last.content) : "(no tool result)";
  const echoed =
    turn.kind === "echoLastToolSnippet"
      ? content.slice(0, Math.max(0, Number(turn.maxChars) || 240))
      : content;
  return {
    ...turn,
    kind: "text",
    text: `${turn.prefix ?? ""}${echoed}${turn.suffix ?? ""}`,
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function startFakeModelServer({ host = "127.0.0.1", port = 0 } = {}) {
  let queue = [];
  let requestLog = [];

  async function readBody(request) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    return raw ? JSON.parse(raw) : {};
  }

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, `http://${host}`);
    try {
      if (request.method === "GET" && url.pathname === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ object: "list", data: [{ id: "fake-model", object: "model" }] }),
        );
        return;
      }
      if (request.method !== "POST" || url.pathname !== "/v1/chat/completions") {
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "not found" } }));
        return;
      }
      const body = await readBody(request);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const userTexts = messages
        .filter((message) => message.role === "user")
        .map((message) => textOfContent(message.content));
      const systemText = messages
        .filter((message) => message.role === "system" || message.role === "developer")
        .map((message) => textOfContent(message.content))
        .join("\n");
      const toolResults = messages
        .filter((message) => message.role === "tool")
        .map((message) => ({
          id: message.tool_call_id ?? null,
          content: textOfContent(message.content),
        }));
      const entry = {
        at: Date.now(),
        model: body.model,
        userTexts,
        systemText,
        toolNames: (body.tools || []).map((tool) => tool.function?.name).filter(Boolean),
        toolResults,
        messageCount: messages.length,
        lastRole: messages.at(-1)?.role,
      };
      requestLog.push(entry);

      const rawTurn = queue.shift();
      if (!rawTurn) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            error: {
              message: `fake model queue is empty (last user: ${userTexts.at(-1) ?? ""})`,
              type: "invalid_request_error",
            },
          }),
        );
        return;
      }
      const turn = resolveTurn(rawTurn, body);
      if (turn.delayMs) await sleep(turn.delayMs);
      if (turn.kind === "error") {
        response.writeHead(turn.status || 500, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            error: {
              message: turn.message || "fake model error",
              type: turn.type || "server_error",
            },
          }),
        );
        return;
      }
      const usage = turn.usage || { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 };
      const calls =
        turn.kind === "toolCall"
          ? [{ name: turn.name, args: turn.args, id: turn.id }]
          : turn.kind === "toolCalls"
            ? turn.calls
            : null;
      const events = calls ? toolEvents(calls, usage) : textEvents(turn.text, turn.chunks, usage);
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const delay = Number.isFinite(turn.chunkDelayMs) ? Math.max(0, turn.chunkDelayMs) : 0;
      for (const event of events) {
        if (response.destroyed || response.writableEnded) return;
        response.write(`data: ${JSON.stringify(event)}\n\n`);
        if (delay > 0) await sleep(delay);
      }
      if (!response.destroyed && !response.writableEnded) {
        response.write("data: [DONE]\n\n");
        response.end();
      }
    } catch (error) {
      if (!response.headersSent) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: String(error) } }));
      } else {
        response.end();
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();

  return {
    port: address.port,
    url: `http://${host}:${address.port}`,
    queue(turns) {
      queue.push(...(Array.isArray(turns) ? turns : [turns]));
      return queue.length;
    },
    reset() {
      queue = [];
      requestLog = [];
    },
    requests() {
      return requestLog;
    },
    async close() {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
    },
  };
}
