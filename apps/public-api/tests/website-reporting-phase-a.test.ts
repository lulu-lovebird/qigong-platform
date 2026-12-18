/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 * Copyright (c) 2026 Bean, Bird & Badminton Tech Consulting. All rights reserved. */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { apiLogRedaction, buildApp } from '../src/app.js';
import {
  computeWebsiteReportingRequestHash,
  createWebsiteReportingAuthVerifier,
  parseCanonicalRequestUrl,
  websiteReportingDefaultAudience,
  websiteReportingMemberAssertionHeader
} from '../src/website-reporting-auth.js';
import {
  loadWebsiteReportingConfig,
  type WebsiteReportingRouteOptions
} from '../src/website-reporting-routes.js';

const b64url = (value: Buffer | string) =>
  (typeof value === 'string' ? Buffer.from(value, 'utf8') : value).toString('base64url');

const authgearIssuer = 'https://garden-c63pyd.authgear.cloud';
const memberIssuer = 'https://www.baiyinqigong.org';
const audience = websiteReportingDefaultAudience;
const clientId = '12cb67cf40faea81';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const rsaJwk = {
  ...(rsa.publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
  kid: 'authgear-kid-1',
  alg: 'RS256',
  use: 'sig'
};

const ed = generateKeyPairSync('ed25519');
const edPublicPem = ed.publicKey.export({ format: 'pem', type: 'spki' }).toString();

const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ecPublicPem = ec.publicKey.export({ format: 'pem', type: 'spki' }).toString();

const signM2m = (
  claimsOverrides: Record<string, unknown> = {},
  headerOverrides: Record<string, unknown> = {},
  nowSec = 1_796_600_000
) => {
  const header = { alg: 'RS256', kid: 'authgear-kid-1', typ: 'JWT', ...headerOverrides };
  const claims = {
    iss: authgearIssuer,
    aud: [audience],
    client_id: clientId,
    scope: 'reports:read',
    iat: nowSec - 10,
    exp: nowSec + 300,
    jti: randomUUID(),
    ...claimsOverrides
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = sign('RSA-SHA256', Buffer.from(input, 'ascii'), rsa.privateKey);
  return `${input}.${b64url(sig)}`;
};

const signMemberEd = (
  rawUrl: string,
  claimsOverrides: Record<string, unknown> = {},
  headerOverrides: Record<string, unknown> = {},
  nowSec = 1_796_600_000
) => {
  const parsed = parseCanonicalRequestUrl(rawUrl);
  const reqHash = computeWebsiteReportingRequestHash('GET', parsed.path, parsed.canonicalQuery);
  const header = { alg: 'EdDSA', kid: 'wp-member-2026-12', typ: 'JWT', ...headerOverrides };
  const claims = {
    iss: memberIssuer,
    aud: audience,
    azp: clientId,
    iat: nowSec,
    exp: nowSec + 45,
    jti: randomUUID(),
    req_hash: reqHash,
    ...claimsOverrides
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = sign(null, Buffer.from(input, 'ascii'), ed.privateKey);
  return `${input}.${b64url(sig)}`;
};

const signMemberEs256 = (rawUrl: string, nowSec = 1_796_600_000) => {
  const parsed = parseCanonicalRequestUrl(rawUrl);
  const reqHash = computeWebsiteReportingRequestHash('GET', parsed.path, parsed.canonicalQuery);
  const header = { alg: 'ES256', kid: 'wp-member-ec-1', typ: 'JWT' };
  const claims = {
    iss: memberIssuer,
    aud: audience,
    azp: clientId,
    iat: nowSec,
    exp: nowSec + 45,
    jti: randomUUID(),
    req_hash: reqHash
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = sign('sha256', Buffer.from(input, 'ascii'), {
    key: ec.privateKey,
    dsaEncoding: 'ieee-p1363'
  });
  return `${input}.${b64url(sig)}`;
};

const makeHarness = (overrides?: {
  nowSec?: number;
  fetchJson?: (url: string) => Promise<unknown>;
  onOverview?: () => unknown;
  onMethods?: () => unknown;
  jtiBehavior?: 'normal' | 'fail';
  rateLimit?: { maxRequests: number; windowMs: number };
}) => {
  const usedJtis = new Set<string>();
  const nowSec = overrides?.nowSec ?? 1_796_600_000;
  let activeRole: string | null = null;
  const queryMock = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      if (sql !== 'BEGIN') activeRole = null;
      return { rows: [] };
    }
    if (sql === 'SET LOCAL ROLE qigong_api_runtime') {
      activeRole = 'qigong_api_runtime';
      return { rows: [] };
    }
    if (sql.startsWith('SELECT set_config(')) {
      return { rows: [] };
    }
    if (sql.includes('website_reporting.')) {
      if (activeRole !== 'qigong_api_runtime') {
        const err = new Error('permission denied for schema website_reporting') as Error & {
          code: string;
        };
        err.code = '42501';
        throw err;
      }
    }
    if (sql.includes('website_reporting.consume_jti')) {
      if (overrides?.jtiBehavior === 'fail') throw new Error('db down');
      const key = `${String(params?.[0])}:${String(params?.[1])}`;
      if (usedJtis.has(key)) return { rows: [{ consumed: false }] };
      usedJtis.add(key);
      return { rows: [{ consumed: true }] };
    }
    if (sql.includes('website_reporting.read_overview')) {
      const report = overrides?.onOverview
        ? overrides.onOverview()
        : {
            totals: { status: 'available', checkinCount: 15, learnerCount: 6 },
            days: [
              {
                date: '2026-11-01',
                totals: { status: 'available', checkinCount: 10, learnerCount: 5 }
              },
              { date: '2026-11-02', totals: { status: 'suppressed' } }
            ]
          };
      return { rows: [{ report }] };
    }
    if (sql.includes('website_reporting.read_methods')) {
      const report = overrides?.onMethods
        ? overrides.onMethods()
        : {
            items: [
              {
                code: 'dayan',
                title: '大雁功',
                totals: { status: 'available', checkinCount: 12, learnerCount: 6 }
              },
              {
                code: 'hexiang',
                title: '鶴翔樁',
                totals: { status: 'suppressed' }
              }
            ]
          };
      return { rows: [{ report }] };
    }
    if (sql.includes('website_reporting.read_minutes_summary')) {
      const report = {
        asOfDate: '2026-12-07',
        week: {
          start: '2026-12-07',
          end: '2026-12-13',
          totals: { status: 'available', checkinCount: 10, learnerCount: 6, minutes: 110 }
        },
        year: {
          year: 2026,
          totals: { status: 'available', checkinCount: 50, learnerCount: 12, minutes: 550 }
        },
        methods: [
          { code: 'dayan_chu', title: '大雁初級', standardMinutes: 11 },
          { code: 'sanwo', title: '散步', standardMinutes: null }
        ]
      };
      return { rows: [{ report }] };
    }
    return { rows: [] };
  });

  const pool = {
    connect: vi.fn(async () => ({
      query: queryMock,
      release: vi.fn()
    }))
  } as unknown as Pool;
  const fetchJson =
    overrides?.fetchJson ??
    vi.fn(async (url: string) => {
      if (url.endsWith('/.well-known/openid-configuration')) {
        return {
          issuer: authgearIssuer,
          jwks_uri: `${authgearIssuer}/oauth2/jwks`
        };
      }
      if (url === `${authgearIssuer}/oauth2/jwks`) {
        return { keys: [rsaJwk] };
      }
      throw new Error(`Unexpected URL ${url}`);
    });

  const verifier = createWebsiteReportingAuthVerifier({
    pool,
    authgearIssuer,
    audience,
    memberIssuer,
    fetchJson,
    now: () => nowSec,
    clients: [
      {
        clientId,
        enabled: true,
        allowAllOperationalRegions: true,
        allowedRegionIds: [],
        allowedScopes: ['reports:read']
      }
    ],
    memberPublicKeys: [
      { kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem },
      { kid: 'wp-member-ec-1', alg: 'ES256', publicKeyPem: ecPublicPem }
    ]
  });

  const routeOptions: WebsiteReportingRouteOptions = {
    pool,
    verifier,
    minLearners: 5,
    nowMs: () => nowSec * 1000,
    ...(overrides?.rateLimit ? { rateLimit: overrides.rateLimit } : {})
  };

  const app = buildApp({
    pool,
    logger: false,
    websiteReporting: routeOptions
  });

  return { app, queryMock, usedJtis };
};

describe('Website reporting Phase A (Authgear M2M + Member JWS)', () => {
  it('redacts x-baiyin-member-assertion in apiLogRedaction', () => {
    expect(apiLogRedaction.paths).toContain('req.headers.x-baiyin-member-assertion');
    expect(apiLogRedaction.paths).toContain('req.headers.authorization');
  });

  it('serves overview and methods with EdDSA and ES256 member assertions and private, no-store headers', async () => {
    const { app } = makeHarness();
    const overviewUrl = '/api/website/v1/reports/overview?until=2026-11-03&from=2026-11-01';
    const resOverview = await app.inject({
      method: 'GET',
      url: overviewUrl,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(overviewUrl)
      }
    });
    expect(resOverview.statusCode).toBe(200);
    expect(resOverview.headers['cache-control']).toBe('private, no-store');
    const overviewBody = resOverview.json();
    expect(overviewBody.schemaVersion).toBe(1);
    expect(overviewBody.nextCursor).toBeNull();
    expect(overviewBody.data.window).toEqual({
      from: '2026-11-01',
      until: '2026-11-03',
      timezone: 'Asia/Taipei',
      region: null
    });
    expect(overviewBody.data.totals).toEqual({
      status: 'available',
      checkinCount: 15,
      learnerCount: 6
    });
    expect(overviewBody.data.days[1]).toEqual({
      date: '2026-11-02',
      totals: { status: 'suppressed' }
    });

    const methodsUrl = '/api/website/v1/reports/methods?from=2026-11-01&until=2026-11-03';
    const resMethods = await app.inject({
      method: 'GET',
      url: methodsUrl,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEs256(methodsUrl)
      }
    });
    expect(resMethods.statusCode).toBe(200);
    expect(resMethods.headers['cache-control']).toBe('private, no-store');
    expect(resMethods.json().data.items).toHaveLength(2);

    const minutesUrl = '/api/website/v1/reports/minutes-summary';
    const resMinutes = await app.inject({
      method: 'GET',
      url: minutesUrl,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(minutesUrl)
      }
    });
    expect(resMinutes.statusCode).toBe(200);
    expect(resMinutes.headers['cache-control']).toBe('private, no-store');
    expect(resMinutes.json().data).toMatchObject({
      asOfDate: '2026-12-07',
      timezone: 'Asia/Taipei',
      region: null,
      week: {
        start: '2026-12-07',
        end: '2026-12-13',
        totals: { status: 'available', checkinCount: 10, learnerCount: 6, minutes: 110 }
      },
      year: {
        year: 2026,
        totals: { status: 'available', checkinCount: 50, learnerCount: 12, minutes: 550 }
      }
    });
    await app.close();
  });

  it('rejects missing dual auth, wrong Authgear issuer (admin tenant isolation), multi-audience, and missing scope', async () => {
    const { app } = makeHarness();
    const url = '/api/website/v1/reports/overview?from=2026-11-01&until=2026-11-03';

    // Only M2M without member assertion -> 401
    const noMember = await app.inject({
      method: 'GET',
      url,
      headers: { authorization: `Bearer ${signM2m()}` }
    });
    expect(noMember.statusCode).toBe(401);
    expect(noMember.json().error.code).toBe('unauthenticated');

    // Only member assertion without M2M -> 401
    const noM2m = await app.inject({
      method: 'GET',
      url,
      headers: { [websiteReportingMemberAssertionHeader]: signMemberEd(url) }
    });
    expect(noM2m.statusCode).toBe(401);

    // Wrong issuer (e.g. admin Authgear project) -> 401
    const wrongIssuer = await app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m({ iss: 'https://admin-other.authgear.cloud' })}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url)
      }
    });
    expect(wrongIssuer.statusCode).toBe(401);

    // Multi-audience token -> 401
    const multiAud = await app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m({ aud: [audience, 'https://other.invalid'] })}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url)
      }
    });
    expect(multiAud.statusCode).toBe(401);

    // Missing required reports:read scope -> 403
    const wrongScope = await app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m({ scope: 'leaderboard:read' })}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url)
      }
    });
    expect(wrongScope.statusCode).toBe(403);
    expect(wrongScope.json().error.code).toBe('forbidden');
    await app.close();
  });

  it('rejects azp mismatch, lifetime > 60s, Phase A email claim, tampered query, HPP duplicate keys, and jti replay', async () => {
    const { app } = makeHarness();
    const url = '/api/website/v1/reports/overview?from=2026-11-01&until=2026-11-03';

    // azp != client_id
    const badAzp = await app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url, { azp: 'other-client' })
      }
    });
    expect(badAzp.statusCode).toBe(401);

    // exp - iat > 60s
    const tooLong = await app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url, {
          iat: 1_796_600_000,
          exp: 1_796_600_061
        })
      }
    });
    expect(tooLong.statusCode).toBe(401);

    // Email claim forbidden in Phase A
    const withEmail = await app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url, {
          email: 'learner@example.invalid'
        })
      }
    });
    expect(withEmail.statusCode).toBe(401);

    // Request binding tamper (signed for 11-01..11-03, sent to 11-01..11-04)
    const tampered = await app.inject({
      method: 'GET',
      url: '/api/website/v1/reports/overview?from=2026-11-01&until=2026-11-04',
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url)
      }
    });
    expect(tampered.statusCode).toBe(401);

    // Duplicate query parameter (HTTP Parameter Pollution) -> 400
    const hpp = await app.inject({
      method: 'GET',
      url: '/api/website/v1/reports/overview?from=2026-11-01&from=2026-11-02&until=2026-11-03',
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url)
      }
    });
    expect(hpp.statusCode).toBe(400);
    expect(hpp.json().error.code).toBe('invalid_request');

    // Replay of same JTI -> first 200, second 401
    const replayToken = signMemberEd(url);
    const first = await app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: replayToken
      }
    });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: replayToken
      }
    });
    expect(second.statusCode).toBe(401);
    await app.close();
  });

  it('fails closed (503) when jti store is unavailable, maps PG 42501 to 403, and enforces rate limit 429', async () => {
    const url = '/api/website/v1/reports/overview?from=2026-11-01&until=2026-11-03';

    const failStore = makeHarness({ jtiBehavior: 'fail' });
    const res503 = await failStore.app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url)
      }
    });
    expect(res503.statusCode).toBe(503);
    expect(res503.json().error.code).toBe('service_unavailable');
    await failStore.app.close();

    const regionDenied = makeHarness({
      onOverview: () => {
        const err = new Error('forbidden') as Error & { code: string };
        err.code = '42501';
        throw err;
      }
    });
    const res403 = await regionDenied.app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url)
      }
    });
    expect(res403.statusCode).toBe(403);
    expect(res403.json().error.code).toBe('forbidden');
    await regionDenied.app.close();

    const limited = makeHarness({ rateLimit: { maxRequests: 1, windowMs: 60_000 } });
    const r1 = await limited.app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url)
      }
    });
    expect(r1.statusCode).toBe(200);
    const r2 = await limited.app.inject({
      method: 'GET',
      url,
      headers: {
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberEd(url)
      }
    });
    expect(r2.statusCode).toBe(429);
    expect(r2.headers['retry-after']).toBeDefined();
    expect(r2.json().error.code).toBe('rate_limited');
    await limited.app.close();
  });

  it('validates environment config loader safely and keeps feature disabled by default', () => {
    expect(loadWebsiteReportingConfig({})).toBeUndefined();
    expect(
      loadWebsiteReportingConfig({
        WEBSITE_REPORTING_ENABLED: 'true',
        WEBSITE_REPORTING_AUTHGEAR_ISSUER: authgearIssuer,
        WEBSITE_REPORTING_MEMBER_ISSUER: memberIssuer,
        WEBSITE_REPORTING_CLIENT_ID: clientId,
        WEBSITE_REPORTING_ALLOW_ALL_REGIONS: 'true',
        WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_JSON: JSON.stringify([
          { kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem }
        ])
      })
    ).toMatchObject({
      enabled: true,
      authgearIssuer,
      audience,
      memberIssuer,
      minLearners: 5,
      clients: [
        {
          clientId,
          enabled: true,
          allowAllOperationalRegions: true,
          allowedScopes: ['reports:read', 'learner:self:read']
        }
      ]
    });
  });

  it('supports multiple website clients with isolated memberIssuer and allowedMemberKeyIds', async () => {
    const englishEd = generateKeyPairSync('ed25519');
    const englishPublicPem = englishEd.publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const englishClientId = '3718ea70e29df05c';
    const englishIssuer = 'https://baiyinqigong.e-qi.org';
    const englishKid = 'wp-baiyinqigong-eqi-01';

    const cfg = loadWebsiteReportingConfig({
      WEBSITE_REPORTING_ENABLED: 'true',
      WEBSITE_REPORTING_AUTHGEAR_ISSUER: authgearIssuer,
      WEBSITE_REPORTING_MEMBER_ISSUER: memberIssuer,
      WEBSITE_REPORTING_CLIENT_ID: clientId,
      WEBSITE_REPORTING_ALLOW_ALL_REGIONS: 'true',
      WEBSITE_REPORTING_MEMBER_KEY_IDS: 'wp-member-2026-12',
      WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_JSON: JSON.stringify([
        { kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem },
        { kid: englishKid, alg: 'EdDSA', publicKeyPem: englishPublicPem }
      ]),
      WEBSITE_REPORTING_ADDITIONAL_CLIENTS_JSON: JSON.stringify([
        {
          clientId: englishClientId,
          memberIssuer: englishIssuer,
          allowAllOperationalRegions: true,
          allowedMemberKeyIds: [englishKid]
        }
      ])
    });
    expect(cfg?.clients).toHaveLength(2);
    expect(cfg?.clients[1]).toMatchObject({
      clientId: englishClientId,
      memberIssuer: englishIssuer,
      allowedMemberKeyIds: [englishKid],
      allowAllOperationalRegions: true,
      allowedScopes: ['reports:read', 'learner:self:read']
    });

    expect(() =>
      loadWebsiteReportingConfig({
        WEBSITE_REPORTING_ENABLED: 'true',
        WEBSITE_REPORTING_AUTHGEAR_ISSUER: authgearIssuer,
        WEBSITE_REPORTING_MEMBER_ISSUER: memberIssuer,
        WEBSITE_REPORTING_CLIENT_ID: clientId,
        WEBSITE_REPORTING_ALLOW_ALL_REGIONS: 'true',
        WEBSITE_REPORTING_MEMBER_KEY_IDS: 'wp-member-2026-12',
        WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_JSON: JSON.stringify([
          { kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem }
        ]),
        WEBSITE_REPORTING_ADDITIONAL_CLIENTS_JSON: JSON.stringify([
          {
            clientId: englishClientId,
            memberIssuer: englishIssuer,
            allowAllOperationalRegions: true,
            allowedMemberKeyIds: ['missing-kid']
          }
        ])
      })
    ).toThrow(/Unknown allowedMemberKeyIds/);

    const verifier = createWebsiteReportingAuthVerifier({
      pool: {
        connect: vi.fn(async () => ({
          query: vi.fn(async (sql: string) =>
            sql.includes('website_reporting.consume_jti')
              ? { rows: [{ consumed: true }] }
              : { rows: [] }
          ),
          release: vi.fn()
        }))
      } as unknown as Pool,
      authgearIssuer,
      audience,
      memberIssuer,
      clients: cfg!.clients,
      memberPublicKeys: cfg!.memberPublicKeys,
      fetchJson: async (url: string) => {
        if (url.endsWith('/.well-known/openid-configuration')) {
          return { issuer: authgearIssuer, jwks_uri: `${authgearIssuer}/oauth2/jwks` };
        }
        if (url === `${authgearIssuer}/oauth2/jwks`) {
          return { keys: [rsaJwk] };
        }
        throw new Error(`Unexpected URL ${url}`);
      },
      now: () => 1_796_600_000
    });

    const url = '/api/website/v1/reports/overview';
    const parsed = parseCanonicalRequestUrl(url);
    const reqHash = computeWebsiteReportingRequestHash('GET', parsed.path, parsed.canonicalQuery);
    const signCustomAssertion = (
      iss: string,
      azp: string,
      kid: string,
      privateKey: typeof ed.privateKey
    ) => {
      const hdr = { alg: 'EdDSA', kid, typ: 'JWT' };
      const cls = {
        iss,
        aud: audience,
        azp,
        iat: 1_796_600_000,
        exp: 1_796_600_045,
        jti: randomUUID(),
        req_hash: reqHash
      };
      const input = `${b64url(JSON.stringify(hdr))}.${b64url(JSON.stringify(cls))}`;
      return `${input}.${b64url(sign(null, Buffer.from(input, 'ascii'), privateKey))}`;
    };

    const enOk = await verifier.verifyPhaseARequest({
      method: 'GET',
      rawUrl: url,
      authorizationHeader: `Bearer ${signM2m({ client_id: englishClientId })}`,
      memberAssertionHeader: signCustomAssertion(
        englishIssuer,
        englishClientId,
        englishKid,
        englishEd.privateKey
      ),
      requiredScope: 'reports:read'
    });
    expect(enOk.auth.clientId).toBe(englishClientId);
    expect(enOk.auth.memberKeyId).toBe(englishKid);

    // Cross-issuer mismatch: English client using Chinese memberIssuer must be rejected.
    await expect(
      verifier.verifyPhaseARequest({
        method: 'GET',
        rawUrl: url,
        authorizationHeader: `Bearer ${signM2m({ client_id: englishClientId })}`,
        memberAssertionHeader: signCustomAssertion(
          memberIssuer,
          englishClientId,
          englishKid,
          englishEd.privateKey
        ),
        requiredScope: 'reports:read'
      })
    ).rejects.toMatchObject({ statusCode: 401 });

    // Cross-key mismatch: Chinese client using English key must be rejected.
    await expect(
      verifier.verifyPhaseARequest({
        method: 'GET',
        rawUrl: url,
        authorizationHeader: `Bearer ${signM2m({ client_id: clientId })}`,
        memberAssertionHeader: signCustomAssertion(
          memberIssuer,
          clientId,
          englishKid,
          englishEd.privateKey
        ),
        requiredScope: 'reports:read'
      })
    ).rejects.toMatchObject({ statusCode: 401 });

    // Reverse cross-key mismatch: English client using Chinese key must be rejected.
    await expect(
      verifier.verifyPhaseARequest({
        method: 'GET',
        rawUrl: url,
        authorizationHeader: `Bearer ${signM2m({ client_id: englishClientId })}`,
        memberAssertionHeader: signCustomAssertion(
          englishIssuer,
          englishClientId,
          'wp-member-2026-12',
          ed.privateKey
        ),
        requiredScope: 'reports:read'
      })
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('fails closed on invalid multi-client configs and enforces disabled additional clients', async () => {
    const englishEd = generateKeyPairSync('ed25519');
    const englishPublicPem = englishEd.publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const englishClientId = '3718ea70e29df05c';
    const englishIssuer = 'https://baiyinqigong.e-qi.org';
    const englishKid = 'wp-baiyinqigong-eqi-01';

    const baseEnv = {
      WEBSITE_REPORTING_ENABLED: 'true',
      WEBSITE_REPORTING_AUTHGEAR_ISSUER: authgearIssuer,
      WEBSITE_REPORTING_MEMBER_ISSUER: memberIssuer,
      WEBSITE_REPORTING_CLIENT_ID: clientId,
      WEBSITE_REPORTING_ALLOW_ALL_REGIONS: 'true',
      WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_JSON: JSON.stringify([
        { kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem },
        { kid: englishKid, alg: 'EdDSA', publicKeyPem: englishPublicPem }
      ])
    };

    // Additional clients require WEBSITE_REPORTING_MEMBER_KEY_IDS on the primary client.
    expect(() =>
      loadWebsiteReportingConfig({
        ...baseEnv,
        WEBSITE_REPORTING_ADDITIONAL_CLIENTS_JSON: JSON.stringify([
          {
            clientId: englishClientId,
            memberIssuer: englishIssuer,
            allowAllOperationalRegions: true,
            allowedMemberKeyIds: [englishKid]
          }
        ])
      })
    ).toThrow(/WEBSITE_REPORTING_MEMBER_KEY_IDS is required/);

    // Blank or empty-segment WEBSITE_REPORTING_MEMBER_KEY_IDS must fail closed.
    expect(() =>
      loadWebsiteReportingConfig({ ...baseEnv, WEBSITE_REPORTING_MEMBER_KEY_IDS: '' })
    ).toThrow();
    expect(() =>
      loadWebsiteReportingConfig({
        ...baseEnv,
        WEBSITE_REPORTING_MEMBER_KEY_IDS: `wp-member-2026-12,,${englishKid}`
      })
    ).toThrow();

    // Unknown primary key ID must fail closed.
    expect(() =>
      loadWebsiteReportingConfig({ ...baseEnv, WEBSITE_REPORTING_MEMBER_KEY_IDS: 'missing-kid' })
    ).toThrow(/Unknown WEBSITE_REPORTING_MEMBER_KEY_IDS/);

    // Duplicate clientId must fail closed.
    expect(() =>
      loadWebsiteReportingConfig({
        ...baseEnv,
        WEBSITE_REPORTING_MEMBER_KEY_IDS: 'wp-member-2026-12',
        WEBSITE_REPORTING_ADDITIONAL_CLIENTS_JSON: JSON.stringify([
          {
            clientId,
            memberIssuer: englishIssuer,
            allowAllOperationalRegions: true,
            allowedMemberKeyIds: [englishKid]
          }
        ])
      })
    ).toThrow(/Duplicate website reporting clientId/);

    // Additional client without operational regions must fail closed.
    expect(() =>
      loadWebsiteReportingConfig({
        ...baseEnv,
        WEBSITE_REPORTING_MEMBER_KEY_IDS: 'wp-member-2026-12',
        WEBSITE_REPORTING_ADDITIONAL_CLIENTS_JSON: JSON.stringify([
          {
            clientId: englishClientId,
            memberIssuer: englishIssuer,
            allowAllOperationalRegions: false,
            allowedRegionIds: [],
            allowedMemberKeyIds: [englishKid]
          }
        ])
      })
    ).toThrow(/requires allowAllOperationalRegions=true/);

    const mockPool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async () => ({ rows: [{ consumed: true }] })),
        release: vi.fn()
      }))
    } as unknown as Pool;
    const mockFetch = async () => ({ keys: [rsaJwk] });

    // Verifier rejects multi-client configs missing allowedMemberKeyIds or referencing unknown kids.
    expect(() =>
      createWebsiteReportingAuthVerifier({
        pool: mockPool,
        authgearIssuer,
        audience,
        memberIssuer,
        jwksUri: `${authgearIssuer}/oauth2/jwks`,
        fetchJson: mockFetch,
        clients: [
          {
            clientId,
            enabled: true,
            allowAllOperationalRegions: true,
            allowedRegionIds: [],
            allowedScopes: ['reports:read']
          },
          {
            clientId: englishClientId,
            enabled: true,
            allowAllOperationalRegions: true,
            allowedRegionIds: [],
            allowedScopes: ['reports:read'],
            memberIssuer: englishIssuer,
            allowedMemberKeyIds: [englishKid]
          }
        ],
        memberPublicKeys: [
          { kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem },
          { kid: englishKid, alg: 'EdDSA', publicKeyPem: englishPublicPem }
        ]
      })
    ).toThrow(/allowedMemberKeyIds is required/);

    expect(() =>
      createWebsiteReportingAuthVerifier({
        pool: mockPool,
        authgearIssuer,
        audience,
        memberIssuer,
        jwksUri: `${authgearIssuer}/oauth2/jwks`,
        fetchJson: mockFetch,
        clients: [
          {
            clientId,
            enabled: true,
            allowAllOperationalRegions: true,
            allowedRegionIds: [],
            allowedScopes: ['reports:read'],
            allowedMemberKeyIds: ['unknown-kid']
          }
        ],
        memberPublicKeys: [{ kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem }]
      })
    ).toThrow(/Unknown allowedMemberKeyIds/);

    // Disabled additional client is rejected with 403 forbidden.
    const disabledVerifier = createWebsiteReportingAuthVerifier({
      pool: mockPool,
      authgearIssuer,
      audience,
      memberIssuer,
      jwksUri: `${authgearIssuer}/oauth2/jwks`,
      fetchJson: mockFetch,
      now: () => 1_796_600_000,
      clients: [
        {
          clientId,
          enabled: true,
          allowAllOperationalRegions: true,
          allowedRegionIds: [],
          allowedScopes: ['reports:read'],
          allowedMemberKeyIds: ['wp-member-2026-12']
        },
        {
          clientId: englishClientId,
          enabled: false,
          allowAllOperationalRegions: true,
          allowedRegionIds: [],
          allowedScopes: ['reports:read'],
          memberIssuer: englishIssuer,
          allowedMemberKeyIds: [englishKid]
        }
      ],
      memberPublicKeys: [
        { kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem },
        { kid: englishKid, alg: 'EdDSA', publicKeyPem: englishPublicPem }
      ]
    });

    await expect(
      disabledVerifier.verifyPhaseARequest({
        method: 'GET',
        rawUrl: '/api/website/v1/reports/overview',
        authorizationHeader: `Bearer ${signM2m({ client_id: englishClientId })}`,
        memberAssertionHeader: 'unused',
        requiredScope: 'reports:read'
      })
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
