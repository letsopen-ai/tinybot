import type {
  ApiUsageSettings,
  ApiUsageSettingsPatch,
  ApiUsageSummary,
} from "@tinybots/protocol";
import { HubError } from "../hub/store";
import { isValidTimeZone } from "../routines/schedule";

export interface UsageHubRpc {
  getUsageSummary(input?: { timeZone?: string; now?: number }): Promise<ApiUsageSummary>;
  saveUsageSettings(patch: ApiUsageSettingsPatch): Promise<ApiUsageSettings>;
  acknowledgeUsageNotices(ids: readonly string[]): Promise<number>;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function errorBody(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const value = (await request.json()) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("not an object");
    }
    return value as Record<string, unknown>;
  } catch {
    throw new HubError("invalid_setting", "request body must be a valid JSON object");
  }
}

export async function handleUsageApi(
  request: Request,
  url: URL,
  hub: UsageHubRpc,
  parts: readonly string[],
): Promise<Response | null> {
  if (parts[1] !== "usage") return null;
  const method = request.method.toUpperCase();

  if (parts.length === 2) {
    if (method !== "GET") {
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }
    const timeZone = url.searchParams.get("timeZone")?.trim() || undefined;
    if (timeZone !== undefined && !isValidTimeZone(timeZone)) {
      return json(errorBody("invalid_setting", "timeZone must be a valid IANA time zone"), 400);
    }
    const summary = await hub.getUsageSummary(timeZone ? { timeZone } : {});
    return json({ usage: summary });
  }

  if (parts.length === 3 && parts[2] === "settings") {
    if (method !== "PUT" && method !== "PATCH") {
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }
    const body = await readJson(request);
    const patch: ApiUsageSettingsPatch = {};
    if (body.timeZone !== undefined) {
      if (typeof body.timeZone !== "string") {
        throw new HubError("invalid_setting", "timeZone must be a string");
      }
      patch.timeZone = body.timeZone;
    }
    if (Object.hasOwn(body, "dailyLimit")) {
      patch.dailyLimit =
        body.dailyLimit === null
          ? null
          : (body.dailyLimit as ApiUsageSettingsPatch["dailyLimit"]);
    }
    if (Object.hasOwn(body, "hardStop")) {
      if (typeof body.hardStop !== "boolean") {
        throw new HubError("invalid_setting", "hardStop must be true or false");
      }
      patch.hardStop = body.hardStop;
    }
    if (body.prices !== undefined) {
      patch.prices = body.prices as ApiUsageSettingsPatch["prices"];
    }
    const settings = await hub.saveUsageSettings(patch);
    const summary = await hub.getUsageSummary({ timeZone: settings.timeZone });
    return json({ usage: summary, settings });
  }

  if (parts.length === 4 && parts[2] === "notices" && parts[3] === "ack") {
    if (method !== "POST") {
      return json(errorBody("method_not_allowed", "method not allowed"), 405);
    }
    const body = await readJson(request);
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];
    const changed = await hub.acknowledgeUsageNotices(ids);
    return json({ ok: true, acknowledged: changed });
  }

  return null;
}
