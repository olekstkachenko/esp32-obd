const crypto = require('crypto');
const config = require('./config');

// Home Assistant proxies Ingress from this address and has already authenticated the user
const HA_INGRESS_IP = '172.30.32.2';
const INIT_DATA_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TICKET_TTL_MS = 60 * 1000;
const TICKET_PATHS = /^\/(trips\/\d+\/gpx|analytics\/export\/csv)$/;

const tickets = new Map();

function safeEqual(a, b) {
  const hash = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

function isTelegramUserAllowed(id) {
  return config.TELEGRAM_ALLOWED_IDS.includes(String(id));
}

/** https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app */
function isValidInitData(initData) {
  if (!initData || !config.TELEGRAM_BOT_TOKEN) return false;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return false;
  params.delete('hash');

  const checkString = [...params].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(config.TELEGRAM_BOT_TOKEN).digest();
  const expected = crypto.createHmac('sha256', secret).update(checkString).digest('hex');
  if (!safeEqual(hash, expected)) return false;

  const age = Date.now() - Number(params.get('auth_date')) * 1000;
  if (!(age < INIT_DATA_MAX_AGE_MS)) return false;

  try {
    return isTelegramUserAllowed(JSON.parse(params.get('user')).id);
  } catch (e) {
    return false;
  }
}

function hasValidTicket(req) {
  const ticket = tickets.get(req.query.ticket);
  return Boolean(ticket) && req.method === 'GET' && ticket.path === req.path && ticket.expires > Date.now();
}

/** Guards everything mounted under /api. */
function requireAuth(req, res, next) {
  const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (config.IS_HOME_ASSISTANT && peer === HA_INGRESS_IP) return next();
  if (isValidInitData(req.get('X-Telegram-Init-Data'))) return next();
  if (hasValidTicket(req)) return next();

  if (!config.API_TOKEN) {
    return res.status(503).json({ error: 'api_token is not configured on the server' });
  }
  const bearer = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
  if (bearer && safeEqual(bearer[1], config.API_TOKEN)) return next();

  res.status(401).json({ error: 'Unauthorized' });
}

/** Browsers cannot attach headers to a file download, so they get a short-lived link instead. */
function createDownloadTicket(req, res) {
  const { path } = req.body || {};
  if (typeof path !== 'string' || !TICKET_PATHS.test(path)) {
    return res.status(400).json({ error: 'Unsupported download path' });
  }
  const now = Date.now();
  for (const [id, t] of tickets) if (t.expires <= now) tickets.delete(id);

  const ticket = crypto.randomBytes(24).toString('base64url');
  tickets.set(ticket, { path, expires: now + TICKET_TTL_MS });
  res.status(201).json({ ticket });
}

module.exports = { requireAuth, createDownloadTicket, isTelegramUserAllowed };
