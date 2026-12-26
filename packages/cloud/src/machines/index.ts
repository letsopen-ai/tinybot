import {
  MACHINE_ONLINE_WINDOW_MS,
  PAIRING_CODE_TTL_MS,
  PLATFORMS,
  type MachineErrorBody,
  type MachinePairRequest,
  type MachinePairResponse,
  type MachineRenameRequest,
  type MachineUpdateRequest,
  type PairingCodeResponse,
  type Platform,
} from "@tinybots/protocol";
import { getHub } from "../auth/session";
import { resolveWebAuthnConfig } from "../auth/webauthn";
import type { Env } from "../env";
import { DEFAULT_HUB_ID } from "../hub-do";
import { readOptionalJsonBody } from "../http/optional-json";
import {
  generatePairingCode,
  isValidEd25519Pubkey,
  isValidPairingCode,
  normalizePairingCode,
  sha256Hex,
} from "./crypto";
import { MAX_HOSTNAME_LENGTH } from "./pairing";
import { toApiMachine } from "../api-shapes";

export { MACHINE_ONLINE_WINDOW_MS, PAIRING_CODE_TTL_MS };

const MACHINES_PAIR_PATH = "/api/machines/pair";
const PAIRING_CODES_PATH = "/api/machines/pairing-codes";
const MACHINES_PATH = "/api/machines";
const NODE_WS_PATH = "/ws/node";
const MACHINE_PATH_PATTERN = /^\/api\/machines\/([^/]+)$/;
const MACHINE_UPDATE_PATTERN = /^\/api\/machines\/([^/]+)\/update$/;

export interface MachineMutatingRoute {
  method: "POST" | "PATCH" | "DELETE";
  path: string;
  access: "widening" | "free";
  match(pathname: string): boolean;
  handle(request: Request, env: Env, deviceId: string, pathname: string): Promise<Response>;
}

function decodeMachineId(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * Every mutating signed-in machine route. `handleMachineApi` dispatches
 * directly from this table, and `access-passkey-guard.test.ts` verifies both
 * this table and that no mutating branch lives outside it.
 */
export const MACHINE_MUTATING_ROUTES: readonly MachineMutatingRoute[] = [
  {
    method: "POST",
    path: "/api/machines/pairing-codes",
    access: "widening",
    match: (pathname) => pathname === PAIRING_CODES_PATH,
    handle: (request, env, deviceId) => handleCreatePairingCode(request, env, deviceId),
  },
  {
    method: "PATCH",
    path: "/api/machines/:id",
    access: "free",
    match: (pathname) => pathname !== MACHINES_PAIR_PATH && MACHINE_PATH_PATTERN.test(pathname),
    handle: async (request, env, _deviceId, pathname) => {
      const id = decodeMachineId(MACHINE_PATH_PATTERN.exec(pathname)?.[1] ?? "");
      if (!id) return errorResponse(400, "invalid_request", "invalid machine id");
      return handleRenameMachine(request, env, id);
    },
  },
  {
    method: "DELETE",
    path: "/api/machines/:id",
    access: "free",
    match: (pathname) => pathname !== MACHINES_PAIR_PATH && MACHINE_PATH_PATTERN.test(pathname),
    handle: async (_request, env, _deviceId, pathname) => {
      const id = decodeMachineId(MACHINE_PATH_PATTERN.exec(pathname)?.[1] ?? "");
      if (!id) return errorResponse(400, "invalid_request", "invalid machine id");
      return handleRemoveMachine(env, id);
    },
  },
  {
    method: "POST",
    path: "/api/machines/:id/update",
    access: "free",
    match: (pathname) => MACHINE_UPDATE_PATTERN.test(pathname),
    handle: async (request, env, _deviceId, pathname) => {
      const id = decodeMachineId(MACHINE_UPDATE_PATTERN.exec(pathname)?.[1] ?? "");
      if (!id) return errorResponse(400, "invalid_request", "invalid machine id");
      return handleUpdateMachine(request, env, id);
    },
  },
];

// Compatibility window: codes issued by the previous six-digit release can
// still be redeemed until they expire (10-minute TTL). New codes are always
// 12-character Crockford base32; remove this after the rollout window.
const LEGACY_PAIRING_CODE_PATTERN = /^\d{6}$/;

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

function errorResponse(status: number, code: string, error: string): Response {
  const body: MachineErrorBody = { error, code };
  return json(body, status);
}

function methodNotAllowed(): Response {
  return errorResponse(405, "method_not_allowed", "method not allowed");
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  return raw as Record<string, unknown>;
}

function isPlatform(value: unknown): value is Platform {
  return typeof value === "string" && (PLATFORMS as readonly string[]).includes(value);
}

function pairingErrorStatus(code: string): number {
  switch (code) {
    case "pairing_code_not_found":
      return 401;
    case "pairing_code_used":
    case "machine_name_taken":
      return 409;
    case "pairing_code_expired":
      return 410;
    case "pairing_rate_limited":
      return 429;
    default:
      return 400;
  }
}

function hubErrorStatus(code: string): number {
  switch (code) {
    case "machine_not_found":
      return 404;
    case "machine_name_taken":
    case "machine_revoked":
    case "no_passkey":
      return 409;
    case "passkey_unavailable":
      return 503;
    case "passkey_proof_required":
    case "passkey_proof_invalid":
    case "passkey_step_required":
    case "approval_delegation_invalid":
    case "approval_window_invalid":
      return 403;
    default:
      return 400;
  }
}

function hubIdFor(env: Env): string {
  return env.HUB_ID ?? DEFAULT_HUB_ID;
}

function buildNodeWsUrl(request: Request, env: Env): string {
  const url = new URL(request.url);
  const host = env.PUBLIC_HOST?.trim() || url.host;
  const scheme = url.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${host}${NODE_WS_PATH}`;
}

async function handlePair(request: Request, env: Env): Promise<Response> {
  const body = await readJsonObject(request);
  if (!body) {
    return errorResponse(400, "invalid_request", "request body must be a JSON object");
  }
  const rawCode = body.code;
  const rawPubkey = body.pubkey;
  const rawPlatform = body.platform;
  const rawHostname = body.hostname;
  const normalizedCode = typeof rawCode === "string" ? normalizePairingCode(rawCode) : "";
  if (!isValidPairingCode(normalizedCode) && !LEGACY_PAIRING_CODE_PATTERN.test(normalizedCode)) {
    return errorResponse(
      400,
      "invalid_request",
      "pairing code must be 12 characters from the pairing-code alphabet",
    );
  }
  if (typeof rawPubkey !== "string" || !isValidEd25519Pubkey(rawPubkey)) {
    return errorResponse(
      400,
      "invalid_pubkey",
      "pubkey must be a 32-byte raw Ed25519 public key in base64url",
    );
  }
  if (!isPlatform(rawPlatform)) {
    return errorResponse(400, "invalid_platform", "platform must be macos, windows or linux");
  }
  if (
    typeof rawHostname !== "string" ||
    rawHostname.trim().length === 0 ||
    rawHostname.length > MAX_HOSTNAME_LENGTH
  ) {
    return errorResponse(400, "invalid_request", "hostname is required");
  }
  const pairRequest: MachinePairRequest = {
    code: normalizedCode,
    pubkey: rawPubkey,
    platform: rawPlatform,
    hostname: rawHostname.trim(),
  };
  const codeHash = await sha256Hex(pairRequest.code);
  const hub = getHub(env);
  const result = await hub.redeemPairingCode({
    codeHash,
    pubkey: pairRequest.pubkey,
    platform: pairRequest.platform,
    hostname: pairRequest.hostname,
  });
  if (!result.ok) {
    return errorResponse(pairingErrorStatus(result.code), result.code, result.error);
  }
  const response: MachinePairResponse = {
    machine_id: result.machine.id,
    hub_id: hubIdFor(env),
    name: result.machine.name,
    ws_url: buildNodeWsUrl(request, env),
  };
  return json(response, 200);
}

/**
 * Public machine endpoints (no device cookie): pairing code redemption and the
 * desktop node WebSocket. Authentication is the single-use code / Ed25519
 * signed challenge. Returns null when the path is not handled here.
 */
export async function handleMachinePublic(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.pathname === MACHINES_PAIR_PATH) {
    if (request.method !== "POST") {
      return methodNotAllowed();
    }
    try {
      return await handlePair(request, env);
    } catch {
      return errorResponse(500, "internal_error", "internal error");
    }
  }
  if (url.pathname === NODE_WS_PATH) {
    if (request.method !== "GET") {
      return methodNotAllowed();
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return errorResponse(426, "upgrade_required", "expected WebSocket upgrade");
    }
    const hub = getHub(env);
    return hub.fetch(request);
  }
  return null;
}

async function handleCreatePairingCode(
  request: Request,
  env: Env,
  deviceId: string,
): Promise<Response> {
  const optional = await readOptionalJsonBody(request);
  if (optional.body === null) {
    return errorResponse(400, "invalid_request", "request body must be a JSON object");
  }
  const hub = getHub(env);
  const now = Date.now();
  const expiresAt = now + PAIRING_CODE_TTL_MS;
  const site = resolveWebAuthnConfig(request, env);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generatePairingCode();
    const pairingId = `pair_${crypto.randomUUID()}`;
    const codeHash = await sha256Hex(normalizePairingCode(code));
    const created = await hub.createPairingCode(
      { codeHash, pairingId, expiresAt, createdAt: now },
      { deviceId, proof: optional.body.proof, site },
    );
    if (!created.ok) {
      return errorResponse(hubErrorStatus(created.code), created.code, created.error);
    }
    const body: PairingCodeResponse = { code, expiresAt, pairingId };
    return json(body, 201);
  }
  return errorResponse(500, "internal_error", "internal error");
}

async function handleListMachines(env: Env): Promise<Response> {
  const hub = getHub(env);
  await hub.refreshRelease();
  const machines = await hub.listMachineInfo();
  return json({ machines: machines.map(toApiMachine) });
}

async function handleRenameMachine(
  request: Request,
  env: Env,
  machineId: string,
): Promise<Response> {
  const body = await readJsonObject(request);
  const name = body?.name;
  if (typeof name !== "string") {
    return errorResponse(400, "invalid_request", "name is required");
  }
  const requestBody: MachineRenameRequest = { name };
  const hub = getHub(env);
  const renamed = await hub.tryRenameMachine(machineId, requestBody.name);
  if (!renamed.ok) {
    return errorResponse(hubErrorStatus(renamed.code), renamed.code, renamed.error);
  }
  const machine = await hub.getMachineInfo(machineId);
  if (!machine) {
    return errorResponse(404, "machine_not_found", "machine does not exist");
  }
  return json({ machine: toApiMachine(machine) });
}

async function handleRemoveMachine(env: Env, machineId: string): Promise<Response> {
  const hub = getHub(env);
  const removed = await hub.tryRemoveMachine(machineId);
  if (!removed.ok) {
    return errorResponse(hubErrorStatus(removed.code), removed.code, removed.error);
  }
  return json({ ok: true });
}

async function handleUpdateMachine(
  request: Request,
  env: Env,
  machineId: string,
): Promise<Response> {
  const body = await readJsonObject(request);
  // Only the confirmed version is read. There is deliberately no way to say
  // where an update comes from.
  const version = body?.version;
  if (typeof version !== "string" || version.length === 0 || version.length > 64) {
    return errorResponse(400, "invalid_request", "version is required");
  }
  const requestBody: MachineUpdateRequest = { version };
  const hub = getHub(env);
  const result = await hub.requestMachineUpdate(machineId, requestBody.version);
  if (!result.ok) {
    return errorResponse(result.status, result.code, result.error);
  }
  const machine = await hub.getMachineInfo(machineId);
  if (!machine) {
    return errorResponse(404, "machine_not_found", "machine does not exist");
  }
  return json({ machine: toApiMachine(machine) }, 202);
}

/**
 * Signed-in device machine API: pairing-code creation, list, rename and remove.
 * The Worker calls this only after device-cookie authentication.
 */
export async function handleMachineApi(
  request: Request,
  env: Env,
  _ctx: ExecutionContext,
  auth: { deviceId: string },
): Promise<Response | null> {
  if (!auth || typeof auth.deviceId !== "string" || auth.deviceId.length === 0) {
    return errorResponse(401, "unauthorized", "unauthorized");
  }
  const url = new URL(request.url);
  try {
    if (url.pathname === MACHINES_PAIR_PATH) {
      return null;
    }
    if (url.pathname === MACHINES_PATH) {
      if (request.method !== "GET") {
        return methodNotAllowed();
      }
      return await handleListMachines(env);
    }
    const route = MACHINE_MUTATING_ROUTES.find(
      (candidate) => candidate.method === request.method && candidate.match(url.pathname),
    );
    if (route) {
      return await route.handle(request, env, auth.deviceId, url.pathname);
    }
    if (MACHINE_MUTATING_ROUTES.some((candidate) => candidate.match(url.pathname))) {
      return methodNotAllowed();
    }
    return null;
  } catch {
    return errorResponse(500, "internal_error", "internal error");
  }
}
