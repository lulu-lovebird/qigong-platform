/**
 * Unit tests for Phase 2C Admin MCP controlled writes:
 *   1. Quick Feeling Tags (feeling_tags_list, feeling_tags_prepare_save)
 *   2. Practice Venues (venues_get, venues_prepare_create, venues_prepare_update)
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { adminMcpReadScopes } from '../src/admin-mcp-contract.js';
import type { AdminMcpAuthVerifier } from '../src/admin-mcp-dispatch.js';
import { adminMcpRoutes } from '../src/admin-mcp-routes.js';
import {
  getAdminMcpPhase2ToolCatalog,
  parseAdminMcpPhase2Call
} from '../src/admin-mcp-write-contract.js';

const principalId = '10000000-0000-4000-8000-000000000001';
const regionId = '20000000-0000-4000-8000-000000000001';
const otherRegionId = '20000000-0000-4000-8000-000000000002';
const venueId = '20000000-0000-4000-8000-000000000010';
const tagId1 = '20000000-0000-4000-8000-000000000101';
const tagId2 = '20000000-0000-4000-8000-000000000102';
const operationId = '30000000-0000-4000-8000-000000000001';
const origin = 'https://checkin.baiyinqigong.org';

describe('Phase 2C feeling tags and venue contracts', () => {
  it('exposes Phase 2C tools with valid JSON Schema and enforces strict validation', () => {
    const catalog = getAdminMcpPhase2ToolCatalog();
    const names = catalog.map((t) => t.name);
    expect(names).toContain('feeling_tags_list');
    expect(names).toContain('feeling_tags_prepare_save');
    expect(names).toContain('venues_get');
    expect(names).toContain('venues_prepare_create');
    expect(names).toContain('venues_prepare_update');

    // Valid venue create
    const parsedCreate = parseAdminMcpPhase2Call('venues_prepare_create', {
      regionId,
      code: 'tw-taipei-daan',
      nameZhTw: '大安森林公園團練場',
      nameEn: 'Daan Forest Park',
      latitude: 25.0296,
      longitude: 121.5356,
      radiusMeters: 120,
      timezone: 'Asia/Taipei',
      activeTimeRules: { day_of_week: [0, 6], start_time: '06:30', end_time: '09:00' },
      reason: '新增台北週末團練場',
      idempotencyKey: 'venue-create-1'
    });
    expect(parsedCreate.arguments).toMatchObject({
      code: 'tw-taipei-daan',
      address: '',
      isActive: true
    });

    // Rejects immutable code in venues_prepare_update (.strict() schema)
    expect(() =>
      parseAdminMcpPhase2Call('venues_prepare_update', {
        venueId,
        expectedRevision: 1,
        code: 'cannot-rename-code',
        nameZhTw: 'Renamed',
        reason: 'illegal rename',
        idempotencyKey: 'venue-upd-illegal'
      })
    ).toThrow();

    // Rejects invalid venue code format, empty update, or inverted activeTimeRules
    expect(() =>
      parseAdminMcpPhase2Call('venues_prepare_create', {
        regionId,
        code: 'INVALID_CODE',
        nameZhTw: '場地',
        latitude: 25,
        longitude: 121,
        radiusMeters: 50,
        timezone: 'Asia/Taipei',
        activeTimeRules: { day_of_week: [0], start_time: '09:00', end_time: '06:00' },
        reason: 'bad',
        idempotencyKey: 'bad-1'
      })
    ).toThrow();

    expect(() =>
      parseAdminMcpPhase2Call('venues_prepare_update', {
        venueId,
        expectedRevision: 1,
        reason: 'empty patch',
        idempotencyKey: 'bad-empty'
      })
    ).toThrow();

    // Rejects >30 feeling tags
    const tooManyTags = Array.from({ length: 31 }, (_, i) => ({
      nameZhTw: `標籤${i}`,
      nameEn: `Tag ${i}`,
      active: true
    }));
    expect(() =>
      parseAdminMcpPhase2Call('feeling_tags_prepare_save', {
        expectedRevision: 1,
        tags: tooManyTags,
        reason: 'too many',
        idempotencyKey: 'tags-31'
      })
    ).toThrow();
  });
});

describe('Phase 2C MCP route guards for feeling tags and venues', () => {
  const buildApp = async (
    scopes: readonly string[],
    queryImpl: (sql: string) => Promise<{ rows: unknown[]; rowCount: number }>
  ) => {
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
    const pool = {
      connect: vi.fn(async () => ({ query: vi.fn(queryImpl), release: vi.fn() }))
    } as unknown as Pool;
    await app.register(adminMcpRoutes, {
      pool,
      verifier,
      allowedOrigins: [origin],
      writeEnabled: true,
      publicOrigin: origin
    });
    return app;
  };

  it('rejects feeling tag deletion and cross-tag duplicate labels before preparing an operation', async () => {
    const app = await buildApp([...adminMcpReadScopes, 'admin:tags:manage'], async (sql) => {
      if (sql.includes('admin.mcp_read_feeling_tags')) {
        return {
          rows: [
            {
              data: {
                version: 3,
                tags: [
                  {
                    id: tagId1,
                    nameZhTw: '神清氣爽',
                    nameEn: 'Refreshed',
                    nameZhCn: '神清气爽',
                    sortOrder: 1,
                    active: true
                  },
                  {
                    id: tagId2,
                    nameZhTw: '微微出汗',
                    nameEn: 'Light sweat',
                    nameZhCn: null,
                    sortOrder: 2,
                    active: true
                  }
                ]
              }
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
                operationType: 'feeling_tags_save',
                status: 'pending_approval',
                preview: { action: 'save_feeling_tags' }
              }
            }
          ],
          rowCount: 1
        };
      }
      return { rows: [{ data: [] }], rowCount: 1 };
    });

    try {
      // Omitting tagId2 (attempting deletion) must fail with invalid_request
      const deleteAttempt = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'feeling_tags_prepare_save',
            arguments: {
              expectedRevision: 3,
              tags: [{ id: tagId1, nameZhTw: '神清氣爽', nameEn: 'Refreshed', active: true }],
              reason: 'try delete',
              idempotencyKey: 'tag-del-1'
            }
          }
        }
      });
      const delRpc = deleteAttempt.json<{
        result: { isError: boolean; content: Array<{ text: string }> };
      }>();
      expect(delRpc.result.isError).toBe(true);
      expect(JSON.parse(delRpc.result.content[0]!.text)).toMatchObject({
        error: 'invalid_request'
      });

      // Cross-tag duplicate label (case-insensitive) must fail with invalid_request
      const dupAttempt = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'feeling_tags_prepare_save',
            arguments: {
              expectedRevision: 3,
              tags: [
                { id: tagId1, nameZhTw: '神清氣爽', nameEn: 'Refreshed', active: true },
                { id: tagId2, nameZhTw: '微微出汗', nameEn: 'refreshed', active: true }
              ],
              reason: 'duplicate en',
              idempotencyKey: 'tag-dup-1'
            }
          }
        }
      });
      const dupRpc = dupAttempt.json<{
        result: { isError: boolean; content: Array<{ text: string }> };
      }>();
      expect(dupRpc.result.isError).toBe(true);
      expect(JSON.parse(dupRpc.result.content[0]!.text)).toMatchObject({
        error: 'invalid_request'
      });

      // Soft-disabling tagId2 + adding a new tag succeeds
      const okPrep = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'feeling_tags_prepare_save',
            arguments: {
              expectedRevision: 3,
              tags: [
                { id: tagId1, nameZhTw: '神清氣爽', nameEn: 'Refreshed', active: true },
                { id: tagId2, nameZhTw: '微微出汗', nameEn: 'Light sweat', active: false },
                { nameZhTw: '身心放鬆', nameEn: 'Relaxed', nameZhCn: '身心放松', active: true }
              ],
              reason: '停用舊標籤並新增放鬆標籤',
              idempotencyKey: 'tag-ok-1'
            }
          }
        }
      });
      expect(okPrep.statusCode).toBe(200);
      expect(okPrep.json().result.isError).toBe(false);
      expect(okPrep.json().result.structuredContent.data.operationId).toBe(operationId);
    } finally {
      await app.close();
    }
  });

  it('rejects changing regionId or timezone when venue already has attendance records', async () => {
    const app = await buildApp([...adminMcpReadScopes, 'admin:venues:manage'], async (sql) => {
      if (sql.includes('admin.mcp_read_venue')) {
        return {
          rows: [
            {
              data: {
                venueId,
                regionId,
                regionCode: 'tw-general',
                code: 'tw-taipei-daan',
                nameZhTw: '大安公園',
                nameEn: 'Daan Park',
                address: '台北市',
                latitude: 25.03,
                longitude: 121.53,
                radiusMeters: 100,
                timezone: 'Asia/Taipei',
                activeTimeRules: { day_of_week: [0, 6], start_time: '06:30', end_time: '09:00' },
                isActive: true,
                version: 2,
                hasAttendance: true,
                createdAt: '2026-01-01T00:00:00Z',
                updatedAt: '2026-01-01T00:00:00Z'
              }
            }
          ],
          rowCount: 1
        };
      }
      return { rows: [{ data: [] }], rowCount: 1 };
    });

    try {
      const frozenTz = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'venues_prepare_update',
            arguments: {
              venueId,
              expectedRevision: 2,
              timezone: 'Asia/Singapore',
              reason: 'change tz after attendance',
              idempotencyKey: 'venue-frozen-tz'
            }
          }
        }
      });
      const tzRpc = frozenTz.json<{
        result: { isError: boolean; content: Array<{ text: string }> };
      }>();
      expect(tzRpc.result.isError).toBe(true);
      expect(JSON.parse(tzRpc.result.content[0]!.text)).toMatchObject({
        error: 'version_conflict'
      });

      const frozenRegion = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'venues_prepare_update',
            arguments: {
              venueId,
              expectedRevision: 2,
              regionId: otherRegionId,
              reason: 'change region after attendance',
              idempotencyKey: 'venue-frozen-reg'
            }
          }
        }
      });
      const regRpc = frozenRegion.json<{
        result: { isError: boolean; content: Array<{ text: string }> };
      }>();
      expect(regRpc.result.isError).toBe(true);
      expect(JSON.parse(regRpc.result.content[0]!.text)).toMatchObject({
        error: 'version_conflict'
      });
    } finally {
      await app.close();
    }
  });
});
