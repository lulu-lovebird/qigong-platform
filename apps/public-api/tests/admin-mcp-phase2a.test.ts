/**
 * Unit tests for Phase 2A Admin MCP controlled write contracts, route wiring,
 * OIDC write scope passthrough, and Web Admin /admin/mcp-operations approval routes.
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { adminMcpReadScopes } from '../src/admin-mcp-contract.js';
import type { AdminMcpAuthVerifier } from '../src/admin-mcp-dispatch.js';
import { registerAdminMcpOperationsRoutes } from '../src/admin-mcp-operations-routes.js';
import { renderAdminMcpOperationsPage } from '../src/admin-mcp-operations-page.js';
import { adminMcpRoutes } from '../src/admin-mcp-routes.js';
import {
  adminMcpAllScopes,
  canonicalJsonHash,
  getAdminMcpPhase2ToolCatalog,
  parseAdminMcpPhase2Call
} from '../src/admin-mcp-write-contract.js';

const principalId = '10000000-0000-4000-8000-000000000001';
const campaignId = '20000000-0000-4000-8000-000000000001';
const operationId = '30000000-0000-4000-8000-000000000001';
const origin = 'https://checkin.baiyinqigong.org';

describe('Phase 2A MCP write contracts', () => {
  it('validates strict prepare/commit inputs and rejects confirmed=true or duplicate dates', () => {
    expect(getAdminMcpPhase2ToolCatalog().length).toBeGreaterThanOrEqual(8);
    expect(
      parseAdminMcpPhase2Call('guidance_prepare_create', {
        title: '春季指引',
        from: '2027-03-01',
        until: '2027-03-04',
        timezone: 'Asia/Taipei',
        entries: [{ date: '2027-03-01', content: '專注呼吸' }],
        reason: '新增春季活動',
        idempotencyKey: 'key-1'
      }).arguments
    ).toMatchObject({ title: '春季指引', active: false });

    // Agent cannot pass confirmed: true
    expect(() =>
      parseAdminMcpPhase2Call('operations_commit', {
        operationId,
        idempotencyKey: 'k1',
        confirmed: true
      })
    ).toThrow();

    // Duplicate entry dates rejected
    expect(() =>
      parseAdminMcpPhase2Call('guidance_prepare_import', {
        campaignId,
        expectedRevision: 1,
        entries: [
          { date: '2027-03-01', content: 'A' },
          { date: '2027-03-01', content: 'B' }
        ],
        reason: 'dup',
        idempotencyKey: 'k2'
      })
    ).toThrow();

    // Empty patch in update rejected
    expect(() =>
      parseAdminMcpPhase2Call('guidance_prepare_update', {
        campaignId,
        expectedRevision: 1,
        reason: 'empty',
        idempotencyKey: 'k3'
      })
    ).toThrow();

    // Canonical hash is deterministic regardless of key order
    expect(canonicalJsonHash({ b: 2, a: { y: 1, x: 0 } })).toBe(
      canonicalJsonHash({ a: { x: 0, y: 1 }, b: 2 })
    );
  });
});

describe('Phase 2A MCP routes gating and JSON-RPC dispatch', () => {
  const buildTestApp = async (writeEnabled: boolean, scopes: readonly string[]) => {
    const app = Fastify({ logger: false });
    const verifier: AdminMcpAuthVerifier = {
      verifyCurrentAuthorization: vi.fn(async () => ({
        principalId,
        clientId: 'codex-client',
        principalActive: true as const,
        isSuperAdmin: true as const,
        clientAuthorized: true as const,
        scopes,
        expiresAt: '2099-01-01T00:00:00Z'
      }))
    };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('admin.mcp_read_regions')) {
        return {
          rows: [
            {
              data: [
                {
                  regionId: campaignId,
                  code: 'tw-general',
                  nameZhTw: '台灣地區',
                  nameEn: 'Taiwan Region',
                  timezone: 'Asia/Taipei'
                }
              ]
            }
          ],
          rowCount: 1
        };
      }
      if (sql.includes('admin.mcp_op_prepare')) {
        return {
          rows: [
            {
              data: {
                operationId,
                operationType: 'guidance_create',
                status: 'pending_approval',
                targetType: 'practice_guidance_campaign',
                targetId: null,
                expectedRevision: null,
                payloadHash: 'a'.repeat(64),
                preview: { action: 'create_guidance_campaign' },
                reason: 'test',
                expiresAt: '2099-01-01T00:00:00Z'
              }
            }
          ],
          rowCount: 1
        };
      }
      return { rows: [{ data: [] }], rowCount: 1 };
    });
    const pool = {
      connect: vi.fn(async () => ({ query, release: vi.fn() }))
    } as unknown as Pool;

    await app.register(adminMcpRoutes, {
      pool,
      verifier,
      allowedOrigins: [origin],
      enabledTools: ['venues_list'],
      writeEnabled,
      resourceMetadata: {
        resource: `${origin}/mcp/admin`,
        authorizationServers: ['https://identity.example.test']
      }
    });
    return { app, query };
  };

  it('keeps Phase 2 write scopes and tools hidden when writeEnabled=false', async () => {
    const { app } = await buildTestApp(false, adminMcpAllScopes);
    try {
      const meta = await app.inject('/.well-known/oauth-protected-resource/mcp/admin');
      expect(meta.json().scopes_supported).toEqual([...adminMcpReadScopes]);

      const listed = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }
      });
      const names = (listed.json().result.tools as { name: string }[]).map((t) => t.name);
      expect(names).toEqual(['admin_get_capabilities', 'venues_list']);
    } finally {
      await app.close();
    }
  });

  it('advertises and dispatches Phase 2A tools gated by write scopes when writeEnabled=true', async () => {
    const { app } = await buildTestApp(true, [...adminMcpReadScopes, 'admin:guidance:manage']);
    try {
      const meta = await app.inject('/.well-known/oauth-protected-resource/mcp/admin');
      expect(meta.json().scopes_supported).toEqual([...adminMcpAllScopes]);

      const listed = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }
      });
      const names = (listed.json().result.tools as { name: string }[]).map((t) => t.name);
      expect(names).toContain('regions_list');
      expect(names).toContain('operations_get');
      expect(names).toContain('operations_commit');
      expect(names).toContain('guidance_prepare_create');

      const prep = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'guidance_prepare_create',
            arguments: {
              title: '測試指引',
              from: '2027-04-01',
              until: '2027-04-05',
              timezone: 'Asia/Taipei',
              reason: 'test',
              idempotencyKey: 'k-route-1'
            }
          }
        }
      });
      expect(prep.statusCode).toBe(200);
      expect(prep.json().result.isError).toBe(false);
      expect(prep.json().result.structuredContent.data.approvalUrl).toBe(
        `${origin}/admin/mcp-operations?op=${operationId}`
      );
    } finally {
      await app.close();
    }
  });

  it('denies guidance_prepare_create with 403 when token lacks admin:guidance:manage scope', async () => {
    const { app } = await buildTestApp(true, [...adminMcpReadScopes]);
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'guidance_prepare_create',
            arguments: {
              title: '測試指引',
              from: '2027-04-01',
              until: '2027-04-05',
              timezone: 'Asia/Taipei',
              reason: 'test',
              idempotencyKey: 'k-denied-1'
            }
          }
        }
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ ok: false, error: { code: 'permission_denied' } });
    } finally {
      await app.close();
    }
  });
});

describe('Web Admin /admin/mcp-operations approval routes and XSS safety', () => {
  it('renders page using textContent without innerHTML', () => {
    const html = renderAdminMcpOperationsPage('zh_TW', true);
    expect(html).toContain('MCP 操作核准');
    expect(html).not.toContain('innerHTML');
  });

  it('enforces session, super_admin, Origin, and CSRF on approval routes', async () => {
    const app = Fastify({ logger: false, genReqId: () => randomUUID() });
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('admin.is_super_admin()')) {
        return { rows: [{ allowed: true }], rowCount: 1 };
      }
      if (sql.includes('admin.mcp_op_decide_for_web')) {
        return {
          rows: [{ data: { status: 'approved', operation: { operationId, status: 'approved' } } }],
          rowCount: 1
        };
      }
      return { rows: [{ data: { items: [] } }], rowCount: 1 };
    });
    const pool = {
      connect: vi.fn(async () => ({ query, release: vi.fn() }))
    } as unknown as Pool;

    registerAdminMcpOperationsRoutes(app, {
      pool,
      adminOrigin: origin,
      sessionFor: (req) =>
        req.headers['x-test-session'] ? 'session-token-0123456789abcdef012345' : null,
      validCsrf: (req) => req.headers['x-csrf-token'] === 'valid-csrf',
      principalFor: async (req) => (req.headers['x-test-session'] ? principalId : null)
    });

    try {
      // Unauthenticated GET redirects to login
      const unauth = await app.inject('/admin/mcp-operations');
      expect(unauth.statusCode).toBe(302);
      expect(unauth.headers.location).toBe('/admin/auth/login');

      // Authenticated super_admin GET succeeds with strict CSP and no-store
      const page = await app.inject({
        url: '/admin/mcp-operations',
        headers: { 'x-test-session': '1' }
      });
      expect(page.statusCode).toBe(200);
      expect(page.headers['cache-control']).toBe('no-store');
      expect(page.headers['content-security-policy']).toBeDefined();

      // POST decision without valid Origin or CSRF rejected 403
      const badOrigin = await app.inject({
        method: 'POST',
        url: `/admin/api/mcp-operations/${operationId}/decision`,
        headers: {
          'x-test-session': '1',
          'x-csrf-token': 'valid-csrf',
          origin: 'https://evil.example.test',
          'content-type': 'application/json'
        },
        payload: { decision: 'approve' }
      });
      expect(badOrigin.statusCode).toBe(403);

      // Valid POST decision succeeds
      const okDecision = await app.inject({
        method: 'POST',
        url: `/admin/api/mcp-operations/${operationId}/decision`,
        headers: {
          'x-test-session': '1',
          'x-csrf-token': 'valid-csrf',
          origin,
          'content-type': 'application/json'
        },
        payload: { decision: 'approve', note: '核對完成' }
      });
      expect(okDecision.statusCode).toBe(200);
      expect(okDecision.json()).toMatchObject({ status: 'approved' });
    } finally {
      await app.close();
    }
  });
});
