import { Redis } from "ioredis";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export interface RateLimiter {
  check(key: string, nowMs?: number): RateLimitResult | Promise<RateLimitResult>;
  backend(): "redis" | "memory";
  close(): Promise<void>;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/** Simple in-memory per-key rate limiter (deterministic for tests). */
export class MemoryRateLimiter implements RateLimiter {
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

  backend(): "memory" {
    return "memory";
  }

  async close(): Promise<void> {}

  reset(): void {
    this.buckets.clear();
  }
}

export interface RedisRateLimiterOptions {
  host: string;
  port: number;
  password?: string;
  prefix: string;
}

/**
 * Redis-backed fixed-window limiter (atomic INCR + PEXPIRE via Lua).
 * Falls back to the in-memory limiter whenever Redis is not ready or errors.
 */
export class RedisRateLimiter implements RateLimiter {
  private redis: Redis;
  private ready = false;

  constructor(
    private windowMs: number,
    private max: number,
    private fallback: MemoryRateLimiter,
    opts: RedisRateLimiterOptions
  ) {
    this.redis = new Redis({
      host: opts.host,
      port: opts.port,
      password: opts.password,
      keyPrefix: opts.prefix,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      enableOfflineQueue: false,
      retryStrategy: (times) => Math.min(times * 1000, 10_000),
    });
    this.redis.on("ready", () => {
      if (!this.ready) console.log("[ratelimit] Redis đã kết nối");
      this.ready = true;
    });
    this.redis.on("error", (e) => {
      if (this.ready) console.warn("[ratelimit] Redis lỗi — tạm dùng bộ nhớ:", e.message);
      this.ready = false;
    });
    this.redis.on("end", () => {
      this.ready = false;
    });
    this.redis.connect().catch((e) => console.warn("[ratelimit] Không kết nối được Redis — dùng bộ nhớ:", (e as Error).message));
  }

  async check(key: string, nowMs: number = Date.now()): Promise<RateLimitResult> {
    if (this.ready) {
      try {
        const res = (await this.redis.eval(
          "local c = redis.call('INCR', KEYS[1]); if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end; return {c, redis.call('PTTL', KEYS[1])}",
          1,
          "rl:" + key,
          String(this.windowMs)
        )) as [number, number];
        const count = Number(res[0]);
        const ttl = Number(res[1]);
        if (count > this.max) {
          return { allowed: false, remaining: 0, retryAfterSec: Math.max(1, Math.ceil((ttl > 0 ? ttl : this.windowMs) / 1000)) };
        }
        return { allowed: true, remaining: Math.max(0, this.max - count), retryAfterSec: 0 };
      } catch (e) {
        console.warn("[ratelimit] Redis lỗi — dùng bộ nhớ:", (e as Error).message);
      }
    }
    return this.fallback.check(key, nowMs);
  }

  backend(): "redis" | "memory" {
    return this.ready ? "redis" : "memory";
  }

  async close(): Promise<void> {
    this.redis.disconnect();
  }
}

export const RATE_LIMIT_MESSAGE =
  "Bạn thao tác quá nhanh. Vui lòng chờ một lát rồi thử lại.";
