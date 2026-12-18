import type { BotDO } from "./src/worker";

declare global {
  namespace Cloudflare {
    interface Env {
      BOT_DO: DurableObjectNamespace<BotDO>;
    }
  }
}

export {};
