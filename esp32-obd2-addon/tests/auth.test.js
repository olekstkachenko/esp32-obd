const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

process.env.DB_PATH = ':memory:';
process.env.API_TOKEN = 'test-token-0123456789';
process.env.TELEGRAM_BOT_TOKEN = '123:test-bot-token';
process.env.TELEGRAM_ALLOWED_IDS = '111, 222';

const config = require('../src/config');
const app = require('../src/app');

let server;
let baseUrl;
const bearer = { Authorization: `Bearer ${process.env.API_TOKEN}` };

const call = (path, { method = 'GET', headers = {}, body } = {}) => fetch(baseUrl + path, {
  method,
  headers: { 'Content-Type': 'application/json', ...headers },
  body: body && JSON.stringify(body)
});

function initData({ id = 111, ageSeconds = 0, botToken = process.env.TELEGRAM_BOT_TOKEN } = {}) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000) - ageSeconds),
    query_id: 'AAE',
    user: JSON.stringify({ id, first_name: 'Тест & Co' })
  });
  const checkString = [...params].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(checkString).digest('hex'));
  return params.toString();
}
const telegram = async (data) => (await call('/api/trips', { headers: { 'X-Telegram-Init-Data': data } })).status;

test.before(async () => {
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

test('AUTH 1: Every API route is closed without a token', async () => {
  const routes = require('../src/routes/api').stack.filter((l) => l.route);
  assert.ok(routes.length > 25);
  for (const { route } of routes) {
    const path = '/api' + route.path.replace(':id', '1');
    for (const method of Object.keys(route.methods)) {
      const res = await call(path, { method: method.toUpperCase() });
      assert.equal(res.status, 401, `${method} ${path}`);
    }
  }
  assert.equal((await call('/API/trips')).status, 401);
  assert.equal((await call('//api/trips')).status, 404);
  assert.equal((await call('/api/download-ticket', { method: 'POST', body: { path: '/trips/1/gpx' } })).status, 401);
});

test('AUTH 2: Page and health check stay public', async () => {
  assert.equal((await call('/')).status, 200);
  assert.equal((await call('/health')).status, 200);
});

test('AUTH 3: Bearer token', async () => {
  assert.equal((await call('/api/trips', { headers: bearer })).status, 200);
  const record = { rpm: 2000, speed: 60, fuel_rate: 8, dt: 1 };
  assert.equal((await call('/api/obd', { method: 'POST', headers: bearer, body: record })).status, 201);
  for (const value of ['Bearer wrong', 'Bearer ', process.env.API_TOKEN, `${bearer.Authorization}x`]) {
    assert.equal((await call('/api/trips', { headers: { Authorization: value } })).status, 401, value);
  }
});

test('AUTH 4: Telegram Mini App data must be signed, fresh and from an allowed user', async () => {
  assert.equal(await telegram(initData()), 200);
  assert.equal(await telegram(initData({ id: 222 })), 200);
  assert.equal(await telegram(initData({ id: 333 })), 401);
  assert.equal(await telegram(initData({ botToken: '123:other' })), 401);
  assert.equal(await telegram(initData({ ageSeconds: 25 * 3600 })), 401);
  assert.equal(await telegram(initData({ id: 333 }).replace('333', '111')), 401);
  assert.equal(await telegram('hash=abc'), 401);
});

test('AUTH 5: A download ticket opens only its own file', async () => {
  const create = (path) => call('/api/download-ticket', { method: 'POST', headers: bearer, body: { path } });
  const res = await create('/analytics/export/csv');
  assert.equal(res.status, 201);
  const { ticket } = await res.json();
  assert.equal((await call(`/api/analytics/export/csv?ticket=${ticket}&period=month`)).status, 200);
  assert.equal((await call(`/api/trips?ticket=${ticket}`)).status, 401);
  assert.equal((await call(`/api/reset-data?ticket=${ticket}`, { method: 'POST' })).status, 401);
  assert.equal((await call('/api/analytics/export/csv?ticket=nope')).status, 401);
  for (const path of ['/trips', '/trips/1/gpx/../../settings', undefined]) assert.equal((await create(path)).status, 400);
});

test('AUTH 6: Without a configured token the API is closed, forged proxy headers do not help', async (t) => {
  t.after(() => { config.API_TOKEN = process.env.API_TOKEN; config.IS_HOME_ASSISTANT = false; });
  config.API_TOKEN = '';
  config.IS_HOME_ASSISTANT = true;
  const forged = { 'X-Ingress-Path': '/x', 'X-Forwarded-For': '172.30.32.2', Authorization: 'Bearer ' };
  assert.equal((await call('/api/trips', { headers: forged })).status, 503);
});
