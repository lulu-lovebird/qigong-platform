import { localeSchema, resolveLocale } from './ui-localization.js';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import {
  classifyWorkspaceSaveConflict,
  logCheckinMetric,
  logWorkspaceTiming,
  ownLogValue
} from './log-privacy.js';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';
import { whatsappWorkspaceCredentialSchema } from './whatsapp-browser-session.js';
import { practiceNoteSchema } from './practice-notes.js';
import { communityNoticeSchema } from './community-notes.js';
import {
  readVersionedLearnerAchievements,
  type VersionedLearnerRequest
} from './achievement-version-compat.js';
import {
  buildPracticeReceiptMessages,
  buildTelegramPracticeSummary
} from './telegram-practice-receipts.js';
import { journalPublishInput } from './journal-routes.js';
import { isLearnerPrivacyError } from './learner-privacy-routes.js';
import {
  renderChannelWorkspacePage,
  channelWorkspacePaths,
  type WorkspaceChannel
} from './channel-workspace-pages.js';
export const registerChannelWorkspace = (
  app: FastifyInstance,
  pool: Pool,
  channel: WorkspaceChannel,
  resolveCredential: (r: FastifyRequest) => string | null | Promise<string | null>,
  includeCheckin = true
) => {
  const provider = channel.platform,
    locale = localeSchema.default('zh_TW');
  const credential =
    provider === 'line'
      ? z.object({ idToken: z.string().min(1).max(4096), locale }).strict()
      : whatsappWorkspaceCredentialSchema;
  const reportInput = credential
    .extend({
      view: z.enum(['leaderboard', 'methods', 'achievements', 'history']),
      period: z.enum(['week', 'month', 'quarter', 'year', 'all']).default('month'),
      days: z.union([z.literal(30), z.literal(90)]).default(30),
      month: z
        .string()
        .regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/)
        .optional()
    })
    .strict();
  const saveInput = credential
    .extend(practiceNoteSchema.shape)
    .extend({
      communityNotice: communityNoticeSchema,
      lineReceiptMode:
        provider === 'line' ? z.literal('liff-summary-v1').optional() : z.never().optional(),
      requestId: z.uuid(),
      date: z.iso.date(),
      version: z.number().int().min(0).max(2147483647),
      methods: z
        .array(z.string().regex(/^[a-z0-9_]{1,64}$/))
        .min(1)
        .max(30)
        .refine((v) => new Set(v).size === v.length)
    })
    .strict();
  const streamCursor = z
    .object({
      snapshotAt: z.iso.datetime({ offset: true }),
      publishedAt: z.iso.datetime({ offset: true }),
      id: z.uuid()
    })
    .strict()
    .nullable();
  const publishInput = journalPublishInput
    .omit({ token: true, locale: true })
    .extend(credential.shape)
    .strict();
  const execute = async (
    requestId: string,
    sql: string,
    values: unknown[],
    versioned?: VersionedLearnerRequest
  ) =>
    z.record(z.string(), z.unknown()).parse(
      await withRequestContext(pool, 'qigong_api_runtime', { requestId }, async (c) => {
        if (versioned) {
          const data = await readVersionedLearnerAchievements(c, versioned);
          if (data !== null) return data;
        }
        return (await c.query<{ data: unknown }>(sql, values)).rows[0]?.data;
      })
    );
  const fail = (e: unknown) => {
    const msg = e instanceof Error ? e.message : '';
    if (
      isLearnerPrivacyError(e) ||
      /^(practice identity unavailable|LINE checkin identity unavailable|WhatsApp checkin identity unavailable|invalid WhatsApp link)$/.test(
        msg
      )
    )
      return { status: 403, error: 'workspace_access_unavailable' };
    if (
      (e instanceof Error && 'code' in e && e.code === '40001') ||
      /^(workspace |journal .*conflict|checkin correction unavailable|makeup deadline passed|invalid or duplicate practice method|invalid practice note|invalid feeling tags)/.test(
        msg
      )
    )
      return { status: 409, error: 'workspace_conflict' };
    if (msg.startsWith('invalid ') || msg === 'empty journal publication')
      return { status: 400, error: 'invalid_workspace_request' };
    return { status: 503, error: 'workspace_unavailable' };
  };
  for (const page of ['checkin', 'leaderboard', 'methods', 'achievements', 'journal'] as const) {
    if (page === 'checkin' && !includeCheckin) continue;
    app.get('/' + provider + channelWorkspacePaths[page], async (request, reply) => {
      const q = z.object({ lang: localeSchema.optional() }).safeParse(request.query);
      const lang = resolveLocale(q.data, request.headers.cookie);
      return reply
        .header('cache-control', 'no-store')
        .header('referrer-policy', 'no-referrer')
        .header('x-content-type-options', 'nosniff')
        .header(
          'content-security-policy',
          provider === 'line'
            ? "default-src 'none'; script-src 'unsafe-inline' https://static.line-scdn.net; style-src 'unsafe-inline'; connect-src 'self' https://api.line.me; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
            : "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        )
        .type('text/html; charset=utf-8')
        .send(renderChannelWorkspacePage(channel, page, lang));
    });
  }
  for (const mode of ['profile', 'report', 'save', 'timezone', 'feed', 'own', 'publish'] as const) {
    const path =
      mode === 'timezone'
        ? '/preferences/timezone'
        : mode === 'feed' || mode === 'own' || mode === 'publish'
          ? '/journal/' + mode
          : '/workspace/' + mode;
    app.post(
      '/' + provider + path,
      {
        bodyLimit: 16384,
        ...(provider === 'line' && mode === 'save'
          ? {
              onRequest: async (_request: FastifyRequest, reply: FastifyReply) => {
                const startedAt = performance.now();
                // Observe response loss even before body parsing. Capture no body or credentials.
                reply.raw.once('close', () => {
                  if (!reply.raw.writableFinished)
                    logWorkspaceTiming(app.log, 'workspace_save_response_interrupted', startedAt);
                });
              }
            }
          : {})
      },
      async (request, reply) => {
        reply.header('cache-control', 'no-store');
        if (
          request.headers.origin !== 'https://checkin.baiyinqigong.org' ||
          !request.headers['content-type']?.startsWith('application/json')
        )
          return reply.code(403).send({ error: 'invalid_origin' });
        const schema =
          mode === 'report'
            ? reportInput
            : mode === 'save'
              ? saveInput
              : mode === 'timezone'
                ? credential.extend({ timezone: z.string().min(1).max(100) }).strict()
                : mode === 'publish'
                  ? publishInput
                  : mode === 'feed' && provider === 'line'
                    ? credential
                        .extend({
                          page: z.number().int().min(1).max(100000).default(1),
                          cursor: streamCursor.optional()
                        })
                        .strict()
                    : mode === 'feed' || mode === 'own'
                      ? credential
                          .extend({ page: z.number().int().min(1).max(100000).default(1) })
                          .strict()
                      : credential;
        const parsed = schema.safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'invalid_workspace_request' });
        const cred = await resolveCredential(request);
        if (!cred) return reply.code(401).send({ error: 'invalid_workspace_identity' });
        const data = parsed.data;
        try {
          if (mode === 'profile' || mode === 'report') {
            const v = mode === 'report' ? reportInput.parse(data) : null;
            return await execute(
              request.id,
              "SELECT platform.channel_workspace_report($1,$2,$3,$4,$5,$6,$7) || CASE WHEN (platform.privacy_notice()->>'active')::boolean THEN jsonb_build_object('privacy',platform.privacy_usage($1,$2)) ELSE '{}'::jsonb END data",
              [
                provider,
                cred,
                v?.view ?? 'profile',
                data.locale,
                v?.period ?? 'month',
                v?.days ?? 30,
                v?.month ? v.month + '-01' : null
              ],
              v?.view === 'achievements'
                ? { platform: provider, credential: cred, locale: data.locale }
                : undefined
            );
          }
          if (mode === 'timezone') {
            const v = credential.extend({ timezone: z.string() }).parse(data);
            await withRequestContext(pool, 'qigong_api_runtime', { requestId: request.id }, (c) =>
              c.query('SELECT platform.channel_workspace_timezone($1,$2,$3)', [
                provider,
                cred,
                v.timezone
              ])
            );
            return { ok: true };
          }
          if (mode === 'save') {
            const v = saveInput.parse(data);
            if (provider === 'line') {
              const dbStarted = performance.now();
              let regionConflict: unknown;
              try {
                const result = await withRequestContext(
                  pool,
                  'qigong_api_runtime',
                  { requestId: request.id },
                  async (c, measureStatement) => {
                    const setupStarted = performance.now();
                    try {
                      await c.query("SELECT set_config('qigong.line_receipt_mode',$1,TRUE)", [
                        v.lineReceiptMode ?? ''
                      ]);
                    } catch (error) {
                      logCheckinMetric(app.log, {
                        event: 'checkin_db_phase',
                        channel: 'line',
                        phase: 'channel_setup',
                        durationMs: performance.now() - setupStarted,
                        ok: false,
                        error
                      });
                      throw error;
                    }
                    logCheckinMetric(app.log, {
                      event: 'checkin_db_phase',
                      channel: 'line',
                      phase: 'channel_setup',
                      durationMs: performance.now() - setupStarted,
                      ok: true
                    });
                    const response = await measureStatement(() =>
                      c.query<{ data: unknown }>(
                        'SELECT platform.community_workspace_save($1,$2,$3,$4,$5,$6,$7,$8,$9) data',
                        [
                          provider,
                          cred,
                          v.requestId,
                          v.date,
                          v.version,
                          v.methods,
                          v.practiceNote ?? null,
                          v.feelingTagIds ?? null,
                          v.communityNotice ?? null
                        ]
                      )
                    );
                    const saved = z.record(z.string(), z.unknown()).parse(response.rows[0]?.data);
                    // An old open LIFF page still sends badge-only messages: leave the Bot
                    // as owner, and hide new top-level badge data to prevent duplicate sends.
                    if (v.lineReceiptMode !== 'liff-summary-v1') {
                      delete saved.unlockedBadges;
                      delete saved.lineReceipt;
                      return saved;
                    }
                    // Before migration66, the unchanged old save still queues its Bot receipt.
                    if (saved.lineReceipt === undefined) return saved;
                    const receipt = z
                      .strictObject({ id: z.uuid(), payload: z.unknown() })
                      .parse(saved.lineReceipt);
                    return {
                      ...saved,
                      lineReceipt: {
                        id: receipt.id,
                        text: buildTelegramPracticeSummary(receipt.payload),
                        messages: buildPracticeReceiptMessages(receipt.payload)
                      }
                    };
                  },
                  (timing) => {
                    if (
                      timing.phase === 'statement' &&
                      !timing.ok &&
                      ownLogValue(timing.error, 'code') === 'P0001' &&
                      ownLogValue(timing.error, 'message') ===
                        'practice date has no region assignment'
                    )
                      regionConflict = timing.error;
                    logCheckinMetric(app.log, {
                      event: 'checkin_db_phase',
                      channel: 'line',
                      ...timing
                    });
                  }
                );
                // withRequestContext has awaited COMMIT before this event can be emitted.
                logWorkspaceTiming(app.log, 'workspace_save_db_completed', dbStarted);
                return result;
              } catch (error) {
                logWorkspaceTiming(app.log, 'workspace_save_db_failed', dbStarted, error);
                // Do not translate pool/setup/COMMIT/rollback failures into a business conflict.
                if (regionConflict !== undefined && error === regionConflict) {
                  logCheckinMetric(app.log, {
                    event: 'checkin_save_conflict',
                    channel: 'line',
                    reason: 'region_assignment'
                  });
                  return reply.code(409).send({ error: 'workspace_conflict' });
                }
                throw error;
              }
            }
            return await execute(
              request.id,
              'SELECT platform.community_workspace_save($1,$2,$3,$4,$5,$6,$7,$8,$9) data',
              [
                provider,
                cred,
                v.requestId,
                v.date,
                v.version,
                v.methods,
                v.practiceNote ?? null,
                v.feelingTagIds ?? null,
                v.communityNotice ?? null
              ]
            );
          }
          if (mode === 'publish') {
            const v = publishInput.parse(data);
            return await execute(
              request.id,
              'SELECT platform.channel_journal_publish($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) data',
              [
                provider,
                cred,
                v.checkinId,
                v.version,
                v.active,
                v.shareNote,
                v.shareFeelings,
                v.externalEnabled,
                v.alias,
                v.sourceHash
              ]
            );
          }
          if (mode === 'feed' && provider === 'line' && 'cursor' in data)
            return await execute(
              request.id,
              "SELECT platform.line_journal_stream($1,$2,$3) || CASE WHEN (platform.privacy_notice()->>'active')::boolean THEN jsonb_build_object('privacy',platform.privacy_usage('line',$1)) ELSE '{}'::jsonb END data",
              [cred, streamCursor.parse(data.cursor), data.locale]
            );
          const v = credential.extend({ page: z.number() }).parse(data);
          return await execute(
            request.id,
            (mode === 'feed'
              ? 'SELECT platform.community_feed($1,$2,$3,$4)'
              : 'SELECT platform.channel_journal_own($1,$2,$4,$3)') +
              " || CASE WHEN (platform.privacy_notice()->>'active')::boolean THEN jsonb_build_object('privacy',platform.privacy_usage($1,$2)) ELSE '{}'::jsonb END data",
            [provider, cred, data.locale, v.page]
          );
        } catch (e) {
          const f = fail(e);
          if (provider === 'line' && mode === 'save' && f.status === 409)
            logCheckinMetric(app.log, {
              event: 'checkin_save_conflict',
              channel: 'line',
              reason:
                (e instanceof Error ? classifyWorkspaceSaveConflict(e) : undefined) ??
                'other_conflict'
            });
          return reply.code(f.status).send({ error: f.error });
        }
      }
    );
  }
};
