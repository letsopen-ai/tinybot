const SIGN_IN_WINDOW_MS = 60_000;
const SIGN_IN_MAX_ATTEMPTS = 30;

interface RateBucket {
  windowStart: number;
  count: number;
}

const rateBuckets = new Map<string, RateBucket>();

function clientKey(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) {
    return cfIp;
  }
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || "local";
}

/**
 * Shared per-client-IP limit for every signed-out sign-in attempt, including
 * setup codes, invites and passkeys.
 */
export function checkSignInRateLimit(
  request: Request,
  scope: string,
  now = Date.now(),
): { allowed: boolean; retryAfterSeconds: number } {
  const key = `${scope}:${clientKey(request)}`;
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= SIGN_IN_WINDOW_MS) {
    bucket = { windowStart: now, count: 0 };
    rateBuckets.set(key, bucket);
    if (rateBuckets.size > 2048) {
      for (const [bucketKey, value] of rateBuckets) {
        if (now - value.windowStart >= SIGN_IN_WINDOW_MS) {
          rateBuckets.delete(bucketKey);
        }
      }
    }
  }
  bucket.count += 1;
  if (bucket.count > SIGN_IN_MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((bucket.windowStart + SIGN_IN_WINDOW_MS - now) / 1000),
      ),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}
