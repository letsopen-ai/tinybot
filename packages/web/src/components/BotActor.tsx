import { useLayoutEffect, useRef } from "react";
import {
  MAX_STILL_SIZE,
  botAnimation,
  buildBotActor,
  type BotActorId,
  type BotActorMode,
} from "../../../../crates/tinybots-node/ui/bot-actor.js";
import "../../../../crates/tinybots-node/ui/bot-actor.css";
import { cn } from "@/lib/utils";

/** Whether this bot has a character pack to show at this size. */
export function hasBotActor(botId: BotActorId, size: number): boolean {
  return size > MAX_STILL_SIZE && botAnimation(botId) !== null;
}

/**
 * The animated character, shared with the desktop window. Callers check
 * `hasBotActor` first and keep their still art otherwise.
 */
export function BotActor({
  botId,
  mode,
  size,
  className,
}: {
  botId: BotActorId;
  mode: BotActorMode;
  size: number;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    ref.current?.replaceChildren(buildBotActor(document, { botId, mode, base: "/assets/bots/" }));
  }, [botId, mode]);
  return <span ref={ref} className={cn("botActorHost", className)} style={{ width: size, height: size }} />;
}
