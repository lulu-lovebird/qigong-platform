import { uiText, uiTemplate, localeSchema } from './ui-localization.js';
import { randomUUID } from 'node:crypto';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';
import { buildBadgeSpotlightMessage } from './badge-spotlight.js';
import type { LearnerLocale } from './learner-locale.js';
export const telegramReminderWorkerEnabled = (value: string | undefined) =>
  z.enum(['true', 'false']).default('false').parse(value) === 'true';
export type ReminderAction =
  'read' | 'on' | 'off' | 'nudge_on' | 'nudge_off' | 'hour' | 'timezone' | 'preview';
export type TelegramReminderKind =
  'daily' | 'preview' | 'missed_1d' | 'missed_2d' | 'welcome_checkin' | 'badge_spotlight';
export const telegramReminderCallbackData = /^reminder:(on|nudge_off|nudge_on)$/;
const kindSchema = z.enum([
  'daily',
  'preview',
  'missed_1d',
  'missed_2d',
  'welcome_checkin',
  'badge_spotlight'
]);
export const parseTelegramReminder = (
  text: string
): { action: ReminderAction; value?: string } | null => {
  if (/^\/remindtest(?:@\w+)?\s*$/i.test(text)) return { action: 'preview' };
  const match = /^\/(?:reminder|remind)(?:@\w+)?(?:\s+(\S.*))?$/i.exec(text.trimEnd());
  if (!match) return null;
  const value = match[1] ?? '';
  if (!value) return { action: 'read' };
  if (/^(on|off)$/i.test(value)) return { action: value.toLowerCase() as 'on' | 'off' };
  const nudge = /^nudge\s+(on|off)$/i.exec(value);
  if (nudge) return { action: nudge[1]!.toLowerCase() === 'on' ? 'nudge_on' : 'nudge_off' };
  if (/^\d{1,2}$/.test(value) && Number(value) <= 23) return { action: 'hour', value };
  const zone = /^tz\s+(\S+)$/i.exec(value);
  return zone ? { action: 'timezone', value: zone[1]! } : null;
};
export const telegramReminderHelp = (locale: LearnerLocale) =>
  locale === 'en'
    ? '🔔 Use /reminder, /reminder on, /reminder off, /reminder 21, /reminder tz America/New_York or /remindtest.'
    : uiText(
        locale,
        '🔔 可用 /reminder、/reminder on、/reminder off、/reminder 21、/reminder tz Asia/Taipei 或 /remindtest。'
      );
const settings = z.object({
  enabled: z.boolean(),
  nudgeEnabled: z.boolean().optional(),
  hour: z.number().int().min(0).max(23),
  timezone: z.string(),
  revision: z.number().int(),
  previewQueued: z.boolean(),
  replayed: z.boolean()
});
export const handleTelegramReminder = async (
  pool: Pool,
  requestId: string,
  update: number,
  subject: string,
  locale: LearnerLocale,
  text: string
) => {
  const command = parseTelegramReminder(text);
  if (!command) return telegramReminderHelp(locale);
  try {
    const result = await withRequestContext(pool, 'qigong_api_runtime', { requestId }, (client) =>
      client.query<{ data: unknown }>(
        'SELECT platform.telegram_reminder_command($1,$2,$3,$4) data',
        [update, subject, command.action, command.value ?? null]
      )
    );
    const data = settings.parse(result.rows[0]?.data);
    if (data.replayed) return null;
    if (data.previewQueued)
      return locale === 'en'
        ? '🔔 Your reminder preview is queued. Delivery requires the reminder worker to be enabled.'
        : uiText(locale, '🔔 本人提醒預覽已排入佇列，需提醒排程啟用才會發送。');
    const hour = String(data.hour).padStart(2, '0') + ':00';
    return (
      (locale === 'en'
        ? `🔔 Your check-in reminders\nStatus: ${data.enabled ? 'On' : 'Off'}\nTime: ${hour}\nTime zone: ${data.timezone}\nReminders are sent even after check-in.`
        : uiTemplate(
            locale
          )`🔔 你的打卡提醒設定\n狀態：${data.enabled ? uiText(locale, '已開啟') : uiText(locale, '已關閉')}\n時間：${hour}\n時區：${data.timezone}\n已打卡仍會提醒。`) +
      '\n\n' +
      telegramReminderHelp(locale)
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'reminder preview rate limited')
      return locale === 'en'
        ? 'Please wait five minutes before another preview.'
        : uiText(locale, '請間隔五分鐘後再測試提醒。');
    if (error instanceof Error && error.message === 'invalid reminder timezone')
      return locale === 'en'
        ? 'Unknown IANA time zone. Use /reminder tz America/New_York.'
        : uiText(locale, '無效的 IANA 時區，請用 /reminder tz Asia/Taipei。');
    if (error instanceof Error && error.message === 'reminder access unavailable')
      return locale === 'en'
        ? 'Reminders require an approved, active learner and current privacy acceptance.'
        : uiText(locale, '提醒限已核准、有效且已完成必要隱私同意的學員。');
    throw new Error('Telegram reminder settings unavailable');
  }
};
export const handleTelegramReminderCallback = async (
  pool: Pool,
  requestId: string,
  update: number,
  subject: string,
  locale: LearnerLocale,
  action: 'on' | 'nudge_off' | 'nudge_on'
): Promise<string | null> => {
  try {
    const result = await withRequestContext(pool, 'qigong_api_runtime', { requestId }, (client) =>
      client.query<{ data: unknown }>(
        'SELECT platform.telegram_reminder_command($1,$2,$3,NULL) data',
        [update, subject, action]
      )
    );
    const data = settings.parse(result.rows[0]?.data);
    if (data.replayed) return null;
    if (action === 'nudge_off') {
      return locale === 'en'
        ? '🔕 Missed-day and weekly badge reminders paused. Use /reminder nudge on anytime to turn them back on.'
        : locale === 'zh_CN'
          ? '🔕 已暂停未打卡与每周徽章提醒。之后随时可输入 /reminder nudge on 重新开启。'
          : '🔕 已暫停未打卡與每週徽章提醒。之後隨時可輸入 /reminder nudge on 重新開啟。';
    }
    if (action === 'nudge_on') {
      return locale === 'en'
        ? '🔔 Missed-day reminders turned on (20:00–22:00 local time if you have not checked in).'
        : locale === 'zh_CN'
          ? '🔔 已开启未打卡提醒（当地时间 20:00–22:00，当天未打卡才会提醒）。'
          : '🔔 已開啟未打卡提醒（當地時間 20:00–22:00，當天未打卡才會提醒）。';
    }
    const hour = String(data.hour).padStart(2, '0') + ':00';
    return locale === 'en'
      ? `🔔 Daily check-in reminder turned on (${hour}, ${data.timezone}). Use /reminder off to pause.`
      : locale === 'zh_CN'
        ? `🔔 已开启每日打卡提醒（${hour}，${data.timezone}）。输入 /reminder off 可关闭。`
        : `🔔 已開啟每日打卡提醒（${hour}，${data.timezone}）。輸入 /reminder off 可關閉。`;
  } catch (error) {
    if (error instanceof Error && error.message === 'reminder access unavailable')
      return locale === 'en'
        ? 'Reminders require an approved, active learner and current privacy acceptance.'
        : uiText(locale, '提醒限已核准、有效且已完成必要隱私同意的學員。');
    throw new Error('Telegram reminder settings unavailable');
  }
};
export type TelegramReminderSender = (
  recipient: string,
  locale: LearnerLocale,
  kind?: TelegramReminderKind
) => Promise<void>;
export const buildTelegramReminder = (
  locale: LearnerLocale,
  kind: TelegramReminderKind = 'daily'
) => {
  if (kind === 'badge_spotlight') {
    return buildBadgeSpotlightMessage(locale);
  }
  if (kind === 'missed_1d') {
    return locale === 'en'
      ? '🔔 You practised yesterday — keep your momentum going today! Even a few minutes counts as a check-in.'
      : locale === 'zh_CN'
        ? '🔔 昨天刚练完功，今天也来动一下吧！短短几分钟也算一次打卡喔。'
        : '🔔 昨天剛練完功，今天也來動一下吧！短短幾分鐘也算一次打卡喔。';
  }
  if (kind === 'missed_2d') {
    return locale === 'en'
      ? '🔔 We have not seen a check-in for two days. Have a few minutes to practise together today?'
      : locale === 'zh_CN'
        ? '🔔 已经两天没看到你打卡啰～今天有空一起练一段吗？'
        : '🔔 已經兩天沒看到你打卡囉～今天有空一起練一段嗎？';
  }
  if (kind === 'welcome_checkin') {
    return locale === 'en'
      ? '🔔 Welcome to Bai Yin Qigong Check-in Buddy! You have not logged your first check-in yet — tap below to get started.'
      : locale === 'zh_CN'
        ? '🔔 欢迎加入白雁气功打卡小帮手！你还没完成第一次打卡，点下方按钮就能马上开始啰。'
        : '🔔 歡迎加入白雁氣功打卡小幫手！你還沒完成第一次打卡，點下方按鈕就能馬上開始囉。';
  }
  return locale === 'en'
    ? '🔔 Time for qigong practice! Complete your check-in and keep your rhythm going.'
    : uiText(locale, '🔔 氣功時間到了！記得完成打卡，守住你的練功節奏。');
};
export const createTelegramReminderSender =
  (token: string): TelegramReminderSender =>
  async (recipient, locale, kind = 'daily') => {
    const isNudge =
      kind === 'missed_1d' ||
      kind === 'missed_2d' ||
      kind === 'welcome_checkin' ||
      kind === 'badge_spotlight';
    const primaryButton =
      kind === 'badge_spotlight'
        ? {
            text: locale === 'en' ? '🏆 View my achievements' : '🏆 查看我的成就',
            web_app: {
              url: 'https://checkin.baiyinqigong.org/telegram/achievements?lang=' + locale
            }
          }
        : {
            text: locale === 'en' ? '✅ Start check-in' : uiText(locale, '✅ 開始打卡'),
            web_app: {
              url: 'https://checkin.baiyinqigong.org/telegram/checkin?lang=' + locale
            }
          };
    const inlineKeyboard = [
      [primaryButton],
      ...(isNudge
        ? [
            [
              {
                text:
                  locale === 'en'
                    ? '🔕 Pause these reminders'
                    : locale === 'zh_CN'
                      ? '🔕 暂停这类提醒'
                      : '🔕 暫停這類提醒',
                callback_data: 'reminder:nudge_off'
              }
            ]
          ]
        : [])
    ];
    try {
      const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          chat_id: recipient,
          text: buildTelegramReminder(locale, kind),
          link_preview_options: { is_disabled: true },
          reply_markup: { inline_keyboard: inlineKeyboard }
        }),
        signal: AbortSignal.timeout(5000)
      });
      const body: unknown = await response.json();
      if (!response.ok || !body || typeof body !== 'object' || !('ok' in body) || body.ok !== true)
        throw Error('Unaccepted');
    } catch {
      throw Error('Telegram reminder delivery failed');
    }
  };
export const deliverTelegramReminders = async (
  pool: Pool,
  sender: TelegramReminderSender,
  onError: (error: Error, id: string) => void
) => {
  const query = <Row extends Record<string, unknown>>(sql: string, values: unknown[] = []) =>
    withRequestContext(pool, 'qigong_worker_runtime', { requestId: randomUUID() }, (c) =>
      c.query<Row>(sql, values)
    );
  await query('SELECT ops.queue_telegram_reminders(100)');
  await query('SELECT ops.queue_telegram_nudges(100)');
  await query('SELECT ops.queue_telegram_badge_spotlights(100)');
  const jobs = await query<{
    id: string;
    lease_id: string;
    recipient: string;
    locale: unknown;
    kind: unknown;
  }>('SELECT * FROM ops.claim_telegram_reminders(25)');
  const deliver = async (job: (typeof jobs.rows)[number]) => {
    let sent = false;
    try {
      const allowed = await query<{ allowed: boolean }>(
        'SELECT ops.telegram_reminder_allowed($1,$2) allowed',
        [job.id, job.lease_id]
      );
      if (!allowed.rows[0]?.allowed) throw Error('Unavailable');
      if (!/^\d{1,20}$/.test(job.recipient)) throw Error('Invalid recipient');
      await sender(
        job.recipient,
        localeSchema.parse(job.locale),
        kindSchema.parse(job.kind ?? 'daily')
      );
      sent = true;
    } catch {
      onError(new Error('Telegram reminder delivery failed'), job.id);
    }
    const finish = await query<{ accepted: boolean }>(
      'SELECT ops.finish_telegram_reminder($1,$2,$3) accepted',
      [job.id, job.lease_id, sent]
    );
    if (!finish.rows[0]?.accepted)
      onError(new Error('Telegram reminder lease unavailable'), job.id);
  };
  for (let offset = 0; offset < jobs.rows.length; offset += 5)
    await Promise.all(jobs.rows.slice(offset, offset + 5).map(deliver));
  return jobs.rows.length;
};
