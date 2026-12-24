import { compareVersions } from "@tinybots/protocol";

/** The same manifest the desktop apps update from. */
export const DEFAULT_UPDATE_FEED_URL =
  "https://github.com/letsopen-ai/tinybots/releases/latest/download/latest.json";

export const RELEASE_FRESH_MS = 30 * 60 * 1000;
export const RELEASE_RETRY_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4_000;
const MAX_FEED_BYTES = 256 * 1024;
const STORAGE_KEY = "release_feed";

export interface Release {
  version: string;
  /** Platform keys the release can update, for example `darwin-aarch64`. */
  targets: string[];
}

interface CachedFeed {
  url: string;
  release: Release | null;
  fetchedAt: number | null;
  attemptedAt: number;
}

export type FeedFetcher = (url: string, init: RequestInit) => Promise<Response>;

export function parseReleaseFeed(body: unknown): Release | null {
  if (!body || typeof body !== "object") return null;
  const { version, platforms } = body as { version?: unknown; platforms?: unknown };
  if (typeof version !== "string" || version.length > 64) return null;
  if (compareVersions(version, version) === null) return null;
  if (!platforms || typeof platforms !== "object" || Array.isArray(platforms)) return null;
  return { version: version.replace(/^v/, ""), targets: Object.keys(platforms).slice(0, 32) };
}

/**
 * The newest published release, cached in Durable Object storage. Browsers never
 * call the release host: the Hub refreshes at most every 30 minutes (5 after a
 * failure) and keeps serving the last answer while it cannot reach the host.
 */
export class ReleaseFeed {
  private inFlight: Promise<Release | null> | null = null;
  private last: Release | null = null;
  /** Replaced by tests. */
  fetcher: FeedFetcher = (url, init) => fetch(url, init);

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly url: () => string | null,
    private readonly now: () => number,
    private readonly background: (task: Promise<unknown>) => void,
  ) {}

  /** Read the stored answer so `peek` works after a restart or hibernation. */
  async load(): Promise<void> {
    const cached = await this.storage.get<CachedFeed>(STORAGE_KEY);
    this.last = cached && cached.url === this.url() ? cached.release : null;
  }

  /** The last known release, without any network or storage access. */
  peek(): Release | null {
    return this.url() ? this.last : null;
  }

  async current(): Promise<Release | null> {
    const url = this.url();
    if (!url) return null;
    const cached = await this.storage.get<CachedFeed>(STORAGE_KEY);
    const usable = cached?.url === url ? cached : undefined;
    const now = this.now();
    if (usable) {
      const fresh = usable.fetchedAt !== null && now - usable.fetchedAt < RELEASE_FRESH_MS;
      if (fresh || now - usable.attemptedAt < RELEASE_RETRY_MS) return usable.release;
    }
    const refresh = this.refresh(url, usable);
    if (usable?.release) {
      this.background(refresh);
      return usable.release;
    }
    return refresh;
  }

  private refresh(url: string, cached: CachedFeed | undefined): Promise<Release | null> {
    this.inFlight ??= this.fetchRelease(url)
      .then(async (release) => {
        const next: CachedFeed = {
          url,
          release: release ?? cached?.release ?? null,
          fetchedAt: release ? this.now() : (cached?.fetchedAt ?? null),
          attemptedAt: this.now(),
        };
        await this.storage.put(STORAGE_KEY, next);
        this.last = next.release;
        return next.release;
      })
      .finally(() => {
        this.inFlight = null;
      });
    return this.inFlight;
  }

  private async fetchRelease(url: string): Promise<Release | null> {
    try {
      const response = await this.fetcher(url, {
        headers: { accept: "application/json", "user-agent": "tinybots-hub" },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const text = await response.text();
      if (text.length > MAX_FEED_BYTES) return null;
      return parseReleaseFeed(JSON.parse(text));
    } catch {
      return null;
    }
  }
}
