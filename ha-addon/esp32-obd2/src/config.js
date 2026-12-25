const path = require('path');
const fs = require('fs');

// Auto-detect and parse Home Assistant Add-on options if running inside HA
let haOptions = {};
const haOptionsPath = '/data/options.json';
if (fs.existsSync(haOptionsPath)) {
  try {
    haOptions = JSON.parse(fs.readFileSync(haOptionsPath, 'utf8'));
    console.log('🏠 Loaded configuration from Home Assistant /data/options.json');
  } catch (e) {
    console.error('⚠️ Failed to parse /data/options.json:', e.message);
  }
}

const PORT = haOptions.port || process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || (fs.existsSync('/data') ? '/data/obd_data.db' : path.join(__dirname, '../data/obd_data.db'));
const TELEGRAM_BOT_TOKEN = haOptions.telegram_bot_token || process.env.TELEGRAM_BOT_TOKEN || '';
const WEBAPP_URL = haOptions.webapp_url || process.env.WEBAPP_URL || '';

// Shared secret for the ESP32 and the web UI. Without it the API stays closed.
let API_TOKEN = String(haOptions.api_token || process.env.API_TOKEN || '').trim();
if (!/^[A-Za-z0-9_-]{16,}$/.test(API_TOKEN)) {
  console.error(API_TOKEN
    ? '❌ api_token is invalid: use at least 16 characters from A-Z, a-z, 0-9, "_" and "-". The API is closed.'
    : '❌ api_token is not set. The API is closed for the ESP32 and the web UI (Home Assistant Ingress still works).');
  API_TOKEN = '';
}

// Telegram user IDs allowed to use the bot and the Mini App, comma separated
const TELEGRAM_ALLOWED_IDS = String(haOptions.telegram_allowed_ids || process.env.TELEGRAM_ALLOWED_IDS || '')
  .split(/[\s,;]+/)
  .filter(Boolean);

module.exports = {
  API_TOKEN,
  TELEGRAM_ALLOWED_IDS,
  IS_HOME_ASSISTANT: fs.existsSync(haOptionsPath),
  PORT,
  DB_PATH,
  TELEGRAM_BOT_TOKEN,
  WEBAPP_URL,
  haOptions
};

