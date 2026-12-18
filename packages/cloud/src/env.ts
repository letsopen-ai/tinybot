import type { BotDO } from "./bot-do";
import type { HubDO } from "./hub-do";

export interface Env {
  HUB: DurableObjectNamespace<HubDO>;
  BOT: DurableObjectNamespace<BotDO>;
  ASSETS?: Fetcher;
  SESSION_SIGNING_KEY?: string;
  CONNECTOR_MASTER_KEY?: string;
  CUSTOM_API_KEY?: string;
  BOOTSTRAP_CODE_HASH?: string;
  PUBLIC_HOST?: string;
}

declare global {
  namespace Cloudflare {
    interface Env {
      HUB: DurableObjectNamespace<HubDO>;
      BOT: DurableObjectNamespace<BotDO>;
      ASSETS?: Fetcher;
      SESSION_SIGNING_KEY?: string;
      CONNECTOR_MASTER_KEY?: string;
      CUSTOM_API_KEY?: string;
      BOOTSTRAP_CODE_HASH?: string;
      PUBLIC_HOST?: string;
    }
  }
}
