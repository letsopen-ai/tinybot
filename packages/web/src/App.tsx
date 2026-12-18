import { type CSSProperties, useState } from "react";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { FRAME_TYPES } from "@tinybot/protocol";
import { Button } from "@/components/ui/button";
import { SAMPLE_REPLY_SPEC, tinybotReplyRegistry } from "@/lib/json-render";
import { BOT_THEMES, type BotThemeToken } from "@/lib/theme";

function TinyBotMark() {
  return (
    <svg viewBox="0 0 56 56" aria-hidden="true" className="h-14 w-14 shrink-0">
      <rect width="56" height="56" rx="17" fill="var(--accent)" />
      <path d="M16 11v21" stroke="var(--ink)" strokeWidth="6.4" strokeLinecap="round" />
      <circle cx="28.5" cy="32" r="15.7" fill="var(--ink)" />
      <circle cx="28.5" cy="32" r="9.8" fill="var(--paper)" />
      <circle cx="28.5" cy="32" r="4.6" fill="var(--accent)" />
    </svg>
  );
}

export function App() {
  const [activeTheme, setActiveTheme] = useState<BotThemeToken>(BOT_THEMES[0]!);

  const themeStyle = {
    "--accent": activeTheme.hex,
  } as CSSProperties;

  return (
    <div
      style={themeStyle}
      className="flex min-h-dvh items-center justify-center bg-[var(--frost)] p-6 text-[var(--ink)]"
    >
      <main className="w-full max-w-xl rounded-[32px] border border-[var(--line)] bg-[var(--paper)] p-8 shadow-xs">
        <header className="flex items-center gap-4">
          <TinyBotMark />
          <div>
            <h1 className="text-3xl font-semibold tracking-tight text-[var(--tiny-grey)]">
              tiny<strong className="font-extrabold text-[var(--ink)]">Bot</strong>
            </h1>
            <p className="mt-0.5 text-sm font-medium text-[var(--tiny-grey)]">
              Your agent. Your machine.
            </p>
          </div>
        </header>

        <section className="mt-8 space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
            <span className="rounded-full bg-[var(--tint)] px-3 py-1 text-[var(--ink)]">
              Card Studio
            </span>
            <span className="rounded-full bg-[var(--frost)] px-3 py-1 text-[var(--tiny-grey)]">
              shadcn/ui + React Aria
            </span>
            <span className="rounded-full bg-[var(--frost)] px-3 py-1 text-[var(--tiny-grey)]">
              Protocol: {FRAME_TYPES.length} frames
            </span>
          </div>

          <JSONUIProvider registry={tinybotReplyRegistry}>
            <Renderer spec={SAMPLE_REPLY_SPEC} registry={tinybotReplyRegistry} />
          </JSONUIProvider>
        </section>

        <section className="mt-8 border-t border-[var(--line)] pt-6">
          <p className="text-xs font-bold uppercase tracking-wider text-[var(--tiny-grey)]">
            Bot Theme Colour
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {BOT_THEMES.map((theme) => {
              const selected = theme.id === activeTheme.id;
              return (
                <Button
                  key={theme.id}
                  variant={selected ? "solid" : "surface"}
                  size="sm"
                  onPress={() => setActiveTheme(theme)}
                  aria-pressed={selected}
                >
                  <span
                    className="h-3 w-3 rounded-full border border-black/15"
                    style={{ backgroundColor: theme.hex }}
                  />
                  {theme.label}
                </Button>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}

export default App;
