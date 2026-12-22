import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PasskeyCeremonyTimeoutError,
  linkAbortSignals,
  runPasskeyCeremony,
} from "../src/lib/passkey-ceremony";

afterEach(() => {
  vi.useRealTimers();
});

describe("passkey ceremony deadline", () => {
  it("rejects and aborts the signal when navigator.credentials never settles", async () => {
    vi.useFakeTimers();
    let ceremonySignal: AbortSignal | undefined;
    const promise = runPasskeyCeremony((signal) => {
      ceremonySignal = signal;
      return new Promise<never>(() => undefined);
    }, 75_000);
    const outcome = promise.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(75_000);
    const error = await outcome;
    expect(error).toBeInstanceOf(PasskeyCeremonyTimeoutError);
    expect((error as Error).name).toBe("TimeoutError");
    expect((error as Error).message).toContain("75 seconds");
    expect(ceremonySignal?.aborted).toBe(true);
  });

  it("clears its timer when the browser returns a credential", async () => {
    vi.useFakeTimers();
    const value = await runPasskeyCeremony(async () => "credential", 75_000);
    expect(value).toBe("credential");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("forwards an abort from either linked signal", () => {
    const library = new AbortController();
    const deadline = new AbortController();
    const linked = linkAbortSignals(library.signal, deadline.signal);
    library.abort(new Error("old ceremony cancelled"));
    expect(linked.signal.aborted).toBe(true);
    expect((linked.signal.reason as Error).message).toBe("old ceremony cancelled");
    linked.dispose();

    const secondLibrary = new AbortController();
    const secondDeadline = new AbortController();
    const second = linkAbortSignals(secondLibrary.signal, secondDeadline.signal);
    secondDeadline.abort(new Error("timed out"));
    expect(second.signal.aborted).toBe(true);
    expect((second.signal.reason as Error).message).toBe("timed out");
    second.dispose();
  });
});
