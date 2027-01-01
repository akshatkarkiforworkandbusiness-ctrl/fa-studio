/**
 * Fixed-window rate limiting over a shared store (F-17).
 *
 * The limiter used to count in a module-level Map: correct for a single
 * Node process, but every serverless instance behind a load balancer
 * handed an attacker one fresh quota each. Counts now live behind a
 * store interface — the Postgres implementation is a single atomic
 * upsert, so every instance reads and writes the same bucket — and the
 * in-process store remains for environments with no database to share.
 *
 * The call sites keep the same shape: `await rateLimit(key, limit,
 * windowMs)` returning the same `RateLimitResult`.
 */
import { prisma } from './prisma';

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the caller may retry. 0 when allowed. */
  retryAfterSec: number;
  remaining: number;
}

/** One bucket after a hit: what the window holds so far, and when it ends. */
interface BucketState {
  count: number;
  resetAt: number;
}

/**
 * Where counts live. `hit` must be atomic across callers: two instances
 * racing on the same key have to end up with two counted attempts, not
 * one overwritten write.
 */
export interface RateLimitStore {
  hit(key: string, windowMs: number, now: number): Promise<BucketState>;
}

const MAX_TRACKED_KEYS = 10_000;

/** Per-process buckets — the fallback where there is no database to share. */
class MemoryStore implements RateLimitStore {
  private buckets = new Map<string, BucketState>();

  async hit(key: string, windowMs: number, now: number): Promise<BucketState> {
    // Opportunistic prune so a long-lived process cannot grow unbounded.
    if (this.buckets.size > MAX_TRACKED_KEYS) {
      for (const [k, b] of this.buckets) {
        if (b.resetAt <= now) this.buckets.delete(k);
      }
      // Still over the cap? Drop oldest-inserted entries.
      while (this.buckets.size > MAX_TRACKED_KEYS) {
        const oldest = this.buckets.keys().next().value;
        if (oldest === undefined) break;
        this.buckets.delete(oldest);
      }
    }

    const bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      const fresh = { count: 1, resetAt: now + windowMs };
      this.buckets.set(key, fresh);
      return fresh;
    }
    bucket.count += 1;
    return bucket;
  }
}

/**
 * Shared buckets in Postgres: one row per key, one statement, atomic for
 * every instance connected to the same database — the quota an attacker
 * cannot multiply by spreading requests across instances.
 */
class PostgresStore implements RateLimitStore {
  async hit(key: string, windowMs: number, now: number): Promise<BucketState> {
    const started = new Date(now);
    const expires = new Date(now + windowMs);
    const rows = await prisma.$queryRaw<
      Array<{ count: number; resetAt: Date }>
    >`
      INSERT INTO "RateLimitBucket" ("key", "count", "resetAt")
      VALUES (${key}, 1, ${expires})
      ON CONFLICT ("key") DO UPDATE SET
        "count" = CASE
          WHEN "RateLimitBucket"."resetAt" <= ${started} THEN 1
          ELSE "RateLimitBucket"."count" + 1
        END,
        "resetAt" = CASE
          WHEN "RateLimitBucket"."resetAt" <= ${started} THEN ${expires}
          ELSE "RateLimitBucket"."resetAt"
        END
      RETURNING "count", "resetAt"
    `;
    const row = rows[0];
    // Windows that have expired are dead weight; sweep them occasionally
    // rather than paying a delete on every hit.
    if (Math.random() < 0.01) {
      void prisma
        .$executeRaw`DELETE FROM "RateLimitBucket" WHERE "resetAt" <= ${started}`
        .catch(() => undefined);
    }
    return { count: row.count, resetAt: row.resetAt.getTime() };
  }
}

function defaultStore(): RateLimitStore {
  // A database means a shared store: production, CI and local dev all run
  // with one, and every instance of the app reaches the same rows.
  // Without one (unit tests) the in-process store keeps the single
  // running process honest.
  return process.env.DATABASE_URL ? new PostgresStore() : new MemoryStore();
}

/** One hit judged against the limit — the same rule for every store. */
function evaluate(state: BucketState, limit: number, now: number): RateLimitResult {
  if (state.count > limit) {
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil((state.resetAt - now) / 1000)),
      remaining: 0
    };
  }
  return { ok: true, retryAfterSec: 0, remaining: limit - state.count };
}

/**
 * A limiter bound to a store. Exported so tests can stand two
 * "instances" up against one shared store — the deployment the audit
 * asked about — and prove the quota is combined, not per process.
 */
export function createRateLimiter(store: RateLimitStore) {
  return async (key: string, limit: number, windowMs: number): Promise<RateLimitResult> => {
    const now = Date.now();
    const state = await store.hit(key, windowMs, now);
    return evaluate(state, limit, now);
  };
}

const limiter = createRateLimiter(defaultStore());

export async function rateLimit(
  key: string,
  limit: number,
  windowMs: number
): Promise<RateLimitResult> {
  return limiter(key, limit, windowMs);
}

/**
 * The caller's address for bucketing (F-17).
 *
 * `x-forwarded-for` is a chain: every proxy that handled the request
 * appends the address it saw. A client can put anything it likes at the
 * front of that chain, so the first value is the caller's own claim —
 * rotating it would hand them a fresh bucket per request. The value to
 * trust is the one added by the nearest proxy in front of us (the
 * platform edge), i.e. the last entry; `x-real-ip`, where the platform
 * sets it, is a single already-trusted value and is read first.
 */
export function clientIp(req: Request): string {
  const real = req.headers.get('x-real-ip')?.trim();
  if (real) return real;

  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) {
    const hops = fwd
      .split(',')
      .map(h => h.trim())
      .filter(Boolean);
    if (hops.length > 0) return hops[hops.length - 1];
  }
  return 'unknown';
}

/** Build a rate-limit response, including a Retry-After header. */
export function rateLimitResponse(retryAfterSec: number): Response {
  return new Response(
    JSON.stringify({
      error: `Too many attempts. Please wait ${retryAfterSec} second${retryAfterSec === 1 ? '' : 's'} and try again.`
    }),
    {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Retry-After': String(retryAfterSec)
      }
    }
  );
}
