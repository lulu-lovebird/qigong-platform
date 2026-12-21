import type { FastifyInstance, FastifyRequest } from 'fastify';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';
import { adminContentSecurityPolicy } from './admin-branding.js';
import { resolveAdminLocale } from './admin-locale.js';
import { renderAdminRosterPage } from './admin-roster-page.js';
import { parseLearnerRosterCsv, resolveRosterDefaultCountryCode } from './learner-roster-csv.js';
import { supportedCountryPhoneRules } from './phone-e164.js';

const rosterQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(1000).default(1),
    region: z
      .string()
      .max(64)
      .regex(/^[a-zA-Z0-9_-]+$/)
      .optional(),
    q: z.string().trim().max(100).default('')
  })
  .strict();

const rosterImportBodySchema = z
  .object({
    csvText: z.string().min(1).max(1_500_000),
    regionCode: z.string().trim().min(1).max(64).nullable().optional(),
    defaultCountryCode: z
      .string()
      .refine((val) => Object.prototype.hasOwnProperty.call(supportedCountryPhoneRules, val), {
        message: 'unsupported_country_code'
      })
      .default('+886')
  })
  .strict();

const uuidSchema = z.string().uuid();

export const registerAdminRosterRoutes = (
  app: FastifyInstance,
  pool: Pool,
  principalFor: (r: FastifyRequest) => Promise<string | null>,
  validCsrf: (r: FastifyRequest) => boolean
) => {
  const execute = async <T>(
    principalId: string,
    requestId: string,
    sql: string,
    values: unknown[] = []
  ): Promise<T> =>
    (
      await withRequestContext(pool, 'qigong_api_runtime', { principalId, requestId }, (c) =>
        c.query<{ data: T }>(sql, values)
      )
    ).rows[0]!.data;

  const getCapabilities = (principalId: string, requestId: string) =>
    execute<{
      canImportRoster: boolean;
      hasGlobalScope: boolean;
      regions: Array<{ code: string; nameZhTw: string; nameEn: string }>;
      canManageAdmins: boolean;
    }>(
      principalId,
      requestId,
      `SELECT (admin.roster_import_capabilities() || jsonb_build_object('canManageAdmins', admin.can_manage_admin_access(),
        'canFilterRegion',to_regprocedure('admin.list_learner_roster_region(integer,text,text)') IS NOT NULL)) AS data`
    );

  const mapError = (e: unknown) => {
    const message = e instanceof Error ? e.message : '';
    if (message === 'roster import access denied') {
      return { status: 403, code: 'roster_access_denied' };
    }
    if (message === 'roster entry unavailable') {
      return { status: 404, code: 'roster_entry_not_found' };
    }
    if (message.startsWith('invalid ')) {
      return { status: 400, code: 'invalid_roster_request' };
    }
    return { status: 503, code: 'roster_service_unavailable' };
  };

  app.get('/admin/learner-roster', async (request, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    const principal = await principalFor(request);
    if (!principal) return reply.redirect('/admin/auth/login');
    const cap = await getCapabilities(principal, request.id);
    if (!cap.canImportRoster) return reply.code(403).send({ error: 'roster_access_denied' });
    return reply
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', adminContentSecurityPolicy)
      .type('text/html; charset=utf-8')
      .send(
        renderAdminRosterPage(
          resolveAdminLocale(request.query, request.headers.cookie),
          cap.canManageAdmins
        )
      );
  });

  type RosterTimingEndpoint = 'capabilities' | 'list';
  type RosterTimingOutcome = 'ok' | 'unauthenticated' | 'invalid_query' | 'forbidden' | 'error';
  const roundMs = (ms: number) => Math.round(Math.max(0, ms) * 10) / 10;
  const pageBucket = (page: number): '1' | '2-10' | '11+' =>
    page <= 1 ? '1' : page <= 10 ? '2-10' : '11+';
  const emitRosterTiming = (record: {
    endpoint: RosterTimingEndpoint;
    statusCode: 200 | 400 | 401 | 403 | 503;
    outcome: RosterTimingOutcome;
    durationMs: number;
    authMs: number;
    queryMs: number;
    hasQuery: boolean;
    pageBucket: '1' | '2-10' | '11+' | 'none' | 'unknown';
  }) => {
    try {
      console.info(JSON.stringify({ event: 'admin_roster_timing', ...record }));
    } catch {
      // Timing diagnostics must never fail roster responses.
    }
  };

  app.get('/admin/api/learner-roster/capabilities', async (request, reply) => {
    const startedAt = performance.now();
    reply.header('cache-control', 'no-store');
    const principal = await principalFor(request);
    const authMs = roundMs(performance.now() - startedAt);
    if (!principal) {
      emitRosterTiming({
        endpoint: 'capabilities',
        statusCode: 401,
        outcome: 'unauthenticated',
        durationMs: roundMs(performance.now() - startedAt),
        authMs,
        queryMs: 0,
        hasQuery: false,
        pageBucket: 'none'
      });
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    const queryStartedAt = performance.now();
    try {
      const cap = await getCapabilities(principal, request.id);
      const queryMs = roundMs(performance.now() - queryStartedAt);
      const durationMs = roundMs(performance.now() - startedAt);
      reply.header('server-timing', `total;dur=${durationMs.toFixed(1)}`);
      emitRosterTiming({
        endpoint: 'capabilities',
        statusCode: 200,
        outcome: 'ok',
        durationMs,
        authMs,
        queryMs,
        hasQuery: false,
        pageBucket: 'none'
      });
      return cap;
    } catch (e) {
      const mapped = mapError(e);
      const statusCode = mapped.status === 403 ? 403 : mapped.status === 400 ? 400 : 503;
      emitRosterTiming({
        endpoint: 'capabilities',
        statusCode,
        outcome: statusCode === 403 ? 'forbidden' : statusCode === 400 ? 'invalid_query' : 'error',
        durationMs: roundMs(performance.now() - startedAt),
        authMs,
        queryMs: roundMs(performance.now() - queryStartedAt),
        hasQuery: false,
        pageBucket: 'none'
      });
      return reply.code(mapped.status).send({ error: mapped.code });
    }
  });

  app.get('/admin/api/learner-roster', async (request, reply) => {
    const startedAt = performance.now();
    reply.header('cache-control', 'no-store');
    const principal = await principalFor(request);
    const authMs = roundMs(performance.now() - startedAt);
    const parsed = rosterQuerySchema.safeParse(request.query ?? {});
    const meta = parsed.success
      ? { hasQuery: parsed.data.q.length > 0, pageBucket: pageBucket(parsed.data.page) }
      : { hasQuery: false, pageBucket: 'unknown' as const };
    if (!principal) {
      emitRosterTiming({
        endpoint: 'list',
        statusCode: 401,
        outcome: 'unauthenticated',
        durationMs: roundMs(performance.now() - startedAt),
        authMs,
        queryMs: 0,
        ...meta
      });
      return reply.code(401).send({ error: 'unauthenticated' });
    }
    if (!parsed.success) {
      emitRosterTiming({
        endpoint: 'list',
        statusCode: 400,
        outcome: 'invalid_query',
        durationMs: roundMs(performance.now() - startedAt),
        authMs,
        queryMs: 0,
        ...meta
      });
      return reply.code(400).send({ error: 'invalid_roster_request' });
    }
    const queryStartedAt = performance.now();
    try {
      const result = await execute(
        principal,
        request.id,
        parsed.data.region
          ? 'SELECT admin.list_learner_roster_region($1, $2, $3) AS data'
          : 'SELECT admin.list_learner_roster($1, $2) AS data',
        parsed.data.region
          ? [parsed.data.page, parsed.data.q, parsed.data.region]
          : [parsed.data.page, parsed.data.q]
      );
      const queryMs = roundMs(performance.now() - queryStartedAt);
      const durationMs = roundMs(performance.now() - startedAt);
      reply.header('server-timing', `total;dur=${durationMs.toFixed(1)}`);
      emitRosterTiming({
        endpoint: 'list',
        statusCode: 200,
        outcome: 'ok',
        durationMs,
        authMs,
        queryMs,
        ...meta
      });
      return result;
    } catch (e) {
      const mapped = mapError(e);
      const statusCode = mapped.status === 403 ? 403 : mapped.status === 400 ? 400 : 503;
      emitRosterTiming({
        endpoint: 'list',
        statusCode,
        outcome: statusCode === 403 ? 'forbidden' : statusCode === 400 ? 'invalid_query' : 'error',
        durationMs: roundMs(performance.now() - startedAt),
        authMs,
        queryMs: roundMs(performance.now() - queryStartedAt),
        ...meta
      });
      return reply.code(mapped.status).send({ error: mapped.code });
    }
  });

  app.post('/admin/api/learner-roster/import', { bodyLimit: 2_097_152 }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const principal = await principalFor(request);
    if (!principal) return reply.code(401).send({ error: 'unauthenticated' });
    if (!validCsrf(request)) return reply.code(403).send({ error: 'invalid_csrf' });
    const parsedBody = rosterImportBodySchema.safeParse(request.body);
    if (!parsedBody.success) return reply.code(400).send({ error: 'invalid_roster_request' });

    const { csvText, regionCode, defaultCountryCode } = parsedBody.data;
    const cap = await getCapabilities(principal, request.id);
    if (!cap.canImportRoster) return reply.code(403).send({ error: 'roster_access_denied' });

    // For regional admins (no global scope) who didn't specify a regionCode,
    // infer their first accessible operational region so phone numbers normalize to that region's country code.
    const effectiveRegionCode =
      regionCode ?? (!cap.hasGlobalScope && cap.regions.length > 0 ? cap.regions[0]!.code : null);
    const effectiveCountryCode = resolveRosterDefaultCountryCode(
      effectiveRegionCode,
      defaultCountryCode
    );

    const parsedCsv = parseLearnerRosterCsv(csvText, effectiveCountryCode);
    if (parsedCsv.entries.length === 0) {
      return reply.code(400).send({
        error: 'invalid_roster_csv',
        totalRows: parsedCsv.totalRows,
        importedCount: 0,
        errors: parsedCsv.errors.slice(0, 50)
      });
    }

    if (parsedCsv.entries.length > 2000) {
      return reply.code(400).send({ error: 'roster_batch_too_large' });
    }

    try {
      const result = await execute<{
        batchId: string;
        importedCount: number;
        autoApprovedCount?: number;
        regionCode: string | null;
      }>(principal, request.id, 'SELECT admin.import_learner_roster($1, $2::jsonb) AS data', [
        effectiveRegionCode,
        JSON.stringify(parsedCsv.entries)
      ]);
      return {
        ...result,
        totalRows: parsedCsv.totalRows,
        errors: parsedCsv.errors.slice(0, 50)
      };
    } catch (e) {
      const mapped = mapError(e);
      return reply.code(mapped.status).send({ error: mapped.code });
    }
  });

  app.delete('/admin/api/learner-roster/:id', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const principal = await principalFor(request);
    if (!principal) return reply.code(401).send({ error: 'unauthenticated' });
    if (!validCsrf(request)) return reply.code(403).send({ error: 'invalid_csrf' });
    const idParam = uuidSchema.safeParse((request.params as { id?: unknown })?.id);
    if (!idParam.success) return reply.code(400).send({ error: 'invalid_roster_request' });
    try {
      return await execute(
        principal,
        request.id,
        'SELECT admin.delete_learner_roster_entry($1) AS data',
        [idParam.data]
      );
    } catch (e) {
      const mapped = mapError(e);
      return reply.code(mapped.status).send({ error: mapped.code });
    }
  });
};
