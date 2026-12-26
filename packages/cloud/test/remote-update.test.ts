import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  compareVersions,
  parseFrameJson,
  serializeFrame,
  type ApiMachine,
  type Frame,
  type UpdateJob,
} from "@tinybots/protocol";
import { createSessionCookie, hashDeviceToken, newDeviceToken } from "../src/auth/session";
import type { Env } from "../src/env";
import type { HubDO } from "../src/hub-do";
import worker from "../src/index";
import { base64UrlEncode, sha256Hex } from "../src/machines/crypto";
import { RELEASE_FRESH_MS, RELEASE_RETRY_MS } from "../src/machines/release-feed";
import { UPDATE_PHASE_TIMEOUT_MS } from "../src/machines/remote-update";
import { realAccessProof } from "./helpers";

const ORIGIN = "https://hub.example.test";
const testEnv = {
  HUB: env.HUB,
  BOT: env.BOT,
  ASSETS: env.ASSETS,
  PUBLIC_HOST: "hub.example.test",
  SESSION_SIGNING_KEY: "test-session-signing-key",
  CONNECTOR_MASTER_KEY: "test-connector-master-key",
} as Env;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

const hub = () => env.HUB.get(env.HUB.idFromName("hub"));

const feed = { version: "0.3.0", platforms: { "darwin-aarch64": {}, "windows-x86_64": {} } };
let feedCalls = 0;
let feedResponse: () => Response = () => Response.json(feed);
let now = 0;

async function inHub<T>(run: (instance: HubDO, state: DurableObjectState) => T | Promise<T>) {
  return runInDurableObject(hub(), run);
}

async function advance(ms: number): Promise<void> {
  now += ms;
  await inHub((instance) => instance.setTestNow(now));
}

let cookie = "";

beforeEach(async () => {
  now = Date.now();
  feedCalls = 0;
  feedResponse = () => Response.json(feed);
  const token = newDeviceToken();
  cookie = (await createSessionCookie(testEnv, token))!.split(";")[0]!;
  await inHub(async (instance, state) => {
    for (const table of ["machine_updates", "machines", "pairing_codes", "devices"]) {
      state.storage.sql.exec(`DELETE FROM ${table}`);
    }
    await state.storage.delete("release_feed");
    instance.setTestNow(now);
    // Tests run with the feed off; turn it on for this Hub only.
    const releases = (instance as unknown as { releases: { url: () => string | null; last: unknown } })
      .releases;
    releases.url = () => "https://feed.example.test/latest.json";
    releases.last = null;
    instance.setReleaseFetcherForTests(async () => {
      feedCalls += 1;
      return feedResponse();
    });
  });
  await hub().createDevice({ label: "owner", tokenHash: await hashDeviceToken(token) });
});

const sockets: WebSocket[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) {
    try {
      socket.close(1000, "done");
    } catch {
      // Already closed.
    }
  }
});

function api(path: string, init: RequestInit & { cookie?: string | null } = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", "hub.example.test");
  const use = init.cookie === undefined ? cookie : init.cookie;
  if (use) headers.set("cookie", use);
  return worker.fetch!(
    new Request(`${ORIGIN}${path}`, { ...init, headers }) as Request<unknown, IncomingRequestCfProperties>,
    testEnv,
    ctx,
  );
}

async function listed(): Promise<ApiMachine> {
  const response = await api("/api/machines");
  expect(response.status).toBe(200);
  return ((await response.json()) as { machines: ApiMachine[] }).machines[0]!;
}

const requestUpdate = (id: string, version = "0.3.0", init: { cookie?: string | null } = {}) =>
  api(`/api/machines/${id}/update`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ version }),
    ...init,
  });

class Node {
  readonly frames: Frame[] = [];
  private waiters: Array<() => void> = [];
  private constructor(
    readonly socket: WebSocket,
    readonly id: string,
  ) {
    socket.addEventListener("message", (event) => {
      this.frames.push(parseFrameJson(event.data as string));
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  static async connect(id: string, key: CryptoKey, version: string): Promise<Node> {
    const response = await api("/ws/node", { headers: { Upgrade: "websocket" }, cookie: null });
    const socket = response.webSocket!;
    socket.accept();
    sockets.push(socket);
    const node = new Node(socket, id);
    node.send({ t: "hello", m: id, hub_id: "hub_main", platform: "macos", node_version: version });
    const challenge = await node.next("challenge");
    const signature = await crypto.subtle.sign(
      "Ed25519",
      key,
      new TextEncoder().encode(`${challenge.nonce}${id}hub_main`),
    );
    node.send({ t: "auth", sig: base64UrlEncode(new Uint8Array(signature)) });
    await node.next("hub_features");
    return node;
  }

  send(frame: Frame): void {
    this.socket.send(serializeFrame(frame));
  }

  async next<T extends Frame["t"]>(type: T): Promise<Extract<Frame, { t: T }>> {
    for (;;) {
      const index = this.frames.findIndex((frame) => frame.t === type);
      if (index >= 0) return this.frames.splice(index, 1)[0] as Extract<Frame, { t: T }>;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no ${type} frame`)), 3000);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /** Wait until the Hub has handled every frame sent before this one. */
  async settle(): Promise<void> {
    this.send({ t: "ping", ts: 1 });
    await this.next("pong");
  }

  info(job?: UpdateJob, remote = true): void {
    this.send({
      t: "update_info",
      m: this.id,
      remote,
      target: "darwin-aarch64",
      ...(job ? { job } : {}),
    });
  }

  async report(job: UpdateJob): Promise<void> {
    this.send({ t: "update_status", m: this.id, job });
    await this.settle();
  }
}

async function paired(): Promise<{ id: string; key: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const pubkey = base64UrlEncode(
    new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
  );
  const code = "K7M9Q2X48RTV";
  await hub().createPairingCode(
    {
      codeHash: await sha256Hex(code),
      pairingId: "pair_update",
      expiresAt: now + 60_000,
      createdAt: now,
    },
    await realAccessProof(hub(), { kind: "pairing-code" }),
  );
  const response = await api("/api/machines/pair", {
    method: "POST",
    cookie: null,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, pubkey, platform: "macos", hostname: "studio" }),
  });
  expect(response.status).toBe(200);
  return { id: ((await response.json()) as { machine_id: string }).machine_id, key: pair.privateKey };
}

async function capableNode(version = "0.2.0") {
  const machine = await paired();
  const node = await Node.connect(machine.id, machine.key, version);
  node.info();
  await node.settle();
  return { ...machine, node };
}

async function start(id: string, node: Node): Promise<string> {
  expect((await requestUpdate(id)).status).toBe(202);
  return (await node.next("update")).id;
}

describe("versions", () => {
  it("compares release versions", () => {
    expect(compareVersions("0.3.0", "0.2.9")).toBe(1);
    expect(compareVersions("0.10.0", "0.9.0")).toBe(1);
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-rc.1", "1.0.0")).toBe(-1);
    expect(compareVersions("latest", "1.0.0")).toBeNull();
  });
});

describe("who can start an update", () => {
  it("refuses requests without the owner's web session", async () => {
    const { id, node } = await capableNode();
    expect((await requestUpdate(id, "0.3.0", { cookie: null })).status).toBe(401);
    const bearer = await api(`/api/machines/${id}/update`, {
      method: "POST",
      cookie: null,
      headers: { authorization: "Bearer run-token", "content-type": "application/json" },
      body: JSON.stringify({ version: "0.3.0" }),
    });
    expect(bearer.status).toBe(401);
    const foreign = await api(`/api/machines/${id}/update`, {
      method: "POST",
      headers: { origin: "https://elsewhere.example", "content-type": "application/json" },
      body: JSON.stringify({ version: "0.3.0" }),
    });
    expect(foreign.status).toBe(403);
    await node.settle();
    expect(node.frames.filter((frame) => frame.t === "update")).toEqual([]);
  });

  it("sends only the request id and the confirmed version, whatever the body says", async () => {
    const { id, node } = await capableNode();
    const response = await api(`/api/machines/${id}/update`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({
        version: "0.3.0",
        url: "https://elsewhere.example/latest.json",
        pubkey: "attacker",
      }),
    });
    expect(response.status).toBe(202);
    const frame = await node.next("update");
    expect(Object.keys(frame).sort()).toEqual(["id", "m", "t", "version"]);
    expect(frame.version).toBe("0.3.0");
  });
});

describe("offering an update", () => {
  it("keeps an app that does not report a capability connected and without a button", async () => {
    const machine = await paired();
    const node = await Node.connect(machine.id, machine.key, "0.2.0");
    await node.settle();
    const view = await listed();
    expect(view.online).toBe(true);
    expect(view.nodeVersion).toBe("0.2.0");
    expect(view.update).toMatchObject({ remote: null, available: true, latestVersion: "0.3.0" });
    const refused = await requestUpdate(machine.id);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "remote_update_unsupported" });
    await node.settle();
    expect(node.frames).toEqual([]);
  });

  it("refuses offline computers, stale versions and computers already up to date", async () => {
    const { id, key, node } = await capableNode();
    expect(await (await requestUpdate(id, "0.4.0")).json()).toMatchObject({
      code: "release_changed",
    });
    node.socket.close(1000, "bye");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await (await requestUpdate(id)).json()).toMatchObject({ code: "machine_offline" });
    expect((await listed()).nodeVersion).toBe("0.2.0");

    const current = await Node.connect(id, key, "0.3.0");
    current.info();
    await current.settle();
    expect(await (await requestUpdate(id)).json()).toMatchObject({ code: "up_to_date" });
  });

  it("does not offer a release that has no build for the computer", async () => {
    feedResponse = () => Response.json({ version: "0.3.0", platforms: { "linux-x86_64": {} } });
    const { id } = await capableNode();
    expect((await listed()).update).toMatchObject({ available: false, latestVersion: "0.3.0" });
    expect((await requestUpdate(id)).status).toBe(409);
  });

  it("caches the latest release and keeps the last answer when the host is down", async () => {
    await capableNode();
    await listed();
    await listed();
    await listed();
    expect(feedCalls).toBe(1);
    feedResponse = () => new Response("down", { status: 503 });
    await advance(RELEASE_FRESH_MS + 1);
    expect((await listed()).update?.latestVersion).toBe("0.3.0");
    await new Promise((resolve) => setTimeout(resolve, 20));
    await listed();
    expect(feedCalls).toBe(2);
    await advance(RELEASE_RETRY_MS + 1);
    expect((await listed()).update?.latestVersion).toBe("0.3.0");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(feedCalls).toBe(3);
  });

  it("says the latest version is unknown rather than guessing", async () => {
    feedResponse = () => new Response("<html>", { status: 200 });
    const { id } = await capableNode();
    expect((await listed()).update).toMatchObject({ latestVersion: null, available: false });
    expect((await requestUpdate(id)).status).toBe(503);
  });
});

describe("update progress", () => {
  it("is updated only after the computer reconnects with the new version", async () => {
    const { id, key, node } = await capableNode();
    const job = await start(id, node);
    expect((await listed()).update?.job?.phase).toBe("requested");
    await node.report({ id: job, phase: "downloading", version: "0.3.0", progress: 40 });
    expect((await listed()).update?.job).toMatchObject({ phase: "downloading", progress: 40 });
    await node.report({ id: job, phase: "waiting", version: "0.3.0" });
    await node.report({ id: job, phase: "installing", version: "0.3.0" });
    await node.report({ id: job, phase: "restarting", version: "0.3.0" });
    node.socket.close(1000, "restart");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await listed()).update?.job?.phase).toBe("restarting");

    const next = await Node.connect(id, key, "0.3.0");
    next.info();
    await next.settle();
    const view = await listed();
    expect(view.nodeVersion).toBe("0.3.0");
    expect(view.update).toMatchObject({ available: false, job: { phase: "updated" } });

    // Reinstalling an older app must not keep saying it was updated.
    const older = await Node.connect(id, key, "0.2.0");
    older.info();
    await older.settle();
    expect((await listed()).update).toMatchObject({ available: true, job: null });
  });

  it("shows the reason a relaunched app reports for a failed install", async () => {
    const { id, key, node } = await capableNode();
    const job = await start(id, node);
    await node.report({ id: job, phase: "installing", version: "0.3.0" });
    node.socket.close(1000, "relaunch");

    const next = await Node.connect(id, key, "0.2.0");
    next.info({ id: job, phase: "failed", version: "0.3.0", error: "Blocked." });
    await next.settle();
    expect((await listed()).update?.job).toMatchObject({ phase: "failed", error: "Blocked." });
  });

  it("starts one update for two requests and ignores reports for another request", async () => {
    const { id, node } = await capableNode();
    const [first, second] = await Promise.all([requestUpdate(id), requestUpdate(id)]);
    expect([first.status, second.status]).toEqual([202, 202]);
    const job = (await node.next("update")).id;
    await node.settle();
    expect(node.frames.filter((frame) => frame.t === "update")).toEqual([]);
    await node.report({ id: "upd_other", phase: "failed", error: "no" });
    expect((await listed()).update?.job?.phase).toBe("requested");
    await node.report({ id: job, phase: "failed", error: "This computer stayed busy." });
    expect((await listed()).update?.job).toMatchObject({
      phase: "failed",
      error: "This computer stayed busy.",
    });
    expect(await start(id, node)).not.toBe(job);
  });

  it("keeps following a download across a reconnect", async () => {
    const { id, key, node } = await capableNode();
    const job = await start(id, node);
    node.socket.close(1000, "network");
    const next = await Node.connect(id, key, "0.2.0");
    next.info({ id: job, phase: "downloading", version: "0.3.0", progress: 70 });
    await next.settle();
    expect((await listed()).update?.job).toMatchObject({ phase: "downloading", progress: 70 });
  });

  it("fails an update the app no longer knows about after restarting", async () => {
    const { id, key, node } = await capableNode();
    const job = await start(id, node);
    await node.report({ id: job, phase: "restarting", version: "0.3.0" });
    node.socket.close(1000, "restart");
    const next = await Node.connect(id, key, "0.2.0");
    next.info();
    await next.settle();
    expect((await listed()).update?.job?.error).toContain("still on version 0.2.0");
  });

  it("times out instead of waiting forever", async () => {
    const { id, node } = await capableNode();
    const job = await start(id, node);
    await advance(UPDATE_PHASE_TIMEOUT_MS.requested + 1);
    await runDurableObjectAlarm(hub());
    expect((await listed()).update?.job).toMatchObject({ phase: "failed" });

    // A slow computer that answers late is still followed.
    await node.report({ id: job, phase: "restarting", version: "0.3.0" });
    await advance(UPDATE_PHASE_TIMEOUT_MS.restarting + 1);
    expect((await listed()).update?.job?.error).toContain("did not come back with version 0.3.0");
  });
});
