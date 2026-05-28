const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./config/swagger');
const { assertCorsAllowlistConfigured, buildCorsOriginFn } = require('./config/cors');
const { assertRefreshTokenCryptoConfigured } = require('./config/refreshTokenCrypto');
const { validateAuthHardeningConfig } = require('./config/authHardening');
const { pingRedis } = require('./config/redis');
const { LABEL_STORAGE_ROOT } = require('./modules/shipments/label/storage/localLabelStorage');
const accountsRoutes = require('./modules/accounts/accounts.routes');
const authRoutes = require('./modules/auth/auth.routes');
const destinationsRoutes = require('./modules/destinations/destinations.routes');
const packageTypesRoutes = require('./modules/package_types/package_types.routes');
const locationsRoutes = require('./modules/locations/locations.routes');
const operatorSettingsRoutes = require('./modules/operator_settings/operator_settings.routes');
const shipmentsRoutes = require('./modules/shipments/shipments.routes');
const contactsRoutes = require('./modules/contacts/contacts.routes');
const partnersRoutes = require('./modules/partners/partners.routes');
const operatorPartnerRoutes = require('./modules/partners/operator_partner.routes');
const serviceRoutesRoutes = require('./modules/service_routes/service_routes.routes');
const usersRoutes = require('./modules/users/users.routes');
const requestId = require('./middleware/requestId');

assertCorsAllowlistConfigured();
assertRefreshTokenCryptoConfigured();
// Run before `app.set('trust proxy', ...)` so we never compile a NaN
// predicate into Express. Boot validation is coterminous with the
// require of this module — any caller (server, worker, future script,
// test) that loads `src/app.js` without the required env fails fast.
validateAuthHardeningConfig();

const app = express();
const storageDriver = (process.env.LABEL_STORAGE_DRIVER || 'local').toLowerCase();

// Trust the configured number of reverse-proxy hops in front of the API.
// req.ip is the rightmost untrusted address in the X-Forwarded-For chain
// once trust proxy is set. validateAuthHardeningConfig above guarantees
// TRUST_PROXY_HOPS is a non-negative integer string at this point, so
// Number() produces a non-NaN integer for app.set().
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS));

// middleware first
app.use(requestId);
app.use(cors({ origin: buildCorsOriginFn(), credentials: true }));
app.use(cookieParser());
app.use(express.json());
if (storageDriver === 'local') {
  app.use('/labels', express.static(LABEL_STORAGE_ROOT));
}

// swagger docs
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// Liveness — process is up. Cheap, no downstream probes. Use for
// container liveness probes that only need to know whether to restart.
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'shanoo-api',
  });
});

// Readiness — process is up AND can serve auth traffic. Probes Redis
// because OTP rate limits and lockout state depend on it; without
// Redis the API cannot accept verify/request-code traffic safely.
// Use for load-balancer readiness probes so an instance with a broken
// Redis link is drained out of rotation.
app.get('/health/ready', async (req, res) => {
  try {
    await pingRedis(500);
    return res.status(200).json({ status: 'ready' });
  } catch (err) {
    return res.status(503).json({
      status: 'not_ready',
      reason: 'redis_unavailable',
    });
  }
});

// routes
app.use('/auth', authRoutes);
app.use('/accounts', accountsRoutes);
app.use('/package-types', packageTypesRoutes);
app.use('/destinations', destinationsRoutes);
app.use('/locations', locationsRoutes);
app.use('/operator-settings', operatorSettingsRoutes);
app.use('/shipments', shipmentsRoutes);
app.use('/contacts', contactsRoutes);
app.use('/partners', partnersRoutes);
app.use('/operator', operatorPartnerRoutes);
app.use('/service-routes', serviceRoutesRoutes);
app.use('/users', usersRoutes);

// global error handler — must be last
app.use((err, req, res, next) => {
  console.error(err.stack);
  return res.status(500).json({
    message: 'internal_server_error',
  });
});

module.exports = app;
