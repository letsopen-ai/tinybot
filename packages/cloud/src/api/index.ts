import type { Env } from "../env";

export interface ApiAuth {
  deviceId: string;
}

/**
 * Placeholder until P1-2 (#10) lands the real authenticated API.
 * #8 owns authentication and only calls this after the device cookie checks.
 */
export async function handleApi(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
  _auth: ApiAuth,
): Promise<Response> {
  return Response.json({ error: "not_implemented" }, { status: 501 });
}
