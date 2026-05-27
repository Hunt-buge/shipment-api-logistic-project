/**
 * Sorted-set sliding-window limiter for SHA-50 auth hardening.
 *
 * Each window is a Redis sorted set keyed by `key`. Members are unique
 * strings scored by ms-epoch insertion time. A single Lua script does
 * the prune + count + conditional add atomically so two near-simultaneous
 * requests cannot both pass at the boundary.
 *
 * On any Redis failure the helper re-throws as Error('rate_limit_unavailable').
 * Callers map this to the SHA-50 503 `auth.temporarily_unavailable` response
 * with no Retry-After. There is no rate-limit bypass on Redis outage.
 */

const crypto = require('crypto');
const { getRedisClient } = require('../../config/redis');

const RATE_LIMIT_UNAVAILABLE = 'rate_limit_unavailable';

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
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryAfterMs = 0
  if oldest[2] then
    retryAfterMs = math.max(0, (tonumber(oldest[2]) + windowMs) - now)
  end
  return {0, count, retryAfterMs}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, windowMs)
return {1, count + 1, 0}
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

async function setLock({ key, ttlSeconds }) {
    if (typeof key !== 'string' || key.length === 0) {
        throw new Error('rateLimit.setLock: key required');
    }
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
        throw new Error('rateLimit.setLock: ttlSeconds must be a positive number');
    }
    const client = getRedisClient();
    try {
        await client.set(key, '1', 'EX', Math.ceil(ttlSeconds), 'NX');
    } catch (err) {
        throw new Error(RATE_LIMIT_UNAVAILABLE);
    }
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
    refundSlidingWindow,
    getLockTtlSeconds,
    setLock,
    clearKey,
};
