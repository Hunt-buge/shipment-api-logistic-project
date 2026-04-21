const express = require('express');
const cors = require('cors');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./config/swagger');
const { LABEL_STORAGE_ROOT } = require('./modules/shipments/label/storage/localLabelStorage');
const accountsRoutes = require('./modules/accounts/accounts.routes');
const authRoutes = require('./modules/auth/auth.routes');
const destinationsRoutes = require('./modules/destinations/destinations.routes');
const routesRoutes = require('./modules/routes/routes.routes');
const packageTypesRoutes = require('./modules/package_types/package_types.routes');
const locationsRoutes = require('./modules/locations/locations.routes');
const accountRoutesRoutes = require('./modules/account_routes/account_routes.routes');
const accountCoverageRoutes = require('./modules/account_coverage/account_coverage.routes');
const shipmentsRoutes = require('./modules/shipments/shipments.routes');

const app = express();
const storageDriver = (process.env.LABEL_STORAGE_DRIVER || 'local').toLowerCase();

// middleware first
app.use(cors());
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
app.use('/routes', routesRoutes);
app.use('/destinations', destinationsRoutes);
app.use('/locations', locationsRoutes);
app.use('/account-routes', accountRoutesRoutes);
app.use('/account-coverage', accountCoverageRoutes);
app.use('/shipments', shipmentsRoutes);

// global error handler — must be last
app.use((err, req, res, next) => {
  console.error(err.stack);
  return res.status(500).json({
    message: 'internal_server_error',
  });
});

module.exports = app;