/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 * Copyright (c) 2026 Bean, Bird & Badminton Tech Consulting. All rights reserved. */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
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

const signM2m = (claimsOverrides: Record<string, unknown> = {}, nowSec = 1_796_600_000) => {
  const header = { alg: 'RS256', kid: 'authgear-kid-1', typ: 'JWT' };
  const claims = {
    iss: authgearIssuer,
    aud: [audience],
    client_id: clientId,
    scope: 'reports:read learner:self:read',
    iat: nowSec - 10,
    exp: nowSec + 300,
    jti: randomUUID(),
    ...claimsOverrides
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = sign('RSA-SHA256', Buffer.from(input, 'ascii'), rsa.privateKey);
  return `${input}.${b64url(sig)}`;
};

const signMemberPostEd = (
  rawUrl: string,
  rawBodyBytes: Uint8Array,
  claimsOverrides: Record<string, unknown> = {},
  nowSec = 1_796_600_000
) => {
  const parsed = parseCanonicalRequestUrl(rawUrl);
  const reqHash = computeWebsiteReportingRequestHash(
    'POST',
    parsed.path,
    parsed.canonicalQuery,
    rawBodyBytes
  );
  const header = { alg: 'EdDSA', kid: 'wp-member-2026-12', typ: 'JWT' };
  const claims = {
    iss: memberIssuer,
    aud: audience,
    azp: clientId,
    iat: nowSec,
    exp: nowSec + 45,
    jti: randomUUID(),
    req_hash: reqHash,
    email: 'Learner@Example.COM',
    email_verified: true,
    ...claimsOverrides
  };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = sign(null, Buffer.from(input, 'ascii'), ed.privateKey);
  return `${input}.${b64url(sig)}`;
};

const matchedSampleReport = {
  matched: true,
  matchStatus: 'matched',
  today: {
    date: '2026-12-02',
    checkedIn: true,
    checkinCount: 1,
    minutes: 11,
    methods: [{ code: 'dayan_chu', title: '大雁初級', minutes: 11 }]
  },
  week: {
    start: '2026-11-30',
    end: '2026-12-06',
    checkinDays: 1,
    minutes: 11,
    days: [
      { date: '2026-11-30', checkedIn: false, minutes: 0 },
      { date: '2026-12-01', checkedIn: false, minutes: 0 },
      { date: '2026-12-02', checkedIn: true, minutes: 11 },
      { date: '2026-12-03', checkedIn: false, minutes: 0 },
      { date: '2026-12-04', checkedIn: false, minutes: 0 },
      { date: '2026-12-05', checkedIn: false, minutes: 0 },
      { date: '2026-12-06', checkedIn: false, minutes: 0 }
    ]
  },
  streaks: { currentStreak: 1, maxStreak: 4 },
  cumulative: {
    checkinCount: 11,
    checkinDays: 11,
    minutes: 413,
    firstCheckinDate: '2026-10-12',
    lastCheckinDate: '2026-11-25'
  },
  frequentMethods: [{ code: 'dayan_chu', title: '大雁初級', days: 11, minutes: 121 }],
  achievements: [
    {
      code: 'streak_3',
      version: 1,
      title: '連打 3 天',
      period: 'lifetime',
      earnedAt: '2026-10-15T10:00:00Z'
    }
  ],
  achievementsTruncated: false,
  annualReview: {
    year: 2026,
    checkinDays: 11,
    minutes: 413,
    methods: [{ code: 'dayan_chu', title: '大雁初級', days: 11, minutes: 121 }]
  },
  summary: { checkinCount: 11, checkinDays: 11, minutes: 413 },
  records: [
    {
      date: '2026-11-25',
      checkinCount: 1,
      minutes: 11,
      methods: [{ code: 'dayan_chu', title: '大雁初級', minutes: 11 }]
    }
  ],
  hasMore: true,
  nextBeforeDate: '2026-11-25'
};

const makeHarness = (onLearnerRecords?: (params: unknown[]) => unknown) => {
  const usedJtis = new Set<string>();
  const nowSec = 1_796_600_000;
  let activeRole: string | null = null;
  const queryMock = vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      if (sql !== 'BEGIN') activeRole = null;
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('SET LOCAL ROLE')) {
      activeRole = 'qigong_api_runtime';
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('set_config(')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes('website_reporting.') && activeRole !== 'qigong_api_runtime') {
      throw new Error('permission denied for schema website_reporting');
    }
    if (sql.includes('website_reporting.consume_jti')) {
      const key = `${String(params?.[0])}:${String(params?.[1])}`;
      if (usedJtis.has(key)) return { rows: [{ consumed: false }], rowCount: 1 };
      usedJtis.add(key);
      return { rows: [{ consumed: true }], rowCount: 1 };
    }
    if (sql.includes('website_reporting.read_learner_records')) {
      return {
        rows: [{ report: onLearnerRecords ? onLearnerRecords(params ?? []) : matchedSampleReport }],
        rowCount: 1
      };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  const pool = {
    connect: vi.fn(async () => ({
      query: queryMock,
      release: vi.fn()
    }))
  } as unknown as Pool;

  const verifier = createWebsiteReportingAuthVerifier({
    pool,
    authgearIssuer,
    audience,
    memberIssuer,
    jwksUri: `${authgearIssuer}/oauth2/jwks`,
    fetchJson: async () => ({ keys: [rsaJwk] }),
    now: () => nowSec,
    clients: [
      {
        clientId,
        enabled: true,
        allowAllOperationalRegions: true,
        allowedRegionIds: [],
        allowedScopes: ['reports:read', 'learner:self:read']
      }
    ],
    memberPublicKeys: [{ kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem }]
  });

  const websiteReporting: WebsiteReportingRouteOptions = {
    pool,
    verifier,
    nowMs: () => nowSec * 1000
  };
  const app = buildApp({ pool, websiteReporting });
  return { app, queryMock };
};

describe('POST /api/website/v1/learners/me/records', () => {
  const url = '/api/website/v1/learners/me/records';

  it('requires learner:self:read scope and rejects reports:read-only tokens', async () => {
    const { app } = makeHarness();
    const body = JSON.stringify({ from: '2026-10-01', until: '2026-12-01' });
    const res = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m({ scope: 'reports:read' })}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, Buffer.from(body, 'utf8'))
      },
      payload: body
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('forbidden');
  });

  it('requires email in member assertion and rejects email_verified=false or body email mismatch', async () => {
    const { app } = makeHarness();
    const body = JSON.stringify({ email: 'other@example.com' });

    const noEmailRes = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, Buffer.from(body, 'utf8'), {
          email: undefined
        })
      },
      payload: body
    });
    expect(noEmailRes.statusCode).toBe(401);

    const unverifiedOmittedRes = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, Buffer.from(body, 'utf8'), {
          email_verified: undefined
        })
      },
      payload: body
    });
    expect(unverifiedOmittedRes.statusCode).toBe(401);

    const unverifiedRes = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, Buffer.from(body, 'utf8'), {
          email_verified: false
        })
      },
      payload: body
    });
    expect(unverifiedRes.statusCode).toBe(401);

    const mismatchRes = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, Buffer.from(body, 'utf8'))
      },
      payload: body
    });
    expect(mismatchRes.statusCode).toBe(401);
  });

  it('returns HTTP 200 { matched: false } without error when unmatched', async () => {
    const { app } = makeHarness(() => ({ matched: false, matchStatus: 'unmatched' }));
    const body = JSON.stringify({});
    const res = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, Buffer.from(body, 'utf8'))
      },
      payload: body
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.json().data).toEqual({ matched: false });
    expect(res.json().nextCursor).toBeNull();
  });

  it('returns matched personal records, defaults 30d window, and validates pagination cursor', async () => {
    const seenParams: unknown[][] = [];
    const { app } = makeHarness((params) => {
      seenParams.push(params);
      return matchedSampleReport;
    });
    const body1 = JSON.stringify({ limit: 1 });
    const res1 = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, Buffer.from(body1, 'utf8'))
      },
      payload: body1
    });
    expect(res1.statusCode).toBe(200);
    const json1 = res1.json();
    expect(json1.data.matched).toBe(true);
    expect(json1.data.streaks).toEqual({ currentStreak: 1, maxStreak: 4 });
    expect(json1.data.cumulative.minutes).toBe(413);
    expect(json1.nextCursor).toEqual(expect.any(String));
    // Normalized email passed to PG function
    expect(seenParams[0]?.[2]).toBe('learner@example.com');

    // Pass cursor back with matching default window -> accepted and passes beforeDate
    const body2 = JSON.stringify({ limit: 1, cursor: json1.nextCursor });
    const res2 = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, Buffer.from(body2, 'utf8'))
      },
      payload: body2
    });
    expect(res2.statusCode).toBe(200);
    expect(seenParams[1]?.[6]).toBe('2026-11-25');

    // Changing from/until with old cursor is rejected as invalid_request
    const body3 = JSON.stringify({
      from: '2026-10-01',
      until: '2026-11-01',
      cursor: json1.nextCursor
    });
    const res3 = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, Buffer.from(body3, 'utf8'))
      },
      payload: body3
    });
    expect(res3.statusCode).toBe(400);
    expect(res3.json().error.code).toBe('invalid_request');

    // Tampered cursor is rejected
    const tamperedBody = JSON.stringify({
      limit: 1,
      cursor: json1.nextCursor.slice(0, -1) + (json1.nextCursor.endsWith('A') ? 'B' : 'A')
    });
    const resTampered = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(
          url,
          Buffer.from(tamperedBody, 'utf8')
        )
      },
      payload: tamperedBody
    });
    expect(resTampered.statusCode).toBe(400);
    expect(resTampered.json().error.code).toBe('invalid_request');

    // Cross-member cursor reuse is rejected
    const crossMemberBody = JSON.stringify({ limit: 1, cursor: json1.nextCursor });
    const resCrossMember = await app.inject({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${signM2m()}`,
        [websiteReportingMemberAssertionHeader]: signMemberPostEd(
          url,
          Buffer.from(crossMemberBody, 'utf8'),
          { email: 'other-member@example.com' }
        )
      },
      payload: crossMemberBody
    });
    expect(resCrossMember.statusCode).toBe(400);
    expect(resCrossMember.json().error.code).toBe('invalid_request');
  });

  it('includes learner:self:read in default loadWebsiteReportingConfig scopes and honors override', () => {
    const baseEnv = {
      WEBSITE_REPORTING_ENABLED: 'true',
      WEBSITE_REPORTING_AUTHGEAR_ISSUER: authgearIssuer,
      WEBSITE_REPORTING_MEMBER_ISSUER: memberIssuer,
      WEBSITE_REPORTING_CLIENT_ID: clientId,
      WEBSITE_REPORTING_ALLOW_ALL_REGIONS: 'true',
      WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_JSON: JSON.stringify([
        { kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem }
      ])
    };
    const defaultConfig = loadWebsiteReportingConfig(baseEnv);
    expect(defaultConfig?.clients[0]?.allowedScopes).toEqual(['reports:read', 'learner:self:read']);

    const overrideConfig = loadWebsiteReportingConfig({
      ...baseEnv,
      WEBSITE_REPORTING_ALLOWED_SCOPES: 'reports:read'
    });
    expect(overrideConfig?.clients[0]?.allowedScopes).toEqual(['reports:read']);
  });

  it('verifies learner:self:read for an additional client bound to its own memberIssuer and key', async () => {
    const enEd = generateKeyPairSync('ed25519');
    const enPublicPem = enEd.publicKey.export({ format: 'pem', type: 'spki' }).toString();
    const enClientId = '3718ea70e29df05c';
    const enIssuer = 'https://baiyinqigong.e-qi.org';
    const enKid = 'wp-baiyinqigong-eqi-01';

    const consumeCalls: Array<{ clientId: string }> = [];
    const queryMock = vi.fn(async (sql: string, params?: unknown[]) => {
      if (
        sql.startsWith('BEGIN') ||
        sql.startsWith('SET LOCAL') ||
        sql.includes('set_config') ||
        sql === 'COMMIT' ||
        sql === 'ROLLBACK'
      ) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('website_reporting.consume_jti')) {
        consumeCalls.push({ clientId: typeof params?.[0] === 'string' ? params[0] : '' });
        return { rows: [{ consumed: true }], rowCount: 1 };
      }
      if (sql.includes('website_reporting.read_learner_records')) {
        return { rows: [{ report: matchedSampleReport }], rowCount: 1 };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const pool = {
      connect: vi.fn(async () => ({ query: queryMock, release: vi.fn() }))
    } as unknown as Pool;

    const verifier = createWebsiteReportingAuthVerifier({
      pool,
      authgearIssuer,
      audience,
      jwksUri: `${authgearIssuer}/oauth2/jwks`,
      memberIssuer,
      clients: [
        {
          clientId,
          enabled: true,
          allowAllOperationalRegions: true,
          allowedRegionIds: [],
          allowedScopes: ['reports:read', 'learner:self:read'],
          memberIssuer,
          allowedMemberKeyIds: ['wp-member-2026-12']
        },
        {
          clientId: enClientId,
          enabled: true,
          allowAllOperationalRegions: true,
          allowedRegionIds: [],
          allowedScopes: ['reports:read', 'learner:self:read'],
          memberIssuer: enIssuer,
          allowedMemberKeyIds: [enKid]
        }
      ],
      memberPublicKeys: [
        { kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem },
        { kid: enKid, alg: 'EdDSA', publicKeyPem: enPublicPem }
      ],
      fetchJson: async () => ({ keys: [rsaJwk] }),
      now: () => 1_796_600_000
    });

    const app = buildApp({
      pool,
      logger: false,
      websiteReporting: {
        pool,
        verifier,
        minLearners: 5,
        cursorSecret: 'c'.repeat(64),
        nowMs: () => 1_796_600_000_000
      } satisfies WebsiteReportingRouteOptions
    });

    const url = '/api/website/v1/learners/me/records';
    const body = JSON.stringify({ from: '2026-10-01', until: '2026-12-01' });
    const bodyBytes = Buffer.from(body, 'utf8');
    const parsed = parseCanonicalRequestUrl(url);
    const reqHash = computeWebsiteReportingRequestHash(
      'POST',
      parsed.path,
      parsed.canonicalQuery,
      bodyBytes
    );
    const hdr = { alg: 'EdDSA', kid: enKid, typ: 'JWT' };
    const cls = {
      iss: enIssuer,
      aud: audience,
      azp: enClientId,
      iat: 1_796_600_000,
      exp: 1_796_600_045,
      jti: randomUUID(),
      req_hash: reqHash,
      email: 'english.learner@example.com',
      email_verified: true
    };
    const input = `${b64url(JSON.stringify(hdr))}.${b64url(JSON.stringify(cls))}`;
    const assertion = `${input}.${b64url(sign(null, Buffer.from(input, 'ascii'), enEd.privateKey))}`;

    const res = await app.inject({
      method: 'POST',
      url,
      headers: {
        authorization: `Bearer ${signM2m({ client_id: enClientId })}`,
        [websiteReportingMemberAssertionHeader]: assertion,
        'content-type': 'application/json'
      },
      payload: body
    });
    expect(res.statusCode).toBe(200);
    expect(consumeCalls[0]?.clientId).toBe(enClientId);
    await app.close();
  });
});
