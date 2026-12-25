/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 * Copyright (c) 2026 Bean, Bird & Badminton Tech Consulting. All rights reserved. */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
import { type WebsiteReportingRouteOptions } from '../src/website-reporting-routes.js';

const b64url = (value: Buffer | string) =>
  (typeof value === 'string' ? Buffer.from(value, 'utf8') : value).toString('base64url');

const authgearIssuer = 'https://garden-c63pyd.authgear.cloud';
const memberIssuer = 'https://music-app.baiyinqigong.org';
const audience = websiteReportingDefaultAudience;
const writeClientId = 'external-music-app-01';
const readClientId = '12cb67cf40faea81';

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
    client_id: writeClientId,
    scope: 'reports:read learner:self:write',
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
  const header = { alg: 'EdDSA', kid: 'music-app-2026-12', typ: 'JWT' };
  const claims = {
    iss: memberIssuer,
    aud: audience,
    azp: writeClientId,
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

const signMemberGetEd = (
  rawUrl: string,
  claimsOverrides: Record<string, unknown> = {},
  nowSec = 1_796_600_000
) => {
  const parsed = parseCanonicalRequestUrl(rawUrl);
  const reqHash = computeWebsiteReportingRequestHash('GET', parsed.path, parsed.canonicalQuery);
  const header = { alg: 'EdDSA', kid: 'music-app-2026-12', typ: 'JWT' };
  const claims = {
    iss: memberIssuer,
    aud: audience,
    azp: writeClientId,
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

const sampleCheckinSuccess = (replayed = false) => ({
  recorded: true,
  matchStatus: 'matched',
  replayed,
  checkin: {
    id: '11111111-1111-4111-8111-111111111111',
    practiceDate: '2026-12-25',
    entryKind: 'regular',
    timezone: 'Asia/Taipei',
    methodsAdded: ['dayan_chu'],
    methods: [{ code: 'dayan_chu', title: '大雁初級' }]
  },
  streaks: {
    currentDays: 3,
    totalDays: 12
  },
  unlockedBadges: [{ code: 'streak_3', title: '連打 3 天' }]
});

const sampleCatalogMethods = {
  methods: [
    {
      code: 'dayan_chu',
      nameZhTw: '大雁初級',
      nameEn: 'Dayan Beginning',
      standardMinutes: 11
    }
  ]
};

const makeHarness = (handlers?: {
  onRecordCheckin?: (params: unknown[]) => unknown;
  onListMethods?: () => unknown;
}) => {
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
    if (sql.includes('website_reporting.record_learner_checkin')) {
      const result = handlers?.onRecordCheckin
        ? handlers.onRecordCheckin(params ?? [])
        : sampleCheckinSuccess(false);
      return { rows: [{ result }], rowCount: 1 };
    }
    if (sql.includes('website_reporting.list_active_methods')) {
      const catalog = handlers?.onListMethods ? handlers.onListMethods() : sampleCatalogMethods;
      return { rows: [{ catalog }], rowCount: 1 };
    }
    throw new Error(`Unexpected SQL in test harness: ${sql}`);
  });

  const pool = {
    query: queryMock,
    connect: vi.fn(async () => ({ query: queryMock, release: vi.fn() }))
  } as unknown as Pool;

  const verifier = createWebsiteReportingAuthVerifier({
    pool,
    authgearIssuer,
    audience,
    memberIssuer: 'https://www.baiyinqigong.org',
    jwksUri: `${authgearIssuer}/oauth2/jwks`,
    fetchJson: async () => ({ keys: [rsaJwk] }),
    now: () => nowSec,
    clients: [
      {
        clientId: readClientId,
        enabled: true,
        allowedScopes: ['reports:read', 'learner:self:read'],
        allowAllOperationalRegions: true,
        allowedRegionIds: [],
        allowedMemberKeyIds: ['wp-member-2026-12']
      },
      {
        clientId: writeClientId,
        enabled: true,
        memberIssuer,
        allowedScopes: ['reports:read', 'learner:self:write'],
        allowAllOperationalRegions: true,
        allowedRegionIds: [],
        allowedMemberKeyIds: ['music-app-2026-12']
      }
    ],
    memberPublicKeys: [
      { kid: 'wp-member-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem },
      { kid: 'music-app-2026-12', alg: 'EdDSA', publicKeyPem: edPublicPem }
    ]
  });

  const websiteReporting: WebsiteReportingRouteOptions = {
    pool,
    verifier,
    nowMs: () => nowSec * 1000
  };

  return { pool, queryMock, websiteReporting, nowSec };
};

describe('website-api external check-in write & method catalog', () => {
  it('records a valid external check-in and returns streaks and unlockedBadges', async () => {
    const h = makeHarness();
    const app = buildApp({ pool: h.pool, logger: false, websiteReporting: h.websiteReporting });
    try {
      const url = '/api/website/v1/learners/me/checkins';
      const bodyObj = {
        methodCodes: ['dayan_chu'],
        durationSeconds: 660,
        sourceApp: 'baiyin-ios',
        completedAt: '2026-12-25T09:30:00+08:00'
      };
      const rawBody = Buffer.from(JSON.stringify(bodyObj), 'utf8');
      const res = await app.inject({
        method: 'POST',
        url,
        headers: {
          authorization: `Bearer ${signM2m({}, h.nowSec)}`,
          [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, rawBody, {}, h.nowSec),
          'idempotency-key': 'checkin-evt-0001',
          'content-type': 'application/json'
        },
        payload: rawBody
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        schemaVersion: 1,
        nextCursor: null,
        data: sampleCheckinSuccess(false)
      });
      const call = h.queryMock.mock.calls.find(([sql]) =>
        String(sql).includes('record_learner_checkin')
      );
      expect(call?.[1]?.[0]).toBe(writeClientId);
      expect(call?.[1]?.[1]).toBe('checkin-evt-0001');
      expect(call?.[1]?.[2]).toMatch(/^[0-9a-f]{64}$/);
      expect(call?.[1]?.[5]).toBe('learner@example.com');
      expect(call?.[1]?.[7]).toEqual(['dayan_chu']);
      expect(call?.[1]?.[8]).toBe(660);
      expect(call?.[1]?.[9]).toBe('baiyin-ios');
    } finally {
      await app.close();
    }
  });

  it('rejects unauthenticated callers with 401 even when Idempotency-Key is missing', async () => {
    const h = makeHarness();
    const app = buildApp({ pool: h.pool, logger: false, websiteReporting: h.websiteReporting });
    try {
      const url = '/api/website/v1/learners/me/checkins';
      const rawBody = Buffer.from(JSON.stringify({ methodCodes: ['dayan_chu'] }), 'utf8');
      const res = await app.inject({
        method: 'POST',
        url,
        headers: { 'content-type': 'application/json' },
        payload: rawBody
      });
      expect(res.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('binds memberEmail into requestHash so two learners never share the same hash', async () => {
    const hashes: string[] = [];
    const h = makeHarness({
      onRecordCheckin: (params) => {
        hashes.push(String(params[2]));
        return sampleCheckinSuccess(false);
      }
    });
    const app = buildApp({ pool: h.pool, logger: false, websiteReporting: h.websiteReporting });
    try {
      const url = '/api/website/v1/learners/me/checkins';
      const rawBody = Buffer.from(JSON.stringify({ methodCodes: ['dayan_chu'] }), 'utf8');
      for (const email of ['a@example.com', 'b@example.com']) {
        const res = await app.inject({
          method: 'POST',
          url,
          headers: {
            authorization: `Bearer ${signM2m({}, h.nowSec)}`,
            [websiteReportingMemberAssertionHeader]: signMemberPostEd(
              url,
              rawBody,
              { email },
              h.nowSec
            ),
            'idempotency-key': 'shared-key-0001',
            'content-type': 'application/json'
          },
          payload: rawBody
        });
        expect(res.statusCode).toBe(200);
      }
      expect(hashes).toHaveLength(2);
      expect(hashes[0]).not.toBe(hashes[1]);
    } finally {
      await app.close();
    }
  });

  it('rejects missing or malformed Idempotency-Key header with 400', async () => {
    const h = makeHarness();
    const app = buildApp({ pool: h.pool, logger: false, websiteReporting: h.websiteReporting });
    try {
      const url = '/api/website/v1/learners/me/checkins';
      const rawBody = Buffer.from(JSON.stringify({ methodCodes: ['dayan_chu'] }), 'utf8');
      for (const badKey of [undefined, 'short', 'has spaces invalid!']) {
        const headers: Record<string, string> = {
          authorization: `Bearer ${signM2m({}, h.nowSec)}`,
          [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, rawBody, {}, h.nowSec),
          'content-type': 'application/json'
        };
        if (badKey !== undefined) headers['idempotency-key'] = badKey;
        const res = await app.inject({ method: 'POST', url, headers, payload: rawBody });
        expect(res.statusCode).toBe(400);
      }
    } finally {
      await app.close();
    }
  });

  it('enforces learner:self:write scope (rejects read-only clients with 403)', async () => {
    const h = makeHarness();
    const app = buildApp({ pool: h.pool, logger: false, websiteReporting: h.websiteReporting });
    try {
      const url = '/api/website/v1/learners/me/checkins';
      const rawBody = Buffer.from(JSON.stringify({ methodCodes: ['dayan_chu'] }), 'utf8');
      const res = await app.inject({
        method: 'POST',
        url,
        headers: {
          authorization: `Bearer ${signM2m(
            { client_id: readClientId, scope: 'reports:read learner:self:read' },
            h.nowSec
          )}`,
          [websiteReportingMemberAssertionHeader]: signMemberPostEd(
            url,
            rawBody,
            { iss: 'https://www.baiyinqigong.org', azp: readClientId },
            h.nowSec
          ),
          'idempotency-key': 'checkin-evt-0002',
          'content-type': 'application/json'
        },
        payload: rawBody
      });
      expect(res.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('returns replayed: true for idempotent replays and maps unmatched/ambiguous/out_of_region', async () => {
    const cases: Array<{ dbResult: unknown; expectedStatus: number }> = [
      { dbResult: sampleCheckinSuccess(true), expectedStatus: 200 },
      { dbResult: { recorded: false, matchStatus: 'unmatched' }, expectedStatus: 404 },
      { dbResult: { recorded: false, matchStatus: 'ambiguous' }, expectedStatus: 409 },
      { dbResult: { recorded: false, matchStatus: 'out_of_region' }, expectedStatus: 403 }
    ];

    for (const [idx, c] of cases.entries()) {
      const h = makeHarness({ onRecordCheckin: () => c.dbResult });
      const app = buildApp({ pool: h.pool, logger: false, websiteReporting: h.websiteReporting });
      try {
        const url = '/api/website/v1/learners/me/checkins';
        const rawBody = Buffer.from(JSON.stringify({ methodCodes: ['dayan_chu'] }), 'utf8');
        const res = await app.inject({
          method: 'POST',
          url,
          headers: {
            authorization: `Bearer ${signM2m({}, h.nowSec)}`,
            [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, rawBody, {}, h.nowSec),
            'idempotency-key': `checkin-evt-case-${idx}`,
            'content-type': 'application/json'
          },
          payload: rawBody
        });
        expect(res.statusCode).toBe(c.expectedStatus);
        expect(res.json().data).toEqual(c.dbResult);
      } finally {
        await app.close();
      }
    }
  });

  it('maps PostgreSQL 23505 idempotency conflict to 409', async () => {
    const h = makeHarness({
      onRecordCheckin: () => {
        const err = new Error('idempotency conflict') as Error & { code: string };
        err.code = '23505';
        throw err;
      }
    });
    const app = buildApp({ pool: h.pool, logger: false, websiteReporting: h.websiteReporting });
    try {
      const url = '/api/website/v1/learners/me/checkins';
      const rawBody = Buffer.from(JSON.stringify({ methodCodes: ['dayan_chu'] }), 'utf8');
      const res = await app.inject({
        method: 'POST',
        url,
        headers: {
          authorization: `Bearer ${signM2m({}, h.nowSec)}`,
          [websiteReportingMemberAssertionHeader]: signMemberPostEd(url, rawBody, {}, h.nowSec),
          'idempotency-key': 'checkin-evt-conflict',
          'content-type': 'application/json'
        },
        payload: rawBody
      });
      expect(res.statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });

  it('returns active catalog methods for reports:read and rejects missing scope', async () => {
    const h = makeHarness();
    const app = buildApp({ pool: h.pool, logger: false, websiteReporting: h.websiteReporting });
    try {
      const ok = await app.inject({
        method: 'GET',
        url: '/api/website/v1/catalog/methods',
        headers: {
          authorization: `Bearer ${signM2m({ scope: 'reports:read' }, h.nowSec)}`,
          [websiteReportingMemberAssertionHeader]: signMemberGetEd(
            '/api/website/v1/catalog/methods',
            {},
            h.nowSec
          )
        }
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({
        schemaVersion: 1,
        nextCursor: null,
        data: sampleCatalogMethods
      });

      const forbidden = await app.inject({
        method: 'GET',
        url: '/api/website/v1/catalog/methods',
        headers: {
          authorization: `Bearer ${signM2m({ scope: 'learner:self:write' }, h.nowSec)}`,
          [websiteReportingMemberAssertionHeader]: signMemberGetEd(
            '/api/website/v1/catalog/methods',
            {},
            h.nowSec
          )
        }
      });
      expect(forbidden.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('keeps migration 0104 least-privileged, today-only, and silent (no receipt outbox writes)', () => {
    const sql = readFileSync(
      new URL('../../../migrations/0104_website_external_checkin_write.sql', import.meta.url),
      'utf8'
    );
    expect(sql).toContain('SECURITY DEFINER SET search_path = pg_catalog');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('FORCE ROW LEVEL SECURITY');
    expect(sql).toContain('UNIQUE (client_id, person_id, idempotency_key)');
    expect(sql).toContain('assignment.valid_from <= v_today');
    expect(sql).toContain('assignment.valid_to > v_today');
    expect(sql).toContain("jsonb_typeof(item->'name') = 'string'");
    expect(sql).toContain("current_setting('qigong.achievement_cause', TRUE)");
    expect(sql).toContain(
      'REVOKE ALL ON website_reporting.external_checkin_events FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION website_reporting.list_active_methods() TO qigong_api_runtime'
    );
    expect(sql).toContain('TO qigong_api_runtime');
    expect(sql).toContain('only today check-in allowed');
    expect(sql).not.toContain('telegram_practice_receipts');
    expect(sql).not.toContain('channel_practice_receipts');
  });
});
