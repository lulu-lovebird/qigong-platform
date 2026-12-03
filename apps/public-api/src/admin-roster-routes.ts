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
      `SELECT (admin.roster_import_capabilities() || jsonb_build_object('canManageAdmins', admin.can_manage_admin_access())) AS data`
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

  app.get('/admin/api/learner-roster/capabilities', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const principal = await principalFor(request);
    if (!principal) return reply.code(401).send({ error: 'unauthenticated' });
    return getCapabilities(principal, request.id);
  });

  app.get('/admin/api/learner-roster', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const principal = await principalFor(request);
    if (!principal) return reply.code(401).send({ error: 'unauthenticated' });
    const parsed = rosterQuerySchema.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_roster_request' });
    try {
      return await execute(
        principal,
        request.id,
        'SELECT admin.list_learner_roster($1, $2) AS data',
        [parsed.data.page, parsed.data.q]
      );
    } catch (e) {
      const mapped = mapError(e);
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
