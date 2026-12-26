import {
  SECRET_TEMPLATES,
  API_RECOMMENDED_MODELS,
  imitatedBrand,
  isReservedSecretName,
  mismatchedKeyProvider,
  secretHostname,
  secretTemplate,
  secretTemplateForUrl,
  type ApiSecretConfirmBody,
  type ApiSecretEntry,
  type ApiSecretField,
  type ApiSecretFulfilRequest,
  type ApiSecretReplacement,
  type ApiSecretRequest,
  type ApiSecretResolution,
  type ApiSecretWarning,
  type SecretTemplate,
} from "@tinybots/protocol";
import type { Env } from "../env";
import {
  accessChangeDigest,
  secretFulfilSpec,
  secretReplaceSpec,
} from "../approvals/access-change";
import { validateHeaderName, validateRemoteUrl } from "../connectors/address";
import type { ConnectorService } from "../connectors/service";
import type { ConnectorStore } from "../connectors/store";
import {
  HubError,
  type HubStore,
  type ModelConnectionRecord,
  type VerifiedAccessProof,
} from "../hub/store";
import {
  encryptProviderApiKey,
  modelSecretBinding,
  normalizeConnectionLabel,
  parseConnectionConfig,
  probeModelKey,
} from "../models/connections";
import { secretOrigin } from "../models/crypto";
import type { SecretRequestRecord, SecretStore, StoredSecretTarget } from "./store";

export const SECRET_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SECRET_REQUEST_TTL_MS = 7 * SECRET_REQUEST_TTL_MS;
const MIN_SECRET_REQUEST_TTL_MS = 5 * 60 * 1000;
/** A bot replacing its own request over and over is spam, not progress. */
const MAX_REQUESTS_PER_WINDOW = 5;
const REQUEST_WINDOW_MS = 10 * 60 * 1000;
const MAX_SECRET_CHARS = 4096;
const CONNECTION_TEST_MS = 15_000;

/** Arguments of the `request_secret` tool, exactly as the model wrote them. */
export interface SecretRequestInput {
  botId: string;
  sessionId: string;
  runId: string;
  callId: string;
  routine: boolean;
  purpose: string;
  target: {
    kind: "template" | "connector" | "model" | "update";
    id?: string;
    name?: string;
    url?: string;
    provider?: string;
    baseUrl?: string;
    kindRef?: "connector" | "model";
  };
  fields?: ReadonlyArray<{ key: string; label: string; secret: boolean; optional?: boolean }>;
  expiresAt?: string;
}

export type CreateSecretRequestResult =
  | {
      ok: true;
      request: ApiSecretRequest;
      /** An older pending request in the same chat that this one replaced. */
      superseded: ApiSecretRequest | null;
    }
  | { ok: false; error: string };

export type SecretWriteResult =
  | { ok: true; request: ApiSecretRequest }
  | {
      ok: false;
      status: number;
      body:
        | ApiSecretConfirmBody
        | { error: { code: string; message: string }; request?: ApiSecretRequest };
    };

/** A problem with the bot's request. The text goes back to the model. */
class RequestError extends Error {}

type ModelSlot = "custom_openai" | "openrouter" | "opencode_go";

function isModelSlot(id: string | undefined): id is ModelSlot {
  return id === "custom_openai" || id === "openrouter" || id === "opencode_go";
}

/** One line of visible text: no control, bidirectional or zero-width characters. */
function plainText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function refuse(
  status: number,
  code: string,
  message: string,
  request?: ApiSecretRequest,
): SecretWriteResult {
  return {
    ok: false,
    status,
    body: { error: { code, message }, ...(request ? { request } : {}) },
  };
}

function statusForAccessError(code: string): number {
  if (code === "no_passkey") return 409;
  if (code === "passkey_unavailable") return 503;
  if (
    code.startsWith("passkey_proof_") ||
    code === "passkey_step_required" ||
    code === "approval_delegation_invalid" ||
    code === "approval_window_invalid"
  ) {
    return 403;
  }
  return 400;
}

export type VerifyAccessChangeFn = (changeDigest: string) => Promise<VerifiedAccessProof>;

export function secretResolution(request: ApiSecretRequest): ApiSecretResolution | null {
  if (request.status === "pending") return null;
  return {
    requestId: request.id,
    targetLabel: request.target.label,
    targetOrigin: request.target.origin,
    status: request.status,
    testedOk: request.testedOk,
  };
}

/**
 * Generic secret requests. The bot only proposes; this service fixes the
 * destination, enforces the owner's confirmations and writes the value into a
 * real consumer (a connector or a model connection). Values are never logged,
 * returned, or put into an error.
 */
export class SecretService {
  readonly #saving = new Set<string>();

  constructor(
    private readonly deps: {
      requests: SecretStore;
      hub: HubStore;
      connectors: ConnectorService;
      connectorStore: ConnectorStore;
      env: Env;
      now: () => number;
      transactionSync: <T>(fn: () => T) => T;
    },
  ) {}

  // -------------------------------------------------------------------------
  // Bot side
  // -------------------------------------------------------------------------

  createRequest(input: SecretRequestInput): CreateSecretRequestResult {
    const { requests, now } = this.deps;
    const repeated = requests.findByCall(input.runId, input.callId);
    if (repeated) return { ok: true, request: this.toApi(repeated), superseded: null };
    try {
      const purpose = plainText(input.purpose, 300);
      if (!purpose) throw new RequestError("purpose is required: say what the secret is for.");
      const { target, fields } = this.#target(input);
      const expiresAt = this.#expiry(input.expiresAt);
      if (
        requests.countSince(input.sessionId, now() - REQUEST_WINDOW_MS) >= MAX_REQUESTS_PER_WINDOW
      ) {
        throw new RequestError(
          "Too many secret requests in this chat. Tell the owner what you need and stop asking for now.",
        );
      }
      const pending = requests
        .list({ sessionId: input.sessionId, pending: true })
        .find(() => true);
      if (
        pending &&
        pending.target.url === target.url &&
        pending.target.consumerId === target.consumerId
      ) {
        return { ok: true, request: this.toApi(pending), superseded: null };
      }
      if (pending && this.#saving.has(pending.id)) {
        throw new RequestError("The owner is saving another secret right now. Try again later.");
      }
      return this.deps.transactionSync(() => {
        if (pending) requests.resolve(pending.id, "cancelled");
        const record = requests.insert({
          botId: input.botId,
          sessionId: input.sessionId,
          runId: input.runId,
          callId: input.callId,
          routine: input.routine,
          purpose,
          target,
          fields,
          expiresAt,
        });
        return {
          ok: true as const,
          request: this.toApi(record),
          superseded: pending ? this.toApi(requests.get(pending.id)!) : null,
        };
      });
    } catch (error) {
      if (error instanceof RequestError) return { ok: false, error: error.message };
      throw error;
    }
  }

  #expiry(raw: string | undefined): number {
    const now = this.deps.now();
    if (raw === undefined) return now + SECRET_REQUEST_TTL_MS;
    const at = Date.parse(raw);
    if (!Number.isFinite(at)) throw new RequestError("expiresAt must be an ISO 8601 date and time.");
    return Math.min(
      now + MAX_SECRET_REQUEST_TTL_MS,
      Math.max(now + MIN_SECRET_REQUEST_TTL_MS, at),
    );
  }

  #target(input: SecretRequestInput): { target: StoredSecretTarget; fields: ApiSecretField[] } {
    const { target } = input;
    if (target.kind === "template") {
      const template = secretTemplate(target.id ?? "");
      if (!template) {
        throw new RequestError(
          `Unknown template. Use one of: ${SECRET_TEMPLATES.map((item) => item.id).join(", ")}; or a connector or model target with its HTTPS address.`,
        );
      }
      return template.kind === "connector"
        ? this.#newConnector(input, template.name, template.url)
        : this.#model(input, template.connectionId!, template.name, template.url);
    }
    if (target.kind === "connector") {
      const name = this.#name(target.name);
      return this.#newConnector(input, name, this.#address(target.url, "url"));
    }
    if (target.kind === "model") return this.#namedModel(input);
    return this.#update(input);
  }

  #name(raw: string | undefined): string {
    const name = plainText(raw, 80);
    if (!name) throw new RequestError("target.name is required.");
    if (isReservedSecretName(name)) {
      throw new RequestError(`"${name}" is a reserved name and cannot be used for a secret.`);
    }
    return name;
  }

  #address(raw: string | undefined, field: string): string {
    const checked = validateRemoteUrl(raw ?? "");
    if (!checked.ok) throw new RequestError(`target.${field}: ${checked.message}.`);
    return checked.url;
  }

  #newConnector(
    input: SecretRequestInput,
    name: string,
    url: string,
  ): { target: StoredSecretTarget; fields: ApiSecretField[] } {
    const template = secretTemplateForUrl(url, "connector");
    const existing = this.deps.connectorStore
      .listConnectors()
      .find((connector) => connector.url === url);
    if (existing) {
      throw new RequestError(
        existing.oauth
          ? this.#signInText(existing.name)
          : `A connector for this address already exists: ${existing.name} (id ${existing.id}). To replace its secret, use target {"kind":"update","kindRef":"connector","id":"${existing.id}"}.`,
      );
    }
    if (template?.signInOnly) {
      throw new RequestError(
        `${template.name} uses browser sign-in, so there is no secret to ask for. Ask the owner to add ${template.url} in Settings > Connectors and press Sign in.`,
      );
    }
    const { header, hint } = this.#connectorField(input);
    return this.#build({
      kind: "connector",
      label: template?.name ?? name,
      url,
      consumerId: null,
      header: template ? (template.header ?? null) : header,
      template,
      hint,
    });
  }

  #signInText(name: string): string {
    return `${name} uses browser sign-in, so there is no secret to ask for. Ask the owner to press Sign in for it in Settings > Connectors.`;
  }

  /** A connector has one secret: a bearer token, or the value of one named header. */
  #connectorField(input: SecretRequestInput): {
    header: StoredSecretTarget["header"];
    hint: string;
  } {
    const fields = input.fields ?? [];
    this.#checkFieldNames(fields);
    if (fields.length > 1 || fields.some((field) => !field.secret)) {
      throw new RequestError(
        "A connector takes one secret field: a bearer token, or a field whose key is the header name.",
      );
    }
    const field = fields[0];
    if (!field) return { header: null, hint: "" };
    const hint = plainText(field.label, 80);
    if (/^(?:secret|token|key|api_?key|access_?token|bearer|authorization)$/i.test(field.key.trim())) {
      return { header: null, hint };
    }
    const checked = validateHeaderName(field.key);
    if (!checked.ok) throw new RequestError(`fields[0].key: ${checked.message}.`);
    return { header: { name: checked.name, valuePrefix: "" }, hint };
  }

  #checkFieldNames(fields: NonNullable<SecretRequestInput["fields"]>): void {
    for (const field of fields) {
      if (isReservedSecretName(field.key)) {
        throw new RequestError(`"${plainText(field.key, 60)}" is a reserved name and cannot be a secret field.`);
      }
    }
  }

  #namedModel(input: SecretRequestInput): {
    target: StoredSecretTarget;
    fields: ApiSecretField[];
  } {
    const { target } = input;
    const provider = (target.provider ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (target.baseUrl === undefined) {
      if (/^(?:ai_gateway|cloudflare|chatgpt|codex|chatgpt_legacy)/.test(provider)) {
        throw new RequestError(
          "That provider does not use a pasted key. Ask the owner to set it up in Settings > Cloud providers.",
        );
      }
      const alias = { claude: "anthropic", gemini: "google", opencode: "opencode_go" }[provider];
      const template = secretTemplate(alias ?? provider);
      if (!template || template.kind !== "model") {
        throw new RequestError(
          "target.baseUrl is required for this provider: the HTTPS base URL of its OpenAI-compatible API.",
        );
      }
      return this.#model(input, template.connectionId!, template.name, template.url);
    }
    const baseUrl = this.#address(target.baseUrl, "baseUrl");
    const template = secretTemplateForUrl(baseUrl, "model");
    if (template) return this.#model(input, template.connectionId!, template.name, template.url);
    return this.#model(input, "custom_openai", this.#name(target.name), baseUrl);
  }

  #model(
    input: SecretRequestInput,
    slot: ModelSlot,
    label: string,
    url: string,
  ): { target: StoredSecretTarget; fields: ApiSecretField[] } {
    const fields = input.fields ?? [];
    this.#checkFieldNames(fields);
    const secrets = fields.filter((field) => field.secret);
    const others = fields.filter((field) => !field.secret);
    if (secrets.length > 1 || others.some((field) => !/^model(?:_?id)?$/i.test(field.key))) {
      throw new RequestError(
        "A model connection takes one secret field (the API key) and an optional non-secret modelId field.",
      );
    }
    const current = parseConnectionConfig(this.#connection(slot));
    const keepsModel =
      Boolean(current.modelId) &&
      (slot !== "custom_openai" || secretOrigin(current.baseUrl ?? "") === secretOrigin(url));
    const built = this.#build({
      kind: "model",
      label,
      url,
      consumerId: slot,
      header: null,
      template: secretTemplateForUrl(url, "model"),
      hint: plainText(secrets[0]?.label, 80),
    });
    // A custom endpoint cannot run without a model name, so the Hub asks for it.
    if (slot === "custom_openai" || others.length > 0) {
      built.fields.push({
        key: "modelId",
        label: "Model name",
        secret: false,
        optional: slot !== "custom_openai" || keepsModel,
        placeholder: current.modelId && keepsModel ? current.modelId : "e.g. provider/model-name",
      });
    }
    return built;
  }

  #update(input: SecretRequestInput): { target: StoredSecretTarget; fields: ApiSecretField[] } {
    const { target } = input;
    const id = (target.id ?? "").trim();
    if (target.kindRef === "model") {
      if (!isModelSlot(id)) {
        throw new RequestError("target.id must be openrouter, opencode_go or custom_openai.");
      }
      const record = this.#connection(id);
      const url = this.#modelUrl(record);
      if (!url || !record.hasSecret) {
        throw new RequestError("That model connection has no saved key yet. Use a model target.");
      }
      return this.#model(input, id, secretTemplateForUrl(url, "model")?.name ?? record.label, url);
    }
    const record = this.deps.connectorStore.getConnector(id);
    if (!record) {
      const known = this.deps.connectorStore
        .listConnectors()
        .filter((connector) =>
          this.deps.connectorStore.isBotConnectorEnabled(connector.id, input.botId),
        )
        .map((connector) => `${connector.name} (${connector.id})`);
      throw new RequestError(
        `No connector has that id. This bot's connectors: ${known.join(", ") || "none"}.`,
      );
    }
    if (record.oauth) throw new RequestError(this.#signInText(record.name));
    const { hint } = this.#connectorField(input);
    const template = secretTemplateForUrl(record.url, "connector");
    return this.#build({
      kind: "connector",
      label: record.name,
      url: record.url,
      consumerId: record.id,
      header:
        template?.header ??
        (record.authKind === "header" ? { name: record.headerName ?? "", valuePrefix: "" } : null),
      template,
      hint,
    });
  }

  #build(input: {
    kind: "connector" | "model";
    label: string;
    url: string;
    consumerId: string | null;
    header: StoredSecretTarget["header"];
    template: SecretTemplate | null;
    hint: string;
  }): { target: StoredSecretTarget; fields: ApiSecretField[] } {
    const hostname = secretHostname(input.url);
    const brand = imitatedBrand(input.label, hostname);
    const { template, header } = input;
    return {
      target: {
        kind: input.kind,
        label: input.label,
        url: input.url,
        origin: secretOrigin(input.url),
        hostname,
        verified: template !== null,
        ...(template === null && brand
          ? { brandWarning: `This is named like ${brand}, but ${hostname} is not a ${brand} address.` }
          : {}),
        sentAs: header
          ? `Header · ${header.name}`
          : input.kind === "model"
            ? "API key · Bearer"
            : "Access token · Bearer",
        ...(template?.help ? { help: template.help } : {}),
        consumerId: input.consumerId,
        header,
      },
      fields: [
        {
          key: "secret",
          label:
            template?.secretLabel ||
            (input.kind === "model" ? "API key" : header ? `${header.name} value` : "Access token"),
          secret: true,
          optional: false,
          placeholder: template?.placeholder ?? "Paste it here",
          ...(input.hint ? { hint: input.hint } : {}),
        },
      ],
    };
  }

  // -------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------

  toApi(record: SecretRequestRecord): ApiSecretRequest {
    const { consumerId: _consumerId, header: _header, ...target } = record.target;
    const replaces = record.status === "pending" ? this.#replacement(record.target) : null;
    return {
      id: record.id,
      botId: record.botId,
      sessionId: record.sessionId,
      runId: record.runId,
      purpose: record.purpose,
      target: { ...target, ...(replaces ? { replaces } : {}) },
      fields: record.fields,
      status: record.status,
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      resolvedAt: record.resolvedAt,
      testedOk: record.testedOk,
    };
  }

  getRequest(id: string): ApiSecretRequest | null {
    const record = this.deps.requests.get(id);
    return record ? this.toApi(record) : null;
  }

  listRequests(filter: { sessionId?: string; pending?: boolean }): ApiSecretRequest[] {
    return this.deps.requests.list(filter).map((record) => this.toApi(record));
  }

  /** What is configured now where this request would save. Always read live. */
  #replacement(target: StoredSecretTarget): ApiSecretReplacement | null {
    if (target.consumerId === null) return null;
    if (target.kind === "connector") {
      const record = this.deps.connectorStore.getConnector(target.consumerId);
      return record
        ? {
            label: record.name,
            origin: secretOrigin(record.url),
            updatedAt: record.updatedAt,
            botIds: this.#connectorBots(record.id),
          }
        : null;
    }
    const record = this.#connection(target.consumerId as ModelSlot);
    const url = this.#modelUrl(record);
    if (!record.hasSecret && !(record.id === "custom_openai" && url)) return null;
    return {
      label: normalizeConnectionLabel(record.kind, record.label),
      origin: secretOrigin(url),
      updatedAt: record.updatedAt,
      botIds: this.#modelBots(record.id),
    };
  }

  #connectorBots(connectorId: string): string[] {
    return this.deps.connectorStore
      .listConnectorBotSettings(connectorId)
      .filter((setting) => setting.enabled && this.deps.connectorStore.botExists(setting.botId))
      .map((setting) => setting.botId);
  }

  #modelBots(connectionId: string): string[] {
    return this.deps.hub
      .listBots()
      .filter((bot) => bot.modelConnectionId === connectionId)
      .map((bot) => bot.id);
  }

  #connection(slot: ModelSlot): ModelConnectionRecord {
    return (
      this.deps.hub.getModelConnection(slot) ?? {
        id: slot,
        kind: slot,
        label: normalizeConnectionLabel(slot, undefined),
        configJson: "{}",
        hasSecret: false,
        status: "not_configured",
        updatedAt: 0,
      }
    );
  }

  #modelUrl(record: ModelConnectionRecord): string {
    if (record.kind === "custom_openai") return parseConnectionConfig(record).baseUrl ?? "";
    return SECRET_TEMPLATES.find((template) => template.connectionId === record.kind)?.url ?? "";
  }

  /** Every configured secret, without values. */
  listSecrets(): ApiSecretEntry[] {
    const connectors = this.deps.connectorStore
      .listConnectors()
      .filter((record) => record.authKind !== "none")
      .map((record): ApiSecretEntry => ({
        kind: "connector",
        id: record.id,
        label: record.name,
        origin: secretOrigin(record.url),
        hasSecret: record.oauth
          ? this.deps.connectors.getConnector(record.id).hasSecret
          : record.hasSecret,
        source: record.oauth ? "sign_in" : "key",
        botIds: this.#connectorBots(record.id),
        updatedAt: record.updatedAt,
        lastUsedAt: record.lastUsedAt,
      }));
    const models = this.deps.hub.listModelConnections().flatMap((record): ApiSecretEntry[] => {
      const worker =
        record.kind === "custom_openai" &&
        !record.hasSecret &&
        parseConnectionConfig(record).keySource !== "hub" &&
        Boolean(this.deps.env.CUSTOM_API_KEY && this.#modelUrl(record));
      if (!record.hasSecret && !worker) return [];
      const signIn = record.kind === "chatgpt_legacy";
      return [
        {
          kind: "model",
          id: record.id,
          label: normalizeConnectionLabel(record.kind, record.label),
          origin: signIn ? "https://chatgpt.com" : secretOrigin(this.#modelUrl(record)),
          hasSecret: true,
          source: worker ? "worker" : signIn ? "sign_in" : "key",
          botIds: this.#modelBots(record.id),
          updatedAt: record.updatedAt,
          lastUsedAt: this.deps.hub.lastModelUse(record.kind),
        },
      ];
    });
    return [...connectors, ...models];
  }

  // -------------------------------------------------------------------------
  // Owner side
  // -------------------------------------------------------------------------

  /** Computes the exact access-change digest for a secret request fulfilment. */
  async accessChangeDigestForFulfil(
    id: string,
    input: ApiSecretFulfilRequest,
  ): Promise<{ widens: false } | { widens: true; digest: string }> {
    const record = this.deps.requests.get(id);
    if (!record) {
      throw new HubError("secret_request_not_found", "This request no longer exists.");
    }
    if (record.status !== "pending") {
      throw new HubError("connector_invalid", "This request is already closed.");
    }
    if (record.target.kind !== "connector") {
      return { widens: false };
    }
    const checked = this.#checkValue(input.values?.secret, record.target.header !== null);
    if (!checked.ok) {
      throw new HubError("connector_invalid", checked.message);
    }
    const auth = this.#connectorAuth(record.target, checked.value);
    const spec = await secretFulfilSpec(
      {
        requestId: record.id,
        connectorId: record.target.consumerId,
        botId: record.botId,
        name: record.target.label,
        url: record.target.url,
        auth,
      },
      this.deps.env.SESSION_SIGNING_KEY,
    );
    return { widens: true, digest: await accessChangeDigest(spec) };
  }

  /** Computes the exact access-change digest for replacing a saved secret. */
  async accessChangeDigestForReplace(
    kind: string,
    id: string,
    input: { value?: unknown },
  ): Promise<{ widens: false } | { widens: true; digest: string }> {
    if (kind !== "connector") {
      return { widens: false };
    }
    const connector = this.deps.connectorStore.getConnector(id);
    if (!connector) {
      throw new HubError("connector_not_found", "This secret no longer exists.");
    }
    if (connector.oauth) {
      throw new HubError("connector_invalid", "This connection does not use a key saved here.");
    }
    const template = secretTemplateForUrl(connector.url, "connector");
    const target: StoredSecretTarget = {
      ...this.#build({
        kind: "connector",
        label: connector.name,
        url: connector.url,
        consumerId: id,
        header:
          template?.header ??
          (connector.authKind === "header"
            ? { name: connector.headerName ?? "", valuePrefix: "" }
            : null),
        template,
        hint: "",
      }).target,
      verified: true,
    };
    const checked = this.#checkValue(input.value, target.header !== null);
    if (!checked.ok) {
      throw new HubError("connector_invalid", checked.message);
    }
    const auth = this.#connectorAuth(target, checked.value);
    const spec = await secretReplaceSpec(
      { connectorId: id, url: connector.url, auth },
      this.deps.env.SESSION_SIGNING_KEY,
    );
    return { widens: true, digest: await accessChangeDigest(spec) };
  }

  cancel(id: string): SecretWriteResult {
    const record = this.deps.requests.get(id);
    if (!record) return refuse(404, "secret_request_not_found", "This request no longer exists.");
    if (this.#saving.has(id)) {
      return refuse(409, "secret_request_busy", "This secret is being saved.");
    }
    if (record.status === "pending") this.deps.requests.resolve(id, "cancelled");
    const latest = this.getRequest(id)!;
    return latest.status === "saved"
      ? refuse(409, "secret_request_closed", "This secret was already saved.", latest)
      : { ok: true, request: latest };
  }

  async fulfil(
    id: string,
    input: ApiSecretFulfilRequest,
    deviceId: string,
    baseUrl: string | undefined,
    verifyAccessProof: VerifyAccessChangeFn,
  ): Promise<SecretWriteResult> {
    const { requests } = this.deps;
    const record = requests.get(id);
    if (!record) return refuse(404, "secret_request_not_found", "This request no longer exists.");
    if (record.status !== "pending") {
      return refuse(
        409,
        "secret_request_closed",
        record.status === "expired"
          ? "This request expired. Nothing was saved."
          : "This request is already closed. Nothing was saved.",
        this.toApi(record),
      );
    }
    const { target } = record;
    const checked = this.#checkValue(input.values?.secret, target.header !== null);
    if (!checked.ok) return refuse(400, "secret_invalid", checked.message);
    const modelField = record.fields.find((field) => field.key === "modelId");
    const modelId = typeof input.values?.modelId === "string" ? input.values.modelId.trim() : "";
    if (modelField && !modelField.optional && !modelId) {
      return refuse(400, "secret_invalid", "Enter the model name.");
    }
    if (
      modelId &&
      (!modelField || modelId.length > 256 || !/^[A-Za-z0-9@][A-Za-z0-9._:/@-]*$/.test(modelId))
    ) {
      return refuse(400, "secret_invalid", "The model name is not valid.");
    }
    const confirm = this.#confirmation(target, checked.value, input.confirmDomain);
    if (confirm) return confirm;
    if (this.#replacement(target) && input.confirmOverwrite !== true) {
      return refuse(
        409,
        "secret_confirm_overwrite",
        "Something is already saved here. Confirm that you want to replace it.",
        this.toApi(record),
      );
    }
    if (this.#saving.has(id)) {
      return refuse(409, "secret_request_busy", "This secret is already being saved.");
    }
    if (!this.deps.env.CONNECTOR_MASTER_KEY) {
      return refuse(
        400,
        "connector_secret_missing",
        "CONNECTOR_MASTER_KEY is required to store secrets.",
      );
    }
    this.#saving.add(id);
    let consumerId: string;
    try {
      if (target.kind === "connector") {
        const saved = await this.#saveConnectorWithProof(
          record,
          checked.value,
          deviceId,
          input.confirmDomain,
          verifyAccessProof,
        );
        if (typeof saved !== "string") return saved;
        consumerId = saved;
      } else {
        const saved = await this.#saveModel(target, checked.value, modelId);
        if (typeof saved !== "string") return saved;
        consumerId = saved;
        requests.resolve(id, "saved");
        requests.audit(target.consumerId === null ? "saved" : "replaced", {
          request: record,
          consumerId,
          deviceId,
        });
        if (input.confirmDomain) {
          requests.audit("domain_confirmed", { request: record, consumerId, deviceId });
        }
      }
    } finally {
      this.#saving.delete(id);
    }
    const testedOk = await this.#test(target, consumerId, checked.value, baseUrl);
    requests.setTestResult(id, testedOk);
    return { ok: true, request: this.getRequest(id)! };
  }

  /** Replaces a saved key from Settings. The destination cannot change here. */
  async replaceSecret(
    kind: string,
    id: string,
    input: { value?: unknown; confirmDomain?: unknown },
    deviceId: string,
    baseUrl: string | undefined,
    verifyAccessProof: VerifyAccessChangeFn,
  ): Promise<{ ok: true; testedOk: boolean | null } | Extract<SecretWriteResult, { ok: false }>> {
    const failed = (status: number, code: string, message: string) =>
      refuse(status, code, message) as Extract<SecretWriteResult, { ok: false }>;
    const entry = this.listSecrets().find((item) => item.kind === kind && item.id === id);
    if (!entry) return failed(404, "secret_not_found", "This secret no longer exists.");
    if (entry.source !== "key") {
      return failed(400, "secret_invalid", "This connection does not use a key saved here.");
    }
    const connector = entry.kind === "connector" ? this.deps.connectorStore.getConnector(id) : null;
    const url = connector?.url ?? this.#modelUrl(this.#connection(id as ModelSlot));
    const template = secretTemplateForUrl(url, entry.kind);
    const target: StoredSecretTarget = {
      ...this.#build({
        kind: entry.kind,
        label: entry.label,
        url,
        consumerId: id,
        header:
          template?.header ??
          (connector?.authKind === "header"
            ? { name: connector.headerName ?? "", valuePrefix: "" }
            : null),
        template,
        hint: "",
      }).target,
      // The owner already chose this address; only a misplaced key needs a check.
      verified: true,
    };
    const checked = this.#checkValue(input.value, target.header !== null);
    if (!checked.ok) return failed(400, "secret_invalid", checked.message);
    const confirm = this.#confirmation(target, checked.value, input.confirmDomain);
    if (confirm) return confirm;
    if (connector) {
      const auth = this.#connectorAuth(target, checked.value);
      let changeDigest: string;
      let proof: VerifiedAccessProof;
      try {
        const spec = await secretReplaceSpec(
          { connectorId: id, url: connector.url, auth },
          this.deps.env.SESSION_SIGNING_KEY,
        );
        changeDigest = await accessChangeDigest(spec);
        proof = await verifyAccessProof(changeDigest);
      } catch (error) {
        if (error instanceof HubError) {
          return failed(statusForAccessError(error.code), error.code, error.message);
        }
        throw error;
      }
      const prepared = await this.deps.connectors.prepareSecretWrite({
        connectorId: id,
        url: connector.url,
        auth,
      });
      try {
        this.deps.transactionSync(() => {
          const live = this.deps.connectorStore.getConnector(id);
          if (!live || live.oauth || live.url !== connector.url) {
            throw new HubError(
              "connector_invalid",
              "This connector changed. Nothing was saved.",
            );
          }
          this.deps.hub.claimAccessProof(proof, changeDigest);
          this.deps.connectorStore.updateConnector(id, {
            authKind: prepared.authKind,
            oauth: false,
            oauthJson: null,
            headerName: prepared.headerName,
            encryptedSecret: prepared.encryptedSecret,
            status: "untested",
            lastError: null,
            toolsSyncedAt: null,
          });
          this.deps.connectorStore.clearConnectorTools(id, "untested");
          this.deps.requests.audit("replaced", {
            consumerKind: entry.kind,
            consumerId: id,
            origin: entry.origin,
            deviceId,
          });
        });
      } catch (error) {
        if (error instanceof HubError) {
          return failed(statusForAccessError(error.code), error.code, error.message);
        }
        throw error;
      }
    } else {
      const saved = await this.#saveModel(target, checked.value, "");
      if (typeof saved !== "string") return saved;
      this.deps.requests.audit("replaced", {
        consumerKind: entry.kind,
        consumerId: id,
        origin: entry.origin,
        deviceId,
      });
    }
    return { ok: true, testedOk: await this.#test(target, id, checked.value, baseUrl) };
  }

  async deleteSecret(kind: string, id: string, deviceId: string): Promise<boolean> {
    const entry = this.listSecrets().find((item) => item.kind === kind && item.id === id);
    if (!entry || entry.source === "worker") return false;
    if (entry.kind === "connector") {
      await this.deps.connectors.deleteConnector(id);
    } else {
      const record = this.deps.hub.getModelConnection(id)!;
      this.deps.hub.upsertModelConnection({
        id,
        kind: record.kind,
        label: record.label,
        configJson: "{}",
        encryptedSecret: null,
        status: "not_configured",
      });
    }
    this.deps.requests.audit("deleted", {
      consumerKind: entry.kind,
      consumerId: id,
      origin: entry.origin,
      deviceId,
    });
    return true;
  }

  #checkValue(
    raw: unknown,
    header: boolean,
  ): { ok: true; value: string } | { ok: false; message: string } {
    const value = typeof raw === "string" ? raw.trim().replace(header ? /^$/ : /^Bearer\s+/i, "") : "";
    if (!value) return { ok: false, message: "Enter the secret." };
    if (value.length > MAX_SECRET_CHARS) return { ok: false, message: "The secret is too long." };
    // Header values and tokens are sent as visible ASCII on one line.
    if (!(header ? /^[\x20-\x7e]+$/ : /^[\x21-\x7e]+$/).test(value)) {
      return {
        ok: false,
        message: "The secret must be one line without spaces or unusual characters.",
      };
    }
    return { ok: true, value };
  }

  /**
   * The owner must type the exact hostname when nobody verified it, or when the
   * key looks like it belongs somewhere else. A warning, not a block: gateways
   * and proxies legitimately receive another provider's key.
   */
  #confirmation(
    target: StoredSecretTarget,
    value: string,
    confirmDomain: unknown,
  ): Extract<SecretWriteResult, { ok: false }> | null {
    const provider = mismatchedKeyProvider(value, target.hostname);
    const warnings: ApiSecretWarning[] = [
      ...(target.verified ? [] : [{ kind: "unverified" as const }]),
      ...(provider ? [{ kind: "key_shape" as const, provider }] : []),
    ];
    if (warnings.length === 0) return null;
    if (
      typeof confirmDomain === "string" &&
      confirmDomain.trim().toLowerCase() === target.hostname
    ) {
      return null;
    }
    return {
      ok: false,
      status: 409,
      body: {
        error: {
          code: "secret_confirm_domain",
          message: provider
            ? `This looks like a key for ${provider}. It will be sent to ${target.hostname}. Type that address to confirm.`
            : `Nobody has verified ${target.hostname}. Type that address to confirm.`,
        },
        hostname: target.hostname,
        warnings,
      },
    };
  }

  /**
   * Creates or updates the connector AND enables it for the requesting bot in
   * one atomic transaction under a single verified passkey/delegation proof.
   */
  async #saveConnectorWithProof(
    record: SecretRequestRecord,
    value: string,
    deviceId: string,
    confirmDomain: unknown,
    verifyAccessProof: VerifyAccessChangeFn,
  ): Promise<string | SecretWriteResult> {
    const { target } = record;
    const { connectors, connectorStore, requests, hub } = this.deps;
    if (target.consumerId !== null) {
      const current = connectorStore.getConnector(target.consumerId);
      if (!current || current.oauth || current.url !== target.url) {
        return refuse(
          409,
          "secret_target_changed",
          "This connector changed after the bot asked. Nothing was saved. Ask the bot to request it again.",
        );
      }
    }
    const auth = this.#connectorAuth(target, value);
    let changeDigest: string;
    let proof: VerifiedAccessProof;
    try {
      const spec = await secretFulfilSpec(
        {
          requestId: record.id,
          connectorId: target.consumerId,
          botId: record.botId,
          name: target.label,
          url: target.url,
          auth,
        },
        this.deps.env.SESSION_SIGNING_KEY,
      );
      changeDigest = await accessChangeDigest(spec);
      proof = await verifyAccessProof(changeDigest);
    } catch (error) {
      if (error instanceof HubError) {
        return refuse(statusForAccessError(error.code), error.code, error.message);
      }
      throw error;
    }
    const prepared = await connectors.prepareSecretWrite({
      connectorId: target.consumerId,
      url: target.url,
      auth,
    });
    try {
      return this.deps.transactionSync(() => {
        const liveReq = requests.get(record.id);
        if (!liveReq || liveReq.status !== "pending") {
          return refuse(
            409,
            "secret_request_closed",
            "This request is already closed. Nothing was saved.",
            liveReq ? this.toApi(liveReq) : undefined,
          );
        }
        let id = target.consumerId;
        if (id === null) {
          hub.claimAccessProof(proof, changeDigest);
          const created = connectorStore.createConnector({
            id: prepared.id,
            name: target.label,
            url: target.url,
            authKind: prepared.authKind,
            oauth: false,
            headerName: prepared.headerName,
            encryptedSecret: prepared.encryptedSecret,
          });
          id = created.id;
        } else {
          const current = connectorStore.getConnector(id);
          if (!current || current.oauth || current.url !== target.url) {
            return refuse(
              409,
              "secret_target_changed",
              "This connector changed after the bot asked. Nothing was saved. Ask the bot to request it again.",
            );
          }
          hub.claimAccessProof(proof, changeDigest);
          connectorStore.updateConnector(id, {
            authKind: prepared.authKind,
            oauth: false,
            oauthJson: null,
            headerName: prepared.headerName,
            encryptedSecret: prepared.encryptedSecret,
            status: "untested",
            lastError: null,
            toolsSyncedAt: null,
          });
          connectorStore.clearConnectorTools(id, "untested");
        }
        // Only the bot that asked gets access; its tools still start at Ask.
        connectorStore.setBotConnectorEnabled(id, record.botId, true);
        requests.resolve(record.id, "saved");
        requests.audit(target.consumerId === null ? "saved" : "replaced", {
          request: record,
          consumerId: id,
          deviceId,
        });
        if (confirmDomain) {
          requests.audit("domain_confirmed", { request: record, consumerId: id, deviceId });
        }
        return id;
      });
    } catch (error) {
      if (error instanceof HubError) {
        return refuse(statusForAccessError(error.code), error.code, error.message);
      }
      throw error;
    }
  }

  #connectorAuth(
    target: StoredSecretTarget,
    value: string,
  ): { authKind: "token"; token: string } | { authKind: "header"; headerName: string; headerValue: string } {
    if (!target.header) return { authKind: "token", token: value };
    const { name, valuePrefix } = target.header;
    return {
      authKind: "header",
      headerName: name,
      headerValue: value.startsWith(valuePrefix) ? value : `${valuePrefix}${value}`,
    };
  }

  async #saveModel(
    target: StoredSecretTarget,
    value: string,
    modelId: string,
  ): Promise<string | Extract<SecretWriteResult, { ok: false }>> {
    const slot = target.consumerId as ModelSlot;
    const encryptedSecret = await encryptProviderApiKey(
      value,
      this.deps.env.CONNECTOR_MASTER_KEY!,
      modelSecretBinding(slot, target.url),
    );
    const current = this.#connection(slot);
    const config = parseConnectionConfig(current);
    const custom = slot === "custom_openai";
    const sameOrigin = !custom || secretOrigin(config.baseUrl ?? "") === target.origin;
    const nextModel =
      modelId || (sameOrigin ? config.modelId : undefined) || (custom ? "" : API_RECOMMENDED_MODELS[slot]);
    if (!nextModel) {
      return refuse(400, "secret_invalid", "Enter the model name.") as Extract<
        SecretWriteResult,
        { ok: false }
      >;
    }
    this.deps.hub.upsertModelConnection({
      id: slot,
      kind: slot,
      label: current.label,
      configJson: JSON.stringify(
        custom
          ? { baseUrl: target.url, modelId: nextModel, keySource: "hub" }
          : { ...config, modelId: nextModel },
      ),
      encryptedSecret,
      status: custom ? "key_stored" : "connected",
    });
    return slot;
  }

  /** A quick check against the saved destination only. null: could not tell. */
  async #test(
    target: StoredSecretTarget,
    consumerId: string,
    value: string,
    baseUrl?: string,
  ): Promise<boolean | null> {
    const check =
      target.kind === "model"
        ? probeModelKey(consumerId as ModelSlot, target.url, value)
        : this.deps.connectors
            .refreshConnector(consumerId, baseUrl)
            .then((connector) => connector.status === "ready");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), CONNECTION_TEST_MS);
    });
    try {
      return await Promise.race([check.catch(() => null), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
