/**
 * Web Push delivery for approval notifications.
 *
 * The Hub owns one VAPID key pair and stores its private half encrypted with
 * CONNECTOR_MASTER_KEY. Sending happens in waitUntil after the approval is
 * stored, so a slow or broken push service never delays or fails the run.
 */
import type {
  ApiPasskeyNoticeKind,
  ApiPushConfig,
  ApiPushSubscription,
  ApiPushTestResult,
} from "@tinybots/protocol";
import { decryptSecret, encryptSecret } from "../models/crypto";
import {
  MAX_PUSH_SUBSCRIPTIONS,
  MAX_PUSH_SUBSCRIPTIONS_PER_DEVICE,
  HubError,
  type ApprovalRecord,
  type BotRecord,
  type HubStore,
  type PasskeyEventRecord,
  type PushSubscriptionRecord,
} from "../hub/store";
import type { Env } from "../env";
import {
  decodeSubscriptionKeys,
  encryptPushPayload,
  generateVapidKeyPair,
  isValidVapidPublicKey,
  signVapidJwt,
} from "./crypto";
import { validatePushEndpoint } from "./endpoint";

const VAPID_SETTING_KEY = "web_push_vapid";
const RUN_NOTIFICATIONS_KEY = "run_notifications";
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 120;
const DEFAULT_TIMEOUT_MS = 4000;
const TTL_SECONDS = 24 * 60 * 60;

let testFetch: typeof fetch | undefined;
let testTimeoutMs: number | null = null;
let testRetryDelayMs: number | null = null;

/** Test-only hook: the fake push service never leaves the process. */
export function setPushFetchForTests(fetchImpl?: typeof fetch): void {
  testFetch = fetchImpl;
}

/** Test-only hook so a timeout test does not wait four seconds. */
export function setPushTimeoutForTests(timeoutMs: number | null): void {
  testTimeoutMs = timeoutMs;
}

/** Test-only hook so a retry test can answer the approval between attempts. */
export function setPushRetryDelayForTests(delayMs: number | null): void {
  testRetryDelayMs = delayMs;
}

interface StoredVapid {
  publicKey: string;
  encryptedPrivateKey: string;
  subject: string;
}

interface PushStoreView {
  getApproval(id: string): ApprovalRecord | null;
  getBot(id: string): BotRecord | null;
  getSetting(key: string): unknown | null;
  setSetting(key: string, value: unknown): void;
  listPushSubscriptions(filter?: { deviceId?: string }): PushSubscriptionRecord[];
  countPushSubscriptions(deviceId?: string): number;
  savePushSubscription(input: {
    deviceId: string;
    endpoint: string;
    origin: string;
    p256dh: string;
    auth: string;
    updatedAt?: number;
  }): PushSubscriptionRecord;
  deletePushSubscription(deviceId: string, endpoint: string): boolean;
  deletePushSubscriptionById(subscriptionId: string): boolean;
  deletePushSubscriptionsForDevice(deviceId: string): number;
  markPushSubscriptionSent(subscriptionId: string, at?: number): void;
  createPushDeliveries(approvalId: string, subscriptionIds: readonly string[], at?: number): number;
  listPushDeliveries(filter?: {
    approvalId?: string;
    status?: "pending" | "sending" | "sent" | "failed" | "dropped";
  }): ReturnType<HubStore["listPushDeliveries"]>;
  claimPushDelivery(approvalId: string, subscriptionId: string, at?: number): boolean;
  finishPushDelivery(
    approvalId: string,
    subscriptionId: string,
    input: { status: "pending" | "sent" | "failed" | "dropped"; error?: string | null },
    at?: number,
  ): void;
  failStalePushDeliveries(at?: number): number;
  claimRunOutcomeNotification(
    runId: string,
    outcome: "finished" | "failed" | "ceiling",
    at?: number,
  ): boolean;
}

export interface PushServiceDeps {
  store: PushStoreView;
  env: Env;
  now(): number;
  waitUntil(promise: Promise<unknown>): void;
}

type SendResult =
  | { status: "sent" }
  | { status: "gone"; error: string }
  | { status: "failed"; error: string; retryable: boolean };

function isPushApproval(approval: ApprovalRecord | null, now: number): boolean {
  if (!approval || approval.status !== "pending") return false;
  return approval.expiresAt === null || approval.expiresAt > now;
}

/** The only content in a phone notification: which bot wants an answer. */
export function approvalPushPayload(bot: BotRecord, approval: ApprovalRecord): Record<string, unknown> {
  return {
    title: `${bot.name} needs your approval`,
    body: "Open tinybots to review it.",
    tag: `approval-${approval.id}`,
    data: {
      type: "approval",
      approvalId: approval.id,
      botId: approval.botId,
      sessionId: approval.sessionId,
    },
  };
}

/** Short, plain completion/failure text. Never includes chat or routine content. */
export function runOutcomePushPayload(
  bot: BotRecord,
  input: {
    sessionId: string;
    runId: string;
    origin: "chat" | "routine";
    outcome: "finished" | "failed" | "ceiling";
  },
): Record<string, unknown> {
  const routine = input.origin === "routine";
  const title =
    input.outcome === "finished"
      ? `${bot.name} finished`
      : input.outcome === "ceiling"
        ? `${bot.name} hit the run limit`
        : `${bot.name} needs attention`;
  const body =
    input.outcome === "finished"
      ? routine
        ? "Your routine finished. Tap to open the chat."
        : "Your task finished. Tap to open the chat."
      : input.outcome === "ceiling"
        ? routine
          ? "Your routine stopped at its run limit. Tap to open the chat."
          : "Your task stopped at its run limit. Tap to open the chat."
        : routine
          ? "Your routine failed. Tap to open the chat."
          : "Your task failed. Tap to open the chat.";
  return {
    title,
    body,
    tag: `run-${input.runId}`,
    data: {
      type: "run",
      botId: bot.id,
      sessionId: input.sessionId,
    },
  };
}

const PASSKEY_PUSH_TITLES: Record<ApiPasskeyNoticeKind, string> = {
  added: "A passkey was added",
  removed: "A passkey was removed",
  restored: "A passkey was restored",
  "setup-signin": "Someone signed in with a setup link",
  "invite-signin": "A new device signed in with an invite",
  upgrade: "Your passkeys can approve now",
  "require-passkey-off": "Require passkey was turned off",
  "require-passkey-on": "Require passkey was turned on",
};

/**
 * Names nothing and links nowhere by itself: the details, Undo and its passkey
 * check are in the app.
 */
export function passkeyPushPayload(event: PasskeyEventRecord): Record<string, unknown> {
  return {
    title: PASSKEY_PUSH_TITLES[event.kind],
    body:
      event.kind === "invite-signin" ||
      event.kind === "require-passkey-off" ||
      event.kind === "require-passkey-on"
        ? "Not you? Open tinybots to check your devices."
        : "Not you? Open tinybots to undo it.",
    tag: `passkey-${event.id}`,
    data: { type: "passkey" },
  };
}

function testPushPayload(): Record<string, unknown> {
  return {
    title: "tinybots test notification",
    body: "Notifications work on this device.",
    tag: "tinybot-test",
    data: { type: "test" },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class PushService {
  private readonly deps: PushServiceDeps;
  private vapidCreation: Promise<StoredVapid> | null = null;

  constructor(deps: PushServiceDeps) {
    this.deps = deps;
  }

  #vapidSubject(origin: string): string {
    const host = this.deps.env.PUBLIC_HOST?.trim();
    return host ? `https://${host}` : origin;
  }

  #storedVapid(): StoredVapid | null {
    const raw = this.deps.store.getSetting(VAPID_SETTING_KEY);
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Partial<StoredVapid>;
    if (
      typeof record.publicKey !== "string" ||
      typeof record.encryptedPrivateKey !== "string" ||
      typeof record.subject !== "string" ||
      !isValidVapidPublicKey(record.publicKey)
    ) {
      return null;
    }
    return record as StoredVapid;
  }

  #masterKey(): string {
    const key = this.deps.env.CONNECTOR_MASTER_KEY;
    if (!key) {
      throw new HubError(
        "push_unavailable",
        "notifications are not configured on this server",
      );
    }
    return key;
  }

  /** Reads the stored VAPID key only when its private half is usable. */
  async #readStoredVapid(master: string): Promise<StoredVapid | null> {
    const stored = this.#storedVapid();
    if (!stored) return null;
    try {
      await decryptSecret(stored.encryptedPrivateKey, master);
      return stored;
    } catch {
      // A rotated master key made the old private key unreadable. The old
      // subscriptions cannot be used with a new VAPID key, so forget them.
      for (const subscription of this.deps.store.listPushSubscriptions()) {
        this.deps.store.deletePushSubscriptionById(subscription.id);
      }
      return null;
    }
  }

  async #createVapid(master: string, origin: string): Promise<StoredVapid> {
    const pair = await generateVapidKeyPair();
    const created: StoredVapid = {
      publicKey: pair.publicKey,
      encryptedPrivateKey: await encryptSecret(JSON.stringify(pair.privateKeyJwk), master),
      subject: this.#vapidSubject(origin),
    };
    // Another caller may have stored a key while this pair was being made.
    // Only the first stored key wins; never replace it with a late duplicate.
    const winner = await this.#readStoredVapid(master);
    if (winner) return winner;
    this.deps.store.setSetting(VAPID_SETTING_KEY, created);
    return created;
  }

  /**
   * Creates the Hub key pair once and never exposes the private half.
   * Concurrent first calls share one generation and the write rechecks storage.
   */
  async #loadOrCreateVapid(origin: string): Promise<StoredVapid> {
    const master = this.#masterKey();
    const stored = await this.#readStoredVapid(master);
    if (stored) return stored;
    if (!this.vapidCreation) {
      const creation = this.#createVapid(master, origin);
      this.vapidCreation = creation;
      // Clear the shared promise after either outcome. A failed first attempt
      // must not pin every later call to the same failure until restart.
      void creation.then(
        () => {
          if (this.vapidCreation === creation) this.vapidCreation = null;
        },
        () => {
          if (this.vapidCreation === creation) this.vapidCreation = null;
        },
      );
    }
    return this.vapidCreation;
  }

  #deviceSubscribed(deviceId: string, endpoint: string | null | undefined): boolean {
    if (!endpoint) return false;
    return this.deps.store
      .listPushSubscriptions({ deviceId })
      .some((subscription) => subscription.endpoint === endpoint);
  }

  async getConfig(input: {
    deviceId: string;
    origin: string;
    endpoint?: string | null;
  }): Promise<ApiPushConfig> {
    if (!this.deps.env.CONNECTOR_MASTER_KEY) {
      return {
        available: false,
        publicKey: null,
        deviceSubscriptions: 0,
        deviceSubscribed: false,
        subscriptions: this.deps.store.countPushSubscriptions(),
        runNotifications: this.runNotificationsEnabled(),
      };
    }
    const vapid = await this.#loadOrCreateVapid(input.origin);
    return {
      available: true,
      publicKey: vapid.publicKey,
      deviceSubscriptions: this.deps.store.countPushSubscriptions(input.deviceId),
      deviceSubscribed: this.#deviceSubscribed(input.deviceId, input.endpoint),
      subscriptions: this.deps.store.countPushSubscriptions(),
      runNotifications: this.runNotificationsEnabled(),
    };
  }

  async saveSubscription(input: {
    deviceId: string;
    subscription: ApiPushSubscription;
    origin: string;
  }): Promise<ApiPushConfig> {
    this.#masterKey();
    const endpoint = validatePushEndpoint(input.subscription.endpoint);
    if (!endpoint.ok) {
      throw new HubError("push_endpoint_invalid", endpoint.message);
    }
    const keys = input.subscription.keys;
    if (
      !keys ||
      typeof keys.p256dh !== "string" ||
      typeof keys.auth !== "string" ||
      !decodeSubscriptionKeys(keys)
    ) {
      throw new HubError("push_endpoint_invalid", "invalid push subscription keys");
    }
    this.deps.store.savePushSubscription({
      deviceId: input.deviceId,
      endpoint: endpoint.endpoint,
      origin: endpoint.origin,
      p256dh: keys.p256dh,
      auth: keys.auth,
      updatedAt: this.deps.now(),
    });
    return {
      available: true,
      publicKey: (await this.#loadOrCreateVapid(input.origin)).publicKey,
      deviceSubscriptions: this.deps.store.countPushSubscriptions(input.deviceId),
      deviceSubscribed: true,
      subscriptions: this.deps.store.countPushSubscriptions(),
      runNotifications: this.runNotificationsEnabled(),
    };
  }

  removeSubscription(deviceId: string, endpoint: string): ApiPushConfig {
    this.deps.store.deletePushSubscription(deviceId, endpoint);
    return {
      available: true,
      publicKey: this.#storedVapid()?.publicKey ?? null,
      deviceSubscriptions: this.deps.store.countPushSubscriptions(deviceId),
      deviceSubscribed: false,
      subscriptions: this.deps.store.countPushSubscriptions(),
      runNotifications: this.runNotificationsEnabled(),
    };
  }

  removeDeviceSubscriptions(deviceId: string): number {
    return this.deps.store.deletePushSubscriptionsForDevice(deviceId);
  }

  removeAllForDevice(deviceId: string): ApiPushConfig {
    this.deps.store.deletePushSubscriptionsForDevice(deviceId);
    const stored = this.#storedVapid();
    return {
      available: Boolean(this.deps.env.CONNECTOR_MASTER_KEY),
      publicKey: stored?.publicKey ?? null,
      deviceSubscriptions: 0,
      deviceSubscribed: false,
      subscriptions: this.deps.store.countPushSubscriptions(),
      runNotifications: this.runNotificationsEnabled(),
    };
  }

  limits(): { owner: number; device: number } {
    return { owner: MAX_PUSH_SUBSCRIPTIONS, device: MAX_PUSH_SUBSCRIPTIONS_PER_DEVICE };
  }

  runNotificationsEnabled(): boolean {
    const raw = this.deps.store.getSetting(RUN_NOTIFICATIONS_KEY);
    return raw !== false;
  }

  setRunNotifications(enabled: boolean): void {
    this.deps.store.setSetting(RUN_NOTIFICATIONS_KEY, enabled === true);
  }

  /**
   * Best-effort push when a routine or long chat run finishes, fails, or stops
   * at a ceiling. The setting and subscriptions are checked first; nothing is
   * sent when the owner has turned run notifications off.
   */
  scheduleRunOutcome(input: {
    botId: string;
    sessionId: string;
    runId: string;
    origin: "chat" | "routine";
    outcome: "finished" | "failed" | "ceiling";
  }): void {
    if (!this.runNotificationsEnabled()) return;
    try {
      const subscriptions = this.deps.store.listPushSubscriptions();
      if (subscriptions.length === 0) return;
      const bot = this.deps.store.getBot(input.botId);
      if (!bot) return;
      if (!this.deps.store.claimRunOutcomeNotification(input.runId, input.outcome, this.deps.now())) {
        return;
      }
      const payload = JSON.stringify(runOutcomePushPayload(bot, input));
      this.deps.waitUntil(this.dispatchToAll(subscriptions, payload).catch(() => undefined));
    } catch {
      // Run notifications are best effort and never affect the run itself.
    }
  }

  /**
   * Tells every subscribed device about a passkey change. The run-notification
   * switch does not apply. The notice in the app is the durable record.
   */
  schedulePasskeyEvents(events: readonly PasskeyEventRecord[]): void {
    try {
      const subscriptions = this.deps.store.listPushSubscriptions();
      if (subscriptions.length === 0) return;
      for (const event of events) {
        const payload = JSON.stringify(passkeyPushPayload(event));
        this.deps.waitUntil(
          this.dispatchToAll(subscriptions, payload, "high").catch(() => undefined),
        );
      }
    } catch {
      // Web Push is best effort; the notice still shows in the app.
    }
  }

  private async dispatchToAll(
    subscriptions: readonly PushSubscriptionRecord[],
    payload: string,
    urgency: "high" | "normal" = "normal",
  ): Promise<void> {
    let vapid: StoredVapid;
    try {
      vapid = await this.#loadOrCreateVapid(this.#vapidSubject("https://localhost"));
    } catch {
      return;
    }
    await Promise.all(
      subscriptions.map(async (subscription) => {
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
          const result = await this.#send(vapid, subscription, payload, {
            urgency,
            ttlSeconds: TTL_SECONDS,
          });
          if (result.status === "sent") {
            this.deps.store.markPushSubscriptionSent(subscription.id, this.deps.now());
            return;
          }
          if (result.status === "gone") {
            this.deps.store.deletePushSubscriptionById(subscription.id);
            return;
          }
          if (!result.retryable || attempt === MAX_ATTEMPTS - 1) return;
          await sleep(testRetryDelayMs ?? RETRY_DELAY_MS);
        }
      }),
    );
  }

  /**
   * Queues one delivery per subscription before returning. The actual network
   * work runs through waitUntil; a failure here must not fail the approval.
   */
  scheduleApproval(approval: ApprovalRecord): void {
    if (!isPushApproval(approval, this.deps.now())) return;
    try {
      const subscriptions = this.deps.store.listPushSubscriptions();
      if (subscriptions.length === 0) return;
      const created = this.deps.store.createPushDeliveries(
        approval.id,
        subscriptions.map((subscription) => subscription.id),
        this.deps.now(),
      );
      if (created === 0) return;
      this.deps.waitUntil(
        this.dispatchApproval(approval.id).catch(() => undefined),
      );
    } catch {
      // Web Push is best effort; the approval remains usable in the app.
    }
  }

  /** Drops deliveries that have not been claimed, e.g. after the owner answers. */
  dropApproval(approvalId: string): void {
    try {
      for (const delivery of this.deps.store.listPushDeliveries({
        approvalId,
        status: "pending",
      })) {
        this.deps.store.finishPushDelivery(
          approvalId,
          delivery.subscriptionId,
          { status: "dropped", error: "approval_resolved" },
          this.deps.now(),
        );
      }
    } catch {
      // Resolution must not fail because notification bookkeeping did.
    }
  }

  /** On startup, send only deliveries that were never claimed before. */
  resumePending(): void {
    try {
      this.deps.store.failStalePushDeliveries(this.deps.now());
      const pending = this.deps.store.listPushDeliveries({ status: "pending" });
      const approvals = [...new Set(pending.map((delivery) => delivery.approvalId))];
      for (const approvalId of approvals) {
        this.deps.waitUntil(
          this.dispatchApproval(approvalId).catch(() => undefined),
        );
      }
    } catch {
      // Startup must not fail because notification bookkeeping did.
    }
  }

  async sendTest(input: {
    deviceId: string;
    origin: string;
  }): Promise<ApiPushTestResult> {
    const vapid = await this.#loadOrCreateVapid(input.origin);
    const subscriptions = this.deps.store.listPushSubscriptions({
      deviceId: input.deviceId,
    });
    let sent = 0;
    let failed = 0;
    const payload = JSON.stringify(testPushPayload());
    for (const subscription of subscriptions) {
      const result = await this.#send(vapid, subscription, payload, {
        urgency: "normal",
        ttlSeconds: TTL_SECONDS,
      });
      if (result.status === "sent") {
        sent += 1;
        this.deps.store.markPushSubscriptionSent(subscription.id, this.deps.now());
      } else {
        failed += 1;
        if (result.status === "gone") {
          this.deps.store.deletePushSubscriptionById(subscription.id);
        }
      }
    }
    return { sent, failed };
  }

  async dispatchApproval(approvalId: string): Promise<void> {
    const approval = this.deps.store.getApproval(approvalId);
    if (!approval) return;
    const deliveries = this.deps.store.listPushDeliveries({ approvalId });
    if (deliveries.length === 0) return;
    if (!isPushApproval(approval, this.deps.now())) {
      for (const delivery of deliveries) {
        if (delivery.status === "pending") {
          this.deps.store.finishPushDelivery(
            approvalId,
            delivery.subscriptionId,
            { status: "dropped", error: "approval_resolved" },
            this.deps.now(),
          );
        }
      }
      return;
    }
    const bot = this.deps.store.getBot(approval.botId);
    if (!bot) return;
    const payload = JSON.stringify(approvalPushPayload(bot, approval));
    let vapid: StoredVapid;
    try {
      vapid = await this.#loadOrCreateVapid(this.#vapidSubject("https://localhost"));
    } catch {
      return;
    }
    const subscriptions = new Map(
      this.deps.store.listPushSubscriptions().map((subscription) => [subscription.id, subscription]),
    );
    const sends: Promise<void>[] = [];
    for (const delivery of this.deps.store.listPushDeliveries({ approvalId })) {
      if (delivery.status !== "pending") continue;
      const subscription = subscriptions.get(delivery.subscriptionId);
      if (!subscription) {
        this.deps.store.finishPushDelivery(
          approvalId,
          delivery.subscriptionId,
          { status: "dropped", error: "subscription_missing" },
          this.deps.now(),
        );
        continue;
      }
      // Different devices are independent; sending them together keeps the
      // whole approval within the background lifetime even when one push
      // service is slow.
      sends.push(this.#deliverOne(vapid, approvalId, subscription, payload));
    }
    await Promise.all(sends);
  }

  #approvalTtlSeconds(approval: ApprovalRecord): number {
    const expiresAt = approval.expiresAt ?? approval.createdAt + TTL_SECONDS * 1000;
    return Math.max(0, Math.min(TTL_SECONDS, Math.floor((expiresAt - this.deps.now()) / 1000)));
  }

  async #deliverOne(
    vapid: StoredVapid,
    approvalId: string,
    subscription: PushSubscriptionRecord,
    payload: string,
  ): Promise<void> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      // A waiting approval can be answered between retries. Re-read it before
      // every attempt, including the first, so a stale notification is not sent.
      const current = this.deps.store.getApproval(approvalId);
      if (!current || !isPushApproval(current, this.deps.now())) {
        this.deps.store.finishPushDelivery(
          approvalId,
          subscription.id,
          { status: "dropped", error: "approval_resolved" },
          this.deps.now(),
        );
        return;
      }
      const ttlSeconds = this.#approvalTtlSeconds(current);
      if (ttlSeconds <= 0) {
        this.deps.store.finishPushDelivery(
          approvalId,
          subscription.id,
          { status: "dropped", error: "approval_expired" },
          this.deps.now(),
        );
        return;
      }
      if (!this.deps.store.claimPushDelivery(approvalId, subscription.id, this.deps.now())) {
        return;
      }
      const result = await this.#send(vapid, subscription, payload, {
        urgency: "high",
        ttlSeconds,
      });
      if (result.status === "sent") {
        this.deps.store.finishPushDelivery(
          approvalId,
          subscription.id,
          { status: "sent" },
          this.deps.now(),
        );
        this.deps.store.markPushSubscriptionSent(subscription.id, this.deps.now());
        return;
      }
      if (result.status === "gone") {
        this.deps.store.finishPushDelivery(
          approvalId,
          subscription.id,
          { status: "dropped", error: result.error },
          this.deps.now(),
        );
        this.deps.store.deletePushSubscriptionById(subscription.id);
        return;
      }
      if (!result.retryable || attempt === MAX_ATTEMPTS - 1) {
        this.deps.store.finishPushDelivery(
          approvalId,
          subscription.id,
          { status: "failed", error: result.error },
          this.deps.now(),
        );
        return;
      }
      // Put the row back so the next claim can take it; a restart between
      // attempts marks it failed instead of sending it twice.
      this.deps.store.finishPushDelivery(
        approvalId,
        subscription.id,
        { status: "pending", error: result.error },
        this.deps.now(),
      );
      await sleep(testRetryDelayMs ?? RETRY_DELAY_MS);
    }
  }

  async #send(
    vapid: StoredVapid,
    subscription: PushSubscriptionRecord,
    payload: string,
    options: { urgency: "high" | "normal"; ttlSeconds: number },
  ): Promise<SendResult> {
    const checked = validatePushEndpoint(subscription.endpoint);
    if (!checked.ok) {
      return { status: "failed", error: "invalid_endpoint", retryable: false };
    }
    let privateKeyJwk: JsonWebKey;
    try {
      privateKeyJwk = JSON.parse(
        await decryptSecret(vapid.encryptedPrivateKey, this.#masterKey()),
      ) as JsonWebKey;
    } catch {
      return { status: "failed", error: "vapid_unavailable", retryable: false };
    }
    const jwt = await signVapidJwt(
      privateKeyJwk,
      checked.origin,
      vapid.subject,
      this.deps.now(),
    );
    const body = await encryptPushPayload(payload, subscription);
    const fetchImpl = testFetch ?? fetch;
    const timeoutMs = testTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetchImpl(checked.endpoint, {
        method: "POST",
        headers: {
          authorization: `vapid t=${jwt}, k=${vapid.publicKey}`,
          "content-encoding": "aes128gcm",
          "content-type": "application/octet-stream",
          ttl: String(options.ttlSeconds),
          urgency: options.urgency,
        },
        body,
        redirect: "manual",
        signal: controller.signal,
      });
    } catch (error) {
      const aborted =
        controller.signal.aborted ||
        (error instanceof Error && error.name === "AbortError");
      return {
        status: "failed",
        error: aborted ? "timeout" : "network_error",
        retryable: true,
      };
    } finally {
      clearTimeout(timer);
    }
    try {
      await response.body?.cancel();
    } catch {
      // The push service may have no body.
    }
    if (
      response.status === 401 ||
      response.status === 403 ||
      response.status === 404 ||
      response.status === 410
    ) {
      // 401/403 is the usual answer when the browser subscription belongs to
      // a different VAPID key. Forget it so the device does not stay On.
      return { status: "gone", error: `http_${response.status}` };
    }
    if (response.status >= 200 && response.status < 300) {
      return { status: "sent" };
    }
    if (response.status >= 300 && response.status < 400) {
      return { status: "failed", error: "redirect_blocked", retryable: false };
    }
    if (
      response.status === 408 ||
      response.status === 429 ||
      response.status >= 500
    ) {
      return { status: "failed", error: `http_${response.status}`, retryable: true };
    }
    return {
      status: "failed",
      error: `http_${response.status}`,
      retryable: false,
    };
  }
}
