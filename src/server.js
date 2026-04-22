require('dotenv').config();

const app = require('./app');
const connectDb = require('./config/db');
const { validateDevBypassConfig } = require('./config/devBypass');

const PORT = process.env.PORT || 3000;

function validateStorageConfig() {
  const driver = (process.env.LABEL_STORAGE_DRIVER || 'local').toLowerCase();
  const validDrivers = new Set(['local', 's3']);

  if (!validDrivers.has(driver)) {
    throw new Error('Invalid storage driver: LABEL_STORAGE_DRIVER must be either local or s3');
  }

  if (driver === 's3' && !process.env.LABEL_STORAGE_S3_BUCKET) {
    throw new Error('Missing required storage config: LABEL_STORAGE_S3_BUCKET (LABEL_STORAGE_DRIVER=s3)');
  }
}

async function startServer() {
  validateStorageConfig();
  validateDevBypassConfig();
  await connectDb();

  app.listen(PORT, () => {
    console.log(`Shanoo API running on port ${PORT}`);
  });
}

startServer().catch((error) => {
  console.error('Fatal startup error:', error.message);
  process.exit(1);
});