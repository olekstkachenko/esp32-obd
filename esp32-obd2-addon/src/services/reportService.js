const db = require('../db');

const PERIODS = {
  today: { name: 'за сьогодні', where: `DATE(start_time, 'localtime') = DATE('now', 'localtime')` },
  week: { name: 'за 7 днів', where: `DATE(start_time) >= DATE('now', '-7 days')` },
  month: { name: 'за 30 днів', where: `DATE(start_time) >= DATE('now', '-30 days')` },
  all: { name: 'за весь час', where: '1=1' }
};

/** Trip report as a Telegram Markdown message. */
async function buildTripReport(period) {
  const { name, where } = PERIODS[period];
  const stats = await db.getAsync(`
    SELECT COUNT(*) as count,
           COALESCE(SUM(distance_km), 0) as dist,
           COALESCE(SUM(strftime('%s', COALESCE(end_time, 'now')) - strftime('%s', start_time)), 0) as duration,
           COALESCE(SUM(fuel_liters), 0) as fuel,
           COALESCE(AVG(NULLIF(avg_speed, 0)), 0) as speed,
           COALESCE(MAX(max_speed), 0) as max_speed
    FROM trips
    WHERE ${where}
  `);

  const title = `📊 *Звіт про поїздки Pajero 4 (${name})*\n\n`;
  if (stats.count === 0) return title + '🚗 Збережених поїздок немає.';

  const setting = await db.getAsync("SELECT value FROM settings WHERE key = 'fuel_price'");
  const price = parseFloat(setting && setting.value) || 58.50;
  const dist = Math.round(stats.dist * 10) / 10;
  const fuel = Math.round(stats.fuel * 10) / 10;
  const cost = Math.round(stats.fuel * price);
  const l100 = stats.dist > 0 ? (stats.fuel / stats.dist * 100).toFixed(1) : '0.0';
  const costPerKm = stats.dist > 0 ? (stats.fuel * price / stats.dist).toFixed(2) : '0.00';
  const minutes = Math.floor(stats.duration / 60);
  const duration = minutes >= 60 ? `${Math.floor(minutes / 60)} год ${minutes % 60} хв` : `${minutes} хв`;

  return title +
    `🔢 Кількість поїздок: *${stats.count}*\n` +
    `🛣️ Загальний пробіг: *${dist.toLocaleString('uk-UA')} км*\n` +
    `⏱️ Час у дорозі: *${duration}*\n` +
    `⛽ Витрачено пального: *${fuel} л* (в середньому *${l100} л/100км*)\n` +
    `💰 Витрати на пальне: *${cost.toLocaleString('uk-UA')} грн* (~${costPerKm} грн/км)\n` +
    `⚡ Сер. швидкість: *${Math.round(stats.speed)} км/год* (макс: *${Math.round(stats.max_speed)} км/год*)`;
}

module.exports = { PERIODS, buildTripReport };
