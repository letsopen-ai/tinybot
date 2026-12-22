/**
 * The server asks the browser to finish a WebAuthn ceremony within 60 seconds.
 * Android Chrome can leave navigator.credentials.get() pending without ever
 * showing a system prompt (for example when no eligible passkey is available
 * for the site), and the WebAuthn timeout is not always enforced by the
 * browser. Keep a client-side deadline a little after the server's so the
 * waiting UI always recovers and the user can retry.
 */
export const PASSKEY_CEREMONY_TIMEOUT_MS = 75_000;

export class PasskeyCeremonyTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(
      `The passkey request timed out after ${Math.round(timeoutMs / 1000)} seconds without a response.`,
    );
    this.name = "TimeoutError";
  }
}

/**
 * Run one WebAuthn ceremony with a deadline and a signal the caller can pass
 * to navigator.credentials.get()/create(). The timeout rejects even if the
 * browser ignores the abort signal and leaves the original promise pending.
 */
export async function runPasskeyCeremony<T>(
  start: (signal: AbortSignal) => Promise<T>,
  timeoutMs = PASSKEY_CEREMONY_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new PasskeyCeremonyTimeoutError(timeoutMs);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([start(controller.signal), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Combine the library's own abort signal (used to cancel an older ceremony)
 * with our ceremony deadline signal.
 */
export function linkAbortSignals(
  first: AbortSignal | null | undefined,
  second: AbortSignal,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const removers: Array<() => void> = [];
  const abortFrom = (source: AbortSignal) => {
    if (!controller.signal.aborted) controller.abort(source.reason);
  };
  const watch = (source: AbortSignal | null | undefined) => {
    if (!source) return;
    if (source.aborted) {
      abortFrom(source);
      return;
    }
    const handler = () => abortFrom(source);
    source.addEventListener("abort", handler, { once: true });
    removers.push(() => source.removeEventListener("abort", handler));
  };
  watch(first);
  watch(second);
  return {
    signal: controller.signal,
    dispose: () => {
      for (const remove of removers) remove();
    },
  };
}
