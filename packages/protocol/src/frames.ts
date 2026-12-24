import { z } from "zod";

/**
 * The 10 thin-envelope frame types defined by design v7 §6.4.
 *
 * Explicitly excluded by design: settings mutation, local rule editing,
 * resume-from-pause, telemetry toggles, and package installation frames.
 *
 * Four frames add owner-started remote updates. `update` only says "update
 * now": it carries no address, key or package, so the app still installs only
 * from its built-in signed feed. A node sends `update_info` and `update_status`
 * only after the Hub has sent `hub_features`, so an older Hub (which closes the
 * socket on unknown frames) never sees them. Older apps ignore unknown frames.
 */
export const FRAME_TYPES = [
  "hello",
  "challenge",
  "auth",
  "status",
  "ping",
  "pong",
  "call",
  "result",
  "cancel",
  "revoked",
  "hub_features",
  "update",
  "update_info",
  "update_status",
] as const;

export type FrameType = (typeof FRAME_TYPES)[number];

export const NODE_TO_HUB_FRAME_TYPES = [
  "hello",
  "auth",
  "status",
  "ping",
  "pong",
  "result",
  "update_info",
  "update_status",
] as const;

export type NodeToHubFrameType = (typeof NODE_TO_HUB_FRAME_TYPES)[number];

export const HUB_TO_NODE_FRAME_TYPES = [
  "challenge",
  "ping",
  "pong",
  "call",
  "cancel",
  "revoked",
  "hub_features",
  "update",
] as const;

export type HubToNodeFrameType = (typeof HUB_TO_NODE_FRAME_TYPES)[number];

/** Request header on the node's WebSocket upgrade: comma-separated extras it accepts. */
export const NODE_CAPS_HEADER = "x-tinybots-node-caps";
export const NODE_CAP_BOT_AVATAR = "bot-avatar";

export const PLATFORMS = ["macos", "windows", "linux"] as const;
export type Platform = (typeof PLATFORMS)[number];
export const PlatformSchema = z.enum(PLATFORMS);

export const TOOL_KINDS = ["screen", "fs", "run", "agent"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];
export const ToolKindSchema = z.enum(TOOL_KINDS);

export const ORIGINS = ["chat", "routine"] as const;
export type Origin = (typeof ORIGINS)[number];
export const OriginSchema = z.enum(ORIGINS);

export const RESULT_STATUSES = [
  "ok",
  "rejected_local",
  "paused",
  "busy",
  "too_large",
  "cancelled",
  "timeout",
] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];
export const ResultStatusSchema = z.enum(RESULT_STATUSES);

const NonEmptyStringSchema = z.string().min(1);

export const JsonRpcIdSchema = z.union([z.string(), z.number().int()]);
export type JsonRpcId = z.infer<typeof JsonRpcIdSchema>;

export const McpToolDefinitionSchema = z.looseObject({
  name: NonEmptyStringSchema,
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()),
});
export type McpToolDefinition = z.infer<typeof McpToolDefinitionSchema>;

export const ToolDescriptorSchema = z.strictObject({
  def: McpToolDefinitionSchema,
  kind: ToolKindSchema,
  readonly: z.boolean(),
});
export type ToolDescriptor = z.infer<typeof ToolDescriptorSchema>;

export const McpToolsCallParamsSchema = z.looseObject({
  name: NonEmptyStringSchema,
  arguments: z.record(z.string(), z.unknown()).optional(),
});
export type McpToolsCallParams = z.infer<typeof McpToolsCallParamsSchema>;

export const McpToolsCallRequestSchema = z.looseObject({
  jsonrpc: z.literal("2.0"),
  id: JsonRpcIdSchema,
  method: z.literal("tools/call"),
  params: McpToolsCallParamsSchema,
});
export type McpToolsCallRequest = z.infer<typeof McpToolsCallRequestSchema>;

export const JsonRpcErrorSchema = z.looseObject({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});
export type JsonRpcError = z.infer<typeof JsonRpcErrorSchema>;

export const McpJsonRpcResponseSchema = z
  .looseObject({
    jsonrpc: z.literal("2.0"),
    id: JsonRpcIdSchema.nullable(),
    result: z.unknown().optional(),
    error: JsonRpcErrorSchema.optional(),
  })
  .refine((value) => (value.result !== undefined) !== (value.error !== undefined), {
    message: "JSON-RPC response must contain exactly one of 'result' or 'error'",
  });
export type McpJsonRpcResponse = z.infer<typeof McpJsonRpcResponseSchema>;

export const HelloFrameSchema = z.strictObject({
  t: z.literal("hello"),
  m: NonEmptyStringSchema,
  hub_id: NonEmptyStringSchema,
  platform: PlatformSchema,
  node_version: NonEmptyStringSchema,
});
export type HelloFrame = z.infer<typeof HelloFrameSchema>;

export const ChallengeFrameSchema = z.strictObject({
  t: z.literal("challenge"),
  nonce: NonEmptyStringSchema,
});
export type ChallengeFrame = z.infer<typeof ChallengeFrameSchema>;

export const AuthFrameSchema = z.strictObject({
  t: z.literal("auth"),
  sig: NonEmptyStringSchema,
});
export type AuthFrame = z.infer<typeof AuthFrameSchema>;

export const StatusFrameSchema = z.strictObject({
  t: z.literal("status"),
  m: NonEmptyStringSchema,
  paused: z.boolean(),
  tools_hash: NonEmptyStringSchema,
  tools: z.array(ToolDescriptorSchema),
});
export type StatusFrame = z.infer<typeof StatusFrameSchema>;

export const PingFrameSchema = z.strictObject({
  t: z.literal("ping"),
  ts: z.number().int().nonnegative().optional(),
});
export type PingFrame = z.infer<typeof PingFrameSchema>;

export const PongFrameSchema = z.strictObject({
  t: z.literal("pong"),
  ts: z.number().int().nonnegative().optional(),
});
export type PongFrame = z.infer<typeof PongFrameSchema>;

export const CallFrameSchema = z.strictObject({
  t: z.literal("call"),
  m: NonEmptyStringSchema,
  id: NonEmptyStringSchema,
  bot: NonEmptyStringSchema,
  bot_name: z.string().optional(),
  /**
   * The bot's character id (a theme colour, or "obsidian"). Older apps reject
   * unknown fields, so the Hub sends it only to a node that asked for it.
   */
  bot_avatar: z.string().max(64).optional(),
  origin: OriginSchema,
  deadline_ms: z.number().int().positive().optional(),
  mcp: McpToolsCallRequestSchema,
});
export type CallFrame = z.infer<typeof CallFrameSchema>;

export const ResultFrameSchema = z.strictObject({
  t: z.literal("result"),
  m: NonEmptyStringSchema,
  id: NonEmptyStringSchema,
  status: ResultStatusSchema,
  ms: z.number().int().nonnegative(),
  mcp: McpJsonRpcResponseSchema.optional(),
  error: z.string().optional(),
});
export type ResultFrame = z.infer<typeof ResultFrameSchema>;

export const CancelFrameSchema = z.strictObject({
  t: z.literal("cancel"),
  m: NonEmptyStringSchema,
  id: NonEmptyStringSchema,
});
export type CancelFrame = z.infer<typeof CancelFrameSchema>;

export const RevokedFrameSchema = z.strictObject({
  t: z.literal("revoked"),
  m: NonEmptyStringSchema,
});
export type RevokedFrame = z.infer<typeof RevokedFrameSchema>;

export const HubFeaturesFrameSchema = z.strictObject({
  t: z.literal("hub_features"),
  remote_update: z.boolean(),
});
export type HubFeaturesFrame = z.infer<typeof HubFeaturesFrameSchema>;

/** `version` is the newest release the Hub saw, never a request to downgrade. */
export const UpdateFrameSchema = z.strictObject({
  t: z.literal("update"),
  m: NonEmptyStringSchema,
  id: NonEmptyStringSchema,
  version: NonEmptyStringSchema.max(64).optional(),
});
export type UpdateFrame = z.infer<typeof UpdateFrameSchema>;

export const UPDATE_JOB_PHASES = [
  "waiting",
  "downloading",
  "installing",
  "restarting",
  "up_to_date",
  "failed",
] as const;
export type UpdateJobPhase = (typeof UPDATE_JOB_PHASES)[number];

export const MAX_UPDATE_ERROR_CHARS = 500;

export const UpdateJobSchema = z.strictObject({
  id: NonEmptyStringSchema,
  phase: z.enum(UPDATE_JOB_PHASES),
  version: NonEmptyStringSchema.max(64).optional(),
  progress: z.number().int().min(0).max(100).optional(),
  error: z.string().max(MAX_UPDATE_ERROR_CHARS).optional(),
});
export type UpdateJob = z.infer<typeof UpdateJobSchema>;

export const UPDATE_UNSUPPORTED_REASONS = ["deb", "unsupported_platform"] as const;
export type UpdateUnsupportedReason = (typeof UPDATE_UNSUPPORTED_REASONS)[number];

export const UpdateInfoFrameSchema = z.strictObject({
  t: z.literal("update_info"),
  m: NonEmptyStringSchema,
  /** Whether this install can apply an update the Hub asks for. */
  remote: z.boolean(),
  reason: z.enum(UPDATE_UNSUPPORTED_REASONS).optional(),
  /** Update feed platform key, for example `darwin-aarch64`. */
  target: NonEmptyStringSchema.max(64).optional(),
  /** The web-started update this app is running or last ran since it launched. */
  job: UpdateJobSchema.optional(),
});
export type UpdateInfoFrame = z.infer<typeof UpdateInfoFrameSchema>;

export const UpdateStatusFrameSchema = z.strictObject({
  t: z.literal("update_status"),
  m: NonEmptyStringSchema,
  job: UpdateJobSchema,
});
export type UpdateStatusFrame = z.infer<typeof UpdateStatusFrameSchema>;

export const FrameSchema = z.discriminatedUnion("t", [
  HelloFrameSchema,
  ChallengeFrameSchema,
  AuthFrameSchema,
  StatusFrameSchema,
  PingFrameSchema,
  PongFrameSchema,
  CallFrameSchema,
  ResultFrameSchema,
  CancelFrameSchema,
  RevokedFrameSchema,
  HubFeaturesFrameSchema,
  UpdateFrameSchema,
  UpdateInfoFrameSchema,
  UpdateStatusFrameSchema,
]);
export type Frame = z.infer<typeof FrameSchema>;

export const NodeToHubFrameSchema = z.discriminatedUnion("t", [
  HelloFrameSchema,
  AuthFrameSchema,
  StatusFrameSchema,
  PingFrameSchema,
  PongFrameSchema,
  ResultFrameSchema,
  UpdateInfoFrameSchema,
  UpdateStatusFrameSchema,
]);
export type NodeToHubFrame = z.infer<typeof NodeToHubFrameSchema>;

export const HubToNodeFrameSchema = z.discriminatedUnion("t", [
  ChallengeFrameSchema,
  PingFrameSchema,
  PongFrameSchema,
  CallFrameSchema,
  CancelFrameSchema,
  RevokedFrameSchema,
  HubFeaturesFrameSchema,
  UpdateFrameSchema,
]);
export type HubToNodeFrame = z.infer<typeof HubToNodeFrameSchema>;

export function parseFrame(input: unknown): Frame {
  return FrameSchema.parse(input);
}

export function safeParseFrame(input: unknown) {
  return FrameSchema.safeParse(input);
}

export function parseFrameJson(json: string): Frame {
  return FrameSchema.parse(JSON.parse(json));
}

export function serializeFrame(frame: Frame): string {
  return JSON.stringify(FrameSchema.parse(frame));
}

export function parseNodeToHubFrame(input: unknown): NodeToHubFrame {
  return NodeToHubFrameSchema.parse(input);
}

export function parseHubToNodeFrame(input: unknown): HubToNodeFrame {
  return HubToNodeFrameSchema.parse(input);
}

const NODE_TO_HUB_SET = new Set<string>(NODE_TO_HUB_FRAME_TYPES);
const HUB_TO_NODE_SET = new Set<string>(HUB_TO_NODE_FRAME_TYPES);

export function isNodeToHubFrame(frame: Frame): frame is NodeToHubFrame {
  return NODE_TO_HUB_SET.has(frame.t);
}

export function isHubToNodeFrame(frame: Frame): frame is HubToNodeFrame {
  return HUB_TO_NODE_SET.has(frame.t);
}
