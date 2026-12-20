/**
 * Brand lockups for tinybots: the Obsidian Black app icon plus the
 * all-lowercase wordmark where "bots" carries the brand colour.
 */
import { cn } from "@/lib/utils";

export function BrandMark({ size = 51, className }: { size?: number; className?: string }) {
  return (
    <img
      src="/assets/app-icon.png"
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      decoding="async"
      className={cn("brandMark", className)}
    />
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("wordmark", className)}>
      <span className="wordmarkTiny">tiny</span>
      <span className="wordmarkBots">bots</span>
    </span>
  );
}

export function Identity({ size = 51 }: { size?: number }) {
  return (
    <div className="identity">
      <BrandMark size={size} />
      <div>
        <Wordmark className="word" />
        <small>Your bots. Your machines.</small>
      </div>
    </div>
  );
}
