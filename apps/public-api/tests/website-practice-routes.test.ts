/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting */
import Fastify from 'fastify';
import type { Pool } from '@qigong/database';
import { describe, expect, it, vi } from 'vitest';
import { registerWebsitePracticeRoutes } from '../src/website-practice-routes.js';
import type { WebsiteOidcVerifier } from '../src/website-oidc-verifier.js';

const build = (valid: boolean) => {
  const app = Fastify();
  const verify = vi
    .fn<WebsiteOidcVerifier['verify']>()
    .mockResolvedValue(
      valid ? { issuer: 'https://synthetic.authgear.cloud', subject: 's', clientId: 'c' } : null
    );
  const pool = {
    connect: vi.fn().mockRejectedValue(new Error('database unavailable')),
    query: vi.fn().mockRejectedValue(new Error('database unavailable'))
  };
  registerWebsitePracticeRoutes(app, pool as unknown as Pool, { verify });
  return { app, verify };
};

describe('website practice routes', () => {
  it('refuses browser requests before verifying a token', async () => {
    const { app, verify } = build(true);
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/practice-stats',
      headers: { origin: 'https://e-qi.org', authorization: 'Bearer a.b.c' }
    });
    expect(response.statusCode).toBe(403);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(verify).not.toHaveBeenCalled();
  });

  it('returns 401 without a bearer token or with a token the verifier rejects', async () => {
    const { app, verify } = build(false);
    expect((await app.inject({ method: 'GET', url: '/api/v1/practice-stats' })).statusCode).toBe(
      401
    );
    expect(verify).not.toHaveBeenCalled();
    const rejected = await app.inject({
      method: 'GET',
      url: '/api/v1/practice-stats',
      headers: { authorization: 'Bearer a.b.c' }
    });
    expect(rejected.statusCode).toBe(401);
    expect(rejected.headers['www-authenticate']).toContain('invalid_token');
    expect(verify).toHaveBeenCalledOnce();
  });

  it('fails closed with 503 when SQL authorization is unavailable', async () => {
    const { app } = build(true);
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/practice-stats',
      headers: { authorization: 'Bearer a.b.c' }
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'practice_stats_unavailable' });
  });

  it('validates the personal query body after authentication', async () => {
    const { app } = build(true);
    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/practice-person',
      headers: { authorization: 'Bearer a.b.c' },
      payload: { websiteUserId: '0', extra: true }
    });
    expect(bad.statusCode).toBe(400);
    const unauthenticated = build(false);
    const denied = await unauthenticated.app.inject({
      method: 'POST',
      url: '/api/v1/practice-person',
      headers: { authorization: 'Bearer a.b.c' },
      payload: { websiteUserId: '12' }
    });
    expect(denied.statusCode).toBe(401);
  });
});
