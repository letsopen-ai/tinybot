import type { BotDO } from "./bot-do";
import type { HubDO } from "./hub-do";

export interface Env {
  HUB: DurableObjectNamespace<HubDO>;
  BOT: DurableObjectNamespace<BotDO>;
}

declare global {
  namespace Cloudflare {
    interface Env {
      HUB: DurableObjectNamespace<HubDO>;
      BOT: DurableObjectNamespace<BotDO>;
    }
  }
}
