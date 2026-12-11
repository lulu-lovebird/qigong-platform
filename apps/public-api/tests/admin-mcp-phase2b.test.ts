/**
 * Unit tests for Phase 2B Admin MCP invitations (LINE/Telegram/WhatsApp):
 * AES-256-GCM AAD-bound invite reveal crypto, contract validation, fail-closed transport/key checks,
 * zero raw-token leakage to MCP, and Web Admin one-time reveal route.
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import { randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { adminMcpReadScopes } from '../src/admin-mcp-contract.js';
import type { AdminMcpAuthVerifier } from '../src/admin-mcp-dispatch.js';
import {
  buildInviteRevealUrls,
  decryptInviteRevealPayload,
  encryptInviteRevealPayload,
  generateInviteRawToken,
  parseAdminMcpInviteRevealKey
} from '../src/admin-mcp-invite-reveal.js';
import { renderAdminMcpOperationsPage } from '../src/admin-mcp-operations-page.js';
import { registerAdminMcpOperationsRoutes } from '../src/admin-mcp-operations-routes.js';
import { adminMcpRoutes } from '../src/admin-mcp-routes.js';
import {
  getAdminMcpPhase2ToolCatalog,
  parseAdminMcpPhase2Call
} from '../src/admin-mcp-write-contract.js';

const principalId = '10000000-0000-4000-8000-000000000001';
const otherPrincipalId = '10000000-0000-4000-8000-000000000002';
const regionId = '20000000-0000-4000-8000-000000000001';
const inviteId = '20000000-0000-4000-8000-000000000002';
const operationId = '30000000-0000-4000-8000-000000000001';
const origin = 'https://checkin.baiyinqigong.org';

describe('Phase 2B invite reveal AES-256-GCM crypto and URL builders', () => {
  it('parses 32-byte hex or base64 keys and fails closed on malformed keys', () => {
    const raw = randomBytes(32);
    expect(parseAdminMcpInviteRevealKey(undefined)).toBeNull();
    expect(parseAdminMcpInviteRevealKey('   ')).toBeNull();
    expect(parseAdminMcpInviteRevealKey(raw.toString('hex'))?.equals(raw)).toBe(true);
    expect(parseAdminMcpInviteRevealKey(raw.toString('base64'))?.equals(raw)).toBe(true);
    expect(parseAdminMcpInviteRevealKey(raw.toString('base64url'))?.equals(raw)).toBe(true);

    expect(() => parseAdminMcpInviteRevealKey('too-short')).toThrow();
    expect(() => parseAdminMcpInviteRevealKey('a'.repeat(62))).toThrow();
    expect(() => parseAdminMcpInviteRevealKey('not valid key!!')).toThrow();
  });

  it('encrypts/decrypts invite URLs bound to (operationId, principalId) AAD and rejects tampering', () => {
    const key = randomBytes(32);
    const token = generateInviteRawToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const urls = buildInviteRevealUrls({
      channel: 'whatsapp',
      rawToken: token,
      publicOrigin: origin,
      inviteTransports: { whatsapp: '886912345678' }
    });
    expect(urls).toEqual({
      channel: 'whatsapp',
      inviteUrl: `${origin}/whatsapp/join#${token}`,
      transportUrl: `https://wa.me/886912345678?text=${encodeURIComponent('join inv_' + token)}`
    });

    const ciphertext = encryptInviteRevealPayload(key, { operationId, principalId }, urls!);
    expect(ciphertext).not.toContain(token);
    expect(decryptInviteRevealPayload(key, { operationId, principalId }, ciphertext)).toEqual(urls);

    // AAD mismatch (different principal or operationId) must fail authentication
    expect(() =>
      decryptInviteRevealPayload(key, { operationId, principalId: otherPrincipalId }, ciphertext)
    ).toThrow();
    expect(() =>
      decryptInviteRevealPayload(key, { operationId: randomUUID(), principalId }, ciphertext)
    ).toThrow();

    // Wrong key must fail
    expect(() =>
      decryptInviteRevealPayload(randomBytes(32), { operationId, principalId }, ciphertext)
    ).toThrow();
  });

  it('builds LINE and Telegram URLs and fails closed when transport is unconfigured', () => {
    const token = generateInviteRawToken();
    expect(
      buildInviteRevealUrls({
        channel: 'line',
        rawToken: token,
        publicOrigin: origin,
        lineLiffId: '2009000000-AbCd1234'
      })
    ).toEqual({
      channel: 'line',
      inviteUrl: `https://liff.line.me/2009000000-AbCd1234/invite#${token}`,
      transportUrl: null
    });
    expect(
      buildInviteRevealUrls({
        channel: 'line',
        rawToken: token,
        publicOrigin: origin
      })
    ).toBeNull();
    expect(
      buildInviteRevealUrls({
        channel: 'telegram',
        rawToken: token,
        publicOrigin: origin,
        inviteTransports: { telegram: 'baiyin_checkin_bot' }
      })
    ).toEqual({
      channel: 'telegram',
      inviteUrl: `${origin}/telegram/join#${token}`,
      transportUrl: `https://t.me/baiyin_checkin_bot?start=inv_${token}`
    });
    expect(
      buildInviteRevealUrls({
        channel: 'telegram',
        rawToken: token,
        publicOrigin: origin,
        inviteTransports: {}
      })
    ).toBeNull();
  });
});

describe('Phase 2B MCP invite contracts and fail-closed route behavior', () => {
  it('exposes Phase 2B tools with valid JSON Schema and strict input validation', () => {
    const catalog = getAdminMcpPhase2ToolCatalog();
    const names = catalog.map((t) => t.name);
    expect(names).toContain('invites_get_state');
    expect(names).toContain('invites_prepare_create');
    expect(names).toContain('invites_prepare_revoke');

    expect(
      parseAdminMcpPhase2Call('invites_prepare_create', {
        channel: 'whatsapp',
        label: '新馬班試辦',
        regionId,
        maxUses: 50,
        reason: '開放新馬學員加入',
        idempotencyKey: 'inv-prep-1'
      }).arguments
    ).toMatchObject({ channel: 'whatsapp', days: 7, maxUses: 50 });

    expect(() =>
      parseAdminMcpPhase2Call('invites_prepare_create', {
        channel: 'whatsapp',
        label: 'invalid days',
        regionId,
        days: 31,
        maxUses: 10,
        reason: 'too long',
        idempotencyKey: 'inv-prep-2'
      })
    ).toThrow();
  });

  it('fails closed on invites_prepare_create when inviteRevealKey or channel transport is missing', async () => {
    const app = Fastify({ logger: false });
    const verifier: AdminMcpAuthVerifier = {
      verifyCurrentAuthorization: vi.fn(async () => ({
        principalId,
        clientId: 'codex-client',
        principalActive: true as const,
        isSuperAdmin: true as const,
        clientAuthorized: true as const,
        scopes: [...adminMcpReadScopes, 'admin:invites:manage'],
        expiresAt: '2099-01-01T00:00:00Z'
      }))
    };
    const query = vi.fn(async () => ({ rows: [{ data: [] }], rowCount: 1 }));
    const pool = {
      connect: vi.fn(async () => ({ query, release: vi.fn() }))
    } as unknown as Pool;

    await app.register(adminMcpRoutes, {
      pool,
      verifier,
      allowedOrigins: [origin],
      writeEnabled: true
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'invites_prepare_create',
            arguments: {
              channel: 'whatsapp',
              label: 'Blocked without key',
              regionId,
              days: 7,
              maxUses: 10,
              reason: 'test fail closed',
              idempotencyKey: 'inv-blocked-1'
            }
          }
        }
      });
      const rpc = res.json<{
        result: { isError: boolean; content: Array<{ text: string }> };
      }>();
      expect(rpc.result.isError).toBe(true);
      expect(JSON.parse(rpc.result.content[0]!.text)).toMatchObject({
        error: 'tool_unavailable'
      });
    } finally {
      await app.close();
    }
  });

  it('commits invite_create without ever returning the raw token or invite URL to MCP', async () => {
    const key = randomBytes(32);
    const app = Fastify({ logger: false });
    const verifier: AdminMcpAuthVerifier = {
      verifyCurrentAuthorization: vi.fn(async () => ({
        principalId,
        clientId: 'codex-client',
        principalActive: true as const,
        isSuperAdmin: true as const,
        clientAuthorized: true as const,
        scopes: [...adminMcpReadScopes, 'admin:invites:manage'],
        expiresAt: '2099-01-01T00:00:00Z'
      }))
    };
    let capturedRawToken = '';
    let capturedCiphertext = '';
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('admin.mcp_op_get')) {
        return {
          rows: [
            {
              data: {
                operationId,
                operationType: 'invite_create',
                status: 'approved',
                preview: { channel: 'whatsapp', label: 'SG Batch' }
              }
            }
          ],
          rowCount: 1
        };
      }
      if (sql.includes('admin.mcp_op_commit_invite')) {
        capturedRawToken = typeof params?.[3] === 'string' ? params[3] : '';
        capturedCiphertext = typeof params?.[4] === 'string' ? params[4] : '';
        return {
          rows: [
            {
              data: {
                status: 'succeeded',
                operation: {
                  operationId,
                  operationType: 'invite_create',
                  status: 'succeeded',
                  result: {
                    inviteId,
                    channel: 'whatsapp',
                    label: 'SG Batch',
                    regionId,
                    regionCode: 'sg-general',
                    maxUses: 20,
                    revision: 1,
                    revealAvailable: true
                  }
                }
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
      writeEnabled: true,
      publicOrigin: origin,
      inviteRevealKey: key,
      inviteTransports: { whatsapp: '886912345678' }
    });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'operations_commit',
            arguments: { operationId, idempotencyKey: 'commit-inv-1' }
          }
        }
      });
      expect(res.statusCode).toBe(200);
      expect(capturedRawToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(capturedCiphertext.startsWith('v1.')).toBe(true);
      const rawBody = res.body;
      expect(rawBody).not.toContain(capturedRawToken);
      expect(rawBody).not.toContain('/whatsapp/join#');
      expect(rawBody).not.toContain('wa.me');
      expect(res.json().result.structuredContent.data.revealUrl).toBe(
        `${origin}/admin/mcp-operations?op=${operationId}`
      );
    } finally {
      await app.close();
    }
  });
});

describe('Phase 2B Web Admin one-time invite reveal route and UI', () => {
  it('enforces CSRF/Origin/key, decrypts once with no-store headers, and returns 410 on replay/expiry', async () => {
    const key = randomBytes(32);
    const token = generateInviteRawToken();
    const urls = buildInviteRevealUrls({
      channel: 'telegram',
      rawToken: token,
      publicOrigin: origin,
      inviteTransports: { telegram: 'baiyin_checkin_bot' }
    })!;
    const ciphertext = encryptInviteRevealPayload(key, { operationId, principalId }, urls);

    let revealState: 'available' | 'consumed' | 'expired' = 'available';
    const app = Fastify({ logger: false, genReqId: () => randomUUID() });
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('admin.mcp_invite_reveal_for_web')) {
        if (revealState === 'available') {
          revealState = 'consumed';
          return {
            rows: [
              {
                data: {
                  status: 'revealed',
                  operationId,
                  inviteId,
                  channel: 'telegram',
                  ciphertext
                }
              }
            ],
            rowCount: 1
          };
        }
        return {
          rows: [
            {
              data: {
                status: revealState,
                errorCode:
                  revealState === 'consumed' ? 'invite_reveal_consumed' : 'invite_reveal_expired'
              }
            }
          ],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    });
    const pool = {
      connect: vi.fn(async () => ({ query, release: vi.fn() }))
    } as unknown as Pool;

    registerAdminMcpOperationsRoutes(app, {
      pool,
      adminOrigin: origin,
      sessionFor: () => 's'.repeat(43),
      validCsrf: (req) => req.headers['x-csrf-token'] === 'valid-csrf',
      principalFor: async () => principalId,
      inviteRevealKey: key
    });

    try {
      // Missing CSRF rejected
      const badCsrf = await app.inject({
        method: 'POST',
        url: `/admin/api/mcp-operations/${operationId}/reveal-invite`,
        headers: { origin, 'content-type': 'application/json' },
        payload: {}
      });
      expect(badCsrf.statusCode).toBe(403);

      // First reveal succeeds and returns decrypted inviteUrl with no-store headers
      const first = await app.inject({
        method: 'POST',
        url: `/admin/api/mcp-operations/${operationId}/reveal-invite`,
        headers: { origin, 'x-csrf-token': 'valid-csrf', 'content-type': 'application/json' },
        payload: {}
      });
      expect(first.statusCode).toBe(200);
      expect(first.headers['cache-control']).toBe('no-store');
      expect(first.headers['referrer-policy']).toBe('no-referrer');
      expect(first.json()).toEqual({
        operationId,
        inviteId,
        channel: 'telegram',
        inviteUrl: urls.inviteUrl,
        transportUrl: urls.transportUrl
      });

      // Second reveal returns 410 invite_reveal_consumed
      const second = await app.inject({
        method: 'POST',
        url: `/admin/api/mcp-operations/${operationId}/reveal-invite`,
        headers: { origin, 'x-csrf-token': 'valid-csrf', 'content-type': 'application/json' },
        payload: {}
      });
      expect(second.statusCode).toBe(410);
      expect(second.json()).toEqual({ error: 'invite_reveal_consumed' });

      // Expired reveal returns 410 invite_reveal_expired
      revealState = 'expired';
      const expired = await app.inject({
        method: 'POST',
        url: `/admin/api/mcp-operations/${operationId}/reveal-invite`,
        headers: { origin, 'x-csrf-token': 'valid-csrf', 'content-type': 'application/json' },
        payload: {}
      });
      expect(expired.statusCode).toBe(410);
      expect(expired.json()).toEqual({ error: 'invite_reveal_expired' });

      // Page HTML uses textContent and includes reveal UI without innerHTML
      const html = renderAdminMcpOperationsPage('zh_TW', true);
      expect(html).toContain('reveal-invite');
      expect(html).not.toContain('innerHTML');
    } finally {
      await app.close();
    }
  });
});
