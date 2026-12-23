import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  badgeSpotlights,
  buildBadgeSpotlightMessage,
  isoWeekNumber,
  nextMilestoneHint,
  spotlightForDate
} from '../src/badge-spotlight.js';
import { buildTelegramPracticeSummary } from '../src/telegram-practice-receipts.js';
import { buildTelegramReminder, createTelegramReminderSender } from '../src/telegram-reminders.js';

describe('badge progress hints and weekly spotlight', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('computes the closest streak or total milestone hint across locales', () => {
    expect(nextMilestoneHint(5, 12, 'zh_TW')?.text).toBe('🎯 距離連續打卡 7 天還差 2 天，加油！');
    expect(nextMilestoneHint(5, 12, 'zh_CN')?.text).toBe('🎯 距离连续打卡 7 天还差 2 天，加油！');
    expect(nextMilestoneHint(5, 12, 'en')?.text).toBe('🎯 2 more days to reach a 7-day streak!');
    expect(nextMilestoneHint(1, 6, 'zh_TW')?.text).toBe(
      '🎯 距離累積打卡 7 天還差 1 天，繼續保持！'
    );
    expect(nextMilestoneHint(6, 6, 'en')?.text).toBe('🎯 1 more day to reach a 7-day streak!');
    expect(nextMilestoneHint(0, 0, 'zh_TW')).toBeNull();
    expect(nextMilestoneHint(400, 400, 'en')).toBeNull();
  });

  it('appends the milestone hint to shared Telegram/LINE practice receipt summaries', () => {
    const summary = buildTelegramPracticeSummary({
      date: '2026-12-23',
      action: 'regular',
      locale: 'zh_TW',
      methods: ['大雁初'],
      currentStreak: 5,
      totalDays: 10
    });
    expect(summary).toContain('🎯 距離連續打卡 7 天還差 2 天，加油！');
  });

  it('rotates through curated badges by ISO week across all locales', () => {
    const weekA = new Date('2026-12-21T02:00:00Z');
    const weekB = new Date('2026-12-28T02:00:00Z');
    expect(isoWeekNumber(weekB)).not.toBe(isoWeekNumber(weekA));
    expect(spotlightForDate(weekB).code).not.toBe(spotlightForDate(weekA).code);
    expect(badgeSpotlights.some((entry) => entry.code === 'combo_jinggong_7')).toBe(false);
    expect(badgeSpotlights.length).toBeGreaterThanOrEqual(8);
    expect(nextMilestoneHint(1, 9, 'zh_TW')?.text).toBe(
      '🎯 距離累積打卡 10 天還差 1 天，繼續保持！'
    );

    for (const locale of ['zh_TW', 'zh_CN', 'en'] as const) {
      expect(buildBadgeSpotlightMessage(locale, weekA)).toContain('🏆');
      expect(buildTelegramReminder(locale, 'badge_spotlight')).toContain('🏆');
    }
  });

  it('sends badge_spotlight with achievements WebApp button and one-tap pause button', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const send = createTelegramReminderSender('synthetic-token');
    await send('12345', 'en', 'badge_spotlight');

    const raw = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof raw !== 'string') throw new Error('Expected JSON body');
    const body = JSON.parse(raw) as {
      reply_markup: {
        inline_keyboard: Array<
          Array<{ text: string; web_app?: { url: string }; callback_data?: string }>
        >;
      };
    };
    expect(body.reply_markup.inline_keyboard).toHaveLength(2);
    expect(body.reply_markup.inline_keyboard[0]?.[0]?.web_app?.url).toBe(
      'https://checkin.baiyinqigong.org/telegram/achievements?lang=en'
    );
    expect(body.reply_markup.inline_keyboard[1]?.[0]?.callback_data).toBe('reminder:nudge_off');
  });

  it('migration 0103 enforces Monday 09:00-11:00 local window, weekly dedup, and SECURITY DEFINER', () => {
    const sql = readFileSync(
      new URL('../../../migrations/0103_telegram_badge_spotlight.sql', import.meta.url),
      'utf8'
    );
    expect(sql).toContain("'badge_spotlight'");
    expect(sql).toContain(
      'EXTRACT(ISODOW FROM (clock_timestamp() AT TIME ZONE s.timezone))::integer = 1'
    );
    expect(sql).toContain(
      'EXTRACT(HOUR FROM (clock_timestamp() AT TIME ZONE s.timezone))::integer IN (9, 10)'
    );
    expect(sql).toContain("to_char(w.local_date, 'IYYY-IW')");
    expect(sql).toContain('SECURITY DEFINER SET search_path = pg_catalog');
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION ops.queue_telegram_badge_spotlights(INTEGER) TO qigong_worker_runtime;'
    );
  });
});
