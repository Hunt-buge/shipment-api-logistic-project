const express = require('express');
const cors = require('cors');
const accountsRoutes = require('./modules/accounts/accounts.routes');
const authRoutes = require('./modules/auth/auth.routes');
const destinationsRoutes = require('./modules/destinations/destinations.routes');
const routesRoutes = require('./modules/routes/routes.routes');
const packageTypesRoutes = require('./modules/package_types/package_types.routes');
const pickupLocationsRoutes = require('./modules/pickup_locations/pickup_locations.routes');
const accountRoutesRoutes = require('./modules/account_routes/account_routes.routes');
const onboardingRoutes = require('./modules/onboarding/onboarding.routes');


const app = express();

app.use(cors());
app.use(express.json());


// health check
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'shanoo-api',
  });
});

app.use('/auth', authRoutes);
app.use('/accounts', accountsRoutes);
app.use('/package-types', packageTypesRoutes);
app.use('/routes', routesRoutes);
app.use('/destinations', destinationsRoutes);
app.use('/pickup-locations', pickupLocationsRoutes);

module.exports = app;