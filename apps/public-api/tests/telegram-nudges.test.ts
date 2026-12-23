import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildTelegramReminder,
  createTelegramReminderSender,
  parseTelegramReminder,
  telegramReminderCallbackData
} from '../src/telegram-reminders.js';

describe('Telegram missed-day and welcome check-in nudges', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds localized copy for missed_1d, missed_2d, welcome_checkin, and daily', () => {
    for (const locale of ['zh_TW', 'zh_CN', 'en'] as const) {
      expect(buildTelegramReminder(locale, 'daily').length).toBeGreaterThan(10);
      expect(buildTelegramReminder(locale, 'missed_1d').length).toBeGreaterThan(10);
      expect(buildTelegramReminder(locale, 'missed_2d').length).toBeGreaterThan(10);
      expect(buildTelegramReminder(locale, 'welcome_checkin').length).toBeGreaterThan(10);
    }
    expect(buildTelegramReminder('zh_TW', 'missed_1d')).toContain('昨天剛練完功');
    expect(buildTelegramReminder('zh_TW', 'missed_2d')).toContain('兩天');
    expect(buildTelegramReminder('zh_TW', 'welcome_checkin')).toContain('第一次打卡');
    expect(buildTelegramReminder('zh_CN', 'missed_1d')).toContain('昨天刚练完功');
    expect(buildTelegramReminder('en', 'missed_1d')).toContain('practised yesterday');
    expect(buildTelegramReminder('en', 'missed_2d')).toContain('two days');
    expect(buildTelegramReminder('en', 'welcome_checkin')).toContain('first check-in');
  });

  it('attaches one-tap pause button only on nudge messages', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const send = createTelegramReminderSender('synthetic-token');

    await send('12345', 'zh_TW', 'daily');
    const dailyRaw = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof dailyRaw !== 'string') throw new Error('Expected JSON body');
    const dailyBody = JSON.parse(dailyRaw) as {
      reply_markup: { inline_keyboard: Array<Array<Record<string, unknown>>> };
    };
    expect(dailyBody.reply_markup.inline_keyboard).toHaveLength(1);

    await send('12345', 'zh_TW', 'missed_1d');
    const nudgeRaw = fetchMock.mock.calls[1]?.[1]?.body;
    if (typeof nudgeRaw !== 'string') throw new Error('Expected JSON body');
    const nudgeBody = JSON.parse(nudgeRaw) as {
      reply_markup: { inline_keyboard: Array<Array<Record<string, unknown>>> };
    };
    expect(nudgeBody.reply_markup.inline_keyboard).toHaveLength(2);
    expect(nudgeBody.reply_markup.inline_keyboard[1]?.[0]?.callback_data).toBe(
      'reminder:nudge_off'
    );
    expect(nudgeBody.reply_markup.inline_keyboard[1]?.[0]?.text).toBe('🔕 暫停這類提醒');
  });

  it('matches only allowlisted reminder callback_data values', () => {
    expect(telegramReminderCallbackData.exec('reminder:on')?.[1]).toBe('on');
    expect(telegramReminderCallbackData.exec('reminder:nudge_off')?.[1]).toBe('nudge_off');
    expect(telegramReminderCallbackData.exec('reminder:nudge_on')?.[1]).toBe('nudge_on');
    expect(telegramReminderCallbackData.exec('reminder:off')).toBeNull();
    expect(telegramReminderCallbackData.exec('reminder:hour:21')).toBeNull();
    expect(telegramReminderCallbackData.exec('other:on')).toBeNull();
    expect(parseTelegramReminder('/reminder nudge on')).toEqual({ action: 'nudge_on' });
    expect(parseTelegramReminder('/reminder nudge off')).toEqual({ action: 'nudge_off' });
  });

  it('migration 0101 enforces 20:00-22:00 local window, opt-out default, and no-send after check-in', () => {
    const sql = readFileSync(
      new URL('../../../migrations/0101_telegram_nudge_reminders.sql', import.meta.url),
      'utf8'
    );
    expect(sql).toContain('ADD COLUMN nudge_enabled BOOLEAN NOT NULL DEFAULT TRUE');
    expect(sql).toContain(
      "CHECK (kind IN ('daily', 'preview', 'missed_1d', 'missed_2d', 'welcome_checkin'))"
    );
    expect(sql).toContain(
      'EXTRACT(HOUR FROM (clock_timestamp() AT TIME ZONE s.timezone))::integer IN (20, 21)'
    );
    expect(sql).toContain('WHERE c.last_date IS NULL OR c.last_date < c.local_date');
    expect(sql).toContain('AND NOT s.enabled');
    expect(sql).toContain("'welcome_checkin:once'");
    expect(sql).toContain(
      'EXISTS (SELECT 1 FROM pg_timezone_names tz WHERE tz.name = p.practice_timezone)'
    );
    expect(sql).toContain('AND a.external_subject_id = w.subject');
    expect(sql).toContain('SECURITY DEFINER SET search_path = pg_catalog');
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION ops.queue_telegram_nudges(INTEGER) TO qigong_worker_runtime;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION ops.claim_telegram_reminders(INTEGER) TO qigong_worker_runtime;'
    );
  });
});
