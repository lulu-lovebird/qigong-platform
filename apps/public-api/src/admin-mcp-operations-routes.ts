/**
 * Web Admin approval routes for Phase 2 Admin MCP controlled write operations.
 * GET has zero write side effects; approve/reject/cancel require active super_admin session + CSRF + Origin.
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import { withRequestContext, type Pool } from '@qigong/database';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { adminContentSecurityPolicy } from './admin-branding.js';
import { resolveAdminLocale } from './admin-locale.js';
import { decryptInviteRevealPayload } from './admin-mcp-invite-reveal.js';
import { renderAdminMcpOperationsPage } from './admin-mcp-operations-page.js';

export interface AdminMcpOperationsRouteOptions {
  readonly pool: Pool;
  readonly adminOrigin: string;
  readonly sessionFor: (request: FastifyRequest) => string | null;
  readonly validCsrf: (request: FastifyRequest) => boolean;
  readonly principalFor: (request: FastifyRequest) => Promise<string | null>;
  /** Optional 32-byte AES-256-GCM key used to decrypt one-time invite reveals. */
  readonly inviteRevealKey?: Buffer;
}

const listQuerySchema = z
  .object({
    status: z
      .enum([
        'all',
        'pending_approval',
        'approved',
        'rejected',
        'cancelled',
        'expired',
        'stale',
        'succeeded',
        'failed'
      ])
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  })
  .strict();

const decisionParamsSchema = z.object({ id: z.uuid().toLowerCase() }).strict();
const decisionBodySchema = z
  .object({
    decision: z.enum(['approve', 'reject', 'cancel']),
    note: z
      .string()
      .max(500)
      .refine((value) => !/[\p{Cc}]/u.test(value))
      .optional()
  })
  .strict();

const pgCode = (error: unknown): string | null =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : null;

const setSecurityHeaders = (reply: FastifyReply) =>
  reply
    .header('cache-control', 'no-store')
    .header('pragma', 'no-cache')
    .header('referrer-policy', 'no-referrer')
    .header('x-content-type-options', 'nosniff');

export const registerAdminMcpOperationsRoutes = (
  app: FastifyInstance,
  options: AdminMcpOperationsRouteOptions
): void => {
  app.get('/admin/mcp-operations', async (request, reply) => {
    setSecurityHeaders(reply);
    const session = options.sessionFor(request);
    if (!session) return reply.redirect('/admin/auth/login');
    const principal = await options.principalFor(request);
    if (!principal) return reply.redirect('/admin/auth/login');
    try {
      const check = await withRequestContext(
        options.pool,
        'qigong_api_runtime',
        { requestId: request.id, principalId: principal },
        (client) => client.query<{ allowed: boolean }>('SELECT admin.is_super_admin() AS allowed')
      );
      if (check.rows[0]?.allowed !== true) {
        return reply.code(403).send({ error: 'permission_denied' });
      }
      const locale = resolveAdminLocale(request.query, request.headers.cookie);
      return reply
        .header('content-security-policy', adminContentSecurityPolicy)
        .type('text/html; charset=utf-8')
        .send(renderAdminMcpOperationsPage(locale, true));
    } catch {
      return reply.code(503).send({ error: 'mcp_operations_unavailable' });
    }
  });

  app.get('/admin/api/mcp-operations', async (request, reply) => {
    setSecurityHeaders(reply);
    const session = options.sessionFor(request);
    if (!session) return reply.code(401).send({ error: 'unauthenticated' });
    const principal = await options.principalFor(request);
    if (!principal) return reply.code(401).send({ error: 'unauthenticated' });

    const parsed = listQuerySchema.safeParse(request.query);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_operation_query' });

    try {
      const result = await withRequestContext(
        options.pool,
        'qigong_api_runtime',
        { requestId: request.id, principalId: principal },
        (client) =>
          client.query<{ data: unknown }>(
            'SELECT admin.mcp_op_list_for_web($1::text, $2::text, $3::integer) AS data',
            [session, parsed.data.status ?? 'all', parsed.data.limit ?? 50]
          )
      );
      return result.rows[0]?.data ?? { items: [] };
    } catch (error) {
      const code = pgCode(error);
      if (code === '42501') return reply.code(403).send({ error: 'permission_denied' });
      if (code === '22023') return reply.code(400).send({ error: 'invalid_operation_query' });
      return reply.code(503).send({ error: 'mcp_operations_unavailable' });
    }
  });

  app.post(
    '/admin/api/mcp-operations/:id/decision',
    { bodyLimit: 4096 },
    async (request, reply) => {
      setSecurityHeaders(reply);
      const session = options.sessionFor(request);
      if (!session) return reply.code(401).send({ error: 'unauthenticated' });
      const principal = await options.principalFor(request);
      if (!principal) return reply.code(401).send({ error: 'unauthenticated' });
      if (
        request.headers.origin !== options.adminOrigin ||
        !options.validCsrf(request) ||
        !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')
      ) {
        return reply.code(403).send({ error: 'invalid_csrf' });
      }
      const params = decisionParamsSchema.safeParse(request.params);
      const body = decisionBodySchema.safeParse(request.body);
      if (!params.success || !body.success) {
        return reply.code(400).send({ error: 'invalid_decision' });
      }

      try {
        const result = await withRequestContext(
          options.pool,
          'qigong_api_runtime',
          { requestId: request.id, principalId: principal },
          (client) =>
            client.query<{ data: unknown }>(
              'SELECT admin.mcp_op_decide_for_web($1::text, $2::uuid, $3::text, $4::text, 900) AS data',
              [session, params.data.id, body.data.decision, body.data.note ?? null]
            )
        );
        const payload = result.rows[0]?.data as
          { status?: string; errorCode?: string; operation?: unknown } | undefined;
        if (payload?.errorCode === 'proposal_expired') {
          return reply.code(410).send({ error: 'proposal_expired', operation: payload.operation });
        }
        return payload;
      } catch (error) {
        const code = pgCode(error);
        if (code === '42501') return reply.code(403).send({ error: 'permission_denied' });
        if (code === 'P0002') return reply.code(404).send({ error: 'not_found' });
        if (code === '40001') return reply.code(409).send({ error: 'operation_not_decidable' });
        if (code === '22023') return reply.code(400).send({ error: 'invalid_decision' });
        return reply.code(503).send({ error: 'mcp_operations_unavailable' });
      }
    }
  );

  app.post(
    '/admin/api/mcp-operations/:id/reveal-invite',
    { bodyLimit: 1024 },
    async (request, reply) => {
      setSecurityHeaders(reply);
      const session = options.sessionFor(request);
      if (!session) return reply.code(401).send({ error: 'unauthenticated' });
      const principal = await options.principalFor(request);
      if (!principal) return reply.code(401).send({ error: 'unauthenticated' });
      if (
        request.headers.origin !== options.adminOrigin ||
        !options.validCsrf(request) ||
        !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')
      ) {
        return reply.code(403).send({ error: 'invalid_csrf' });
      }
      if (!options.inviteRevealKey) {
        return reply.code(503).send({ error: 'invite_reveal_unavailable' });
      }
      const params = decisionParamsSchema.safeParse(request.params);
      if (!params.success) {
        return reply.code(400).send({ error: 'invalid_reveal_request' });
      }

      try {
        const result = await withRequestContext(
          options.pool,
          'qigong_api_runtime',
          { requestId: request.id, principalId: principal },
          (client) =>
            client.query<{ data: unknown }>(
              'SELECT admin.mcp_invite_reveal_for_web($1::text, $2::uuid) AS data',
              [session, params.data.id]
            )
        );
        const payload = result.rows[0]?.data as
          | {
              status?: string;
              errorCode?: string;
              operationId?: string;
              inviteId?: string;
              channel?: string;
              ciphertext?: string;
            }
          | undefined;
        if (payload?.status === 'consumed') {
          return reply.code(410).send({ error: 'invite_reveal_consumed' });
        }
        if (payload?.status === 'expired') {
          return reply.code(410).send({ error: 'invite_reveal_expired' });
        }
        if (
          payload?.status !== 'revealed' ||
          typeof payload.ciphertext !== 'string' ||
          typeof payload.inviteId !== 'string' ||
          typeof payload.channel !== 'string'
        ) {
          return reply.code(503).send({ error: 'invite_reveal_unavailable' });
        }
        const decrypted = decryptInviteRevealPayload(
          options.inviteRevealKey,
          { operationId: params.data.id, principalId: principal },
          payload.ciphertext
        );
        return {
          operationId: params.data.id,
          inviteId: payload.inviteId,
          channel: decrypted.channel,
          inviteUrl: decrypted.inviteUrl,
          transportUrl: decrypted.transportUrl
        };
      } catch (error) {
        const code = pgCode(error);
        if (code === '42501') return reply.code(403).send({ error: 'permission_denied' });
        if (code === 'P0002') return reply.code(404).send({ error: 'not_found' });
        if (code === '22023') return reply.code(400).send({ error: 'invalid_reveal_request' });
        return reply.code(503).send({ error: 'invite_reveal_unavailable' });
      }
    }
  );
};
