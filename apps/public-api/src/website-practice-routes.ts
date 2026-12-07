/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';
import type { WebsiteIntegrationIdentity, WebsiteOidcVerifier } from './website-oidc-verifier.js';

const object = z.record(z.string(), z.unknown());
const execute = async (pool: Pool, requestId: string, sql: string, values: unknown[]) =>
  object.parse(
    (
      await withRequestContext(pool, 'qigong_api_runtime', { requestId }, (c) =>
        c.query<{ data: unknown }>(sql, values)
      )
    ).rows[0]?.data
  );

/** Server-to-server only: Authgear M2M bearer JWT, never a browser request. */
const authenticate = async (
  verifier: WebsiteOidcVerifier,
  request: FastifyRequest,
  reply: FastifyReply
): Promise<WebsiteIntegrationIdentity | null> => {
  reply
    .header('cache-control', 'no-store')
    .header('referrer-policy', 'no-referrer')
    .header('x-content-type-options', 'nosniff');
  if (request.headers.origin !== undefined) {
    await reply.code(403).send({ error: 'server_integration_required' });
    return null;
  }
  const credential = /^Bearer ([A-Za-z0-9_.-]{1,8192})$/.exec(
    request.headers.authorization ?? ''
  )?.[1];
  const controller = new AbortController();
  request.raw.once('close', () => controller.abort());
  const identity = credential ? await verifier.verify(credential, controller.signal) : null;
  if (!identity) {
    await reply
      .header('www-authenticate', 'Bearer error="invalid_token"')
      .code(401)
      .send({ error: 'integration_unauthorized' });
    return null;
  }
  return identity;
};
const sqlFailure = (reply: FastifyReply, error: unknown, unavailable: string) => {
  const message = error instanceof Error ? error.message : '';
  if (message === 'website integration unauthorized')
    return reply.code(403).send({ error: 'integration_forbidden' });
  if (message === 'website integration rate limited')
    return reply.header('retry-after', '60').code(429).send({ error: 'integration_rate_limited' });
  if (message === 'invalid practice person query')
    return reply.code(400).send({ error: 'invalid_practice_person_query' });
  return reply.code(503).send({ error: unavailable });
};

export const registerWebsitePracticeRoutes = (
  app: FastifyInstance,
  pool: Pool,
  verifier: WebsiteOidcVerifier
) => {
  // Aggregate practice statistics; no per-learner identifiers beyond masked public nicknames.
  app.get('/api/v1/practice-stats', async (request, reply) => {
    const identity = await authenticate(verifier, request, reply);
    if (!identity) return reply;
    try {
      return await execute(pool, request.id, 'SELECT platform.website_practice_stats($1,$2) data', [
        identity.issuer,
        identity.subject
      ]);
    } catch (e) {
      return sqlFailure(reply, e, 'practice_stats_unavailable');
    }
  });
};
