export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/** Simple in-memory per-key rate limiter (deterministic for tests). */
export class MemoryRateLimiter {
  private buckets = new Map<string, Bucket>();

  constructor(
    private windowMs: number,
    private max: number
  ) {}

  check(key: string, nowMs: number = Date.now()): RateLimitResult {
    let bucket = this.buckets.get(key);
    if (!bucket || nowMs >= bucket.resetAt) {
      bucket = { count: 0, resetAt: nowMs + this.windowMs };
      this.buckets.set(key, bucket);
    }
    if (bucket.count >= this.max) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000)),
      };
    }
    bucket.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, this.max - bucket.count),
      retryAfterSec: 0,
    };
  }

  reset(): void {
    this.buckets.clear();
  }
}

export const RATE_LIMIT_MESSAGE =
  "Bạn thao tác quá nhanh. Vui lòng chờ một lát rồi thử lại.";
