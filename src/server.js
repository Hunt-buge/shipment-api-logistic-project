require('dotenv').config();

const app = require('./app');
const connectDb = require('./config/db');
const { validateDevBypassConfig } = require('./config/devBypass');
const { pingRedis, disconnectRedis } = require('./config/redis');

const PORT = process.env.PORT || 3000;
const REDIS_READY_TIMEOUT_MS = 5000;
const SHUTDOWN_TIMEOUT_MS = 10000;

function validateStorageConfig() {
  const driver = (process.env.LABEL_STORAGE_DRIVER || 'local').toLowerCase();
  const validDrivers = new Set(['local', 's3']);

  if (!validDrivers.has(driver)) {
    throw new Error('Invalid storage driver: LABEL_STORAGE_DRIVER must be either local or s3');
  }

  if (driver === 's3' && !process.env.LABEL_STORAGE_S3_BUCKET) {
    throw new Error(
      'Missing required storage config: LABEL_STORAGE_S3_BUCKET (LABEL_STORAGE_DRIVER=s3)',
    );
  }
}

// Returns the http.Server for shutdown registration. Validation of
// auth hardening config runs as a side effect of requiring `./app`;
// here we only own the dynamic bootstrap (storage, dev bypass, DB,
// Redis readiness).
async function startServer() {
  validateStorageConfig();
  validateDevBypassConfig();
  await connectDb();

  // Eagerly establish the Redis link and confirm it is reachable
  // before the HTTP listener opens. Otherwise the load balancer can
  // mark a fresh instance healthy and route auth traffic into the
  // gap before ioredis emits `ready`, producing 503s on every OTP
  // request until the link comes up.
  await pingRedis(REDIS_READY_TIMEOUT_MS);

  const server = app.listen(PORT, () => {
    console.log(`Shanoo API running on port ${PORT}`);
  });

  registerShutdownHandlers(server);

  return server;
}

function registerShutdownHandlers(server) {
  let shuttingDown = false;

  async function shutdown(signal) {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    console.log(`[shutdown] received ${signal}, draining connections`);

    const forceExit = setTimeout(() => {
      console.warn('[shutdown] force-exit after timeout');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();

    try {
      await new Promise((resolve) => server.close(resolve));
    } catch (err) {
      console.warn('[shutdown] server.close error:', err.message);
    }

    try {
      await disconnectRedis();
    } catch (err) {
      console.warn('[shutdown] disconnectRedis error:', err.message);
    }

    clearTimeout(forceExit);
    process.exit(0);
  }

  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });
}

startServer().catch((error) => {
  console.error('Fatal startup error:', error.message);
  process.exit(1);
});
