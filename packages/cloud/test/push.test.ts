import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { base64UrlEncode } from "../src/machines/crypto";
import {
  setPushFetchForTests,
  setPushRetryDelayForTests,
  setPushTimeoutForTests,
} from "../src/push/service";
import { isValidVapidPublicKey } from "../src/push/crypto";
import { expectHubError, hubStub } from "./helpers";

const ORIGIN = "https://hub.example.test";
const MASTER = ["test", "connector", "master", "key"].join("-");

interface TestSubscription {
  endpoint: string;
  expirationTime: null;
  keys: { p256dh: string; auth: string };
}

interface TestKeys {
  subscription: TestSubscription;
  privateKey: CryptoKey;
  p256dh: Uint8Array<ArrayBuffer>;
  auth: Uint8Array<ArrayBuffer>;
}

async function makeSubscription(endpoint: string): Promise<TestKeys> {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  )) as CryptoKeyPair;
  const p256dh = new Uint8Array(
    (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
  );
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    privateKey: pair.privateKey,
    p256dh,
    auth,
    subscription: {
      endpoint,
      expirationTime: null,
      keys: { p256dh: base64UrlEncode(p256dh), auth: base64UrlEncode(auth) },
    },
  };
}

class FakePushService {
  status = 201;
  hang = false;
  calls: Array<{
    url: string;
    headers: Headers;
    body: Uint8Array<ArrayBuffer>;
    redirect: string | undefined;
  }> = [];

  fetch: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const raw = (
      init?.body instanceof Uint8Array
        ? init.body
        : new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer())
    ) as Uint8Array<ArrayBuffer>;
    this.calls.push({
      url,
      headers: new Headers(init?.headers),
      body: raw,
      redirect: init?.redirect,
    });
    if (this.hang) {
      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        const abort = () => reject(new DOMException("Aborted", "AbortError"));
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
      });
    }
    return new Response(null, { status: this.status });
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(15);
  }
  throw new Error("condition not met");
}

async function createDevice(stub: ReturnType<typeof hubStub>, label: string) {
  return stub.createDevice({ label, tokenHash: `hash_${label}_${Date.now()}` });
}

async function createBot(stub: ReturnType<typeof hubStub>, name = "Sunny") {
  return stub.createBot({ name });
}

async function createApproval(
  stub: ReturnType<typeof hubStub>,
  botId: string,
  overrides: Record<string, unknown> = {},
) {
  return stub.createApproval({
    runId: "run_push",
    botId,
    machineId: "conn_push",
    toolName: "search_docs",
    argsSummary: "query: secret business text",
    kind: "connector" as const,
    connectorId: "conn_push",
    connectorName: "Docs search",
    sessionId: "sess_push",
    argumentsJson: JSON.stringify({ query: "secret business text" }),
    ...overrides,
  });
}

async function restartHub(
  stub: ReturnType<typeof hubStub>,
  name: string,
): Promise<ReturnType<typeof hubStub>> {
  try {
    await runInDurableObject(stub, (_instance, state) => {
      state.abort("test_restart");
    });
  } catch (error) {
    expect(String(error)).toContain("test_restart");
  }
  await sleep(25);
  return env.HUB.get(env.HUB.idFromName(name));
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

async function hkdf(
  ikm: Uint8Array<ArrayBuffer>,
  salt: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

/** Decrypts one RFC 8291 aes128gcm record with the test subscription key. */
async function decryptPushBody(
  body: Uint8Array<ArrayBuffer>,
  keys: TestKeys,
): Promise<string> {
  const salt = body.slice(0, 16);
  const idLength = body[20]!;
  const serverPublic = body.slice(21, 21 + idLength);
  const ciphertext = body.slice(21 + idLength);
  const serverKey = await crypto.subtle.importKey(
    "raw",
    serverPublic,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: serverKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      keys.privateKey,
      256,
    ),
  );
  const authInfo = concat(
    new TextEncoder().encode("WebPush: info\0"),
    keys.p256dh,
    serverPublic,
  );
  const ikm = await hkdf(shared, keys.auth, authInfo, 32);
  const contentKey = await hkdf(
    ikm,
    salt,
    new TextEncoder().encode("Content-Encoding: aes128gcm\0"),
    16,
  );
  const nonce = await hkdf(
    ikm,
    salt,
    new TextEncoder().encode("Content-Encoding: nonce\0"),
    12,
  );
  const aesKey = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, [
    "decrypt",
  ]);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, aesKey, ciphertext),
  );
  if (plain.at(-1) !== 2) throw new Error("missing final record delimiter");
  return new TextDecoder().decode(plain.slice(0, -1));
}

afterEach(() => {
  setPushFetchForTests(undefined);
  setPushTimeoutForTests(null);
  setPushRetryDelayForTests(null);
});

describe("Web Push keys and subscriptions", () => {
  it("creates a VAPID key pair once, reuses it, and stores the private key encrypted", async () => {
    const stub = hubStub("push-vapid");
    const device = await createDevice(stub, "phone");
    const first = await stub.getPushConfig(device.id, ORIGIN);
    const second = await stub.getPushConfig(device.id, ORIGIN);
    expect(first.available).toBe(true);
    expect(first.publicKey).toBeTruthy();
    expect(isValidVapidPublicKey(first.publicKey!)).toBe(true);
    expect(second.publicKey).toBe(first.publicKey);
    expect(second.deviceSubscriptions).toBe(0);

    await runInDurableObject(stub, (_instance, state) => {
      const row = state.storage.sql
        .exec<{ value_json: string }>(
          "SELECT value_json FROM hub_settings WHERE key = 'web_push_vapid'",
        )
        .toArray()[0];
      expect(row).toBeTruthy();
      const stored = JSON.parse(row!.value_json) as {
        publicKey: string;
        encryptedPrivateKey: string;
        subject: string;
      };
      expect(stored.publicKey).toBe(first.publicKey);
      expect(stored.encryptedPrivateKey.startsWith("v1.")).toBe(true);
      expect(stored.encryptedPrivateKey).not.toContain(MASTER);
      expect(row!.value_json).not.toContain('"d"');
      expect(stored.subject).toBe(ORIGIN);
    });
  });

  it("shares one created key when two first calls run at the same time", async () => {
    const stub = hubStub("push-vapid-parallel");
    const device = await createDevice(stub, "phone");
    const [first, second] = await Promise.all([
      stub.getPushConfig(device.id, ORIGIN),
      stub.getPushConfig(device.id, ORIGIN),
    ]);
    expect(first.publicKey).toBeTruthy();
    expect(second.publicKey).toBe(first.publicKey);
  });

  it("retries key creation after the first attempt fails", async () => {
    const stub = hubStub("push-vapid-retry");
    const device = await createDevice(stub, "phone");
    const original = crypto.subtle.generateKey.bind(crypto.subtle);
    let fail = true;
    const spy = vi
      .spyOn(crypto.subtle, "generateKey")
      .mockImplementation(
        (async (...args: Parameters<typeof original>) => {
          if (fail) {
            fail = false;
            throw new Error("key generation failed");
          }
          return original(...args);
        }) as typeof crypto.subtle.generateKey,
      );
    try {
      await runInDurableObject(stub, async (instance) => {
        await expect(instance.getPushConfig(device.id, ORIGIN)).rejects.toThrow(
          /key generation failed/,
        );
        const second = await instance.getPushConfig(device.id, ORIGIN);
        expect(second.available).toBe(true);
        expect(isValidVapidPublicKey(second.publicKey!)).toBe(true);
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("reports whether this browser endpoint is the one stored for the device", async () => {
    const stub = hubStub("push-endpoint-match");
    const device = await createDevice(stub, "phone");
    const keys = await makeSubscription("https://push.example.test/this-browser");
    await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);
    const matching = await stub.getPushConfig(
      device.id,
      ORIGIN,
      keys.subscription.endpoint,
    );
    expect(matching.deviceSubscribed).toBe(true);
    const other = await stub.getPushConfig(
      device.id,
      ORIGIN,
      "https://push.example.test/another-browser",
    );
    expect(other.deviceSubscribed).toBe(false);
    const noEndpoint = await stub.getPushConfig(device.id, ORIGIN);
    expect(noEndpoint.deviceSubscribed).toBe(false);
  });

  it("keeps subscriptions on their signed-in device and removes them on sign-out", async () => {
    const stub = hubStub("push-ownership");
    const phone = await createDevice(stub, "phone");
    const laptop = await createDevice(stub, "laptop");
    const phoneKeys = await makeSubscription("https://push.example.test/phone");
    const laptopKeys = await makeSubscription("https://push.example.test/laptop");
    const phoneConfig = await stub.savePushSubscription(
      phone.id,
      phoneKeys.subscription,
      ORIGIN,
    );
    expect(phoneConfig.deviceSubscriptions).toBe(1);
    expect(phoneConfig.subscriptions).toBe(1);
    const laptopConfig = await stub.savePushSubscription(
      laptop.id,
      laptopKeys.subscription,
      ORIGIN,
    );
    expect(laptopConfig.deviceSubscriptions).toBe(1);
    expect(laptopConfig.subscriptions).toBe(2);

    // A device cannot remove another device's endpoint.
    const attempted = await stub.removePushSubscription(phone.id, laptopKeys.subscription.endpoint);
    expect(attempted.deviceSubscriptions).toBe(1);
    expect(attempted.subscriptions).toBe(2);

    const removed = await stub.removePushSubscription(phone.id, phoneKeys.subscription.endpoint);
    expect(removed.deviceSubscriptions).toBe(0);
    expect(removed.subscriptions).toBe(1);

    await stub.signOutThisDevice(laptop.id);
    const afterRevoke = await stub.getPushConfig(laptop.id, ORIGIN);
    expect(afterRevoke.subscriptions).toBe(0);
  });

  it("limits how many subscriptions one owner can keep", async () => {
    const stub = hubStub("push-limit");
    for (let index = 0; index < 10; index += 1) {
      const device = await createDevice(stub, `phone-${index}`);
      const keys = await makeSubscription(`https://push.example.test/limit-${index}`);
      await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);
    }
    const extraDevice = await createDevice(stub, "phone-extra");
    const extra = await makeSubscription("https://push.example.test/limit-extra");
    await expectHubError(
      stub,
      (hub) => hub.savePushSubscription(extraDevice.id, extra.subscription, ORIGIN),
      /at most 10 push subscriptions/,
    );
  });

  it("rejects unsafe endpoints and unusable keys", async () => {
    const stub = hubStub("push-endpoints");
    const device = await createDevice(stub, "phone");
    const keys = await makeSubscription("https://push.example.test/ok");
    const cases = [
      "http://push.example.test/send",
      "https://localhost/send",
      "https://127.0.0.1/send",
      "https://192.168.1.4/send",
      "https://user:example@push.example.test/send",
      "https://push.example.test/send#fragment",
    ];
    for (const endpoint of cases) {
      await expectHubError(
        stub,
        (hub) =>
          hub.savePushSubscription(
            device.id,
            { ...keys.subscription, endpoint },
            ORIGIN,
          ),
        /HTTPS|public HTTPS|credentials|fragment/,
      );
    }
    await expectHubError(
      stub,
      (hub) =>
        hub.savePushSubscription(
          device.id,
          {
            ...keys.subscription,
            keys: { p256dh: "not-a-key", auth: keys.subscription.keys.auth },
          },
          ORIGIN,
        ),
      /invalid push subscription keys/,
    );
  });
});

describe("approval push delivery", () => {
  it("sends one encrypted notification per approval to each device and drops 410 subscriptions", async () => {
    const stub = hubStub("push-delivery-410");
    const bot = await createBot(stub, "Sunny");
    const phone = await createDevice(stub, "phone");
    const laptop = await createDevice(stub, "laptop");
    const phoneKeys = await makeSubscription("https://push.example.test/phone");
    const laptopKeys = await makeSubscription("https://push.example.test/laptop");
    await stub.savePushSubscription(phone.id, phoneKeys.subscription, ORIGIN);
    await stub.savePushSubscription(laptop.id, laptopKeys.subscription, ORIGIN);

    const fake = new FakePushService();
    fake.status = 201;
    setPushFetchForTests(fake.fetch);
    const approval = await createApproval(stub, bot.id);
    await waitUntil(async () => fake.calls.length === 2);
    expect(fake.calls.map((call) => call.url).sort()).toEqual([
      "https://push.example.test/laptop",
      "https://push.example.test/phone",
    ]);
    for (const call of fake.calls) {
      expect(call.redirect).toBe("manual");
      expect(call.headers.get("content-encoding")).toBe("aes128gcm");
      expect(call.headers.get("authorization")).toMatch(/^vapid t=.+, k=.+$/);
      const ttl = Number(call.headers.get("ttl"));
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(86400);
      expect(call.headers.get("urgency")).toBe("high");
    }

    // The payload names the bot only; it carries no arguments, message text,
    // connector address or session title.
    const decrypted = await decryptPushBody(fake.calls[0]!.body, phoneKeys);
    const payload = JSON.parse(decrypted) as {
      title: string;
      body: string;
      tag: string;
      data: Record<string, string>;
    };
    expect(payload.title).toBe("Sunny needs your approval");
    expect(payload.body).not.toContain("secret business text");
    expect(payload.body).not.toContain("mcp.example.test");
    expect(decrypted).not.toContain("secret business text");
    expect(decrypted).not.toContain("Docs search");
    expect(payload.tag).toBe(`approval-${approval.id}`);
    expect(payload.data).toEqual({
      type: "approval",
      approvalId: approval.id,
      botId: bot.id,
      sessionId: "sess_push",
    });

    // A push service that says 410 forgets that subscription.
    fake.status = 410;
    fake.calls.length = 0;
    const second = await createApproval(stub, bot.id, { runId: "run_push_2" });
    await waitUntil(async () => fake.calls.length === 2);
    await waitUntil(async () => (await stub.getPushConfig(phone.id, ORIGIN)).subscriptions === 0);
    const config = await stub.getPushConfig(phone.id, ORIGIN);
    expect(config.deviceSubscriptions).toBe(0);
    expect(config.subscriptions).toBe(0);
    await runInDurableObject(stub, (_instance, state) => {
      const rows = state.storage.sql
        .exec<{ approval_id: string }>(
          "SELECT approval_id FROM push_deliveries WHERE approval_id = ?",
          second.id,
        )
        .toArray();
      expect(rows).toHaveLength(0);
    });
  });

  it("drops a subscription when the push service rejects the VAPID key", async () => {
    for (const status of [401, 403]) {
      const stub = hubStub(`push-key-mismatch-${status}`);
      const bot = await createBot(stub);
      const device = await createDevice(stub, "phone");
      const keys = await makeSubscription(`https://push.example.test/mismatch-${status}`);
      await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);
      const fake = new FakePushService();
      fake.status = status;
      setPushFetchForTests(fake.fetch);
      await createApproval(stub, bot.id);
      await waitUntil(async () => fake.calls.length === 1);
      await waitUntil(
        async () => (await stub.getPushConfig(device.id, ORIGIN)).subscriptions === 0,
      );
      const config = await stub.getPushConfig(device.id, ORIGIN);
      expect(config.deviceSubscribed).toBe(false);
      expect(config.deviceSubscriptions).toBe(0);
    }
  });

  it("uses a short TTL and high urgency for approvals, normal urgency for a test", async () => {
    const stub = hubStub("push-urgency-ttl");
    const bot = await createBot(stub);
    const device = await createDevice(stub, "phone");
    const keys = await makeSubscription("https://push.example.test/urgency");
    await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);
    const fake = new FakePushService();
    setPushFetchForTests(fake.fetch);
    const now = Date.now();
    await createApproval(stub, bot.id, {
      createdAt: now,
      expiresAt: now + 5_000,
    });
    await waitUntil(async () => fake.calls.length === 1);
    const approvalCall = fake.calls[0]!;
    expect(approvalCall.headers.get("urgency")).toBe("high");
    const ttl = Number(approvalCall.headers.get("ttl"));
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(5);

    const tested = await stub.sendTestPush(device.id, ORIGIN);
    expect(tested.sent).toBe(1);
    expect(fake.calls.at(-1)?.headers.get("urgency")).toBe("normal");
  });

  it("checks the approval again before a retry and does not send after it is answered", async () => {
    const stub = hubStub("push-retry-resolved");
    const bot = await createBot(stub);
    const device = await createDevice(stub, "phone");
    const keys = await makeSubscription("https://push.example.test/retry-resolved");
    await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);
    const fake = new FakePushService();
    fake.status = 500;
    setPushFetchForTests(fake.fetch);
    setPushRetryDelayForTests(500);
    const approval = await createApproval(stub, bot.id);
    await waitUntil(async () => fake.calls.length === 1);
    await stub.resolveApproval(approval.id, { status: "cancelled" });
    await sleep(700);
    expect(fake.calls).toHaveLength(1);
  });

  it("times out a silent push service, retries a bounded number of times, then fails", async () => {
    const stub = hubStub("push-timeout");
    const bot = await createBot(stub);
    const device = await createDevice(stub, "phone");
    const keys = await makeSubscription("https://push.example.test/timeout");
    await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);

    const fake = new FakePushService();
    fake.hang = true;
    setPushFetchForTests(fake.fetch);
    setPushTimeoutForTests(25);
    const approval = await createApproval(stub, bot.id);
    await waitUntil(async () => {
      const deliveries = await runInDurableObject(stub, (_instance, state) =>
        state.storage.sql
          .exec<{ status: string; attempts: number; last_error: string | null }>(
            "SELECT status, attempts, last_error FROM push_deliveries WHERE approval_id = ?",
            approval.id,
          )
          .toArray(),
      );
      return deliveries[0]?.status === "failed";
    }, 5000);
    expect(fake.calls).toHaveLength(3);
    const row = await runInDurableObject(stub, (_instance, state) =>
      state.storage.sql
        .exec<{ attempts: number; last_error: string }>(
          "SELECT attempts, last_error FROM push_deliveries WHERE approval_id = ?",
          approval.id,
        )
        .toArray()[0],
    );
    expect(row?.attempts).toBe(3);
    expect(row?.last_error).toBe("timeout");
  });

  it("does not send twice after a Durable Object restart", async () => {
    const name = "push-restart";
    const stub = hubStub(name);
    const bot = await createBot(stub);
    const device = await createDevice(stub, "phone");
    const keys = await makeSubscription("https://push.example.test/restart");
    await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);

    const fake = new FakePushService();
    setPushFetchForTests(fake.fetch);
    const approval = await createApproval(stub, bot.id);
    await waitUntil(async () => fake.calls.length === 1);
    await waitUntil(async () =>
      (await runInDurableObject(stub, (_instance, state) =>
        state.storage.sql
          .exec<{ status: string }>(
            "SELECT status FROM push_deliveries WHERE approval_id = ?",
            approval.id,
          )
          .toArray(),
      ))[0]?.status === "sent",
    );

    const restarted = await restartHub(stub, name);
    await restarted.getPushConfig(device.id, ORIGIN);
    await sleep(120);
    expect(fake.calls).toHaveLength(1);

    const next = await createApproval(restarted, bot.id, { runId: "run_push_next" });
    await waitUntil(async () => fake.calls.length === 2);
    expect(next.id).not.toBe(approval.id);
  });

  it("does not send a second push just to clear a resolved approval", async () => {
    const stub = hubStub("push-resolved");
    const bot = await createBot(stub);
    const device = await createDevice(stub, "phone");
    const keys = await makeSubscription("https://push.example.test/resolved");
    await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);
    const fake = new FakePushService();
    setPushFetchForTests(fake.fetch);
    const approval = await createApproval(stub, bot.id);
    await waitUntil(async () => fake.calls.length === 1);
    await stub.resolveApproval(approval.id, { status: "cancelled" });
    await sleep(150);
    expect(fake.calls).toHaveLength(1);
  });

  it("pushes a short routine finish notification that opens the chat, unless turned off", async () => {
    const stub = hubStub("push-run-outcome");
    const bot = await createBot(stub, "Sunny");
    const device = await createDevice(stub, "phone");
    const keys = await makeSubscription("https://push.example.test/run-outcome");
    await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);
    const fake = new FakePushService();
    setPushFetchForTests(fake.fetch);

    await stub.notifyRunOutcome({
      botId: bot.id,
      sessionId: "sess_routine_1",
      runId: "run_routine_1",
      origin: "routine",
      outcome: "finished",
    });
    await waitUntil(async () => fake.calls.length === 1);
    const payload = JSON.parse(await decryptPushBody(fake.calls[0]!.body, keys)) as {
      title: string;
      body: string;
      tag: string;
      data: Record<string, string>;
    };
    expect(payload).toEqual({
      title: "Sunny finished",
      body: "Your routine finished. Tap to open the chat.",
      tag: "run-run_routine_1",
      data: {
        type: "run",
        botId: bot.id,
        sessionId: "sess_routine_1",
      },
    });
    expect(payload.title.length).toBeLessThan(80);
    expect(payload.body.length).toBeLessThan(120);
    expect(fake.calls[0]!.headers.get("urgency")).toBe("normal");

    await stub.setRunNotifications(false);
    await stub.notifyRunOutcome({
      botId: bot.id,
      sessionId: "sess_routine_1",
      runId: "run_routine_2",
      origin: "routine",
      outcome: "failed",
    });
    await sleep(80);
    expect(fake.calls).toHaveLength(1);
  });

  it("sends a run outcome at most once per run and outcome across a restart", async () => {
    const name = "push-run-idempotent";
    const stub = hubStub(name);
    const bot = await createBot(stub, "Sunny");
    const device = await createDevice(stub, "phone");
    const keys = await makeSubscription("https://push.example.test/run-idempotent");
    await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);
    const fake = new FakePushService();
    setPushFetchForTests(fake.fetch);

    const input = {
      botId: bot.id,
      sessionId: "sess_idem",
      runId: "run_idem_1",
      origin: "routine" as const,
      outcome: "finished" as const,
    };
    await stub.notifyRunOutcome(input);
    await waitUntil(async () => fake.calls.length === 1);

    const restarted = await restartHub(stub, name);
    await restarted.notifyRunOutcome(input);
    await sleep(80);
    expect(fake.calls).toHaveLength(1);

    await restarted.notifyRunOutcome({
      ...input,
      runId: "run_idem_2",
    });
    await waitUntil(async () => fake.calls.length === 2);
    await restarted.notifyRunOutcome({
      ...input,
      runId: "run_idem_2",
      outcome: "failed",
    });
    await waitUntil(async () => fake.calls.length === 3);
  });

  it("uses the same approval path for a routine run", async () => {
    const stub = hubStub("push-routine");
    const bot = await createBot(stub);
    const device = await createDevice(stub, "phone");
    const keys = await makeSubscription("https://push.example.test/routine");
    await stub.savePushSubscription(device.id, keys.subscription, ORIGIN);
    const fake = new FakePushService();
    setPushFetchForTests(fake.fetch);
    await createApproval(stub, bot.id, {
      runId: "run_routine_1",
      sessionId: "sess_routine",
    });
    await waitUntil(async () => fake.calls.length === 1);
    expect(fake.calls).toHaveLength(1);
  });
});
