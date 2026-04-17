require('dotenv').config();

const app = require('./app');
const connectDb = require('./config/db');

const PORT = process.env.PORT || 3000;

async function startServer() {
  await connectDb();

  app.listen(PORT, () => {
    console.log(`Shanoo API running on port ${PORT}`);
  });
}

startServer();