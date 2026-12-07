/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting */
import { Buffer } from 'node:buffer';
import { generateKeyPairSync, sign as rsaSign, type JsonWebKey } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWebsiteOidcVerifier } from '../src/website-oidc-verifier.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk: JsonWebKey = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
const now = Date.parse('2026-12-07T08:00:00Z');
const issuer = 'https://synthetic.authgear.cloud';
const audience = 'https://checkin.example.org/api/website';
const clientId = 'website-m2m-client';
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const claims = {
  iss: issuer,
  aud: [audience],
  client_id: clientId,
  sub: `client_id_${clientId}`,
  scope: 'practice:read',
  iat: now / 1000 - 10,
  exp: now / 1000 + 1800
};
const sign = (
  payload: unknown = claims,
  header: unknown = { alg: 'RS256', kid: 'k1', typ: 'JWT' },
  key = privateKey
) => {
  const input = `${encode(header)}.${encode(payload)}`;
  return `${input}.${rsaSign('RSA-SHA256', Buffer.from(input), key).toString('base64url')}`;
};
const setup = () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  const fetchJwks = vi
    .fn<(url: string) => Promise<{ keys: JsonWebKey[] }>>()
    .mockResolvedValue({ keys: [jwk] });
  const verifier = createWebsiteOidcVerifier({
    issuer,
    audience,
    clientIds: [clientId],
    fetchJwks
  });
  const verify = (credential: string) => verifier.verify(credential, new AbortController().signal);
  return { verify, fetchJwks };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('website Authgear M2M verifier', () => {
  it('accepts a valid client-credentials token and returns the subject for SQL authorization', async () => {
    const { verify, fetchJwks } = setup();
    await expect(verify(sign())).resolves.toEqual({
      issuer,
      subject: `client_id_${clientId}`,
      clientId
    });
    await verify(sign());
    expect(fetchJwks).toHaveBeenCalledTimes(1);
    expect(fetchJwks).toHaveBeenCalledWith('https://synthetic.authgear.cloud/oauth2/jwks');
  });

  it.each([
    ['wrong issuer', { ...claims, iss: 'https://other.authgear.cloud' }],
    ['wrong audience (user token for the project)', { ...claims, aud: [issuer] }],
    ['unknown client', { ...claims, client_id: 'someone-else' }],
    ['missing scope', { ...claims, scope: 'read:other' }],
    ['expired', { ...claims, exp: now / 1000 - 1 }],
    ['not yet valid', { ...claims, nbf: now / 1000 + 60 }]
  ])('rejects %s', async (_label, payload) => {
    const { verify } = setup();
    await expect(verify(sign(payload))).resolves.toBeNull();
  });

  it('rejects bad signatures, unknown keys, other algorithms and malformed tokens', async () => {
    const { verify } = setup();
    await expect(verify(sign(claims, undefined, other.privateKey))).resolves.toBeNull();
    await expect(verify(sign(claims, { alg: 'RS256', kid: 'k2' }))).resolves.toBeNull();
    await expect(verify(sign(claims, { alg: 'none', kid: 'k1' }))).resolves.toBeNull();
    await expect(verify(sign(claims, { alg: 'HS256', kid: 'k1' }))).resolves.toBeNull();
    await expect(verify('a.b')).resolves.toBeNull();
    await expect(verify('')).resolves.toBeNull();
  });

  it('refuses non-HTTPS configuration and an empty client allowlist', () => {
    expect(() =>
      createWebsiteOidcVerifier({ issuer: 'http://x.example', audience, clientIds: [clientId] })
    ).toThrow();
    expect(() => createWebsiteOidcVerifier({ issuer, audience, clientIds: [] })).toThrow();
  });
});
