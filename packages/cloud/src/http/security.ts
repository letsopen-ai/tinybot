import type { Env } from "../env";

export const LOCAL_HOST_PATTERN = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export function normalizeHost(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/\.$/, "");
}

export function jsonResponse(
  body: unknown,
  init: ResponseInit = {},
): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function jsonError(
  status: number,
  error: string,
  init: ResponseInit = {},
): Response {
  return jsonResponse({ error }, { ...init, status });
}

/**
 * Public-entry host and Origin checks (v7 §9.3). Production requires
 * PUBLIC_HOST; plain `cf dev` without it allows only localhost.
 */
export function checkHostAndOrigin(request: Request, env: Env): Response | null {
  const url = new URL(request.url);
  const expectedHost = normalizeHost(env.PUBLIC_HOST);
  const requestHost = normalizeHost(request.headers.get("host") ?? url.host);

  if (expectedHost) {
    if (requestHost !== expectedHost) {
      return jsonError(403, "invalid_host");
    }
  } else if (!LOCAL_HOST_PATTERN.test(requestHost)) {
    return jsonError(403, "invalid_host");
  }

  const origin = request.headers.get("origin");
  if (origin !== null) {
    const allowed = expectedHost
      ? [`https://${expectedHost}`]
      : [`http://${requestHost}`, `https://${requestHost}`];
    if (!allowed.includes(origin.trim().toLowerCase())) {
      return jsonError(403, "invalid_origin");
    }
  }
  return null;
}

export function buildCsp(scriptNonce?: string): string {
  const scriptSrc = scriptNonce
    ? `script-src 'self' 'nonce-${scriptNonce}'`
    : "script-src 'self'";
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' ws: wss:",
    "media-src 'self' blob:",
    "worker-src 'self'",
    // Only artifact frames. This also stops an artifact from navigating its own
    // frame to an outside site with data in the address.
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * Adds CSP and basic browser hardening to every public response. WebSocket
 * upgrade responses are returned untouched so their webSocket handle survives.
 */
export function withSecurityHeaders(
  response: Response,
  options: { scriptNonce?: string; artifactFrame?: boolean } = {},
): Response {
  if (response.webSocket) {
    return response;
  }
  const headers = new Headers(response.headers);
  if (!headers.has("content-security-policy")) {
    headers.set("content-security-policy", buildCsp(options.scriptNonce));
  }
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
  // An artifact frame carries its own stricter policies; see artifact-frame.ts.
  headers.set("x-frame-options", options.artifactFrame ? "SAMEORIGIN" : "DENY");
  if (!options.artifactFrame) {
    headers.set(
      "permissions-policy",
      "camera=(), microphone=(), geolocation=(), publickey-credentials-get=(self), publickey-credentials-create=(self)",
    );
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
