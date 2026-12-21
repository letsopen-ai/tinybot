// Small fake OAuth authorization server and sign-in page used only by the
// local rehearsal. It listens on loopback over HTTPS so Chrome can reach the
// public-shaped rehearsal host through a host-resolver rule.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";

function base64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

function sha256Base64Url(value) {
  return crypto.createHash("sha256").update(value).digest("base64url");
}

function sendJson(response, body, status = 200) {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  response.end(text);
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
  body{font:16px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;margin:0;background:#f6f5f2;color:#1d2328;display:grid;place-items:center;min-height:100vh}
  main{background:#fff;border:1px solid #dedbd4;border-radius:20px;padding:28px;max-width:360px;width:calc(100% - 40px)}
  h1{font-size:20px;margin:0 0 8px} p{color:#5c6369;margin:0 0 20px}
  a{display:block;text-align:center;text-decoration:none;padding:12px 16px;border-radius:999px;font-weight:700;margin-top:10px}
  .yes{background:#05ca47;color:#0a110c}.no{background:#f1efea;color:#1d2328}
</style></head><body><main>${body}</main></body></html>`;
}

export function createFakeOAuthState() {
  return {
    accessToken: null,
    refreshToken: null,
    revoked: false,
    tokenCount: 0,
    refreshCount: 0,
  };
}

export async function startFakeOAuthServer({
  host = "127.0.0.1",
  port = 0,
  httpPort = 0,
  key,
  cert,
  issuer,
  unsupportedIssuer,
  webUrl,
  oauthState,
} = {}) {
  const codes = new Map();
  const handle = async (request, response) => {
    const url = new URL(request.url, "https://rehearsal-auth.tinybots.test");
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      sendJson(response, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        revocation_endpoint: `${issuer}/revoke`,
        code_challenge_methods_supported: ["S256"],
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
        scopes_supported: ["notes.read", "notes.write", "offline_access"],
      });
      return;
    }
    if (url.pathname === "/.well-known/oauth-authorization-server/unsupported") {
      sendJson(response, {
        issuer: unsupportedIssuer,
        authorization_endpoint: `${unsupportedIssuer}/authorize`,
        token_endpoint: `${unsupportedIssuer}/token`,
        code_challenge_methods_supported: ["S256"],
        client_id_metadata_document_supported: false,
        authorization_response_iss_parameter_supported: true,
        scopes_supported: ["notes.read"],
      });
      return;
    }
    if (url.pathname === "/authorize" && request.method === "GET") {
      const state = url.searchParams.get("state") ?? "";
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      const clientId = url.searchParams.get("client_id") ?? "";
      const challenge = url.searchParams.get("code_challenge") ?? "";
      const resource = url.searchParams.get("resource") ?? "";
      // Act like a real server: fetch the client metadata document and check
      // the exact redirect URI it advertises.
      let clientName = "tinybots";
      try {
        const metadataResponse = await fetch(clientId);
        const metadata = await metadataResponse.json();
        if (metadata.client_id !== clientId) throw new Error("client_id mismatch");
        if (!Array.isArray(metadata.redirect_uris) || !metadata.redirect_uris.includes(redirectUri)) {
          throw new Error("redirect_uri mismatch");
        }
        if (typeof metadata.client_name === "string") clientName = metadata.client_name;
      } catch {
        response.writeHead(400, { "content-type": "text/plain" });
        response.end("Client metadata could not be checked.");
        return;
      }
      const code = `rehearsal_${crypto.randomBytes(8).toString("hex")}`;
      codes.set(code, { redirectUri, clientId, challenge, resource });
      const approve = `${redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(issuer)}`;
      const cancel = `${redirectUri}?error=access_denied&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(issuer)}`;
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(
        page(
          "Sign in",
          `<h1>Sign in to tinybots</h1><p>${clientName} wants to use Notes with your account.</p>
           <a class="yes" href="${approve.replace(/&/g, "&amp;")}">Approve</a>
           <a class="no" href="${cancel.replace(/&/g, "&amp;")}">Cancel</a>`,
        ),
      );
      return;
    }
    if (url.pathname === "/token" && request.method === "POST") {
      const params = new URLSearchParams(await readBody(request));
      if (params.get("grant_type") === "authorization_code") {
        const code = codes.get(params.get("code") ?? "");
        if (!code) return sendJson(response, { error: "invalid_grant" }, 400);
        codes.delete(params.get("code") ?? "");
        if (params.get("client_id") !== code.clientId || params.get("redirect_uri") !== code.redirectUri) {
          return sendJson(response, { error: "invalid_grant" }, 400);
        }
        if (sha256Base64Url(params.get("code_verifier") ?? "") !== code.challenge) {
          return sendJson(response, { error: "invalid_grant" }, 400);
        }
        if (params.get("resource") !== code.resource) {
          return sendJson(response, { error: "invalid_target" }, 400);
        }
        oauthState.tokenCount += 1;
        oauthState.revoked = false;
        oauthState.accessToken = `rehearsal-access-${oauthState.tokenCount}`;
        oauthState.refreshToken = `rehearsal-refresh-${oauthState.tokenCount}`;
        return sendJson(response, {
          access_token: oauthState.accessToken,
          refresh_token: oauthState.refreshToken,
          token_type: "Bearer",
          expires_in: 3600,
        });
      }
      if (params.get("grant_type") === "refresh_token") {
        oauthState.refreshCount += 1;
        if (oauthState.revoked || params.get("refresh_token") !== oauthState.refreshToken) {
          return sendJson(response, { error: "invalid_grant" }, 400);
        }
        oauthState.tokenCount += 1;
        oauthState.accessToken = `rehearsal-access-${oauthState.tokenCount}`;
        oauthState.refreshToken = `rehearsal-refresh-${oauthState.tokenCount}`;
        return sendJson(response, {
          access_token: oauthState.accessToken,
          refresh_token: oauthState.refreshToken,
          token_type: "Bearer",
          expires_in: 3600,
        });
      }
      return sendJson(response, { error: "unsupported_grant_type" }, 400);
    }
    if (url.pathname === "/revoke" && request.method === "POST") {
      const params = new URLSearchParams(await readBody(request));
      if (params.get("token") === oauthState.refreshToken || params.get("token") === oauthState.accessToken) {
        oauthState.revoked = true;
      }
      return sendJson(response, { ok: true });
    }
    if (url.pathname === "/__expire" && request.method === "POST") {
      oauthState.revoked = true;
      return sendJson(response, { ok: true });
    }
    if (url.pathname === "/__status") {
      return sendJson(response, {
        tokenCount: oauthState.tokenCount,
        refreshCount: oauthState.refreshCount,
        revoked: oauthState.revoked,
        issuer,
        webUrl,
      });
    }
    sendJson(response, { error: "not found" }, 404);
  };
  const tlsServer = https.createServer(
    { key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
    handle,
  );
  const plainServer = http.createServer(handle);
  await new Promise((resolve, reject) => {
    tlsServer.once("error", reject);
    tlsServer.listen(port, host, resolve);
  });
  await new Promise((resolve, reject) => {
    plainServer.once("error", reject);
    plainServer.listen(httpPort, host, resolve);
  });
  return {
    port: tlsServer.address().port,
    httpPort: plainServer.address().port,
    async close() {
      await Promise.all(
        [tlsServer, plainServer].map(
          (server) =>
            new Promise((resolve) => {
              server.close(resolve);
              server.closeAllConnections?.();
            }),
        ),
      );
    },
  };
}

export { http };
