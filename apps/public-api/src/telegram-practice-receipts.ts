import { localeSchema, uiText, uiTemplate } from './ui-localization.js';
import { randomUUID } from 'node:crypto';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';
import { resolveBadgeIcon } from './badge-icons.js';
import { nextMilestoneHint } from './badge-spotlight.js';
import { legacyBadgeDisplayName } from './legacy-badge-names.js';
import { resolveGuidanceImageUrl, resolveGuidancePublicOrigin } from './guidance-images.js';
import { ownLogValue } from './log-privacy.js';
import {
  logReceiptStage,
  observeReceiptClaim,
  observeReceiptGate,
  receiptTransportFailure,
  ReceiptProviderError,
  retryHintSeconds
} from './receipt-delivery-observability.js';

const payloadSchema = z.object({
  date: z.iso.date(),
  action: z.enum(['regular', 'makeup', 'corrected']),
  locale: localeSchema,
  methods: z.array(z.string()).min(1).max(30),
  currentStreak: z.number().int().nonnegative(),
  totalDays: z.number().int().nonnegative(),
  unlockedBadges: z
    .array(
      z
        .object({
          code: z.string().min(1).max(80),
          name: z.string().min(1),
          icon: z.string().nullable().optional(),
          period: z.string().min(1).max(80),
          ruleVersion: z.number().int().positive().optional()
        })
        .passthrough()
    )
    .default([]),
  guidance: z
    .object({
      campaignTitle: z.string().optional(),
      title: z.string().nullable().optional(),
      content: z.string(),
      inspirationImageUrl: z.string().nullable().optional(),
      groupGuideText: z.string().nullable().optional(),
      groupGuideImageUrl: z.string().nullable().optional()
    })
    .optional()
});
export type TelegramPracticeSummary = z.infer<typeof payloadSchema>;
export type PracticeReceiptMessage =
  | { type: 'text'; text: string }
  | { type: 'image'; originalContentUrl: string; previewImageUrl: string };
export type TelegramPracticeSender = (
  recipient: string,
  text: string,
  messages?: PracticeReceiptMessage[]
) => Promise<void>;
interface Receipt extends Record<string, unknown> {
  id: string;
  lease_id: string;
  recipient: string;
  payload: unknown;
}
const chatText = (text: string, maximum: number): string => {
  if (text.length <= maximum) return text;
  let result = '';
  for (const character of text) {
    if (result.length + character.length > maximum - 1) break;
    result += character;
  }
  return result + '…';
};
export const buildTelegramPracticeSummary = (input: unknown) => {
  // Explicit allow-list: even a corrupted payload cannot append private notes or feelings.
  const data = payloadSchema.parse(input),
    english = data.locale === 'en';
  const title = english
    ? {
        regular: '✅ Check-in saved',
        makeup: '✅ Makeup check-in saved',
        corrected: '✅ Check-in updated'
      }[data.action]
    : {
        regular: uiText(data.locale, '✅ 打卡成功'),
        makeup: uiText(data.locale, '✅ 補登成功'),
        corrected: uiText(data.locale, '✅ 打卡已修改')
      }[data.action];
  const methods = data.methods
    .map((name) => uiText(data.locale, name))
    .map((name) => [...name].slice(0, 55).join('') + ([...name].length > 55 ? '…' : ''))
    .join(english ? ', ' : '、');
  const baseLines = [
    title,
    (english ? 'Practice date: ' : uiText(data.locale, '練功日期：')) + data.date,
    (english ? 'Practice methods: ' : uiText(data.locale, '練習功法：')) + methods,
    english
      ? `🔥 Current streak: ${data.currentStreak} days`
      : uiTemplate(data.locale)`🔥 連續打卡：${data.currentStreak} 天`,
    english
      ? `⭐ Total practice: ${data.totalDays} days`
      : uiTemplate(data.locale)`⭐ 總打卡天數：${data.totalDays} 天`
  ];

  let message = chatText(baseLines.join('\n'), 3300);
  if (data.unlockedBadges.length) {
    message +=
      '\n' + (english ? '🎉 New achievements unlocked:' : uiText(data.locale, '🎉 新解鎖成就：'));
    let shown = 0;
    for (const badge of data.unlockedBadges) {
      const name = chatText(
        [...(legacyBadgeDisplayName(badge, data.locale) ?? badge.name)]
          .map((character) => {
            const point = character.codePointAt(0) ?? 0;
            return point < 32 || point === 127 || point === 0x2028 || point === 0x2029
              ? ' '
              : character;
          })
          .join(''),
        120
      );
      const period =
        badge.period === 'lifetime'
          ? ''
          : ' (' + badge.period + (!english && /^\d{4}$/.test(badge.period) ? '年' : '') + ')';
      const version = badge.ruleVersion && badge.ruleVersion > 1 ? ' · v' + badge.ruleVersion : '';
      const line = resolveBadgeIcon(badge.code, badge.icon) + ' ' + name + period + version;
      if (message.length + line.length + 1 + 120 > 4000) break;
      message += '\n' + line;
      shown++;
    }
    const remaining = data.unlockedBadges.length - shown;
    if (remaining)
      message +=
        '\n' +
        (english
          ? `${remaining} more — see My achievements.`
          : uiTemplate(data.locale)`其餘 ${remaining} 項請見「我的成就」。`);
  }
  if (data.guidance?.content) {
    const heading = data.guidance.title
      ? `💡【${chatText(data.guidance.title, 120)}】`
      : english
        ? '💡【Daily Guidance】'
        : uiText(data.locale, '💡【今日練功指引】');
    message += '\n' + ['--------------------------', heading, data.guidance.content].join('\n');
  }
  const milestone = nextMilestoneHint(data.currentStreak, data.totalDays, data.locale);
  if (milestone && message.length + milestone.text.length + 1 <= 4000) {
    message += '\n' + milestone.text;
  }

  // Shared by Telegram (4096) and LIFF text (5000): UTF-16-safe conservative limit.
  return chatText(message, 4000);
};
export const buildPracticeReceiptMessages = (
  input: unknown,
  publicOrigin = resolveGuidancePublicOrigin()
): PracticeReceiptMessage[] => {
  const data = payloadSchema.parse(input);
  const english = data.locale === 'en';
  const messages: PracticeReceiptMessage[] = [
    { type: 'text', text: buildTelegramPracticeSummary(data) }
  ];
  const img1 = resolveGuidanceImageUrl(data.guidance?.inspirationImageUrl, publicOrigin);
  if (img1) {
    messages.push({ type: 'image', originalContentUrl: img1, previewImageUrl: img1 });
  }
  const groupText = data.guidance?.groupGuideText?.trim();
  if (groupText) {
    const groupHeading = english
      ? '💬【Group Sharing Guide】'
      : uiText(data.locale, '💬【群組留言指南】');
    messages.push({
      type: 'text',
      text: chatText([groupHeading, groupText].join('\n'), 4000)
    });
  }
  const img2 = resolveGuidanceImageUrl(data.guidance?.groupGuideImageUrl, publicOrigin);
  if (img2) {
    messages.push({ type: 'image', originalContentUrl: img2, previewImageUrl: img2 });
  }
  return messages;
};
const postTelegramMethod = async (
  botToken: string,
  method: 'sendMessage' | 'sendPhoto',
  body: Record<string, unknown>
) => {
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000)
    });
  } catch (error) {
    throw new ReceiptProviderError(receiptTransportFailure(error));
  }
  // Do not add a body read for failed HTTP responses; it could block the lane.
  if (response.status === 429)
    throw new ReceiptProviderError(
      'rate_limited',
      0,
      retryHintSeconds(response.headers.get('retry-after'))
    );
  if (!response.ok)
    throw new ReceiptProviderError(
      response.status >= 500 ? 'provider_unavailable' : 'provider_rejected'
    );
  let result: unknown;
  try {
    result = await response.json();
  } catch (error) {
    const reason = receiptTransportFailure(error);
    throw new ReceiptProviderError(
      reason === 'timeout_unconfirmed' ? reason : 'response_unconfirmed'
    );
  }
  const accepted = ownLogValue(result, 'ok');
  if (accepted === true) return;
  if (accepted === false && ownLogValue(result, 'error_code') === 429)
    throw new ReceiptProviderError(
      'rate_limited',
      0,
      retryHintSeconds(ownLogValue(ownLogValue(result, 'parameters'), 'retry_after'))
    );
  throw new ReceiptProviderError(accepted === false ? 'provider_rejected' : 'response_unconfirmed');
};
export const createTelegramPracticeSender =
  (botToken: string): TelegramPracticeSender =>
  async (recipient, text, messages) => {
    let confirmedParts = 0;
    try {
      const items: PracticeReceiptMessage[] =
        messages && messages.length > 0 ? messages : [{ type: 'text', text }];
      for (const item of items) {
        if (item.type === 'image') {
          await postTelegramMethod(botToken, 'sendPhoto', {
            chat_id: recipient,
            photo: item.originalContentUrl
          });
        } else {
          await postTelegramMethod(botToken, 'sendMessage', {
            chat_id: recipient,
            text: item.text,
            link_preview_options: { is_disabled: true }
          });
        }
        confirmedParts++;
      }
    } catch (error) {
      if (error instanceof ReceiptProviderError)
        throw new ReceiptProviderError(error.reason, confirmedParts, error.retryAfterSeconds);
      throw new ReceiptProviderError('transport_unconfirmed', confirmedParts);
    }
  };
export const deliverTelegramPracticeReceipts = async (
  pool: Pool,
  sender: TelegramPracticeSender,
  onError: (error: Error, id: string) => void,
  batchSize = 3
) => {
  const query = <Row extends Record<string, unknown>>(sql: string, values: unknown[]) =>
    withRequestContext(pool, 'qigong_worker_runtime', { requestId: randomUUID() }, (client) =>
      client.query<Row>(sql, values)
    );
  const claimed = await observeReceiptClaim('telegram', () =>
    query<Receipt>('SELECT * FROM ops.claim_telegram_practice_receipts($1)', [batchSize])
  );
  const claimedAt = performance.now();
  for (const receipt of claimed.rows) {
    logReceiptStage('telegram', 'claimed_wait', claimedAt, 'ok');
    let delivered = false;
    try {
      const allowed = await observeReceiptGate(
        'telegram',
        'eligibility',
        () =>
          query<{ allowed: boolean }>(
            'SELECT ops.telegram_practice_receipt_allowed($1,$2) allowed',
            [receipt.id, receipt.lease_id]
          ),
        (result) => result.rows[0]?.allowed === true
      );
      if (!allowed.rows[0]?.allowed) throw new Error('Receipt unavailable');
      const sendStarted = performance.now();
      let sending = false;
      try {
        if (!/^[0-9]{1,20}$/.test(receipt.recipient)) throw new Error('Invalid recipient');
        const messages = buildPracticeReceiptMessages(receipt.payload);
        const text = buildTelegramPracticeSummary(receipt.payload);
        sending = true;
        await sender(receipt.recipient, text, messages);
        delivered = true;
        logReceiptStage('telegram', 'send', sendStarted, 'ok');
      } catch (error) {
        const provider = error instanceof ReceiptProviderError ? error : undefined;
        logReceiptStage(
          'telegram',
          'send',
          sendStarted,
          provider?.reason ?? (sending ? 'delivery_error' : 'invalid_payload'),
          provider ? { provider } : undefined
        );
        throw error;
      }
    } catch {
      onError(new Error('Telegram practice delivery failed'), receipt.id);
    }
    const finished = await observeReceiptGate(
      'telegram',
      'finish',
      () =>
        query<{ accepted: boolean }>(
          'SELECT ops.finish_telegram_practice_receipt($1,$2,$3) accepted',
          [receipt.id, receipt.lease_id, delivered]
        ),
      (result) => result.rows[0]?.accepted === true,
      delivered ? 'ok' : 'failure_recorded'
    );
    if (!finished.rows[0]?.accepted)
      onError(new Error('Telegram practice lease expired'), receipt.id);
  }
  return claimed.rows.length;
};
