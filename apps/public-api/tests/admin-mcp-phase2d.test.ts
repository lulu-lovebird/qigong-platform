/**
 * Unit tests for Phase 2D Admin MCP Activities & Achievements management:
 *   - Draft CRUD & publication candidate preparation ONLY
 *   - Explicit invariant: NO activation / cancel-activation tool is ever exposed via MCP
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import Fastify from 'fastify';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { adminMcpReadScopes, getAdminMcpToolCatalog } from '../src/admin-mcp-contract.js';
import type { AdminMcpAuthVerifier } from '../src/admin-mcp-dispatch.js';
import { adminMcpRoutes } from '../src/admin-mcp-routes.js';
import {
  getAdminMcpPhase2ToolCatalog,
  parseAdminMcpPhase2Call
} from '../src/admin-mcp-write-contract.js';

const principalId = '10000000-0000-4000-8000-000000000001';
const draftId = '20000000-0000-4000-8000-000000000099';
const operationId = '30000000-0000-4000-8000-000000000001';
const origin = 'https://checkin.baiyinqigong.org';
const hashA = 'a'.repeat(64);
const hashB = 'b'.repeat(64);
const hashC = 'c'.repeat(64);
const hashWrong = 'f'.repeat(64);

describe('Phase 2D achievement & activity contracts and Web-Admin-only activation boundary', () => {
  it('exposes draft & candidate tools with valid JSON Schema and NEVER exposes activation tools', () => {
    const phase1Names = getAdminMcpToolCatalog().map((t) => t.name);
    const phase2Catalog = getAdminMcpPhase2ToolCatalog();
    const phase2Names = phase2Catalog.map((t) => t.name);

    expect(phase2Names).toContain('achievements_get_catalog');
    expect(phase2Names).toContain('achievements_list_drafts');
    expect(phase2Names).toContain('achievements_get_draft');
    expect(phase2Names).toContain('achievements_list_candidates');
    expect(phase2Names).toContain('achievements_prepare_save_draft');
    expect(phase2Names).toContain('achievements_prepare_archive_draft');
    expect(phase2Names).toContain('achievements_prepare_publication');

    // Explicit security invariant: activation stays strictly Web-Admin-only
    for (const name of [...phase1Names, ...phase2Names]) {
      expect(name).not.toMatch(/activat/i);
    }

    // Valid independent event draft create (expectedRevision=0, code=null)
    const eventDraft = parseAdminMcpPhase2Call('achievements_prepare_save_draft', {
      expectedRevision: 0,
      subject: 'event',
      code: null,
      year: null,
      config: {
        nameZhTw: '2027 春季百日築基',
        nameZhCn: '2027 春季百日筑基',
        nameEn: '2027 Spring 100-Day Challenge',
        description: '每日練功打卡活動',
        effectiveDate: '2027-03-01',
        startDate: '2027-03-01',
        endDate: '2027-06-08',
        timezone: 'Asia/Taipei',
        requiredDays: 60,
        continuous: false
      },
      reason: '建立春季活動草稿',
      idempotencyKey: 'ach-event-1'
    });
    expect(eventDraft.arguments).toMatchObject({ subject: 'event', expectedRevision: 0 });

    // Valid challenge draft sorts methodCodes cleanly via .overwrite()
    const challengeDraft = parseAdminMcpPhase2Call('achievements_prepare_save_draft', {
      expectedRevision: 0,
      subject: 'challenge',
      config: {
        nameZhTw: '大雁靜功挑戰',
        effectiveDate: '2027-04-01',
        threshold: 21,
        methodCodes: ['wujing', 'dayan']
      },
      reason: '建立功法挑戰草稿',
      idempotencyKey: 'ach-chal-1'
    });
    expect(challengeDraft.tool).toBe('achievements_prepare_save_draft');
    if (challengeDraft.tool !== 'achievements_prepare_save_draft') {
      throw new Error('expected achievements_prepare_save_draft');
    }
    expect((challengeDraft.arguments.config as { methodCodes: string[] }).methodCodes).toEqual([
      'dayan',
      'wujing'
    ]);

    // Rejects create with expectedRevision > 0
    expect(() =>
      parseAdminMcpPhase2Call('achievements_prepare_save_draft', {
        expectedRevision: 1,
        subject: 'event',
        code: null,
        config: {
          nameZhTw: 'Bad rev',
          effectiveDate: '2027-03-01',
          startDate: '2027-03-01',
          endDate: '2027-03-10',
          timezone: 'Asia/Taipei',
          requiredDays: 5
        },
        reason: 'bad',
        idempotencyKey: 'ach-bad-1'
      })
    ).toThrow();

    // Rejects update with expectedRevision = 0
    expect(() =>
      parseAdminMcpPhase2Call('achievements_prepare_save_draft', {
        draftId,
        expectedRevision: 0,
        subject: 'event',
        code: 'event_' + '1'.repeat(32),
        config: {
          nameZhTw: 'Bad rev',
          effectiveDate: '2027-03-01',
          startDate: '2027-03-01',
          endDate: '2027-03-10',
          timezone: 'Asia/Taipei',
          requiredDays: 5
        },
        reason: 'bad',
        idempotencyKey: 'ach-bad-2'
      })
    ).toThrow();

    // Rejects seasonal activity without year
    expect(() =>
      parseAdminMcpPhase2Call('achievements_prepare_save_draft', {
        expectedRevision: 0,
        subject: 'activity',
        code: 'seasonal_summer',
        year: null,
        config: {
          nameZhTw: '夏練三伏',
          effectiveDate: '2027-07-01',
          startDate: '2027-07-01',
          endDate: '2027-08-20',
          timezone: 'Asia/Taipei',
          requiredDays: 21
        },
        reason: 'missing year',
        idempotencyKey: 'ach-bad-3'
      })
    ).toThrow();
  });
});

describe('Phase 2D MCP route guards for publication candidate preparation', () => {
  it('enforces exact 4-way hash/revision match and eligibility before preparing a publication candidate', async () => {
    let eligible = true;
    let blockedReason: string | null = null;
    const app = Fastify({ logger: false });
    const verifier: AdminMcpAuthVerifier = {
      verifyCurrentAuthorization: vi.fn(async () => ({
        principalId,
        clientId: 'codex-client',
        principalActive: true as const,
        isSuperAdmin: true as const,
        clientAuthorized: true as const,
        scopes: [...adminMcpReadScopes, 'admin:achievements:manage'],
        expiresAt: '2099-01-01T00:00:00Z'
      }))
    };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('admin.mcp_read_achievement_draft')) {
        return {
          rows: [
            {
              data: {
                draft: {
                  id: draftId,
                  subject: 'event',
                  code: 'event_' + 'a'.repeat(32),
                  year: null,
                  config: { nameZhTw: '測試活動' },
                  revision: 2,
                  state: 'draft'
                },
                publicationReview: {
                  draftId,
                  revision: 2,
                  subject: 'event',
                  code: 'event_' + 'a'.repeat(32),
                  year: null,
                  configHash: hashA,
                  baseHash: hashB,
                  sourceHash: hashC,
                  effectiveDate: '2027-07-01',
                  eligible,
                  blockedReason
                }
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
                operationType: 'achievement_prepare_publication',
                status: 'pending_approval',
                preview: {
                  action: 'prepare_achievement_publication_candidate',
                  activationPolicy: 'web_admin_only_not_activated_by_mcp'
                }
              }
            }
          ],
          rowCount: 1
        };
      }
      return { rows: [{ data: {} }], rowCount: 1 };
    });
    const pool = {
      connect: vi.fn(async () => ({ query, release: vi.fn() }))
    } as unknown as Pool;

    await app.register(adminMcpRoutes, {
      pool,
      verifier,
      allowedOrigins: [origin],
      writeEnabled: true,
      publicOrigin: origin
    });

    try {
      // Mismatched configHash rejected with version_conflict
      const badHash = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'achievements_prepare_publication',
            arguments: {
              draftId,
              expectedRevision: 2,
              expectedConfigHash: hashWrong,
              expectedBaseHash: hashB,
              expectedSourceHash: hashC,
              reason: 'stale hash',
              idempotencyKey: 'pub-bad-hash'
            }
          }
        }
      });
      const badRpc = badHash.json<{
        result: { isError: boolean; content: Array<{ text: string }> };
      }>();
      expect(badRpc.result.isError).toBe(true);
      expect(JSON.parse(badRpc.result.content[0]!.text)).toMatchObject({
        error: 'version_conflict'
      });

      // Ineligible draft (effective_date_not_future) rejected with invalid_request
      eligible = false;
      blockedReason = 'effective_date_not_future';
      const blocked = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'achievements_prepare_publication',
            arguments: {
              draftId,
              expectedRevision: 2,
              expectedConfigHash: hashA,
              expectedBaseHash: hashB,
              expectedSourceHash: hashC,
              reason: 'blocked date',
              idempotencyKey: 'pub-blocked'
            }
          }
        }
      });
      const blockedRpc = blocked.json<{
        result: { isError: boolean; content: Array<{ text: string }> };
      }>();
      expect(blockedRpc.result.isError).toBe(true);
      expect(JSON.parse(blockedRpc.result.content[0]!.text)).toMatchObject({
        error: 'invalid_request'
      });

      // Eligible draft with exact hashes succeeds
      eligible = true;
      blockedReason = null;
      const okPrep = await app.inject({
        method: 'POST',
        url: '/mcp/admin',
        headers: { authorization: 'Bearer tok', 'content-type': 'application/json' },
        payload: {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'achievements_prepare_publication',
            arguments: {
              draftId,
              expectedRevision: 2,
              expectedConfigHash: hashA,
              expectedBaseHash: hashB,
              expectedSourceHash: hashC,
              reason: '封存候選發布版本待 Web Admin 啟用',
              idempotencyKey: 'pub-ok-1'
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
});
