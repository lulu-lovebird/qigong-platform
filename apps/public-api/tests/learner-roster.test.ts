import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import {
  parseLearnerRosterCsv,
  resolveRosterDefaultCountryCode
} from '../src/learner-roster-csv.js';
import { registerAdminRosterRoutes } from '../src/admin-roster-routes.js';
import { renderApplicationPage } from '../src/application-page.js';
import { registerTelegramOnboarding } from '../src/telegram-onboarding.js';
import { registerWhatsAppOnboarding } from '../src/whatsapp-onboarding.js';

describe('learner roster CSV parsing & phone normalization', () => {
  it('parses Chinese and English headers and normalizes local phone numbers by region', () => {
    const csv = [
      '\uFEFF姓名,電話,Email,班別',
      '王小明,0912-345-678,Ming@Example.com,大雁初級班',
      '陳大文,912345678,david@example.com,"和氣舒壓法, 週六班"',
      '林美華,+8860987654321,meihua@example.com,回春初級班'
    ].join('\r\n');

    const countryCode = resolveRosterDefaultCountryCode('tw-general');
    expect(countryCode).toBe('+886');

    const result = parseLearnerRosterCsv(csv, countryCode);
    expect(result.totalRows).toBe(3);
    expect(result.errors).toEqual([]);
    expect(result.entries).toEqual([
      {
        name: '王小明',
        phone: '+886912345678',
        email: 'ming@example.com',
        className: '大雁初級班'
      },
      {
        name: '陳大文',
        phone: '+886912345678',
        email: 'david@example.com',
        className: '和氣舒壓法, 週六班'
      },
      {
        name: '林美華',
        phone: '+886987654321',
        email: 'meihua@example.com',
        className: '回春初級班'
      }
    ]);
  });

  it('normalizes HK, MY, and SG local phone numbers according to selected region', () => {
    expect(
      parseLearnerRosterCsv(
        'name,phone,email,class\nChan,9123 4567,chan@example.com,HK Class',
        resolveRosterDefaultCountryCode('hk-general')
      ).entries[0]?.phone
    ).toBe('+85291234567');

    expect(
      parseLearnerRosterCsv(
        'name,phone,email,class\nTan,012-3456789,tan@example.com,MY Class',
        resolveRosterDefaultCountryCode('my-general')
      ).entries[0]?.phone
    ).toBe('+60123456789');

    expect(
      parseLearnerRosterCsv(
        'name,phone,email,class\nLim,81234567,lim@example.com,SG Class',
        resolveRosterDefaultCountryCode('sg-general')
      ).entries[0]?.phone
    ).toBe('+6581234567');
  });

  it('reports row-level validation errors and deduplicates identical identity rows', () => {
    const csv = [
      'name,phone,email,class',
      'Valid Learner,0912345678,valid@example.com,Class A',
      'Valid Learner,+886912345678,VALID@example.com,Class B',
      ',0912345678,missingname@example.com,Class A',
      'Bad Phone,123,badphone@example.com,Class A',
      'Bad Email,0912345678,not-an-email,Class A',
      'Missing Class,0912345678,noclass@example.com,'
    ].join('\n');

    const result = parseLearnerRosterCsv(csv, '+886');
    expect(result.entries).toEqual([
      {
        name: 'Valid Learner',
        phone: '+886912345678',
        email: 'valid@example.com',
        className: 'Class B'
      }
    ]);
    expect(result.errors).toEqual([
      { row: 4, reason: 'invalid_name' },
      { row: 5, reason: 'invalid_phone' },
      { row: 6, reason: 'invalid_email' },
      { row: 7, reason: 'invalid_class' }
    ]);
  });

  it('rejects CSVs missing required headers', () => {
    const result = parseLearnerRosterCsv('name,phone,email\nA,0912345678,a@example.com', '+886');
    expect(result.entries).toEqual([]);
    expect(result.errors).toEqual([{ row: 1, reason: 'missing_required_headers' }]);
  });

  it('allows omitting phone OR email when the other is valid, and rejects when both are empty', () => {
    const csv = [
      'name,phone,email,class',
      'Email Only,,emailonly@example.com,Class A',
      'Phone Only,0912345678,,Class B',
      'Both Missing,,,Class C'
    ].join('\n');

    const result = parseLearnerRosterCsv(csv, '+886');
    expect(result.entries).toEqual([
      { name: 'Email Only', phone: null, email: 'emailonly@example.com', className: 'Class A' },
      { name: 'Phone Only', phone: '+886912345678', email: null, className: 'Class B' }
    ]);
    expect(result.errors).toEqual([{ row: 4, reason: 'missing_phone_and_email' }]);
  });
});

describe('admin learner roster routes', () => {
  const createApp = (
    queries: Array<{ rows: Array<{ data: unknown }> }>,
    principal = '00000000-0000-4000-8000-000000000002'
  ) => {
    const executed: Array<{ sql: string; values: unknown[] }> = [];
    const client = {
      query: vi.fn(async (sql: string, values: unknown[] = []) => {
        if (
          sql.startsWith('BEGIN') ||
          sql.startsWith('SET LOCAL') ||
          sql.includes('set_config(') ||
          sql === 'COMMIT' ||
          sql === 'ROLLBACK'
        ) {
          return { rows: [] };
        }
        executed.push({ sql, values });
        return queries.shift() ?? { rows: [{ data: {} }] };
      }),
      release: vi.fn()
    };
    const pool = {
      connect: vi.fn(async () => client)
    };
    const app = Fastify({ genReqId: () => '00000000-0000-4000-8000-000000000001' });
    registerAdminRosterRoutes(
      app,
      pool as never,
      async () => principal,
      (req) => req.headers['x-csrf-token'] === 'valid-csrf'
    );
    return { app, executed };
  };

  it('normalizes regional admin CSV phone numbers using their region default country code', async () => {
    const { app, executed } = createApp([
      {
        rows: [
          {
            data: {
              canImportRoster: true,
              hasGlobalScope: false,
              regions: [{ code: 'my-general', nameZhTw: '馬來西亞', nameEn: 'Malaysia' }],
              canManageAdmins: false
            }
          }
        ]
      },
      {
        rows: [
          {
            data: {
              batchId: 'batch-1',
              importedCount: 1,
              regionCode: 'my-general'
            }
          }
        ]
      }
    ]);

    const res = await app.inject({
      method: 'POST',
      url: '/admin/api/learner-roster/import',
      headers: { 'x-csrf-token': 'valid-csrf' },
      payload: {
        csvText: 'name,phone,email,class\nTan,0123456789,tan@example.com,MY Beginner'
      }
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      batchId: 'batch-1',
      importedCount: 1,
      totalRows: 1,
      regionCode: 'my-general',
      errors: []
    });
    expect(executed[1]?.values[0]).toBe('my-general');
    expect(JSON.parse(String(executed[1]?.values[1]))).toEqual([
      {
        name: 'Tan',
        phone: '+60123456789',
        email: 'tan@example.com',
        className: 'MY Beginner'
      }
    ]);
  });

  it('rejects unauthenticated or missing-CSRF requests and forbidden roles', async () => {
    const { app } = createApp([
      {
        rows: [
          {
            data: {
              canImportRoster: false,
              hasGlobalScope: false,
              regions: [],
              canManageAdmins: false
            }
          }
        ]
      }
    ]);

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/admin/api/learner-roster/import',
      payload: { csvText: 'name,phone,email,class\nA,0912345678,a@example.com,C' }
    });
    expect(noCsrf.statusCode).toBe(403);

    const pageRes = await app.inject({
      method: 'GET',
      url: '/admin/learner-roster'
    });
    expect(pageRes.statusCode).toBe(403);
  });
});

describe('onboarding apply auto-approval response', () => {
  it('returns approved status from Telegram and WhatsApp apply endpoints when roster matches', async () => {
    const makePool = (returnedStatus: string) => ({
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql: string) => {
          if (
            sql.startsWith('BEGIN') ||
            sql.startsWith('SET LOCAL') ||
            sql.includes('set_config(') ||
            sql === 'COMMIT' ||
            sql === 'ROLLBACK'
          ) {
            return { rows: [] };
          }
          return { rows: [{ status: returnedStatus }] };
        }),
        release: vi.fn()
      }))
    });

    const tgApp = Fastify({ genReqId: () => '00000000-0000-4000-8000-000000000001' });
    registerTelegramOnboarding(
      tgApp,
      makePool('approved') as never,
      {
        botToken: '123456:ABC',
        webhookSecret: 'secret',
        sendMessage: vi.fn(),
        webAppBaseUrl: 'https://checkin.baiyinqigong.org'
      } as never
    );

    const tgRes = await tgApp.inject({
      method: 'POST',
      url: '/telegram/onboarding/apply',
      headers: {
        origin: 'https://checkin.baiyinqigong.org',
        'content-type': 'application/json'
      },
      payload: {
        token: 'A'.repeat(43),
        name: '王小明',
        email: 'ming@example.com',
        phone: '+886912345678',
        region: 'tw-general',
        telegramReviewNoticeVersion: 'telegram-learner-review-v1'
      }
    });
    expect(tgRes.statusCode).toBe(200);
    expect(tgRes.json()).toEqual({ status: 'approved' });

    const waApp = Fastify({ genReqId: () => '00000000-0000-4000-8000-000000000001' });
    registerWhatsAppOnboarding(
      waApp,
      makePool('pending') as never,
      {
        publicOrigin: 'https://checkin.baiyinqigong.org',
        verifyToken: 'v',
        appSecret: 's',
        sendText: vi.fn()
      } as never
    );

    const waRes = await waApp.inject({
      method: 'POST',
      url: '/whatsapp/onboarding/apply',
      headers: {
        origin: 'https://checkin.baiyinqigong.org',
        'content-type': 'application/json'
      },
      payload: {
        token: 'B'.repeat(43),
        name: '未在名單',
        email: 'other@example.com',
        phone: '+886912345679',
        region: 'tw-general',
        locale: 'zh_TW',
        notificationConsent: true,
        telegramReviewNoticeVersion: 'telegram-learner-review-v1'
      }
    });
    expect(waRes.statusCode).toBe(200);
    expect(waRes.json()).toEqual({ status: 'pending' });
  });

  it('includes applicationApproved handling in rendered application page', () => {
    const html = renderApplicationPage({ platform: 'telegram', locale: 'zh_TW' });
    expect(html).toContain('applicationApproved');
    expect(html).toContain("result.status === 'approved'");
  });
});
