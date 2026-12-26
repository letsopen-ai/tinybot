import { useSyncExternalStore } from "react";

let openPrompts = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function isPasskeyPromptOpen(): boolean {
  return openPrompts > 0;
}

export function subscribePasskeyPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tracks when a browser WebAuthn passkey prompt is actually open. */
export async function withPasskeyPrompt<T>(fn: () => Promise<T>): Promise<T> {
  openPrompts += 1;
  notify();
  try {
    return await fn();
  } finally {
    openPrompts = Math.max(0, openPrompts - 1);
    notify();
  }
}

/** True only while a real passkey prompt is open (not on free actions or silent window signing). */
export function usePasskeyPromptOpen(): boolean {
  return useSyncExternalStore(subscribePasskeyPrompt, isPasskeyPromptOpen, isPasskeyPromptOpen);
}
