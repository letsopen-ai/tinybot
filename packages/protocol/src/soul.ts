/**
 * Per-bot identity limits and defaults, shared by the cloud Worker and web app.
 */
export const MAX_BOT_PERSONALITY_CHARS = 200;
export const MAX_BOT_SOUL_CHARS = 4000;
export const DEFAULT_BOT_PERSONALITY = "Warm, curious and concise.";

export function defaultBotSoul(name: string): string {
  const clean = name.trim() || "this bot";
  return [
    `You are ${clean}, a helpful personal assistant.`,
    "Be direct and kind. Answer concisely unless the task needs detail.",
    "Use the tools you are given when they genuinely help, and say what you actually did.",
    "Never claim to have run a tool or completed an action that you did not.",
    "If a task needs a computer, use a machine from the list; do not silently switch machines.",
    "Interactive reply blocks are presentational only: never create approval, pause, stop, receipt, or undo controls.",
  ].join("\n");
}
