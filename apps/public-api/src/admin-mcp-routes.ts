/**
 * Opt-in admin MCP JSON transport. GET is a bounded capabilities handshake, not SSE.
 * Mount only behind TLS with a reviewed current-state verifier and least-privileged pool.
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { FastifyPluginCallback } from 'fastify';
import type { Pool } from 'pg';
import {
  adminMcpLimits,
  adminMcpReadScopes,
  adminMcpScopesFor,
  getAdminMcpToolCatalog,
  type AdminMcpErrorCode,
  type AdminMcpReadToolName,
  type AdminMcpResponse,
  type AdminMcpToolName
} from './admin-mcp-contract.js';
import {
  adminMcpAuthorizationSchema,
  createAdminMcpDispatcher,
  type AdminMcpAuthVerifier,
  type AdminMcpDispatchDependencies
} from './admin-mcp-dispatch.js';
import {
  adminMcpAllScopes,
  getAdminMcpPhase2ToolCatalog,
  isAdminMcpPhase2ToolName,
  type AdminMcpPhase2ErrorCode,
  type AdminMcpPhase2Response,
  type AdminMcpPhase2ToolName
} from './admin-mcp-write-contract.js';
import { createAdminMcpPhase2Service } from './admin-mcp-write-service.js';
import type { InviteTransports } from './channel-invites.js';
import {
  createAdminMcpPgReadAdapter,
  type AdminMcpCampaignStatusPolicy
} from './admin-mcp-pg-read-adapter.js';
import { createAdminMcpReadServiceAdapter } from './admin-mcp-read-adapter.js';

export interface AdminMcpMemoryBudgetOptions {
  readonly maximumCalls?: number;
  readonly windowMs?: number;
  readonly maximumKeys?: number;
}

/**
 * Atomic within ONE Node process: no await between checking and consuming a slot.
 * Shared across GET/POST/tools for each verified principal+client, never raw credentials.
 * Bounded key storage fails closed when full; expired keys can be reclaimed without timers.
 * Multiple workers/replicas require a shared atomic limiter before production scale-out.
 */
export const createAdminMcpMemoryBudget = (
  options: AdminMcpMemoryBudgetOptions = {}
): AdminMcpDispatchDependencies['consumeBudget'] => {
  const maximumCalls = options.maximumCalls ?? 60;
  const windowMs = options.windowMs ?? 60_000;
  const maximumKeys = options.maximumKeys ?? 10_000;
  for (const [value, ceiling] of [
    [maximumCalls, 10_000],
    [windowMs, 86_400_000],
    [maximumKeys, 100_000]
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1 || value > ceiling)
      throw new Error('invalid admin MCP budget configuration');
  }
  const windows = new Map<string, number[]>();
  return (context) => {
    if (context.signal.aborted) return Promise.resolve(false);
    const now = performance.now();
    const cutoff = now - windowMs;
    const key = JSON.stringify([context.authorization.principalId, context.authorization.clientId]);
    const active = (windows.get(key) ?? []).filter((time) => time > cutoff);
    if (active.length >= maximumCalls) return Promise.resolve(false);
    if (!windows.has(key) && windows.size >= maximumKeys) {
      for (const [candidate, times] of windows) {
        if ((times.at(-1) ?? -Infinity) <= cutoff) windows.delete(candidate);
      }
      if (windows.size >= maximumKeys) return Promise.resolve(false);
    }
    active.push(now);
    windows.set(key, active);
    return Promise.resolve(true);
  };
};

export interface AdminMcpResourceMetadataOptions {
  /** Exact HTTPS resource URI (Authgear API Resource Identifier, e.g. https://checkin.baiyinqigong.org/mcp/admin). */
  readonly resource: string;
  /** Trusted OAuth authorization server issuer URLs (e.g. ADMIN_OIDC_ISSUER_URL). */
  readonly authorizationServers: readonly string[];
}

export interface AdminMcpRoutesOptions {
  readonly verifier: AdminMcpAuthVerifier;
  /** Runtime pool, never an owner pool; the PG adapter enforces the existing DB facade. */
  readonly pool: Pool;
  /** Exact trusted browser origins, not derived from Host, Forwarded or the request URL.
   * Missing Origin is allowed for native bearer clients; any supplied Origin must match. */
  readonly allowedOrigins: readonly string[];
  readonly enabledTools?: readonly AdminMcpReadToolName[];
  readonly campaignStatus?: AdminMcpCampaignStatusPolicy;
  readonly budget?: AdminMcpMemoryBudgetOptions;
  /** Optional RFC 9728 OAuth Protected Resource Metadata for standard remote MCP clients. */
  readonly resourceMetadata?: AdminMcpResourceMetadataOptions;
  /** Opt-in Phase 2 controlled writes (default false). */
  readonly writeEnabled?: boolean;
  /** HTTPS public origin for Web Admin approval links (defaults to resourceMetadata origin or allowedOrigins[0]). */
  readonly publicOrigin?: string;
  /** Optional 32-byte AES-256-GCM key for Phase 2B one-time invite reveals. */
  readonly inviteRevealKey?: Buffer;
  /** Configured LINE LIFF ID for Phase 2B LINE invite creation. */
  readonly lineLiffId?: string;
  /** Configured Telegram/WhatsApp invite transports for Phase 2B channel invite creation. */
  readonly inviteTransports?: InviteTransports;
}

const statusCodes: Readonly<Record<AdminMcpPhase2ErrorCode, number>> = Object.freeze({
  unauthenticated: 401,
  permission_denied: 403,
  invalid_request: 400,
  tool_unavailable: 404,
  rate_limited: 429,
  service_unavailable: 503,
  timeout: 504,
  cancelled: 408,
  result_unavailable: 502,
  approval_required: 409,
  proposal_expired: 410,
  version_conflict: 409,
  idempotency_conflict: 409,
  outcome_unknown: 503
});
const failure = (code: AdminMcpErrorCode): AdminMcpResponse => ({
  schemaVersion: 1,
  requestId: randomUUID(),
  ok: false,
  error: { code }
});
const bearer = (value: string | undefined): string | null => {
  if (value === undefined || value.length > 8199) return null;
  return /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(value)?.[1] ?? null;
};

const mcpProtocolVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;
const mcpToolDescriptions: Readonly<Record<AdminMcpToolName, string>> = Object.freeze({
  admin_get_capabilities: 'List currently enabled and authorized read-only Admin MCP tools.',
  dashboard_get_summary: 'Read aggregate practice check-in summary for an authorized region.',
  learners_search: 'Search active learners within an authorized region.',
  learners_get: 'Read minimized profile summary for a single learner.',
  applications_list: 'List pending learner onboarding applications within an authorized region.',
  invites_list: 'List channel invitations within an authorized region (never exposes raw tokens).',
  guidance_list: 'List practice guidance campaigns within a bounded date range and timezone.',
  guidance_get: 'Read daily entries of a practice guidance campaign.',
  venues_list: 'List practice venues within an authorized region.',
  attendance_search: 'Search venue attendance records within a bounded range.',
  attendance_get_summary: 'Read aggregate venue attendance summary within a bounded range.',
  audit_search: 'Search administrative audit log entries within a bounded range.'
});

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
};

const validateHttpsMetadataUrl = (value: string): string => {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('invalid admin MCP OAuth resource metadata URL');
  }
  return value.replace(/\/$/, '');
};

export const adminMcpRoutes: FastifyPluginCallback<AdminMcpRoutesOptions> = (
  app,
  options,
  done
) => {
  try {
    const origins = new Set(
      options.allowedOrigins.map((origin) => {
        const url = new URL(origin);
        const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (
          url.origin !== origin ||
          (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
        )
          throw new Error('invalid admin MCP allowed origin');
        return origin;
      })
    );
    const writeEnabled = options.writeEnabled === true;
    const metadataDoc = options.resourceMetadata
      ? Object.freeze({
          resource: validateHttpsMetadataUrl(options.resourceMetadata.resource),
          authorization_servers:
            options.resourceMetadata.authorizationServers.map(validateHttpsMetadataUrl),
          bearer_methods_supported: ['header'] as const,
          scopes_supported: writeEnabled ? [...adminMcpAllScopes] : [...adminMcpReadScopes]
        })
      : undefined;
    if (metadataDoc && metadataDoc.authorization_servers.length === 0) {
      throw new Error('admin MCP resource metadata requires at least one authorization server');
    }
    const resourceMetadataUrl = metadataDoc
      ? new URL('/.well-known/oauth-protected-resource/mcp/admin', metadataDoc.resource).href
      : undefined;
    const wwwAuthenticate = resourceMetadataUrl
      ? `Bearer realm="admin-mcp", resource_metadata="${resourceMetadataUrl}"`
      : 'Bearer realm="admin-mcp"';

    if (metadataDoc) {
      const serveMetadata = (
        _request: unknown,
        reply: {
          header: (
            name: string,
            value: string
          ) => {
            header: (
              name: string,
              value: string
            ) => { code: (code: number) => { send: (body: unknown) => unknown } };
          };
        }
      ) =>
        reply
          .header('Cache-Control', 'no-store')
          .header('X-Content-Type-Options', 'nosniff')
          .code(200)
          .send(metadataDoc);
      app.get('/.well-known/oauth-protected-resource', serveMetadata);
      app.get('/.well-known/oauth-protected-resource/mcp/admin', serveMetadata);
    }

    const consumeBudget = createAdminMcpMemoryBudget(options.budget);
    const dispatch = createAdminMcpDispatcher({
      verifier: options.verifier,
      reads: createAdminMcpReadServiceAdapter(
        createAdminMcpPgReadAdapter(options.pool, options.campaignStatus)
      ),
      consumeBudget,
      ...(options.enabledTools === undefined ? {} : { enabledTools: options.enabledTools })
    });
    const enabledReadToolSet = new Set<AdminMcpToolName>([
      'admin_get_capabilities',
      ...(options.enabledTools ?? [])
    ]);
    const approvalOrigin =
      options.publicOrigin ??
      (metadataDoc ? new URL(metadataDoc.resource).origin : options.allowedOrigins[0]) ??
      'https://checkin.baiyinqigong.org';
    const phase2Service = writeEnabled
      ? createAdminMcpPhase2Service({
          pool: options.pool,
          publicOrigin: approvalOrigin,
          ...(options.inviteRevealKey ? { inviteRevealKey: options.inviteRevealKey } : {}),
          ...(options.lineLiffId ? { lineLiffId: options.lineLiffId } : {}),
          ...(options.inviteTransports ? { inviteTransports: options.inviteTransports } : {})
        })
      : undefined;

    const verifyPhase2Session = async (
      credential: string,
      signal: AbortSignal
    ): Promise<
      | { ok: true; context: Parameters<typeof consumeBudget>[0] }
      | { ok: false; response: AdminMcpPhase2Response }
    > => {
      const requestId = randomUUID();
      const fail = (code: AdminMcpPhase2ErrorCode): AdminMcpPhase2Response =>
        Object.freeze({ schemaVersion: 1, requestId, ok: false, error: Object.freeze({ code }) });
      if (signal.aborted) return { ok: false, response: fail('cancelled') };
      let verified;
      try {
        verified = await options.verifier.verifyCurrentAuthorization(
          Object.freeze({ credential, requestId, signal })
        );
      } catch {
        return { ok: false, response: fail(signal.aborted ? 'cancelled' : 'unauthenticated') };
      }
      if (verified === null) return { ok: false, response: fail('unauthenticated') };
      const parsed = adminMcpAuthorizationSchema.safeParse(verified);
      if (!parsed.success || Date.parse(parsed.data.expiresAt) <= Date.now()) {
        return { ok: false, response: fail('permission_denied') };
      }
      const context = Object.freeze({ authorization: parsed.data, requestId, signal });
      let allowed = false;
      try {
        allowed = await consumeBudget(context);
      } catch {
        return { ok: false, response: fail(signal.aborted ? 'cancelled' : 'service_unavailable') };
      }
      if (!allowed) return { ok: false, response: fail('rate_limited') };
      return { ok: true, context };
    };

    const dispatchPhase2 = async (
      tool: AdminMcpPhase2ToolName,
      rawArgs: unknown,
      credential: string,
      signal: AbortSignal
    ): Promise<AdminMcpPhase2Response> => {
      if (!phase2Service) {
        return {
          schemaVersion: 1,
          requestId: randomUUID(),
          ok: false,
          error: { code: 'tool_unavailable' }
        };
      }
      const session = await verifyPhase2Session(credential, signal);
      if (!session.ok) return session.response;
      return phase2Service.execute(tool, rawArgs, session.context);
    };

    app.route({
      method: ['GET', 'POST'],
      url: '/mcp/admin',
      bodyLimit: adminMcpLimits.maximumInputBytes,
      onRequest(request, reply, next) {
        reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');
        // Node can discard duplicate Authorization headers; inspect the raw header names too.
        const counts = new Map<string, number>();
        for (let index = 0; index < request.raw.rawHeaders.length; index += 2) {
          const name = request.raw.rawHeaders[index]?.toLowerCase();
          if (name === 'authorization' || name === 'origin')
            counts.set(name, (counts.get(name) ?? 0) + 1);
        }
        if (
          (counts.get('authorization') ?? 0) > 1 ||
          bearer(request.headers.authorization) === null
        ) {
          void reply
            .code(401)
            .header('WWW-Authenticate', wwwAuthenticate)
            .send(failure('unauthenticated'));
          return;
        }
        const origin = request.headers.origin;
        if (
          (counts.get('origin') ?? 0) > 1 ||
          (origin !== undefined && (typeof origin !== 'string' || !origins.has(origin)))
        ) {
          void reply.code(403).send(failure('permission_denied'));
          return;
        }
        next();
      },
      errorHandler(error, _request, reply) {
        // Fastify's standard JSON parser enforces bodyLimit BEFORE JSON.parse, including
        // streams without Content-Length. Never echo parser errors, input or credentials.
        const status =
          error.code === 'FST_ERR_CTP_BODY_TOO_LARGE'
            ? 413
            : error.statusCode === 415
              ? 415
              : error.statusCode !== undefined && error.statusCode < 500
                ? 400
                : 503;
        void reply
          .code(status)
          .send(failure(status === 503 ? 'service_unavailable' : 'invalid_request'));
      },
      async handler(request, reply) {
        const credential = bearer(request.headers.authorization);
        if (credential === null) {
          return reply
            .code(401)
            .header('WWW-Authenticate', wwwAuthenticate)
            .send(failure('unauthenticated'));
        }
        const controller = new AbortController();
        const abort = () => controller.abort();
        const onClose = () => {
          if (!reply.raw.writableEnded) abort();
        };
        request.raw.once('aborted', abort);
        reply.raw.once('close', onClose);
        try {
          if (
            request.method === 'POST' &&
            isPlainRecord(request.body) &&
            request.body.jsonrpc === '2.0'
          ) {
            const rpc = request.body;
            const method = typeof rpc.method === 'string' ? rpc.method : null;
            const hasId = Object.hasOwn(rpc, 'id');
            const id =
              typeof rpc.id === 'string' || (typeof rpc.id === 'number' && Number.isFinite(rpc.id))
                ? rpc.id
                : null;
            const sendAuthError = (
              response: Extract<AdminMcpResponse | AdminMcpPhase2Response, { ok: false }>
            ) => {
              const status = statusCodes[response.error.code];
              if (status === 401) reply.header('WWW-Authenticate', wwwAuthenticate);
              if (status === 429) reply.header('Retry-After', '1');
              return reply.code(status).send(response);
            };
            const verifySession = () =>
              dispatch(
                { tool: 'admin_get_capabilities', arguments: {} },
                credential,
                controller.signal
              );

            if (method === null) {
              const auth = await verifySession();
              if (!auth.ok) return sendAuthError(auth);
              return reply
                .code(200)
                .send({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } });
            }

            if (!hasId) {
              const auth = await verifySession();
              if (!auth.ok) return sendAuthError(auth);
              if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
                return reply.code(202).send();
              }
              return reply.code(202).send();
            }

            if (id === null) {
              const auth = await verifySession();
              if (!auth.ok) return sendAuthError(auth);
              return reply.code(200).send({
                jsonrpc: '2.0',
                id: null,
                error: { code: -32600, message: 'Invalid Request' }
              });
            }

            if (method === 'initialize') {
              const auth = await verifySession();
              if (!auth.ok) return sendAuthError(auth);
              const params = isPlainRecord(rpc.params) ? rpc.params : {};
              const requested =
                typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
              const negotiated = mcpProtocolVersions.includes(
                requested as (typeof mcpProtocolVersions)[number]
              )
                ? requested
                : '2025-06-18';
              return reply.code(200).send({
                jsonrpc: '2.0',
                id,
                result: {
                  protocolVersion: negotiated,
                  capabilities: { tools: { listChanged: false } },
                  serverInfo: { name: 'qigong-admin-mcp', version: '1.0.0' }
                }
              });
            }

            if (method === 'ping') {
              const auth = await verifySession();
              if (!auth.ok) return sendAuthError(auth);
              return reply.code(200).send({ jsonrpc: '2.0', id, result: {} });
            }

            if (method === 'tools/list') {
              if (writeEnabled) {
                const session = await verifyPhase2Session(credential, controller.signal);
                if (!session.ok) {
                  return sendAuthError(
                    session.response as Extract<AdminMcpPhase2Response, { ok: false }>
                  );
                }
                const scopes = session.context.authorization.scopes;
                const readTools = getAdminMcpToolCatalog()
                  .filter(
                    ({ name }) =>
                      enabledReadToolSet.has(name) &&
                      adminMcpScopesFor(name).every((scope) => scopes.includes(scope))
                  )
                  .map(({ name, inputSchema, annotations }) => ({
                    name,
                    description: mcpToolDescriptions[name],
                    inputSchema,
                    annotations
                  }));
                const phase2Tools = getAdminMcpPhase2ToolCatalog()
                  .filter(({ requiredScopes }) =>
                    requiredScopes.every((scope) => scopes.includes(scope))
                  )
                  .map(({ name, description, inputSchema, annotations }) => ({
                    name,
                    description,
                    inputSchema,
                    annotations
                  }));
                return reply
                  .code(200)
                  .send({ jsonrpc: '2.0', id, result: { tools: [...readTools, ...phase2Tools] } });
              }
              const caps = await verifySession();
              if (!caps.ok) return sendAuthError(caps);
              const data: Record<string, unknown> = isPlainRecord(caps.data) ? caps.data : {};
              const available = new Set<string>();
              if (Array.isArray(data.tools)) {
                for (const name of data.tools) {
                  if (typeof name === 'string') available.add(name);
                }
              }
              const tools = getAdminMcpToolCatalog()
                .filter(({ name }) => available.has(name))
                .map(({ name, inputSchema, annotations }) => ({
                  name,
                  description: mcpToolDescriptions[name],
                  inputSchema,
                  annotations
                }));
              return reply.code(200).send({ jsonrpc: '2.0', id, result: { tools } });
            }

            if (method === 'tools/call') {
              const params = isPlainRecord(rpc.params) ? rpc.params : null;
              const name = params && typeof params.name === 'string' ? params.name : null;
              const rawArgs = params ? params.arguments : undefined;
              if (name === null || (rawArgs !== undefined && !isPlainRecord(rawArgs))) {
                const auth = await verifySession();
                if (!auth.ok) return sendAuthError(auth);
                return reply.code(200).send({
                  jsonrpc: '2.0',
                  id,
                  error: { code: -32602, message: 'Invalid params' }
                });
              }
              const response: AdminMcpResponse | AdminMcpPhase2Response =
                writeEnabled && isAdminMcpPhase2ToolName(name)
                  ? await dispatchPhase2(name, rawArgs ?? {}, credential, controller.signal)
                  : await dispatch(
                      { tool: name, arguments: rawArgs ?? {} },
                      credential,
                      controller.signal
                    );
              if (!response.ok) {
                if (
                  response.error.code === 'unauthenticated' ||
                  response.error.code === 'permission_denied' ||
                  response.error.code === 'rate_limited'
                ) {
                  return sendAuthError(response);
                }
                return reply.code(200).send({
                  jsonrpc: '2.0',
                  id,
                  result: {
                    content: [
                      {
                        type: 'text',
                        text: JSON.stringify({
                          error: response.error.code,
                          requestId: response.requestId
                        })
                      }
                    ],
                    isError: true
                  }
                });
              }
              const payload = {
                requestId: response.requestId,
                data: response.data,
                asOf: response.asOf,
                nextCursor: response.nextCursor,
                truncated: response.truncated,
                warnings: response.warnings
              };
              return reply.code(200).send({
                jsonrpc: '2.0',
                id,
                result: {
                  content: [{ type: 'text', text: JSON.stringify(payload) }],
                  structuredContent: payload,
                  isError: false
                }
              });
            }

            const auth = await verifySession();
            if (!auth.ok) return sendAuthError(auth);
            return reply
              .code(200)
              .send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
          }

          const legacyBody =
            request.method === 'POST' &&
            writeEnabled &&
            isPlainRecord(request.body) &&
            typeof request.body.tool === 'string' &&
            isAdminMcpPhase2ToolName(request.body.tool) &&
            Object.keys(request.body).every((key) => key === 'tool' || key === 'arguments')
              ? { tool: request.body.tool, arguments: request.body.arguments }
              : null;
          const response: AdminMcpResponse | AdminMcpPhase2Response = legacyBody
            ? await dispatchPhase2(
                legacyBody.tool,
                legacyBody.arguments,
                credential,
                controller.signal
              )
            : await dispatch(
                request.method === 'GET'
                  ? { tool: 'admin_get_capabilities', arguments: {} }
                  : request.body,
                credential,
                controller.signal
              );
          const status = response.ok ? 200 : statusCodes[response.error.code];
          if (status === 401) reply.header('WWW-Authenticate', wwwAuthenticate);
          if (status === 429) reply.header('Retry-After', '1');
          return reply.code(status).send(response);
        } finally {
          request.raw.removeListener('aborted', abort);
          reply.raw.removeListener('close', onClose);
          controller.abort();
        }
      }
    });
    done();
  } catch {
    done(new Error('invalid admin MCP route configuration'));
  }
};
