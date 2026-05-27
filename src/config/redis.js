/**
 * Lazy single-instance ioredis client used by auth rate-limiting and
 * lockout. Connection details come from REDIS_URL exclusively (no split
 * host/port/password envs). Boot validation
 * (validateRedisUrlConfig) guarantees the URL is well-formed before
 * this module is touched in production.
 *
 * Tests typically mock the ioredis module via `jest.mock('ioredis', ...)
 * => require('ioredis-mock')`. The lazy `new IoRedis(...)` call ensures
 * the mock is in effect by the time a client is materialized.
 */

const IoRedis = require('ioredis');

let client = null;

function getRedisClient() {
    if (client !== null) {
        return client;
    }

    const url = process.env.REDIS_URL;
    if (typeof url !== 'string' || url.length === 0) {
        throw new Error(
            'getRedisClient called without REDIS_URL configured. Boot validation should have caught this.'
        );
    }

    client = new IoRedis(url, {
        lazyConnect: false,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
    });

    client.on('error', (err) => {
        // ioredis surfaces transient errors via the event emitter; the
        // limiter helper additionally catches per-command rejections.
        // This handler exists so an unhandled error event does not
        // crash the process.
        console.warn('[redis] client error:', err.message);
    });

    return client;
}

async function disconnectRedis() {
    if (client === null) {
        return;
    }
    try {
        await client.quit();
    } catch (err) {
        // Best-effort: a forced disconnect (e.g. test teardown after a
        // simulated outage) may already have severed the socket.
    } finally {
        client = null;
    }
}

async function pingRedis(timeoutMs = 2000) {
    // Forces lazy materialization of the client and runs `PING` to
    // confirm the link is reachable within `timeoutMs`. Used by the
    // eager readiness check at server boot and by `/health/ready` for
    // load-balancer drains. A timeout reject still leaves the client
    // around so subsequent commands can succeed if the link recovers.
    //
    // Waits for the `ready` event before issuing PING, because
    // `enableOfflineQueue: false` rejects commands fired while the
    // TCP handshake is still in flight ("Stream isn't writeable").
    const targetClient = getRedisClient();
    let timeoutHandle;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error('redis_ping_timeout')), timeoutMs);
    });
    const readyPromise = targetClient.status === 'ready'
        ? Promise.resolve()
        : new Promise((resolve, reject) => {
            const onReady = () => { cleanup(); resolve(); };
            const onEnd = () => { cleanup(); reject(new Error('redis_connection_ended')); };
            const cleanup = () => {
                targetClient.off('ready', onReady);
                targetClient.off('end', onEnd);
            };
            targetClient.once('ready', onReady);
            targetClient.once('end', onEnd);
        });
    try {
        await Promise.race([readyPromise, timeoutPromise]);
        await Promise.race([targetClient.ping(), timeoutPromise]);
    } finally {
        clearTimeout(timeoutHandle);
    }
}

function resetRedisClientForTests() {
    client = null;
}

module.exports = {
    getRedisClient,
    disconnectRedis,
    pingRedis,
    resetRedisClientForTests,
};
