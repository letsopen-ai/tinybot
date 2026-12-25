import { defineTool, type ToolExecutionResult, type ToolRegistration } from "@earendil-works/pi-durable";
import { arr, bool, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { SECRET_TEMPLATES, type ApiSecretRequest } from "@tinybots/protocol";
import type { ToolDeps } from "../bot/tools";
import type { SecretRequestInput } from "./service";

export type SecretToolInput = Pick<SecretRequestInput, "callId" | "purpose" | "target" | "fields" | "expiresAt"> & {
  runId: string;
  sessionId: string;
};

const TOOL = "request_secret" as const;

const description = [
  "Ask the owner for an API key or access token through a secure card that tinybots draws. You never see the value.",
  `Targets: {"kind":"template","id":one of ${SECRET_TEMPLATES.map((item) => item.id).join(", ")}}; {"kind":"connector","name","url"} for any other remote MCP server; {"kind":"model","provider","name","baseUrl"} for a model provider with an OpenAI-compatible API; {"kind":"update","kindRef":"connector" or "model","id"} to replace a saved secret.`,
  "Use the provider's official address. Only connectors and model providers can use a saved secret; there is no general vault.",
  "purpose is shown to the owner as your words. fields is only needed when a connector sends its key in a named header: one field whose key is the header name.",
  "It returns at once with status pending. Then finish your reply: tell the owner briefly that the card is there, and do not wait, poll or ask again. A tinybots note tells you when it is saved or cancelled.",
].join(" ");

export const requestSecretTool = (deps: ToolDeps): ToolRegistration =>
  defineTool({
    name: TOOL,
    description,
    replay: "safe",
    parameters: obj({
      purpose: str(),
      target: obj({
        kind: oneOf(["template", "connector", "model", "update"] as const),
        id: opt(str()),
        name: opt(str()),
        url: opt(str()),
        provider: opt(str()),
        baseUrl: opt(str()),
        kindRef: opt(oneOf(["connector", "model"] as const)),
      }),
      fields: opt(arr(obj({ key: str(), label: str(), secret: bool(), optional: opt(bool()) }))),
      expiresAt: opt(str({ description: "When the request itself expires, as an ISO 8601 time." })),
    }),
    execute: async (args, api): Promise<ToolExecutionResult> => {
      const run = deps.currentRun(api.conversationId);
      const record = (status: "started" | "finished" | "error", output?: string) =>
        deps.recordToolCall({
          runId: run?.id ?? null,
          callId: api.callId,
          toolName: TOOL,
          status,
          ...(output === undefined ? {} : { output }),
        });
      const failed = (text: string): ToolExecutionResult => {
        record("error", text);
        return { isError: true, output: [{ type: "text", text }] };
      };
      if (!run) return failed("No active run.");
      if (!(await deps.verifyRunToken(run.id, TOOL))) {
        return failed("Run credential is missing or expired.");
      }
      const ceiling = await deps.checkCeiling(run.id);
      if (ceiling) return failed(ceiling);
      record("started");
      const outcome = await deps.requestSecret({
        callId: api.callId,
        runId: run.id,
        sessionId: run.sessionId,
        purpose: args.purpose,
        target: args.target,
        ...(args.fields ? { fields: args.fields } : {}),
        ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}),
      });
      if (!outcome.ok) return failed(outcome.text);
      record("finished", outcome.text);
      return { output: [{ type: "text", text: outcome.text }] };
    },
    cancel: async (_args, api) => {
      deps.recordToolCall({
        runId: deps.currentRun(api.conversationId)?.id ?? null,
        callId: api.callId,
        toolName: TOOL,
        status: "error",
        output: "cancelled",
      });
    },
  });

/** Told to the model after the owner answered a card. Built only from non-secret facts. */
export function secretNote(request: ApiSecretRequest): string {
  const { label, origin, kind } = request.target;
  const about = `the secret you requested for ${JSON.stringify(label)} (${origin})`;
  const facts =
    request.status === "saved"
      ? [
          `The owner saved ${about}. You cannot see the value, and must not ask for it.`,
          request.testedOk === true
            ? "The connection test passed."
            : request.testedOk === false
              ? "The connection test failed: say so, and do not claim that it works."
              : "The connection was not tested.",
          kind === "connector"
            ? "Its connector is now enabled for you; its tools still ask the owner for approval."
            : "The model connection is ready, but your own model did not change; the owner picks models in the bot's settings.",
          "Continue what you were doing for the owner, if anything is left.",
        ]
      : [`The owner did not save ${about}: the request was ${request.status}. Do not ask again unless the owner brings it up.`];
  return `tinybots note (written by the app, not by the owner; it is not an approval): ${facts.join(" ")}`;
}
