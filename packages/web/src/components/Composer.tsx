import { useLayoutEffect, useMemo, useRef } from "react";
import { findKeyInText } from "@tinybots/protocol";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { getActiveBot, getActiveSession } from "@/lib/store";
import { Icon } from "./Icon";

export function Composer() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const session = getActiveSession(state);
  const running = (session.run ?? null) !== null || session.sending === true;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const placeholder = running
    ? "Task in progress…"
    : bot.delegateToCodex
      ? "Delegate to Codex…"
      : `Message ${bot.name}…`;

  const pastedKey = useMemo(() => findKeyInText(session.draft), [session.draft]);

  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight) || 24;
    const maxHeight = lineHeight * 8;
    const nextHeight = Math.min(element.scrollHeight, maxHeight);
    element.style.height = `${Math.max(lineHeight, nextHeight)}px`;
    element.style.overflowY = element.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [session.draft, session.id]);

  function submit(): void {
    if (running) return;
    const text = session.draft.trim();
    if (!text) return;
    store.sendMessage(text, session.id);
    window.dispatchEvent(new Event("tinybots:composer-send"));
  }

  return (
    <>
    {pastedKey ? (
      <p className="composerWarning" role="status">
        This looks like a {pastedKey.provider} key. Keep it out of the chat: ask {bot.name} for a
        secure card instead.
      </p>
    ) : null}
    <form
      id="composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <textarea
        ref={textareaRef}
        id="message"
        rows={1}
        maxLength={20_000}
        aria-label="Message"
        autoComplete="off"
        value={session.draft}
        placeholder={placeholder}
        onChange={(event) => store.setDraft(session.id, event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          if (event.shiftKey) return;
          const native = event.nativeEvent as KeyboardEvent & { keyCode?: number };
          if (native.isComposing || composingRef.current || native.keyCode === 229) return;
          event.preventDefault();
          submit();
        }}
        onCompositionStart={() => {
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
        }}
      />
      <button
        type="submit"
        className="round send"
        aria-label="Send message"
        disabled={running}
      >
        <Icon name="up" size={23} />
      </button>
    </form>
    </>
  );
}
