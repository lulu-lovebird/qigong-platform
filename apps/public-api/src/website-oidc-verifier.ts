/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting */
import { Buffer } from 'node:buffer';
import { createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import { z } from 'zod';

/**
 * Verifies Authgear machine-to-machine (client credentials) access tokens presented by the
 * organisation's website backend. Only the JWT is checked here; the caller must still let SQL
 * authorize the returned (issuer, subject) against admin.principals and a live grant.
 */
export interface WebsiteOidcVerifierOptions {
  /** Same Authgear project as administrator login (ADMIN_OIDC_ISSUER_URL). */
  readonly issuer: string;
  /** Authgear API resource identifier; Authgear puts it in `aud` for M2M tokens. */
  readonly audience: string;
  /** Explicitly allowed M2M client IDs (the website backend only). */
  readonly clientIds: readonly string[];
  readonly jwksUri?: string;
  readonly fetchJwks?: (url: string) => Promise<{ keys: JsonWebKey[] }>;
}

export interface WebsiteIntegrationIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly clientId: string;
}

export interface WebsiteOidcVerifier {
  verify(credential: string, signal: AbortSignal): Promise<WebsiteIntegrationIdentity | null>;
}

export const websitePracticeScope = 'practice:read';
const timeoutMs = 5000;
const jwksTtlMs = 300_000;
const maximumJwksBytes = 131_072;
const text = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[^\p{Cc}\s]+$/u);
const clientIdentifier = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/);
const instant = z.number().int().min(0).max(253402300799);
const headerSchema = z.object({
  alg: z.literal('RS256'),
  kid: text,
  crit: z.never().optional(),
  b64: z.never().optional()
});
const claimsSchema = z.object({
  iss: text,
  aud: z.union([text, z.array(text).min(1).max(32)]),
  client_id: clientIdentifier,
  sub: text,
  exp: instant,
  nbf: instant.optional(),
  iat: instant.optional(),
  scope: z
    .string()
    .max(3231)
    .transform((value) => value.split(' '))
});
const jwksSchema = z.object({
  keys: z.array(z.record(z.string(), z.unknown())).min(1).max(100)
});
const rsaKeySchema = z.object({
  kty: z.literal('RSA'),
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
  d: z.never().optional()
});

const trustedUrl = (value: string) => {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw new Error('website OIDC requires HTTPS issuer, audience and JWKS URLs');
  return url.href;
};
const decode = (part: string) => {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error('invalid credential');
  const bytes = Buffer.from(part, 'base64url');
  if (bytes.toString('base64url') !== part) throw new Error('invalid credential');
  return bytes;
};
const abortable = <T>(operation: Promise<T>, signal: AbortSignal): Promise<T | null> =>
  new Promise((resolve, reject) => {
    const abort = () => resolve(null);
    signal.addEventListener('abort', abort, { once: true });
    operation.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      () => {
        signal.removeEventListener('abort', abort);
        reject(new Error('authorization unavailable'));
      }
    );
    if (signal.aborted) abort();
  });

const fetchDefaultJwks = async (url: string): Promise<unknown> => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
    headers: { accept: 'application/json' }
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error('JWKS unavailable');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumJwksBytes) throw new Error('JWKS too large');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
};

export const createWebsiteOidcVerifier = (
  options: WebsiteOidcVerifierOptions
): WebsiteOidcVerifier => {
  const issuer = text.parse(options.issuer);
  trustedUrl(issuer);
  const audience = text.parse(options.audience);
  trustedUrl(audience);
  const clients = new Set(z.array(clientIdentifier).min(1).max(8).parse(options.clientIds));
  const jwksUri = trustedUrl(options.jwksUri ?? new URL('/oauth2/jwks', issuer).href);
  const fetchJwks = options.fetchJwks ?? fetchDefaultJwks;
  let cache: { keys: z.infer<typeof jwksSchema>['keys']; expiresAt: number } | undefined;
  let pending: Promise<z.infer<typeof jwksSchema>['keys']> | undefined;
  const loadKeys = () => {
    if (cache && cache.expiresAt > Date.now()) return Promise.resolve(cache.keys);
    // Coalesced refresh; an unknown kid never triggers a fetch per attacker-supplied token.
    pending ??= Promise.resolve()
      .then(() => fetchJwks(jwksUri))
      .then((raw) => {
        const { keys } = jwksSchema.parse(raw);
        cache = { keys, expiresAt: Date.now() + jwksTtlMs };
        return keys;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };

  return Object.freeze({
    async verify(credential: string, callerSignal: AbortSignal) {
      try {
        if (callerSignal.aborted || credential.length === 0 || credential.length > 8192)
          return null;
        const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)]);
        const parts = credential.split('.');
        const [headerPart, payloadPart, signaturePart] = parts;
        if (parts.length !== 3 || !headerPart || !payloadPart || !signaturePart) return null;
        const header = headerSchema.parse(
          JSON.parse(decode(headerPart).toString('utf8')) as unknown
        );
        const claims = claimsSchema.parse(
          JSON.parse(decode(payloadPart).toString('utf8')) as unknown
        );
        const signature = decode(signaturePart);
        const audiences = typeof claims.aud === 'string' ? [claims.aud] : claims.aud;
        const now = () => Date.now();
        const unexpired = () => claims.exp * 1000 > now();
        if (
          claims.iss !== issuer ||
          !audiences.includes(audience) ||
          !clients.has(claims.client_id) ||
          !unexpired() ||
          (claims.nbf !== undefined && claims.nbf * 1000 > now()) ||
          (claims.iat !== undefined && claims.iat * 1000 > now() + 60_000) ||
          !claims.scope.includes(websitePracticeScope)
        )
          return null;
        const keys = await abortable(loadKeys(), signal);
        if (!keys || signal.aborted || !unexpired()) return null;
        const matching = keys.filter((key) => key.kid === header.kid);
        if (matching.length !== 1) return null;
        const jwk = rsaKeySchema.parse(matching[0]);
        const key = createPublicKey({
          key: { kty: jwk.kty, n: jwk.n, e: jwk.e },
          format: 'jwk'
        });
        if (
          (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048 ||
          !verify('RSA-SHA256', Buffer.from(`${headerPart}.${payloadPart}`), key, signature)
        )
          return null;
        if (signal.aborted || !unexpired()) return null;
        return { issuer, subject: claims.sub, clientId: claims.client_id };
      } catch {
        return null;
      }
    }
  } satisfies WebsiteOidcVerifier);
};
