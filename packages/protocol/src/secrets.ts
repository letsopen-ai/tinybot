/**
 * Generic secret requests (UI-first Phase 3).
 *
 * A bot can only ask for a secret. The Hub decides and stores the destination,
 * the trusted SecretCard shows it, and the owner's browser sends the value to
 * the Hub over HTTPS. No type in this file ever carries a secret value.
 */
import { MCP_SETUP_PROVIDERS } from "./mcp-setup";
import { API_OPENCODE_GO_BASE_URL, API_OPENROUTER_BASE_URL } from "./model-catalog";

export type SecretConsumerKind = "connector" | "model";

export interface SecretTemplate {
  readonly id: string;
  readonly name: string;
  readonly kind: SecretConsumerKind;
  /** Connector address, or model API base URL. Its origin is canonical. */
  readonly url: string;
  /** Model connection slot that uses the key; connector templates have none. */
  readonly connectionId?: "custom_openai" | "openrouter" | "opencode_go";
  /** Sent as this header with this prefix instead of `Authorization: Bearer`. */
  readonly header?: { readonly name: string; readonly valuePrefix: string };
  /** The service has browser sign-in only: there is no key to collect. */
  readonly signInOnly?: true;
  readonly secretLabel: string;
  readonly placeholder: string;
  /** Hub-written help shown on the card. */
  readonly help: string;
  /** Registrable domains of the brand, for imitation checks. */
  readonly domains: readonly string[];
}

/** Built-in destinations. Bots choose one by id and can never change its address. */
export const SECRET_TEMPLATES: readonly SecretTemplate[] = [
  {
    id: "github",
    name: "GitHub",
    kind: "connector",
    url: MCP_SETUP_PROVIDERS.github.url,
    secretLabel: "GitHub access token",
    placeholder: "github_pat_…",
    help: "GitHub → Settings → Developer settings → Personal access tokens. A fine-grained, read-only token for only the repositories you need is safest.",
    domains: ["github.com", "githubcopilot.com"],
  },
  {
    id: "linear",
    name: "Linear",
    kind: "connector",
    url: "https://mcp.linear.app/mcp",
    secretLabel: "Linear API key",
    placeholder: "lin_api_…",
    help: "Linear → Settings → Security & access → Personal API keys.",
    domains: ["linear.app"],
  },
  {
    id: "sentry",
    name: "Sentry",
    kind: "connector",
    url: "https://mcp.sentry.dev/mcp",
    header: { name: "Authorization", valuePrefix: "Sentry-Bearer " },
    secretLabel: "Sentry user auth token",
    placeholder: "sntryu_…",
    help: "Sentry → User settings → Personal tokens. Choose read-only scopes unless the bot must change things.",
    domains: ["sentry.io", "sentry.dev"],
  },
  {
    id: "notion",
    name: "Notion",
    kind: "connector",
    url: "https://mcp.notion.com/mcp",
    signInOnly: true,
    secretLabel: "",
    placeholder: "",
    help: "",
    domains: ["notion.com", "notion.so"],
  },
  {
    id: "openai",
    name: "OpenAI",
    kind: "model",
    url: "https://api.openai.com/v1",
    connectionId: "custom_openai",
    secretLabel: "OpenAI API key",
    placeholder: "sk-proj-…",
    help: "platform.openai.com → API keys.",
    domains: ["openai.com"],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    kind: "model",
    url: "https://api.anthropic.com/v1",
    connectionId: "custom_openai",
    secretLabel: "Anthropic API key",
    placeholder: "sk-ant-…",
    help: "platform.claude.com → API keys. Uses Anthropic's OpenAI-compatible endpoint.",
    domains: ["anthropic.com", "claude.com"],
  },
  {
    id: "google",
    name: "Google Gemini",
    kind: "model",
    url: "https://generativelanguage.googleapis.com/v1beta/openai",
    connectionId: "custom_openai",
    secretLabel: "Gemini API key",
    placeholder: "AIza…",
    help: "aistudio.google.com → Get API key. Uses Google's OpenAI-compatible endpoint.",
    domains: ["google.com", "googleapis.com"],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    kind: "model",
    url: API_OPENROUTER_BASE_URL,
    connectionId: "openrouter",
    secretLabel: "OpenRouter API key",
    placeholder: "sk-or-…",
    help: "openrouter.ai → Settings → Keys.",
    domains: ["openrouter.ai"],
  },
  {
    id: "opencode_go",
    name: "OpenCode Go",
    kind: "model",
    url: API_OPENCODE_GO_BASE_URL,
    connectionId: "opencode_go",
    secretLabel: "OpenCode Go API key",
    placeholder: "Paste the key",
    help: "opencode.ai → Go → API keys.",
    domains: ["opencode.ai"],
  },
];

export function secretTemplate(id: string): SecretTemplate | null {
  return SECRET_TEMPLATES.find((template) => template.id === id) ?? null;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/** Lower-case hostname (punycode for non-ASCII names), or "" for a bad URL. */
export function secretHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** The built-in template of this kind whose canonical origin is exactly this URL's. */
export function secretTemplateForUrl(
  url: string,
  kind: SecretConsumerKind,
): SecretTemplate | null {
  const origin = originOf(url);
  if (!origin) return null;
  return (
    SECRET_TEMPLATES.find(
      (template) => template.kind === kind && originOf(template.url) === origin,
    ) ?? null
  );
}

// ---------------------------------------------------------------------------
// Key shapes
// ---------------------------------------------------------------------------

export interface KeyShape {
  /** Whose key this looks like, e.g. "GitHub". */
  readonly provider: string;
  /** Hosts this key is meant for. Anything else needs the owner's confirmation. */
  readonly hosts: readonly string[];
}

interface KeyShapeRule extends KeyShape {
  readonly pattern: string;
}

/**
 * Provider prefixes that are distinctive on their own. Plain `sk-` is left out
 * on purpose: many unrelated providers use it. Order matters for `sk-…`.
 */
const KEY_SHAPES: readonly KeyShapeRule[] = [
  {
    provider: "GitHub",
    hosts: ["api.githubcopilot.com", "api.github.com"],
    pattern: "(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})",
  },
  {
    provider: "Anthropic",
    hosts: ["api.anthropic.com"],
    pattern: "sk-ant-[A-Za-z0-9_-]{12,}",
  },
  {
    provider: "OpenRouter",
    hosts: ["openrouter.ai"],
    pattern: "sk-or-[A-Za-z0-9_-]{12,}",
  },
  {
    provider: "OpenAI",
    hosts: ["api.openai.com"],
    pattern: "sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{12,}",
  },
  { provider: "AWS", hosts: [], pattern: "(?:AKIA|ASIA)[A-Z0-9]{16}" },
  { provider: "Slack", hosts: ["slack.com", "mcp.slack.com"], pattern: "xox[abeoprs]-[A-Za-z0-9-]{10,}" },
  { provider: "Linear", hosts: ["mcp.linear.app", "api.linear.app"], pattern: "lin_(?:api|oauth)_[A-Za-z0-9]{16,}" },
  { provider: "Google", hosts: ["generativelanguage.googleapis.com"], pattern: "AIza[A-Za-z0-9_-]{30,}" },
  { provider: "Sentry", hosts: ["mcp.sentry.dev", "sentry.io"], pattern: "sntry[su]_[A-Za-z0-9+/=_-]{16,}" },
  { provider: "Notion", hosts: ["api.notion.com", "mcp.notion.com"], pattern: "ntn_[A-Za-z0-9]{20,}" },
  { provider: "Stripe", hosts: ["api.stripe.com", "mcp.stripe.com"], pattern: "[sr]k_live_[A-Za-z0-9]{16,}" },
];

const ANCHORED = KEY_SHAPES.map((rule) => ({ rule, regex: new RegExp(`^${rule.pattern}`) }));
const IN_TEXT = KEY_SHAPES.map((rule) => ({
  rule,
  regex: new RegExp(`(?<![A-Za-z0-9_-])${rule.pattern}`),
}));

function firstShape(
  rules: ReadonlyArray<{ rule: KeyShapeRule; regex: RegExp }>,
  text: string,
): KeyShape | null {
  const found = rules.find(({ regex }) => regex.test(text));
  return found ? { provider: found.rule.provider, hosts: found.rule.hosts } : null;
}

/** Recognises a pasted key, with or without an auth scheme such as `Bearer`. */
export function detectKeyShape(value: string): KeyShape | null {
  const bare = value.trim().replace(/^[A-Za-z][A-Za-z-]*\s+/, "");
  return firstShape(ANCHORED, bare);
}

/** Finds an obvious key anywhere in a chat draft. */
export function findKeyInText(text: string): KeyShape | null {
  return firstShape(IN_TEXT, text);
}

/** The provider a key seems to belong to, when that is not where it would be sent. */
export function mismatchedKeyProvider(value: string, hostname: string): string | null {
  const shape = detectKeyShape(value);
  return shape && !shape.hosts.includes(hostname.toLowerCase()) ? shape.provider : null;
}

// ---------------------------------------------------------------------------
// Imitated brands and reserved names
// ---------------------------------------------------------------------------

const BRANDS: ReadonlyArray<{ name: string; words: readonly string[]; domains: readonly string[] }> = [
  ...SECRET_TEMPLATES.map((template) => ({
    name: template.name,
    words: template.id === "google" ? ["google", "gemini"] : [template.id.replace(/_go$/, "")],
    domains: template.domains,
  })),
  { name: "Slack", words: ["slack"], domains: ["slack.com"] },
  { name: "Stripe", words: ["stripe"], domains: ["stripe.com"] },
  { name: "AWS", words: ["aws", "amazon"], domains: ["amazonaws.com", "amazon.com"] },
  { name: "Cloudflare", words: ["cloudflare"], domains: ["cloudflare.com"] },
];

/** Cyrillic and Greek letters that look like Latin ones, plus common digit swaps. */
const LOOKALIKES: Readonly<Record<string, string>> = {
  а: "a", в: "b", с: "c", ԁ: "d", е: "e", ё: "e", һ: "h", і: "i", ї: "i", ј: "j", к: "k",
  ӏ: "l", м: "m", н: "h", о: "o", р: "p", ѕ: "s", т: "t", у: "y", х: "x", ѵ: "v", ԝ: "w",
  α: "a", ε: "e", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x",
  "0": "o", "1": "l", "3": "e", "5": "s",
};

function skeletons(text: string): string[] {
  const folded = [...text.normalize("NFKC").toLowerCase()]
    .map((char) => LOOKALIKES[char] ?? char)
    .join("");
  // Separated words catch short names such as "aws" without matching "laws";
  // the joined form catches "Git Hub".
  return [
    folded.replace(/[^\p{L}\p{N}]+/gu, " ").trim(),
    folded.replace(/[^\p{L}\p{N}]/gu, ""),
  ];
}

/** Brand whose name appears in the label or host although the host is not theirs. */
export function imitatedBrand(label: string, hostname: string): string | null {
  const host = hostname.toLowerCase();
  const [labelWords, labelJoined] = skeletons(label);
  const [hostWords, hostJoined] = skeletons(host);
  for (const brand of BRANDS) {
    if (brand.domains.some((domain) => host === domain || host.endsWith(`.${domain}`))) continue;
    const named = brand.words.some((raw) => {
      const word = skeletons(raw)[1]!;
      return word.length < 5
        ? ` ${labelWords} ${hostWords} `.includes(` ${word} `)
        : labelJoined!.includes(word) || hostJoined!.includes(word);
    });
    if (named) return brand.name;
  }
  return null;
}

/** Names that would change how tinybots or a computer runs. Never accepted. */
export function isReservedSecretName(name: string): boolean {
  return /^(?:tinybots[._-].*|connector_master_key|session_signing_key|path|ld_.*|dyld_.*|node_options)$/i.test(
    name.trim(),
  );
}

// ---------------------------------------------------------------------------
// Wire shapes
// ---------------------------------------------------------------------------

export type ApiSecretRequestStatus = "pending" | "saved" | "cancelled" | "expired";

export interface ApiSecretField {
  /** `secret` for the key itself; `modelId` for a model name. */
  key: "secret" | "modelId";
  /** Hub-written label. */
  label: string;
  secret: boolean;
  optional: boolean;
  placeholder?: string;
  /** The bot's own words for this field; always attributed to the bot. */
  hint?: string;
}

/** What a save replaces. Shown on the card and confirmed by the owner. */
export interface ApiSecretReplacement {
  label: string;
  /** Where the current secret goes, or "" when nothing is configured there. */
  origin: string;
  updatedAt: number;
  /** Bots already using it. */
  botIds: string[];
}

export interface ApiSecretTarget {
  kind: SecretConsumerKind;
  /** Name from a Hub template, or the bot's suggestion when not verified. */
  label: string;
  /** Exact address the secret is sent to. */
  url: string;
  origin: string;
  /** What the owner types to confirm. */
  hostname: string;
  /** True only when the origin is a built-in template's canonical origin. */
  verified: boolean;
  /** Hub-computed: this looks like a known brand but is not its address. */
  brandWarning?: string;
  /** Hub-written: how the value is sent, e.g. "Access token · Bearer". */
  sentAs: string;
  help?: string;
  replaces?: ApiSecretReplacement;
}

/** A trusted secret request record; cards are built only from these. */
export interface ApiSecretRequest {
  id: string;
  botId: string;
  sessionId: string;
  runId: string;
  /** The bot's words. Always shown as a quote from the bot. */
  purpose: string;
  target: ApiSecretTarget;
  fields: ApiSecretField[];
  status: ApiSecretRequestStatus;
  createdAt: number;
  expiresAt: number;
  resolvedAt: number | null;
  /** Result of the connection check after saving; null when not checked. */
  testedOk: boolean | null;
}

/** Everything `secret.resolved` says. Deliberately no value, hint or last digits. */
export interface ApiSecretResolution {
  requestId: string;
  targetLabel: string;
  targetOrigin: string;
  status: Exclude<ApiSecretRequestStatus, "pending">;
  testedOk: boolean | null;
}

/** Body for `POST /api/secret-requests/:id/fulfil`. HTTPS only, never a WebSocket. */
export interface ApiSecretFulfilRequest {
  values: Partial<Record<ApiSecretField["key"], string>>;
  /** Exact hostname, required when the Hub answers `secret_confirm_domain`. */
  confirmDomain?: string;
  /** Required when the save replaces something that is already configured. */
  confirmOverwrite?: boolean;
}

export type ApiSecretWarning =
  | { kind: "unverified" }
  | { kind: "key_shape"; provider: string };

/** Body of the 409 answer that asks the owner to confirm the destination. */
export interface ApiSecretConfirmBody {
  error: { code: "secret_confirm_domain"; message: string };
  hostname: string;
  warnings: ApiSecretWarning[];
}

/** One configured secret in Settings → Secrets. The value is never returned. */
export interface ApiSecretEntry {
  kind: SecretConsumerKind;
  /** Connector or model connection id. */
  id: string;
  label: string;
  origin: string;
  hasSecret: boolean;
  /**
   * `key`: stored in the Hub and replaceable here. `sign_in`: browser sign-in.
   * `worker`: a Worker secret managed outside tinybots.
   */
  source: "key" | "sign_in" | "worker";
  /** Bots that use it now. */
  botIds: string[];
  updatedAt: number;
  lastUsedAt: number | null;
}

export interface ApiSecretList {
  secrets: ApiSecretEntry[];
  requests: ApiSecretRequest[];
}
