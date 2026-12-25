const db = require('../db');

// How the ESP32 estimated the fuel flow. Each method has its own systematic error,
// so each one is calibrated separately.
const SOURCES = ['model', 'load', 'map', 'maf'];

const MIN_LITERS = 15;       // a smaller fill is dominated by pump cut-off error
const MIN_SOURCE_SHARE = 0.95; // an interval must be driven almost entirely on one method
const FACTOR_RANGE = [0.4, 2.5]; // outside of this, trips were lost or a refuel was not entered
const AVERAGED_INTERVALS = 3;

let cachedFactors = null;
let lastSource = null;

function normalizeSource(source) {
  return SOURCES.includes(source) ? source : 'model';
}

/**
 * Walks through the refuels and compares the liters filled between two full tanks
 * with the raw estimate accumulated over the same distance.
 */
function evaluateRefuels(rows) {
  const intervals = { model: [], load: [], map: [], maf: [] };
  let previousFull = null;
  let liters = 0;

  const refuels = rows.map((row) => {
    const result = { id: row.id, liters: row.liters, is_full: Boolean(row.is_full), created_at: row.created_at };
    liters += row.liters;
    if (!row.is_full) return { ...result, status: 'partial' };

    const start = previousFull;
    const filled = liters;
    previousFull = row;
    liters = 0;
    if (!start) return { ...result, status: 'start' };

    const raw = {};
    let total = 0;
    for (const s of SOURCES) {
      raw[s] = Math.max(0, row[`raw_${s}`] - start[`raw_${s}`]);
      total += raw[s];
    }
    const source = SOURCES.reduce((a, b) => (raw[b] > raw[a] ? b : a));
    const distance = row.distance_km - start.distance_km;
    Object.assign(result, {
      source,
      filled_liters: Number(filled.toFixed(2)),
      estimated_liters: Number(total.toFixed(2)),
      distance_km: Number(distance.toFixed(1))
    });

    if (filled < MIN_LITERS) return { ...result, status: 'too_small' };
    const ratio = total > 0 ? filled / total : Infinity;
    if (ratio < FACTOR_RANGE[0] || ratio > FACTOR_RANGE[1]) return { ...result, status: 'implausible' };
    result.factor = Number(ratio.toFixed(3));
    result.l_per_100km = distance > 0 ? Number((filled / distance * 100).toFixed(1)) : null;
    if (raw[source] / total < MIN_SOURCE_SHARE) return { ...result, status: 'mixed' };

    intervals[source].push({ filled, total });
    return { ...result, status: 'used' };
  });

  const factors = {};
  for (const s of SOURCES) {
    const recent = intervals[s].slice(-AVERAGED_INTERVALS);
    const filled = recent.reduce((sum, i) => sum + i.filled, 0);
    const total = recent.reduce((sum, i) => sum + i.total, 0);
    factors[s] = total > 0 ? filled / total : 1;
  }
  return { factors, refuels };
}

async function evaluate() {
  return evaluateRefuels(await db.allAsync(`SELECT * FROM refuels ORDER BY id ASC`));
}

async function getFactors() {
  if (!cachedFactors) cachedFactors = (await evaluate()).factors;
  return cachedFactors;
}

/** Raw and calibrated fuel for one telemetry record. */
function computeFuel({ speed, fuelRate, dt, source }, factors) {
  const hours = dt / 3600.0;
  const distance = speed > 0 ? speed * hours : 0;
  // Without a flow value, assume 7.5 l/100km (the same rough guess as the RPM model)
  const src = fuelRate > 0 ? normalizeSource(source) : 'model';
  const rawLiters = fuelRate > 0 ? fuelRate * hours : (distance * 7.5) / 100.0;
  return {
    source: src,
    distance,
    rawLiters,
    liters: rawLiters * factors[src],
    fuelRate: fuelRate * factors[src]
  };
}

/** Adds the uncalibrated totals that the next refuel is compared with. */
async function addToCounters(fuels) {
  const totals = {};
  for (const f of fuels) {
    if (!totals[f.source]) totals[f.source] = { raw: 0, distance: 0 };
    totals[f.source].raw += f.rawLiters;
    totals[f.source].distance += f.distance;
    if (f.fuelRate > 0) lastSource = f.source;
  }
  for (const [source, t] of Object.entries(totals)) {
    if (t.raw === 0 && t.distance === 0) continue;
    await db.runAsync(
      `INSERT INTO fuel_counters (source, raw_liters, distance_km) VALUES (?, ?, ?)
       ON CONFLICT(source) DO UPDATE SET
         raw_liters = raw_liters + excluded.raw_liters,
         distance_km = distance_km + excluded.distance_km`,
      [source, t.raw, t.distance]
    );
  }
}

async function addRefuel(liters, isFull) {
  const rows = await db.allAsync(`SELECT * FROM fuel_counters`);
  const raw = { model: 0, load: 0, map: 0, maf: 0 };
  let distance = 0;
  for (const r of rows) {
    raw[r.source] = r.raw_liters;
    distance += r.distance_km;
  }
  await db.runAsync(
    `INSERT INTO refuels (liters, is_full, raw_model, raw_load, raw_map, raw_maf, distance_km) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [liters, isFull ? 1 : 0, raw.model, raw.load, raw.map, raw.maf, distance]
  );
  cachedFactors = null;
}

async function deleteRefuel(id) {
  const result = await db.runAsync(`DELETE FROM refuels WHERE id = ?`, [id]);
  cachedFactors = null;
  return result.changes > 0;
}

async function getStatus() {
  const { factors, refuels } = await evaluate();
  return {
    source: lastSource,
    factors: Object.fromEntries(SOURCES.map((s) => [s, Number(factors[s].toFixed(3))])),
    refuels: refuels.reverse().slice(0, 20)
  };
}

module.exports = { getFactors, computeFuel, addToCounters, addRefuel, deleteRefuel, getStatus };
