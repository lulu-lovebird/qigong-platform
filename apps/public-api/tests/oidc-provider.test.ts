import { describe, expect, it, vi } from 'vitest';
import type * as OidcClient from 'openid-client';

vi.mock('openid-client', async () => {
  const actual = await vi.importActual<typeof OidcClient>('openid-client');
  return {
    ...actual,
    discovery: vi.fn(),
    buildAuthorizationUrl: vi.fn(() => new URL('https://authgear.example.com/authorize?state=s1')),
    calculatePKCECodeChallenge: vi.fn(async () => 'challenge')
  };
});

describe('createAdminOidcProvider resilience', () => {
  it('starts cleanly even when initial OIDC discovery fails and retries on begin()', async () => {
    process.env.ADMIN_OIDC_ISSUER_URL = 'https://authgear.example.com';
    process.env.ADMIN_OIDC_CLIENT_ID = 'client-1';
    process.env.ADMIN_OIDC_REDIRECT_URI = 'https://checkin.baiyinqigong.org/admin/auth/callback';
    process.env.ADMIN_OIDC_POST_LOGOUT_REDIRECT_URI = 'https://checkin.baiyinqigong.org/admin/';
    process.env.ADMIN_OIDC_SCOPES = 'openid profile email';

    const oidc = await import('openid-client');
    const discoveryMock = vi.mocked(oidc.discovery);
    discoveryMock
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
      .mockResolvedValueOnce({} as never);

    const { createAdminOidcProvider } = await import('../src/oidc-provider.js');
    const provider = await createAdminOidcProvider();
    expect(provider.callbackUrl).toBe('https://checkin.baiyinqigong.org/admin/auth/callback');
    expect(discoveryMock).not.toHaveBeenCalled();

    await expect(provider.begin('verifier-1', 'state-1', 'nonce-1')).rejects.toThrow(
      '503 Service Unavailable'
    );

    const authUrl = await provider.begin('verifier-1', 'state-1', 'nonce-1');
    expect(authUrl.toString()).toContain('https://authgear.example.com/authorize');
    expect(discoveryMock).toHaveBeenCalledTimes(2);
  });
});
