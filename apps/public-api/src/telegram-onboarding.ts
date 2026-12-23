import { e164PhoneSchema } from './phone-e164.js';
import { localeSchema, uiText } from './ui-localization.js';
import { telegramProfileDisplayName, refreshVerifiedTelegramProfile } from './telegram-profile.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';
import { renderApplicationPage } from './application-page.js';
import { registerTelegramWorkspace } from './telegram-workspace.js';
import { registerLearnerJournalRoutes } from './journal-routes.js';
import { telegramFeatureButtons } from './telegram-feature-buttons.js';
import { helpLabel, helpUrl, isHelpCommand } from './learner-help-content.js';
import { createHelpReplyGuard } from './help-reply-guard.js';
import {
  beginChannelInvitation,
  channelInviteCommand,
  channelInviteTexts
} from './channel-invites.js';
import { registerChannelInvitePages } from './channel-invite-routes.js';
import { handleReviewNotificationBind } from './review-notifications.js';
import {
  createTelegramReviewTransport,
  handleTelegramLearnerReview,
  type TelegramReviewTransport
} from './telegram-learner-review.js';
import {
  handleTelegramReminder,
  handleTelegramReminderCallback,
  parseTelegramReminder,
  telegramReminderCallbackData
} from './telegram-reminders.js';
import { registerTelegramMiniapp } from './telegram-miniapp-auth.js';
import {
  beginLearnerPrivacy,
  learnerPrivacyReply,
  isLearnerPrivacyError
} from './learner-privacy-routes.js';
import { learnerPrivacyTexts } from './learner-privacy-locale.js';

import { learnerLocale, learnerTexts, localeQuery } from './learner-locale.js';
import {
  enrichPracticeHistory,
  isPracticeNoteConflict,
  practiceNoteSchema,
  savePracticeNote
} from './practice-notes.js';

const queryLocale = (query: unknown) => {
  const parsed = z.object({ lang: z.string().optional() }).safeParse(query);
  return learnerLocale(parsed.success ? parsed.data.lang : undefined);
};

const telegramChatUser = z.object({
  id: z.number().int().positive().safe(),
  first_name: z.string().min(1).max(255),
  last_name: z.string().max(255).optional(),
  username: z.string().optional(),
  is_bot: z.boolean().optional()
});

const telegramCallbackDataLocale = /^lang:(en|zh_TW|zh_CN)$/;

const telegramUpdate = z.object({
  update_id: z.number().int().nonnegative().safe(),
  message: z
    .object({
      chat: z.object({ id: z.number().int().safe(), type: z.string() }),
      from: telegramChatUser,
      text: z.string().optional(),
      date: z.number().int().positive().safe().optional()
    })
    .optional(),
  callback_query: z
    .object({
      id: z.string().min(1).max(256),
      from: telegramChatUser,
      message: z
        .object({
          chat: z.object({ id: z.number().int().safe(), type: z.string() }),
          from: z.object({
            id: z.number().int().positive().safe(),
            is_bot: z.boolean().optional()
          })
        })
        .optional(),
      data: z.string().max(64).optional()
    })
    .optional()
});

const applicationDetails = z.object({
  telegramReviewNoticeVersion: z.literal('telegram-learner-review-v1').optional(),
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  name: z.string().trim().min(1).max(150),
  email: z.email().max(254),
  phone: e164PhoneSchema,
  region: z.enum(['tw-general', 'my-general', 'sg-general', 'hk-general', 'other-general'])
});

export interface TelegramOnboardingCallbackButton {
  text: string;
  callbackData: string;
}

export interface TelegramOnboardingConfig {
  botToken: string;
  webhookSecret: string;
  regionCode: string;
  learnerReviewEnabled?: boolean;
  reviewTransport?: TelegramReviewTransport;
  sendMessage?: (
    chatId: number,
    text: string,
    buttons?: ReadonlyArray<{ text: string; url: string; webApp?: boolean }>
  ) => Promise<void>;
  sendLanguageButtons?: (
    chatId: number,
    text: string,
    buttons: ReadonlyArray<TelegramOnboardingCallbackButton>
  ) => Promise<void>;
  answerCallbackQuery?: (callbackQueryId: string, text?: string) => Promise<void>;
}

export const registerTelegramOnboarding = (
  app: FastifyInstance,
  pool: Pool,
  config: TelegramOnboardingConfig,
  inviteTarget?: string
) => {
  const learnerReviewEnabled = config.learnerReviewEnabled ?? false;
  registerChannelInvitePages(app, pool, 'telegram', config.webhookSecret, inviteTarget);
  const replyHelp = createHelpReplyGuard();
  const replyInvitation = createHelpReplyGuard();
  const replyLanguagePicker = createHelpReplyGuard();
  app.get('/telegram/apply', async (request, reply) =>
    reply
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header(
        'content-security-policy',
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
      )
      .type('text/html; charset=utf-8')
      .send(renderApplicationPage({ platform: 'telegram', locale: queryLocale(request.query) }))
  );
  registerTelegramMiniapp(app, pool, config.botToken);
  registerTelegramWorkspace(app, pool);
  registerLearnerJournalRoutes(app, pool);
  const postBotApi = async (method: string, payload: Record<string, unknown>) => {
    const response = await fetch(`https://api.telegram.org/bot${config.botToken}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error(`Telegram ${method} failed: ${response.status}`);
    const result: unknown = await response.json();
    if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== true)
      throw new Error('Telegram response not accepted');
  };
  const sendMessage =
    config.sendMessage ??
    (async (
      chatId: number,
      text: string,
      buttons?: ReadonlyArray<{ text: string; url: string; webApp?: boolean }>
    ) => {
      await postBotApi('sendMessage', {
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
        ...(buttons
          ? {
              reply_markup: {
                inline_keyboard: buttons.map((button) => [
                  button.webApp === false
                    ? { text: button.text, url: button.url }
                    : { text: button.text, web_app: { url: button.url } }
                ])
              }
            }
          : {})
      });
    });
  const sendLanguageButtons =
    config.sendLanguageButtons ??
    (async (
      chatId: number,
      text: string,
      buttons: ReadonlyArray<TelegramOnboardingCallbackButton>
    ) => {
      await postBotApi('sendMessage', {
        chat_id: chatId,
        text,
        link_preview_options: { is_disabled: true },
        reply_markup: {
          inline_keyboard: buttons.map((button) => [
            { text: button.text, callback_data: button.callbackData }
          ])
        }
      });
    });
  const answerCallbackQuery =
    config.answerCallbackQuery ??
    (async (callbackQueryId: string, text?: string) => {
      await postBotApi('answerCallbackQuery', {
        callback_query_id: callbackQueryId,
        ...(text ? { text } : {})
      });
    });
  const expectedBotId = config.botToken.split(':', 1)[0] ?? '';
  const applyLocaleUpdate = async (
    requestId: string,
    updateId: number,
    subject: number,
    selected: 'en' | 'zh_TW' | 'zh_CN'
  ) => {
    const change = await withRequestContext(pool, 'qigong_api_runtime', { requestId }, (client) =>
      client.query<{ changed: boolean }>(
        'SELECT platform.set_telegram_locale_from_update($1,$2,$3) AS changed',
        [updateId, String(subject), selected]
      )
    );
    return change.rows[0]?.changed === true;
  };
  const sendLocaleSavedMessage = async (
    chatId: number,
    selected: 'en' | 'zh_TW' | 'zh_CN',
    log: { warn: (obj: { err: unknown }, msg: string) => void }
  ) => {
    try {
      await sendMessage(chatId, learnerTexts(selected).languageSaved);
    } catch (err) {
      log.warn({ err }, 'Telegram language confirmation sendMessage failed');
    }
  };
  const reviewTransport = config.reviewTransport ?? createTelegramReviewTransport(config.botToken);
  app.post(
    '/telegram/onboarding/webhook',
    {
      bodyLimit: 32_768,
      onRequest: async (request, reply) => {
        // Authenticate before Fastify parses JSON, not merely before schema parsing.
        const incoming = request.headers['x-telegram-bot-api-secret-token'];
        const expected = Buffer.from(config.webhookSecret);
        const supplied = typeof incoming === 'string' ? Buffer.from(incoming) : Buffer.alloc(0);
        if (
          !expected.length ||
          supplied.length !== expected.length ||
          !timingSafeEqual(supplied, expected)
        )
          return reply.code(401).send({ error: 'invalid_telegram_webhook' });
      }
    },
    async (request, reply) => {
      try {
        if (
          await handleTelegramLearnerReview(
            pool,
            request.id,
            request.body,
            config.botToken.split(':')[0] ?? '',
            reviewTransport,
            learnerReviewEnabled
          )
        )
          return { ok: true };
      } catch {
        app.log.error({ requestId: request.id }, 'Private learner review unavailable');
        return reply.code(503).send({ error: 'learner_review_unavailable' });
      }
      const parsed = telegramUpdate.safeParse(request.body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_telegram_update' });
      const callback = parsed.data.callback_query;
      if (callback) {
        const callbackMessage = callback.message;
        const langMatch = callback.data ? telegramCallbackDataLocale.exec(callback.data) : null;
        const reminderMatch = callback.data
          ? telegramReminderCallbackData.exec(callback.data)
          : null;
        if (
          !callbackMessage ||
          callbackMessage.chat.type !== 'private' ||
          callbackMessage.chat.id !== callback.from.id ||
          callback.from.is_bot ||
          callbackMessage.from.is_bot !== true ||
          String(callbackMessage.from.id) !== expectedBotId ||
          (!langMatch && !reminderMatch)
        ) {
          return { ok: true };
        }
        if (reminderMatch) {
          const action = reminderMatch[1] as 'on' | 'nudge_off' | 'nudge_on';
          let replyText: string | null;
          try {
            const saved = await withRequestContext(
              pool,
              'qigong_api_runtime',
              { requestId: request.id },
              (c) =>
                c.query<{ locale: string }>(
                  "SELECT platform.get_identity_locale('telegram',$1) locale",
                  [String(callback.from.id)]
                )
            );
            const locale = learnerLocale(saved.rows[0]?.locale);
            replyText = await handleTelegramReminderCallback(
              pool,
              request.id,
              parsed.data.update_id,
              String(callback.from.id),
              locale,
              action
            );
          } catch {
            return reply.code(503).send({ error: 'telegram_reminder_unavailable' });
          }
          try {
            await answerCallbackQuery(callback.id);
          } catch (err) {
            request.log.warn({ err }, 'Telegram answerCallbackQuery failed');
          }
          if (replyText) {
            try {
              await sendMessage(callbackMessage.chat.id, replyText);
            } catch (err) {
              request.log.warn({ err }, 'Telegram reminder callback sendMessage failed');
            }
          }
          return { ok: true };
        }
        const selected = langMatch![1] as 'en' | 'zh_TW' | 'zh_CN';
        const changed = await applyLocaleUpdate(
          request.id,
          parsed.data.update_id,
          callback.from.id,
          selected
        );
        try {
          await answerCallbackQuery(callback.id);
        } catch (err) {
          request.log.warn({ err }, 'Telegram answerCallbackQuery failed');
        }
        if (changed) {
          await sendLocaleSavedMessage(callbackMessage.chat.id, selected, request.log);
        }
        return { ok: true };
      }
      const message = parsed.data.message;
      if (
        !message ||
        message.chat.type !== 'private' ||
        message.chat.id !== message.from.id ||
        message.from.is_bot
      ) {
        return { ok: true };
      }
      if (isHelpCommand(message.text)) {
        const age = message.date === undefined ? 0 : Math.floor(Date.now() / 1000) - message.date;
        if (age < -60 || age >= 86400) return { ok: true };
        try {
          await replyHelp(
            String(parsed.data.update_id),
            String(message.from.id),
            message.text ?? '',
            async () => {
              const saved = await withRequestContext(
                pool,
                'qigong_api_runtime',
                { requestId: request.id },
                (c) =>
                  c.query<{ locale: string }>(
                    "SELECT platform.get_identity_locale('telegram',$1) locale",
                    [String(message.from.id)]
                  )
              );
              const locale = learnerLocale(saved.rows[0]?.locale);
              await sendMessage(
                message.chat.id,
                helpLabel(locale) + '\n' + helpUrl('telegram', locale),
                [{ text: helpLabel(locale), url: helpUrl('telegram', locale), webApp: false }]
              );
            }
          );
          return { ok: true };
        } catch {
          return reply.code(503).send({ error: 'help_unavailable' });
        }
      }
      const displayName = telegramProfileDisplayName(message.from),
        proofTime = message.date,
        now = Math.floor(Date.now() / 1000);
      if (
        displayName &&
        proofTime !== undefined &&
        proofTime <= now + 60 &&
        proofTime >= now - 86400
      ) {
        try {
          await refreshVerifiedTelegramProfile(pool, request.id, {
            subject: String(message.from.id),
            displayName,
            source: 'webhook',
            proofTime,
            updateId: parsed.data.update_id
          });
        } catch {
          app.log.warn('Verified Telegram nickname refresh unavailable');
        }
      }
      if (/^\/admin_notify(?:@\w+)?(?:\s|$)/i.test(message.text ?? '')) {
        try {
          await sendMessage(
            message.chat.id,
            await handleReviewNotificationBind(
              pool,
              request.id,
              message.text ?? '',
              String(message.from.id),
              config.webhookSecret
            )
          );
          return { ok: true };
        } catch {
          app.log.error({ requestId: request.id }, 'Reviewer channel binding unavailable');
          return reply.code(503).send({ error: 'review_channel_unavailable' });
        }
      }
      const workspaceCommand =
        /^\/(checkin|leaderboard|methods|methodanalysis|achievements|history|mystats|badges|journal|share)(?:@\w+)?(?:\s|$)/i.exec(
          message.text ?? ''
        ) ?? /^(打卡|打咭|練功打卡|練功打咭)$/i.exec(message.text?.trim() ?? '');
      const reminderCommand = /^\/(reminder|remind|remindtest)(?:@\w+)?(?:\s|$)/i.test(
        message.text ?? ''
      );
      const privacyCommand = /^(?:\/(privacy|terms)(?:@\w+)?|隱私|條款)\s*$/i.test(
        message.text ?? ''
      );
      const languageCommand = /^\/language(?:@\w+)?(?:\s+(\S+))?\s*$/i.exec(message.text ?? '');
      if (
        !workspaceCommand &&
        !privacyCommand &&
        !languageCommand &&
        !reminderCommand &&
        !/^\/(start|apply)(?:@\w+)?(?:\s|$)/i.test(message.text ?? '')
      ) {
        return { ok: true };
      }

      const linkToken = createHmac('sha256', config.webhookSecret)
        .update(`${parsed.data.update_id}:${message.from.id}`)
        .digest('base64url');
      try {
        const localeResult = await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: request.id },
          (client) =>
            client.query<{ locale: string }>(
              "SELECT platform.get_identity_locale('telegram',$1) AS locale",
              [String(message.from.id)]
            )
        );
        const locale = learnerLocale(localeResult.rows[0]?.locale);
        const texts = learnerTexts(locale);
        if (languageCommand) {
          const selected = languageCommand[1];
          if (selected !== 'en' && selected !== 'zh_TW' && selected !== 'zh_CN') {
            await replyLanguagePicker(
              String(parsed.data.update_id),
              String(message.from.id),
              '/language',
              () =>
                sendLanguageButtons(message.chat.id, texts.languagePrompt, [
                  { text: 'English', callbackData: 'lang:en' },
                  { text: '繁體中文', callbackData: 'lang:zh_TW' },
                  { text: '简体中文', callbackData: 'lang:zh_CN' }
                ])
            );
          } else {
            const changed = await applyLocaleUpdate(
              request.id,
              parsed.data.update_id,
              message.from.id,
              selected
            );
            if (!changed) return { ok: true };
            await sendLocaleSavedMessage(message.chat.id, selected, request.log);
          }
          return { ok: true };
        }
        if (reminderCommand && parseTelegramReminder(message.text ?? '')?.action === 'off') {
          const response = await handleTelegramReminder(
            pool,
            request.id,
            parsed.data.update_id,
            String(message.from.id),
            locale,
            message.text ?? ''
          );
          if (response) await sendMessage(message.chat.id, response);
          return { ok: true };
        }
        const invitationCommand = channelInviteCommand('telegram', message.text ?? '');
        if (invitationCommand.command) {
          const inviteCopy = channelInviteTexts(locale);
          const age =
            message.date === undefined
              ? Number.POSITIVE_INFINITY
              : Date.now() / 1000 - message.date;
          if (
            invitationCommand.invalid ||
            (invitationCommand.token && (age < -60 || age >= 86400))
          ) {
            await sendMessage(message.chat.id, inviteCopy.unavailable);
            return { ok: true };
          }
          const invitation = await withRequestContext(
            pool,
            'qigong_api_runtime',
            { requestId: request.id },
            (client) =>
              beginChannelInvitation(
                client,
                'telegram',
                String(message.from.id),
                invitationCommand.token,
                config.webhookSecret
              )
          );
          if (invitation.status !== 'none' && invitation.status !== 'approved') {
            if ('token' in invitation && typeof invitation.token === 'string') {
              const url =
                'https://checkin.baiyinqigong.org/telegram/invite' +
                localeQuery(locale) +
                '#' +
                invitation.token;
              await replyInvitation(
                String(parsed.data.update_id),
                String(message.from.id),
                message.text ?? '',
                () =>
                  sendMessage(message.chat.id, inviteCopy.reply + '\n' + url, [
                    { text: inviteCopy.join, url, webApp: false }
                  ])
              );
            } else await sendMessage(message.chat.id, inviteCopy.unavailable);
            return { ok: true };
          }
        }
        const privacyToken = createHmac('sha256', config.webhookSecret)
          .update('privacy:' + parsed.data.update_id + ':' + message.from.id)
          .digest('base64url');
        const privacyState = await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: request.id },
          (client) => beginLearnerPrivacy(client, 'telegram', String(message.from.id), privacyToken)
        );
        const privacyMessage = learnerPrivacyReply(
          privacyState,
          'telegram',
          privacyToken,
          locale,
          privacyCommand
        );
        if (privacyMessage) {
          await sendMessage(
            message.chat.id,
            privacyMessage,
            privacyState.unavailable
              ? undefined
              : [
                  {
                    text: learnerPrivacyTexts(locale).privacyLink,
                    url:
                      'https://checkin.baiyinqigong.org/privacy?platform=telegram&lang=' +
                      locale +
                      '#' +
                      privacyToken
                  }
                ]
          );
          return { ok: true };
        }
        if (reminderCommand) {
          const response = await handleTelegramReminder(
            pool,
            request.id,
            parsed.data.update_id,
            String(message.from.id),
            locale,
            message.text ?? ''
          );
          if (response) await sendMessage(message.chat.id, response);
          return { ok: true };
        }
        const isStart = /^\/start(?:@\w+)?(?:\s|$)/i.test(message.text ?? '');
        if (workspaceCommand || isStart) {
          const readiness = await withRequestContext(
            pool,
            'qigong_api_runtime',
            { requestId: request.id },
            (client) =>
              client.query<{ ready: boolean }>(
                'SELECT platform.telegram_workspace_ready($1) ready',
                [String(message.from.id)]
              )
          );
          if (readiness.rows[0]?.ready) {
            const buttons = telegramFeatureButtons(locale, workspaceCommand?.[1]);
            await sendMessage(
              message.chat.id,
              workspaceCommand
                ? locale === 'en'
                  ? 'Tap below to open this feature.'
                  : uiText(locale, '請點下方按鈕開啟此功能。')
                : locale === 'en'
                  ? 'Welcome to Baiyin Qigong. Choose a feature below to open the Mini App.'
                  : uiText(locale, '歡迎使用白雁氣功打卡小幫手，請點下方功能按鈕直接開啟。'),
              buttons
            );
            return { ok: true };
          }
          if (workspaceCommand) {
            await sendMessage(message.chat.id, texts.notApproved);
            return { ok: true };
          }
        }
        const result = await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: request.id },
          (client) =>
            client.query<{ status: string }>(
              `SELECT platform.begin_telegram_application($1, $2, $3) AS status`,
              [parsed.data.update_id, String(message.from.id), linkToken]
            )
        );
        const status = result.rows[0]?.status;
        if (status === 'duplicate') return { ok: true };
        if (
          !['form_required', 'link_pending', 'pending', 'approved', 'rejected'].includes(
            status ?? ''
          )
        ) {
          throw new Error('Unexpected Telegram onboarding state');
        }
        const text =
          status === 'approved'
            ? `${texts.approved}\n/leaderboard · /methodanalysis · /achievements`
            : status === 'rejected'
              ? texts.rejected
              : status === 'pending'
                ? texts.pending
                : status === 'link_pending'
                  ? texts.linkPending
                  : `${texts.applicationLink}\nhttps://checkin.baiyinqigong.org/telegram/apply${localeQuery(locale)}#${linkToken}\n${texts.privateLink}`;
        await sendMessage(message.chat.id, text);
        return { ok: true };
      } catch (error) {
        app.log.error(
          { err: error, updateId: parsed.data.update_id },
          'telegram onboarding failed'
        );
        return reply.code(503).send({ error: 'telegram_onboarding_unavailable' });
      }
    }
  );

  app.post('/telegram/onboarding/apply', { bodyLimit: 4096 }, async (request, reply) => {
    if (
      request.headers.origin !== 'https://checkin.baiyinqigong.org' ||
      !request.headers['content-type']?.startsWith('application/json')
    ) {
      return reply.code(403).send({ error: 'invalid_origin' });
    }
    const details = applicationDetails.safeParse(request.body);
    if (!details.success) return reply.code(400).send({ error: 'invalid_application_details' });
    try {
      const result = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id },
        (client) =>
          client.query<{ status: string }>(
            details.data.telegramReviewNoticeVersion === undefined
              ? 'SELECT platform.submit_telegram_application($1,$2,$3,$4,$5) AS status'
              : 'SELECT platform.submit_telegram_application_v2($1,$2,$3,$4,$5,$6) AS status',
            [
              details.data.token,
              details.data.name,
              details.data.email,
              details.data.phone,
              details.data.region,
              ...(details.data.telegramReviewNoticeVersion === undefined
                ? []
                : [details.data.telegramReviewNoticeVersion])
            ]
          )
      );
      return { status: result.rows[0]?.status ?? 'pending' };
    } catch (error) {
      if (error instanceof Error && error.message === 'channel invite continuation required')
        return reply.code(409).send({ error: 'channel_invite_continuation_required' });
      if (isLearnerPrivacyError(error))
        return reply.code(403).send({
          error:
            error instanceof Error && error.message === 'reflection consent required'
              ? 'reflection_consent_required'
              : 'privacy_acceptance_required'
        });
      if (
        error instanceof Error &&
        /^(application link expired or used|application already reviewed|invalid application details|application region unavailable)$/.test(
          error.message
        )
      ) {
        return reply.code(409).send({ error: 'application_unavailable' });
      }
      app.log.error({ err: error }, 'application submission failed');
      return reply.code(503).send({ error: 'application_submission_failed' });
    }
  });

  const checkinToken = z.object({
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    locale: localeSchema.default('zh_TW')
  });
  const checkinSubmission = checkinToken.extend(practiceNoteSchema.shape).extend({
    methods: z.array(z.string().min(1).max(64)).min(1).max(30),
    makeup: z.boolean()
  });
  const checkOrigin = (origin: unknown, contentType: unknown) =>
    origin === 'https://checkin.baiyinqigong.org' &&
    typeof contentType === 'string' &&
    contentType.startsWith('application/json');

  app.post('/telegram/preferences/language', { bodyLimit: 4096 }, async (request, reply) => {
    if (!checkOrigin(request.headers.origin, request.headers['content-type']))
      return reply.code(403).send({ error: 'invalid_origin' });
    const parsed = checkinToken.extend({ locale: localeSchema }).safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_language' });
    try {
      await withRequestContext(pool, 'qigong_api_runtime', { requestId: request.id }, (client) =>
        client.query('SELECT platform.set_telegram_locale_by_token($1,$2)', [
          parsed.data.token,
          parsed.data.locale
        ])
      );
      return reply.header('cache-control', 'no-store').send({ locale: parsed.data.locale });
    } catch (error) {
      if (isLearnerPrivacyError(error))
        return reply.code(403).send({
          error:
            error instanceof Error && error.message === 'reflection consent required'
              ? 'reflection_consent_required'
              : 'privacy_acceptance_required'
        });
      if (error instanceof Error && error.message === 'invalid language link')
        return reply.code(403).send({ error: 'invalid_language_link' });
      app.log.error({ err: error }, 'Telegram language preference failed');
      return reply.code(503).send({ error: 'language_unavailable' });
    }
  });

  app.post('/telegram/checkin/methods', { bodyLimit: 4096 }, async (request, reply) => {
    if (!checkOrigin(request.headers.origin, request.headers['content-type'])) {
      return reply.code(403).send({ error: 'invalid_origin' });
    }
    const parsed = checkinToken.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_checkin_token' });
    const result = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: request.id },
      (client) =>
        client.query<{
          code: string;
          name_zh_tw: string;
          sort_order: number;
          parent_code: string | null;
          parent_name_zh_tw: string | null;
          parent_sort_order: number | null;
        }>('SELECT * FROM platform.telegram_localized_methods($1)', [parsed.data.token])
    );
    if (!result.rows.length) return reply.code(403).send({ error: 'checkin_unavailable' });
    return reply.header('cache-control', 'no-store').send({ methods: result.rows });
  });

  app.post('/telegram/checkin/history', { bodyLimit: 4096 }, async (request, reply) => {
    if (!checkOrigin(request.headers.origin, request.headers['content-type'])) {
      return reply.code(403).send({ error: 'invalid_origin' });
    }
    const parsed = checkinToken.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_checkin_token' });
    try {
      const result = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id },
        async (client) => {
          const history = await client.query<{ history: unknown }>(
            'SELECT platform.telegram_checkin_history($1,$2) AS history',
            [parsed.data.token, parsed.data.locale]
          );
          return enrichPracticeHistory(
            client,
            'telegram',
            parsed.data.token,
            parsed.data.locale,
            history.rows[0]?.history
          );
        }
      );
      return reply.header('cache-control', 'no-store').send(result);
    } catch (error) {
      if (isLearnerPrivacyError(error))
        return reply.code(403).send({
          error:
            error instanceof Error && error.message === 'reflection consent required'
              ? 'reflection_consent_required'
              : 'privacy_acceptance_required'
        });
      if (
        error instanceof Error &&
        error.message === 'checkin link expired or identity unavailable'
      ) {
        return reply.code(403).send({ error: 'checkin_unavailable' });
      }
      app.log.error({ err: error }, 'telegram checkin history failed');
      return reply.code(503).send({ error: 'checkin_unavailable' });
    }
  });

  app.post('/telegram/checkin/correct', { bodyLimit: 16384 }, async (request, reply) => {
    if (!checkOrigin(request.headers.origin, request.headers['content-type'])) {
      return reply.code(403).send({ error: 'invalid_origin' });
    }
    const parsed = checkinSubmission
      .omit({ makeup: true })
      .extend({
        checkinId: z.uuid()
      })
      .safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_checkin_correction' });
    try {
      await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id },
        async (client) => {
          await client.query('SELECT platform.correct_telegram_checkin($1,$2,$3)', [
            parsed.data.token,
            parsed.data.checkinId,
            parsed.data.methods
          ]);
          await savePracticeNote(
            client,
            'telegram',
            parsed.data.token,
            parsed.data.checkinId,
            parsed.data
          );
          await client.query('SELECT platform.queue_telegram_practice_receipt($1,$2,$3)', [
            parsed.data.token,
            parsed.data.checkinId,
            'corrected'
          ]);
        }
      );
      return reply.header('cache-control', 'no-store').send({ ok: true });
    } catch (error) {
      if (isLearnerPrivacyError(error))
        return reply.code(403).send({
          error:
            error instanceof Error && error.message === 'reflection consent required'
              ? 'reflection_consent_required'
              : 'privacy_acceptance_required'
        });
      if (
        isPracticeNoteConflict(error) ||
        (error instanceof Error &&
          /^(checkin link expired or identity unavailable|checkin correction unavailable|invalid or duplicate practice method)$/.test(
            error.message
          ))
      ) {
        return reply.code(409).send({ error: 'checkin_conflict' });
      }
      app.log.error({ err: error }, 'telegram checkin correction failed');
      return reply.code(503).send({ error: 'checkin_unavailable' });
    }
  });

  app.post('/telegram/checkin/submit', { bodyLimit: 16384 }, async (request, reply) => {
    if (!checkOrigin(request.headers.origin, request.headers['content-type'])) {
      return reply.code(403).send({ error: 'invalid_origin' });
    }
    const parsed = checkinSubmission.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_checkin_submission' });
    try {
      const result = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id },
        async (client) => {
          const result = await client.query<{
            checkin_id: string;
            practice_date: string;
            entry_kind: string;
          }>(
            'SELECT checkin_id,practice_date::text AS practice_date,entry_kind FROM platform.submit_telegram_checkin($1,$2,$3)',
            [parsed.data.token, parsed.data.methods, parsed.data.makeup]
          );
          const checkin = result.rows[0];
          if (!checkin) throw new Error('Checkin write returned no result');
          await savePracticeNote(
            client,
            'telegram',
            parsed.data.token,
            checkin.checkin_id,
            parsed.data
          );
          await client.query('SELECT platform.queue_telegram_practice_receipt($1,$2,$3)', [
            parsed.data.token,
            checkin.checkin_id,
            checkin.entry_kind
          ]);
          return result;
        }
      );
      const checkin = result.rows[0];
      if (!checkin) throw new Error('Checkin write returned no result');
      return {
        checkinId: checkin.checkin_id,
        practiceDate: checkin.practice_date,
        entryKind: checkin.entry_kind
      };
    } catch (error) {
      if (isLearnerPrivacyError(error))
        return reply.code(403).send({
          error:
            error instanceof Error && error.message === 'reflection consent required'
              ? 'reflection_consent_required'
              : 'privacy_acceptance_required'
        });
      if (
        isPracticeNoteConflict(error) ||
        (error instanceof Error &&
          (/^(checkin link expired or used|checkin identity not approved or active|makeup deadline passed|practice date has no region assignment|invalid or duplicate practice method)$/.test(
            error.message
          ) ||
            ('code' in error && error.code === '23505')))
      ) {
        return reply.code(409).send({ error: 'checkin_conflict' });
      }
      app.log.error({ err: error }, 'telegram checkin failed');
      return reply.code(503).send({ error: 'checkin_unavailable' });
    }
  });
};
