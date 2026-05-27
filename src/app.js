const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./config/swagger');
const { assertCorsAllowlistConfigured, buildCorsOriginFn } = require('./config/cors');
const { assertRefreshTokenCryptoConfigured } = require('./config/refreshTokenCrypto');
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

assertCorsAllowlistConfigured();
assertRefreshTokenCryptoConfigured();

const app = express();
const storageDriver = (process.env.LABEL_STORAGE_DRIVER || 'local').toLowerCase();

// middleware first
app.use(cors({ origin: buildCorsOriginFn(), credentials: true }));
app.use(cookieParser());
app.use(express.json());
if (storageDriver === 'local') {
  app.use('/labels', express.static(LABEL_STORAGE_ROOT));
}

// swagger docs
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// health check
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'shanoo-api',
  });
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

// global error handler — must be last
app.use((err, req, res, next) => {
  console.error(err.stack);
  return res.status(500).json({
    message: 'internal_server_error',
  });
});

module.exports = app;
