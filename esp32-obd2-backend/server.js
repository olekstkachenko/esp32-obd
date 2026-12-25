const config = require('./src/config');
const db = require('./src/db');
const bot = require('./src/bot');
const fuelScraper = require('./src/services/fuelScraper');
const tripService = require('./src/services/tripService');
const app = require('./src/app');

// Start Background Services
fuelScraper.startBackgroundFuelScraper();
bot.initBot();
tripService.autoCloseStaleTrips().catch(console.error);
setInterval(() => {
  tripService.autoCloseStaleTrips().catch(console.error);
}, 60000);

// Start Server
const server = app.listen(config.PORT, () => {
  console.log(`🚀 ESP32 OBD2 Server running at http://localhost:${config.PORT}`);
});

// Graceful Shutdown Handler
function gracefulShutdown(signal) {
  console.log(`\n⚠️ Received ${signal}. Starting graceful shutdown...`);

  bot.stopBot();

  server.close(() => {
    console.log('🌐 HTTP Server closed.');
    
    db.close((err) => {
      if (err) {
        console.error('❌ Error closing SQLite DB:', err.message);
      } else {
        console.log('💾 SQLite DB connection closed.');
      }
      process.exit(0);
    });
  });

  // Force exit after 5 seconds if graceful shutdown hangs
  setTimeout(() => {
    console.error('⚠️ Forcing process exit after 5s timeout.');
    process.exit(1);
  }, 5000);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
