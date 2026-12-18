import type { HubDO } from "./src/hub-do";

export interface Env {
  HUB_DO: DurableObjectNamespace<HubDO>;
  HUB_ID?: string;
}

declare global {
  namespace Cloudflare {
    interface Env {
      HUB_DO: DurableObjectNamespace<HubDO>;
      HUB_ID?: string;
    }
  }
}
