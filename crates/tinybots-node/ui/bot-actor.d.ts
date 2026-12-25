export type BotActorId = "mint-deep" | "obsidian" | "citron" | "apricot" | "honey" | "blossom";
export type BotActorMode = "idle" | "working";

export interface BotAnimation {
  idle: {
    bootLeft: string;
    bootRight: string;
    upperOpen: string;
    upperBlink: string;
    upperGlance: string;
    ankleOriginY: string;
    leftPivot: string;
    rightPivot: string;
  };
  working: { animWebp: string; staticWebp: string; soleOriginY: string };
}

export const BOT_IDS: readonly BotActorId[];
export const DEFAULT_BOT_ID: BotActorId;
export const BOT_ANIM_MANIFEST: Record<BotActorId, BotAnimation>;
export function botAnimation(botId: string): BotAnimation;
export function buildBotActor(
  doc: Document,
  options: { botId: string; mode?: BotActorMode; base?: string },
): HTMLSpanElement;
