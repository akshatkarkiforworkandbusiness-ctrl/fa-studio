import test from 'node:test';
import assert from 'node:assert/strict';

import { clientIp, createRateLimiter, type RateLimitStore } from '../rate-limit';

/**
 * A store with the fixed-window rule, standing in for Postgres so the
 * tests can hand the same storage to two limiters — two serverless
 * instances connected to one database.
 */
class FakeStore implements RateLimitStore {
  private buckets = new Map<string, { count: number; resetAt: number }>();

  async hit(key: string, windowMs: number, now: number) {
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

function reqWith(headers: Record<string, string>): Request {
  return new Request('http://localhost/api/auth/login', { headers });
}

test('F-17: two instances sharing one store enforce a combined quota', async () => {
  const store = new FakeStore();
  // Each "instance" has its own limiter — the Map would have been two
  // independent quotas — but both are backed by the same shared store.
  const instanceA = createRateLimiter(store);
  const instanceB = createRateLimiter(store);

  const results = [];
  for (let i = 0; i < 5; i++) {
    const attempt = i % 2 === 0 ? instanceA : instanceB;
    results.push(await attempt('login:ip:203.0.113.7', 5, 60_000));
  }
  assert.ok(results.every(r => r.ok), 'the first five attempts pass');

  const sixth = await instanceA('login:ip:203.0.113.7', 5, 60_000);
  assert.equal(sixth.ok, false, 'the sixth attempt is refused across instances');
  assert.ok(sixth.retryAfterSec >= 1, 'the refusal carries a retry delay');
});

test('F-17: separate stores each grant their own quota — why the store must be shared', async () => {
  const a = createRateLimiter(new FakeStore());
  const b = createRateLimiter(new FakeStore());

  for (let i = 0; i < 5; i++) {
    assert.ok((await a('login:ip:203.0.113.7', 5, 60_000)).ok);
  }
  // The same key against a different store starts from zero: this is the
  // hole the shared store closes.
  assert.ok((await b('login:ip:203.0.113.7', 5, 60_000)).ok);
  assert.equal((await a('login:ip:203.0.113.7', 5, 60_000)).ok, false);
});

test('F-17: a spoofed forwarded chain cannot rotate the caller out of their bucket', async () => {
  const limiter = createRateLimiter(new FakeStore());

  // The client writes fake hops at the front of the chain; the bucket
  // keys on the last entry — the one the nearest proxy added — so all
  // three requests are the same caller.
  const first = await limiter(`login:ip:${clientIp(reqWith({ 'x-forwarded-for': '198.51.100.9, 203.0.113.7' }))}`, 3, 60_000);
  const second = await limiter(`login:ip:${clientIp(reqWith({ 'x-forwarded-for': '192.0.2.44, 203.0.113.7' }))}`, 3, 60_000);
  const third = await limiter(`login:ip:${clientIp(reqWith({ 'x-forwarded-for': '198.51.100.9, 203.0.113.7' }))}`, 3, 60_000);
  assert.ok(first.ok && second.ok && third.ok, 'three attempts, one bucket');
  assert.equal(
    await limiter(`login:ip:${clientIp(reqWith({ 'x-forwarded-for': '8.8.8.8, 203.0.113.7' }))}`, 3, 60_000).then(r => r.ok),
    false,
    'the fourth attempt is refused — rotation gained nothing'
  );

  // The platform's own single-value header wins when present, and with
  // no trusted header at all the key is a fixed sentinel rather than a
  // value the client chose.
  assert.equal(clientIp(reqWith({ 'x-real-ip': '203.0.113.7' })), '203.0.113.7');
  assert.equal(clientIp(reqWith({ 'x-forwarded-for': '  ' })), 'unknown');
  assert.equal(clientIp(reqWith({})), 'unknown');
});

test('F-17: an expired window starts the count over', async () => {
  const limiter = createRateLimiter(new FakeStore());

  assert.ok((await limiter('login:email:student@example.com', 1, 20)).ok);
  assert.equal(
    (await limiter('login:email:student@example.com', 1, 20)).ok,
    false,
    'the second attempt inside the window is refused'
  );

  await new Promise(r => setTimeout(r, 40));
  assert.ok(
    (await limiter('login:email:student@example.com', 1, 20)).ok,
    'the next window allows again'
  );
});
