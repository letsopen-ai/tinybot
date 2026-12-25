import type { BotDO } from "./bot-do";
import type { HubDO } from "./hub-do";

/**
 * Secrets are optional in the type and checked where they are used.
 * Never log or return them.
 */
export interface Env {
  HUB: DurableObjectNamespace<HubDO>;
  BOT: DurableObjectNamespace<BotDO>;
  ASSETS?: Fetcher;
  AI?: Ai;
  SESSION_SIGNING_KEY?: string;
  CONNECTOR_MASTER_KEY?: string;
  CUSTOM_API_KEY?: string;
  BOOTSTRAP_CODE_HASH?: string;
  /** Set by `deploy --reset-passkeys`; see auth/passkey-reset.ts. */
  PASSKEY_RESET_CODE?: string;
  PUBLIC_HOST?: string;
  HUB_ID?: string;
  /** Local development and tests only: another release manifest, or "off". */
  UPDATE_FEED_URL?: string;
  /** Optional: only used to list AI Gateway names via the Cloudflare API. */
  CLOUDFLARE_ACCOUNT_ID?: string;
  /** Optional secret: only sent to api.cloudflare.com for gateway listing. */
  CLOUDFLARE_API_TOKEN?: string;
  /** Optional default AI Gateway ID when a connection has none saved. */
  AI_GATEWAY_ID?: string;
}

declare global {
  namespace Cloudflare {
    interface Env {
      HUB: DurableObjectNamespace<HubDO>;
      BOT: DurableObjectNamespace<BotDO>;
      ASSETS?: Fetcher;
      AI?: Ai;
      SESSION_SIGNING_KEY?: string;
      CONNECTOR_MASTER_KEY?: string;
      CUSTOM_API_KEY?: string;
      BOOTSTRAP_CODE_HASH?: string;
      PASSKEY_RESET_CODE?: string;
      PUBLIC_HOST?: string;
      HUB_ID?: string;
      UPDATE_FEED_URL?: string;
      CLOUDFLARE_ACCOUNT_ID?: string;
      CLOUDFLARE_API_TOKEN?: string;
      AI_GATEWAY_ID?: string;
    }
  }
}
