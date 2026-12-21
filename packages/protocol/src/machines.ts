import type { Origin, Platform, ResultStatus, ToolDescriptor } from "./frames";

/** Pairing codes are single-use and valid for 10 minutes (v7 §5.1, §6.2). */
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;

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

/** One machine row as returned by the authenticated machine API. */
export interface ApiMachine {
  id: string;
  name: string;
  state: MachineState;
  platform: Platform;
  bots: string[] | null;
  toolsHash: string | null;
  tools: ToolDescriptor[];
  paused: boolean;
  nodeVersion: string | null;
  online: boolean;
  lastSeen: number | null;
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

/** Input for HubDO `callMachine`. `callId` is `run_id:tool_call_id`. */
export interface MachineCallInput {
  machineId: string;
  botId: string;
  origin: Origin;
  callId: string;
  tool: string;
  arguments: Record<string, unknown>;
  deadlineMs?: number;
}

export type MachineCallFailureCode =
  | "machine_offline"
  | "machine_not_found"
  | "machine_access_denied"
  | "machine_revoked"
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
