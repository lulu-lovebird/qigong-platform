/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 * Copyright (c) 2026 Bean, Bird & Badminton Tech Consulting. All rights reserved. */
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';
import {
  websiteReportingBasePath,
  websiteReportingErrorResponse,
  websiteReportingInputs,
  websiteReportingResponses,
  websiteReportingTimezone
} from './website-reporting-contract.js';
import {
  createWebsiteReportingAuthVerifier,
  normalizeOriginUrl,
  websiteReportingDefaultAudience,
  websiteReportingMemberAssertionHeader,
  WebsiteReportingError,
  type WebsiteReportingAuthVerifier,
  type WebsiteReportingClientPolicy,
  type WebsiteReportingErrorCode,
  type WebsiteReportingMemberPublicKey,
  type WebsiteReportingScope
} from './website-reporting-auth.js';

export interface WebsiteReportingConfig {
  readonly enabled: true;
  readonly authgearIssuer: string;
  readonly audience: string;
  readonly memberIssuer: string;
  readonly jwksUri?: string;
  readonly clients: readonly WebsiteReportingClientPolicy[];
  readonly memberPublicKeys: readonly WebsiteReportingMemberPublicKey[];
  readonly minLearners: number;
  readonly rateLimit?: {
    readonly maxRequests: number;
    readonly windowMs: number;
  };
}

export interface WebsiteReportingRouteOptions {
  readonly pool: Pool;
  readonly verifier: WebsiteReportingAuthVerifier;
  readonly minLearners?: number;
  readonly cursorSecret?: string;
  readonly rateLimit?: {
    readonly maxRequests: number;
    readonly windowMs: number;
  };
  readonly nowMs?: () => number;
}

const uuidSchema = z.uuid();

const memberKeyIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);

const memberKeyEntrySchema = z
  .object({
    kid: memberKeyIdSchema,
    alg: z.enum(['EdDSA', 'ES256']),
    publicKeyPem: z.string().min(32).max(4096)
  })
  .strict();

const memberKeyListSchema = z.array(memberKeyEntrySchema).min(1).max(16);
const allowedScopeSchema = z.enum([
  'reports:read',
  'leaderboard:read',
  'achievements:read',
  'learner:self:read',
  'learner:self:write'
]);
const defaultWebsiteReportingScopes: readonly WebsiteReportingScope[] = [
  'reports:read',
  'learner:self:read'
];

const additionalClientSchema = z
  .object({
    clientId: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z0-9._-]+$/),
    memberIssuer: z.url(),
    enabled: z.boolean().default(true),
    allowAllOperationalRegions: z.boolean().default(false),
    allowedRegionIds: z.array(z.uuid()).default([]),
    allowedScopes: z.array(allowedScopeSchema).min(1).max(5).optional(),
    allowedMemberKeyIds: z.array(memberKeyIdSchema).min(1).max(16)
  })
  .strict();

const parseAllowedScopes = (rawValue: string | undefined): readonly WebsiteReportingScope[] => {
  if (rawValue === undefined || rawValue.trim() === '') {
    return defaultWebsiteReportingScopes;
  }
  const scopes = rawValue
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const parsed = z.array(allowedScopeSchema).min(1).parse(scopes);
  return [...new Set(parsed)];
};

export const loadWebsiteReportingConfig = (
  source: NodeJS.ProcessEnv = process.env
): WebsiteReportingConfig | undefined => {
  const enabled = z
    .enum(['true', 'false'])
    .default('false')
    .parse(source.WEBSITE_REPORTING_ENABLED);
  if (enabled !== 'true') return undefined;

  const authgearIssuer = z.url().parse(source.WEBSITE_REPORTING_AUTHGEAR_ISSUER);
  const audience = z
    .url()
    .default(websiteReportingDefaultAudience)
    .parse(source.WEBSITE_REPORTING_AUDIENCE);
  const memberIssuer = normalizeOriginUrl(
    z.url().parse(source.WEBSITE_REPORTING_MEMBER_ISSUER),
    'WEBSITE_REPORTING_MEMBER_ISSUER'
  );
  const jwksUri = source.WEBSITE_REPORTING_JWKS_URI
    ? z.url().parse(source.WEBSITE_REPORTING_JWKS_URI)
    : undefined;
  const clientId = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._-]+$/)
    .parse(source.WEBSITE_REPORTING_CLIENT_ID);
  const allowAllOperationalRegions =
    z.enum(['true', 'false']).default('false').parse(source.WEBSITE_REPORTING_ALLOW_ALL_REGIONS) ===
    'true';

  const rawRegionIds = (source.WEBSITE_REPORTING_ALLOWED_REGION_IDS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const allowedRegionIds = z.array(z.uuid()).parse(rawRegionIds);
  if (!allowAllOperationalRegions && allowedRegionIds.length === 0) {
    throw new Error(
      'WEBSITE_REPORTING_ALLOW_ALL_REGIONS=true or non-empty WEBSITE_REPORTING_ALLOWED_REGION_IDS is required'
    );
  }

  let keysJsonRaw = source.WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_JSON;
  if (!keysJsonRaw && source.WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_FILE) {
    keysJsonRaw = readFileSync(source.WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_FILE, 'utf8');
  }
  if (!keysJsonRaw) {
    throw new Error(
      'WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_JSON or WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_FILE is required'
    );
  }
  const memberPublicKeys = memberKeyListSchema.parse(JSON.parse(keysJsonRaw) as unknown);
  const minLearners = z.coerce
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(5)
    .parse(source.WEBSITE_REPORTING_MIN_LEARNERS);

  const allowedScopes = parseAllowedScopes(source.WEBSITE_REPORTING_ALLOWED_SCOPES);
  const memberKeyIds = new Set(memberPublicKeys.map((entry) => entry.kid));
  const primaryKeyIds =
    source.WEBSITE_REPORTING_MEMBER_KEY_IDS !== undefined
      ? z
          .array(memberKeyIdSchema)
          .min(1)
          .max(16)
          .parse(source.WEBSITE_REPORTING_MEMBER_KEY_IDS.split(',').map((item) => item.trim()))
      : undefined;
  for (const kid of primaryKeyIds ?? []) {
    if (!memberKeyIds.has(kid)) {
      throw new Error(`Unknown WEBSITE_REPORTING_MEMBER_KEY_IDS entry: ${kid}`);
    }
  }

  const clients: WebsiteReportingClientPolicy[] = [
    {
      clientId,
      enabled: true,
      allowAllOperationalRegions,
      allowedRegionIds,
      allowedScopes,
      memberIssuer,
      ...(primaryKeyIds ? { allowedMemberKeyIds: [...new Set(primaryKeyIds)] } : {})
    }
  ];

  const seenClientIds = new Set<string>([clientId]);
  const additionalRaw = source.WEBSITE_REPORTING_ADDITIONAL_CLIENTS_JSON?.trim();
  if (additionalRaw) {
    const additionalEntries = z
      .array(additionalClientSchema)
      .max(16)
      .parse(JSON.parse(additionalRaw) as unknown);
    if (additionalEntries.length > 0 && primaryKeyIds === undefined) {
      throw new Error(
        'WEBSITE_REPORTING_MEMBER_KEY_IDS is required when WEBSITE_REPORTING_ADDITIONAL_CLIENTS_JSON defines additional clients'
      );
    }
    for (const entry of additionalEntries) {
      if (seenClientIds.has(entry.clientId)) {
        throw new Error(`Duplicate website reporting clientId: ${entry.clientId}`);
      }
      if (!entry.allowAllOperationalRegions && entry.allowedRegionIds.length === 0) {
        throw new Error(
          `Website reporting client ${entry.clientId} requires allowAllOperationalRegions=true or non-empty allowedRegionIds`
        );
      }
      for (const kid of entry.allowedMemberKeyIds) {
        if (!memberKeyIds.has(kid)) {
          throw new Error(`Unknown allowedMemberKeyIds entry ${kid} for ${entry.clientId}`);
        }
      }
      seenClientIds.add(entry.clientId);
      clients.push({
        clientId: entry.clientId,
        enabled: entry.enabled,
        allowAllOperationalRegions: entry.allowAllOperationalRegions,
        allowedRegionIds: entry.allowedRegionIds,
        allowedScopes: entry.allowedScopes
          ? [...new Set(entry.allowedScopes)]
          : defaultWebsiteReportingScopes,
        memberIssuer: normalizeOriginUrl(
          entry.memberIssuer,
          `WEBSITE_REPORTING_ADDITIONAL_CLIENTS_JSON[${entry.clientId}].memberIssuer`
        ),
        allowedMemberKeyIds: [...new Set(entry.allowedMemberKeyIds)]
      });
    }
  }

  return {
    enabled: true,
    authgearIssuer,
    audience,
    memberIssuer,
    ...(jwksUri ? { jwksUri } : {}),
    clients,
    memberPublicKeys,
    minLearners
  };
};

const requestUuid = (request: FastifyRequest): string =>
  uuidSchema.safeParse(request.id).success ? String(request.id) : randomUUID();

const applySecurityHeaders = (reply: FastifyReply) =>
  reply
    .header('cache-control', 'private, no-store')
    .header('pragma', 'no-cache')
    .header('x-content-type-options', 'nosniff')
    .header('referrer-policy', 'no-referrer');

const sendWebsiteError = (
  reply: FastifyReply,
  requestId: string,
  statusCode: number,
  code: WebsiteReportingErrorCode,
  retryAfterSeconds?: number
) => {
  applySecurityHeaders(reply);
  if (retryAfterSeconds !== undefined) {
    reply.header('retry-after', String(Math.max(1, Math.ceil(retryAfterSeconds))));
  }
  const payload = websiteReportingErrorResponse.parse({
    schemaVersion: 1,
    requestId,
    error: { code }
  });
  return reply.code(statusCode).type('application/json; charset=utf-8').send(payload);
};

const singleHeaderValue = (value: string | string[] | undefined): string | undefined => {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) {
    // Reject duplicated security headers rather than concatenating.
    throw new WebsiteReportingError(401, 'unauthenticated');
  }
  return value;
};

const pgErrorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
};

const createClientRateLimiter = (maxRequests: number, windowMs: number, nowMs: () => number) => {
  const hits = new Map<string, number[]>();
  return (clientId: string): { allowed: true } | { allowed: false; retryAfterSeconds: number } => {
    const now = nowMs();
    const cutoff = now - windowMs;
    const existing = (hits.get(clientId) ?? []).filter((ts) => ts > cutoff);
    if (existing.length >= maxRequests) {
      const oldest = existing[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      hits.set(clientId, existing);
      return { allowed: false, retryAfterSeconds };
    }
    existing.push(now);
    hits.set(clientId, existing);
    return { allowed: true };
  };
};

const taipeiDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: websiteReportingTimezone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

const todayInTaipei = (ms: number): string => taipeiDateFormatter.format(new Date(ms));

const addDaysIso = (dateStr: string, days: number): string => {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
};

const learnerCursorSchema = z
  .object({
    v: z.literal(1),
    b: z.iso.date().refine((value) => value >= '0001-01-01'),
    f: z.iso.date(),
    u: z.iso.date(),
    exp: z.number().int().positive(),
    ctx: z.string().regex(/^[0-9a-f]{64}$/)
  })
  .strict();

const learnerCursorContextHash = (input: {
  memberEmail: string;
  clientId: string;
  allowAllOperationalRegions: boolean;
  allowedRegionIds: readonly string[];
}): string =>
  createHash('sha256')
    .update(
      `${websiteReportingBasePath}/learners/me/records\n${input.memberEmail}\n${input.clientId}\n${String(input.allowAllOperationalRegions)}\n${[...input.allowedRegionIds].sort().join(',')}`,
      'utf8'
    )
    .digest('hex');

const encodeLearnerCursor = (
  secret: Buffer,
  beforeDate: string,
  from: string,
  until: string,
  nowSec: number,
  ctx: string
): string => {
  const payloadBytes = Buffer.from(
    JSON.stringify({ v: 1, b: beforeDate, f: from, u: until, exp: nowSec + 900, ctx }),
    'utf8'
  );
  const mac = createHmac('sha256', secret).update(payloadBytes).digest();
  return Buffer.concat([mac, payloadBytes]).toString('base64url');
};

const decodeLearnerCursor = (
  secret: Buffer,
  cursor: string,
  from: string,
  until: string,
  nowSec: number,
  ctx: string
): string => {
  try {
    const rawBytes = Buffer.from(cursor, 'base64url');
    if (rawBytes.length <= 32) {
      throw new WebsiteReportingError(400, 'invalid_request');
    }
    const providedMac = rawBytes.subarray(0, 32);
    const payloadBytes = rawBytes.subarray(32);
    const expectedMac = createHmac('sha256', secret).update(payloadBytes).digest();
    if (!timingSafeEqual(providedMac, expectedMac)) {
      throw new WebsiteReportingError(400, 'invalid_request');
    }
    const parsed = learnerCursorSchema.parse(JSON.parse(payloadBytes.toString('utf8')) as unknown);
    if (parsed.f !== from || parsed.u !== until || parsed.exp <= nowSec || parsed.ctx !== ctx) {
      throw new WebsiteReportingError(400, 'invalid_request');
    }
    return parsed.b;
  } catch (err) {
    if (err instanceof WebsiteReportingError) throw err;
    throw new WebsiteReportingError(400, 'invalid_request');
  }
};

export const registerWebsiteReportingRoutes = (
  app: FastifyInstance,
  options: WebsiteReportingRouteOptions
): void => {
  const minLearners = options.minLearners ?? 5;
  const maxRequests = options.rateLimit?.maxRequests ?? 120;
  const windowMs = options.rateLimit?.windowMs ?? 60_000;
  const nowMs = options.nowMs ?? (() => Date.now());
  const cursorSecret = options.cursorSecret
    ? createHash('sha256').update(options.cursorSecret, 'utf8').digest()
    : randomBytes(32);
  const checkRateLimit = createClientRateLimiter(maxRequests, windowMs, nowMs);

  const handlePhaseAGet = async (
    request: FastifyRequest,
    reply: FastifyReply,
    kind: 'overview' | 'methods'
  ) => {
    const reqId = requestUuid(request);
    try {
      const authHeader = singleHeaderValue(request.headers.authorization);
      const assertionHeader = singleHeaderValue(
        request.headers[websiteReportingMemberAssertionHeader]
      );
      const { auth, parsed } = await options.verifier.verifyPhaseARequest({
        method: request.method,
        rawUrl: request.raw.url ?? request.url,
        requestId: reqId,
        authorizationHeader: authHeader,
        memberAssertionHeader: assertionHeader,
        requiredScope: 'reports:read'
      });

      const rate = checkRateLimit(auth.clientId);
      if (!rate.allowed) {
        return sendWebsiteError(reply, reqId, 429, 'rate_limited', rate.retryAfterSeconds);
      }

      const inputSchema =
        kind === 'overview' ? websiteReportingInputs.overview : websiteReportingInputs.methods;
      const parsedInput = inputSchema.safeParse(parsed.query);
      if (!parsedInput.success) {
        return sendWebsiteError(reply, reqId, 400, 'invalid_request');
      }

      const { from, until, region } = parsedInput.data;
      const sql =
        kind === 'overview'
          ? 'SELECT website_reporting.read_overview($1, $2::uuid[], $3::uuid, $4::date, $5::date, $6) AS report'
          : 'SELECT website_reporting.read_methods($1, $2::uuid[], $3::uuid, $4::date, $5::date, $6) AS report';

      let reportRow: Record<string, unknown> | undefined;
      try {
        const result = await withRequestContext(
          options.pool,
          'qigong_api_runtime',
          { requestId: reqId },
          (client) =>
            client.query<{ report: Record<string, unknown> }>(sql, [
              auth.allowAllOperationalRegions,
              auth.allowedRegionIds,
              region ?? null,
              from,
              until,
              minLearners
            ])
        );
        reportRow = result.rows[0]?.report;
      } catch (dbErr) {
        const code = pgErrorCode(dbErr);
        if (code === '42501') return sendWebsiteError(reply, reqId, 403, 'forbidden');
        if (code === '22023') return sendWebsiteError(reply, reqId, 400, 'invalid_request');
        return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
      }

      if (!reportRow || typeof reportRow !== 'object') {
        return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
      }

      const asOf = new Date(nowMs()).toISOString();
      const window = {
        from,
        until,
        timezone: websiteReportingTimezone,
        region: region ?? null
      };

      const envelope =
        kind === 'overview'
          ? websiteReportingResponses.overview.parse({
              schemaVersion: 1,
              requestId: reqId,
              asOf,
              data: {
                window,
                totals: reportRow.totals,
                days: reportRow.days
              },
              nextCursor: null
            })
          : websiteReportingResponses.methods.parse({
              schemaVersion: 1,
              requestId: reqId,
              asOf,
              data: {
                window,
                items: reportRow.items
              },
              nextCursor: null
            });

      applySecurityHeaders(reply);
      return reply.code(200).type('application/json; charset=utf-8').send(envelope);
    } catch (error) {
      if (error instanceof WebsiteReportingError) {
        return sendWebsiteError(
          reply,
          reqId,
          error.statusCode,
          error.code,
          error.retryAfterSeconds
        );
      }
      return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
    }
  };

  app.get(`${websiteReportingBasePath}/reports/overview`, async (request, reply) =>
    handlePhaseAGet(request, reply, 'overview')
  );

  app.get(`${websiteReportingBasePath}/reports/methods`, async (request, reply) =>
    handlePhaseAGet(request, reply, 'methods')
  );

  app.get(`${websiteReportingBasePath}/reports/minutes-summary`, async (request, reply) => {
    const reqId = requestUuid(request);
    try {
      const authHeader = singleHeaderValue(request.headers.authorization);
      const assertionHeader = singleHeaderValue(
        request.headers[websiteReportingMemberAssertionHeader]
      );
      const { auth, parsed } = await options.verifier.verifyPhaseARequest({
        method: request.method,
        rawUrl: request.raw.url ?? request.url,
        requestId: reqId,
        authorizationHeader: authHeader,
        memberAssertionHeader: assertionHeader,
        requiredScope: 'reports:read'
      });

      const rate = checkRateLimit(auth.clientId);
      if (!rate.allowed) {
        return sendWebsiteError(reply, reqId, 429, 'rate_limited', rate.retryAfterSeconds);
      }

      const parsedInput = websiteReportingInputs.minutesSummary.safeParse(parsed.query);
      if (!parsedInput.success) {
        return sendWebsiteError(reply, reqId, 400, 'invalid_request');
      }

      const { region } = parsedInput.data;
      let reportRow: Record<string, unknown> | undefined;
      try {
        const result = await withRequestContext(
          options.pool,
          'qigong_api_runtime',
          { requestId: reqId },
          (client) =>
            client.query<{ report: Record<string, unknown> }>(
              'SELECT website_reporting.read_minutes_summary($1, $2::uuid[], $3::uuid, NULL, $4) AS report',
              [auth.allowAllOperationalRegions, auth.allowedRegionIds, region ?? null, minLearners]
            )
        );
        reportRow = result.rows[0]?.report;
      } catch (dbErr) {
        const code = pgErrorCode(dbErr);
        if (code === '42501') return sendWebsiteError(reply, reqId, 403, 'forbidden');
        if (code === '22023') return sendWebsiteError(reply, reqId, 400, 'invalid_request');
        return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
      }

      if (!reportRow || typeof reportRow !== 'object') {
        return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
      }

      const envelope = websiteReportingResponses.minutesSummary.parse({
        schemaVersion: 1,
        requestId: reqId,
        asOf: new Date(nowMs()).toISOString(),
        data: {
          asOfDate: reportRow.asOfDate,
          timezone: websiteReportingTimezone,
          region: region ?? null,
          week: reportRow.week,
          year: reportRow.year,
          methods: reportRow.methods
        },
        nextCursor: null
      });

      applySecurityHeaders(reply);
      return reply.code(200).type('application/json; charset=utf-8').send(envelope);
    } catch (error) {
      if (error instanceof WebsiteReportingError) {
        return sendWebsiteError(
          reply,
          reqId,
          error.statusCode,
          error.code,
          error.retryAfterSeconds
        );
      }
      return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
    }
  });

  app.post(
    `${websiteReportingBasePath}/learners/me/records`,
    {
      bodyLimit: 16_384,
      preParsing: async (request, _reply, payload) => {
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of payload) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          total += buf.length;
          if (total > 16_384) {
            throw new WebsiteReportingError(400, 'invalid_request');
          }
          chunks.push(buf);
        }
        const rawBodyBytes = Buffer.concat(chunks);
        (request as FastifyRequest & { rawBodyBytes?: Buffer }).rawBodyBytes = rawBodyBytes;
        return Readable.from(rawBodyBytes.length > 0 ? [rawBodyBytes] : []);
      }
    },
    async (request, reply) => {
      const reqId = requestUuid(request);
      try {
        const rawBodyBytes =
          (request as FastifyRequest & { rawBodyBytes?: Buffer }).rawBodyBytes ?? Buffer.alloc(0);
        const authHeader = singleHeaderValue(request.headers.authorization);
        const assertionHeader = singleHeaderValue(
          request.headers[websiteReportingMemberAssertionHeader]
        );

        const { auth, parsed } = await options.verifier.verifyLearnerSelfRequest({
          method: request.method,
          rawUrl: request.raw.url ?? request.url,
          requestId: reqId,
          rawBodyBytes,
          authorizationHeader: authHeader,
          memberAssertionHeader: assertionHeader
        });

        const rate = checkRateLimit(auth.clientId);
        if (!rate.allowed) {
          return sendWebsiteError(reply, reqId, 429, 'rate_limited', rate.retryAfterSeconds);
        }

        if (Object.keys(parsed.query).length > 0) {
          return sendWebsiteError(reply, reqId, 400, 'invalid_request');
        }

        let rawJsonBody: unknown = {};
        if (rawBodyBytes.length > 0) {
          const textBody = rawBodyBytes.toString('utf8');
          if (textBody.trim().length > 0) {
            try {
              rawJsonBody = JSON.parse(textBody) as unknown;
            } catch {
              return sendWebsiteError(reply, reqId, 400, 'invalid_request');
            }
          }
        }

        const parsedInput = websiteReportingInputs.learnerRecords.safeParse(rawJsonBody);
        if (!parsedInput.success) {
          return sendWebsiteError(reply, reqId, 400, 'invalid_request');
        }

        if (parsedInput.data.email !== undefined && parsedInput.data.email !== auth.memberEmail) {
          return sendWebsiteError(reply, reqId, 401, 'unauthenticated');
        }

        const currentMs = nowMs();
        const nowSec = Math.floor(currentMs / 1000);
        const today = todayInTaipei(currentMs);
        const from = parsedInput.data.from ?? addDaysIso(today, -29);
        const until = parsedInput.data.until ?? addDaysIso(today, 1);
        const cursorCtx = learnerCursorContextHash({
          memberEmail: auth.memberEmail,
          clientId: auth.clientId,
          allowAllOperationalRegions: auth.allowAllOperationalRegions,
          allowedRegionIds: auth.allowedRegionIds
        });
        const beforeDate = parsedInput.data.cursor
          ? decodeLearnerCursor(
              cursorSecret,
              parsedInput.data.cursor,
              from,
              until,
              nowSec,
              cursorCtx
            )
          : null;

        let reportRow: Record<string, unknown> | undefined;
        try {
          const result = await withRequestContext(
            options.pool,
            'qigong_api_runtime',
            { requestId: reqId },
            (client) =>
              client.query<{ report: Record<string, unknown> }>(
                'SELECT website_reporting.read_learner_records($1, $2::uuid[], $3::text, $4::date, $5::date, $6, $7::date, NULL) AS report',
                [
                  auth.allowAllOperationalRegions,
                  auth.allowedRegionIds,
                  auth.memberEmail,
                  from,
                  until,
                  parsedInput.data.limit,
                  beforeDate
                ]
              )
          );
          reportRow = result.rows[0]?.report;
        } catch (dbErr) {
          const code = pgErrorCode(dbErr);
          if (code === '42501') return sendWebsiteError(reply, reqId, 403, 'forbidden');
          if (code === '22023') return sendWebsiteError(reply, reqId, 400, 'invalid_request');
          return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
        }

        if (!reportRow || typeof reportRow !== 'object') {
          return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
        }

        const matchStatus =
          typeof reportRow.matchStatus === 'string' ? reportRow.matchStatus : 'unknown';
        request.log.info(
          {
            requestId: reqId,
            clientId: auth.clientId,
            matchStatus
          },
          'website_reporting.learner_records'
        );

        const asOf = new Date(currentMs).toISOString();
        if (reportRow.matched !== true) {
          const unmatchedEnvelope = websiteReportingResponses.learnerRecords.parse({
            schemaVersion: 1,
            requestId: reqId,
            asOf,
            data: { matched: false },
            nextCursor: null
          });
          applySecurityHeaders(reply);
          return reply.code(200).type('application/json; charset=utf-8').send(unmatchedEnvelope);
        }

        const nextCursor =
          reportRow.hasMore === true && typeof reportRow.nextBeforeDate === 'string'
            ? encodeLearnerCursor(
                cursorSecret,
                reportRow.nextBeforeDate,
                from,
                until,
                nowSec,
                cursorCtx
              )
            : null;

        const matchedEnvelope = websiteReportingResponses.learnerRecords.parse({
          schemaVersion: 1,
          requestId: reqId,
          asOf,
          data: {
            matched: true,
            window: { from, until, timezone: websiteReportingTimezone },
            today: reportRow.today,
            week: reportRow.week,
            streaks: reportRow.streaks,
            cumulative: reportRow.cumulative,
            frequentMethods: reportRow.frequentMethods,
            achievements: reportRow.achievements,
            achievementsTruncated: reportRow.achievementsTruncated,
            annualReview: reportRow.annualReview,
            summary: reportRow.summary,
            records: reportRow.records
          },
          nextCursor
        });

        applySecurityHeaders(reply);
        return reply.code(200).type('application/json; charset=utf-8').send(matchedEnvelope);
      } catch (error) {
        if (error instanceof WebsiteReportingError) {
          return sendWebsiteError(
            reply,
            reqId,
            error.statusCode,
            error.code,
            error.retryAfterSeconds
          );
        }
        return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
      }
    }
  );

  app.get(`${websiteReportingBasePath}/catalog/methods`, async (request, reply) => {
    const reqId = requestUuid(request);
    try {
      const authHeader = singleHeaderValue(request.headers.authorization);
      const assertionHeader = singleHeaderValue(
        request.headers[websiteReportingMemberAssertionHeader]
      );
      const { auth, parsed } = await options.verifier.verifyPhaseARequest({
        method: request.method,
        rawUrl: request.raw.url ?? request.url,
        requestId: reqId,
        authorizationHeader: authHeader,
        memberAssertionHeader: assertionHeader,
        requiredScope: 'reports:read'
      });
      const rate = checkRateLimit(auth.clientId);
      if (!rate.allowed) {
        return sendWebsiteError(reply, reqId, 429, 'rate_limited', rate.retryAfterSeconds);
      }
      if (Object.keys(parsed.query).length > 0) {
        return sendWebsiteError(reply, reqId, 400, 'invalid_request');
      }
      const result = await withRequestContext(
        options.pool,
        'qigong_api_runtime',
        { requestId: reqId },
        (client) =>
          client.query<{ catalog: Record<string, unknown> }>(
            'SELECT website_reporting.list_active_methods() AS catalog'
          )
      );
      const catalog = result.rows[0]?.catalog ?? { methods: [] };
      const envelope = websiteReportingResponses.catalogMethods.parse({
        schemaVersion: 1,
        requestId: reqId,
        asOf: new Date(nowMs()).toISOString(),
        data: catalog,
        nextCursor: null
      });
      applySecurityHeaders(reply);
      return reply.code(200).type('application/json; charset=utf-8').send(envelope);
    } catch (error) {
      if (error instanceof WebsiteReportingError) {
        return sendWebsiteError(
          reply,
          reqId,
          error.statusCode,
          error.code,
          error.retryAfterSeconds
        );
      }
      return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
    }
  });

  app.post(
    `${websiteReportingBasePath}/learners/me/checkins`,
    {
      bodyLimit: 16_384,
      preParsing: async (request, _reply, payload) => {
        const chunks: Buffer[] = [];
        let total = 0;
        for await (const chunk of payload) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          total += buf.length;
          if (total > 16_384) {
            throw new WebsiteReportingError(400, 'invalid_request');
          }
          chunks.push(buf);
        }
        const rawBodyBytes = Buffer.concat(chunks);
        (request as FastifyRequest & { rawBodyBytes?: Buffer }).rawBodyBytes = rawBodyBytes;
        return Readable.from(rawBodyBytes.length > 0 ? [rawBodyBytes] : []);
      }
    },
    async (request, reply) => {
      const reqId = requestUuid(request);
      try {
        const rawBodyBytes =
          (request as FastifyRequest & { rawBodyBytes?: Buffer }).rawBodyBytes ?? Buffer.alloc(0);
        const authHeader = singleHeaderValue(request.headers.authorization);
        const assertionHeader = singleHeaderValue(
          request.headers[websiteReportingMemberAssertionHeader]
        );

        const { auth, parsed } = await options.verifier.verifyLearnerSelfRequest({
          method: request.method,
          rawUrl: request.raw.url ?? request.url,
          requestId: reqId,
          rawBodyBytes,
          authorizationHeader: authHeader,
          memberAssertionHeader: assertionHeader,
          requiredScope: 'learner:self:write'
        });

        const rate = checkRateLimit(auth.clientId);
        if (!rate.allowed) {
          return sendWebsiteError(reply, reqId, 429, 'rate_limited', rate.retryAfterSeconds);
        }

        const rawIdempotencyKey = request.headers['idempotency-key'];
        const idempotencyKey =
          typeof rawIdempotencyKey === 'string' ? rawIdempotencyKey : undefined;
        if (!idempotencyKey || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
          return sendWebsiteError(reply, reqId, 400, 'invalid_request');
        }

        if (Object.keys(parsed.query).length > 0) {
          return sendWebsiteError(reply, reqId, 400, 'invalid_request');
        }

        let rawJson: unknown;
        try {
          rawJson = JSON.parse(rawBodyBytes.toString('utf8'));
        } catch {
          return sendWebsiteError(reply, reqId, 400, 'invalid_request');
        }
        const bodyParsed = websiteReportingInputs.externalCheckin.safeParse(rawJson);
        if (!bodyParsed.success) {
          return sendWebsiteError(reply, reqId, 400, 'invalid_request');
        }
        const payload = bodyParsed.data;
        const requestHash = createHash('sha256')
          .update(request.method.toUpperCase())
          .update('\n')
          .update(parsed.path)
          .update('\n')
          .update(parsed.canonicalQuery)
          .update('\n')
          .update(auth.memberEmail.trim().toLowerCase())
          .update('\n')
          .update(rawBodyBytes)
          .digest('hex');

        let writeRow: Record<string, unknown> | undefined;
        try {
          const result = await withRequestContext(
            options.pool,
            'qigong_api_runtime',
            { requestId: reqId },
            (client) =>
              client.query<{ result: Record<string, unknown> }>(
                'SELECT website_reporting.record_learner_checkin($1,$2,$3,$4,$5::uuid[],$6,$7::date,$8::text[],$9,$10,$11::timestamptz) AS result',
                [
                  auth.clientId,
                  idempotencyKey,
                  requestHash,
                  auth.allowAllOperationalRegions,
                  auth.allowedRegionIds,
                  auth.memberEmail,
                  payload.practiceDate ?? null,
                  payload.methodCodes,
                  payload.durationSeconds ?? null,
                  payload.sourceApp ?? null,
                  payload.completedAt ?? null
                ]
              )
          );
          writeRow = result.rows[0]?.result;
        } catch (dbErr) {
          const code = pgErrorCode(dbErr);
          if (code === '42501') return sendWebsiteError(reply, reqId, 403, 'forbidden');
          if (code === '22023') return sendWebsiteError(reply, reqId, 400, 'invalid_request');
          if (code === '23505') return sendWebsiteError(reply, reqId, 409, 'invalid_request');
          return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
        }

        if (!writeRow) {
          return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
        }

        const envelope = websiteReportingResponses.externalCheckin.parse({
          schemaVersion: 1,
          requestId: reqId,
          asOf: new Date(nowMs()).toISOString(),
          data: writeRow,
          nextCursor: null
        });

        applySecurityHeaders(reply);
        request.log.info(
          {
            event: 'website_external_checkin',
            clientId: auth.clientId,
            recorded: envelope.data.recorded,
            matchStatus: envelope.data.matchStatus,
            replayed: envelope.data.recorded ? envelope.data.replayed : false,
            sourceApp: payload.sourceApp ?? null
          },
          'website_external_checkin'
        );
        if (!envelope.data.recorded) {
          const status =
            envelope.data.matchStatus === 'out_of_region'
              ? 403
              : envelope.data.matchStatus === 'ambiguous'
                ? 409
                : 404;
          return reply.code(status).type('application/json; charset=utf-8').send(envelope);
        }
        return reply.code(200).type('application/json; charset=utf-8').send(envelope);
      } catch (error) {
        if (error instanceof WebsiteReportingError) {
          return sendWebsiteError(
            reply,
            reqId,
            error.statusCode,
            error.code,
            error.retryAfterSeconds
          );
        }
        return sendWebsiteError(reply, reqId, 503, 'service_unavailable');
      }
    }
  );
};

export const createWebsiteReportingRouteOptions = (
  pool: Pool,
  config: WebsiteReportingConfig
): WebsiteReportingRouteOptions => ({
  pool,
  verifier: createWebsiteReportingAuthVerifier({
    pool,
    authgearIssuer: config.authgearIssuer,
    audience: config.audience,
    memberIssuer: config.memberIssuer,
    ...(config.jwksUri ? { jwksUri: config.jwksUri } : {}),
    clients: config.clients,
    memberPublicKeys: config.memberPublicKeys
  }),
  minLearners: config.minLearners,
  ...(config.rateLimit ? { rateLimit: config.rateLimit } : {})
});
