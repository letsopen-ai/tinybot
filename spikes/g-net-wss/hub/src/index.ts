import type { Env } from "../env";

export { HubDO } from "./hub-do";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const hubId = env.HUB_DO.idFromName("singleton");
    const stub = env.HUB_DO.get(hubId);
    return stub.fetch(request);
  },
} satisfies ExportedHandler<Env>;
