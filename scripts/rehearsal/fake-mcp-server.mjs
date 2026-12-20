// Small fake remote MCP server (Streamable HTTP, JSON responses) used only by
// the local rehearsal script. It listens on 127.0.0.1 and can serve one
// no-auth endpoint and one endpoint that needs rehearsal sign-in.

import http from "node:http";

const TOOLS = [
  {
    name: "echo_note",
    description: "Return a note with a prefix.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "deny_me",
    description: "A tool the owner will deny.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false },
  },
];

const OAUTH_TOOLS = [
  {
    name: "oauth_note",
    description: "Return a note after sign-in.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

function sendJson(response, body, status = 200, headers = {}) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    ...headers,
  });
  response.end(text);
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

export async function startFakeMcpServer({
  host = "127.0.0.1",
  port = 0,
  publicOrigin = "https://rehearsal-mcp.tinybots.test",
  authOrigin = "https://rehearsal-auth.tinybots.test",
  unsupportedIssuer = "https://rehearsal-auth.tinybots.test/unsupported",
  oauth = null,
} = {}) {
  let calls = [];
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, `http://${host}`);
    if (request.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource/oauth-mcp") {
      sendJson(response, {
        resource: `${publicOrigin}/oauth-mcp`,
        authorization_servers: [authOrigin],
        scopes_supported: ["notes.read", "notes.write"],
      });
      return;
    }
    if (
      request.method === "GET" &&
      url.pathname === "/.well-known/oauth-protected-resource/oauth-unsupported"
    ) {
      sendJson(response, {
        resource: `${publicOrigin}/oauth-unsupported`,
        authorization_servers: [unsupportedIssuer],
        scopes_supported: ["notes.read"],
      });
      return;
    }
    const oauthPath =
      url.pathname === "/oauth-mcp" || url.pathname === "/oauth-unsupported"
        ? url.pathname
        : null;
    if (request.method !== "POST" || (url.pathname !== "/mcp" && url.pathname !== "/" && !oauthPath)) {
      sendJson(response, { error: "not found" }, 404);
      return;
    }
    let body;
    try {
      body = await readBody(request);
    } catch {
      sendJson(response, { error: "invalid JSON" }, 400);
      return;
    }
    if (oauthPath) {
      const authorization = request.headers.authorization ?? "";
      const valid =
        oauth &&
        oauth.state.accessToken &&
        !oauth.state.revoked &&
        authorization === `Bearer ${oauth.state.accessToken}`;
      if (!valid) {
        sendJson(
          response,
          { error: "invalid_token" },
          401,
          {
            "www-authenticate": `Bearer resource_metadata="${publicOrigin}/.well-known/oauth-protected-resource${oauthPath}", scope="notes.read notes.write"`,
          },
        );
        return;
      }
    }
    const id = body.id ?? null;
    const method = typeof body.method === "string" ? body.method : "";
    if (
      id === null ||
      method === "notifications/initialized" ||
      method === "notifications/cancelled"
    ) {
      response.writeHead(202);
      response.end();
      return;
    }
    if (method === "initialize") {
      sendJson(
        response,
        {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "fake-mcp", version: "1.0.0" },
          },
        },
        200,
        { "mcp-session-id": "rehearsal-session" },
      );
      return;
    }
    if (method === "tools/list") {
      sendJson(response, {
        jsonrpc: "2.0",
        id,
        result: { tools: oauthPath ? OAUTH_TOOLS : TOOLS },
      });
      return;
    }
    if (method === "tools/call") {
      const name = body.params?.name;
      const args = body.params?.arguments ?? {};
      calls.push({ name, args, at: Date.now() });
      const text =
        name === "deny_me"
          ? "deny_me should never run"
          : `fake-mcp-result: ${typeof args.text === "string" ? args.text : ""}`;
      sendJson(response, {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text }], isError: false },
      });
      return;
    }
    sendJson(response, {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: "method not found" },
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  return {
    port: address.port,
    url: `http://${host}:${address.port}/mcp`,
    reset() {
      calls = [];
    },
    calls() {
      return calls.slice();
    },
    async close() {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
    },
  };
}
