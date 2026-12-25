import { useLayoutEffect, useMemo, useRef } from "react";
import { findKeyInText } from "@tinybots/protocol";
import { useAppState, useAppStore } from "@/lib/AppContext";
import { getActiveBot, getActiveSession } from "@/lib/store";
import { Icon } from "./Icon";

/** The message box, shared by a chat and the Deck. */
export function ComposerBox({
  botName,
  label = "Message",
  placeholder,
  value,
  disabled = false,
  onChange,
  onSubmit,
}: {
  botName: string;
  label?: string;
  placeholder: string;
  value: string;
  /** Blocks sending. Typing stays possible. */
  disabled?: boolean;
  onChange: (text: string) => void;
  onSubmit: (text: string) => void;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const pastedKey = useMemo(() => findKeyInText(value), [value]);

  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight) || 24;
    const maxHeight = lineHeight * 8;
    const nextHeight = Math.min(element.scrollHeight, maxHeight);
    element.style.height = `${Math.max(lineHeight, nextHeight)}px`;
    element.style.overflowY = element.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [value]);

  function submit(): void {
    if (disabled) return;
    const text = value.trim();
    if (text) onSubmit(text);
  }

  return (
    <>
      {pastedKey ? (
        <p className="composerWarning" role="status">
          This looks like a {pastedKey.provider} key. Keep it out of the chat: ask {botName} for a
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
          aria-label={label}
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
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
          disabled={disabled}
        >
          <Icon name="up" size={23} />
        </button>
      </form>
    </>
  );
}

export function Composer() {
  const state = useAppState();
  const store = useAppStore();
  const bot = getActiveBot(state);
  const session = getActiveSession(state);
  const running = (session.run ?? null) !== null || session.sending === true;

  return (
    <ComposerBox
      botName={bot.name}
      placeholder={
        running
          ? "Task in progress…"
          : bot.delegateToCodex
            ? "Delegate to Codex…"
            : `Message ${bot.name}…`
      }
      value={session.draft}
      disabled={running}
      onChange={(text) => store.setDraft(session.id, text)}
      onSubmit={(text) => {
        store.sendMessage(text, session.id);
        window.dispatchEvent(new Event("tinybots:composer-send"));
      }}
    />
  );
}
