import { htmlLocale, localeSchema } from './ui-localization.js';
import { adminBrandStyles, adminContentSecurityPolicy, renderAdminLogo } from './admin-branding.js';
import { adminLayoutStyles } from './admin-layout-styles.js';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { runVenueAttendanceAdminOperation, withRequestContext, type Pool } from '@qigong/database';
import { createVenueAdminService, type VenueAdminService } from './venue-admin-service.js';
import { registerVenueQrAdminRoutes } from './venue-qr-admin.js';
import type { VenueQrConfig } from './venue-qr.js';
import type { VenueSuiteConfig } from './venue-suite.js';
import { registerVenueManagementRoutes } from './venue-management-routes.js';
import { registerVenuePeopleRoutes } from './venue-people-routes.js';
import { createVenuePeopleService } from './venue-people-service.js';
import { registerVenueReportingRoutes } from './venue-reporting-routes.js';
import { createVenueReportingService } from './venue-reporting-service.js';
import { registerAdminGuidanceRoutes } from './admin-guidance-routes.js';
import { registerAdminMcpOperationsRoutes } from './admin-mcp-operations-routes.js';
import {
  readVenueAdminCapabilities,
  readVenueManagementRegions
} from './venue-admin-capabilities.js';
import { z } from 'zod';
import { accessCookie, registerAdminAccessRoutes } from './admin-access.js';
import { renderReviewPage } from './admin-pages.js';
import { registerAdminJournalRoutes } from './admin-journal-routes.js';
import { registerAdminAchievementRoutes } from './admin-achievement-routes.js';
import { registerAdminActivityRoutes } from './admin-activity-routes.js';
import { registerAdminLearnerRoutes } from './admin-learner-routes.js';
import { registerAdminRosterRoutes } from './admin-roster-routes.js';
import { registerAdminLineInvites } from './admin-line-invite-routes.js';
import { registerAdminChannelInvites } from './admin-channel-invite-routes.js';
import type { InviteTransports } from './channel-invites.js';
import { registerReviewNotificationRoutes } from './admin-review-notification-routes.js';
import { registerAdminFieldRoutes } from './admin-field-routes.js';
import { registerAdminAttendanceRoutes } from './admin-attendance-routes.js';
import {
  adminLocaleCookie,
  adminNameColumn,
  adminTexts,
  resolveAdminLocale
} from './admin-locale.js';
import { renderAdminDashboard, renderAdminShell } from './admin-dashboard.js';
import {
  getAdminReport,
  ReportError,
  reportQuerySchema,
  reportViewSchema
} from './admin-reporting.js';

export interface AdminAuthProvider {
  begin(verifier: string, state: string, nonce: string): Promise<URL>;
  complete(
    url: URL,
    verifier: string,
    state: string,
    nonce: string
  ): Promise<{ iss: string; sub: string; name?: string; verifiedEmail?: string }>;
  callbackUrl: string;
}

// Schema introduction and quarantine are not evidence of trusted feature capability.
export const nfcMigrationVersion = '0048_practice_fields_and_nfc_attendance.sql';
export const nfcQuarantineMigrationVersion = '0049_nfc_attendance_security_quarantine.sql';

// Deliberate opt-in only. This gate is not an identity or authorization boundary.
export const isNfcEnabled = () => process.env.NFC_FIELD_CHECKIN_ENABLED === 'true';

export const checkNfcFeatureReadiness = async (pool: Pool) => {
  try {
    return await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: crypto.randomUUID() },
      async (client) => {
        const migration = await client.query<{ version: string }>(
          'SELECT version FROM public.schema_migrations ORDER BY version DESC LIMIT 1'
        );
        const version = migration.rows[0]?.version;
        if (version === nfcQuarantineMigrationVersion)
          return { ready: false as const, reason: 'nfc_security_quarantined' as const };
        if (version !== nfcMigrationVersion)
          return { ready: false as const, reason: 'nfc_schema_not_ready' as const };
        // 0048 lacks trusted identity, privacy and per-operation scoped authorization.
        // Never infer feature readiness from a version, SELECT privilege or index probe.
        // No supported version can enable NFC until the complete trusted flow is reviewed.
        return { ready: false as const, reason: 'nfc_authorization_unavailable' as const };
      }
    );
  } catch {
    return { ready: false as const, reason: 'nfc_schema_not_ready' as const };
  }
};

export const registerNfcFeature = (
  app: FastifyInstance,
  pool: Pool,
  register: (scope: FastifyInstance) => void
) => {
  if (!isNfcEnabled()) return;
  app.register(async (scope) => {
    const readiness = await checkNfcFeatureReadiness(pool);
    if (!readiness.ready) throw new Error(readiness.reason);
    register(scope);
  });
};

const sessionCookie = '__Host-qigong-admin';
const csrfCookie = '__Host-qigong-admin-csrf';
const stateCookie = '__Host-qigong-admin-state';
const token = () => randomBytes(32).toString('base64url');
const sha256 = (value: string) => createHash('sha256').update(value).digest();
const cookie = (name: string, value: string, age: number, httpOnly = true) =>
  `${name}=${value}; Path=/; Max-Age=${age}; Secure; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}`;
const clearCookie = (name: string) => cookie(name, '', 0);
const cookies = (request: FastifyRequest) =>
  Object.fromEntries(
    (request.headers.cookie ?? '').split(';').flatMap((item) => {
      const index = item.indexOf('=');
      return index < 0 ? [] : [[item.slice(0, index).trim(), item.slice(index + 1).trim()]];
    })
  );
const callbackUrl = (provider: AdminAuthProvider, request: FastifyRequest) => {
  const url = new URL(provider.callbackUrl);
  const query = request.query;
  if (typeof query !== 'object' || query === null) return url;
  for (const [key, value] of Object.entries(query)) {
    if (typeof value === 'string') url.searchParams.set(key, value);
  }
  return url;
};

const sendCallbackError = (
  request: FastifyRequest,
  reply: FastifyReply,
  errorCode: 'invalid_login_callback' | 'expired_login_callback'
) => {
  reply.header('set-cookie', clearCookie(stateCookie)).header('cache-control', 'no-store');
  if (!(request.headers.accept ?? '').includes('text/html')) {
    return reply.code(400).send({ error: errorCode });
  }
  const locale = resolveAdminLocale(request.query, request.headers.cookie);
  const copy =
    locale === 'en'
      ? {
          title: 'Sign-in session expired',
          heading: 'Sign-in session expired or changed',
          body: 'Your sign-in window may have timed out (5 minutes) or been replaced by another tab. Please sign in again.',
          login: 'Sign in again',
          home: 'Back to admin'
        }
      : locale === 'zh_CN'
        ? {
            title: '登录会话已超时或失效',
            heading: '登录会话已超时或失效',
            body: '可能因为登录页面停留超过 5 分钟，或同时开启了多个登录窗口导致状态被覆盖。请点击下方按钮重新登录。',
            login: '重新登录',
            home: '返回后台首页'
          }
        : {
            title: '登入工作階段已逾時或失效',
            heading: '登入工作階段已逾時或失效',
            body: '可能因為登入頁面停留超過 5 分鐘，或同時開啟了多個登入視窗導致狀態被覆寫。請點擊下方按鈕重新登入。',
            login: '重新登入',
            home: '回後台首頁'
          };
  return reply
    .code(400)
    .header('content-security-policy', adminContentSecurityPolicy)
    .header('x-content-type-options', 'nosniff')
    .type('text/html; charset=utf-8')
    .send(
      `<!doctype html><html lang="${htmlLocale(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${copy.title}</title><style>${adminBrandStyles}${adminLayoutStyles}.callback-card{max-width:520px;margin:2rem auto;padding:1.25rem;background:var(--surface,#fff);border:1px solid var(--border);border-radius:.65rem}.callback-actions{display:flex;flex-wrap:wrap;gap:.75rem;margin-top:1rem}.callback-actions a{display:inline-flex;align-items:center;min-height:var(--admin-control-height,40px);padding:.45rem .9rem;border-radius:.4rem;text-decoration:none;font-weight:600}.callback-actions a.primary{background:var(--brand-primary,#1d4ed8);color:#fff}.callback-actions a.secondary{border:1px solid var(--border);color:inherit}</style></head><body>${renderAdminLogo(locale)}<main class="callback-card"><h1>${copy.heading}</h1><p>${copy.body}</p><div class="callback-actions"><a class="primary" href="/admin/auth/login">${copy.login}</a><a class="secondary" href="/admin/">${copy.home}</a></div></main></body></html>`
    );
};

export const registerAdminRoutes = (
  app: FastifyInstance,
  pool: Pool,
  provider: AdminAuthProvider,
  lineLiffId?: string,
  inviteTransports: InviteTransports = {},
  venueQr?: VenueQrConfig,
  venueSuite: VenueSuiteConfig = {},
  learnerReviewEnabled = false,
  adminMcpInviteRevealKey?: Buffer
) => {
  app.get('/admin/auth/login', async (request, reply) => {
    const state = token();
    const verifier = token();
    const nonce = token();
    await withRequestContext(pool, 'qigong_api_runtime', { requestId: request.id }, (client) =>
      client.query('SELECT admin.start_login($1, $2, $3)', [state, verifier, nonce])
    );
    const redirect = await provider.begin(verifier, state, nonce);
    return reply.header('set-cookie', cookie(stateCookie, state, 300)).redirect(redirect.href);
  });

  app.get('/admin/auth/callback', async (request, reply) => {
    const params = callbackUrl(provider, request);
    const state = params.searchParams.get('state');
    if (!state || !params.searchParams.get('code') || cookies(request)[stateCookie] !== state) {
      return sendCallbackError(request, reply, 'invalid_login_callback');
    }
    const attempt = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: request.id },
      (client) =>
        client.query<{ verifier: string; nonce: string }>('SELECT * FROM admin.consume_login($1)', [
          state
        ])
    );
    if (attempt.rows.length !== 1)
      return sendCallbackError(request, reply, 'expired_login_callback');
    try {
      const claims = await provider.complete(
        params,
        attempt.rows[0]!.verifier,
        state,
        attempt.rows[0]!.nonce
      );
      const session = token();
      const allowed = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id },
        async (client) => {
          const result = await client.query<{ allowed: boolean }>(
            'SELECT admin.create_session($1, $2, $3) AS allowed',
            [session, claims.iss, claims.sub]
          );
          if (result.rows[0]?.allowed) {
            const refreshed = await client.query<{ ok: boolean }>(
              'SELECT admin.refresh_verified_profile($1,$2,$3,$4) ok',
              [claims.iss, claims.sub, claims.name ?? null, claims.verifiedEmail ?? null]
            );
            if (refreshed.rows[0]?.ok !== true)
              throw new Error('Administrator profile unavailable');
          }
          return result;
        }
      );
      const csrf = token();
      if (!allowed.rows[0]?.allowed) {
        const pending = token();
        const registered = await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: request.id },
          async (client) => {
            const result = await client.query<{ allowed: boolean }>(
              'SELECT admin.begin_access_login($1,$2,$3,$4,$5) allowed',
              [pending, claims.iss, claims.sub, claims.name ?? null, claims.verifiedEmail ?? null]
            );
            if (result.rows[0]?.allowed) {
              const refreshed = await client.query<{ ok: boolean }>(
                'SELECT admin.refresh_verified_profile($1,$2,$3,$4) ok',
                [claims.iss, claims.sub, claims.name ?? null, claims.verifiedEmail ?? null]
              );
              if (refreshed.rows[0]?.ok !== true)
                throw new Error('Administrator profile unavailable');
            }
            return result;
          }
        );
        if (!registered.rows[0]?.allowed)
          return reply
            .code(403)
            .header('set-cookie', [
              clearCookie(stateCookie),
              clearCookie(sessionCookie),
              clearCookie(accessCookie),
              clearCookie(csrfCookie)
            ])
            .send({ error: 'administrator_unavailable' });
        return reply
          .header('set-cookie', [
            clearCookie(stateCookie),
            clearCookie(sessionCookie),
            cookie(accessCookie, pending, 28800),
            cookie(csrfCookie, csrf, 28800, false)
          ])
          .header('cache-control', 'no-store')
          .redirect('/admin/access');
      }
      return reply
        .header('set-cookie', [
          clearCookie(stateCookie),
          clearCookie(accessCookie),
          cookie(sessionCookie, session, 28800),
          cookie(csrfCookie, csrf, 28800, false)
        ])
        .redirect('/admin/');
    } catch {
      app.log.warn({ requestId: request.id }, 'admin OIDC callback rejected');
      return sendCallbackError(request, reply, 'invalid_login_callback');
    }
  });

  const principalFor = async (request: FastifyRequest) => {
    const session = cookies(request)[sessionCookie];
    if (!session || session.length > 128) return null;
    const result = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: request.id },
      (client) =>
        client.query<{ principal_id: string | null }>(
          'SELECT admin.session_principal($1) AS principal_id',
          [session]
        )
    );
    return result.rows[0]?.principal_id ?? null;
  };

  app.get('/admin/auth/me', async (request, reply) => {
    const principalId = await principalFor(request);
    if (!principalId) return reply.code(401).send({ error: 'unauthenticated' });
    const result = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: request.id, principalId },
      (c) => c.query<{ allowed: boolean }>('SELECT admin.can_manage_admin_access() allowed')
    );
    return { principalId, canManageAdmins: result.rows[0]?.allowed === true };
  });

  app.get('/admin', async (request, reply) =>
    reply.redirect('/admin/' + new URL(request.url, 'http://localhost').search)
  );
  for (const [path, page] of [
    ['/admin/', 'overview'],
    ['/admin/leaderboard', 'leaderboard'],
    ['/admin/method-analysis', 'methods'],
    ['/admin/applications', 'review']
  ] as const) {
    app.get(path, async (request, reply) => {
      const locale = resolveAdminLocale(request.query, request.headers.cookie);
      void reply.header('set-cookie', cookie(adminLocaleCookie, locale, 31536000, false));
      const principalId = await principalFor(request);
      if (!principalId)
        return reply.header('cache-control', 'no-store').redirect('/admin/auth/login');
      const management = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id, principalId },
        (c) => c.query<{ allowed: boolean }>('SELECT admin.can_manage_admin_access() allowed')
      );
      let html: string;
      if (page === 'review') html = renderReviewPage(locale, management.rows[0]?.allowed === true);
      else {
        const permission = await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: request.id, principalId },
          (client) =>
            client.query<{ allowed: boolean }>(
              "SELECT admin.has_permission('stats.read') AND admin.has_permission('learner.read') AND admin.has_permission('checkin.read') AS allowed"
            )
        );
        if (permission.rows[0]?.allowed)
          html = renderAdminDashboard(page, locale, management.rows[0]?.allowed === true);
        else {
          void reply.code(403);
          html = renderAdminShell(
            page,
            '<p id="status" role="status">' + adminTexts(locale).reportDenied + '</p>',
            '',
            locale
          );
        }
      }
      return reply
        .header('cache-control', 'no-store')
        .header('referrer-policy', 'no-referrer')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', adminContentSecurityPolicy)
        .type('text/html; charset=utf-8')
        .send(html);
    });
  }

  type ReportTimingView =
    'filters' | 'overview' | 'status' | 'leaderboard' | 'methods' | 'search' | 'person' | 'unknown';
  type ReportTimingOutcome =
    | 'ok'
    | 'unauthenticated'
    | 'invalid_query'
    | 'forbidden'
    | 'not_found'
    | 'bad_request'
    | 'error';
  const roundMs = (ms: number) => Math.round(Math.max(0, ms) * 10) / 10;
  const emitReportTiming = (record: {
    view: ReportTimingView;
    statusCode: 200 | 400 | 401 | 403 | 404 | 503;
    outcome: ReportTimingOutcome;
    durationMs: number;
    authMs: number;
    reportMs: number;
    period: 'week' | 'month' | 'quarter' | 'year' | '30d' | '90d' | 'unknown';
    state: 'checked' | 'pending' | 'none' | 'unknown';
    platform: 'telegram' | 'line' | 'whatsapp' | 'all' | 'unknown';
    hasRegion: boolean;
    hasQuery: boolean;
    hasPersonId: boolean;
  }) => {
    try {
      console.info(JSON.stringify({ event: 'admin_report_timing', ...record }));
    } catch {
      // Timing diagnostics must never fail report responses.
    }
  };

  app.get('/admin/api/reports/:view', async (request, reply) => {
    const startedAt = performance.now();
    void reply.header('cache-control', 'no-store');
    const principalId = await principalFor(request);
    const authMs = roundMs(performance.now() - startedAt);
    const params = z.object({ view: reportViewSchema }).safeParse(request.params);
    const timingView: ReportTimingView = params.success ? params.data.view : 'unknown';
    const query = reportQuerySchema.safeParse(request.query);
    const timingMeta = query.success
      ? {
          period: query.data.period,
          state: timingView === 'status' ? query.data.state : ('none' as const),
          platform: query.data.platform ?? ('all' as const),
          hasRegion: Boolean(query.data.region),
          hasQuery: query.data.q.length > 0,
          hasPersonId: Boolean(query.data.personId)
        }
      : {
          period: 'unknown' as const,
          state: 'unknown' as const,
          platform: 'unknown' as const,
          hasRegion: false,
          hasQuery: false,
          hasPersonId: false
        };
    if (!principalId) {
      emitReportTiming({
        view: timingView,
        statusCode: 401,
        outcome: 'unauthenticated',
        durationMs: roundMs(performance.now() - startedAt),
        authMs,
        reportMs: 0,
        ...timingMeta
      });
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    if (!params.success || !query.success) {
      emitReportTiming({
        view: timingView,
        statusCode: 400,
        outcome: 'invalid_query',
        durationMs: roundMs(performance.now() - startedAt),
        authMs,
        reportMs: 0,
        ...timingMeta
      });
      return reply.code(400).send({ error: 'invalid_report_query' });
    }
    const reportStartedAt = performance.now();
    try {
      const result = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id, principalId },
        (client) =>
          getAdminReport(client, params.data.view, {
            ...query.data,
            lang: query.data.lang ?? resolveAdminLocale({}, request.headers.cookie)
          })
      );
      const reportMs = roundMs(performance.now() - reportStartedAt);
      const durationMs = roundMs(performance.now() - startedAt);
      void reply.header('server-timing', `total;dur=${durationMs.toFixed(1)}`);
      emitReportTiming({
        view: timingView,
        statusCode: 200,
        outcome: 'ok',
        durationMs,
        authMs,
        reportMs,
        ...timingMeta
      });
      return result;
    } catch (error) {
      const reportMs = roundMs(performance.now() - reportStartedAt);
      const durationMs = roundMs(performance.now() - startedAt);
      if (error instanceof ReportError) {
        const statusCode = error.status === 403 ? 403 : error.status === 404 ? 404 : (400 as const);
        const outcome: ReportTimingOutcome =
          statusCode === 403 ? 'forbidden' : statusCode === 404 ? 'not_found' : 'bad_request';
        emitReportTiming({
          view: timingView,
          statusCode,
          outcome,
          durationMs,
          authMs,
          reportMs,
          ...timingMeta
        });
        return reply.code(error.status).send({ error: error.message });
      }
      emitReportTiming({
        view: timingView,
        statusCode: 503,
        outcome: 'error',
        durationMs,
        authMs,
        reportMs,
        ...timingMeta
      });
      app.log.error({ requestId: request.id }, 'admin report unavailable');
      return reply.code(503).send({ error: 'report_unavailable' });
    }
  });

  const reviewFilter = z
    .object({
      lang: localeSchema.optional(),
      status: z.enum(['pending', 'rejected']).default('pending'),
      page: z.coerce.number().int().min(1).max(100000).default(1)
    })
    .strict();
  const reviewCsrf = (request: FastifyRequest) => {
    const csrf = request.headers['x-csrf-token'];
    const expected = cookies(request)[csrfCookie];
    return (
      typeof csrf === 'string' && !!expected && timingSafeEqual(sha256(csrf), sha256(expected))
    );
  };
  // Keep names, email addresses and phone numbers out of request URLs and access logs.
  const listApplications = async (request: FastifyRequest, reply: FastifyReply) => {
    const principalId = await principalFor(request);
    if (!principalId) return reply.code(401).send({ error: 'unauthenticated' });
    void reply.header('cache-control', 'no-store');
    if (request.method === 'POST' && !reviewCsrf(request))
      return reply.code(403).send({ error: 'invalid_csrf' });
    const filter = reviewFilter.safeParse(request.query);
    const search = z
      .object({ query: z.string().trim().max(254) })
      .strict()
      .safeParse(request.method === 'POST' ? request.body : { query: '' });
    if (!filter.success || !search.success)
      return reply.code(400).send({ error: 'invalid_filter' });
    const { status, page, lang } = filter.data;
    const locale = lang ?? resolveAdminLocale({}, request.headers.cookie);
    const { applications, hasNext, regions } = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: request.id, principalId },
      async (client) => {
        // During a rolling upgrade the previous schema still serves reviews without hints.
        const hints =
          status === 'pending' &&
          (
            await client.query<{ available: boolean }>(
              "SELECT to_regprocedure('admin.pending_roster_hint(uuid)') IS NOT NULL AS available"
            )
          ).rows[0]?.available;
        const rows = await client.query(
          `SELECT application.id, application.platform, application.display_name, application.learner_name,
             ${hints ? 'admin.pending_roster_hint(application.id)' : 'NULL::text'} AS roster_hint,
             application.website_email, application.phone_e164, application.requested_region_id,
             region.${adminNameColumn(locale)} AS region_name, application.status, application.created_at,
             application.decided_at, application.rejection_reason, extract(epoch from application.updated_at)::text AS revision
        FROM identity.onboarding_applications application
        LEFT JOIN core.regions region ON region.id=application.requested_region_id
       WHERE application.status=$1 AND ($1='rejected' OR (application.learner_name IS NOT NULL
         AND application.website_email IS NOT NULL AND application.phone_e164 IS NOT NULL))
         AND ($2='' OR strpos(lower(application.learner_name),lower($2))>0
           OR strpos(lower(application.display_name),lower($2))>0
           OR strpos(lower(application.website_email),lower($2))>0 OR strpos(application.phone_e164,$2)>0)
       ORDER BY application.decided_at DESC,application.created_at,application.id LIMIT 101 OFFSET $3`,
          [status, search.data.query, (page - 1) * 100]
        );
        const regionRows =
          status === 'pending'
            ? await client.query<{ id: string; name: string }>(
                `SELECT id, ${adminNameColumn(locale)} AS name
                   FROM core.regions
                  WHERE active AND region_type='operational'
                  ORDER BY code`
              )
            : { rows: [] as { id: string; name: string }[] };
        return {
          applications: rows.rows.slice(0, 100),
          hasNext: rows.rows.length > 100,
          regions: regionRows.rows
        };
      }
    );
    return { applications, hasNext, regions };
  };
  app.get('/admin/api/applications', listApplications);
  app.post('/admin/api/applications', listApplications);

  const revision = z.string().regex(/^\d{1,15}\.\d{6}$/);
  app.post('/admin/api/applications/:id/reconsider', async (request, reply) => {
    void reply.header('cache-control', 'no-store');
    const principalId = await principalFor(request);
    if (!principalId) return reply.code(401).send({ error: 'unauthenticated' });
    if (!reviewCsrf(request)) return reply.code(403).send({ error: 'invalid_csrf' });
    const params = z.object({ id: z.uuid() }).safeParse(request.params);
    const body = z
      .object({
        decision: z.enum(['approved', 'pending']),
        reason: z.string().trim().min(1).max(1000),
        revision
      })
      .strict()
      .safeParse(request.body);
    if (!params.success || !body.success)
      return reply.code(400).send({ error: 'invalid_decision' });
    try {
      await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id, principalId },
        (client) =>
          client.query('SELECT identity.reconsider_application($1,$2,$3,$4)', [
            params.data.id,
            body.data.revision,
            body.data.decision,
            body.data.reason
          ])
      );
      return { status: body.data.decision };
    } catch (error) {
      if (
        validReviewConflict(error) ||
        (error instanceof Error &&
          'code' in error &&
          ['42501', '23505', '40001'].includes(String(error.code)))
      )
        return reply.code(409).send({ error: 'application_review_rejected' });
      app.log.warn({ requestId: request.id }, 'application reconsideration unavailable');
      return reply.code(503).send({ error: 'application_review_unavailable' });
    }
  });

  app.post('/admin/api/applications/:id/update', { bodyLimit: 4096 }, async (request, reply) => {
    void reply.header('cache-control', 'no-store');
    const principalId = await principalFor(request);
    if (!principalId) return reply.code(401).send({ error: 'unauthenticated' });
    if (!reviewCsrf(request)) return reply.code(403).send({ error: 'invalid_csrf' });
    const params = z.object({ id: z.uuid() }).safeParse(request.params);
    const body = z
      .object({
        revision,
        regionId: z.uuid(),
        email: z
          .string()
          .trim()
          .min(3)
          .max(254)
          .refine((value) => !value.includes('\0') && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)),
        phone: z
          .string()
          .trim()
          .regex(/^\+[1-9][0-9]{6,14}$/),
        reason: z
          .string()
          .trim()
          .refine(
            (value) => [...value].length >= 1 && [...value].length <= 500 && !value.includes('\0')
          )
      })
      .strict()
      .safeParse(request.body);
    if (!params.success || !body.success)
      return reply.code(400).send({ error: 'invalid_application_update' });
    try {
      const updated = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id, principalId },
        (client) =>
          client.query<{ data: unknown }>(
            'SELECT identity.update_pending_application($1,$2,$3,$4,$5,$6) AS data',
            [
              params.data.id,
              body.data.revision,
              body.data.regionId,
              body.data.email,
              body.data.phone,
              body.data.reason
            ]
          )
      );
      return updated.rows[0]?.data ?? { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (
        message === 'no application changes' ||
        message === 'invalid application region' ||
        message === 'invalid application email' ||
        message === 'invalid application phone' ||
        message === 'invalid application edit reason'
      ) {
        return reply.code(400).send({
          error:
            message === 'no application changes'
              ? 'no_application_changes'
              : 'invalid_application_update'
        });
      }
      if (
        message === 'onboarding review permission denied' ||
        (error instanceof Error && 'code' in error && String(error.code) === '42501')
      ) {
        return reply.code(403).send({ error: 'application_edit_denied' });
      }
      if (
        message === 'application is not pending' ||
        message === 'application edit conflict' ||
        (error instanceof Error &&
          'code' in error &&
          ['23505', '40001'].includes(String(error.code)))
      ) {
        return reply.code(409).send({ error: 'application_edit_conflict' });
      }
      app.log.warn({ requestId: request.id }, 'application update unavailable');
      return reply.code(503).send({ error: 'application_edit_unavailable' });
    }
  });

  const decisionSchema = z.object({
    decision: z.enum(['approved', 'rejected']),
    revision: revision.optional(),
    reason: z.string().trim().min(1).max(1000).optional()
  });
  const validReviewConflict = (error: unknown) =>
    error instanceof Error &&
    /^(application reconsideration conflict|application is not pending|onboarding review permission denied|rejection reason required|region and display name required for approval|invalid review decision|application identity details required before approval)$/.test(
      error.message
    );

  const batchSchema = z
    .object({
      ids: z.array(z.uuid()).min(1).max(100),
      revisions: z.record(z.uuid(), revision).optional()
    })
    .refine(({ ids }) => new Set(ids).size === ids.length, 'duplicate application IDs');
  app.post('/admin/api/applications/batch-approve', async (request, reply) => {
    const principalId = await principalFor(request);
    if (!principalId) return reply.code(401).send({ error: 'unauthenticated' });
    const values = cookies(request);
    const csrf = request.headers['x-csrf-token'];
    if (
      typeof csrf !== 'string' ||
      !values[csrfCookie] ||
      !timingSafeEqual(sha256(csrf), sha256(values[csrfCookie]))
    ) {
      return reply.code(403).send({ error: 'invalid_csrf' });
    }
    const parsed = batchSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_batch' });

    const results: Array<{ id: string; status: 'approved' | 'conflict' | 'unavailable' }> = [];
    for (const id of parsed.data.ids) {
      try {
        await withRequestContext(
          pool,
          'qigong_api_runtime',
          { requestId: request.id, principalId },
          (client) =>
            client.query('SELECT identity.review_pending_application($1,$2,$3,$4)', [
              id,
              parsed.data.revisions?.[id] ?? null,
              'approved',
              null
            ])
        );
        results.push({ id, status: 'approved' });
      } catch (error) {
        app.log.warn({ requestId: request.id }, 'batch application review rejected');
        results.push({ id, status: validReviewConflict(error) ? 'conflict' : 'unavailable' });
      }
    }
    return { results };
  });

  app.post('/admin/api/applications/:id/decision', async (request, reply) => {
    const principalId = await principalFor(request);
    if (!principalId) return reply.code(401).send({ error: 'unauthenticated' });
    const values = cookies(request);
    const csrf = request.headers['x-csrf-token'];
    if (
      typeof csrf !== 'string' ||
      !values[csrfCookie] ||
      !timingSafeEqual(sha256(csrf), sha256(values[csrfCookie]))
    ) {
      return reply.code(403).send({ error: 'invalid_csrf' });
    }
    const parsed = decisionSchema.safeParse(request.body);
    const params = z.object({ id: z.uuid() }).safeParse(request.params);
    if (
      !parsed.success ||
      !params.success ||
      (parsed.data.decision === 'rejected' && !parsed.data.reason)
    ) {
      return reply.code(400).send({ error: 'invalid_decision' });
    }
    try {
      const result = await withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: request.id, principalId },
        (client) =>
          client.query<{ person_id: string | null }>(
            'SELECT identity.review_pending_application($1,$2,$3,$4) AS person_id',
            [
              params.data.id,
              parsed.data.revision ?? null,
              parsed.data.decision,
              parsed.data.reason ?? null
            ]
          )
      );
      return { status: parsed.data.decision, personId: result.rows[0]?.person_id ?? null };
    } catch (error) {
      app.log.warn({ requestId: request.id }, 'application review rejected');
      if (validReviewConflict(error)) {
        return reply.code(409).send({ error: 'application_review_rejected' });
      }
      return reply.code(503).send({ error: 'application_review_unavailable' });
    }
  });

  registerAdminAccessRoutes(app, pool, principalFor, (request) => {
    const csrf = request.headers['x-csrf-token'];
    const saved = cookies(request)[csrfCookie];
    return (
      typeof csrf === 'string' &&
      typeof saved === 'string' &&
      saved.length > 0 &&
      timingSafeEqual(sha256(csrf), sha256(saved))
    );
  });

  registerAdminAchievementRoutes(
    app,
    pool,
    principalFor,
    (request) => {
      const value = request.headers['x-csrf-token'],
        saved = cookies(request)[csrfCookie];
      return (
        typeof value === 'string' &&
        typeof saved === 'string' &&
        saved.length > 0 &&
        timingSafeEqual(sha256(value), sha256(saved))
      );
    },
    (request) => cookies(request)[sessionCookie]
  );

  registerAdminActivityRoutes(
    app,
    pool,
    principalFor,
    (request) => {
      const value = request.headers['x-csrf-token'],
        saved = cookies(request)[csrfCookie];
      return (
        typeof value === 'string' &&
        typeof saved === 'string' &&
        saved.length > 0 &&
        timingSafeEqual(sha256(value), sha256(saved))
      );
    },
    (request) => cookies(request)[sessionCookie]
  );

  registerAdminJournalRoutes(app, pool, principalFor, (request) => {
    const value = request.headers['x-csrf-token'],
      saved = cookies(request)[csrfCookie];
    return (
      typeof value === 'string' &&
      typeof saved === 'string' &&
      saved.length > 0 &&
      timingSafeEqual(sha256(value), sha256(saved))
    );
  });

  registerAdminLearnerRoutes(app, pool, principalFor, (request) => {
    const value = request.headers['x-csrf-token'],
      saved = cookies(request)[csrfCookie];
    return (
      typeof value === 'string' &&
      typeof saved === 'string' &&
      saved.length > 0 &&
      timingSafeEqual(sha256(value), sha256(saved))
    );
  });

  registerAdminRosterRoutes(app, pool, principalFor, (request) => {
    const value = request.headers['x-csrf-token'],
      saved = cookies(request)[csrfCookie];
    return (
      typeof value === 'string' &&
      typeof saved === 'string' &&
      saved.length > 0 &&
      timingSafeEqual(sha256(value), sha256(saved))
    );
  });

  registerAdminChannelInvites(
    app,
    pool,
    inviteTransports,
    principalFor,
    (request) => {
      const value = request.headers['x-csrf-token'],
        saved = cookies(request)[csrfCookie];
      return (
        typeof value === 'string' &&
        typeof saved === 'string' &&
        saved.length > 0 &&
        timingSafeEqual(sha256(value), sha256(saved))
      );
    },
    (request) => cookies(request)[sessionCookie]
  );

  if (lineLiffId)
    registerAdminLineInvites(app, pool, lineLiffId, principalFor, (request) => {
      const value = request.headers['x-csrf-token'],
        saved = cookies(request)[csrfCookie];
      return (
        typeof value === 'string' &&
        typeof saved === 'string' &&
        saved.length > 0 &&
        timingSafeEqual(sha256(value), sha256(saved))
      );
    });

  registerAdminGuidanceRoutes(app, {
    pool,
    adminOrigin: new URL(provider.callbackUrl).origin,
    sessionFor: (request) => cookies(request)[sessionCookie] ?? null,
    validCsrf: (request) => {
      const value = request.headers['x-csrf-token'];
      const saved = cookies(request)[csrfCookie];
      return (
        typeof value === 'string' &&
        typeof saved === 'string' &&
        saved.length > 0 &&
        timingSafeEqual(sha256(value), sha256(saved))
      );
    },
    principalFor
  });
  registerAdminMcpOperationsRoutes(app, {
    pool,
    adminOrigin: new URL(provider.callbackUrl).origin,
    sessionFor: (request) => cookies(request)[sessionCookie] ?? null,
    validCsrf: (request) => {
      const value = request.headers['x-csrf-token'];
      const saved = cookies(request)[csrfCookie];
      return (
        typeof value === 'string' &&
        typeof saved === 'string' &&
        saved.length > 0 &&
        timingSafeEqual(sha256(value), sha256(saved))
      );
    },
    principalFor,
    ...(adminMcpInviteRevealKey ? { inviteRevealKey: adminMcpInviteRevealKey } : {})
  });

  registerReviewNotificationRoutes(
    app,
    pool,
    principalFor,
    (request) => {
      const value = request.headers['x-csrf-token'],
        saved = cookies(request)[csrfCookie];
      return (
        typeof value === 'string' &&
        typeof saved === 'string' &&
        saved.length > 0 &&
        timingSafeEqual(sha256(value), sha256(saved))
      );
    },
    learnerReviewEnabled
  );

  // Credentials never leave this private cookie boundary. Every supported route
  // operation revalidates session + action + region through the controlled runner.
  const venueAdminServiceFor = (request: FastifyRequest): VenueAdminService =>
    createVenueAdminService(async (operation) => {
      const values = cookies(request);
      const session = values[sessionCookie];
      // Match token()'s 32-byte base64url output, not a caller-supplied UUID.
      // Ambiguous duplicate cookies must not choose an identity by ordering.
      const count = (name: string) =>
        (request.headers.cookie ?? '')
          .split(';')
          .filter((item) => item.trim().startsWith(`${name}=`)).length;
      if (!session || !/^[A-Za-z0-9_-]{43}$/.test(session) || count(sessionCookie) !== 1)
        return { ok: false, error: 'unauthenticated' };
      if (operation.operation === 'field.write') {
        const csrf = request.headers['x-csrf-token'];
        const saved = values[csrfCookie];
        if (
          !['POST', 'PUT', 'PATCH'].includes(request.method) ||
          typeof csrf !== 'string' ||
          !/^[A-Za-z0-9_-]{43}$/.test(csrf) ||
          !saved ||
          count(csrfCookie) !== 1 ||
          !timingSafeEqual(sha256(csrf), sha256(saved))
        )
          return { ok: false, error: 'invalid_csrf' };
      }
      // No prior principal/capability is trusted or cached. The runner resolves
      // the session and 0050 rechecks the operation + region in each transaction.
      return runVenueAttendanceAdminOperation(pool, request.id, session, operation);
    });

  // Share the private cookie boundary, never principal UUIDs as credentials.
  const venueCookie = (request: FastifyRequest, name: string): string | null => {
    const matches = (request.headers.cookie ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.startsWith(name + '='));
    if (matches.length !== 1) return null;
    const value = matches[0]!.slice(name.length + 1);
    return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
  };
  const venueSessionFor = (request: FastifyRequest) => venueCookie(request, sessionCookie);
  const venuePrincipalFor = (request: FastifyRequest) =>
    venueSessionFor(request) ? principalFor(request) : Promise.resolve(null);
  const venueValidCsrf = (request: FastifyRequest): boolean => {
    const saved = venueCookie(request, csrfCookie);
    const supplied = request.headers['x-csrf-token'];
    return (
      saved !== null &&
      typeof supplied === 'string' &&
      /^[A-Za-z0-9_-]{43}$/.test(supplied) &&
      timingSafeEqual(sha256(saved), sha256(supplied))
    );
  };
  if (venueSuite.management || venueSuite.people) {
    const adminOrigin = new URL(provider.callbackUrl).origin;
    const venueCapabilitiesFor = (request: FastifyRequest, regionId?: string) =>
      readVenueAdminCapabilities(
        pool,
        request.id,
        venueSessionFor(request) ?? '',
        venueSuite,
        regionId
      );
    // Navigation is permission-aware, but never a substitute for per-operation SQL authorization.
    app.get('/admin/api/venue-suite', async (request, reply) => {
      reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
      if (!venueSessionFor(request)) return reply.code(401).send({ error: 'unauthenticated' });
      if (!z.object({}).strict().safeParse(request.query).success)
        return reply.code(400).send({ error: 'invalid_query' });
      try {
        const { management, people } = await venueCapabilitiesFor(request);
        return { management, people };
      } catch (error) {
        const unauthorized = error instanceof Error && error.message === 'unauthenticated';
        return reply
          .code(unauthorized ? 401 : 503)
          .send({ error: unauthorized ? 'unauthenticated' : 'venue_capabilities_unavailable' });
      }
    });
    app.get('/admin/api/venue-suite/regions', async (request, reply) => {
      reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
      const session = venueSessionFor(request);
      if (!session) return reply.code(401).send({ error: 'unauthenticated' });
      if (!z.object({}).strict().safeParse(request.query).success)
        return reply.code(400).send({ error: 'invalid_query' });
      try {
        return await readVenueManagementRegions(
          pool,
          request.id,
          session,
          resolveAdminLocale({}, request.headers.cookie)
        );
      } catch (error) {
        const unauthorized = error instanceof Error && error.message === 'unauthenticated';
        return reply
          .code(unauthorized ? 401 : 503)
          .send({ error: unauthorized ? 'unauthenticated' : 'venue_regions_unavailable' });
      }
    });
    app.post(
      '/admin/api/venue-suite/capabilities',
      {
        bodyLimit: 1024,
        errorHandler: (error, _request, reply) => {
          const status =
            typeof error.statusCode === 'number' && [400, 413, 415].includes(error.statusCode)
              ? error.statusCode
              : 503;
          void reply
            .header('cache-control', 'no-store')
            .header('referrer-policy', 'no-referrer')
            .code(status)
            .send({ error: status === 503 ? 'venue_capabilities_unavailable' : 'invalid_request' });
        }
      },
      async (request, reply) => {
        reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
        if (!venueSessionFor(request)) return reply.code(401).send({ error: 'unauthenticated' });
        if (
          request.headers.origin !== adminOrigin ||
          !venueValidCsrf(request) ||
          (request.headers['sec-fetch-site'] !== undefined &&
            request.headers['sec-fetch-site'] !== 'same-origin')
        )
          return reply.code(403).send({ error: 'invalid_csrf_or_origin' });
        const parsed = z.object({ regionId: z.uuid() }).strict().safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'invalid_request' });
        try {
          return await venueCapabilitiesFor(request, parsed.data.regionId);
        } catch (error) {
          const unauthorized = error instanceof Error && error.message === 'unauthenticated';
          return reply
            .code(unauthorized ? 401 : 503)
            .send({ error: unauthorized ? 'unauthenticated' : 'venue_capabilities_unavailable' });
        }
      }
    );
    if (venueSuite.management)
      registerVenueManagementRoutes(app, pool, {
        ...venueSuite.management,
        adminOrigin,
        sessionFor: venueSessionFor,
        validCsrf: venueValidCsrf,
        principalFor: venuePrincipalFor
      });
    if (venueSuite.people) {
      if (venueSuite.people.publicOrigin !== adminOrigin)
        throw new Error('venue people origin must match the configured admin origin');
      registerVenuePeopleRoutes(app, {
        config: venueSuite.people,
        service: createVenuePeopleService(pool),
        pagePrincipalFor: venuePrincipalFor
      });
      registerVenueReportingRoutes(app, {
        config: venueSuite.people,
        service: createVenueReportingService(pool),
        pagePrincipalFor: venuePrincipalFor
      });
    }
  }

  if (venueQr?.enabled) {
    registerVenueQrAdminRoutes(
      app,
      pool,
      (request) => {
        const values = cookies(request);
        const session = values[sessionCookie];
        const saved = values[csrfCookie];
        const csrf = request.headers['x-csrf-token'];
        const count = (name: string) =>
          (request.headers.cookie ?? '')
            .split(';')
            .filter((part) => part.trim().startsWith(name + '=')).length;
        if (
          request.headers.origin !== venueQr.publicOrigin ||
          !session ||
          !/^[A-Za-z0-9_-]{43}$/.test(session) ||
          count(sessionCookie) !== 1 ||
          !saved ||
          count(csrfCookie) !== 1 ||
          typeof csrf !== 'string' ||
          !/^[A-Za-z0-9_-]{43}$/.test(csrf) ||
          !timingSafeEqual(sha256(csrf), sha256(saved))
        )
          return null;
        return session;
      },
      principalFor
    );
  }

  registerNfcFeature(app, pool, (scope) => {
    registerAdminFieldRoutes(
      scope,
      pool,
      principalFor,
      (request) => {
        const value = request.headers['x-csrf-token'],
          saved = cookies(request)[csrfCookie];
        return (
          typeof value === 'string' &&
          typeof saved === 'string' &&
          saved.length > 0 &&
          timingSafeEqual(sha256(value), sha256(saved))
        );
      },
      lineLiffId,
      venueAdminServiceFor
    );

    registerAdminAttendanceRoutes(scope, pool, principalFor, lineLiffId, venueAdminServiceFor);
  });

  app.post('/admin/auth/logout', async (request, reply) => {
    const values = cookies(request);
    const csrf = request.headers['x-csrf-token'];
    if (
      !csrf ||
      typeof csrf !== 'string' ||
      !values[csrfCookie] ||
      !timingSafeEqual(sha256(csrf), sha256(values[csrfCookie]))
    ) {
      return reply.code(403).send({ error: 'invalid_csrf' });
    }
    if (values[sessionCookie]) {
      await withRequestContext(pool, 'qigong_api_runtime', { requestId: request.id }, (client) =>
        client.query('SELECT admin.revoke_session($1)', [values[sessionCookie]])
      );
    }
    if (values[accessCookie])
      await withRequestContext(pool, 'qigong_api_runtime', { requestId: request.id }, (client) =>
        client.query('SELECT admin.revoke_access_session($1)', [values[accessCookie]])
      );
    return reply
      .header('set-cookie', [
        clearCookie(sessionCookie),
        clearCookie(accessCookie),
        clearCookie(csrfCookie)
      ])
      .send({ ok: true });
  });

  return Object.freeze({ venueAdminServiceFor });
};
