import { randomBytes, createHmac, timingSafeEqual, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { e164PhoneSchema } from './phone-e164.js';
import { localeSchema, resolveLocale } from './ui-localization.js';
import { lineBotTexts } from './line-ui-localization.js';
import { helpUrl, helpLabel, isHelpCommand } from './learner-help-content.js';
import { createHelpReplyGuard } from './help-reply-guard.js';
import { learnerLocale, localeQuery, type LearnerLocale } from './learner-locale.js';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';
import { registerLineInvites, verifyLineFriendship } from './line-invites.js';
import { entryCard, flexReply, lineStartPage, type EntryCard } from './line-onboarding-cards.js';
import { getLineInviteContinuation } from './line-invite-continuation.js';
import {
  verifyLineIdentity,
  LineIdentityVerificationError,
  verifiedLineIdentitySchema,
  type VerifiedLineIdentity
} from './line-profile.js';
import {
  enrichPracticeHistory,
  isPracticeNoteConflict,
  practiceNoteSchema,
  savePracticeNote
} from './practice-notes.js';
import { lineApplicationPage } from './line-application-page.js';
import { renderChannelWorkspacePage } from './channel-workspace-pages.js';
import {
  renderVenuePreview,
  venuePreviewRequest,
  validateVenueGuidanceResult,
  type VenuePreviewGuidance
} from './line-venue-checkin-page.js';
import { isLegacyVenueGuidanceResult, type VenueGuidanceLookup } from './venue-entry.js';
import type { VenueDebugVenueCode } from './venue-debug.js';
import { renderLineVenueHistoryPage, venueHistoryRequest } from './line-venue-history-page.js';
import { registerChannelWorkspace } from './channel-workspace.js';
import { logWorkspaceTiming } from './log-privacy.js';
import {
  beginLearnerPrivacy,
  learnerPrivacyReply,
  isLearnerPrivacyError
} from './learner-privacy-routes.js';

export interface LineConfig {
  channelSecret: string;
  channelAccessToken: string;
  loginChannelId: string;
  liffId: string;
  verifyIdToken?: (idToken: string) => Promise<string>;
  verifyIdentity?: (idToken: string) => Promise<VerifiedLineIdentity>;
  verifyFriendship?: (accessToken: string, subject: string) => Promise<boolean>;
  reply?: (replyToken: string, text: string) => Promise<void>;
}

const userId = z.string().regex(/^U[0-9a-f]{32}$/);
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const webhookEvent = z.object({
  type: z.string(),
  webhookEventId: z.string().optional(),
  timestamp: z.number().int().nonnegative().safe().optional(),
  replyToken: z.string().optional(),
  source: z.object({ type: z.string(), userId: userId.optional() }),
  message: z.object({ type: z.string(), text: z.string().optional() }).optional()
});
const details = z.object({
  telegramReviewNoticeVersion: z.literal('telegram-learner-review-v1').optional(),
  idToken: z.string().min(1).max(4096),
  token,
  name: z.string().trim().min(1).max(150),
  email: z.email().max(254),
  phone: e164PhoneSchema,
  region: z.enum(['tw-general', 'my-general', 'sg-general', 'hk-general', 'other-general'])
});

export const registerLineOnboarding = (
  app: FastifyInstance,
  pool: Pool,
  config: LineConfig,
  venueCheckinEnabled = false,
  venueHistoryEnabled = false,
  venueDebug?: { readonly venueCode: VenueDebugVenueCode; readonly expiresAt: string },
  guidanceLookup?: VenueGuidanceLookup
) => {
  const liffBase = `https://liff.line.me/${encodeURIComponent(config.liffId)}`;
  const replyHelp = createHelpReplyGuard();
  const legacyVerify = config.verifyIdToken;
  const verifyIdentity =
    config.verifyIdentity ??
    (legacyVerify
      ? async (token: string) => ({ subject: await legacyVerify(token) })
      : (token: string) => verifyLineIdentity(token, config.loginChannelId));
  const verify = async (token: string, measureSave = false) => {
    const identityStarted = performance.now();
    let identity: z.infer<typeof verifiedLineIdentitySchema>;
    try {
      identity = verifiedLineIdentitySchema.parse(await verifyIdentity(token));
    } catch (error) {
      if (measureSave)
        logWorkspaceTiming(
          app.log,
          'line_identity_verify_failed',
          identityStarted,
          error,
          error instanceof LineIdentityVerificationError
            ? error.reason
            : error instanceof z.ZodError
              ? 'invalid_response'
              : 'unclassified'
        );
      throw error;
    }
    if (measureSave) logWorkspaceTiming(app.log, 'line_identity_verify_completed', identityStarted);
    if (identity.displayName) {
      const refreshStarted = performance.now();
      try {
        await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: randomUUID() },
          (client) =>
            client.query('SELECT platform.refresh_verified_line_profile($1,$2)', [
              identity.subject,
              identity.displayName
            ])
        );
        if (measureSave)
          logWorkspaceTiming(app.log, 'line_profile_refresh_completed', refreshStarted);
      } catch (error) {
        if (measureSave)
          logWorkspaceTiming(app.log, 'line_profile_refresh_failed', refreshStarted, error);
        app.log.warn('Verified LINE nickname refresh unavailable');
      }
    }
    return identity.subject;
  };
  registerLineInvites(app, pool, {
    liffId: config.liffId,
    loginChannelId: config.loginChannelId,
    privacySecret: config.channelSecret,
    verifyIdToken: verify,
    ...(config.verifyFriendship ? { verifyFriendship: config.verifyFriendship } : {})
  });
  const entryStatus = async (requestId: string, subject: string) => {
    const status = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId },
      async (c) =>
        (
          await c.query<{ state: string }>('SELECT platform.line_entry_status($1) AS state', [
            subject
          ])
        ).rows[0]?.state
    );
    return z
      .enum(['form_required', 'approved', 'pending', 'rejected', 'unavailable'])
      .parse(status);
  };
  const replyMessage = async (replyToken: string, text: string, card?: EntryCard) => {
    if (config.reply) return config.reply(replyToken, text);
    const response = await fetch('https://api.line.me/v2/bot/message/reply', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.channelAccessToken}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        replyToken,
        messages: [card ? flexReply(card) : { type: 'text', text }]
      }),
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error('LINE reply failed: ' + response.status);
  };
  const page =
    (render: (locale: LearnerLocale) => string) =>
    (
      request: FastifyRequest,
      reply: {
        header: (key: string, value: string) => typeof reply;
        type: (type: string) => typeof reply;
        send: (html: string) => unknown;
      }
    ) =>
      reply
        .header('cache-control', 'no-store')
        .header('referrer-policy', 'no-referrer')
        .header(
          'content-security-policy',
          "default-src 'none'; script-src 'unsafe-inline' https://static.line-scdn.net; style-src 'unsafe-inline'; connect-src 'self' https://api.line.me; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        )
        .type('text/html; charset=utf-8')
        .send(render(resolveLocale(request.query, request.headers.cookie)));
  const previewPage = async (request: FastifyRequest, reply: FastifyReply) => {
    const preview = venuePreviewRequest(request.url, request.headers.cookie);
    let guidance: VenuePreviewGuidance | undefined;
    if (
      venueCheckinEnabled === true &&
      preview.kind === 'preview' &&
      guidanceLookup !== undefined
    ) {
      let raw: unknown;
      try {
        raw = await guidanceLookup(request.id, preview.entry.venue);
      } catch {
        raw = { status: 503, body: { error: 'venue_entry_unavailable' } };
      }
      if (!isLegacyVenueGuidanceResult(raw)) {
        const result = validateVenueGuidanceResult(raw, preview.entry.venue);
        const url = new URL(request.url, 'https://preview.invalid');
        guidance = {
          result,
          isPrimaryBootstrap: url.pathname === '/line/' && url.searchParams.has('liff.state')
        };
        reply.code(result.status);
      }
    }
    const previewArgs = [
      config.liffId,
      preview.kind === 'preview' ? preview.entry : null,
      venueCheckinEnabled ? 'checkin' : 'preview',
      venueHistoryEnabled,
      venueDebug && Date.parse(venueDebug.expiresAt) > Date.now() ? venueDebug.venueCode : undefined
    ] as const;
    const guidedOpen =
      guidance?.result.status === 200 &&
      guidance.result.body.availability === 'open' &&
      guidance.isPrimaryBootstrap !== true;
    return reply
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header('x-robots-tag', 'noindex, nofollow')
      .header('x-content-type-options', 'nosniff')
      .header(
        'permissions-policy',
        guidance === undefined
          ? 'geolocation=(self)'
          : `geolocation=${guidedOpen ? '(self)' : '()'}, camera=(), microphone=()`
      )
      .header(
        'content-security-policy',
        `default-src 'none'; script-src 'unsafe-inline' https://static.line-scdn.net; style-src 'unsafe-inline'; connect-src ${guidance !== undefined || venueCheckinEnabled ? "'self' " : ''}https://api.line.me; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
      )
      .type('text/html; charset=utf-8')
      .send(
        guidance === undefined
          ? renderVenuePreview(...previewArgs)
          : renderVenuePreview(...previewArgs, guidance)
      );
  };
  const historyPage = (request: FastifyRequest, reply: FastifyReply) => {
    const history = venueHistoryRequest(request.url, request.headers.cookie);
    reply
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header('x-robots-tag', 'noindex, nofollow')
      .header('x-content-type-options', 'nosniff')
      .header('permissions-policy', 'geolocation=(), camera=(), microphone=()')
      .header(
        'content-security-policy',
        "default-src 'none'; script-src 'unsafe-inline' https://static.line-scdn.net; style-src 'unsafe-inline'; connect-src 'self' https://api.line.me; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
      );
    if (!venueHistoryEnabled)
      return reply
        .code(503)
        .type('text/html; charset=utf-8')
        .send(
          '<!doctype html><title>我的團練紀錄</title><h1>我的團練紀錄</h1><p>服務尚未開放。</p><footer>Developed with ❤️ by Bean, Bird &amp; Badminton Tech Consulting</footer>'
        );
    if (history.kind !== 'history') reply.code(400);
    return reply.type('text/html; charset=utf-8').send(
      renderLineVenueHistoryPage({
        liffId: config.liffId,
        entry: history.kind === 'history' ? history.entry : null
      })
    );
  };
  app.get('/line/venue-history', historyPage);
  // Primary state selects a preview only; SDK init still owns the redirect.
  // No NFC gate, verifier, legacy renderer, DB or attendance service is involved.
  app.get('/line/venue-checkin', (request, reply) => {
    if (venuePreviewRequest(request.url, request.headers.cookie).kind !== 'preview')
      reply.code(400);
    return previewPage(request, reply);
  });
  // The configured LIFF endpoint must initialize the SDK, including primary redirects.
  app.get('/line/', (request, reply) => {
    const history = venueHistoryRequest(request.url, request.headers.cookie);
    if (history.kind !== 'none') return historyPage(request, reply);
    const preview = venuePreviewRequest(request.url, request.headers.cookie);
    if (preview.kind !== 'none') {
      if (preview.kind === 'invalid') reply.code(400);
      return previewPage(request, reply);
    }
    return page((locale) =>
      renderChannelWorkspacePage({ platform: 'line', liffId: config.liffId }, 'checkin', locale)
    )(request, reply);
  });
  app.get(
    '/line/start',
    page((locale) => lineStartPage(config.liffId, locale))
  );
  app.get(
    '/line/apply',
    page((locale) => lineApplicationPage(config.liffId, locale))
  );
  app.get(
    '/line/checkin',
    page((locale) =>
      renderChannelWorkspacePage({ platform: 'line', liffId: config.liffId }, 'checkin', locale)
    )
  );

  app.register((webhookApp, _options, done) => {
    webhookApp.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: 32_768 },
      (_request, body, done) => done(null, body)
    );
    webhookApp.post('/line/webhook', { bodyLimit: 32_768 }, async (request, reply) => {
      const signature = request.headers['x-line-signature'];
      const raw = request.body;
      if (typeof signature !== 'string' || !Buffer.isBuffer(raw))
        return reply.code(401).send({ error: 'invalid_line_signature' });
      const expected = createHmac('sha256', config.channelSecret).update(raw).digest();
      const supplied = Buffer.from(signature, 'base64');
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected))
        return reply.code(401).send({ error: 'invalid_line_signature' });
      let body: unknown;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return reply.code(400).send({ error: 'invalid_line_event' });
      }
      const parsed = z.object({ events: z.array(webhookEvent).max(100) }).safeParse(body);
      if (!parsed.success) return reply.code(400).send({ error: 'invalid_line_event' });
      for (const event of parsed.data.events) {
        if (event.source.type !== 'user' || !event.source.userId || !event.replyToken) continue;
        const isCheckin =
          event.type === 'message' &&
          event.message?.type === 'text' &&
          /^(打卡|打咭|練功打卡|練功打咭|练功打卡|checkin|\/checkin)$/i.test(
            event.message.text?.trim() ?? ''
          );
        const resumeInvite =
          event.type === 'message' &&
          event.message?.type === 'text' &&
          /^(接續專屬邀請|接续专属邀请|Resume invitation)$/i.test(event.message.text?.trim() ?? '');
        const isApply =
          resumeInvite ||
          event.type === 'follow' ||
          (event.type === 'message' &&
            event.message?.type === 'text' &&
            /^(加入|申請|申请|join|start|\/start)$/i.test(event.message.text?.trim() ?? ''));
        const isPrivacy =
          event.type === 'message' &&
          event.message?.type === 'text' &&
          /^(隱私|privacy|\/privacy|terms|條款)$/i.test(event.message.text?.trim() ?? '');
        const workspaceCommand =
          event.type === 'message' &&
          event.message?.type === 'text' &&
          /^(?:\/)?(?:menu|選單|菜单|leaderboard|排行榜|methods|methodanalysis|功法分析|achievements|我的成就|成就|history|打卡紀錄|journal|share|心得|心得分享)$/i.test(
            event.message.text?.trim() ?? ''
          );
        const isHelp =
          event.type === 'message' &&
          event.message?.type === 'text' &&
          isHelpCommand(event.message.text);
        if (!isCheckin && !isApply && !isPrivacy && !workspaceCommand && !isHelp) continue;
        if (
          isHelp &&
          event.timestamp !== undefined &&
          (event.timestamp > Date.now() + 60_000 || event.timestamp < Date.now() - 86_400_000)
        )
          continue;
        const saved = await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: request.id },
          (client) =>
            client.query<{ locale: string; entry_ready: boolean }>(
              "SELECT platform.get_identity_locale('line',$1) locale,to_regprocedure('platform.line_entry_status(text)') IS NOT NULL AS entry_ready",
              [event.source.userId]
            )
        );
        const locale = learnerLocale(saved.rows[0]?.locale),
          texts = lineBotTexts(locale),
          language = localeQuery(locale);
        if (isHelp) {
          try {
            await replyHelp(
              event.webhookEventId || event.replyToken,
              event.source.userId,
              event.message?.text ?? '',
              () =>
                replyMessage(event.replyToken!, helpLabel(locale) + '\n' + helpUrl('line', locale))
            );
          } catch {
            return reply.code(503).send({ error: 'help_unavailable' });
          }
          continue;
        }
        if (isApply || isCheckin) {
          const continuation = await getLineInviteContinuation(
            pool,
            request.id,
            event.source.userId,
            config.channelSecret
          );
          if (continuation) {
            // This is a continuation, not consent or approval. The page rechecks all eligibility.
            await replyMessage(
              event.replyToken,
              texts.continuation + '\n' + liffBase + '/invite' + language + '#' + continuation,
              entryCard(locale, 'invite', liffBase, continuation)
            );
            continue;
          }
          if (resumeInvite) {
            await replyMessage(
              event.replyToken,
              entryCard(locale, 'form_required', liffBase).invitationHint!
            );
            continue;
          }
        }
        const privacyToken = createHmac('sha256', config.channelSecret)
          .update(
            'privacy:' + (event.webhookEventId ?? event.replyToken) + ':' + event.source.userId
          )
          .digest('base64url');
        const privacyState = await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: request.id },
          (client) => beginLearnerPrivacy(client, 'line', event.source.userId!, privacyToken)
        );
        const privacyMessage = learnerPrivacyReply(
          privacyState,
          'line',
          privacyToken,
          locale,
          isPrivacy
        );
        if (privacyMessage) {
          await replyMessage(
            event.replyToken,
            privacyMessage,
            privacyState.required && !privacyState.unavailable && !isPrivacy
              ? entryCard(locale, 'privacy', liffBase, privacyToken)
              : undefined
          );
          continue;
        }
        if (isCheckin || isApply) {
          const subject = event.source.userId;
          // During the API-first cutover never infer an application state on schema 100.
          const state = saved.rows[0]?.entry_ready
            ? await entryStatus(request.id, subject)
            : 'retry';
          const card = entryCard(locale, state, liffBase, undefined, event.type === 'follow');
          // Follow may precede the first authenticated invitation request. /start
          // checks the verified subject and continuation again before issuing any form.
          if (state === 'form_required' && isApply && event.type === 'message') {
            const link = createHmac('sha256', config.channelSecret)
              .update(event.webhookEventId ?? event.replyToken)
              .digest('base64url');
            const result = await withRequestContext(
              pool,
              'qigong_api_runtime',
              { requestId: request.id },
              (c) =>
                c.query<{ status: string }>('SELECT platform.begin_line_link($1,$2) AS status', [
                  subject,
                  link
                ])
            );
            if (result.rows[0]?.status === 'form_required') {
              const uri = liffBase + '/apply' + language + '#' + link;
              await replyMessage(event.replyToken, texts.application + uri, {
                ...card,
                description: card.description + ' ' + texts.application,
                uri
              });
              continue;
            }
            const latest = entryCard(locale, await entryStatus(request.id, subject), liffBase);
            await replyMessage(
              event.replyToken,
              latest.title + '\n' + latest.description + '\n' + latest.uri,
              latest
            );
            continue;
          }
          await replyMessage(
            event.replyToken,
            state === 'approved'
              ? texts.checkin + ': ' + card.uri
              : card.title + '\n' + card.description + '\n' + card.uri,
            card
          );
        } else if (workspaceCommand) {
          await replyMessage(
            event.replyToken,
            [
              texts.title,
              `${texts.checkin}: ${liffBase}/checkin${language}`,
              `${texts.ranking}: ${liffBase}/leaderboard${language}`,
              `${texts.methods}: ${liffBase}/method-analysis${language}`,
              `${texts.achievements}: ${liffBase}/achievements${language}`,
              `${texts.journal}: ${liffBase}/journal${language}`,
              `${helpLabel(locale)}: ${helpUrl('line', locale)}`
            ].join('\n')
          );
        }
      }
      return { ok: true };
    });
    done();
  });

  const validOrigin = (origin: unknown, contentType: unknown) =>
    origin === 'https://checkin.baiyinqigong.org' &&
    typeof contentType === 'string' &&
    contentType.startsWith('application/json');
  const authenticated = async (body: unknown, measureSave = false) => {
    const parsed = z.object({ idToken: z.string().min(1).max(4096) }).safeParse(body);
    if (!parsed.success) return null;
    try {
      return await verify(parsed.data.idToken, measureSave);
    } catch {
      return null;
    }
  };
  // A denied profile can inspect its own state, but only explicit form entry
  // with verified friendship may rotate the single-use application link.
  app.post('/line/onboarding/entry', { bodyLimit: 12288 }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!validOrigin(request.headers.origin, request.headers['content-type']))
      return reply.code(403).send({ error: 'invalid_origin' });
    const input = z
      .object({
        idToken: z.string().min(1).max(4096),
        locale: localeSchema,
        start: z.boolean(),
        accessToken: z.string().min(1).max(4096).optional()
      })
      .strict()
      .safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_entry_request' });
    const subject = await authenticated(input.data);
    if (!subject) return reply.code(401).send({ error: 'invalid_line_identity' });
    const { locale, start, accessToken } = input.data;
    const invite = () => getLineInviteContinuation(pool, request.id, subject, config.channelSecret);
    try {
      const continuation = await invite();
      if (continuation) return entryCard(locale, 'invite', liffBase, continuation);
      const privacyToken = randomBytes(32).toString('base64url');
      const privacy = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id },
        (c) => beginLearnerPrivacy(c, 'line', subject, privacyToken)
      );
      if (privacy.unavailable) return entryCard(locale, 'unavailable', liffBase);
      if (privacy.required) return entryCard(locale, 'privacy', liffBase, privacyToken);
      const state = await entryStatus(request.id, subject);
      if (state !== 'form_required' || !start) return entryCard(locale, state, liffBase);
      const friend =
        config.verifyFriendship ??
        ((access: string, uid: string) => verifyLineFriendship(access, uid, config.loginChannelId));
      if (!accessToken || !(await friend(accessToken, subject)))
        return entryCard(locale, 'friend', liffBase);
      const resumed = await invite();
      if (resumed) return entryCard(locale, 'invite', liffBase, resumed);
      const link = randomBytes(32).toString('base64url');
      const result = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id },
        (c) =>
          c.query<{ status: string }>('SELECT platform.begin_line_link($1,$2) AS status', [
            subject,
            link
          ])
      );
      if (result.rows[0]?.status === 'form_required') return { token: link };
      return entryCard(locale, await entryStatus(request.id, subject), liffBase);
    } catch {
      return reply.code(503).send({ error: 'entry_unavailable' });
    }
  });
  // Subject comes only from server-verified LINE ID token, never browser userId.
  app.post('/line/preferences/language', { bodyLimit: 4096 }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!validOrigin(request.headers.origin, request.headers['content-type']))
      return reply.code(403).send({ error: 'invalid_origin' });
    const input = z
      .object({ idToken: z.string().min(1).max(4096), locale: localeSchema.optional() })
      .strict()
      .safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_language' });
    const subject = await authenticated(input.data);
    if (!subject) return reply.code(401).send({ error: 'invalid_line_identity' });
    try {
      const saved = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id },
        async (client) => {
          if (input.data.locale)
            await client.query('SELECT platform.set_identity_locale($1,$2,$3)', [
              'line',
              subject,
              input.data.locale
            ]);
          return (
            await client.query<{ locale: string }>(
              "SELECT platform.get_identity_locale('line',$1) locale",
              [subject]
            )
          ).rows[0]?.locale;
        }
      );
      const locale = learnerLocale(saved);
      if (input.data.locale)
        reply.header(
          'set-cookie',
          '__Host-qigong-learner-locale=' +
            locale +
            '; Path=/; Max-Age=31536000; Secure; SameSite=Lax'
        );
      return { locale };
    } catch {
      return reply.code(503).send({ error: 'language_unavailable' });
    }
  });
  registerChannelWorkspace(
    app,
    pool,
    { platform: 'line', liffId: config.liffId },
    async (request) =>
      authenticated(request.body, request.routeOptions.url === '/line/workspace/save'),
    false
  );

  app.post('/line/onboarding/apply', { bodyLimit: 8192 }, async (request, reply) => {
    if (!validOrigin(request.headers.origin, request.headers['content-type']))
      return reply.code(403).send({ error: 'invalid_origin' });
    const parsed = details.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_application_details' });
    const subject = await authenticated(request.body);
    if (!subject) return reply.code(401).send({ error: 'invalid_line_identity' });
    try {
      const continuation = await getLineInviteContinuation(
        pool,
        request.id,
        subject,
        config.channelSecret
      );
      if (continuation)
        return reply.header('cache-control', 'no-store').code(409).send({
          error: 'line_invite_continuation_required',
          resumeToken: continuation
        });
      const result = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id },
        (client) =>
          client.query<{ status: string }>(
            parsed.data.telegramReviewNoticeVersion === undefined
              ? 'SELECT platform.submit_line_application($1,$2,$3,$4,$5,$6) AS status'
              : 'SELECT platform.submit_line_application_v2($1,$2,$3,$4,$5,$6,$7) AS status',
            [
              subject,
              parsed.data.token,
              parsed.data.name,
              parsed.data.email,
              parsed.data.phone,
              parsed.data.region,
              ...(parsed.data.telegramReviewNoticeVersion === undefined
                ? []
                : [parsed.data.telegramReviewNoticeVersion])
            ]
          )
      );
      return reply.header('cache-control', 'no-store').send({ status: result.rows[0]?.status });
    } catch (error) {
      if (error instanceof Error && error.message === 'LINE invite continuation required')
        return reply
          .header('cache-control', 'no-store')
          .code(409)
          .send({ error: 'line_invite_continuation_required' });
      if (
        error instanceof Error &&
        /^(LINE application link expired or used|LINE application already reviewed|platform identity already linked|LINE application region unavailable)$/.test(
          error.message
        )
      )
        return reply.code(409).send({ error: 'application_unavailable' });
      if (isLearnerPrivacyError(error))
        return reply.code(403).send({ error: 'privacy_acceptance_required' });
      app.log.error({ requestId: request.id }, 'LINE application failed');
      return reply.code(503).send({ error: 'application_unavailable' });
    }
  });

  const route = (name: 'methods' | 'history' | 'submit' | 'correct') => {
    app.post(`/line/checkin/${name}`, { bodyLimit: 16384 }, async (request, reply) => {
      if (!validOrigin(request.headers.origin, request.headers['content-type']))
        return reply.code(403).send({ error: 'invalid_origin' });
      const subject = await authenticated(request.body);
      if (!subject) return reply.code(401).send({ error: 'invalid_line_identity' });
      const payload = z
        .object({
          methods: z.array(z.string().min(1).max(64)).min(1).max(30),
          makeup: z.boolean().optional(),
          checkinId: z.uuid().optional()
        })
        .extend(practiceNoteSchema.shape)
        .safeParse(request.body);
      if (
        (name === 'submit' || name === 'correct') &&
        (!payload.success ||
          (name === 'submit' && payload.data.makeup === undefined) ||
          (name === 'correct' && !payload.data.checkinId))
      )
        return reply.code(400).send({ error: 'invalid_checkin_submission' });
      try {
        const result = await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: request.id },
          async (client): Promise<{ rows: Array<Record<string, unknown>> }> => {
            const result: { rows: Array<Record<string, unknown>> } = await (name === 'methods'
              ? client.query<Record<string, unknown>>(
                  'SELECT * FROM platform.line_checkin_method_tree($1)',
                  [subject]
                )
              : name === 'history'
                ? client.query<{ history: unknown }>(
                    'SELECT platform.line_checkin_history($1) AS history',
                    [subject]
                  )
                : name === 'submit'
                  ? client.query<{ checkin_id: string; practice_date: string; entry_kind: string }>(
                      'SELECT checkin_id, practice_date::text AS practice_date, entry_kind FROM platform.submit_line_checkin($1,$2,$3)',
                      [
                        subject,
                        payload.success ? payload.data.methods : [],
                        payload.success ? payload.data.makeup : false
                      ]
                    )
                  : client.query<{ correct_line_checkin: unknown }>(
                      'SELECT platform.correct_line_checkin($1,$2,$3)',
                      [
                        subject,
                        payload.success ? payload.data.checkinId : null,
                        payload.success ? payload.data.methods : []
                      ]
                    ));
            if (name === 'history')
              return {
                rows: [
                  {
                    history: await enrichPracticeHistory(
                      client,
                      'line',
                      subject,
                      'zh_TW',
                      result.rows[0]?.history
                    )
                  }
                ]
              };
            if ((name === 'submit' || name === 'correct') && payload.success) {
              const id = name === 'submit' ? result.rows[0]?.checkin_id : payload.data.checkinId;
              if (typeof id !== 'string') throw new Error('Checkin write returned no result');
              await savePracticeNote(client, 'line', subject, id, payload.data);
            }
            return result;
          }
        );
        if (name === 'methods')
          return reply.header('cache-control', 'no-store').send({ methods: result.rows });
        if (name === 'history')
          return reply.header('cache-control', 'no-store').send(result.rows[0]?.history);
        if (name === 'submit')
          return reply.header('cache-control', 'no-store').send(result.rows[0]);
        return reply.header('cache-control', 'no-store').send({ ok: true });
      } catch (error) {
        if (
          isPracticeNoteConflict(error) ||
          (error instanceof Error &&
            (/^(LINE checkin identity unavailable|checkin correction unavailable|makeup deadline passed|practice date has no region assignment|invalid or duplicate practice method)$/.test(
              error.message
            ) ||
              ('code' in error && error.code === '23505')))
        )
          return reply.code(409).send({ error: 'checkin_conflict' });
        if (isLearnerPrivacyError(error))
          return reply.code(403).send({ error: 'privacy_acceptance_required' });
        app.log.error({ requestId: request.id }, 'LINE checkin failed');
        return reply.code(503).send({ error: 'checkin_unavailable' });
      }
    });
  };
  for (const name of ['methods', 'history', 'submit', 'correct'] as const) route(name);
};
