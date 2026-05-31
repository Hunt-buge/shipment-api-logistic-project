/**
 * Sorted-set sliding-window rate limiter.
 *
 * Each window is a Redis sorted set keyed by `key`. Members are unique
 * strings scored by ms-epoch insertion time. A single Lua script does
 * the prune + count + conditional add atomically so two near-simultaneous
 * requests cannot both pass at the boundary.
 *
 * On any Redis failure the helper re-throws as Error('rate_limit_unavailable').
 * Callers map this to a 503 `auth.temporarily_unavailable` response
 * with no Retry-After. There is no rate-limit bypass on Redis outage.
 */

const crypto = require('crypto');
const { getRedisClient } = require('../../config/redis');

const RATE_LIMIT_UNAVAILABLE = 'rate_limit_unavailable';

// Shared Lua: compute ms until the oldest in-window member ages out.
// Both scripts declare `key`, `windowMs`, and `now` before splicing this
// in, so the snippet only owns `retryAfterMs`.
const RETRY_AFTER_MS_SNIPPET = `
  local retryAfterMs = 0
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  if oldest[2] then
    retryAfterMs = math.max(0, (tonumber(oldest[2]) + windowMs) - now)
  end
`;

// KEYS[1]    = window key
// ARGV[1]    = now (ms)
// ARGV[2]    = windowMs
// ARGV[3]    = limit
// ARGV[4]    = candidate member (only used when allowed)
//
// Returns:
//   { 1 (allowed), count, retryAfterMs }   — caller computes seconds
//   { 0 (denied),  count, retryAfterMs }
const SLIDING_WINDOW_SCRIPT = `
local key       = KEYS[1]
local now       = tonumber(ARGV[1])
local windowMs  = tonumber(ARGV[2])
local limit     = tonumber(ARGV[3])
local member    = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, 0, now - windowMs)
local count = tonumber(redis.call('ZCARD', key))

if count >= limit then
${RETRY_AFTER_MS_SNIPPET}
  return {0, count, retryAfterMs}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, windowMs)
return {1, count + 1, 0}
`;

// KEYS[1]    = window key
// ARGV[1]    = now (ms)
// ARGV[2]    = windowMs
// ARGV[3]    = limit
//
// Read-only inspection: prunes expired entries and reports whether the
// window is currently blocked, without adding a member or consuming
// budget. Used for preflight checks where a denied request must not burn
// the caller's budget.
//
// Returns:
//   { 1 (blocked), count, retryAfterMs }
//   { 0 (open),    count, 0 }
const SLIDING_WINDOW_PEEK_SCRIPT = `
local key       = KEYS[1]
local now       = tonumber(ARGV[1])
local windowMs  = tonumber(ARGV[2])
local limit     = tonumber(ARGV[3])

redis.call('ZREMRANGEBYSCORE', key, 0, now - windowMs)
local count = tonumber(redis.call('ZCARD', key))

if count >= limit then
${RETRY_AFTER_MS_SNIPPET}
  return {1, count, retryAfterMs}
end

return {0, count, 0}
`;

function generateMember(now) {
    return `${now}:${crypto.randomUUID()}`;
}

function msToSeconds(ms) {
    return Math.max(0, Math.ceil(Number(ms) / 1000));
}

async function consumeSlidingWindow({ key, windowMs, limit, now = Date.now() }) {
    if (typeof key !== 'string' || key.length === 0) {
        throw new Error('rateLimit.consumeSlidingWindow: key required');
    }
    if (!Number.isFinite(windowMs) || windowMs <= 0) {
        throw new Error('rateLimit.consumeSlidingWindow: windowMs must be a positive number');
    }
    if (!Number.isFinite(limit) || limit <= 0) {
        throw new Error('rateLimit.consumeSlidingWindow: limit must be a positive number');
    }

    const member = generateMember(now);
    const client = getRedisClient();

    let result;
    try {
        result = await client.eval(
            SLIDING_WINDOW_SCRIPT,
            1,
            key,
            String(now),
            String(windowMs),
            String(limit),
            member
        );
    } catch (err) {
        throw new Error(RATE_LIMIT_UNAVAILABLE);
    }

    const allowedFlag = Number(result[0]);
    const count = Number(result[1]);
    const retryAfterMs = Number(result[2]);

    return {
        allowed: allowedFlag === 1,
        count,
        retryAfterSeconds: msToSeconds(retryAfterMs),
        member: allowedFlag === 1 ? member : null,
    };
}

async function peekSlidingWindow({ key, windowMs, limit, now = Date.now() }) {
    if (typeof key !== 'string' || key.length === 0) {
        throw new Error('rateLimit.peekSlidingWindow: key required');
    }
    if (!Number.isFinite(windowMs) || windowMs <= 0) {
        throw new Error('rateLimit.peekSlidingWindow: windowMs must be a positive number');
    }
    if (!Number.isFinite(limit) || limit <= 0) {
        throw new Error('rateLimit.peekSlidingWindow: limit must be a positive number');
    }

    const client = getRedisClient();

    let result;
    try {
        result = await client.eval(
            SLIDING_WINDOW_PEEK_SCRIPT,
            1,
            key,
            String(now),
            String(windowMs),
            String(limit)
        );
    } catch (err) {
        throw new Error(RATE_LIMIT_UNAVAILABLE);
    }

    const blockedFlag = Number(result[0]);
    const count = Number(result[1]);
    const retryAfterMs = Number(result[2]);

    return {
        blocked: blockedFlag === 1,
        count,
        retryAfterSeconds: msToSeconds(retryAfterMs),
    };
}

async function refundSlidingWindow({ key, member }) {
    if (typeof key !== 'string' || key.length === 0) {
        throw new Error('rateLimit.refundSlidingWindow: key required');
    }
    if (typeof member !== 'string' || member.length === 0) {
        return;
    }

    const client = getRedisClient();
    try {
        await client.zrem(key, member);
    } catch (err) {
        throw new Error(RATE_LIMIT_UNAVAILABLE);
    }
}

async function getLockTtlSeconds(key) {
    if (typeof key !== 'string' || key.length === 0) {
        throw new Error('rateLimit.getLockTtlSeconds: key required');
    }
    const client = getRedisClient();
    try {
        const ttlMs = await client.pttl(key);
        if (ttlMs === -2) {
            return 0;
        }
        if (ttlMs === -1) {
            return 0;
        }
        return msToSeconds(ttlMs);
    } catch (err) {
        throw new Error(RATE_LIMIT_UNAVAILABLE);
    }
}

// Atomically claim a single-holder flag with a fixed TTL. The `SET key 1
// EX ttl NX` is one round trip, so under concurrent callers exactly one
// acquires the flag and the rest are told how long the holder's TTL has
// left. This is the gate primitive for fixed cooldowns and lockouts where
// a read-then-write check would race.
//
// Returns { acquired: true, retryAfterSeconds: 0 } for the winner, or
// { acquired: false, retryAfterSeconds: <remaining ttl> } for the rest.
async function acquireExpiringFlag({ key, ttlSeconds }) {
    if (typeof key !== 'string' || key.length === 0) {
        throw new Error('rateLimit.acquireExpiringFlag: key required');
    }
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
        throw new Error('rateLimit.acquireExpiringFlag: ttlSeconds must be a positive number');
    }
    const client = getRedisClient();
    try {
        const setResult = await client.set(key, '1', 'EX', Math.ceil(ttlSeconds), 'NX');
        if (setResult) {
            return { acquired: true, retryAfterSeconds: 0 };
        }
        // Another caller already holds the flag. Report its remaining TTL
        // so the caller can surface an accurate wait. The read is only
        // informational; the NX above is what serializes the winner.
        const remaining = await client.ttl(key);
        return { acquired: false, retryAfterSeconds: remaining > 0 ? remaining : 0 };
    } catch (err) {
        throw new Error(RATE_LIMIT_UNAVAILABLE);
    }
}

// A lock is an acquire whose caller only needs the side effect (e.g. the
// verify lockout). It shares the atomic NX setter so there is one TTL
// setter implementation.
async function setLock({ key, ttlSeconds }) {
    await acquireExpiringFlag({ key, ttlSeconds });
}

async function clearKey(key) {
    if (typeof key !== 'string' || key.length === 0) {
        throw new Error('rateLimit.clearKey: key required');
    }
    const client = getRedisClient();
    try {
        await client.del(key);
    } catch (err) {
        throw new Error(RATE_LIMIT_UNAVAILABLE);
    }
}

module.exports = {
    RATE_LIMIT_UNAVAILABLE,
    consumeSlidingWindow,
    peekSlidingWindow,
    refundSlidingWindow,
    getLockTtlSeconds,
    setLock,
    acquireExpiringFlag,
    clearKey,
};
