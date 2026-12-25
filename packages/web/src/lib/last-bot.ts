/**
 * Remembers which character was last on screen, so the loading and sign-in
 * pages can show it before anything has been fetched. Only the avatar id is
 * stored, and anything unexpected falls back to Mint Deep.
 */
import {
  BOT_IDS,
  DEFAULT_BOT_ID,
  type BotActorId,
} from "../../../../crates/tinybots-node/ui/bot-actor.js";

const KEY = "tinybots.lastBotAvatar";

export function readLastBotId(): BotActorId {
  try {
    const stored = window.localStorage.getItem(KEY);
    return BOT_IDS.find((id) => id === stored) ?? DEFAULT_BOT_ID;
  } catch {
    return DEFAULT_BOT_ID;
  }
}

export function saveLastBotId(id: BotActorId): void {
  try {
    window.localStorage.setItem(KEY, id);
  } catch {
    // Storage can be blocked; the fallback character is shown instead.
  }
}
