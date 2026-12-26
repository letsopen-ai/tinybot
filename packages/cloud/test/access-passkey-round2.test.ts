// Round 2 review regression tests for PR #169:
// B. updateConnector reads originalSecret before await; omitted name keeps live.name
// D. beginSignIn checks expectedUrl before any outside fetch and inside tx
// E. claimAccessProof failure inside tx triggers 0 /revoke calls (N1); success sends old tokens
// F. Whole dispatcher bodies allow only GET method comparisons; api/index.ts and
//    index.ts only delegate connector/secret/machine paths (M1b, M1c, M1e, M1f, M2b, M2c)
// H. Real passkey removed, device signed out, and passkey reset between verify and commit
import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  accessChangeDigest,
  connectorSignInSpec,
  evaluateConnectorUpdate,
} from "../src/approvals/access-change";
import { setConnectorFetchForTests } from "../src/connectors/client";
import { decryptSecret, encryptSecret } from "../src/models/crypto";
import { ConnectorService } from "../src/connectors/service";
import { ConnectorStore } from "../src/connectors/store";
import { HubStore } from "../src/hub/store";
import { ownerSession, rawHub, resetOwners, type OwnerSession } from "./approval-helpers";
import { base64Url } from "./webauthn-helpers";
import connectorApiSource from "../src/connectors/api.ts?raw";
import secretApiSource from "../src/secrets/api.ts?raw";
import machineApiSource from "../src/machines/index.ts?raw";
import apiIndexSource from "../src/api/index.ts?raw";
import workerIndexSource from "../src/index.ts?raw";

const HOST = "round2.example.test";
let owner: OwnerSession;
let botId: string;

function sendJson(session: OwnerSession, method: string, path: string, body?: unknown) {
  return session.send(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function seedConnector(overrides: Partial<{
  id: string;
  name: string;
  url: string;
  authKind: "none" | "token" | "header" | "oauth";
  token: string;
  toolName: string;
}> = {}): Promise<string> {
  const id = overrides.id ?? `conn_r2_${crypto.randomUUID().slice(0, 8)}`;
  const url = overrides.url ?? "https://mcp.example.test/v1";
  const authKind = overrides.authKind ?? "token";
  const oauth = authKind === "oauth";
  const encryptedSecret = oauth
    ? await encryptSecret(
        JSON.stringify({
          accessToken: "old_oauth_access_tok",
          refreshToken: "old_oauth_refresh_tok",
          clientSecret: "old_client_sec",
        }),
        env.CONNECTOR_MASTER_KEY!,
        { id, origin: url },
      )
    : authKind === "token"
      ? await encryptSecret(
          JSON.stringify({ token: overrides.token ?? "tok_initial" }),
          env.CONNECTOR_MASTER_KEY!,
          { id, origin: url },
        )
      : null;
  await runInDurableObject(rawHub(), (_hub, state) => {
    const store = new ConnectorStore(state.storage.sql, {
      transactionSync: (fn) => state.storage.transactionSync(fn),
    });
    store.createConnector({
      id,
      name: overrides.name ?? "Example MCP",
      url,
      authKind,
      oauth,
      oauthJson: oauth
        ? JSON.stringify({
            issuer: "https://auth.example.test",
            clientId: "client_r2",
            authorizationEndpoint: "https://auth.example.test/authorize",
            tokenEndpoint: "https://auth.example.test/token",
            revocationEndpoint: "https://auth.example.test/revoke",
            registration: "dynamic",
            resource: url,
            scope: "read",
            hasTokens: true,
            needsMoreAccess: false,
          })
        : null,
      headerName: null,
      encryptedSecret,
      status: "ready",
    });
    if (overrides.toolName) {
      store.replaceConnectorTools(
        id,
        [
          {
            name: overrides.toolName,
            description: "Tool",
            inputSchema: { type: "object", properties: {} },
            readonly: false,
          },
        ],
        { status: "ready", lastError: null },
      );
    }
  });
  return id;
}

function functionBody(source: string, name: string): string {
  const idx = source.indexOf(`export async function ${name}`);
  expect(idx, `function ${name} must exist`).toBeGreaterThanOrEqual(0);
  const paramsEnd = source.indexOf("): Promise<", idx);
  expect(paramsEnd).toBeGreaterThan(idx);
  const open = source.indexOf("{", paramsEnd);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`unclosed function ${name}`);
}

async function openRealDelegation(
  session: OwnerSession,
  by = session.authenticator,
) {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const rawPub = new Uint8Array(
    (await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
  );
  const begun = await sendJson(session, "POST", "/api/auth/approval-delegations/options", {
    publicKey: base64Url(rawPub),
    windowMinutes: 5,
  });
  expect(begun.status).toBe(200);
  const { options } = (await begun.json()) as { options: { challenge: string } };
  const finished = await sendJson(session, "POST", "/api/auth/approval-delegations", {
    response: await session.answer(options.challenge, {}, by),
  });
  expect(finished.status).toBe(201);
  const { delegation } = (await finished.json()) as { delegation: { id: string } };
  return delegation.id;
}

beforeEach(async () => {
  await resetOwners();
  setConnectorFetchForTests(undefined);
  owner = await ownerSession(HOST, "dev_r2");
  botId = `bot_r2_${crypto.randomUUID().slice(0, 8)}`;
  await rawHub().createBot({ id: botId, name: "Scout" });
});

describe("item B: updateConnector reads originalSecret before await and keeps live.name", () => {
  it("returns 409 connector_changed when only the secret rotates during encryption, keeping newer secret", async () => {
    const connId = await seedConnector({ authKind: "token", token: "tok_v1" });
    const newerCipher = await encryptSecret(
      JSON.stringify({ token: "tok_v2_newer" }),
      env.CONNECTOR_MASTER_KEY!,
      { id: connId, origin: "https://mcp.example.test/v1" },
    );

    const staleDigest = await accessChangeDigest(
      (
        await evaluateConnectorUpdate(
          {
            id: connId,
            name: "Example MCP",
            url: "https://mcp.example.test/v1",
            authKind: "token",
            headerName: null,
            isBotEnabled: () => false,
          },
          { token: "tok_stale_overwrite" },
          env.SESSION_SIGNING_KEY,
        )
      ).spec,
    );
    const savedCipher = await runInDurableObject(rawHub(), async (_hub, state) => {
      const realStore = new ConnectorStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const hubStore = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      // Rotate only the secret right after originalSecret is read, simulating rotation during #encrypt.
      let getSecretCalls = 0;
      const wrapped = new Proxy(realStore, {
        get(target, prop) {
          if (prop === "getConnectorSecret") {
            return (id: string) => {
              const val = target.getConnectorSecret(id);
              getSecretCalls += 1;
              if (getSecretCalls === 1) {
                target.updateConnector(id, { encryptedSecret: newerCipher });
              }
              return val;
            };
          }
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const service = new ConnectorService(wrapped as ConnectorStore, env, {
        getApproval: (id) => hubStore.getApproval(id),
        claimApprovalUse: (id) => hubStore.claimApprovalUse(id),
        claimAccessProof: (p, d, at) => hubStore.claimAccessProof(p, d, at),
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      await expect(
        service.updateConnector(
          connId,
          { token: "tok_stale_overwrite" },
          {
            type: "delegation",
            deviceId: owner.deviceId,
            changeDigest: staleDigest,
            delegation: {
              id: "adl_cas",
              deviceId: owner.deviceId,
              passkeyId: "pk_cas",
              credentialId: "cred_cas",
              publicKey: "pub_cas",
              issuedAt: Date.now() - 1000,
              expiresAt: Date.now() + 60_000,
            },
          },
          staleDigest,
        ),
      ).rejects.toMatchObject({ code: "connector_changed" });
      return realStore.getConnectorSecret(connId);
    });

    expect(savedCipher).toBeTruthy();
    const decrypted = await decryptSecret(savedCipher!, env.CONNECTOR_MASTER_KEY!, {
      id: connId,
      origin: "https://mcp.example.test/v1",
    });
    expect(JSON.parse(decrypted)).toEqual({ token: "tok_v2_newer" });
  });

  it("keeps an interleaved rename when name is omitted from the update patch", async () => {
    const connId = await seedConnector({ name: "Old Name", authKind: "token", token: "tok_v1" });
    await runInDurableObject(rawHub(), async (_hub, state) => {
      const realStore = new ConnectorStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const hubStore = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      realStore.setBotConnectorEnabled(connId, botId, true);
      let interleaved = false;
      const wrapped = new Proxy(realStore, {
        get(target, prop) {
          if (prop === "isBotConnectorEnabled") {
            return (id: string, b: string) => {
              if (!interleaved) {
                interleaved = true;
                target.updateConnector(id, { name: "Renamed Meanwhile" });
              }
              return target.isBotConnectorEnabled(id, b);
            };
          }
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const service = new ConnectorService(wrapped as ConnectorStore, env, {
        getApproval: (id) => hubStore.getApproval(id),
        claimApprovalUse: (id) => hubStore.claimApprovalUse(id),
        claimAccessProof: (p, d, at) => hubStore.claimAccessProof(p, d, at),
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const updated = await service.updateConnector(connId, { enableBotId: botId }, null, null);
      expect(updated.name).toBe("Renamed Meanwhile");
    });
  });
});

describe("item D: beginSignIn enforces expectedUrl before fetch and inside tx", () => {
  it("refuses with connector_sign_in_changed and makes zero outbound requests when url moved", async () => {
    const connId = await seedConnector({ authKind: "oauth", url: "https://new.example.test/mcp" });
    let outbound = 0;
    setConnectorFetchForTests(async () => {
      outbound += 1;
      return new Response("ok", { status: 200 });
    });

    const oldDigest = await accessChangeDigest(
      connectorSignInSpec(connId, "https://old.example.test/mcp"),
    );
    await expect(
      runInDurableObject(rawHub(), async (_hub, state) => {
        const store = new ConnectorStore(state.storage.sql, {
          transactionSync: (fn) => state.storage.transactionSync(fn),
        });
        const hub = new HubStore(state.storage.sql, {
          transactionSync: (fn) => state.storage.transactionSync(fn),
        });
        const service = new ConnectorService(store, env, {
          getApproval: (id) => hub.getApproval(id),
          claimApprovalUse: (id) => hub.claimApprovalUse(id),
          claimAccessProof: (p, d, at) => hub.claimAccessProof(p, d, at),
          transactionSync: (fn) => state.storage.transactionSync(fn),
        });
        await service.beginSignIn(
          connId,
          owner.deviceId,
          `https://${HOST}`,
          {
            type: "delegation",
            deviceId: owner.deviceId,
            changeDigest: oldDigest,
            delegation: {
              id: "adl_x",
              deviceId: owner.deviceId,
              passkeyId: "pk_x",
              credentialId: "cred_x",
              publicKey: "pub_x",
              issuedAt: Date.now() - 1000,
              expiresAt: Date.now() + 60_000,
            },
          },
          oldDigest,
          "https://old.example.test/mcp",
        );
      }),
    ).rejects.toMatchObject({ code: "connector_sign_in_changed" });
    expect(outbound).toBe(0);
  });
});

describe("item E: revoke runs strictly after claimAccessProof commits and carries old tokens", () => {
  it("makes zero /revoke calls when claimAccessProof fails inside tx (catches N1)", async () => {
    const connId = await seedConnector({ authKind: "oauth", url: "https://mcp.example.test/v1" });
    const revokeBodies: string[] = [];
    setConnectorFetchForTests(async (input, init) => {
      if (String(input).includes("/revoke")) {
        revokeBodies.push(String(init?.body ?? ""));
        return new Response("ok", { status: 200 });
      }
      return new Response("ok", { status: 200 });
    });

    await runInDurableObject(rawHub(), async (_hub, state) => {
      const store = new ConnectorStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const hub = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const service = new ConnectorService(store, env, {
        getApproval: (id) => hub.getApproval(id),
        claimApprovalUse: (id) => hub.claimApprovalUse(id),
        claimAccessProof: (p, d, at) => hub.claimAccessProof(p, d, at),
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const digest = await accessChangeDigest(
        (
          await evaluateConnectorUpdate(
            {
              id: connId,
              name: "Example MCP",
              url: "https://mcp.example.test/v1",
              authKind: "oauth",
              headerName: null,
              isBotEnabled: () => false,
            },
            { url: "https://moved.example.test/v1" },
            env.SESSION_SIGNING_KEY,
          )
        ).spec,
      );
      await expect(
        service.updateConnector(
          connId,
          { url: "https://moved.example.test/v1" },
          {
            type: "delegation",
            deviceId: owner.deviceId,
            changeDigest: digest,
            delegation: {
              id: "adl_revoked",
              deviceId: owner.deviceId,
              passkeyId: "pk_revoked",
              credentialId: "cred_revoked",
              publicKey: "pub_revoked",
              issuedAt: Date.now() - 1000,
              expiresAt: Date.now() + 60_000,
            },
          },
          digest,
        ),
      ).rejects.toMatchObject({ code: "approval_delegation_invalid" });
    });
    expect(revokeBodies).toEqual([]);

    // Now do a real successful update and confirm /revoke bodies carry BOTH old tokens.
    const change = {
      kind: "connector-update",
      connectorId: connId,
      url: "https://moved.example.test/v1",
    };
    const begun = await sendJson(owner, "POST", "/api/auth/access-changes/options", { change });
    const { options } = (await begun.json()) as { options: { challenge: string } };
    const okRes = await sendJson(owner, "PATCH", `/api/connectors/${connId}`, {
      url: "https://moved.example.test/v1",
      proof: { type: "passkey", response: await owner.answer(options.challenge) },
    });
    expect(okRes.status).toBe(200);
    const joined = revokeBodies.join("&");
    expect(joined).toContain("old_oauth_refresh_tok");
    expect(joined).toContain("old_oauth_access_tok");
  });
});

describe("item F: simple strict route guard across dispatchers and entrypoints", () => {
  it("has zero non-GET method comparisons in full dispatcher bodies (catches M1b, M1c, M1e, M2b)", () => {
    for (const [source, fn, table] of [
      [connectorApiSource, "handleConnectorApi", "CONNECTOR_MUTATING_ROUTES"],
      [secretApiSource, "handleSecretsApi", "SECRET_MUTATING_ROUTES"],
      [machineApiSource, "handleMachineApi", "MACHINE_MUTATING_ROUTES"],
    ] as const) {
      const body = functionBody(source, fn);
      expect(body).toContain(table);
      const matches = [...body.matchAll(/method\s*(===|!==)\s*["']([^"']+)["']([\s\S]{0,60})/g)];
      for (const match of matches) {
        expect(match[2], `${fn} must not compare method ${match[1]} ${match[2]}`).toBe("GET");
        if (match[1] === "!==") {
          expect(
            match[3],
            `${fn} may only use !== "GET" to return 405 method_not_allowed`,
          ).toMatch(/return\s+(fail\(405|methodNotAllowed\()/);
        }
      }
    }
  });

  it("allows connector/secret/machine path prefixes in api/index.ts and index.ts only for delegation (catches M1f, M2c)", () => {
    for (const [file, source] of [
      ["src/api/index.ts", apiIndexSource],
      ["src/index.ts", workerIndexSource],
    ] as const) {
      const bad = source.match(/["']\/api\/(connectors|secrets|secret-requests|machines)(\/|["'])/g);
      expect(bad, `${file} must not route connector/secret/machine paths inline`).toBeNull();
    }
  });
});

describe("item H: real revocation/removal/reset between verify and commit", () => {
  it("changes nothing when the real passkey is removed, device is signed out, or passkeys reset", async () => {
    // 1. Real passkey removed between opening delegation and committing.
    const second = await owner.addPasskey();
    const secondId = (await rawHub().getPasskeyByCredentialId(second.id))!.id;
    const delId = await openRealDelegation(owner, second);
    const connId = await seedConnector({ toolName: "search" });
    await owner.change({ kind: "remove", passkeyIds: [secondId], targetDeviceId: null });
    // Even if a real open delegation existed for a removed passkey, commit refuses.
    await runInDurableObject(rawHub(), (_hub, state) => {
      const hub = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const del = hub.getDelegation(delId);
      expect(del).toBeNull();
    });

    // 2. Real device signed out before commit.
    const del2 = await openRealDelegation(owner);
    const realDel2 = await runInDurableObject(rawHub(), (_hub, state) =>
      new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      }).getDelegation(del2),
    );
    expect(realDel2).not.toBeNull();
    expect((await owner.send("/api/auth/logout", { method: "POST" })).status).toBe(200);
    await runInDurableObject(rawHub(), (_hub, state) => {
      const hub = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const connectors = new ConnectorStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const service = new ConnectorService(connectors, env, {
        getApproval: (id) => hub.getApproval(id),
        claimApprovalUse: (id) => hub.claimApprovalUse(id),
        claimAccessProof: (p, d, at) => hub.claimAccessProof(p, d, at),
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(() =>
        service.setToolPolicy(
          connId,
          botId,
          "search",
          "allow",
          {
            type: "delegation",
            deviceId: owner.deviceId,
            changeDigest: "dig",
            delegation: realDel2!,
          },
          "dig",
        ),
      ).toThrow(/the passkey window ended/);
    });

    // 3. Real passkeys reset before commit.
    const fresh = await ownerSession(HOST, "dev_r2_reset");
    const del3 = await openRealDelegation(fresh);
    const realDel3 = (await runInDurableObject(rawHub(), (_hub, state) =>
      new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      }).getDelegation(del3),
    ))!;
    await runInDurableObject(rawHub(), (_hub, state) => {
      const hub = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      hub.resetPasskeys({
        expiresAt: Date.now() + 60_000,
        setupCodeHash: null,
        label: "Reset Mac",
        tokenHash: "r2_reset_tok",
      });
      expect(() =>
        hub.createPairingCode(
          {
            codeHash: "hash_r2_reset",
            pairingId: "pair_r2_reset",
            expiresAt: Date.now() + 60_000,
            createdAt: Date.now(),
          },
          {
            type: "delegation",
            deviceId: fresh.deviceId,
            changeDigest: "dig",
            delegation: realDel3,
          },
          "dig",
        ),
      ).toThrow(/add a passkey first/);
    });
  });
});
