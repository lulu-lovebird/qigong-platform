import { describe, expect, it, vi } from 'vitest';
import type { Pool } from '@qigong/database';
import { buildApp } from '../src/app.js';
import type { AdminAuthProvider } from '../src/admin-auth.js';

const mockPool = () => {
  const query = vi.fn(async () => ({ rows: [] }));
  return {
    connect: vi.fn(async () => ({ query, release: vi.fn() })),
    query
  } as unknown as Pool;
};

const provider: AdminAuthProvider = {
  callbackUrl: 'https://checkin.baiyinqigong.org/admin/auth/callback',
  begin: async () => new URL('https://auth.example.test/authorize'),
  complete: async () => ({ iss: 'https://auth.example.test', sub: 'admin-1' })
};

describe('Admin OIDC callback error UX', () => {
  it('renders a localized retry page and clears state cookie on invalid callback for browser requests', async () => {
    const app = buildApp({ pool: mockPool(), adminAuth: provider, logger: false });
    const response = await app.inject({
      method: 'GET',
      url: '/admin/auth/callback?state=stale-state&code=some-code',
      headers: {
        accept: 'text/html,application/xhtml+xml',
        cookie: '__Host-qigong-admin-state=other-state'
      }
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(String(response.headers['set-cookie'])).toContain('__Host-qigong-admin-state=;');
    expect(String(response.headers['set-cookie'])).toContain('Max-Age=0');
    expect(response.body).toContain('href="/admin/auth/login"');
    expect(response.body).toContain('href="/admin/"');
    expect(response.body).toContain('重新登入');
    await app.close();
  });

  it('returns JSON error on invalid callback when client does not accept HTML', async () => {
    const app = buildApp({ pool: mockPool(), adminAuth: provider, logger: false });
    const response = await app.inject({
      method: 'GET',
      url: '/admin/auth/callback?state=stale-state&code=some-code',
      headers: { accept: 'application/json' }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'invalid_login_callback' });
    expect(String(response.headers['set-cookie'])).toContain('__Host-qigong-admin-state=;');
    await app.close();
  });

  it('renders the retry page when consume_login finds no active attempt (expired)', async () => {
    const app = buildApp({ pool: mockPool(), adminAuth: provider, logger: false });
    const state = 's'.repeat(40);
    const response = await app.inject({
      method: 'GET',
      url: `/admin/auth/callback?state=${state}&code=some-code`,
      headers: {
        accept: 'text/html',
        cookie: `__Host-qigong-admin-state=${state}`
      }
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body).toContain('href="/admin/auth/login"');
    expect(String(response.headers['set-cookie'])).toContain('__Host-qigong-admin-state=;');
    await app.close();
  });
});
