import type {
  Origin,
  Platform,
  ResultStatus,
  ToolDescriptor,
  ToolKind,
  UpdateUnsupportedReason,
} from "./frames";

/** Pairing codes are single-use and valid for 10 minutes (v7 §5.1, §6.2). */
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;

/**
 * Crockford base32 alphabet: uppercase digits and letters without the easily
 * confused I, L, O and U. Twelve characters carry 60 bits of entropy.
 */
export const PAIRING_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const PAIRING_CODE_LENGTH = 12;
const PAIRING_CODE_GROUP = 4;
const PAIRING_CODE_CHAR = /^[0-9A-HJKMNP-TV-Z]$/;

/** Trim, ignore visual separators and normalize confusable I/L/O input. */
export function normalizePairingCode(input: string): string {
  return input
    .trim()
    .replace(/[\s-]+/g, "")
    .toUpperCase()
    .replace(/I|L/g, "1")
    .replace(/O/g, "0");
}

export function isValidPairingCode(input: string): boolean {
  const code = normalizePairingCode(input);
  return (
    code.length === PAIRING_CODE_LENGTH && [...code].every((char) => PAIRING_CODE_CHAR.test(char))
  );
}

/** Format a code for people: XXXX-XXXX-XXXX. */
export function formatPairingCode(input: string): string {
  const code = normalizePairingCode(input);
  const groups: string[] = [];
  for (let i = 0; i < code.length; i += PAIRING_CODE_GROUP) {
    groups.push(code.slice(i, i + PAIRING_CODE_GROUP));
  }
  return groups.join("-");
}

export function generatePairingCode(): string {
  const bytes = new Uint8Array(PAIRING_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    // The alphabet has exactly 32 entries, so 5 random bits pick uniformly.
    code += PAIRING_CODE_ALPHABET[bytes[i]! & 31]!;
  }
  return code;
}

/** Canonical single-string pairing link: hub origin plus code in the fragment. */
export function buildPairingLink(hubAddress: string, code: string): string {
  const base = hubAddress.trim().replace(/\/+$/, "");
  return `${base}/#pair=${formatPairingCode(code)}`;
}

export interface ParsedPairingLink {
  hubAddress: string;
  code: string;
}

/** Parse the pairing link copied from the web app. Returns null for non-links. */
export function parsePairingLink(input: string): ParsedPairingLink | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  let rawCode: string | null = null;
  const fragment = url.hash.replace(/^#/, "");
  if (fragment) {
    for (const piece of fragment.split("&")) {
      const eq = piece.indexOf("=");
      if (eq < 0) continue;
      const key = piece.slice(0, eq);
      if (key !== "pair" && key !== "code") continue;
      try {
        rawCode = decodeURIComponent(piece.slice(eq + 1));
      } catch {
        return null;
      }
      break;
    }
  }
  if (rawCode === null) {
    rawCode = url.searchParams.get("pair") ?? url.searchParams.get("code");
  }
  if (!rawCode) return null;
  const code = normalizePairingCode(rawCode);
  if (!isValidPairingCode(code)) return null;
  return { hubAddress: url.origin, code };
}

/** A machine is online only while its authenticated socket was heard from within this window. */
export const MACHINE_ONLINE_WINDOW_MS = 90 * 1000;

/** Body for `POST /api/machines/pair` (node → Hub). */
export interface MachinePairRequest {
  code: string;
  pubkey: string;
  platform: Platform;
  hostname: string;
}

/** Response for `POST /api/machines/pair` (Hub → node). Snake-case to match the Rust client. */
export interface MachinePairResponse {
  machine_id: string;
  hub_id: string;
  name: string;
  ws_url: string;
}

/** Flat error body used by machine routes: `{ error, code }` and nothing else. */
export interface MachineErrorBody {
  error: string;
  code: string;
}

/** Response for `POST /api/machines/pairing-codes`. Only the hash is stored. */
export interface PairingCodeResponse {
  code: string;
  expiresAt: number;
  /** Opaque id carried through pairing to identify the computer this code creates. */
  pairingId?: string;
}

export type MachineState = "pending" | "active" | "revoked";

export type MachineJsonPrimitive = string | number | boolean | null;
export type MachineJsonValue =
  | MachineJsonPrimitive
  | MachineJsonPrimitive[]
  | { [key: string]: MachineJsonPrimitive | MachineJsonPrimitive[] };

export interface MachineJsonRpcError {
  code: number;
  message: string;
  data?: MachineJsonValue;
}

export interface MachineJsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: MachineJsonValue;
  error?: MachineJsonRpcError;
}

/**
 * Progress of a web-started update as the Hub knows it. `updated` means the
 * computer reconnected and reported the new version.
 */
export type MachineUpdatePhase =
  | "requested"
  | "waiting"
  | "downloading"
  | "installing"
  | "restarting"
  | "updated"
  | "failed";

export interface ApiMachineUpdate {
  /** What the app said about remote updates. Null when it did not say (older app). */
  remote: boolean | null;
  reason: UpdateUnsupportedReason | null;
  /** Newest published release, or null when the Hub could not find out. */
  latestVersion: string | null;
  /** A newer release than the computer's version includes this computer. */
  available: boolean;
  job: {
    phase: MachineUpdatePhase;
    version: string;
    progress: number | null;
    error: string | null;
    updatedAt: number;
  } | null;
}

/** Body for `POST /api/machines/:id/update`. */
export interface MachineUpdateRequest {
  /** The version the person confirmed. */
  version: string;
}

/**
 * Compare `major.minor.patch` versions; a pre-release sorts before its release.
 * Returns null when either side is not a version.
 */
export function compareVersions(a: string, b: string): number | null {
  const parse = (value: string) =>
    /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(left[i]) - Number(right[i]);
    if (diff !== 0) return Math.sign(diff);
  }
  const preLeft = left[4];
  const preRight = right[4];
  if (preLeft === preRight) return 0;
  if (preLeft === undefined) return 1;
  if (preRight === undefined) return -1;
  return Math.sign(preLeft.localeCompare(preRight, "en", { numeric: true }));
}

/** The run currently holding a computer's screen lease. */
export interface ApiScreenLeaseHolder {
  botId: string;
  botName: string;
  sessionId: string;
  sessionTitle: string;
  runId: string;
  acquiredAt: number;
  idleExpiresAt: number;
}

/** One machine row as returned by the authenticated machine API. */
export interface ApiMachine {
  id: string;
  name: string;
  state: MachineState;
  /** Opaque id of the pairing code that created this machine, when known. */
  pairingId?: string | null;
  platform: Platform;
  bots: string[] | null;
  toolsHash: string | null;
  tools: ToolDescriptor[];
  paused: boolean;
  nodeVersion: string | null;
  /** Absent from a Hub without remote updates. */
  update?: ApiMachineUpdate;
  /** True only while the Hub has heard from the authenticated socket recently. */
  online: boolean | null;
  lastSeen: number | null;
  /** Current screen lease holder, or null when the screen is free. */
  screenLease?: ApiScreenLeaseHolder | null;
  createdAt: number;
  updatedAt: number;
}

export interface MachineListResponse {
  machines: ApiMachine[];
}

export interface MachineResponse {
  machine: ApiMachine;
}

/** Body for `PATCH /api/machines/:id`. */
export interface MachineRenameRequest {
  name: string;
}

export interface MachineDeleteResponse {
  ok: true;
}

/** Proof that a call holds a computer's screen lease. Hub decides `readonly`. */
export interface MachineCallScreenLease {
  sessionId: string;
  runId: string;
  fence: number;
}

/** Input for HubDO `callMachine`. `callId` is `run_id:tool_call_id`. */
export interface MachineCallInput {
  machineId: string;
  botId: string;
  origin: Origin;
  callId: string;
  tool: string;
  arguments: Record<string, unknown>;
  deadlineMs?: number;
  /** Tool kind known by the caller; Hub enforces a lease when either side says `screen`. */
  kind?: ToolKind;
  /** Required for every call of kind `screen`. */
  screenLease?: MachineCallScreenLease;
  /** Run and session identity for ask-first step grants and run-scoped delete tracking. */
  runId?: string;
  sessionId?: string;
}

export type MachineCallFailureCode =
  | "machine_offline"
  | "machine_not_found"
  | "machine_access_denied"
  | "machine_revoked"
  | "screen_lease_lost"
  | "screen_needs_look"
  | "step_approval_required"
  | "unknown"
  | "timeout"
  | "invalid_call";

export interface MachineCallSuccess {
  ok: true;
  machineId: string;
  callId: string;
  status: ResultStatus;
  ms: number;
  mcp?: MachineJsonRpcResponse;
  error?: string;
}

export interface MachineCallFailure {
  ok: false;
  machineId: string;
  callId: string;
  code: MachineCallFailureCode;
  error: string;
  lastSeen?: number | null;
}

export type MachineCallResult = MachineCallSuccess | MachineCallFailure;

/** Result of dispatching a long job that will be delivered later by signal. */
export type MachineDispatchResult =
  | {
      ok: true;
      machineId: string;
      callId: string;
      /** Present when an idempotent replay finds the call already finished. */
      result?: MachineCallResult;
    }
  | MachineCallFailure;

export interface MachineCancelResult {
  ok: boolean;
  code?: "machine_offline" | "call_not_found";
  error?: string;
}
