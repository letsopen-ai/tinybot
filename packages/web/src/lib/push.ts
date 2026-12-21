import type { ApiPushSubscription } from "@tinybots/protocol";

/** The app destination carried by a notification click. */
export interface PushTarget {
  botId: string;
  sessionId: string;
  approvalId?: string;
}

// Kept from the pre-rebrand build so a service worker that was cached before
// the upgrade can still hand a notification click to the new page.
export const PUSH_MESSAGE_TYPE = "tinybot:open-approval";
export const RUN_MESSAGE_TYPE = "tinybot:open-chat";

export function approvalNotificationTag(approvalId: string): string {
  return `approval-${approvalId}`;
}

function readString(params: URLSearchParams, key: string): string | null {
  const value = params.get(key);
  return value && value.length > 0 && value.length <= 200 ? value : null;
}

/** Reads the notification destination from an app URL. */
export function readPushTargetFromSearch(search: string): PushTarget | null {
  const params = new URLSearchParams(search);
  const botId = readString(params, "bot");
  const sessionId = readString(params, "session");
  const approvalId = readString(params, "approval");
  if (!botId || !sessionId) return null;
  return approvalId ? { botId, sessionId, approvalId } : { botId, sessionId };
}

/** The URL a service worker opens when the app is closed. */
export function pushTargetUrl(target: PushTarget, origin: string): string {
  const url = new URL("/", origin);
  url.searchParams.set("bot", target.botId);
  url.searchParams.set("session", target.sessionId);
  if (target.approvalId) url.searchParams.set("approval", target.approvalId);
  return url.toString();
}

/** Accepts only a well-formed message from our own service worker. */
export function parsePushTargetMessage(value: unknown): PushTarget | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.type !== PUSH_MESSAGE_TYPE && record.type !== RUN_MESSAGE_TYPE) return null;
  const target = record.target;
  if (!target || typeof target !== "object" || Array.isArray(target)) return null;
  const fields = target as Record<string, unknown>;
  if (
    typeof fields.botId !== "string" ||
    typeof fields.sessionId !== "string" ||
    !fields.botId ||
    !fields.sessionId
  ) {
    return null;
  }
  if (fields.approvalId === undefined) {
    return { botId: fields.botId, sessionId: fields.sessionId };
  }
  if (typeof fields.approvalId !== "string" || !fields.approvalId) return null;
  return {
    botId: fields.botId,
    sessionId: fields.sessionId,
    approvalId: fields.approvalId,
  };
}

export type BrowserPushSupport = "supported" | "unsupported" | "ios";

/** iPhone and iPad only allow Web Push inside an installed Home Screen app. */
export function isIosWithoutHomeScreen(nav: Navigator = navigator): boolean {
  const ua = nav.userAgent ?? "";
  // iPadOS can report a Macintosh user agent. Real Mac browsers are not iPads,
  // even when touch emulation is switched on in developer tools.
  const ipadDesktopUserAgent =
    nav.platform === "MacIntel" &&
    nav.maxTouchPoints > 1 &&
    !/Chrome|Chromium|CriOS|Edg|OPR|Android/.test(ua);
  const ios = /iPad|iPhone|iPod/.test(ua) || ipadDesktopUserAgent;
  const standalone =
    (nav as Navigator & { standalone?: boolean }).standalone === true ||
    (typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(display-mode: standalone)").matches);
  return ios && !standalone;
}

export function browserPushSupport(nav: Navigator = navigator): BrowserPushSupport {
  if (isIosWithoutHomeScreen(nav)) return "ios";
  if (
    typeof window === "undefined" ||
    !("serviceWorker" in nav) ||
    typeof window.PushManager === "undefined" ||
    typeof window.Notification === "undefined"
  ) {
    return "unsupported";
  }
  return "supported";
}

export function notificationPermission(): NotificationPermission | "unsupported" {
  if (typeof window === "undefined" || typeof window.Notification === "undefined") {
    return "unsupported";
  }
  return window.Notification.permission;
}

function base64UrlBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) {
    out[index] = binary.charCodeAt(index);
  }
  return out;
}

async function pushRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  return navigator.serviceWorker.ready;
}

function keyBytes(value: BufferSource | null | undefined): Uint8Array<ArrayBuffer> | null {
  if (!value) return null;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function sameKey(
  left: Uint8Array<ArrayBuffer>,
  right: Uint8Array<ArrayBuffer>,
): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/** Asks for browser permission only from a button press, then subscribes. */
export async function subscribeBrowserPush(
  publicKey: string,
): Promise<{ subscription: ApiPushSubscription } | { error: string }> {
  const support = browserPushSupport();
  if (support === "unsupported") {
    return { error: "This browser does not support notifications." };
  }
  if (support === "ios") {
    return {
      error: "Add tinybots to the Home Screen first; notifications work only in the installed app.",
    };
  }
  if (notificationPermission() === "denied") {
    return {
      error: "Notifications are blocked in this browser. Allow them for tinybots in browser settings.",
    };
  }
  let permission: NotificationPermission;
  try {
    permission = await window.Notification.requestPermission();
  } catch {
    return { error: "Could not ask for notification permission." };
  }
  if (permission !== "granted") {
    return { error: "Notifications were not turned on." };
  }
  try {
    const registration = await pushRegistration();
    if (!registration) return { error: "This browser does not support notifications." };
    const applicationServerKey = base64UrlBytes(publicKey);
    let existing = await registration.pushManager.getSubscription();
    if (existing) {
      const existingKey = keyBytes(existing.options?.applicationServerKey);
      // A subscription made with a replaced Hub key is rejected by the push
      // service on every send, so replace it with one bound to the current key.
      if (!existingKey || !sameKey(existingKey, applicationServerKey)) {
        await existing.unsubscribe().catch(() => undefined);
        existing = null;
      }
    }
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey,
      }));
    const json = subscription.toJSON() as {
      endpoint?: string;
      expirationTime?: number | null;
      keys?: { p256dh?: string; auth?: string };
    };
    if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) {
      return { error: "This browser did not return a usable subscription." };
    }
    return {
      subscription: {
        endpoint: json.endpoint,
        expirationTime: json.expirationTime ?? null,
        keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
      },
    };
  } catch {
    return { error: "Could not turn on notifications for this device." };
  }
}

/** The browser's current subscription, if this device still has one. */
export async function currentBrowserPushEndpoint(): Promise<string | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  try {
    // Do not await navigator.serviceWorker.ready: it never settles until a
    // worker is registered, and the Settings screen must still load before
    // notifications are turned on.
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    return subscription?.endpoint ?? null;
  } catch {
    return null;
  }
}

/** Removes this browser's subscription after the Hub has removed the row. */
export async function unsubscribeBrowserPush(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    await subscription?.unsubscribe();
  } catch {
    // The Hub row is already gone; a stale browser subscription is harmless.
  }
}

/** Closes an open approval notification. No push is sent to clear it. */
export async function closeApprovalNotification(approvalId: string): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) return;
    const notifications = await registration.getNotifications({
      tag: approvalNotificationTag(approvalId),
    });
    for (const notification of notifications) notification.close();
  } catch {
    // Closing a browser notification is best effort.
  }
}
