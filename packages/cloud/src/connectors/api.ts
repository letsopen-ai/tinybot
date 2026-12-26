import type { ApiApprovalDecision, ApiConnector } from "@tinybots/protocol";
import type { Env } from "../env";
import type { HubOutcome } from "../hub-do";
import { getHub } from "../auth/session";
import { resolveWebAuthnConfig } from "../auth/webauthn";
import { readOptionalJsonBody } from "../http/optional-json";
import { HubError, type ApprovalRecord } from "../hub/store";
import { isApprovalDecision, toApiApproval } from "./approval";

/**
 * Every mutating connector route, classified for the walk-the-table guard test.
 * An unlisted route fails `access-passkey-guard.test.ts`.
 */
export const CONNECTOR_MUTATING_ROUTES = [
  { method: "POST", path: "/api/connectors", access: "widening" },
  { method: "PATCH", path: "/api/connectors/:id", access: "widening-if-changed" },
  { method: "PUT", path: "/api/connectors/:id", access: "widening-if-changed" },
  { method: "DELETE", path: "/api/connectors/:id", access: "free" },
  { method: "POST", path: "/api/connectors/:id/test", access: "free" },
  { method: "POST", path: "/api/connectors/:id/refresh", access: "free" },
  { method: "POST", path: "/api/connectors/:id/sign-in", access: "widening" },
  { method: "POST", path: "/api/connectors/:id/sign-out", access: "free" },
  { method: "PUT", path: "/api/connectors/:id/bots/:botId", access: "widening-if-enabled" },
  { method: "PATCH", path: "/api/connectors/:id/bots/:botId", access: "widening-if-enabled" },
  {
    method: "PUT",
    path: "/api/connectors/:id/bots/:botId/tools/:toolName",
    access: "widening-if-allow",
  },
  {
    method: "PATCH",
    path: "/api/connectors/:id/bots/:botId/tools/:toolName",
    access: "widening-if-allow",
  },
] as const;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers });
}

function outcomeResponse(outcome: HubOutcome<ApiConnector>, status = 200): Response {
  return outcome.ok
    ? json({ connector: outcome.result }, status)
    : json(errorBody(outcome.code, outcome.error), statusForCode(outcome.code));
}

function errorBody(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}

function statusForCode(code: string): number {
  if (code.endsWith("_not_found")) return 404;
  if (
    code === "approval_already_resolved" ||
    code === "approval_changed" ||
    code === "approval_pending" ||
    code === "run_ended" ||
    code === "no_passkey"
  ) {
    return 409;
  }
  if (code === "passkey_unavailable") return 503;
  if (
    code.startsWith("approval_proof_") ||
    code === "approval_delegation_invalid" ||
    code === "approval_window_invalid" ||
    code.startsWith("passkey_proof_")
  ) {
    return 403;
  }
  return 400;
}

function statusForError(error: unknown): { code: string; message: string; status: number } | null {
  if (error instanceof HubError) {
    return { code: error.code, message: error.message, status: statusForCode(error.code) };
  }
  const raw = error as { code?: unknown; message?: unknown } | null;
  if (raw && typeof raw.code === "string") {
    const code = raw.code;
    return {
      code,
      message: typeof raw.message === "string" ? raw.message : code,
      status: statusForCode(code),
    };
  }
  return null;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("body must be an object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new HubError("invalid_setting", "request body must be valid JSON");
  }
}

function rawString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizeDecision(value: unknown): ApiApprovalDecision | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().toLowerCase().replace(/[-\s]+/g, "_");
  if (
    cleaned === "allow_once" ||
    cleaned === "allow" ||
    cleaned === "once" ||
    cleaned === "approve_once" ||
    cleaned === "approved"
  ) {
    return "allow_once";
  }
  if (
    cleaned === "always_allow" ||
    cleaned === "always" ||
    cleaned === "allow_always" ||
    cleaned === "always_approve"
  ) {
    return "always_allow";
  }
  if (cleaned === "deny" || cleaned === "denied" || cleaned === "reject") {
    return "deny";
  }
  return null;
}

/**
 * Routes for remote connectors and connector approvals. Returns null for any
 * path outside this feature so handleApi can continue its own routing.
 */
export async function handleConnectorApi(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  parts: string[],
  method: string,
  auth?: { deviceId: string },
): Promise<Response | null> {
  void ctx;
  const isConnectorPath = parts[1] === "connectors";
  const isApprovalPath =
    parts[1] === "bots" && parts[3] === "approvals" && parts.length >= 4;
  if (!isConnectorPath && !isApprovalPath) return null;
  const hub = getHub(env);

  try {
    if (isConnectorPath) {
      if (parts.length === 2) {
        if (method === "GET") {
          const connectors = await hub.listConnectors();
          return json({ connectors });
        }
        if (method === "POST") {
          if (!auth) return json(errorBody("unauthorized", "unauthorized"), 401);
          const body = await readBody(request);
          const name = rawString(body.name) ?? "";
          const url = rawString(body.url) ?? "";
          const authKind = body.authKind ?? "none";
          const token = stringField(body.token) ?? stringField(body.accessToken);
          const headerName = rawString(body.headerName);
          const headerValue = rawString(body.headerValue);
          const enableBotId = stringField(body.enableBotId);
          const created = await hub.createConnector(
            {
              name,
              url,
              authKind,
              ...(token !== undefined ? { token } : {}),
              ...(headerName !== undefined ? { headerName } : {}),
              ...(headerValue !== undefined ? { headerValue } : {}),
              ...(enableBotId !== undefined ? { enableBotId } : {}),
            },
            {
              deviceId: auth.deviceId,
              proof: body.proof,
              site: resolveWebAuthnConfig(request, env),
            },
          );
          return outcomeResponse(created as HubOutcome<ApiConnector>, 201);
        }
        return json(errorBody("method_not_allowed", "method not allowed"), 405);
      }

      if (parts.length === 3) {
        const id = parts[2]!;
        if (method === "GET") {
          return json({ connector: await hub.getConnector(id) });
        }
        if (method === "PATCH" || method === "PUT") {
          if (!auth) return json(errorBody("unauthorized", "unauthorized"), 401);
          const body = await readBody(request);
          const patch: Parameters<typeof hub.updateConnector>[1] = {};
          if (Object.hasOwn(body, "name")) patch.name = rawString(body.name) ?? "";
          if (Object.hasOwn(body, "url")) patch.url = rawString(body.url) ?? "";
          if (Object.hasOwn(body, "authKind")) patch.authKind = body.authKind;
          const token = stringField(body.token) ?? stringField(body.accessToken);
          if (Object.hasOwn(body, "token") || Object.hasOwn(body, "accessToken")) {
            if (token !== undefined) patch.token = token;
          }
          if (Object.hasOwn(body, "headerName")) {
            patch.headerName = rawString(body.headerName);
          }
          if (Object.hasOwn(body, "headerValue")) {
            const headerValue = rawString(body.headerValue);
            if (headerValue !== undefined && headerValue !== "") patch.headerValue = headerValue;
          }
          const enableBotId = stringField(body.enableBotId);
          if (enableBotId !== undefined) patch.enableBotId = enableBotId;
          const updated = await hub.updateConnector(id, patch, {
            deviceId: auth.deviceId,
            proof: body.proof,
            site: resolveWebAuthnConfig(request, env),
          });
          return outcomeResponse(updated as HubOutcome<ApiConnector>);
        }
        if (method === "DELETE") {
          await hub.deleteConnector(id);
          return json({ deleted: true });
        }
        return json(errorBody("method_not_allowed", "method not allowed"), 405);
      }

      if (parts.length === 4 && (parts[3] === "test" || parts[3] === "refresh")) {
        if (method !== "POST") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        const connector = await hub.refreshConnector(
          parts[2]!,
          new URL(request.url).origin,
        );
        return json({ connector });
      }

      if (parts.length === 4 && parts[3] === "sign-in") {
        if (method !== "POST") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        if (!auth) {
          return json(errorBody("unauthorized", "unauthorized"), 401);
        }
        const optional = await readOptionalJsonBody(request);
        if (optional.body === null) {
          return json(errorBody("invalid_setting", "request body must be valid JSON"), 400);
        }
        const result = await hub.beginConnectorSignIn(
          parts[2]!,
          {
            deviceId: auth.deviceId,
            proof: optional.body.proof,
            site: resolveWebAuthnConfig(request, env),
          },
          new URL(request.url).origin,
        );
        if (!result.ok) {
          return json(errorBody(result.code, result.error), statusForCode(result.code));
        }
        return json(
          { authorizationUrl: result.result.authorizationUrl },
          200,
          { "set-cookie": result.result.setCookie },
        );
      }

      if (parts.length === 4 && parts[3] === "sign-out") {
        if (method !== "POST") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        const connector = await hub.signOutConnector(parts[2]!);
        return json({ connector });
      }

      if (parts.length === 5 && parts[3] === "bots") {
        if (method !== "PUT" && method !== "PATCH") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        if (!auth) return json(errorBody("unauthorized", "unauthorized"), 401);
        const body = await readBody(request);
        if (typeof body.enabled !== "boolean") {
          return json(errorBody("invalid_setting", "enabled must be true or false"), 400);
        }
        const updated = await hub.setConnectorBotEnabled(parts[2]!, parts[4]!, body.enabled, {
          deviceId: auth.deviceId,
          proof: body.proof,
          site: resolveWebAuthnConfig(request, env),
        });
        return outcomeResponse(updated as HubOutcome<ApiConnector>);
      }

      if (parts.length === 7 && parts[3] === "bots" && parts[5] === "tools") {
        if (method !== "PUT" && method !== "PATCH") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        if (!auth) return json(errorBody("unauthorized", "unauthorized"), 401);
        const body = await readBody(request);
        const updated = await hub.setConnectorToolPolicy(
          parts[2]!,
          parts[4]!,
          decodeURIComponent(parts[6]!),
          body.policy,
          {
            deviceId: auth.deviceId,
            proof: body.proof,
            site: resolveWebAuthnConfig(request, env),
          },
        );
        return outcomeResponse(updated as HubOutcome<ApiConnector>);
      }
    }

    if (isApprovalPath) {
      const botId = parts[2]!;
      if (parts.length === 4) {
        if (method !== "GET") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        const url = new URL(request.url);
        const status = url.searchParams.get("status");
        const approvals = await hub.listApprovals({
          botId,
          ...(status === "pending" ||
          status === "approved" ||
          status === "denied" ||
          status === "expired" ||
          status === "cancelled"
            ? { status }
            : {}),
        });
        return json({ approvals: approvals.map(toApiApproval) });
      }
      const beginning = parts.length === 6 && parts[5] === "challenge";
      if (parts.length === 5 || beginning) {
        if (method !== "POST") {
          return json(errorBody("method_not_allowed", "method not allowed"), 405);
        }
        // Every answer is tied to the signed-in device that sent it.
        if (!auth) return json(errorBody("unauthorized", "unauthorized"), 401);
        const { deviceId } = auth;
        const approvalId = parts[4]!;
        const body = await readBody(request);
        const decision = normalizeDecision(body.decision ?? body.action);
        if (!decision || !isApprovalDecision(decision)) {
          return json(
            errorBody("approval_invalid_decision", "decision must be allow_once, always_allow, or deny"),
            400,
          );
        }
        const site = resolveWebAuthnConfig(request, env);
        if (beginning) {
          if (decision === "deny") {
            return json(errorBody("approval_invalid_decision", "saying no needs no passkey"), 400);
          }
          if (!site) {
            return json(errorBody("passkey_unavailable", "passkeys do not work on this address"), 503);
          }
          const existingForChallenge = await hub.getApproval(approvalId);
          if (existingForChallenge?.kind === "step" && decision === "always_allow") {
            return json(
              errorBody("approval_invalid_decision", "step approvals only support allow_once or deny"),
              400,
            );
          }
          const begun = await hub.beginApproval({
            approvalId,
            botId,
            deviceId,
            decision,
            argumentsDigest: body.argumentsDigest,
            site,
          });
          if (!begun.ok) {
            return json(errorBody(begun.code, begun.error), statusForCode(begun.code));
          }
          return json({ options: begun.result });
        }
        const existing = await hub.getApproval(approvalId);
        if (!existing || existing.botId !== botId) {
          return json(errorBody("approval_not_found", `approval ${approvalId} does not exist`), 404);
        }
        if (existing.kind === "step" && decision === "always_allow") {
          return json(
            errorBody("approval_invalid_decision", "step approvals only support allow_once or deny"),
            400,
          );
        }
        const botStub = env.BOT.get(env.BOT.idFromName(botId)) as unknown as {
          applyApprovalDecision(botId: string, approvalId: string): Promise<void>;
        };
        const wakeAndReturn = async (approval: ApprovalRecord) => {
          await botStub.applyApprovalDecision(botId, approvalId);
          return json({ approval: toApiApproval(approval) });
        };
        // Repeating an answer the Hub already recorded allows nothing new. It
        // only wakes a bot that missed the first wake, so it needs no proof.
        if (existing.status !== "pending" && existing.decision === decision) {
          return wakeAndReturn(existing);
        }
        const decided = await hub.decideApproval({
          approvalId,
          botId,
          deviceId,
          decision,
          proof: body.proof,
          site,
        });
        if (decided.ok) return wakeAndReturn(decided.result);
        // A concurrent answer may have won between the read and the update. It
        // can also have used up this proof, so look at the approval first.
        const latest = await hub.getApproval(approvalId).catch(() => null);
        if (latest && latest.status !== "pending") {
          if (latest.decision === decision) return wakeAndReturn(latest);
          return json(
            errorBody("approval_already_resolved", `approval ${approvalId} is already resolved`),
            409,
          );
        }
        return json(errorBody(decided.code, decided.error), statusForCode(decided.code));
      }
    }

    return json(errorBody("not_found", "not found"), 404);
  } catch (error) {
    const known = statusForError(error);
    if (known) return json(errorBody(known.code, known.message), known.status);
    if (error instanceof Error && /must be valid JSON/.test(error.message)) {
      return json(errorBody("invalid_setting", error.message), 400);
    }
    return json(errorBody("internal_error", "internal error"), 500);
  }
}
