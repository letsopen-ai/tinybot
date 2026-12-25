import type { HubDO } from "../hub-do";
import type { DeviceRecord } from "../hub/store";
import type { Env } from "../env";
import { randomBase64Url, sha256Hex, signHmac, verifyHmac } from "./crypto";

export const HUB_INSTANCE_NAME = "hub";
export const DEVICE_COOKIE_NAME = "__Host-tinybot_session";
export const DEVICE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const COOKIE_VERSION = "v1";
const MAX_DEVICE_LABEL_LENGTH = 64;

export function getHub(env: Env): DurableObjectStub<HubDO> {
  return env.HUB.get(env.HUB.idFromName(HUB_INSTANCE_NAME));
}

export function serializeDeviceCookie(value: string, maxAgeSeconds: number): string {
  return `${DEVICE_COOKIE_NAME}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearDeviceCookie(): string {
  return serializeDeviceCookie("", 0);
}

function readDeviceCookie(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) {
    return null;
  }
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) {
      continue;
    }
    const name = part.slice(0, index).trim();
    if (name === DEVICE_COOKIE_NAME) {
      return part.slice(index + 1).trim();
    }
  }
  return null;
}

export async function createSessionCookie(
  env: Env,
  token: string,
): Promise<string | null> {
  const signingKey = env.SESSION_SIGNING_KEY;
  if (!signingKey) {
    return null;
  }
  const payload = `${COOKIE_VERSION}.${token}`;
  const signature = await signHmac(signingKey, payload);
  return serializeDeviceCookie(
    `${payload}.${signature}`,
    DEVICE_COOKIE_MAX_AGE_SECONDS,
  );
}

export function newDeviceToken(): string {
  return randomBase64Url(32);
}

export async function hashDeviceToken(token: string): Promise<string> {
  return sha256Hex(token);
}

export interface AuthenticatedDevice {
  device: DeviceRecord;
  token: string;
}

export function publicDevice(device: DeviceRecord): {
  id: string;
  label: string;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
} {
  return {
    id: device.id,
    label: device.label,
    createdAt: device.createdAt,
    lastSeenAt: device.lastSeenAt,
    revokedAt: device.revokedAt,
  };
}

export function cleanDeviceLabel(value: unknown): string {
  if (typeof value !== "string") {
    return "Device";
  }
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, MAX_DEVICE_LABEL_LENGTH);
  return cleaned || "Device";
}

export type SignInMethod =
  | { kind: "setup" }
  | { kind: "invite" }
  | { kind: "passkey"; passkeyId: string; counter: number };

/**
 * Creates a normal device row and signed device cookie. Passkey sign-in uses
 * this same path as the setup link and invites. How the device got in decides
 * what it still has to do: only a setup link may add a passkey without one.
 */
export async function issueDevice(
  env: Env,
  label: string,
  method: SignInMethod,
): Promise<{ device: DeviceRecord; setCookie: string } | null> {
  const token = newDeviceToken();
  const tokenHash = await hashDeviceToken(token);
  const hub = getHub(env);
  const device = await hub.createDevice({
    label,
    tokenHash,
    signInPasskeyId: method.kind === "passkey" ? method.passkeyId : null,
    signInPasskeyCounter: method.kind === "passkey" ? method.counter : undefined,
    passkeyStep: method.kind === "passkey" ? null : method.kind,
  });
  const setCookie = await createSessionCookie(env, token);
  if (!setCookie) {
    return null;
  }
  return { device, setCookie };
}

/**
 * Verifies the signed device cookie and loads the device row from the Hub DO.
 * A revoked device or a cookie signed with an old key is rejected.
 */
export async function authenticateRequest(
  request: Request,
  env: Env,
): Promise<AuthenticatedDevice | null> {
  const cookie = readDeviceCookie(request);
  const signingKey = env.SESSION_SIGNING_KEY;
  if (!cookie || !signingKey) {
    return null;
  }
  const parts = cookie.split(".");
  if (parts.length !== 3 || parts[0] !== COOKIE_VERSION) {
    return null;
  }
  const token = parts[1]!;
  const signature = parts[2]!;
  if (!token || !(await verifyHmac(signingKey, `${COOKIE_VERSION}.${token}`, signature))) {
    return null;
  }
  const tokenHash = await hashDeviceToken(token);
  const hub = getHub(env);
  const device = await hub.getDeviceByTokenHash(tokenHash);
  if (!device || device.revokedAt !== null) {
    return null;
  }
  return { device, token };
}

interface EventStreamBotRpc {
  closeEventStreamsForDevice(deviceId: string): Promise<number>;
}

/**
 * A signed-in browser's event WebSockets are authenticated only at upgrade.
 * Revocation must also close any already-open streams for that device so it
 * stops receiving new messages, approvals and tool output immediately. The
 * Hub owns the single app stream; the per-bot loop below is kept only for the
 * deprecated legacy event endpoint until it is removed.
 */
export async function closeDeviceEventStreams(env: Env, deviceId: string): Promise<void> {
  try {
    const hub = getHub(env);
    const closeHub = hub.closeAppEventStreamsForDevice(deviceId).catch(() => 0);
    const closeLegacy = (async () => {
      const bots = await hub.listBots();
      await Promise.all(
        bots.map(async (bot) => {
          try {
            const stub = env.BOT.get(env.BOT.idFromName(bot.id)) as unknown as EventStreamBotRpc;
            await stub.closeEventStreamsForDevice(deviceId);
          } catch {
            // Best effort: failing to reach one bot must not undo the revocation.
          }
        }),
      );
    })();
    await Promise.all([closeHub, closeLegacy]);
  } catch {
    // The device row is already revoked, so every new request fails closed.
  }
}
