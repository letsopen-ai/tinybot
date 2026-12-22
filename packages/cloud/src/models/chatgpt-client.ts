/**
 * Shared protocol constants for the ChatGPT/Codex connection. URLs, client
 * identity headers and the OAuth client id match the installed Codex CLI
 * (0.178.x) so requests through the Worker look like official Codex traffic.
 */
export const CHATGPT_AUTH_BASE_URL = "https://auth.openai.com";
export const CHATGPT_CHAT_BASE_URL = "https://chatgpt.com/backend-api";
export const CHATGPT_DEVICE_USERCODE_URL = `${CHATGPT_AUTH_BASE_URL}/api/accounts/deviceauth/usercode`;
export const CHATGPT_DEVICE_TOKEN_URL = `${CHATGPT_AUTH_BASE_URL}/api/accounts/deviceauth/token`;
export const CHATGPT_DEVICE_CALLBACK_URL = `${CHATGPT_AUTH_BASE_URL}/deviceauth/callback`;
export const CHATGPT_OAUTH_TOKEN_URL = `${CHATGPT_AUTH_BASE_URL}/oauth/token`;
export const CHATGPT_DEVICE_VERIFICATION_URI = `${CHATGPT_AUTH_BASE_URL}/codex/device`;
export const CHATGPT_OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const CHATGPT_CLIENT_METADATA_URL = "https://chatgpt.com/oauth/codex/client.json";
export const CHATGPT_CODEX_MODELS_URL = `${CHATGPT_CHAT_BASE_URL}/codex/models`;

/** Matches the Codex CLI release verified against the live endpoints. */
export const CHATGPT_CODEX_CLIENT_VERSION = "0.178.0";
export const CHATGPT_CODEX_ORIGINATOR = "codex_cli_rs";
export const CHATGPT_CODEX_USER_AGENT = `codex_cli_rs/${CHATGPT_CODEX_CLIENT_VERSION} (tinybots; Cloudflare Workers) unknown`;

/** Identity/originator headers Codex attaches to auth and backend requests. */
export function chatGptClientHeaders(
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    "user-agent": CHATGPT_CODEX_USER_AGENT,
    originator: CHATGPT_CODEX_ORIGINATOR,
    ...extra,
  };
}

/** Codex auth endpoints expect JSON/form content type plus accept * / *. */
export function chatGptAuthHeaders(contentType: string): Record<string, string> {
  return chatGptClientHeaders({
    "content-type": contentType,
    accept: "*/*",
  });
}

/** ChatGPT Codex backend requests also send the CLI version header. */
export function chatGptBackendHeaders(
  extra: Record<string, string> = {},
): Record<string, string> {
  return chatGptClientHeaders({
    accept: "*/*",
    version: CHATGPT_CODEX_CLIENT_VERSION,
    ...extra,
  });
}
