/**
 * Shared helpers for tests that exercise the SHA-50 limiter against
 * ioredis-mock. Tests that need this must already have called
 *
 *     jest.mock('ioredis', () => require('ioredis-mock'));
 *
 * at the top of the file so the auth/rateLimit chain loads the mock.
 */

const { getRedisClient, resetRedisClientForTests } = require('../../src/config/redis');

async function flushTestRedis() {
    resetRedisClientForTests();
    const client = getRedisClient();
    try {
        await client.flushdb();
    } catch (err) {
        // ioredis-mock returns OK; a thrown error here is a real test
        // setup bug, not something to swallow.
        throw err;
    }
}

module.exports = {
    flushTestRedis,
};
