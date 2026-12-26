// Owner rule: widening access needs a passkey proof (every time) or a
// single-use delegation signature (`tinybots/access-change/v1`). Tightening,
// renaming, testing, signing out and model provider keys stay free.
import { runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  accessChangeSignaturePayload,
  approvalArgumentsDigest,
  approvalSignaturePayload,
} from "@tinybots/protocol";
import { CONNECTOR_MUTATING_ROUTES } from "../src/connectors/api";
import { SECRET_MUTATING_ROUTES } from "../src/secrets/api";
import { MACHINE_MUTATING_ROUTES } from "../src/machines";
import { setConnectorFetchForTests } from "../src/connectors/client";
import {
  approvalPath,
  ownerSession,
  rawHub,
  resetOwners,
  type OwnerSession,
} from "./approval-helpers";
import { realAccessProof } from "./helpers";
import { base64Url } from "./webauthn-helpers";

const HOST = "access-guard.example.test";

let owner: OwnerSession;
let botId: string;

function b64url(buffer: ArrayBuffer): string {
  return base64Url(new Uint8Array(buffer));
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function snapshot(): Promise<unknown> {
  return runInDurableObject(rawHub(), (_hub, state) => ({
    connectors: state.storage.sql
      .exec("SELECT id, name, url, auth_kind, oauth, header_name, encrypted_secret, status FROM connectors ORDER BY id")
      .toArray(),
    botConnectors: state.storage.sql
      .exec("SELECT connector_id, bot_id, enabled FROM bot_connectors ORDER BY connector_id, bot_id")
      .toArray(),
    botConnectorTools: state.storage.sql
      .exec("SELECT connector_id, bot_id, tool_name, policy FROM bot_connector_tools ORDER BY connector_id, bot_id, tool_name")
      .toArray(),
    pairingCodes: state.storage.sql
      .exec("SELECT code_hash, pairing_id, used_at FROM pairing_codes ORDER BY code_hash")
      .toArray(),
    oauthStates: state.storage.sql
      .exec("SELECT state_hash, connector_id FROM connector_oauth_states ORDER BY state_hash")
      .toArray(),
  }));
}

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
  return { type: "passkey", response: await session.answer(body.options.challenge) };
}

async function openDelegation(session: OwnerSession, minutes = 5): Promise<{
  delegationId: string;
  privateKey: CryptoKey;
}> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKey = b64url((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
  const begun = await sendJson(session, "POST", "/api/auth/approval-delegations/options", {
    publicKey,
    windowMinutes: minutes,
  });
  expect(begun.status).toBe(200);
  const { options } = (await begun.json()) as { options: { challenge: string } };
  const finished = await sendJson(session, "POST", "/api/auth/approval-delegations", {
    response: await session.answer(options.challenge),
  });
  expect(finished.status).toBe(201);
  const { delegation } = (await finished.json()) as { delegation: { id: string } };
  return { delegationId: delegation.id, privateKey: pair.privateKey };
}

async function delegationProofFor(
  session: OwnerSession,
  delegation: { delegationId: string; privateKey: CryptoKey },
  change: Record<string, unknown>,
): Promise<{ type: "delegation"; delegationId: string; challenge: string; signature: string; changeDigest: string }> {
  const begun = await sendJson(session, "POST", "/api/auth/access-changes/options", {
    change,
    delegationId: delegation.delegationId,
  });
  expect(begun.status).toBe(200);
  const body = (await begun.json()) as { mode: string; challenge: string; changeDigest: string };
  expect(body.mode).toBe("delegation");
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    delegation.privateKey,
    accessChangeSignaturePayload({
      changeDigest: body.changeDigest,
      challenge: body.challenge,
      delegationId: delegation.delegationId,
      deviceId: session.deviceId,
    }),
  );
  return {
    type: "delegation",
    delegationId: delegation.delegationId,
    challenge: body.challenge,
    signature: b64url(signature),
    changeDigest: body.changeDigest,
  };
}

async function seedConnectorWithTool(options: {
  name?: string;
  url?: string;
  authKind?: "none" | "token" | "header" | "oauth";
  token?: string;
  headerName?: string;
  headerValue?: string;
  toolName?: string;
} = {}): Promise<string> {
  const payload: Record<string, unknown> = {
    name: options.name ?? "Docs MCP",
    url: options.url ?? "https://mcp.example.test/mcp",
    authKind: options.authKind ?? "none",
    ...(options.token ? { token: options.token } : {}),
    ...(options.headerName ? { headerName: options.headerName } : {}),
    ...(options.headerValue ? { headerValue: options.headerValue } : {}),
  };
  const proof = await passkeyProofFor(owner, { kind: "connector-create", ...payload });
  const created = await sendJson(owner, "POST", "/api/connectors", { ...payload, proof });
  expect(created.status).toBe(201);
  const { connector } = (await created.json()) as { connector: { id: string } };
  const toolName = options.toolName ?? "search";
  await runInDurableObject(rawHub(), (_hub, state) => {
    state.storage.sql.exec(
      `INSERT INTO connector_tools (connector_id, name, description, input_schema_json, readonly, ordinal)
       VALUES (?, ?, 'Search tool', '{"type":"object","properties":{}}', 0, 0)`,
      connector.id,
      toolName,
    );
  });
  return connector.id;
}

async function seedSecretRequest(target: {
  kind: "connector" | "model";
  consumerId: string | null;
  label: string;
  url: string;
  header?: { name: string; valuePrefix: string } | null;
}): Promise<string> {
  const id = `sr_${crypto.randomUUID()}`;
  const now = Date.now();
  await runInDurableObject(rawHub(), (_hub, state) => {
    state.storage.sql.exec(
      `INSERT INTO credential_requests
         (id, bot_id, session_id, run_id, call_id, routine, purpose, target_json, fields_json, status, created_at, expires_at)
       VALUES (?, ?, 'sess_guard', 'run_guard', ?, 0, 'Need a key', ?, ?, 'pending', ?, ?)`,
      id,
      botId,
      `call_${id}`,
      JSON.stringify({
        kind: target.kind,
        label: target.label,
        url: target.url,
        origin: new URL(target.url).origin,
        hostname: new URL(target.url).hostname,
        verified: true,
        sentAs: target.header ? `Header · ${target.header.name}` : "Access token · Bearer",
        consumerId: target.consumerId,
        header: target.header ?? null,
      }),
      JSON.stringify([
        { key: "secret", label: "Secret", secret: true, optional: false, placeholder: "Paste" },
        ...(target.kind === "model"
          ? [{ key: "modelId", label: "Model", secret: false, optional: true, placeholder: "m" }]
          : []),
      ]),
      now,
      now + 60_000,
    );
  });
  return id;
}

beforeEach(async () => {
  await resetOwners();
  setConnectorFetchForTests(undefined);
  await runInDurableObject(rawHub(), (_hub, state) => {
    for (const table of [
      "bot_connector_tools",
      "bot_connectors",
      "connector_tools",
      "connector_oauth_states",
      "connectors",
      "pairing_codes",
      "credential_requests",
      "credential_events",
    ]) {
      state.storage.sql.exec(`DELETE FROM ${table}`);
    }
  });
  owner = await ownerSession(HOST, "Mac");
  botId = `bot_guard_${crypto.randomUUID().slice(0, 8)}`;
  await rawHub().createBot({ id: botId, name: "Scout" });
});

describe("walk-the-table guard for connector, secret and machine routes", () => {
  it("lists every mutating route across connectors, secrets and machines", () => {
    const connectorRoutes = CONNECTOR_MUTATING_ROUTES.map((r) => `${r.method} ${r.path}`);
    expect(connectorRoutes).toEqual([
      "POST /api/connectors",
      "PATCH /api/connectors/:id",
      "PUT /api/connectors/:id",
      "DELETE /api/connectors/:id",
      "POST /api/connectors/:id/test",
      "POST /api/connectors/:id/refresh",
      "POST /api/connectors/:id/sign-in",
      "POST /api/connectors/:id/sign-out",
      "PUT /api/connectors/:id/bots/:botId",
      "PATCH /api/connectors/:id/bots/:botId",
      "PUT /api/connectors/:id/bots/:botId/tools/:toolName",
      "PATCH /api/connectors/:id/bots/:botId/tools/:toolName",
    ]);

    const secretRoutes = SECRET_MUTATING_ROUTES.map((r) => `${r.method} ${r.path}`);
    expect(secretRoutes).toEqual([
      "DELETE /api/secrets/:kind/:id",
      "POST /api/secrets/:kind/:id/replace",
      "POST /api/secret-requests/:id/fulfil",
      "POST /api/secret-requests/:id/cancel",
    ]);

    const machineRoutes = MACHINE_MUTATING_ROUTES.map((r) => `${r.method} ${r.path}`);
    expect(machineRoutes).toEqual([
      "POST /api/machines/pairing-codes",
      "PATCH /api/machines/:id",
      "DELETE /api/machines/:id",
      "POST /api/machines/:id/update",
    ]);
  });

  it("refuses every widening route without a proof and changes nothing", async () => {
    const connId = await seedConnectorWithTool({
      authKind: "token",
      token: "initial-secret-token",
    });
    const reqId = await seedSecretRequest({
      kind: "connector",
      consumerId: null,
      label: "Linear",
      url: "https://mcp.linear.app/mcp",
    });
    const before = await snapshot();

    const cases: Array<[string, string, unknown]> = [
      ["POST", "/api/connectors", { name: "New", url: "https://new.example.test/mcp", authKind: "none" }],
      ["PATCH", `/api/connectors/${connId}`, { url: "https://moved.example.test/mcp", authKind: "token", token: "new-tok" }],
      ["PUT", `/api/connectors/${connId}`, { token: "rotated-tok" }],
      ["POST", `/api/connectors/${connId}/sign-in`, {}],
      ["PUT", `/api/connectors/${connId}/bots/${botId}`, { enabled: true }],
      ["PATCH", `/api/connectors/${connId}/bots/${botId}`, { enabled: true }],
      ["PUT", `/api/connectors/${connId}/bots/${botId}/tools/search`, { policy: "allow" }],
      ["PATCH", `/api/connectors/${connId}/bots/${botId}/tools/search`, { policy: "allow" }],
      ["POST", `/api/secrets/connector/${connId}/replace`, { value: "new-secret" }],
      ["POST", `/api/secret-requests/${reqId}/fulfil`, { values: { secret: "new-secret" } }],
      ["POST", "/api/machines/pairing-codes", {}],
    ];

    for (const [method, path, body] of cases) {
      const response = await sendJson(owner, method, path, body);
      expect(response.status, `${method} ${path}`).toBe(403);
      const data = (await response.json()) as { error: { code: string } | string; code?: string };
      const code = typeof data.error === "object" ? data.error.code : data.code;
      expect(code, `${method} ${path}`).toBe("passkey_proof_required");
    }
    expect(await snapshot()).toEqual(before);
  });

  it("refuses widening routes with no_passkey when no passkey exists yet", async () => {
    await resetOwners();
    const fresh = await ownerSession(HOST, "First Mac", null, "none");
    const response = await sendJson(fresh, "POST", "/api/machines/pairing-codes", {});
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("no_passkey");

    const options = await sendJson(fresh, "POST", "/api/auth/access-changes/options", {
      change: { kind: "pairing-code" },
    });
    expect(options.status).toBe(409);
    expect(((await options.json()) as { error: string }).error).toBe("no_passkey");
  });

  it("keeps every free route working without a proof", async () => {
    const connId = await seedConnectorWithTool({ authKind: "oauth" });
    const reqId = await seedSecretRequest({
      kind: "connector",
      consumerId: null,
      label: "Cancel me",
      url: "https://cancel.example.test/mcp",
    });

    // Rename connector (no address/auth/secret change).
    expect((await sendJson(owner, "PATCH", `/api/connectors/${connId}`, { name: "Renamed" })).status).toBe(200);
    // Disable connector for bot (already off).
    expect((await sendJson(owner, "PUT", `/api/connectors/${connId}/bots/${botId}`, { enabled: false })).status).toBe(200);
    // Set tool policy to Ask and Off.
    expect((await sendJson(owner, "PUT", `/api/connectors/${connId}/bots/${botId}/tools/search`, { policy: "ask" })).status).toBe(200);
    expect((await sendJson(owner, "PUT", `/api/connectors/${connId}/bots/${botId}/tools/search`, { policy: "off" })).status).toBe(200);
    // Sign out OAuth connector.
    expect((await sendJson(owner, "POST", `/api/connectors/${connId}/sign-out`)).status).toBe(200);
    // Cancel secret request.
    expect((await sendJson(owner, "POST", `/api/secret-requests/${reqId}/cancel`)).status).toBe(200);
    // Delete connector.
    expect((await sendJson(owner, "DELETE", `/api/connectors/${connId}`)).status).toBe(200);
  });
});

describe("exact proof binding, domain separation, replay and concurrency", () => {
  it("accepts right proofs (passkey and delegation) and refuses wrong change, replay, other device, and expired window", async () => {
    const otherDevice = await ownerSession(HOST, "iPhone", owner.authenticator);
    const connA = await seedConnectorWithTool({ name: "A", url: "https://a.example.test/mcp" });
    const connB = await seedConnectorWithTool({ name: "B", url: "https://b.example.test/mcp" });

    // Right passkey proof for enabling connA.
    const enableA = { kind: "connector-bot-enable", connectorId: connA, botId };
    const proofA = await passkeyProofFor(owner, enableA);
    expect(
      (await sendJson(owner, "PUT", `/api/connectors/${connA}/bots/${botId}`, { enabled: true, proof: proofA })).status,
    ).toBe(200);

    // Replaying the same proof fails.
    expect(
      (await sendJson(owner, "PUT", `/api/connectors/${connA}/bots/${botId}`, { enabled: true, proof: proofA })).status,
    ).toBe(200); // already enabled -> free / no-op!
    // Turn off, then replay -> must fail!
    expect(
      (await sendJson(owner, "PUT", `/api/connectors/${connA}/bots/${botId}`, { enabled: false })).status,
    ).toBe(200);
    expect(
      (await sendJson(owner, "PUT", `/api/connectors/${connA}/bots/${botId}`, { enabled: true, proof: proofA })).status,
    ).toBe(403);

    // Proof for connA cannot enable connB.
    const proofForA = await passkeyProofFor(owner, enableA);
    expect(
      (await sendJson(owner, "PUT", `/api/connectors/${connB}/bots/${botId}`, { enabled: true, proof: proofForA })).status,
    ).toBe(403);

    // Proof issued for owner cannot be used by otherDevice.
    const proofForOwner = await passkeyProofFor(owner, { kind: "pairing-code" });
    expect(
      (await sendJson(otherDevice, "POST", "/api/machines/pairing-codes", { proof: proofForOwner })).status,
    ).toBe(403);

    // Delegation signature works once, and cannot be replayed or used for another change or device.
    const delegation = await openDelegation(owner, 5);
    const delProof = await delegationProofFor(owner, delegation, {
      kind: "connector-tool-policy",
      connectorId: connA,
      botId,
      toolName: "search",
    });
    expect(
      (await sendJson(owner, "PUT", `/api/connectors/${connA}/bots/${botId}/tools/search`, { policy: "allow", proof: delProof })).status,
    ).toBe(200);
    // Setting Ask then trying to replay the delegation signature must fail.
    await sendJson(owner, "PUT", `/api/connectors/${connA}/bots/${botId}/tools/search`, { policy: "ask" });
    expect(
      (await sendJson(owner, "PUT", `/api/connectors/${connA}/bots/${botId}/tools/search`, { policy: "allow", proof: delProof })).status,
    ).toBe(403);

    // Other device cannot use owner's delegation.
    const delPair = await delegationProofFor(owner, delegation, { kind: "pairing-code" });
    expect(
      (await sendJson(otherDevice, "POST", "/api/machines/pairing-codes", { proof: delPair })).status,
    ).toBe(403);

    // Expired delegation window is refused.
    await runInDurableObject(rawHub(), (_hub, state) => {
      state.storage.sql.exec("UPDATE approval_delegations SET expires_at = ?", Date.now() - 1000);
    });
    const expiredOptions = await sendJson(owner, "POST", "/api/auth/access-changes/options", {
      change: { kind: "pairing-code" },
      delegationId: delegation.delegationId,
    });
    expect(expiredOptions.status).toBe(403);
  });

  it("refuses an approval signature used for an access change, and vice versa", async () => {
    const connId = await seedConnectorWithTool({ name: "Domain" });
    const delegation = await openDelegation(owner, 5);

    // Sign with the APPROVAL domain instead of the ACCESS-CHANGE domain.
    const begun = await sendJson(owner, "POST", "/api/auth/access-changes/options", {
      change: { kind: "pairing-code" },
      delegationId: delegation.delegationId,
    });
    const { challenge, changeDigest } = (await begun.json()) as {
      challenge: string;
      changeDigest: string;
    };
    const wrongDomainSig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      delegation.privateKey,
      approvalSignaturePayload({
        approvalId: "apr_fake",
        decision: "allow_once",
        argumentsDigest: changeDigest,
        delegationId: delegation.delegationId,
        deviceId: owner.deviceId,
      }),
    );
    const crossed = await sendJson(owner, "POST", "/api/machines/pairing-codes", {
      proof: {
        type: "delegation",
        delegationId: delegation.delegationId,
        challenge,
        signature: b64url(wrongDomainSig),
      },
    });
    expect(crossed.status).toBe(403);

    // Now test the reverse: sign with ACCESS-CHANGE domain and send to an approval!
    const approvalId = `apr_${crypto.randomUUID()}`;
    const args = { q: "hi" };
    await rawHub().createApproval({
      id: approvalId,
      botId,
      sessionId: "sess_1",
      runId: "run_1",
      machineId: "",
      callId: `call_${approvalId}`,
      toolName: "search",
      argsSummary: "{}",
      connectorId: connId,
      connectorName: "Domain",
      argumentsJson: JSON.stringify(args),
      expiresAt: Date.now() + 60_000,
    });
    const accessDomainSig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      delegation.privateKey,
      accessChangeSignaturePayload({
        changeDigest: await approvalArgumentsDigest(args),
        challenge: approvalId,
        delegationId: delegation.delegationId,
        deviceId: owner.deviceId,
      }),
    );
    const wrongOnApproval = await sendJson(owner, "POST", approvalPath(botId, approvalId), {
      decision: "allow_once",
      proof: {
        type: "delegation",
        delegationId: delegation.delegationId,
        signature: b64url(accessDomainSig),
      },
    });
    expect(wrongOnApproval.status).toBe(403);
  });

  it("allows only one of two parallel uses of the same proof", async () => {
    const delegation = await openDelegation(owner, 5);
    const proof = await delegationProofFor(owner, delegation, { kind: "pairing-code" });
    const [a, b] = await Promise.all([
      sendJson(owner, "POST", "/api/machines/pairing-codes", { proof }),
      sendJson(owner, "POST", "/api/machines/pairing-codes", { proof }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 403]);
  });

  it("binds mixed PATCH as a whole and needs no proof when value is unchanged", async () => {
    const connId = await seedConnectorWithTool({
      name: "Original",
      url: "https://orig.example.test/mcp",
    });

    // Setting the exact same url + rename is NOT widening -> free!
    expect(
      (await sendJson(owner, "PATCH", `/api/connectors/${connId}`, {
        name: "Renamed",
        url: "https://orig.example.test/mcp",
      })).status,
    ).toBe(200);

    // Mixed PATCH with url change: proof covering only url (without name) is refused!
    const partialProof = await passkeyProofFor(owner, {
      kind: "connector-update",
      connectorId: connId,
      url: "https://next.example.test/mcp",
    });
    expect(
      (await sendJson(owner, "PATCH", `/api/connectors/${connId}`, {
        name: "Renamed And Moved",
        url: "https://next.example.test/mcp",
        proof: partialProof,
      })).status,
    ).toBe(403);

    // Proof covering BOTH name and url succeeds!
    const fullProof = await passkeyProofFor(owner, {
      kind: "connector-update",
      connectorId: connId,
      name: "Renamed And Moved",
      url: "https://next.example.test/mcp",
    });
    expect(
      (await sendJson(owner, "PATCH", `/api/connectors/${connId}`, {
        name: "Renamed And Moved",
        url: "https://next.example.test/mcp",
        proof: fullProof,
      })).status,
    ).toBe(200);
  });

  it("never stores tokens or plain hashes in passkey_challenges", async () => {
    const secret = "ghp_SUPERSECRETNOTINDB0000000000000000";
    const plainHash = await sha256Hex(secret);
    const begun = await sendJson(owner, "POST", "/api/auth/access-changes/options", {
      change: {
        kind: "connector-create",
        name: "Secret MCP",
        url: "https://secret.example.test/mcp",
        authKind: "token",
        token: secret,
      },
    });
    expect(begun.status).toBe(200);
    const rows = await runInDurableObject(rawHub(), (_hub, state) =>
      state.storage.sql.exec("SELECT challenge, purpose, subject_json FROM passkey_challenges").toArray(),
    );
    expect(rows.length).toBeGreaterThan(0);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(secret);
    expect(dump).not.toContain(plainHash);
  });

  it("does not contact remote OAuth server when sign-in proof fails", async () => {
    const connId = await seedConnectorWithTool({ authKind: "oauth" });
    let fetchCalls = 0;
    setConnectorFetchForTests(async () => {
      fetchCalls += 1;
      return new Response("should not be called", { status: 500 });
    });
    const refused = await sendJson(owner, "POST", `/api/connectors/${connId}/sign-in`, {});
    expect(refused.status).toBe(403);
    expect(fetchCalls).toBe(0);
  });
});

describe("secret card and combined create-and-enable flows", () => {
  it("creates and enables a connector via SecretCard in one proof, and keeps model keys free", async () => {
    setConnectorFetchForTests(async () => new Response("unreachable", { status: 503 }));
    const connectorReq = await seedSecretRequest({
      kind: "connector",
      consumerId: null,
      label: "Linear",
      url: "https://mcp.linear.app/mcp",
    });
    const secret = "lin_api_test_secret_123456";
    // Without proof -> 403!
    expect(
      (await sendJson(owner, "POST", `/api/secret-requests/${connectorReq}/fulfil`, {
        values: { secret },
      })).status,
    ).toBe(403);
    // With ONE proof -> creates connector AND enables it for botId!
    const proof = await passkeyProofFor(owner, {
      kind: "secret-fulfil",
      requestId: connectorReq,
      values: { secret },
    });
    const ok = await sendJson(owner, "POST", `/api/secret-requests/${connectorReq}/fulfil`, {
      values: { secret },
      proof,
    });
    expect(ok.status).toBe(200);
    const connectors = (await rawHub().listConnectors()) as Array<{
      id: string;
      bots: Array<{ botId: string; enabled: boolean }>;
    }>;
    expect(connectors).toHaveLength(1);
    expect(connectors[0]!.bots.find((b) => b.botId === botId)?.enabled).toBe(true);

    // Updating that existing connector + enabling for another bot via SecretCard in ONE proof!
    const otherBot = `bot_other_${crypto.randomUUID().slice(0, 8)}`;
    await rawHub().createBot({ id: otherBot, name: "Robin" });
    const updateReq = await seedSecretRequest({
      kind: "connector",
      consumerId: connectors[0]!.id,
      label: "Linear",
      url: "https://mcp.linear.app/mcp",
    });
    const updateSecret = "lin_api_rotated_secret_789";
    const updateProof = await passkeyProofFor(owner, {
      kind: "secret-fulfil",
      requestId: updateReq,
      values: { secret: updateSecret },
    });
    const updatedOk = await sendJson(owner, "POST", `/api/secret-requests/${updateReq}/fulfil`, {
      values: { secret: updateSecret },
      confirmOverwrite: true,
      proof: updateProof,
    });
    expect(updatedOk.status).toBe(200);
    // Re-check enabled on the connector.
    const afterUpdate = (await rawHub().getConnector(connectors[0]!.id)) as {
      bots: Array<{ botId: string; enabled: boolean }>;
    };
    expect(afterUpdate.bots.find((b) => b.botId === botId)?.enabled).toBe(true);

    // Model provider key stays free!
    const modelReq = await seedSecretRequest({
      kind: "model",
      consumerId: "openrouter",
      label: "OpenRouter",
      url: "https://openrouter.ai/api/v1",
    });
    const modelOk = await sendJson(owner, "POST", `/api/secret-requests/${modelReq}/fulfil`, {
      values: { secret: "sk-or-test-key-123", modelId: "deepseek/deepseek-chat" },
    });
    expect(modelOk.status).toBe(200);
  });

  it("creates and enables a connector in one proof for SecretSetupCard", async () => {
    const payload = {
      name: "GitHub MCP",
      url: "https://api.githubcopilot.com/mcp/",
      authKind: "token",
      token: "ghp_setup_card_test_token",
      enableBotId: botId,
    };
    const proof = await passkeyProofFor(owner, { kind: "connector-create", ...payload });
    const created = await sendJson(owner, "POST", "/api/connectors", { ...payload, proof });
    expect(created.status).toBe(201);
    const { connector } = (await created.json()) as {
      connector: { id: string; bots: Array<{ botId: string; enabled: boolean }> };
    };
    expect(connector.bots.find((b) => b.botId === botId)?.enabled).toBe(true);
  });

  it("guards replaceSecret for connectors while leaving model keys free", async () => {
    const connId = await seedConnectorWithTool({
      authKind: "token",
      token: "old-token",
    });
    expect(
      (await sendJson(owner, "POST", `/api/secrets/connector/${connId}/replace`, {
        value: "new-token",
      })).status,
    ).toBe(403);
    const proof = await passkeyProofFor(owner, {
      kind: "secret-replace",
      secretKind: "connector",
      secretId: connId,
      value: "new-token",
    });
    expect(
      (await sendJson(owner, "POST", `/api/secrets/connector/${connId}/replace`, {
        value: "new-token",
        proof,
      })).status,
    ).toBe(200);
    // Keep unused import check happy.
    expect(await realAccessProof(rawHub(), { kind: "pairing-code" }, { deviceId: owner.deviceId, host: HOST })).toBeTruthy();
  });
});
