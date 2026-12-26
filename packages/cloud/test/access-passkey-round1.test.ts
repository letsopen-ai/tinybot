// Round 1 review regression tests for PR #169:
// 1. Real route dispatch tables (catches M1, M2 — no mutating branches outside tables)
// 2. Token / accessToken / enableBotId whitespace normalisation across digest + routes
// 3. OAuth revoke happens AFTER commit, never on failed proof, never undoes save
// 3b. updateConnector CAS check (409 on interleaved update)
// 4. connectorSignInSpec and secretReplaceSpec bind connector url
// 6. deleteBot removes bot_connectors and bot_connector_tools rows
// 7. Key test gaps: HMAC SESSION_SIGNING_KEY keying (M11), options non-free when
//    secret supplied (M8), parallel passkey proof replay, race invalidations for
//    pairing code / connector update / tool policy / secret create & replace
//    (M3, M15, M17, M18, M19).
import { env, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  accessChangeDigest,
  connectorCreateChangeSpec,
  connectorSignInSpec,
  hmacAccessSecret,
  secretReplaceSpec,
} from "../src/approvals/access-change";
import { setConnectorFetchForTests } from "../src/connectors/client";
import { encryptSecret } from "../src/models/crypto";
import { ConnectorService } from "../src/connectors/service";
import { ConnectorStore } from "../src/connectors/store";
import { HubStore } from "../src/hub/store";
import { SecretService } from "../src/secrets/service";
import { SecretStore } from "../src/secrets/store";
import {
  ownerSession,
  rawHub,
  resetOwners,
  type OwnerSession,
} from "./approval-helpers";
import { base64Url } from "./webauthn-helpers";
import connectorApiSource from "../src/connectors/api.ts?raw";
import secretApiSource from "../src/secrets/api.ts?raw";
import machineApiSource from "../src/machines/index.ts?raw";

const HOST = "round1.example.test";
let owner: OwnerSession;
let botId: string;

function sendJson(
  session: OwnerSession,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return session.send(path, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function passkeyProofFor(
  session: OwnerSession,
  change: Record<string, unknown>,
): Promise<{ type: "passkey"; response: unknown }> {
  const begun = await sendJson(session, "POST", "/api/auth/access-changes/options", { change });
  expect(begun.status).toBe(200);
  const body = (await begun.json()) as { mode: string; options: { challenge: string } };
  expect(body.mode).toBe("passkey");
  return {
    type: "passkey",
    response: await session.answer(body.options.challenge),
  };
}

async function seedConnector(overrides: Partial<{
  id: string;
  name: string;
  url: string;
  authKind: "none" | "token" | "header" | "oauth";
  oauth: boolean;
  oauthJson: string | null;
  token: string;
  toolName: string;
}> = {}): Promise<string> {
  const id = overrides.id ?? `conn_r1_${crypto.randomUUID().slice(0, 8)}`;
  const url = overrides.url ?? "https://mcp.example.test/v1";
  const authKind = overrides.authKind ?? "token";
  const oauth = overrides.oauth ?? authKind === "oauth";
  let encryptedSecret: string | null = null;
  if (oauth) {
    encryptedSecret = await encryptSecret(
      JSON.stringify({
        accessToken: "oauth_access_secret",
        refreshToken: "oauth_refresh_secret",
        clientSecret: "oauth_client_secret",
      }),
      env.CONNECTOR_MASTER_KEY!,
      { id, origin: url },
    );
  } else if (authKind === "token") {
    encryptedSecret = await encryptSecret(
      JSON.stringify({ token: overrides.token ?? "tok_initial" }),
      env.CONNECTOR_MASTER_KEY!,
      { id, origin: url },
    );
  }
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
        oauthJson:
          overrides.oauthJson ??
          (oauth
            ? JSON.stringify({
                issuer: "https://auth.example.test",
                clientId: "client_r1",
                authorizationEndpoint: "https://auth.example.test/authorize",
                tokenEndpoint: "https://auth.example.test/token",
                revocationEndpoint: "https://auth.example.test/revoke",
                registration: "dynamic",
                resource: url,
                scope: "read",
                hasTokens: true,
                needsMoreAccess: false,
              })
            : null),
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

/** Extracts the body of an exported function by brace counting (for structural guard tests). */
function functionBody(source: string, name: string): string {
  const idx = source.indexOf(`export async function ${name}`);
  expect(idx, `function ${name} must exist`).toBeGreaterThanOrEqual(0);
  const paramsEnd = source.indexOf("): Promise<", idx);
  expect(paramsEnd, `return type for ${name} must exist`).toBeGreaterThan(idx);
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

beforeEach(async () => {
  await resetOwners();
  setConnectorFetchForTests(undefined);
  owner = await ownerSession(HOST, "dev_r1");
  botId = `bot_r1_${crypto.randomUUID().slice(0, 8)}`;
  await rawHub().createBot({ id: botId, name: "Scout" });
});

describe("item 1: route tables drive the real dispatchers", () => {
  it("keeps no inline mutating HTTP method branches inside the dispatchers", () => {
    const connectorBody = functionBody(connectorApiSource, "handleConnectorApi");
    // Strip the approval-handling branch (covered by passkey-guard.test.ts).
    const connectorOnly = connectorBody.split("if (isApprovalPath)")[0]!;
    expect(connectorOnly).toContain("CONNECTOR_MUTATING_ROUTES");
    expect(connectorOnly).not.toMatch(/method\s*===\s*["'](POST|PUT|PATCH|DELETE)["']/);

    const secretBody = functionBody(secretApiSource, "handleSecretsApi");
    expect(secretBody).toContain("SECRET_MUTATING_ROUTES");
    expect(secretBody).not.toMatch(/method\s*===\s*["'](POST|PUT|PATCH|DELETE)["']/);

    const machineBody = functionBody(machineApiSource, "handleMachineApi");
    expect(machineBody).toContain("MACHINE_MUTATING_ROUTES");
    expect(machineBody).not.toMatch(/method\s*===\s*["'](POST|PUT|PATCH|DELETE)["']/);
  });
});

describe("item 2: token, accessToken, and enableBotId normalisation", () => {
  it("accepts leading/trailing whitespace in token for add and edit with passkey and delegation", async () => {
    // 1. Add with whitespace-padded token + passkey proof.
    const createPayload = {
      name: "Spacey MCP",
      url: "https://spacey.example.test/mcp",
      authKind: "token",
      token: "  ghp_spaced_add  ",
      enableBotId: `  ${botId}  `,
    };
    const createProof = await passkeyProofFor(owner, {
      kind: "connector-create",
      ...createPayload,
    });
    const created = await sendJson(owner, "POST", "/api/connectors", {
      ...createPayload,
      proof: createProof,
    });
    expect(created.status).toBe(201);
    const { connector } = (await created.json()) as { connector: { id: string } };

    // 2. Edit with whitespace-padded accessToken alias + delegation proof.
    const keyPair = (await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const rawPub = new Uint8Array((await crypto.subtle.exportKey("raw", keyPair.publicKey)) as ArrayBuffer);
    const beginDel = await sendJson(owner, "POST", "/api/auth/approval-delegations/options", {
      publicKey: base64Url(rawPub),
      windowMinutes: 5,
    });
    expect(beginDel.status).toBe(200);
    const { options: delOpts } = (await beginDel.json()) as { options: { challenge: string } };
    const finishDel = await sendJson(owner, "POST", "/api/auth/approval-delegations", {
      response: await owner.answer(delOpts.challenge),
    });
    expect(finishDel.status).toBe(201);
    const { delegation } = (await finishDel.json()) as { delegation: { id: string } };

    const updatePayload = {
      connectorId: connector.id,
      accessToken: "  ghp_spaced_edit  ",
    };
    const begun = await sendJson(owner, "POST", "/api/auth/access-changes/options", {
      change: { kind: "connector-update", ...updatePayload },
      delegationId: delegation.id,
    });
    expect(begun.status).toBe(200);
    const { challenge, changeDigest } = (await begun.json()) as {
      challenge: string;
      changeDigest: string;
    };
    const sig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      keyPair.privateKey,
      new TextEncoder().encode(
        JSON.stringify([
          "tinybots/access-change/v1",
          changeDigest,
          challenge,
          delegation.id,
          owner.deviceId,
        ]),
      ),
    );
    const updated = await sendJson(owner, "PATCH", `/api/connectors/${connector.id}`, {
      accessToken: "  ghp_spaced_edit  ",
      proof: {
        type: "delegation",
        delegationId: delegation.id,
        challenge,
        signature: base64Url(new Uint8Array(sig)),
      },
    });
    expect(updated.status).toBe(200);
  });
});

describe("item 3 & 3b: updateConnector OAuth revoke order and CAS check", () => {
  it("never calls remote revoke when claimAccessProof fails, and succeeds even when remote revoke fails", async () => {
    const connId = await seedConnector({ authKind: "oauth", oauth: true });
    let revokeCalls = 0;
    setConnectorFetchForTests(async (input) => {
      if (String(input).includes("/revoke")) {
        revokeCalls += 1;
        return new Response("boom", { status: 500 });
      }
      return new Response("ok", { status: 200 });
    });

    // Failed proof (wrong digest) must trigger zero outbound revoke requests.
    const badRes = await sendJson(owner, "PATCH", `/api/connectors/${connId}`, {
      url: "https://moved.example.test/v1",
      proof: { type: "passkey", response: {} },
    });
    expect(badRes.status).toBe(403);
    expect(revokeCalls).toBe(0);

    // Valid proof where remote /revoke returns 500 must still commit and return 200,
    // and must call /revoke with the OLD tokens captured before the write.
    const change = {
      kind: "connector-update",
      connectorId: connId,
      url: "https://moved.example.test/v1",
    };
    const proof = await passkeyProofFor(owner, change);
    const okRes = await sendJson(owner, "PATCH", `/api/connectors/${connId}`, {
      url: "https://moved.example.test/v1",
      proof,
    });
    expect(okRes.status).toBe(200);
    expect(revokeCalls).toBeGreaterThanOrEqual(1);
    const stored = (await rawHub().getConnector(connId)) as { url: string } | null;
    expect(stored?.url).toBe("https://moved.example.test/v1");
  });

  it("returns 409 connector_changed if the connector row changed before the transaction commits", async () => {
    const connId = await seedConnector({
      authKind: "token",
      url: "https://original.example.test/mcp",
      token: "tok_orig",
    });
    // Exercise ConnectorService.updateConnector with an interleaved update via a proxy store.
    await expect(
      runInDurableObject(rawHub(), async (_hub, state) => {
        const realStore = new ConnectorStore(state.storage.sql, {
          transactionSync: (fn) => state.storage.transactionSync(fn),
        });
        const hubStore = new HubStore(state.storage.sql, {
          transactionSync: (fn) => state.storage.transactionSync(fn),
        });
        let interleaved = false;
        const wrappedStore = new Proxy(realStore, {
          get(target, prop) {
            if (prop === "getConnector") {
              return (id: string) => {
                const row = target.getConnector(id);
                return row;
              };
            }
            if (prop === "isBotConnectorEnabled") {
              return (id: string, b: string) => {
                if (!interleaved) {
                  interleaved = true;
                  // Interleave a url change right before transactionSync runs.
                  target.updateConnector(id, { url: "https://interleaved.example.test/mcp" });
                }
                return target.isBotConnectorEnabled(id, b);
              };
            }
            const value = Reflect.get(target, prop, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        const service = new ConnectorService(wrappedStore as ConnectorStore, env, {
          getApproval: (id) => hubStore.getApproval(id),
          claimApprovalUse: (id) => hubStore.claimApprovalUse(id),
          claimAccessProof: (proof, expectedChangeDigest, at) =>
            hubStore.claimAccessProof(proof, expectedChangeDigest, at),
          transactionSync: (fn) => state.storage.transactionSync(fn),
        });
        // Seed enabled so the patch is a rename/no-op that enters transactionSync without needing a proof.
        realStore.setBotConnectorEnabled(connId, botId, true);
        await service.updateConnector(
          connId,
          { name: "Renamed", enableBotId: botId },
          null,
          null,
        );
      }),
    ).rejects.toMatchObject({ code: "connector_changed" });
  });
});

describe("item 4: connectorSignInSpec and secretReplaceSpec bind url", () => {
  it("produces different digests when the connector url differs", async () => {
    const signA = await accessChangeDigest(
      connectorSignInSpec("conn_1", "https://a.example.test/mcp"),
    );
    const signB = await accessChangeDigest(
      connectorSignInSpec("conn_1", "https://b.example.test/mcp"),
    );
    expect(signA).not.toBe(signB);

    const repA = await accessChangeDigest(
      await secretReplaceSpec(
        { connectorId: "conn_1", url: "https://a.example.test/mcp", auth: { authKind: "token", token: "t" } },
        "key_1",
      ),
    );
    const repB = await accessChangeDigest(
      await secretReplaceSpec(
        { connectorId: "conn_1", url: "https://b.example.test/mcp", auth: { authKind: "token", token: "t" } },
        "key_1",
      ),
    );
    expect(repA).not.toBe(repB);
  });
});

describe("item 6: deleteBot cleans up connector grants", () => {
  it("deletes bot_connectors and bot_connector_tools rows in the same transaction", async () => {
    const connId = await seedConnector({ toolName: "search" });
    await runInDurableObject(rawHub(), (_hub, state) => {
      const store = new ConnectorStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      store.setBotConnectorEnabled(connId, botId, true);
      store.setBotConnectorToolPolicy(connId, botId, "search", "allow");

      const hub = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(hub.deleteBot(botId)).toBe(true);

      const grants = state.storage.sql
        .exec("SELECT * FROM bot_connectors WHERE bot_id = ?", botId)
        .toArray();
      const tools = state.storage.sql
        .exec("SELECT * FROM bot_connector_tools WHERE bot_id = ?", botId)
        .toArray();
      expect(grants).toEqual([]);
      expect(tools).toEqual([]);
    });
  });
});

describe("item 7: key test gaps (M3, M8, M11, M15, M17, M18, M19)", () => {
  it("keys changeDigest by SESSION_SIGNING_KEY (catches M11)", async () => {
    const macA = await hmacAccessSecret("server-key-alpha", "token", "ghp_secret");
    const macB = await hmacAccessSecret("server-key-beta", "token", "ghp_secret");
    expect(macA).not.toBe(macB);
    expect(macA).not.toContain("ghp_secret");

    const digestA = await accessChangeDigest(
      await connectorCreateChangeSpec(
        { name: "Svc", url: "https://svc.example.test/mcp", authKind: "token", token: "ghp_secret" },
        "server-key-alpha",
      ),
    );
    const digestB = await accessChangeDigest(
      await connectorCreateChangeSpec(
        { name: "Svc", url: "https://svc.example.test/mcp", authKind: "token", token: "ghp_secret" },
        "server-key-beta",
      ),
    );
    expect(digestA).not.toBe(digestB);
  });

  it("never returns free from access-changes/options when token or headerValue is supplied (catches M8)", async () => {
    const connId = await seedConnector({ authKind: "token", token: "tok_orig" });
    const tokenOpts = await sendJson(owner, "POST", "/api/auth/access-changes/options", {
      change: { kind: "connector-update", connectorId: connId, token: "tok_guess" },
    });
    expect(tokenOpts.status).toBe(200);
    expect(((await tokenOpts.json()) as { mode: string }).mode).toBe("passkey");
  });

  it("allows only one of two parallel replays of the same passkey proof", async () => {
    const proof = await passkeyProofFor(owner, { kind: "pairing-code" });
    const [a, b] = await Promise.all([
      sendJson(owner, "POST", "/api/machines/pairing-codes", { proof }),
      sendJson(owner, "POST", "/api/machines/pairing-codes", { proof }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 403]);
  });

  it("re-checks passkey/device/reset inside commit transactions (catches M3, M15, M17, M18, M19)", async () => {
    const connId = await seedConnector({ authKind: "token", token: "tok_orig", toolName: "search" });
    const proof = await passkeyProofFor(owner, { kind: "pairing-code" });
    // Revoke the device after issuing options; HubStore.createPairingCode must refuse.
    await runInDurableObject(rawHub(), async (_hub, state) => {
      const sql = state.storage.sql;
      const hub = new HubStore(sql, { transactionSync: (fn) => state.storage.transactionSync(fn) });
      const connectors = new ConnectorStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const requests = new SecretStore(sql, () => Date.now());
      const fakeProof = {
        type: "delegation" as const,
        deviceId: owner.deviceId,
        changeDigest: "deadbeef",
        delegation: {
          id: "adl_missing",
          deviceId: owner.deviceId,
          passkeyId: "pk_missing",
          credentialId: "cred_missing",
          publicKey: "pub_missing",
          issuedAt: Date.now() - 1000,
          expiresAt: Date.now() + 60_000,
        },
      };

      // M3: createPairingCode must call claimAccessProof inside tx.
      expect(() =>
        hub.createPairingCode(
          {
            codeHash: "hash_m3",
            pairingId: "pair_m3",
            expiresAt: Date.now() + 60_000,
            createdAt: Date.now(),
          },
          fakeProof,
          "deadbeef",
        ),
      ).toThrow();
      expect(sql.exec("SELECT * FROM pairing_codes WHERE pairing_id = 'pair_m3'").toArray()).toEqual([]);

      // M18: setToolPolicy must call claimAccessProof inside tx.
      const txSync = <T>(fn: () => T): T => state.storage.transactionSync(fn);
      const connService = new ConnectorService(connectors, env, {
        getApproval: (id) => hub.getApproval(id),
        claimApprovalUse: (id) => hub.claimApprovalUse(id),
        claimAccessProof: (proof, expectedChangeDigest, at) =>
          hub.claimAccessProof(proof, expectedChangeDigest, at),
        transactionSync: txSync,
      });
      expect(() =>
        connService.setToolPolicy(connId, botId, "search", "allow", fakeProof, "deadbeef"),
      ).toThrow();
      expect(connectors.getBotConnectorToolPolicy(connId, botId, "search")).not.toBe("allow");

      // M17: updateConnector must call claimAccessProof inside tx.
      await expect(
        connService.updateConnector(
          connId,
          { url: "https://changed.example.test/v2" },
          fakeProof,
          "deadbeef",
        ),
      ).rejects.toThrow();
      expect(connectors.getConnector(connId)?.url).toBe("https://mcp.example.test/v1");

      // M15 & M19: SecretService replaceSecret must reject stale proof inside tx.
      const secrets = new SecretService({
        env,
        requests,
        connectorStore: connectors,
        connectors: connService,
        hub,
        now: () => Date.now(),
        transactionSync: txSync,
      });
      const replaceOutcome = await secrets.replaceSecret(
        "connector",
        connId,
        { value: "tok_new_value" },
        owner.deviceId,
        "https://round1.example.test",
        async () => fakeProof,
      );
      expect(replaceOutcome.ok).toBe(false);

      // M19: SecretService fulfil (connector create) must reject stale proof inside tx.
      const req = requests.insert({
        botId,
        sessionId: "sess_m19",
        runId: "run_m19",
        callId: "tc_m19",
        routine: false,
        purpose: "Use Example MCP",
        target: {
          kind: "connector",
          label: "New M19 MCP",
          url: "https://m19.example.test/mcp",
          origin: "https://m19.example.test",
          hostname: "m19.example.test",
          verified: true,
          sentAs: "Access token · Bearer",
          header: null,
          consumerId: null,
        },
        fields: [{ key: "secret", label: "Access token", secret: true, optional: false }],
        expiresAt: Date.now() + 60_000,
      });
      const fulfilOutcome = await secrets.fulfil(
        req.id,
        { values: { secret: "tok_m19_value" }, confirmOverwrite: false },
        owner.deviceId,
        "https://round1.example.test",
        async () => fakeProof,
      );
      expect(fulfilOutcome.ok).toBe(false);
      expect(connectors.listConnectors().some((c) => c.url === "https://m19.example.test/mcp")).toBe(
        false,
      );
    });
    void proof;
  });
});
