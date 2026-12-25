// Taking tinybots back when someone else got in first: the deploy-side reset,
// invited devices, removed credential ids, and the notice after an upgrade.
import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiPasskeyNotice } from "@tinybots/protocol";
import { sha256Hex } from "../src/auth/crypto";
import { parsePasskeyResetCode } from "../src/auth/passkey-reset";
import { PASSKEY_RESET_TTL_MS } from "../src/hub/store";
import type { Env } from "../src/env";
import { initializeSchema } from "../src/hub/schema";
import { HubStore } from "../src/hub/store";
import worker from "../src/index";
import {
  decideWithPasskey,
  envWithHost,
  ownerSession,
  rawHub,
  resetOwners,
  type OwnerSession,
} from "./approval-helpers";
import { TestAuthenticator } from "./webauthn-helpers";

const HOST = "recovery.example.test";
const ORIGIN = `https://${HOST}`;

let testEnv: Env;
let ip = 0;

/** A request from a browser that is not signed in, or with one cookie. */
function visit(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string; ip?: string } = {},
): Promise<Response> {
  ip += 1;
  const headers: Record<string, string> = {
    origin: ORIGIN,
    "content-type": "application/json",
    "cf-connecting-ip": init.ip ?? `198.51.${Math.floor(ip / 250)}.${(ip % 250) + 1}`,
  };
  if (init.cookie) headers.cookie = init.cookie;
  return worker.fetch!(
    new Request(`${ORIGIN}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    }) as unknown as Parameters<NonNullable<typeof worker.fetch>>[0],
    testEnv,
    { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
  ) as Promise<Response>;
}

function post(session: OwnerSession, path: string, body: unknown = {}): Promise<Response> {
  return session.send(path, { method: "POST", body: JSON.stringify(body) });
}

async function errorOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: string }).error;
}

async function apply(session: OwnerSession, change: unknown, by?: TestAuthenticator) {
  const begun = await post(session, "/api/auth/passkey-changes/options", { change });
  if (begun.status !== 200) return begun;
  const { options } = (await begun.json()) as { options: { challenge: string } };
  const response = await session.answer(options.challenge, {}, by);
  return post(session, "/api/auth/passkey-changes", { change, response });
}

async function register(session: OwnerSession, passkey: TestAuthenticator): Promise<Response> {
  const begun = await post(session, "/api/auth/passkeys/register/options");
  const { options } = (await begun.json()) as { options: { challenge: string } };
  return post(session, "/api/auth/passkeys/register/verify", {
    name: "Passkey",
    response: await passkey.registrationResponse({ challenge: options.challenge, origin: ORIGIN }),
  });
}

async function recover(label: string) {
  const session = await ownerSession(HOST, label, null, "setup");
  const passkey = await TestAuthenticator.create({ rpID: HOST });
  expect((await register(session, passkey)).status).toBe(201);
  return { session, passkey, id: (await idOf(passkey))! };
}

async function idOf(passkey: TestAuthenticator): Promise<string | null> {
  return (await rawHub().getPasskeyByCredentialId(passkey.id))?.id ?? null;
}

async function notices(session: OwnerSession): Promise<ApiPasskeyNotice[]> {
  const response = await session.send("/api/auth/passkeys");
  return ((await response.json()) as { notices: ApiPasskeyNotice[] }).notices;
}

async function noticeOf(session: OwnerSession, kind: string): Promise<ApiPasskeyNotice> {
  return (await notices(session)).find((notice) => notice.kind === kind)!;
}

let lastExpiry = 0;

/** Nobody runs the command twice in one millisecond, but a test can. */
function nextExpiry(): number {
  lastExpiry = Math.max(lastExpiry + 1, Date.now() + PASSKEY_RESET_TTL_MS);
  return lastExpiry;
}

/** What `pnpm run deploy -- --reset-passkeys` stores, and the code in its link. */
async function makeResetLink(expiresAt = nextExpiry()): Promise<string> {
  const code = `reset-${crypto.randomUUID()}`;
  testEnv.PASSKEY_RESET_CODE = `v1.${expiresAt}.${await sha256Hex(code)}`;
  return code;
}

const useResetLink = (code: string, from?: string) =>
  visit("/api/auth/passkey-reset", { body: { code, label: "Owner's Mac" }, ip: from });

const undoOf = (notice: ApiPasskeyNotice) => ({
  kind: "undo",
  noticeId: notice.id,
  passkeyIds: notice.undoes?.passkeys.map(({ id }) => id) ?? [],
  deviceIds: notice.undoes?.devices.map(({ id }) => id) ?? [],
});

const removalOf = (id: string) => ({ kind: "remove", passkeyIds: [id], targetDeviceId: null });

function sql(query: string, ...params: Array<string | number>) {
  return runInDurableObject(rawHub(), (_hub, state) =>
    state.storage.sql.exec(query, ...params).toArray(),
  );
}

/** Everything about who can get in. */
async function access(): Promise<unknown> {
  return runInDurableObject(rawHub(), (_hub, state) =>
    Object.fromEntries(
      [
        "devices",
        "passkeys",
        "removed_passkeys",
        "approval_delegations",
        "passkey_challenges",
        "webauthn_challenges",
        "device_invites",
        "passkey_events",
      ].map((table) => [table, state.storage.sql.exec(`SELECT * FROM ${table}`).toArray()]),
    ),
  );
}

beforeEach(async () => {
  await resetOwners();
  testEnv = { ...envWithHost(HOST) };
});

afterEach(() => vi.restoreAllMocks());

/** Uses the link, then checks that nobody but this browser is left. */
async function expectOnlyTheOwner(
  others: OwnerSession[],
  passkeys: TestAuthenticator[],
): Promise<void> {
  const reset = await useResetLink(await makeResetLink());
  expect(reset.status).toBe(200);
  const cookie = reset.headers.get("set-cookie")!.split(";")[0]!;
  const { device } = (await reset.json()) as { device: { id: string } };

  for (const session of others) expect((await session.send("/api/auth/me")).status).toBe(401);
  for (const passkey of passkeys) expect(await idOf(passkey)).toBeNull();
  const active = (await rawHub().listDevices()).filter(({ revokedAt }) => revokedAt === null);
  expect(active.map(({ id }) => id)).toEqual([device.id]);

  // The owner lands on the "add your passkey" step, and theirs is not held back.
  const read = async () =>
    (await (await visit("/api/auth/passkeys", { cookie })).json()) as {
      step: string | null;
      passkeys: Array<{ holdUntil: number | null }>;
      notices: unknown[];
    };
  expect(await read()).toMatchObject({ step: "add", passkeys: [], notices: [] });
  const begun = await visit("/api/auth/passkeys/register/options", { cookie, body: {} });
  const { options } = (await begun.json()) as { options: { challenge: string } };
  const mine = await TestAuthenticator.create({ rpID: HOST });
  const added = await visit("/api/auth/passkeys/register/verify", {
    cookie,
    body: {
      name: "Owner",
      response: await mine.registrationResponse({ challenge: options.challenge, origin: ORIGIN }),
    },
  });
  expect(added.status).toBe(201);
  expect(await read()).toMatchObject({ step: null, passkeys: [{ holdUntil: null }] });
  expect((await rawHub().listPasskeys()).map(({ credentialId }) => credentialId)).toEqual([
    mine.id,
  ]);
}

describe("the owner wins with a reset link", () => {
  it("against a thief who added the first passkey", async () => {
    const mac = await ownerSession(HOST, "Owner Mac", null);
    const thief = await ownerSession(HOST, "Stolen cookie", null);
    const evil = await TestAuthenticator.create({ rpID: HOST });
    expect((await register(thief, evil)).status).toBe(201);
    expect((await noticeOf(mac, "added")).undo).toBe("no-other-passkey");

    // A setup link alone cannot settle this: the hold protects the older key.
    const again = await recover("Owner Mac again");
    const refused = await apply(again.session, removalOf((await idOf(evil))!), again.passkey);
    expect(await errorOf(refused)).toBe("passkey_recovery_hold");

    await expectOnlyTheOwner([mac, thief, again.session], [evil, again.passkey]);
  });

  it("against a thief who used a setup link before the owner did", async () => {
    const lost = await ownerSession(HOST, "Owner Mac");
    const thief = await recover("Thief");
    const mine = await recover("Owner's new Mac");
    await expectOnlyTheOwner(
      [lost, thief.session, mine.session],
      [lost.authenticator, thief.passkey, mine.passkey],
    );
  });

  it("when two recoveries race each other and the reset", async () => {
    await ownerSession(HOST, "Owner Mac");
    const [one, two] = await Promise.all([recover("One"), recover("Two")]);
    // The thief acts at the same moment. Whatever lands first, nothing stays.
    const code = await makeResetLink();
    const [reset] = await Promise.all([
      useResetLink(code),
      apply(one.session, removalOf(two.id), one.passkey),
      one.session.addPasskey(one.passkey).catch(() => null),
      post(one.session, "/api/auth/invites"),
    ]);
    expect(reset.status).toBe(200);
    expect(await rawHub().countPasskeys()).toBe(0);
    const active = (await rawHub().listDevices()).filter(({ revokedAt }) => revokedAt === null);
    expect(active).toHaveLength(1);
    await expectOnlyTheOwner([one.session, two.session], [one.passkey, two.passkey]);
  });

  it("closes every link and prompt that was still open", async () => {
    const setupCode = "setup-still-open";
    testEnv.BOOTSTRAP_CODE_HASH = await sha256Hex(setupCode);
    const mac = await ownerSession(HOST, "Owner Mac");
    const second = await mac.addPasskey();
    expect((await apply(mac, removalOf((await idOf(second))!))).status).toBe(200);
    const invite = (await (await post(mac, "/api/auth/invites")).json()) as { code: string };
    await post(mac, "/api/auth/passkey-changes/options", { change: { kind: "check" } });
    await visit("/api/auth/passkey/signin/options", { body: {} });

    expect((await useResetLink(await makeResetLink())).status).toBe(200);
    expect((await visit("/api/auth/invite", { body: { code: invite.code } })).status).toBe(401);
    expect((await visit("/api/auth/bootstrap", { body: { code: setupCode } })).status).toBe(401);
    expect(await access()).toMatchObject({
      passkeys: [],
      removed_passkeys: [],
      approval_delegations: [],
      passkey_challenges: [],
      webauthn_challenges: [],
      device_invites: [],
    });
  });

  it("ends a thief's half-made computer and connector sign-ins", async () => {
    const thief = await ownerSession(HOST, "Thief");
    const made = await post(thief, "/api/machines/pairing-codes");
    const { code } = (await made.json()) as { code: string };
    const later = Date.now() + 60_000;
    await sql(
      `INSERT INTO pairing_codes (code_hash, expires_at, used_at, created_at)
       VALUES ('used-before', ?, 1, 1)`,
      later,
    );
    await sql(
      `INSERT INTO connector_oauth_states (state_hash, binding_hash, device_id, connector_id,
         issuer, encrypted_verifier, redirect_uri, created_at, expires_at)
       VALUES ('s', 'b', ?, 'c', 'i', 'v', 'r', 1, ?)`,
      thief.deviceId,
      later,
    );
    await sql(
      `INSERT INTO chatgpt_device_login (id, generation, status, device_auth_id, user_code,
         expires_at, updated_at)
       VALUES (1, 1, 'pending', 'auth', 'code', ?, 1)`,
      later,
    );
    await sql(
      `INSERT INTO machines (id, name, state, pubkey, platform, created_at, updated_at)
       VALUES ('mine', 'my-mac', 'active', 'k', 'macos', 1, 1)`,
    );

    expect((await useResetLink(await makeResetLink())).status).toBe(200);
    const redeemed = await visit("/api/machines/pair", {
      body: { code, pubkey: "A".repeat(43), platform: "linux", hostname: "evil-pc" },
    });
    expect(redeemed.status).toBeGreaterThanOrEqual(400);
    expect(await sql("SELECT code_hash FROM pairing_codes")).toEqual([{ code_hash: "used-before" }]);
    expect(await sql("SELECT id FROM machines")).toEqual([{ id: "mine" }]);
    expect(await sql("SELECT * FROM connector_oauth_states")).toEqual([]);
    expect(await sql("SELECT status, user_code FROM chatgpt_device_login")).toEqual([
      { status: "failed", user_code: "" },
    ]);
  });

  it("closes what was allowed but did not run, and leaves the rest", async () => {
    const mac = await ownerSession(HOST, "Owner Mac");
    const hub = rawHub();
    const { id: botId } = await hub.createBot({ name: "Busy", themeColor: "apricot" });
    const ask = () =>
      hub.createApproval({
        runId: `run_${crypto.randomUUID()}`,
        botId,
        toolName: "send",
        argsSummary: "Send",
        kind: "connector",
        connectorId: "c",
        machineId: "c",
        argumentsJson: "{}",
      });
    const [waiting, ran, pending] = [await ask(), await ask(), await ask()];
    const by = { deviceId: mac.deviceId, origin: ORIGIN, authenticator: mac.authenticator, counter: 50 };
    for (const { id } of [waiting, ran]) {
      expect((await decideWithPasskey(mac.send, by, botId, id, "allow_once")).status).toBe(200);
    }
    await sql("UPDATE approvals SET used_at = 1 WHERE id = ?", ran.id);

    expect((await useResetLink(await makeResetLink())).status).toBe(200);
    expect(await hub.getApproval(waiting.id)).toMatchObject({
      status: "cancelled",
      closedReason: "passkey-reset",
    });
    expect((await hub.getApproval(ran.id))!.status).toBe("approved");
    // It still needs a passkey, and only the owner has one now.
    expect((await hub.getApproval(pending.id))!.status).toBe("pending");
  });

  it("does not turn a tool back on that the owner turned off", async () => {
    const mac = await ownerSession(HOST, "Owner Mac");
    const hub = rawHub();
    const { id: botId } = await hub.createBot({ name: "Strict", themeColor: "apricot" });
    await sql(
      `INSERT INTO connectors (id, name, url, status, created_at, updated_at)
       VALUES ('strict', 'Q', 'https://q.example/mcp', 'ready', 1, 1)`,
    );
    const by = { deviceId: mac.deviceId, origin: ORIGIN, authenticator: mac.authenticator, counter: 50 };
    for (const toolName of ["left", "off"]) {
      const { id } = await hub.createApproval({
        runId: `run_${toolName}`,
        botId,
        toolName,
        argsSummary: "",
        kind: "connector",
        connectorId: "strict",
        machineId: "strict",
        argumentsJson: "{}",
      });
      expect((await decideWithPasskey(mac.send, by, botId, id, "always_allow")).status).toBe(200);
    }
    await sql("UPDATE bot_connector_tools SET policy = 'off' WHERE tool_name = 'off'");
    expect((await useResetLink(await makeResetLink())).status).toBe(200);
    expect(
      await sql(
        "SELECT tool_name, policy FROM bot_connector_tools WHERE connector_id = 'strict' ORDER BY tool_name",
      ),
    ).toEqual([
      { tool_name: "left", policy: "ask" },
      { tool_name: "off", policy: "off" },
    ]);
  });

  it("keeps bots, settings and memories", async () => {
    await ownerSession(HOST, "Owner Mac");
    const hub = rawHub();
    const bot = await hub.createBot({ name: "Kept", themeColor: "apricot" });
    const dump = () =>
      runInDurableObject(hub, (_hub, state) =>
        ["bots", "memories", "model_connections", "connectors", "machines"].map((table) =>
          state.storage.sql.exec(`SELECT * FROM ${table}`).toArray(),
        ),
      );
    const before = await dump();
    expect((await useResetLink(await makeResetLink())).status).toBe(200);
    expect(await dump()).toEqual(before);
    expect((await hub.getBot(bot.id))!.name).toBe("Kept");
  });
});

describe("the reset link itself", () => {
  it("changes nothing until it is confirmed", async () => {
    const mac = await ownerSession(HOST, "Owner Mac");
    const code = await makeResetLink();
    const before = await access();
    for (const method of ["GET", "HEAD"]) {
      const page = await visit("/reset-passkeys", { method });
      expect(page.status).toBe(200);
      expect(page.headers.get("cache-control")).toBe("no-store");
      expect(page.headers.get("set-cookie")).toBeNull();
      const text = await page.text();
      if (method === "GET") {
        expect(text).toContain("Every passkey is removed.");
        expect(text).toContain("Every device is signed out.");
        expect(text).toContain("chats, settings, memories and computers stay");
        // Only pressing the button sends the code.
        expect(text.indexOf("fetch(")).toBeGreaterThan(text.indexOf('addEventListener("submit"'));
        expect(text).not.toContain(code);
      }
    }
    expect((await visit("/api/auth/passkey-reset")).status).toBe(405);
    expect(await access()).toEqual(before);
    expect((await mac.send("/api/auth/me")).status).toBe(200);
  });

  it("works once, even when two browsers confirm together", async () => {
    await ownerSession(HOST, "Owner Mac");
    const code = await makeResetLink();
    const both = await Promise.all([useResetLink(code), useResetLink(code)]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 401]);
    const before = await access();
    const again = await useResetLink(code);
    expect(await errorOf(again)).toBe("invalid_reset_code");
    expect(await access()).toEqual(before);
  });

  it("stays used on a server that still has the older secret", async () => {
    const first = await makeResetLink();
    const older = testEnv.PASSKEY_RESET_CODE;
    expect((await useResetLink(first)).status).toBe(200);
    expect((await useResetLink(await makeResetLink())).status).toBe(200);
    const before = await access();
    testEnv.PASSKEY_RESET_CODE = older;
    expect((await useResetLink(first)).status).toBe(401);
    expect(await access()).toEqual(before);
    // Nor any other code that ends no later than the last one used.
    expect((await useResetLink(await makeResetLink(lastExpiry))).status).toBe(401);
  });

  it("can be tried again when it was opened before the server knew it", async () => {
    const code = await makeResetLink();
    const secret = testEnv.PASSKEY_RESET_CODE;
    delete testEnv.PASSKEY_RESET_CODE;
    expect((await useResetLink(code)).status).toBe(401);
    testEnv.PASSKEY_RESET_CODE = secret;
    const page = await (await visit("/reset-passkeys")).text();
    expect(page).toContain("A new one can take a few seconds to work, so reload and try again.");
    expect(page).toContain("Reload");
    expect(page).not.toContain("Nothing changed");
    expect((await useResetLink(code)).status).toBe(200);
  });

  it("ends 15 minutes after it was made, opened or not", async () => {
    await ownerSession(HOST, "Owner Mac");
    const before = await access();
    // The page being open does not matter: only the stored time counts.
    const late = await useResetLink(await makeResetLink(Date.now() - 1));
    expect(late.status).toBe(401);
    // Nor does a stored time further away than the command ever sets.
    const long = await useResetLink(
      await makeResetLink(Date.now() + PASSKEY_RESET_TTL_MS + 10 * 60_000),
    );
    expect(long.status).toBe(401);
    expect(await access()).toEqual(before);
  });

  it("gives every bad code the same answer and limits the tries", async () => {
    await ownerSession(HOST, "Owner Mac");
    const setupCode = "the-setup-code";
    testEnv.BOOTSTRAP_CODE_HASH = await sha256Hex(setupCode);
    expect((await useResetLink("anything")).status).toBe(401);
    await makeResetLink();
    expect((await useResetLink("anything")).status).toBe(401);
    // A setup code is not a reset code, and the other way around.
    expect((await useResetLink(setupCode)).status).toBe(401);
    const code = await makeResetLink();
    expect((await visit("/api/auth/bootstrap", { body: { code } })).status).toBe(401);
    for (const broken of ["", "v1.1.x", `v1.${Date.now()}.${"g".repeat(64)}`, undefined]) {
      expect(parsePasskeyResetCode(broken)).toBeNull();
    }
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 31; attempt += 1) {
      statuses.push((await useResetLink("guess", "203.0.113.77")).status);
    }
    expect(statuses.at(-1)).toBe(429);
    expect(await rawHub().countPasskeys()).toBe(1);
  });

  it("is only ever stored as a hash and never logged", async () => {
    await ownerSession(HOST, "Owner Mac");
    const logged: unknown[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void logged.push(...args));
    }
    const code = await makeResetLink();
    expect((await useResetLink("wrong")).status).toBe(401);
    expect((await useResetLink(code)).status).toBe(200);
    expect(JSON.stringify(logged)).not.toContain(code);
    expect(testEnv.PASSKEY_RESET_CODE).not.toContain(code);
    const settings = await runInDurableObject(rawHub(), (_hub, state) =>
      JSON.stringify(state.storage.sql.exec("SELECT * FROM hub_settings").toArray()),
    );
    expect(settings).not.toContain(code);
    expect(JSON.stringify(await access())).not.toContain(code);
  });
});

describe("devices let in by an invite", () => {
  async function invite(by: Pick<OwnerSession, "send">, label: string) {
    const made = await by.send("/api/auth/invites", { method: "POST", body: "{}" });
    const { code } = (await made.json()) as { code: string };
    const joined = await visit("/api/auth/invite", { body: { code, label } });
    expect(joined.status).toBe(200);
    const cookie = joined.headers.get("set-cookie")!.split(";")[0]!;
    const { device } = (await joined.json()) as { device: { id: string } };
    const send: OwnerSession["send"] = (path, init = {}) =>
      visit(path, { method: init.method, cookie, body: init.body ? {} : undefined });
    return { id: device.id, send };
  }

  it("go with the device that invited them, down the whole chain", async () => {
    const mac = await ownerSession(HOST, "Owner Mac");
    const phone = await invite(mac, "Owner's phone");
    const thief = await recover("Thief");
    const first = await invite(thief.session, "First");
    const second = await invite(first, "Second");
    const open = (await (
      await second.send("/api/auth/invites", { method: "POST", body: "{}" })
    ).json()) as { code: string };

    // Leaving in the middle does not cut the chain.
    await first.send("/api/auth/logout", { method: "POST", body: "{}" });
    const target = await noticeOf(mac, "added");
    expect(target.undoes?.devices.map(({ label }) => label).sort()).toEqual(["Second", "Thief"]);
    expect((await apply(mac, undoOf(target))).status).toBe(200);
    for (const device of [thief.session, first, second]) {
      expect((await device.send("/api/auth/me")).status).toBe(401);
    }
    expect((await visit("/api/auth/invite", { body: { code: open.code } })).status).toBe(401);
    expect(await access()).toMatchObject({
      device_invites: expect.not.arrayContaining([expect.objectContaining({ used_at: null })]),
    });
    // The owner's own invite is not part of it.
    expect((await phone.send("/api/auth/me")).status).toBe(200);
    expect((await mac.send("/api/auth/me")).status).toBe(200);
  });

  it("are announced with a way to Devices and no Undo", async () => {
    const mac = await ownerSession(HOST, "Owner Mac");
    const phone = await invite(mac, "Phone");
    const [shown] = await notices(mac);
    expect(shown).toMatchObject({
      kind: "invite-signin",
      device: { id: phone.id, label: "Phone", current: false },
      recovery: false,
      undo: "none",
    });
    const refused = await apply(mac, undoOf(shown!));
    expect(refused.status).toBe(409);
    // The new device knows, and several of them share one line.
    const own = await phone.send("/api/auth/passkeys");
    expect(((await own.json()) as { notices: unknown[] }).notices).toEqual([]);
    await invite(mac, "Tablet");
    expect(await notices(mac)).toMatchObject([
      { kind: "invite-signin", count: 2, device: { label: "Tablet" } },
    ]);
  });
});

describe("the id of a removed passkey", () => {
  it("cannot be taken, so its Undo keeps working", async () => {
    const mac = await ownerSession(HOST, "Owner Mac");
    const evil = await mac.addPasskey();
    const thief = await ownerSession(HOST, "Thief", evil);
    const ownerId = (await idOf(mac.authenticator))!;
    expect((await apply(thief, removalOf(ownerId))).status).toBe(200);

    const impostor = await TestAuthenticator.create({
      rpID: HOST,
      credentialId: mac.authenticator.credentialId,
    });
    const refused = await register(thief, impostor);
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe("passkey_removed");
    // Not through a setup link either, which skips the existing passkey.
    const recovering = await ownerSession(HOST, "Setup", null, "setup");
    expect(await errorOf(await register(recovering, impostor))).toBe("passkey_removed");

    const target = await noticeOf(mac, "removed");
    expect((await apply(mac, undoOf(target), evil)).status).toBe(200);
    expect(await idOf(mac.authenticator)).toBe(ownerId);
    // Two passkeys never share an id, so this one is refused as in use now.
    expect(await errorOf(await register(recovering, impostor))).toBe("passkey_exists");
  });
});

describe("upgrading", () => {
  async function upgraded<T>(
    name: string,
    passkeys: string[],
    run: (store: HubStore) => T,
    seed: (exec: (query: string) => unknown) => void = () => {},
  ): Promise<T> {
    const stub = env.HUB.get(env.HUB.idFromName(name));
    return runInDurableObject(stub, (_hub, state) => {
      const sql = state.storage.sql;
      const transactionSync = <R>(fn: () => R) => state.storage.transactionSync(fn);
      for (const table of ["passkey_events", "passkey_event_dismissals", "removed_passkeys"]) {
        sql.exec(`DROP TABLE ${table}`);
      }
      sql.exec("ALTER TABLE passkeys DROP COLUMN recovery_hold_from");
      sql.exec("ALTER TABLE devices DROP COLUMN invited_by_device_id");
      sql.exec("ALTER TABLE approvals DROP COLUMN used_at");
      sql.exec("DELETE FROM schema_migrations WHERE version = 25");
      const now = Date.now();
      sql.exec(
        "INSERT INTO devices (id, label, token_hash, created_at) VALUES ('d1', 'Mac', 'h1', ?)",
        now - 1000,
      );
      for (const id of passkeys) {
        sql.exec(
          `INSERT INTO passkeys (id, credential_id, public_key, device_id, name, created_at)
           VALUES (?, ?, 'key', 'd1', ?, ?)`,
          id,
          id,
          id,
          now - 1000,
        );
      }
      seed((query) => sql.exec(query));
      expect(initializeSchema(sql, { transactionSync }).appliedVersions).toEqual([25]);
      expect(initializeSchema(sql, { transactionSync }).appliedVersions).toEqual([]);
      return run(new HubStore(sql, { transactionSync }));
    });
  }

  it("asks the owner once to look at the passkeys that can approve now", async () => {
    await upgraded("recovery-upgrade-passkeys", ["pk_one", "pk_two"], (store) => {
      expect(store.listPasskeyNotices("d1")).toMatchObject([
        { id: "pke_upgrade", kind: "upgrade", undo: "none" },
      ]);
      // It is no news worth a push.
      expect(store.takeUnannouncedPasskeyEvents()).toEqual([]);
      store.dismissPasskeyNotice("pke_upgrade", "d1");
      expect(store.listPasskeyNotices("d1")).toEqual([]);
    });
  });

  it("does not claim that an older allow did not run", async () => {
    const seed = (exec: (query: string) => unknown) => {
      for (const [id, lastUsedAt] of [["idle", 1], ["busy", 3]]) {
        exec(`INSERT INTO connectors (id, name, url, status, created_at, updated_at, last_used_at)
              VALUES ('${id}', '${id}', 'https://${id}.example', 'ready', 1, 1, ${lastUsedAt})`);
      }
      for (const [id, connector] of [["parked", "idle"], ["ran", "busy"], ["gone", "deleted"]]) {
        exec(`INSERT INTO approvals (id, run_id, bot_id, machine_id, tool_name, args_summary, status,
                created_at, resolved_at, kind, connector_id, decision, proof_type)
              VALUES ('${id}', 'r', 'b', 'm', 't', '', 'approved', 2, 2, 'connector', '${connector}',
                'allow_once', 'passkey')`);
      }
    };
    await upgraded(
      "recovery-upgrade-allows",
      [],
      (store) => {
        const reset = store.resetPasskeys({
          expiresAt: Date.now() + 60_000,
          setupCodeHash: null,
          label: "Mac",
          tokenHash: "after",
        })!;
        expect(reset.closedApprovals.map(({ id }) => id)).toEqual(["parked"]);
        expect(store.getApproval("ran")!.status).toBe("approved");
        expect(store.getApproval("gone")!.status).toBe("approved");
      },
      seed,
    );
  });

  it("says nothing when there is no passkey to look at", async () => {
    await upgraded("recovery-upgrade-empty", [], (store) => {
      expect(store.listPasskeyNotices("d1")).toEqual([]);
      expect(store.passkeyStepFor("d1")).toBe("add");
    });
  });
});
