const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_PATH = ':memory:';
process.env.API_TOKEN = 'test-token-0123456789';
process.env.TELEGRAM_BOT_TOKEN = '123:test-bot-token';
process.env.TELEGRAM_ALLOWED_IDS = '111,222';

const { Telegram } = require('telegraf');
const db = require('../src/db');
const app = require('../src/app');

// No request leaves the process: record what would be sent to Telegram
let sent = [];
let failFor = [];
Telegram.prototype.callApi = async (method, payload) => {
  if (failFor.includes(String(payload.chat_id))) throw new Error('403: bot was blocked');
  sent.push({ method, ...payload });
  return {};
};

const bot = require('../src/bot').createBot();
bot.botInfo = { id: 1, is_bot: true, username: 'test_bot' };

let server;
let updateId = 1;

async function command(text, id = 111) {
  sent = [];
  await bot.handleUpdate({
    update_id: updateId++,
    message: {
      message_id: updateId, date: 1, chat: { id, type: 'private' }, from: { id }, text,
      entities: [{ type: 'bot_command', offset: 0, length: text.length }]
    }
  });
  assert.equal(sent.length, 1);
  return sent[0].text;
}

async function sendReport(period) {
  sent = [];
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/reports/telegram-summary`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.API_TOKEN}` },
    body: JSON.stringify({ period })
  });
  return { status: res.status, body: await res.json() };
}

test.before(async () => {
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
});
test.after(() => new Promise((resolve) => server.close(resolve)));
test.beforeEach(() => { failFor = []; });

test('TELEGRAM 1: /today without trips', async () => {
  assert.match(await command('/today'), /за сьогодні[^]*поїздок немає/);
});

test('TELEGRAM 2: /today and /report count the right trips', async () => {
  const add = (shift, dist, fuel) => db.runAsync(
    `INSERT INTO trips (start_time, end_time, status, distance_km, fuel_liters, avg_speed, max_speed)
     VALUES (datetime('now', ?), datetime('now', ?, '+90 minutes'), 'completed', ?, ?, 50, 90)`, [shift, shift, dist, fuel]);
  await add('+0 seconds', 100, 12);
  await add('-10 days', 200, 24);
  await add('-60 days', 400, 48);

  const today = await command('/today');
  assert.match(today, /поїздок: \*1\*/);
  assert.match(today, /\*100 км\*/);
  assert.match(today, /1 год 30 хв/);
  assert.match(today, /12\.0 л\/100км/);
  assert.match(today, /\*702 грн\*/);
  assert.match(await command('/report'), /поїздок: \*2\*[^]*\*300 км\*/);
});

test('TELEGRAM 3: Strangers get no data', async () => {
  for (const cmd of ['/start', '/today', '/report', '/service']) {
    assert.match(await command(cmd, 999), /Доступ закрито. Ваш Telegram ID: 999/);
  }
});

test('TELEGRAM 4: Report button sends the message to every allowed user', async () => {
  const { status, body } = await sendReport('all');
  assert.equal(status, 200);
  assert.match(body.message, /за весь час надіслано/);
  assert.deepEqual(sent.map((m) => m.chat_id), ['111', '222']);
  assert.match(sent[0].text, /поїздок: \*3\*/);
});

test('TELEGRAM 5: Delivery failures are reported', async () => {
  failFor = ['222'];
  assert.match((await sendReport('week')).body.message, /отримувачів: 1/);
  failFor = ['111', '222'];
  const { status, body } = await sendReport('week');
  assert.equal(status, 502);
  assert.match(body.error, /bot was blocked/);
});

test('TELEGRAM 6: Markdown in service titles does not break the message', async () => {
  await db.runAsync(`INSERT INTO service_items (title, interval_km) VALUES ('Фільтр_[A*]', 1000)`);
  assert.ok((await command('/service')).includes('Фільтр\\_\\[A\\*]'));
});
