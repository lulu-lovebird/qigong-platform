// @ts-check
/**
 * Syncs Telegram Bot menu commands via Bot API `setMyCommands` (default, en, zh).
 * Reads `TELEGRAM_ONBOARDING_BOT_TOKEN` from environment variables only; never prints secrets.
 * Usage: node scripts/set-telegram-commands.mjs [--dry-run]
 */

/** @typedef {{ command: string; description: string }} BotCommand */

/** @type {ReadonlyArray<BotCommand>} */
const EN_COMMANDS = Object.freeze([
  { command: 'start', description: '🌱 Get started / Apply to join' },
  { command: 'checkin', description: '✅ Practice check-in' },
  { command: 'leaderboard', description: '🏆 Regional leaderboard' },
  { command: 'methods', description: '📈 Practice analysis' },
  { command: 'achievements', description: '🏮 Achievements & check-in history' },
  { command: 'journal', description: '📝 Practice journal & sharing' },
  { command: 'privacy', description: '🔒 Privacy notice & consent settings' },
  { command: 'language', description: '🌐 Set interface language' },
  { command: 'reminder', description: '🔔 Practice reminder settings' },
  { command: 'remindtest', description: '🧪 Send a test reminder' }
]);

/** @type {ReadonlyArray<BotCommand>} */
const ZH_COMMANDS = Object.freeze([
  { command: 'start', description: '🌱 開始使用／申請加入' },
  { command: 'checkin', description: '✅ 練功打卡' },
  { command: 'leaderboard', description: '🏆 地區排行榜' },
  { command: 'methods', description: '📈 功法分析' },
  { command: 'achievements', description: '🏮 成就與打卡紀錄' },
  { command: 'journal', description: '📝 練功心得與社群分享' },
  { command: 'privacy', description: '🔒 隱私說明與同意設定' },
  { command: 'language', description: '🌐 設定介面語言' },
  { command: 'reminder', description: '🔔 打卡提醒設定' },
  { command: 'remindtest', description: '🧪 測試本人提醒' }
]);

/** @type {ReadonlyArray<{ label: string; scope: { type: 'default' }; languageCode?: string; commands: ReadonlyArray<BotCommand> }>} */
const COMMAND_TARGETS = Object.freeze([
  { label: 'default', scope: { type: 'default' }, commands: EN_COMMANDS },
  { label: 'en', scope: { type: 'default' }, languageCode: 'en', commands: EN_COMMANDS },
  { label: 'zh', scope: { type: 'default' }, languageCode: 'zh', commands: ZH_COMMANDS }
]);

/**
 * Call a Telegram Bot API JSON endpoint without exposing the bot token in errors.
 * @param {string} token
 * @param {string} method
 * @param {Record<string, unknown>} payload
 */
async function callTelegramApi(token, method, payload) {
  /** @param {string} text */
  const scrub = (text) => text.replaceAll(token, '[REDACTED]');
  let response;
  /** @type {unknown} */
  let raw;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok) {
      throw new Error(`Telegram ${method} returned HTTP ${response.status}`);
    }
    raw = await response.json();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'network error';
    throw new Error(
      scrub(
        message.startsWith('Telegram ') ? message : `Telegram ${method} request failed: ${message}`
      )
    );
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`Telegram ${method} returned an invalid response payload`);
  }
  /** @type {{ ok?: boolean; result?: unknown; description?: string }} */
  const data = raw;
  if (!data.ok) {
    throw new Error(
      `Telegram ${method} rejected: ${scrub(String(data.description ?? 'unknown error'))}`
    );
  }
  return data.result;
}

/**
 * Verify that `getMyCommands` matches the expected command list regardless of JSON key ordering.
 * @param {unknown} actual
 * @param {ReadonlyArray<BotCommand>} expected
 */
function commandsMatch(actual, expected) {
  if (!Array.isArray(actual) || actual.length !== expected.length) return false;
  return actual.every((item, index) => {
    const want = expected[index];
    return (
      typeof item === 'object' &&
      item !== null &&
      item.command === want?.command &&
      item.description === want?.description
    );
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--dry-run')) {
    throw new Error('Usage: node scripts/set-telegram-commands.mjs [--dry-run]');
  }
  const dryRun = args.includes('--dry-run');

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          targets: COMMAND_TARGETS.map((target) => ({
            label: target.label,
            scope: target.scope,
            ...(target.languageCode ? { language_code: target.languageCode } : {}),
            commands: target.commands
          }))
        },
        null,
        2
      )
    );
    return;
  }

  const token = process.env.TELEGRAM_ONBOARDING_BOT_TOKEN?.trim();
  if (!token) {
    throw new Error('TELEGRAM_ONBOARDING_BOT_TOKEN is required (pass via environment or bws)');
  }
  if (!/^\d+:[A-Za-z0-9_-]{20,}$/.test(token)) {
    throw new Error('TELEGRAM_ONBOARDING_BOT_TOKEN format is invalid');
  }

  const results = [];
  for (const target of COMMAND_TARGETS) {
    const setPayload = {
      scope: target.scope,
      ...(target.languageCode ? { language_code: target.languageCode } : {}),
      commands: target.commands
    };
    await callTelegramApi(token, 'setMyCommands', setPayload);

    const getPayload = {
      scope: target.scope,
      ...(target.languageCode ? { language_code: target.languageCode } : {})
    };
    const actual = await callTelegramApi(token, 'getMyCommands', getPayload);
    if (!commandsMatch(actual, target.commands)) {
      throw new Error(`Verification mismatch for ${target.label}`);
    }
    results.push({ label: target.label, count: target.commands.length, verified: true });
  }

  console.log(JSON.stringify({ ok: true, results }));
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
