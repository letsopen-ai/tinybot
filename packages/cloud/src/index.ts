import { FRAME_TYPES } from "@tinybots/protocol";
import { handleApi } from "./api";
import { authenticateRequest } from "./auth/session";
import { handleAuthRequest } from "./auth/routes";
import { BotDO } from "./bot-do";
import type { Env } from "./env";
import { HubDO } from "./hub-do";
import {
  checkHostAndOrigin,
  jsonError,
  withSecurityHeaders,
} from "./http/security";
import { isArtifactFramePath } from "./http/artifact-frame";
import { renderPasskeyResetPage, renderSetupPage } from "./http/setup-page";
import { handleMachineApi, handleMachinePublic } from "./machines";
import { handleOAuthPublic } from "./connectors/oauth";

export { BotDO, HubDO };
export type { Env };

export function createHealthResponse(): Response {
  return Response.json({
    ok: true,
    // Matches the live Worker name; see cloudflare.config.ts for why it is not renamed here.
    service: "tinybots-cloud",
    protocolFrames: FRAME_TYPES.length,
    // `deploy --reset-passkeys` checks this before it stores a code.
    passkeyReset: true,
  });
}

function isSetupPagePath(pathname: string): boolean {
  return (
    pathname === "/setup" ||
    pathname === "/setup/" ||
    pathname === "/invite" ||
    pathname === "/invite/" ||
    isPasskeyResetPath(pathname)
  );
}

function isPasskeyResetPath(pathname: string): boolean {
  return pathname === "/reset-passkeys" || pathname === "/reset-passkeys/";
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

function isAuthPath(pathname: string): boolean {
  return pathname === "/api/auth" || pathname.startsWith("/api/auth/");
}

async function serveWebAsset(request: Request, env: Env): Promise<Response> {
  if (!env.ASSETS) {
    return new Response("Not Found", { status: 404 });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { allow: "GET, HEAD" },
    });
  }
  const assetResponse = await env.ASSETS.fetch(request);
  if (assetResponse.status !== 404) {
    return assetResponse;
  }
  const indexUrl = new URL(request.url);
  indexUrl.pathname = "/index.html";
  indexUrl.search = "";
  const fallback = await env.ASSETS.fetch(
    new Request(indexUrl.toString(), {
      method: request.method,
      headers: request.headers,
    }),
  );
  return fallback.status === 404 ? assetResponse : fallback;
}

const worker: ExportedHandler<Env> = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const guard = checkHostAndOrigin(request, env);
    if (guard) {
      return withSecurityHeaders(guard);
    }

    const url = new URL(request.url);

    if (url.pathname === "/healthz") {
      if (request.method !== "GET") {
        return withSecurityHeaders(
          new Response("Method Not Allowed", {
            status: 405,
            headers: { allow: "GET" },
          }),
        );
      }
      return withSecurityHeaders(createHealthResponse());
    }

    if (isSetupPagePath(url.pathname)) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return withSecurityHeaders(
          new Response("Method Not Allowed", {
            status: 405,
            headers: { allow: "GET, HEAD" },
          }),
        );
      }
      const page = isPasskeyResetPath(url.pathname)
        ? renderPasskeyResetPage()
        : renderSetupPage();
      return withSecurityHeaders(
        new Response(request.method === "HEAD" ? null : page.html, {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
          },
        }),
        { scriptNonce: page.nonce },
      );
    }

    const publicOAuthResponse = await handleOAuthPublic(request, env);
    if (publicOAuthResponse) {
      return withSecurityHeaders(publicOAuthResponse);
    }

    const publicMachineResponse = await handleMachinePublic(request, env);
    if (publicMachineResponse) {
      return withSecurityHeaders(publicMachineResponse);
    }

    if (isApiPath(url.pathname)) {
      if (isAuthPath(url.pathname)) {
        return withSecurityHeaders(await handleAuthRequest(request, env, url));
      }
      const authenticated = await authenticateRequest(request, env);
      if (!authenticated) {
        if (url.pathname === "/api/export" && request.method === "GET") {
          return withSecurityHeaders(
            new Response(
              "Sign in to tinybots to download your data export. Open the app, sign in again, then press Download export.\n",
              {
                status: 401,
                headers: {
                  "content-type": "text/plain; charset=utf-8",
                  "cache-control": "no-store",
                },
              },
            ),
          );
        }
        return withSecurityHeaders(jsonError(401, "unauthorized"));
      }
      const machineApiResponse = await handleMachineApi(request, env, ctx, {
        deviceId: authenticated.device.id,
      });
      if (machineApiResponse) {
        return withSecurityHeaders(machineApiResponse);
      }
      const response = await handleApi(request, env, ctx, {
        deviceId: authenticated.device.id,
      });
      return withSecurityHeaders(response, {
        artifactFrame: response.ok && isArtifactFramePath(url.pathname),
      });
    }

    return withSecurityHeaders(await serveWebAsset(request, env));
  },
};

export default worker;
