import { resolveLocale, localeSchema } from './ui-localization.js';
import type { FastifyInstance } from 'fastify';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';
import { practiceNoteSchema } from './practice-notes.js';
import { communityNoticeSchema } from './community-notes.js';
import {
  readVersionedLearnerAchievements,
  type VersionedLearnerRequest
} from './achievement-version-compat.js';
import { isLearnerPrivacyError } from './learner-privacy-routes.js';
import { logCheckinMetric, ownLogValue } from './log-privacy.js';
import {
  renderTelegramWorkspacePage,
  telegramWorkspacePaths,
  type TelegramWorkspacePage
} from './telegram-workspace-pages.js';

const credential = z
  .object({
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    locale: localeSchema.default('zh_TW')
  })
  .strict();
const reportInput = credential.extend({
  view: z.enum(['leaderboard', 'methods', 'achievements', 'history']),
  period: z.enum(['week', 'month', 'quarter', 'year', 'all']).default('month'),
  days: z.union([z.literal(30), z.literal(90)]).default(30),
  month: z
    .string()
    .regex(/^(20\d{2}|2100)-(0[1-9]|1[0-2])$/)
    .optional()
});
export const telegramPracticeSaveSchema = credential.extend(practiceNoteSchema.shape).extend({
  communityNotice: communityNoticeSchema,
  requestId: z.uuid(),
  date: z.iso.date(),
  version: z.number().int().min(0).max(2_147_483_647),
  methods: z
    .array(z.string().regex(/^[a-z0-9_]{1,64}$/))
    .min(1)
    .max(30)
    .refine((codes) => new Set(codes).size === codes.length)
});
const timezoneInput = credential.extend({ timezone: z.string().min(1).max(100) });
const originAllowed = (origin: unknown, type: unknown) =>
  origin === 'https://checkin.baiyinqigong.org' &&
  typeof type === 'string' &&
  type.startsWith('application/json');
const responseObject = z.record(z.string(), z.unknown());
const conflicts = {
  'workspace version conflict': 'version',
  'workspace request conflict': 'request_payload',
  'workspace timezone unconfirmed': 'timezone_unconfirmed',
  'workspace timezone cooldown': 'timezone_cooldown',
  'workspace timezone window differs': 'timezone_window',
  'invalid workspace timezone': 'timezone_invalid',
  'workspace region unavailable': 'region_unavailable',
  'practice date has no region assignment': 'region_assignment',
  'checkin correction unavailable': 'correction_window',
  'makeup deadline passed': 'makeup_deadline',
  'invalid or duplicate practice method': 'invalid_method',
  'invalid practice note': 'invalid_note',
  'invalid feeling tags': 'invalid_tags'
} as const;
const conflictReason = (error: Error) => {
  const message = error.message;
  if (Object.hasOwn(conflicts, message)) return conflicts[message as keyof typeof conflicts];
  const code = ownLogValue(error, 'code');
  return code === '40001' ? 'serialization' : code === '23505' ? 'unique_constraint' : undefined;
};

export const registerTelegramWorkspace = (app: FastifyInstance, pool: Pool) => {
  for (const page of Object.keys(telegramWorkspacePaths) as TelegramWorkspacePage[]) {
    app.get(telegramWorkspacePaths[page], async (request, reply) => {
      const query = z.object({ lang: z.string().optional() }).safeParse(request.query);
      return reply
        .header('cache-control', 'no-store')
        .header('referrer-policy', 'no-referrer')
        .header(
          'content-security-policy',
          "default-src 'none'; script-src 'unsafe-inline' https://telegram.org; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors https://web.telegram.org"
        )
        .header('x-content-type-options', 'nosniff')
        .type('text/html; charset=utf-8')
        .send(
          renderTelegramWorkspacePage(
            page,
            resolveLocale(query.success ? query.data : {}, request.headers.cookie)
          )
        );
    });
  }
  const execute = async (
    requestId: string,
    sql: string,
    values: unknown[],
    versioned?: VersionedLearnerRequest,
    save = false
  ) => {
    const result = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId },
      async (client, measureStatement) => {
        if (versioned) {
          const data = await readVersionedLearnerAchievements(client, versioned);
          if (data !== null) return data;
        }
        return (await measureStatement(() => client.query<{ data: unknown }>(sql, values))).rows[0]
          ?.data;
      },
      save
        ? (timing) =>
            logCheckinMetric(app.log, {
              event: 'checkin_db_phase',
              channel: 'telegram',
              ...timing
            })
        : undefined
    );
    return responseObject.parse(result);
  };
  const failure = (
    error: unknown
  ):
    | { status: 403 | 503; code: string }
    | { status: 409; code: string; reason: NonNullable<ReturnType<typeof conflictReason>> } => {
    if (isLearnerPrivacyError(error))
      return {
        status: 403,
        code:
          error instanceof Error && error.message === 'reflection consent required'
            ? 'reflection_consent_required'
            : 'privacy_acceptance_required'
      };
    if (error instanceof Error) {
      if (
        /^(practice identity unavailable|checkin link expired or identity unavailable|checkin identity not approved or active)$/.test(
          error.message
        )
      )
        return { status: 403, code: 'workspace_access_unavailable' };
      const reason = conflictReason(error);
      if (reason) return { status: 409, code: 'workspace_conflict', reason };
    }
    return { status: 503, code: 'workspace_unavailable' };
  };
  app.post('/telegram/workspace/profile', { bodyLimit: 4096 }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!originAllowed(request.headers.origin, request.headers['content-type']))
      return reply.code(403).send({ error: 'invalid_origin' });
    const input = credential.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_workspace_request' });
    try {
      return await execute(
        request.id,
        `SELECT platform.telegram_workspace_report($1,$2,$3) || CASE WHEN (platform.privacy_notice()->>'active')::boolean THEN jsonb_build_object('privacy',platform.privacy_usage('telegram',$1)) ELSE '{}'::jsonb END data`,
        [input.data.token, 'profile', input.data.locale]
      );
    } catch (error) {
      const outcome = failure(error);
      if (outcome.status === 503)
        app.log.error({ requestId: request.id }, 'Telegram workspace profile failed');
      return reply.code(outcome.status).send({ error: outcome.code });
    }
  });
  app.post('/telegram/workspace/report', { bodyLimit: 4096 }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!originAllowed(request.headers.origin, request.headers['content-type']))
      return reply.code(403).send({ error: 'invalid_origin' });
    const input = reportInput.safeParse(request.body);
    if (!input.success || (input.data.view === 'history' && !input.data.month))
      return reply.code(400).send({ error: 'invalid_workspace_request' });
    try {
      const value = input.data;
      return await execute(
        request.id,
        'SELECT platform.telegram_workspace_report($1,$2,$3,$4,$5,$6) data',
        [
          value.token,
          value.view,
          value.locale,
          value.period,
          value.days,
          value.month ? value.month + '-01' : null
        ],
        value.view === 'achievements'
          ? { platform: 'telegram', credential: value.token, locale: value.locale }
          : undefined
      );
    } catch (error) {
      const outcome = failure(error);
      if (error instanceof Error && error.message === 'invalid workspace query')
        return reply.code(400).send({ error: 'invalid_workspace_request' });
      if (outcome.status === 503)
        app.log.error({ requestId: request.id }, 'Telegram workspace report failed');
      return reply.code(outcome.status).send({ error: outcome.code });
    }
  });
  app.post('/telegram/preferences/timezone', { bodyLimit: 4096 }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!originAllowed(request.headers.origin, request.headers['content-type']))
      return reply.code(403).send({ error: 'invalid_origin' });
    const input = timezoneInput.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_workspace_timezone' });
    try {
      await withRequestContext(pool, 'qigong_api_runtime', { requestId: request.id }, (client) =>
        client.query('SELECT platform.telegram_workspace_timezone($1,$2)', [
          input.data.token,
          input.data.timezone
        ])
      );
      return { ok: true };
    } catch (error) {
      const outcome = failure(error);
      if (outcome.status === 503)
        app.log.error({ requestId: request.id }, 'Telegram workspace timezone failed');
      return reply.code(outcome.status).send({ error: outcome.code });
    }
  });
  app.post('/telegram/workspace/save', { bodyLimit: 16384 }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!originAllowed(request.headers.origin, request.headers['content-type']))
      return reply.code(403).send({ error: 'invalid_origin' });
    const input = telegramPracticeSaveSchema.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid_workspace_save' });
    try {
      const value = input.data;
      return await execute(
        request.id,
        "SELECT platform.community_workspace_save('telegram',$1,$2,$3,$4,$5,$6,$7::uuid[],$8) data",
        [
          value.token,
          value.requestId,
          value.date,
          value.version,
          value.methods,
          value.practiceNote ?? null,
          value.feelingTagIds ?? null,
          value.communityNotice ?? null
        ],
        undefined,
        true
      );
    } catch (error) {
      const outcome = failure(error);
      if (outcome.status === 409)
        logCheckinMetric(app.log, {
          event: 'checkin_save_conflict',
          channel: 'telegram',
          reason: outcome.reason
        });
      return reply.code(outcome.status).send({ error: outcome.code });
    }
  });
};
