/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 * Copyright (c) 2026 Bean, Bird & Badminton Tech Consulting. All rights reserved. */
import { Buffer } from 'node:buffer';
import {
  createHash,
  createPublicKey,
  randomUUID,
  timingSafeEqual,
  verify,
  type JsonWebKey,
  type KeyObject
} from 'node:crypto';
import { withRequestContext, type Pool } from '@qigong/database';
import { z } from 'zod';

export const websiteReportingDefaultAudience = 'https://checkin.baiyinqigong.org/api/website/v1';
export const websiteReportingMemberAssertionHeader = 'x-baiyin-member-assertion';

export type WebsiteReportingScope =
  | 'reports:read'
  | 'leaderboard:read'
  | 'achievements:read'
  | 'learner:self:read'
  | 'learner:self:write';

export type WebsiteReportingErrorCode =
  | 'invalid_request'
  | 'unauthenticated'
  | 'forbidden'
  | 'records_unavailable'
  | 'report_unavailable'
  | 'rate_limited'
  | 'service_unavailable';

export class WebsiteReportingError extends Error {
  readonly statusCode: number;
  readonly code: WebsiteReportingErrorCode;
  readonly retryAfterSeconds?: number;

  constructor(statusCode: number, code: WebsiteReportingErrorCode, retryAfterSeconds?: number) {
    super(code);
    this.name = 'WebsiteReportingError';
    this.statusCode = statusCode;
    this.code = code;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface WebsiteReportingClientPolicy {
  readonly clientId: string;
  readonly enabled: boolean;
  readonly allowAllOperationalRegions: boolean;
  readonly allowedRegionIds: readonly string[];
  readonly allowedScopes: readonly WebsiteReportingScope[];
  readonly memberIssuer?: string;
  readonly allowedMemberKeyIds?: readonly string[];
}

export interface WebsiteReportingMemberPublicKey {
  readonly kid: string;
  readonly alg: 'EdDSA' | 'ES256';
  readonly publicKeyPem: string;
}

export interface WebsiteReportingAuthOptions {
  readonly pool: Pool;
  readonly authgearIssuer: string;
  readonly audience?: string;
  readonly memberIssuer: string;
  readonly clients: readonly WebsiteReportingClientPolicy[];
  readonly memberPublicKeys: readonly WebsiteReportingMemberPublicKey[];
  readonly jwksUri?: string;
  readonly fetchJson?: (url: string) => Promise<unknown>;
  readonly now?: () => number;
  readonly maxAssertionLifetimeSeconds?: number;
  readonly maxClockSkewSeconds?: number;
}

export interface VerifiedWebsiteReportingRequest {
  readonly clientId: string;
  readonly scopes: readonly WebsiteReportingScope[];
  readonly allowAllOperationalRegions: boolean;
  readonly allowedRegionIds: readonly string[];
  readonly jti: string;
  readonly memberKeyId: string;
}

export interface VerifiedWebsiteLearnerSelfRequest extends VerifiedWebsiteReportingRequest {
  readonly memberEmail: string;
}

export interface ParsedCanonicalRequest {
  readonly path: string;
  readonly canonicalQuery: string;
  readonly query: Record<string, string>;
}

const MAX_TOKEN_BYTES = 8192;
const MAX_JWKS_BYTES = 131_072;
const JWKS_TTL_MS = 300_000;
const JWKS_REFRESH_COOLDOWN_MS = 10_000;

const tokenText = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[^\p{Cc}\s]+$/u);
const epochSec = z.number().int().min(0).max(253402300799);

const m2mHeaderSchema = z
  .object({
    alg: z.literal('RS256'),
    kid: tokenText,
    typ: z.string().max(64).optional(),
    crit: z.never().optional(),
    b64: z.never().optional(),
    jku: z.never().optional(),
    x5u: z.never().optional(),
    jwk: z.never().optional()
  })
  .strict();

const m2mClaimsSchema = z.object({
  iss: tokenText,
  aud: z.union([tokenText, z.array(tokenText).min(1).max(16)]),
  client_id: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._-]+$/),
  exp: epochSec,
  iat: epochSec.optional(),
  nbf: epochSec.optional(),
  jti: tokenText.optional(),
  scope: z
    .string()
    .max(2048)
    .transform((value) => (value.trim() === '' ? [] : value.trim().split(/\s+/)))
    .pipe(
      z
        .array(
          z
            .string()
            .min(1)
            .max(64)
            .regex(/^[A-Za-z0-9:_-]+$/)
        )
        .max(32)
    )
});

const memberHeaderSchema = z
  .object({
    alg: z.enum(['EdDSA', 'ES256']),
    kid: tokenText,
    typ: z.enum(['JWT', 'baiyin-member+jwt']).optional(),
    crit: z.never().optional(),
    b64: z.never().optional(),
    jku: z.never().optional(),
    x5u: z.never().optional(),
    jwk: z.never().optional()
  })
  .strict();

// Phase A strictly forbids email, sub, or privilege claims in the member assertion.
const baseMemberClaimsShape = {
  iss: tokenText,
  aud: z.union([tokenText, z.array(tokenText).length(1)]),
  azp: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[A-Za-z0-9._-]+$/),
  iat: epochSec,
  exp: epochSec,
  jti: z.uuid(),
  req_hash: z.string().regex(/^[0-9a-f]{64}$/)
};

const phaseAMemberClaimsSchema = z.object(baseMemberClaimsShape).strict();

const learnerSelfMemberClaimsSchema = z
  .object({
    ...baseMemberClaimsShape,
    email: z
      .string()
      .trim()
      .max(254)
      .pipe(z.email())
      .transform((value) => value.toLowerCase()),
    email_verified: z.literal(true),
    email_verified_at: z.iso.datetime({ offset: true }).optional(),
    wp_member_ref: z.string().min(1).max(128).optional()
  })
  .strict();

const rsaJwkSchema = z.object({
  kty: z.literal('RSA'),
  kid: tokenText,
  n: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[A-Za-z0-9_-]+$/),
  e: z
    .string()
    .min(1)
    .max(16)
    .regex(/^[A-Za-z0-9_-]+$/),
  alg: z.literal('RS256').optional(),
  use: z.literal('sig').optional(),
  key_ops: z
    .array(z.string())
    .refine((ops) => ops.includes('verify'))
    .optional(),
  d: z.never().optional()
});

const jwksSchema = z.object({
  keys: z.array(z.record(z.string(), z.unknown())).min(1).max(100)
});

const discoverySchema = z.object({
  issuer: tokenText,
  jwks_uri: tokenText
});

export const normalizeOriginUrl = (value: string, label: string): string => {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new Error(`${label} must be a clean HTTPS URL`);
  }
  return url.href.replace(/\/$/, '');
};

const decodeBase64Url = (part: string): Buffer => {
  if (!part || !/^[A-Za-z0-9_-]+$/.test(part)) {
    throw new WebsiteReportingError(401, 'unauthenticated');
  }
  const bytes = Buffer.from(part, 'base64url');
  if (bytes.toString('base64url') !== part) {
    throw new WebsiteReportingError(401, 'unauthenticated');
  }
  return bytes;
};

const parseJwtParts = (token: string): [string, string, string] => {
  if (!token || token.length > MAX_TOKEN_BYTES) {
    throw new WebsiteReportingError(401, 'unauthenticated');
  }
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new WebsiteReportingError(401, 'unauthenticated');
  }
  return [parts[0], parts[1], parts[2]];
};

const parseJsonBuffer = (bytes: Buffer): unknown => {
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    throw new WebsiteReportingError(401, 'unauthenticated');
  }
};

const encodeRfc3986 = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );

/**
 * Strictly parses a raw request URL (path + query string) to reject HTTP Parameter
 * Pollution (duplicate keys), nested bracket keys, and path traversal before signature
 * verification or route schema validation.
 */
export const parseCanonicalRequestUrl = (rawUrl: string): ParsedCanonicalRequest => {
  if (!rawUrl || !rawUrl.startsWith('/') || rawUrl.includes('#') || rawUrl.length > 4096) {
    throw new WebsiteReportingError(400, 'invalid_request');
  }
  const qIndex = rawUrl.indexOf('?');
  const rawPath = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
  const rawQuery = qIndex === -1 ? '' : rawUrl.slice(qIndex + 1);

  if (
    rawPath.includes('//') ||
    rawPath.includes('\\') ||
    /(?:^|\/)\.\.?(?:\/|$)/i.test(rawPath) ||
    /%2e|%2f|%5c/i.test(rawPath)
  ) {
    throw new WebsiteReportingError(400, 'invalid_request');
  }

  const entries: Array<[string, string]> = [];
  const seen = new Set<string>();
  const query: Record<string, string> = Object.create(null) as Record<string, string>;

  if (rawQuery.length > 0) {
    for (const segment of rawQuery.split('&')) {
      if (!segment) throw new WebsiteReportingError(400, 'invalid_request');
      const eqIndex = segment.indexOf('=');
      if (eqIndex <= 0) throw new WebsiteReportingError(400, 'invalid_request');
      const rawKey = segment.slice(0, eqIndex);
      const rawVal = segment.slice(eqIndex + 1);
      if (rawKey.includes('+') || rawVal.includes('+')) {
        // Require explicit percent-encoding (%20 / %2B) so PHP and Node never disagree on '+'.
        throw new WebsiteReportingError(400, 'invalid_request');
      }
      let key: string;
      let val: string;
      try {
        key = decodeURIComponent(rawKey);
        val = decodeURIComponent(rawVal);
      } catch {
        throw new WebsiteReportingError(400, 'invalid_request');
      }
      if (
        !key ||
        key.includes('[') ||
        key.includes(']') ||
        key === '__proto__' ||
        key === 'constructor' ||
        key === 'prototype'
      ) {
        throw new WebsiteReportingError(400, 'invalid_request');
      }
      if (seen.has(key)) {
        // Reject duplicate query keys (HTTP Parameter Pollution).
        throw new WebsiteReportingError(400, 'invalid_request');
      }
      seen.add(key);
      query[key] = val;
      entries.push([key, val]);
    }
  }

  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalQuery = entries
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  return { path: rawPath, canonicalQuery, query };
};

export const computeWebsiteReportingRequestHash = (
  method: string,
  path: string,
  canonicalQuery: string,
  rawBodyBytes: Uint8Array = Buffer.alloc(0)
): string => {
  const bodyHash = createHash('sha256').update(rawBodyBytes).digest('hex');
  const canonical = `${method.toUpperCase()}\n${path}\n${canonicalQuery}\n${bodyHash}`;
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
};

const defaultFetchJson = async (url: string): Promise<unknown> => {
  const response = await fetch(url, {
    method: 'GET',
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_JWKS_BYTES) {
    throw new Error('JWKS response too large');
  }
  return JSON.parse(bytes.toString('utf8')) as unknown;
};

const singleAudienceMatches = (aud: string | readonly string[], expected: string): boolean =>
  typeof aud === 'string' ? aud === expected : aud.length === 1 && aud[0] === expected;

export const createWebsiteReportingAuthVerifier = (options: WebsiteReportingAuthOptions) => {
  const authgearIssuer = normalizeOriginUrl(options.authgearIssuer, 'authgearIssuer');
  const audience = options.audience ?? websiteReportingDefaultAudience;
  const memberIssuer = normalizeOriginUrl(options.memberIssuer, 'memberIssuer');
  const explicitJwksUri = options.jwksUri
    ? normalizeOriginUrl(options.jwksUri, 'jwksUri')
    : undefined;
  const fetchJson = options.fetchJson ?? defaultFetchJson;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const maxLifetime = options.maxAssertionLifetimeSeconds ?? 60;
  const clockSkew = options.maxClockSkewSeconds ?? 10;

  if (maxLifetime < 1 || maxLifetime > 60) {
    throw new Error('maxAssertionLifetimeSeconds must be between 1 and 60');
  }
  if (clockSkew < 0 || clockSkew > 30) {
    throw new Error('maxClockSkewSeconds must be between 0 and 30');
  }

  const memberKeyMap = new Map<string, { alg: 'EdDSA' | 'ES256'; key: KeyObject }>();
  for (const item of options.memberPublicKeys) {
    if (memberKeyMap.has(item.kid)) {
      throw new Error(`Duplicate member public key kid: ${item.kid}`);
    }
    const key = createPublicKey(item.publicKeyPem);
    if (item.alg === 'EdDSA' && key.asymmetricKeyType !== 'ed25519') {
      throw new Error(`Member key ${item.kid} must be an Ed25519 public key for EdDSA`);
    }
    if (item.alg === 'ES256' && key.asymmetricKeyType !== 'ec') {
      throw new Error(`Member key ${item.kid} must be an EC public key for ES256`);
    }
    memberKeyMap.set(item.kid, { alg: item.alg, key });
  }

  const requirePerClientKeyPinning = options.clients.length > 1;
  const clientMap = new Map<string, WebsiteReportingClientPolicy>();
  const clientMemberIssuerMap = new Map<string, string>();
  const clientAllowedKeysMap = new Map<string, ReadonlySet<string>>();
  for (const client of options.clients) {
    if (clientMap.has(client.clientId)) {
      throw new Error(`Duplicate website reporting clientId: ${client.clientId}`);
    }
    clientMap.set(client.clientId, client);
    clientMemberIssuerMap.set(
      client.clientId,
      client.memberIssuer !== undefined
        ? normalizeOriginUrl(client.memberIssuer, 'client.memberIssuer')
        : memberIssuer
    );
    if (requirePerClientKeyPinning && client.allowedMemberKeyIds === undefined) {
      throw new Error(
        `allowedMemberKeyIds is required for clientId ${client.clientId} in multi-client configuration`
      );
    }
    if (client.allowedMemberKeyIds !== undefined) {
      if (client.allowedMemberKeyIds.length === 0) {
        throw new Error(`Empty allowedMemberKeyIds for clientId: ${client.clientId}`);
      }
      for (const kid of client.allowedMemberKeyIds) {
        if (!memberKeyMap.has(kid)) {
          throw new Error(
            `Unknown allowedMemberKeyIds entry ${kid} for clientId: ${client.clientId}`
          );
        }
      }
      clientAllowedKeysMap.set(client.clientId, new Set(client.allowedMemberKeyIds));
    }
  }

  let cachedJwks: Map<string, KeyObject> | null = null;
  let cachedJwksAt = 0;
  let resolvedJwksUri: string | null = explicitJwksUri ?? null;
  let inflightJwks: Promise<Map<string, KeyObject>> | null = null;

  const loadJwks = async (forceRefresh: boolean): Promise<Map<string, KeyObject>> => {
    const currentMs = Date.now();
    if (cachedJwks && !forceRefresh && currentMs - cachedJwksAt < JWKS_TTL_MS) {
      return cachedJwks;
    }
    if (cachedJwks && forceRefresh && currentMs - cachedJwksAt < JWKS_REFRESH_COOLDOWN_MS) {
      return cachedJwks;
    }
    if (!inflightJwks) {
      inflightJwks = (async () => {
        try {
          let uri = resolvedJwksUri;
          if (!uri) {
            const discoveryRaw = await fetchJson(
              `${authgearIssuer}/.well-known/openid-configuration`
            );
            const discovery = discoverySchema.parse(discoveryRaw);
            if (normalizeOriginUrl(discovery.issuer, 'discovery.issuer') !== authgearIssuer) {
              throw new Error('OIDC discovery issuer mismatch');
            }
            uri = normalizeOriginUrl(discovery.jwks_uri, 'discovery.jwks_uri');
            resolvedJwksUri = uri;
          }
          const rawJwks = await fetchJson(uri);
          const parsed = jwksSchema.parse(rawJwks);
          const keys = new Map<string, KeyObject>();
          for (const rawKey of parsed.keys) {
            const rsa = rsaJwkSchema.safeParse(rawKey);
            if (!rsa.success) continue;
            const keyObj = createPublicKey({
              key: rsa.data as unknown as JsonWebKey,
              format: 'jwk'
            });
            keys.set(rsa.data.kid, keyObj);
          }
          if (keys.size === 0) {
            throw new Error('Authgear JWKS contained no usable RS256 verification keys');
          }
          cachedJwks = keys;
          cachedJwksAt = Date.now();
          return keys;
        } finally {
          inflightJwks = null;
        }
      })();
    }
    try {
      return await inflightJwks;
    } catch {
      throw new WebsiteReportingError(503, 'service_unavailable');
    }
  };

  const verifyAuthgearM2m = async (
    authorizationHeader: string | undefined,
    requiredScope: WebsiteReportingScope,
    nowSec: number
  ): Promise<{
    client: WebsiteReportingClientPolicy;
    scopes: readonly WebsiteReportingScope[];
  }> => {
    if (!authorizationHeader) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    const match = /^Bearer\s+([^\s]+)$/.exec(authorizationHeader.trim());
    if (!match?.[1]) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    const [rawHeader, rawPayload, rawSig] = parseJwtParts(match[1]);
    const header = m2mHeaderSchema.safeParse(parseJsonBuffer(decodeBase64Url(rawHeader)));
    if (!header.success) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    const claims = m2mClaimsSchema.safeParse(parseJsonBuffer(decodeBase64Url(rawPayload)));
    if (!claims.success) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }

    const tokenIssuer = claims.data.iss.replace(/\/$/, '');
    if (tokenIssuer !== authgearIssuer) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    if (!singleAudienceMatches(claims.data.aud, audience)) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    if (claims.data.exp + clockSkew <= nowSec) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    if (claims.data.nbf !== undefined && claims.data.nbf - clockSkew > nowSec) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    if (claims.data.iat !== undefined && claims.data.iat - clockSkew > nowSec) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }

    let jwks = await loadJwks(false);
    let rsaKey = jwks.get(header.data.kid);
    if (!rsaKey) {
      jwks = await loadJwks(true);
      rsaKey = jwks.get(header.data.kid);
    }
    if (!rsaKey) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }

    const signingInput = Buffer.from(`${rawHeader}.${rawPayload}`, 'ascii');
    const signature = decodeBase64Url(rawSig);
    const validSig = verify('RSA-SHA256', signingInput, rsaKey, signature);
    if (!validSig) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }

    const client = clientMap.get(claims.data.client_id);
    if (!client || !client.enabled) {
      throw new WebsiteReportingError(403, 'forbidden');
    }

    const grantedScopes = claims.data.scope.filter((scope): scope is WebsiteReportingScope =>
      (client.allowedScopes as readonly string[]).includes(scope)
    );
    if (!grantedScopes.includes(requiredScope)) {
      throw new WebsiteReportingError(403, 'forbidden');
    }

    return { client, scopes: grantedScopes };
  };

  const verifyMemberAssertion = async (
    assertionHeader: string | undefined,
    expectedClientId: string,
    expectedReqHash: string,
    nowSec: number,
    requestId: string,
    mode: 'phaseA' | 'learnerSelf'
  ): Promise<{ jti: string; kid: string; memberEmail?: string }> => {
    if (!assertionHeader) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    const [rawHeader, rawPayload, rawSig] = parseJwtParts(assertionHeader.trim());
    const header = memberHeaderSchema.safeParse(parseJsonBuffer(decodeBase64Url(rawHeader)));
    if (!header.success) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    const registered = memberKeyMap.get(header.data.kid);
    if (!registered || registered.alg !== header.data.alg) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    const allowedKeys = clientAllowedKeysMap.get(expectedClientId);
    if (allowedKeys && !allowedKeys.has(header.data.kid)) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }

    const rawClaimsPayload = parseJsonBuffer(decodeBase64Url(rawPayload));
    const claims =
      mode === 'learnerSelf'
        ? learnerSelfMemberClaimsSchema.safeParse(rawClaimsPayload)
        : phaseAMemberClaimsSchema.safeParse(rawClaimsPayload);
    if (!claims.success) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }

    const expectedIssuer = clientMemberIssuerMap.get(expectedClientId) ?? memberIssuer;
    const assertionIssuer = claims.data.iss.replace(/\/$/, '');
    if (assertionIssuer !== expectedIssuer) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    if (!singleAudienceMatches(claims.data.aud, audience)) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    if (claims.data.azp !== expectedClientId) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    if (claims.data.exp <= claims.data.iat || claims.data.exp - claims.data.iat > maxLifetime) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }
    if (claims.data.iat - clockSkew > nowSec || claims.data.exp + clockSkew <= nowSec) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }

    const expectedBuf = Buffer.from(expectedReqHash, 'hex');
    const actualBuf = Buffer.from(claims.data.req_hash, 'hex');
    if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }

    const signingInput = Buffer.from(`${rawHeader}.${rawPayload}`, 'ascii');
    const signature = decodeBase64Url(rawSig);
    const validSig =
      registered.alg === 'EdDSA'
        ? verify(null, signingInput, registered.key, signature)
        : verify(
            'sha256',
            signingInput,
            { key: registered.key, dsaEncoding: 'ieee-p1363' },
            signature
          );
    if (!validSig) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }

    let consumed = false;
    try {
      const result = await withRequestContext(
        options.pool,
        'qigong_api_runtime',
        { requestId },
        (client) =>
          client.query<{ consumed: boolean }>(
            'SELECT website_reporting.consume_jti($1, $2, to_timestamp($3)) AS consumed',
            [expectedClientId, claims.data.jti, claims.data.exp + clockSkew]
          )
      );
      consumed = result.rows[0]?.consumed === true;
    } catch {
      // Fail closed when replay state storage is unavailable.
      throw new WebsiteReportingError(503, 'service_unavailable');
    }
    if (!consumed) {
      throw new WebsiteReportingError(401, 'unauthenticated');
    }

    const memberEmail =
      'email' in claims.data && typeof claims.data.email === 'string'
        ? claims.data.email
        : undefined;
    return {
      jti: claims.data.jti,
      kid: header.data.kid,
      ...(memberEmail !== undefined ? { memberEmail } : {})
    };
  };

  const verifyRequestCore = async (
    input: {
      method: string;
      rawUrl: string;
      requestId?: string | undefined;
      rawBodyBytes?: Uint8Array | undefined;
      authorizationHeader?: string | undefined;
      memberAssertionHeader?: string | undefined;
      requiredScope: WebsiteReportingScope;
    },
    mode: 'phaseA' | 'learnerSelf'
  ) => {
    const parsed = parseCanonicalRequestUrl(input.rawUrl);
    const nowSec = now();
    const { client, scopes } = await verifyAuthgearM2m(
      input.authorizationHeader,
      input.requiredScope,
      nowSec
    );
    const expectedReqHash = computeWebsiteReportingRequestHash(
      input.method,
      parsed.path,
      parsed.canonicalQuery,
      input.rawBodyBytes
    );
    const { jti, kid, memberEmail } = await verifyMemberAssertion(
      input.memberAssertionHeader,
      client.clientId,
      expectedReqHash,
      nowSec,
      input.requestId ?? randomUUID(),
      mode
    );
    return {
      parsed,
      memberEmail,
      auth: {
        clientId: client.clientId,
        scopes,
        allowAllOperationalRegions: client.allowAllOperationalRegions,
        allowedRegionIds: client.allowedRegionIds,
        jti,
        memberKeyId: kid
      }
    };
  };

  return {
    async verifyPhaseARequest(input: {
      method: string;
      rawUrl: string;
      requestId?: string | undefined;
      rawBodyBytes?: Uint8Array | undefined;
      authorizationHeader?: string | undefined;
      memberAssertionHeader?: string | undefined;
      requiredScope: WebsiteReportingScope;
    }): Promise<{
      auth: VerifiedWebsiteReportingRequest;
      parsed: ParsedCanonicalRequest;
    }> {
      const result = await verifyRequestCore(input, 'phaseA');
      return { parsed: result.parsed, auth: result.auth };
    },

    async verifyLearnerSelfRequest(input: {
      method: string;
      rawUrl: string;
      requestId?: string | undefined;
      rawBodyBytes?: Uint8Array | undefined;
      authorizationHeader?: string | undefined;
      memberAssertionHeader?: string | undefined;
      requiredScope?: 'learner:self:read' | 'learner:self:write' | undefined;
    }): Promise<{
      auth: VerifiedWebsiteLearnerSelfRequest;
      parsed: ParsedCanonicalRequest;
    }> {
      const result = await verifyRequestCore(
        { ...input, requiredScope: input.requiredScope ?? 'learner:self:read' },
        'learnerSelf'
      );
      if (!result.memberEmail) {
        throw new WebsiteReportingError(401, 'unauthenticated');
      }
      return {
        parsed: result.parsed,
        auth: {
          ...result.auth,
          memberEmail: result.memberEmail
        }
      };
    }
  };
};

export type WebsiteReportingAuthVerifier = ReturnType<typeof createWebsiteReportingAuthVerifier>;
