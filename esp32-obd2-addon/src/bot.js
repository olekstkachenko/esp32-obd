const { Telegraf } = require('telegraf');
const config = require('./config');
const { isTelegramUserAllowed } = require('./auth');
const { buildTripReport } = require('./services/reportService');

let bot = null;

// Item titles are typed by the user and may contain Markdown characters
const escapeMarkdown = (text) => String(text).replace(/[_*`\[]/g, '\\$&');

function createBot() {
  if (!config.TELEGRAM_BOT_TOKEN) {
    console.log("ℹ️ TELEGRAM_BOT_TOKEN not provided, skipping Telegraf bot initialization.");
    return null;
  }

  bot = new Telegraf(config.TELEGRAM_BOT_TOKEN);

  bot.use((ctx, next) => {
    if (ctx.from && isTelegramUserAllowed(ctx.from.id)) return next();
    if (ctx.from && ctx.message) {
      return ctx.reply(`⛔ Доступ закрито. Ваш Telegram ID: ${ctx.from.id}\nЯкщо це ваш бот, додайте цей ID у параметр telegram_allowed_ids і перезапустіть сервер.`);
    }
  });

  bot.start((ctx) => {
    if (!config.WEBAPP_URL) {
      return ctx.reply('🚗 Вітаю! Щоб відкривати графіки з Telegram, вкажіть адресу сервера в параметрі webapp_url.');
    }
    ctx.reply('🚗 Вітаю в OBD2 Дашборді! Натисніть кнопку нижче, щоб відкрити графіки:', {
      reply_markup: {
        inline_keyboard: [
          [{ text: '📊 Відкрити OBD2 Графіки', web_app: { url: config.WEBAPP_URL } }]
        ]
      }
    });
  });

  bot.command('status', (ctx) => {
    ctx.reply('✅ OBD2 Backend працює у штатному режимі.');
  });

  bot.command('service', async (ctx) => {
    try {
      const db = require('./db');
      const baseSetting = await db.getAsync("SELECT value FROM settings WHERE key = 'odometer_base'");
      const baseOdo = baseSetting ? (parseFloat(baseSetting.value) || 0) : 215000;
      const tripsSum = await db.getAsync("SELECT SUM(distance_km) as total_dist FROM trips");
      const totalTripsDist = (tripsSum && tripsSum.total_dist) ? parseFloat(tripsSum.total_dist) : 0;
      const curOdo = Math.round((baseOdo + totalTripsDist) * 10) / 10;

      const items = await db.allAsync("SELECT * FROM service_items ORDER BY id ASC");
      let msg = `🛠️ *Сервісна книжка Pajero 4*\n🚗 Поточний одометр: *${curOdo.toLocaleString('uk-UA')} км*\n\n`;

      for (const it of (items || [])) {
        const lastOdo = it.last_service_odometer || 0;
        const kmSince = Math.max(0, Math.round(curOdo - lastOdo));
        const kmRem = it.interval_km - kmSince;
        let icon = '🟢';
        if (kmRem <= 0) icon = '🔴';
        else if (kmRem <= it.interval_km * 0.2) icon = '🟡';

        msg += `${icon} *${escapeMarkdown(it.title)}*\n`;
        msg += `   ├ Залишок: *${kmRem > 0 ? kmRem.toLocaleString('uk-UA') + ' км' : 'ПРОСТРОЧЕНО (' + Math.abs(kmRem) + ' км)'}*\n`;
        msg += `   └ Інтервал: ${it.interval_km.toLocaleString('uk-UA')} км (остання заміна: ${lastOdo.toLocaleString('uk-UA')} км)\n\n`;
      }

      await ctx.replyWithMarkdown(msg);
    } catch(err) {
      await ctx.reply('❌ Помилка отримання даних сервісу: ' + err.message);
    }
  });

  const replyWithReport = (period) => async (ctx) => {
    try {
      await ctx.replyWithMarkdown(await buildTripReport(period));
    } catch(err) {
      await ctx.reply('❌ Помилка формування звіту: ' + err.message);
    }
  };
  bot.command('report', replyWithReport('month'));
  bot.command('today', replyWithReport('today'));

  bot.catch((err) => console.error('❌ Telegram bot error:', err.message));

  return bot;
}

function initBot() {
  if (!createBot()) return null;

  // Clear stuck webhooks before launching polling
  const https = require('https');
  const deleteWebhookUrl = `https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/deleteWebhook?drop_pending_updates=true`;
  https.get(deleteWebhookUrl, (res) => {
    let data = '';
    res.on('data', chunk => data += chunk);
    res.on('end', () => {
      console.log('🤖 Telegram Webhook cleared. Starting bot polling...');
      bot.launch().catch(err => {
        console.error('❌ Failed to launch Telegraf bot:', err.message);
      });
    });
  }).on('error', (err) => {
    console.warn('⚠️ Could not clear Telegram webhook:', err.message);
    bot.launch().catch(() => {});
  });

  return bot;
}

/** Sends a message to every allowed user. Returns how many received it. */
async function sendToAllowedUsers(markdown) {
  if (!bot) throw new Error('Telegram-бот не налаштований: вкажіть telegram_bot_token');
  if (config.TELEGRAM_ALLOWED_IDS.length === 0) throw new Error('Немає отримувачів: вкажіть telegram_allowed_ids');

  const results = await Promise.allSettled(
    config.TELEGRAM_ALLOWED_IDS.map((id) => bot.telegram.sendMessage(id, markdown, { parse_mode: 'Markdown' }))
  );
  const failed = results.filter((r) => r.status === 'rejected');
  failed.forEach((r) => console.error('❌ Telegram send failed:', r.reason.message));
  if (failed.length === results.length) {
    throw new Error(`Telegram не прийняв повідомлення (${failed[0].reason.message}). Перевірте ID і чи натиснули ви /start у боті`);
  }
  return results.length - failed.length;
}

function stopBot() {
  if (bot) {
    console.log('🤖 Stopping Telegraf bot...');
    bot.stop('SIGTERM');
  }
}

module.exports = {
  createBot,
  sendToAllowedUsers,
  initBot,
  stopBot
};
