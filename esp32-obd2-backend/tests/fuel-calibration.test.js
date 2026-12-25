const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

// Configure test environment (in-memory SQLite DB)
process.env.DB_PATH = ':memory:';
process.env.PORT = '0';

const db = require('../src/db');
const apiRoutes = require('../src/routes/api');
const tripService = require('../src/services/tripService');

const app = express();
app.use(express.json());
app.use('/api', apiRoutes);

let server;
let baseUrl;

function request(method, path, body = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const options = {
      method,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'ESP32-OBD2-TestClient'
      }
    };

    const req = http.request(url, options, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch (e) {}
        resolve({ status: res.statusCode, headers: res.headers, body: json !== null ? json : data });
      });
    });

    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

// Drives long enough to accumulate the given raw estimate at 60 km/h and 10 l/h
async function drive(rawLiters, fuel_src) {
  const count = Math.round(rawLiters / (10 * 60 / 3600));
  const records = Array.from({ length: count }, () => ({ rpm: 2000, speed: 60, fuel_rate: 10, dt: 60, fuel_src }));
  const res = await request('POST', '/api/obd/batch', { records });
  assert.equal(res.status, 201);
}

const refuel = (liters, is_full = true) => request('POST', '/api/refuels', { liters, is_full });
const tripFuel = async () => (await db.getAsync(`SELECT COALESCE(SUM(fuel_liters), 0) as f FROM trips`)).f;
const near = (actual, expected, eps = 0.01) => assert.ok(Math.abs(actual - expected) < eps, `${actual} !== ${expected}`);

test.beforeEach(async () => {
  const { body } = await request('GET', '/api/fuel/calibration');
  for (const r of body.refuels) await request('DELETE', `/api/refuels/${r.id}`);
  await request('POST', '/api/reset-data');
});

test('CALIBRATION 1: Factor is learned between two full tanks and applied to new trips only', async () => {
  let res = await refuel(50);
  assert.equal(res.status, 201);
  assert.equal(res.body.refuels[0].status, 'start');

  await drive(40, 'maf');
  near(await tripFuel(), 40);
  res = await refuel(48);
  assert.equal(res.body.refuels[0].status, 'used');
  assert.equal(res.body.refuels[0].l_per_100km, 20);
  assert.equal(res.body.source, 'maf');
  assert.equal(res.body.factors.maf, 1.2);
  assert.equal(res.body.factors.model, 1);
  near(await tripFuel(), 40);

  await drive(10, 'maf');
  near(await tripFuel(), 52);
  await drive(10, 'model');
  near(await tripFuel(), 62);
});

test('CALIBRATION 2: The factor does not compound, raw values are compared', async () => {
  await refuel(50);
  await drive(40, 'maf');
  await refuel(48);
  await drive(40, 'maf');
  const res = await refuel(48);
  assert.equal(res.body.factors.maf, 1.2);
});

test('CALIBRATION 3: Partial refuels are added to the next full one', async () => {
  await refuel(50);
  await drive(20, 'load');
  let res = await refuel(20, false);
  assert.equal(res.body.refuels[0].status, 'partial');
  assert.equal(res.body.factors.load, 1);
  await drive(20, 'load');
  res = await refuel(16);
  assert.equal(res.body.refuels[0].filled_liters, 36);
  assert.equal(res.body.factors.load, 0.9);
});

test('CALIBRATION 4: Unreliable intervals are kept in the list but not used', async () => {
  await refuel(50);
  await drive(10, 'maf');
  let res = await refuel(10);
  assert.equal(res.body.refuels[0].status, 'too_small');

  await drive(10, 'maf');
  res = await refuel(60);
  assert.equal(res.body.refuels[0].status, 'implausible');

  await drive(20, 'maf');
  await drive(20, 'model');
  res = await refuel(40);
  assert.equal(res.body.refuels[0].status, 'mixed');
  assert.deepEqual(res.body.factors, { model: 1, load: 1, map: 1, maf: 1 });

  res = await refuel(40); // nothing driven since the previous refuel
  assert.equal(res.body.refuels[0].status, 'implausible');
});

test('CALIBRATION 5: Deleting a refuel recalculates the factor', async () => {
  await refuel(50);
  await drive(40, 'maf');
  let res = await refuel(48);
  res = await request('DELETE', `/api/refuels/${res.body.refuels[0].id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.factors.maf, 1);
  await drive(10, 'maf');
  near(await tripFuel(), 50);
  assert.equal((await request('DELETE', '/api/refuels/99999')).status, 404);
});

test('CALIBRATION 6: Single records and live data are calibrated too, old firmware counts as model', async () => {
  await refuel(50);
  await drive(40); // no fuel_src
  const res = await refuel(20);
  assert.equal(res.body.factors.model, 0.5);

  await request('POST', '/api/reset-data');
  await request('POST', '/api/device/log', { wifi_status: 'connected' });
  await request('POST', '/api/obd', { rpm: 2000, speed: 60, fuel_rate: 10, dt: 60 });
  near(await tripFuel(), 10 * 60 / 3600 * 0.5, 0.0001);
  near((await request('GET', '/api/data')).body.latest.fuel_rate, 5);
});

test('CALIBRATION 7: Input validation', async () => {
  for (const liters of [0, -5, 151, 'abc', null]) assert.equal((await refuel(liters)).status, 400);
  assert.equal((await request('POST', '/api/refuels', { liters: 40 })).status, 400);
});
