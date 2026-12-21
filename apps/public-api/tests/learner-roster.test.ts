import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import Fastify from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runMigrations, withRequestContext, type Pool } from '@qigong/database';
import { createIsolatedTestDatabase } from '../../../packages/database/tests/test-database.js';
import {
  parseLearnerRosterCsv,
  resolveRosterDefaultCountryCode
} from '../src/learner-roster-csv.js';
import { registerAdminRosterRoutes } from '../src/admin-roster-routes.js';
import { renderAdminRosterPage } from '../src/admin-roster-page.js';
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

  it('validates an optional region and binds it separately from search and pagination', async () => {
    const { app, executed } = createApp([]);
    expect((await app.inject('/admin/api/learner-roster?region=%20')).statusCode).toBe(400);
    expect(
      (await app.inject('/admin/api/learner-roster?region=my-general&page=2&q=Test')).statusCode
    ).toBe(200);
    expect(executed[0]).toEqual({
      sql: 'SELECT admin.list_learner_roster_region($1, $2, $3) AS data',
      values: [2, 'Test', 'my-general']
    });
    await app.close();
  });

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
              autoApprovedCount: 1,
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
      autoApprovedCount: 1,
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
    expect(html).toContain('請填寫報名課程時使用的姓名');
    expect(renderApplicationPage({ platform: 'line', liffId: 'test', locale: 'zh_TW' })).toContain(
      'aria-describedby="applicationNameHint"'
    );
    expect(renderApplicationPage({ platform: 'whatsapp', locale: 'zh_CN' })).toContain(
      '请填写报名课程时使用的姓名'
    );
    expect(renderApplicationPage({ platform: 'telegram', locale: 'en' })).toContain(
      'Use the name you registered'
    );
    expect(html).toContain("result.status === 'approved'");
  });
});

const rosterPgBase = process.env.TEST_DATABASE_URL;
const rosterPgSuite = rosterPgBase ? describe : describe.skip;
const rosterMigrationsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../migrations'
);

rosterPgSuite('SG/MY/HK roster partial name matching (PostgreSQL)', () => {
  let db: Awaited<ReturnType<typeof createIsolatedTestDatabase>>;
  let runtimePool: Pool;
  let loginRole: string;
  let adminPrincipalId: string;
  let seq = 0;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase(rosterPgBase!);
    const first = await runMigrations(db.pool, rosterMigrationsDir, 'vitest-roster-0094');
    expect(first.applied.at(-1)).toBe('0100_admin_edit_pending_application.sql');
    expect((await runMigrations(db.pool, rosterMigrationsDir)).applied).toEqual([]);

    loginRole = `qigong_roster_${randomUUID().replaceAll('-', '')}`;
    const password = randomBytes(24).toString('hex');
    await db.pool.query(
      `CREATE ROLE ${loginRole} LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${password}'`
    );
    await db.pool.query(`GRANT qigong_api_runtime TO ${loginRole}`);
    const url = new URL(db.databaseUrl);
    url.username = loginRole;
    url.password = password;
    runtimePool = new pg.Pool({ connectionString: url.toString(), max: 5 });

    adminPrincipalId = (
      await db.pool.query<{ id: string }>(
        `INSERT INTO admin.principals (oidc_issuer, oidc_subject, display_name)
         VALUES ('https://roster-test.invalid', 'global-roster-admin', 'Roster Admin')
         RETURNING id`
      )
    ).rows[0]!.id;
    await db.pool.query(
      `INSERT INTO admin.role_grants (principal_id, role_id, scope_type, valid_from, reason)
       SELECT $1, id, 'global', clock_timestamp() - INTERVAL '1 day', 'roster integration test'
       FROM admin.roles WHERE code = 'super_admin'`,
      [adminPrincipalId]
    );
    const globalRegion = (
      await db.pool.query<{ id: string }>(
        `INSERT INTO core.regions (code, region_type, name_zh_tw, name_en)
         VALUES ('global', 'global', '全球', 'Global') RETURNING id`
      )
    ).rows[0]!.id;
    for (const [code, nameZh, nameEn, tz] of [
      ['tw', '台灣', 'Taiwan', 'Asia/Taipei'],
      ['my', '馬來西亞', 'Malaysia', 'Asia/Kuala_Lumpur'],
      ['sg', '新加坡', 'Singapore', 'Asia/Singapore'],
      ['hk', '香港', 'Hong Kong', 'Asia/Hong_Kong'],
      ['other', '其它', 'Other', 'Etc/UTC']
    ]) {
      await db.pool.query(
        `INSERT INTO core.regions (parent_region_id, code, region_type, name_zh_tw, name_en, default_timezone)
         VALUES ($1, $2, 'country', $3, $4, $5)`,
        [globalRegion, code, nameZh, nameEn, tz]
      );
    }
    await db.pool.query(
      `INSERT INTO core.regions (parent_region_id, code, region_type, name_zh_tw, name_en, default_timezone)
       SELECT id, code || '-general', 'operational', name_zh_tw || '地區', name_en || ' Region', default_timezone
       FROM core.regions
       WHERE region_type = 'country' AND code IN ('tw', 'my', 'sg', 'hk', 'other')`
    );
  }, 60_000);

  afterAll(async () => {
    await runtimePool?.end();
    if (loginRole) {
      await db.pool.query(`DROP OWNED BY ${loginRole}`);
      await db.pool.query(`DROP ROLE ${loginRole}`);
    }
    await db?.dispose();
  });

  const submitWithRoster = async (params: {
    rosterRegion: string;
    appRegion: string;
    rosterName: string;
    rosterEmail: string | null;
    rosterPhone: string | null;
    appName: string;
    appEmail: string;
    appPhone: string;
  }) => {
    seq += 1;
    const subject = 'U' + seq.toString(16).padStart(32, '0');
    const token = randomBytes(32).toString('base64url');
    await withRequestContext(
      runtimePool,
      'qigong_api_runtime',
      { requestId: randomUUID(), principalId: adminPrincipalId },
      (client) =>
        client.query('SELECT admin.import_learner_roster($1, $2::jsonb)', [
          params.rosterRegion,
          JSON.stringify([
            {
              name: params.rosterName,
              phone: params.rosterPhone,
              email: params.rosterEmail,
              className: 'SG/MY/HK Class'
            }
          ])
        ])
    );

    const status = await withRequestContext(
      runtimePool,
      'qigong_api_runtime',
      { requestId: randomUUID() },
      async (client) => {
        await client.query('SELECT platform.begin_line_link($1, $2)', [subject, token]);
        const res = await client.query<{ status: string }>(
          'SELECT platform.submit_line_application($1, $2, $3, $4, $5, $6) AS status',
          [subject, token, params.appName, params.appEmail, params.appPhone, params.appRegion]
        );
        return res.rows[0]!.status;
      }
    );

    const person = (
      await db.pool.query<{ preferred_name: string; display_name: string }>(
        `SELECT p.preferred_name, i.display_name
         FROM identity.platform_identities i
         JOIN identity.people p ON p.id = i.person_id
         WHERE i.platform = 'line' AND i.external_subject_id = $1`,
        [subject]
      )
    ).rows[0];

    const appRow = (
      await db.pool.query<{ id: string; status: string; learner_name: string }>(
        `SELECT id, status, learner_name
         FROM identity.onboarding_applications
         WHERE platform = 'line' AND external_subject_id = $1`,
        [subject]
      )
    ).rows[0]!;

    const auditRow = (
      await db.pool.query<{ metadata: { matchMode?: string; phoneMatched?: boolean } }>(
        `SELECT metadata
         FROM audit.events
         WHERE action = 'onboarding.roster_auto_approved' AND target_id = $1`,
        [appRow.id]
      )
    ).rows[0];

    return { status, person, appRow, audit: auditRow?.metadata };
  };

  it('auto-approves SG/MY/HK applications by email + Simplified/Traditional Chinese or English partial name even when phone differs, and adopts roster name', async () => {
    const sgSimplified = await submitWithRoster({
      rosterRegion: 'sg-general',
      appRegion: 'sg-general',
      rosterName: '陳偉明 Tan Wei Ming',
      rosterEmail: 'weiming.tan@example.com',
      rosterPhone: '+6580000001',
      appName: '陈伟明',
      appEmail: 'WeiMing.Tan@Example.COM',
      appPhone: '+6591112222'
    });
    expect(sgSimplified.status).toBe('approved');
    expect(sgSimplified.person).toEqual({
      preferred_name: '陳偉明 Tan Wei Ming',
      display_name: '陳偉明 Tan Wei Ming'
    });
    expect(sgSimplified.appRow.learner_name).toBe('陈伟明');
    expect(sgSimplified.audit).toMatchObject({ matchMode: 'partial_zh', phoneMatched: false });

    const hkReversedEn = await submitWithRoster({
      rosterRegion: 'hk-general',
      appRegion: 'hk-general',
      rosterName: '張美玲 / Mei Ling Cheung',
      rosterEmail: 'meiling.cheung@example.com',
      rosterPhone: null,
      appName: 'Cheung Mei Ling',
      appEmail: 'meiling.cheung@example.com',
      appPhone: '+85291234567'
    });
    expect(hkReversedEn.status).toBe('approved');
    expect(hkReversedEn.person?.preferred_name).toBe('張美玲 / Mei Ling Cheung');
    expect(hkReversedEn.audit).toMatchObject({ matchMode: 'partial_en', phoneMatched: false });

    const mySingleEn = await submitWithRoster({
      rosterRegion: 'my-general',
      appRegion: 'my-general',
      rosterName: 'Mary Lim (林美麗)',
      rosterEmail: 'mary.lim@example.com',
      rosterPhone: '+60123456789',
      appName: 'Mary',
      appEmail: 'mary.lim@example.com',
      appPhone: '+60198887777'
    });
    expect(mySingleEn.status).toBe('approved');
    expect(mySingleEn.person?.preferred_name).toBe('Mary Lim (林美麗)');
    expect(mySingleEn.audit).toMatchObject({ matchMode: 'partial_en', phoneMatched: false });

    const sgJoinedEn = await submitWithRoster({
      rosterRegion: 'sg-general',
      appRegion: 'sg-general',
      rosterName: 'Jason Lim Wei Ming',
      rosterEmail: 'jason.lim@example.com',
      rosterPhone: '+6582223333',
      appName: 'Weiming Lim',
      appEmail: 'jason.lim@example.com',
      appPhone: '+6582223333'
    });
    expect(sgJoinedEn.status).toBe('approved');
    expect(sgJoinedEn.audit).toMatchObject({ matchMode: 'partial_en', phoneMatched: true });
  });

  it('rejects mismatched names, 1-char Han / 2-char EN fragments, missing-email rows, and keeps TW/Other strict exact match', async () => {
    const mismatchSurname = await submitWithRoster({
      rosterRegion: 'sg-general',
      appRegion: 'sg-general',
      rosterName: 'Chan Wei Ming',
      rosterEmail: 'family.shared@example.com',
      rosterPhone: '+6581110001',
      appName: 'Wong Wei Ming',
      appEmail: 'family.shared@example.com',
      appPhone: '+6581110001'
    });
    expect(mismatchSurname.status).toBe('pending');

    const tooShortEn = await submitWithRoster({
      rosterRegion: 'sg-general',
      appRegion: 'sg-general',
      rosterName: 'Ng Wei Ming',
      rosterEmail: 'ng.wm@example.com',
      rosterPhone: '+6581110002',
      appName: 'Ng',
      appEmail: 'ng.wm@example.com',
      appPhone: '+6581110002'
    });
    expect(tooShortEn.status).toBe('pending');

    const tooShortZh = await submitWithRoster({
      rosterRegion: 'hk-general',
      appRegion: 'hk-general',
      rosterName: '陳大文',
      rosterEmail: 'chantaiman@example.com',
      rosterPhone: '+85290001111',
      appName: '陳',
      appEmail: 'chantaiman@example.com',
      appPhone: '+85290001111'
    });
    expect(tooShortZh.status).toBe('pending');

    const phoneOnlyRosterNoPartial = await submitWithRoster({
      rosterRegion: 'my-general',
      appRegion: 'my-general',
      rosterName: '李志強 Lee Zhi Qiang',
      rosterEmail: null,
      rosterPhone: '+60120001111',
      appName: 'Lee Zhi Qiang',
      appEmail: 'leezq@example.com',
      appPhone: '+60120001111'
    });
    expect(phoneOnlyRosterNoPartial.status).toBe('pending');

    const twRemainsStrict = await submitWithRoster({
      rosterRegion: 'tw-general',
      appRegion: 'tw-general',
      rosterName: '王小明 (Wang)',
      rosterEmail: 'tw.xiaoming@example.com',
      rosterPhone: '+886912345001',
      appName: '王小明',
      appEmail: 'tw.xiaoming@example.com',
      appPhone: '+886912345001'
    });
    expect(twRemainsStrict.status).toBe('pending');

    const otherRemainsStrict = await submitWithRoster({
      rosterRegion: 'other-general',
      appRegion: 'other-general',
      rosterName: 'Alice Tan (陳愛麗絲)',
      rosterEmail: 'alice.other@example.com',
      rosterPhone: '+14155550001',
      appName: 'Alice Tan',
      appEmail: 'alice.other@example.com',
      appPhone: '+14155550001'
    });
    expect(otherRemainsStrict.status).toBe('pending');

    const contradictingZhBlocked = await submitWithRoster({
      rosterRegion: 'sg-general',
      appRegion: 'sg-general',
      rosterName: '陳大文 David Tan',
      rosterEmail: 'siblings.tan@example.com',
      rosterPhone: '+6583330001',
      appName: '陳小華 David Tan',
      appEmail: 'siblings.tan@example.com',
      appPhone: '+6583330001'
    });
    expect(contradictingZhBlocked.status).toBe('pending');

    const crossRegionBlocked = await submitWithRoster({
      rosterRegion: 'sg-general',
      appRegion: 'hk-general',
      rosterName: '陳國強 Peter Chan',
      rosterEmail: 'peter.cross@example.com',
      rosterPhone: '+85292223333',
      appName: 'Peter Chan',
      appEmail: 'peter.cross@example.com',
      appPhone: '+85292223333'
    });
    expect(crossRegionBlocked.status).toBe('pending');
  });

  it('auto-approves SG/MY/HK pure cross-script (zh-only vs en-only) applications when email and phone both match', async () => {
    const sgZhToEn = await submitWithRoster({
      rosterRegion: 'sg-general',
      appRegion: 'sg-general',
      rosterName: '陳美玲',
      rosterEmail: 'meiling.cross@example.com',
      rosterPhone: '+6585550001',
      appName: 'Mei Ling Tan',
      appEmail: 'meiling.cross@example.com',
      appPhone: '+6585550001'
    });
    expect(sgZhToEn.status).toBe('approved');
    expect(sgZhToEn.person).toEqual({
      preferred_name: '陳美玲',
      display_name: '陳美玲'
    });
    expect(sgZhToEn.appRow.learner_name).toBe('Mei Ling Tan');
    expect(sgZhToEn.audit).toMatchObject({
      matchMode: 'cross_script_email_phone',
      phoneMatched: true
    });

    const hkEnToZh = await submitWithRoster({
      rosterRegion: 'hk-general',
      appRegion: 'hk-general',
      rosterName: 'Tai Man Chan',
      rosterEmail: 'taiman.cross@example.com',
      rosterPhone: '+85295550001',
      appName: '陳大文',
      appEmail: 'taiman.cross@example.com',
      appPhone: '+85295550001'
    });
    expect(hkEnToZh.status).toBe('approved');
    expect(hkEnToZh.person).toEqual({
      preferred_name: 'Tai Man Chan',
      display_name: 'Tai Man Chan'
    });
    expect(hkEnToZh.audit).toMatchObject({
      matchMode: 'cross_script_email_phone',
      phoneMatched: true
    });

    const sgDiffPhoneBlocked = await submitWithRoster({
      rosterRegion: 'sg-general',
      appRegion: 'sg-general',
      rosterName: '陳美玲',
      rosterEmail: 'meiling.diffphone@example.com',
      rosterPhone: '+6585550002',
      appName: 'Mei Ling Tan',
      appEmail: 'meiling.diffphone@example.com',
      appPhone: '+6595550003'
    });
    expect(sgDiffPhoneBlocked.status).toBe('pending');

    const sgInitialOnlyBlocked = await submitWithRoster({
      rosterRegion: 'sg-general',
      appRegion: 'sg-general',
      rosterName: '陳美玲',
      rosterEmail: 'meiling.initial@example.com',
      rosterPhone: '+6585550004',
      appName: 'M',
      appEmail: 'meiling.initial@example.com',
      appPhone: '+6585550004'
    });
    expect(sgInitialOnlyBlocked.status).toBe('pending');

    const twCrossScriptBlocked = await submitWithRoster({
      rosterRegion: 'tw-general',
      appRegion: 'tw-general',
      rosterName: '王大明',
      rosterEmail: 'daming.tw@example.com',
      rosterPhone: '+886912345009',
      appName: 'David Wang',
      appEmail: 'daming.tw@example.com',
      appPhone: '+886912345009'
    });
    expect(twCrossScriptBlocked.status).toBe('pending');
  });

  it('enforces single-use roster consumption and rejects revoked uploader grants', async () => {
    const first = await submitWithRoster({
      rosterRegion: 'sg-general',
      appRegion: 'sg-general',
      rosterName: '黃麗華 / Michelle Ng',
      rosterEmail: 'michelle.once@example.com',
      rosterPhone: '+6584440001',
      appName: 'Michelle Ng',
      appEmail: 'michelle.once@example.com',
      appPhone: '+6594440002'
    });
    expect(first.status).toBe('approved');

    // Second applicant using same email cannot consume the same roster row twice.
    seq += 1;
    const secondSubject = 'U' + seq.toString(16).padStart(32, '0');
    const secondToken = randomBytes(32).toString('base64url');
    const secondStatus = await withRequestContext(
      runtimePool,
      'qigong_api_runtime',
      { requestId: randomUUID() },
      async (client) => {
        await client.query('SELECT platform.begin_line_link($1, $2)', [secondSubject, secondToken]);
        const res = await client.query<{ status: string }>(
          'SELECT platform.submit_line_application($1, $2, $3, $4, $5, $6) AS status',
          [
            secondSubject,
            secondToken,
            '黃麗華',
            'michelle.once@example.com',
            '+6594440003',
            'sg-general'
          ]
        );
        return res.rows[0]!.status;
      }
    );
    expect(secondStatus).toBe('pending');

    // Expiring uploader grant blocks unconsumed roster rows.
    await db.pool.query(
      "UPDATE admin.role_grants SET valid_to = clock_timestamp() - INTERVAL '1 second' WHERE principal_id = $1",
      [adminPrincipalId]
    );
    try {
      seq += 1;
      const revokedSubject = 'U' + seq.toString(16).padStart(32, '0');
      const revokedToken = randomBytes(32).toString('base64url');
      await db.pool.query(
        `INSERT INTO identity.learner_roster_entries
           (region_id, learner_name, phone_e164, website_email, class_name, import_batch_id, uploaded_by_principal_id)
         VALUES (
           (SELECT id FROM core.regions WHERE code = 'my-general'),
           '林志明 Jason Lim', '+60120009999', 'jason.revoked@example.com', 'Revoked Uploader Class',
           gen_random_uuid(), $1
         )`,
        [adminPrincipalId]
      );
      const revokedStatus = await withRequestContext(
        runtimePool,
        'qigong_api_runtime',
        { requestId: randomUUID() },
        async (client) => {
          await client.query('SELECT platform.begin_line_link($1, $2)', [
            revokedSubject,
            revokedToken
          ]);
          const res = await client.query<{ status: string }>(
            'SELECT platform.submit_line_application($1, $2, $3, $4, $5, $6) AS status',
            [
              revokedSubject,
              revokedToken,
              'Jason Lim',
              'jason.revoked@example.com',
              '+60120009999',
              'my-general'
            ]
          );
          return res.rows[0]!.status;
        }
      );
      expect(revokedStatus).toBe('pending');
    } finally {
      await db.pool.query('UPDATE admin.role_grants SET valid_to = NULL WHERE principal_id = $1', [
        adminPrincipalId
      ]);
    }
  });

  const rosterQuery = async (sql: string, params: unknown[], principalId = adminPrincipalId) =>
    withRequestContext(
      runtimePool,
      'qigong_api_runtime',
      { requestId: randomUUID(), principalId },
      (client) => client.query(sql, params)
    );
  const entry = (name: string, key: string) => ({
    name,
    email: key + '@example.org',
    phone: '+60125550123',
    className: 'Synthetic class'
  });
  const upload = async (
    rows: ReturnType<typeof entry>[],
    region: string | null = 'my-general',
    principalId = adminPrincipalId
  ) => {
    const result = await rosterQuery(
      'SELECT admin.import_learner_roster($1,$2::jsonb) AS data',
      [region, JSON.stringify(rows)],
      principalId
    );
    return (result.rows[0] as { data: { autoApprovedCount: number } }).data.autoApprovedCount;
  };
  const telegram = async (name: string, key: string, region = 'my-general') => {
    const subject = String(9700000 + ++seq),
      token = randomBytes(32).toString('base64url');
    await withRequestContext(
      runtimePool,
      'qigong_api_runtime',
      { requestId: randomUUID() },
      async (client) => {
        await client.query('SELECT platform.begin_telegram_application($1,$2,$3)', [
          Number(subject),
          subject,
          token
        ]);
        await client.query('SELECT platform.submit_telegram_application_v2($1,$2,$3,$4,$5,$6)', [
          token,
          name,
          key + '@example.org',
          '+60125550123',
          region,
          'telegram-learner-review-v1'
        ]);
      }
    );
    return (
      await db.pool.query<{ id: string; status: string }>(
        "SELECT id,status FROM identity.onboarding_applications WHERE platform='telegram' AND external_subject_id=$1",
        [subject]
      )
    ).rows[0]!;
  };
  const hint = async (id: string, actor = adminPrincipalId) =>
    (await rosterQuery('SELECT admin.pending_roster_hint($1) AS hint', [id], actor)).rows[0] as {
      hint: string | null;
    };

  it.each(['line', 'whatsapp'])(
    'checks both orders with verified %s application links',
    async (channel) => {
      for (const rosterFirst of [true, false]) {
        const key = channel + (rosterFirst ? '-before' : '-after');
        const token = randomBytes(32).toString('base64url');
        const subject =
          channel === 'line'
            ? 'U' + (++seq).toString(16).padStart(32, '0')
            : String(60129000000 + ++seq);
        const row = entry('Chan Mei Ling', key);
        if (rosterFirst) expect(await upload([row], 'hk-general')).toBe(0);
        if (channel === 'whatsapp')
          await db.pool.query(
            "INSERT INTO platform.whatsapp_links(subject,purpose,token_hash,expires_at) VALUES($1,'apply',public.digest($2,'sha256'),now()+interval '10 minutes')",
            [subject, token]
          );
        const result = await withRequestContext(
          runtimePool,
          'qigong_api_runtime',
          { requestId: randomUUID() },
          async (client) => {
            const values = [token, '陳美玲', row.email, row.phone, 'hk-general'];
            if (channel === 'line') {
              await client.query('SELECT platform.begin_line_link($1,$2)', [subject, token]);
              return client.query(
                'SELECT platform.submit_line_application($1,$2,$3,$4,$5,$6) AS status',
                [subject, ...values]
              );
            }
            return client.query(
              "SELECT platform.submit_whatsapp_application($1,$2,$3,$4,$5,'en',true) AS status",
              values
            );
          }
        );
        expect(result.rows).toEqual([{ status: rosterFirst ? 'approved' : 'pending' }]);
        if (!rosterFirst) expect(await upload([row], 'hk-general')).toBe(1);
        expect(
          (
            await db.pool.query(
              'SELECT status FROM identity.onboarding_applications WHERE platform=$1 AND external_subject_id=$2',
              [channel, subject]
            )
          ).rows
        ).toEqual([{ status: 'approved' }]);
      }
    }
  );

  it('checks both submission orders for Malaysia and consumes once with an ordinary decision notification', async () => {
    const exact = entry('Synthetic Mei', 'order-one');
    expect(await upload([exact])).toBe(0);
    expect((await telegram(exact.name, 'order-one')).status).toBe('approved');
    const consumed = await telegram(exact.name, 'order-one');
    expect(await hint(consumed.id)).toEqual({ hint: 'used' });
    expect(await upload([exact])).toBe(0);
    const pending = await telegram('Synthetic Jane', 'order-two');
    expect(pending.status).toBe('pending');
    expect(await hint(pending.id)).toEqual({ hint: 'none' });
    const bilingual = await telegram('陳美玲', 'order-zh');
    const english = await telegram('Tan Bee Ling', 'order-en', 'sg-general');
    const rows = [entry('Synthetic Jane', 'order-two'), entry('陳美玲 Mei Ling', 'order-zh')];
    expect(await upload(rows)).toBe(2);
    expect(await upload(rows)).toBe(0);
    expect(await upload([entry('Tan Bee Ling Amy', 'order-en')], 'sg-general')).toBe(1);
    const result = await db.pool.query(
      `SELECT a.id FROM identity.onboarding_applications a
      JOIN identity.learner_roster_entries r ON r.consumed_by_application_id=a.id
      JOIN ops.onboarding_notifications n ON n.application_id=a.id AND n.decision='approved'
      JOIN audit.events log ON log.target_id=a.id::text AND log.action='onboarding.roster_auto_approved'
      WHERE a.id=ANY($1::uuid[]) AND a.status='approved' AND a.person_id IS NOT NULL`,
      [[pending.id, bilingual.id, english.id]]
    );
    expect(result.rowCount).toBe(3);
    expect(await hint(pending.id)).toEqual({ hint: null });
  });

  it('keeps mismatches, ambiguous candidates in either direction, and manually reopened cases pending', async () => {
    const mismatch = await telegram('林志明', 'different');
    expect(await upload([entry('王大明', 'different')])).toBe(0);
    expect(await hint(mismatch.id)).toEqual({ hint: 'name_differs' });
    expect(await hint(mismatch.id, randomUUID())).toEqual({ hint: null });
    const ambiguous = await telegram('張美華', 'multiple');
    const duplicates = [entry('張美華 Ann', 'multiple'), entry('張美華 Lee', 'multiple')];
    expect(await upload(duplicates)).toBe(0);
    expect(await hint(ambiguous.id)).toEqual({ hint: 'ambiguous' });
    expect((await telegram('張美華', 'multiple')).status).toBe('pending');
    const first = await telegram('Shared Learner', 'shared');
    await telegram('Shared Learner', 'shared');
    expect(await upload([entry('Shared Learner', 'shared')])).toBe(0);
    expect(await hint(first.id)).toEqual({ hint: 'ambiguous' });
    const manual = await telegram('Manual Review', 'manual');
    await rosterQuery("SELECT identity.decide_application($1,'rejected','manual test')", [
      manual.id
    ]);
    const row = entry('Manual Review', 'manual');
    expect(await upload([row])).toBe(0);
    await rosterQuery(
      `SELECT identity.reconsider_application(id,extract(epoch FROM updated_at)::text,'pending','manual test') FROM identity.onboarding_applications WHERE id=$1`,
      [manual.id]
    );
    expect(await upload([row])).toBe(0);
    expect(await hint(manual.id)).toEqual({ hint: 'matched' });
  });

  it('restricts import to this batch and region, with no access to private helpers', async () => {
    const pending = await telegram('Other Region', 'other-region');
    expect(await upload([entry('Other Region', 'other-region')], 'hk-general')).toBe(0);
    expect(await hint(pending.id)).toEqual({ hint: 'none' });
    const viewer = (
      await db.pool.query<{ id: string }>(
        `INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES('https://roster-test.invalid','import-only','Import only') RETURNING id`
      )
    ).rows[0]!.id;
    await db.pool.query(
      `INSERT INTO admin.role_grants(principal_id,role_id,scope_type,valid_from,reason) SELECT $1,id,'global',now()-interval '1 day','test' FROM admin.roles WHERE code='global_viewer'`,
      [viewer]
    );
    expect(await upload([entry('Other Region', 'other-region')], 'my-general', viewer)).toBe(0);
    expect(await hint(pending.id, viewer)).toEqual({ hint: null });
    expect(await upload([entry('Unrelated', 'not-the-batch')])).toBe(0);
    expect(await hint(pending.id)).toEqual({ hint: 'matched' });
    const acl = await db.pool
      .query(`SELECT proname FROM pg_proc WHERE proname IN ('_import_roster_0070','_roster_approve_0094','approve_unique_roster_match','roster_pair_matches')
      AND NOT has_function_privilege('public',oid,'execute') AND NOT has_function_privilege('qigong_api_runtime',oid,'execute') AND NOT has_function_privilege('qigong_worker_runtime',oid,'execute')`);
    expect(acl.rowCount).toBe(4);
  });

  it('does not race a reviewer or bypass a new privacy requirement', async () => {
    const app = await telegram('Locked Review', 'lock-review');
    const rows = [entry('Locked Review', 'lock-review')];
    const reviewer = await db.pool.connect();
    try {
      await reviewer.query('BEGIN');
      await reviewer.query(
        'SELECT id FROM identity.onboarding_applications WHERE id=$1 FOR UPDATE',
        [app.id]
      );
      expect(await upload(rows)).toBe(0);
    } finally {
      await reviewer.query('ROLLBACK');
      reviewer.release();
    }
    await db.pool.query("UPDATE platform.learner_privacy_policies SET state='active'");
    try {
      expect(await upload(rows)).toBe(0);
      expect(await hint(app.id)).toEqual({ hint: 'matched' });
      expect(
        (
          await db.pool.query(
            'SELECT id FROM ops.onboarding_notifications WHERE application_id=$1',
            [app.id]
          )
        ).rowCount
      ).toBe(0);
    } finally {
      await db.pool.query("UPDATE platform.learner_privacy_policies SET state='draft'");
    }
    expect((await Promise.all([upload(rows), upload(rows)])).sort()).toEqual([0, 1]);
    expect(
      (
        await db.pool.query('SELECT id FROM ops.onboarding_notifications WHERE application_id=$1', [
          app.id
        ])
      ).rowCount
    ).toBe(1);
  });

  it('does not disclose global matches or another region to a regional reviewer', async () => {
    const local = await telegram('Regional Test', 'regional-my');
    const remote = await telegram('Remote Test', 'regional-sg', 'sg-general');
    const actor = (
      await db.pool.query<{ id: string }>(
        "INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES('https://roster-test.invalid','my-only','Region only') RETURNING id"
      )
    ).rows[0]!.id;
    await db.pool.query(
      "INSERT INTO admin.role_grants(principal_id,role_id,scope_type,region_id,valid_from,reason) SELECT $1,r.id,'region',g.id,now()-interval '1 day','test' FROM admin.roles r CROSS JOIN core.regions g WHERE r.code='regional_admin' AND g.code='my-general'",
      [actor]
    );
    expect(await hint(remote.id, actor)).toEqual({ hint: null });
    const rows = [entry('Regional Test', 'regional-my')];
    await db.pool.query(
      "INSERT INTO identity.learner_roster_entries(learner_name,website_email,phone_e164,class_name,import_batch_id,uploaded_by_principal_id) VALUES('Regional Test','regional-my@example.org','+60125550123','Synthetic',gen_random_uuid(),$1)",
      [adminPrincipalId]
    );
    expect(await hint(local.id, actor)).toEqual({ hint: 'none' });
    expect(await hint(local.id)).toEqual({ hint: 'matched' });
    expect(await upload(rows, 'my-general', actor)).toBe(0);
    expect(await hint(local.id)).toEqual({ hint: 'ambiguous' });
    await expect(upload(rows, 'sg-general', actor)).rejects.toThrow('roster import access denied');
    const list = async (region: string | null, page = 1, principal = actor) => {
      const result = await rosterQuery(
        'SELECT admin.list_learner_roster_region($1,$2,$3) AS data',
        [page, 'scopefixture', region],
        principal
      );
      return (
        result.rows[0] as { data: { entries: { id: string; regionCode: string }[]; total: number } }
      ).data;
    };
    const batch = Array.from({ length: 21 }, (_, i) =>
      entry('ScopeFixture ' + i, 'scopefixture' + i)
    );
    await upload(batch, 'my-general');
    await upload([batch[0]!], 'sg-general');
    await upload([batch[0]!], null);
    const first = await list('my-general'),
      second = await list('my-general', 2);
    expect(first.total).toBe(21);
    expect(first.entries).toHaveLength(20);
    expect(second.entries).toHaveLength(1);
    const all = first.entries.concat(second.entries);
    expect(new Set(all.map((x) => x.id)).size).toBe(21);
    expect(all.every((x) => x.regionCode === 'my-general')).toBe(true);
    expect((await list('sg-general', 1, adminPrincipalId)).total).toBe(1);
    for (const code of [null, 'unknown', 'sg-general'])
      expect(await list(code)).toEqual({ total: 0, entries: [] });
    await expect(list('my-general', 1, randomUUID())).rejects.toThrow(
      'roster import access denied'
    );
    expect(
      (
        await db.pool.query(
          "SELECT has_function_privilege('public',oid,'execute') OR has_function_privilege('qigong_worker_runtime',oid,'execute') AS exposed FROM pg_proc WHERE proname='list_learner_roster_region'"
        )
      ).rows
    ).toEqual([{ exposed: false }]);
  });

  it('keeps helper functions locked down from runtime and public roles', async () => {
    const aclCheck = await db.pool.query<{ name: string; allowed: boolean }>(
      `SELECT p.proname AS name,
         (has_function_privilege('public', p.oid, 'EXECUTE')
          OR has_function_privilege('qigong_api_runtime', p.oid, 'EXECUTE')
          OR has_function_privilege('qigong_worker_runtime', p.oid, 'EXECUTE')) AS allowed
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'platform'
         AND p.proname IN (
           'canonical_zh_name',
           'roster_en_terms',
           'roster_name_match_mode',
           'roster_names_cross_script',
           'try_auto_approve_from_roster'
         )
       ORDER BY p.proname`
    );
    expect(aclCheck.rows).toEqual([
      { name: 'canonical_zh_name', allowed: false },
      { name: 'roster_en_terms', allowed: false },
      { name: 'roster_name_match_mode', allowed: false },
      { name: 'roster_names_cross_script', allowed: false },
      { name: 'try_auto_approve_from_roster', allowed: false }
    ]);
  });

  it('emits de-identified admin_roster_timing and post-auth coarse Server-Timing without leaking query or principalId', async () => {
    const app = Fastify({ genReqId: () => randomUUID() });
    const unauthorizedId = (
      await db.pool.query<{ id: string }>(
        `INSERT INTO admin.principals(oidc_issuer, oidc_subject, display_name)
         VALUES('https://test.example', 'roster-unauthz', 'No Roster Perm') RETURNING id`
      )
    ).rows[0]!.id;
    await db.pool.query(
      `INSERT INTO admin.role_grants(principal_id, role_id, scope_type, region_id, valid_from, reason)
       SELECT $1, id, 'region', (SELECT id FROM core.regions WHERE code = 'tw-general'), clock_timestamp() - INTERVAL '1 day', 'test no roster perm'
       FROM admin.roles WHERE code = 'regional_viewer'`,
      [unauthorizedId]
    );
    registerAdminRosterRoutes(
      app,
      runtimePool,
      async (req) => {
        const header = req.headers['x-test-principal'];
        if (header === 'admin') return adminPrincipalId;
        if (header === 'unauthz') return unauthorizedId;
        return null;
      },
      () => true
    );
    const logs: string[] = [];
    const infoSpy = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string') logs.push(args[0]);
    });
    try {
      const unauth = await app.inject({
        method: 'GET',
        url: '/admin/api/learner-roster?q=SecretName'
      });
      expect(unauth.statusCode).toBe(401);
      expect(unauth.headers['server-timing']).toBeUndefined();

      const forbidden = await app.inject({
        method: 'GET',
        url: '/admin/api/learner-roster?q=SecretName',
        headers: { 'x-test-principal': 'unauthz' }
      });
      expect(forbidden.statusCode).toBe(403);
      expect(forbidden.headers['server-timing']).toBeUndefined();

      const okCap = await app.inject({
        method: 'GET',
        url: '/admin/api/learner-roster/capabilities',
        headers: { 'x-test-principal': 'admin' }
      });
      expect(okCap.statusCode).toBe(200);
      expect(okCap.headers['server-timing']).toMatch(/^total;dur=\d+\.\d$/);
      expect(okCap.headers['server-timing']).not.toContain('auth');

      const okList = await app.inject({
        method: 'GET',
        url: '/admin/api/learner-roster?page=2&q=SecretName',
        headers: { 'x-test-principal': 'admin' }
      });
      expect(okList.statusCode).toBe(200);
      expect(okList.headers['server-timing']).toMatch(/^total;dur=\d+\.\d$/);

      const events = logs
        .map((line) => {
          try {
            return JSON.parse(line) as Record<string, unknown>;
          } catch {
            return null;
          }
        })
        .filter((e): e is Record<string, unknown> => e?.event === 'admin_roster_timing');
      expect(events.length).toBeGreaterThanOrEqual(4);
      for (const entry of events) {
        expect(Object.keys(entry).sort()).toEqual([
          'authMs',
          'durationMs',
          'endpoint',
          'event',
          'hasQuery',
          'outcome',
          'pageBucket',
          'queryMs',
          'statusCode'
        ]);
        const serialized = JSON.stringify(entry);
        expect(serialized).not.toContain('SecretName');
        expect(serialized).not.toContain(adminPrincipalId);
        expect(serialized).not.toContain(unauthorizedId);
      }
      expect(
        events.some(
          (e) =>
            e.endpoint === 'list' &&
            e.statusCode === 200 &&
            e.hasQuery === true &&
            e.pageBucket === '2-10'
        )
      ).toBe(true);
      expect(
        events.some(
          (e) => e.endpoint === 'list' && e.statusCode === 403 && e.outcome === 'forbidden'
        )
      ).toBe(true);
    } finally {
      infoSpy.mockRestore();
      await app.close();
    }
  });
});

describe('admin learner roster page client behavior', () => {
  const runPage = (
    fetchImpl: typeof fetch,
    overrides: {
      AbortSignal?: unknown;
      setTimeout?: typeof setTimeout;
      clearTimeout?: typeof clearTimeout;
    } = {}
  ) => {
    const html = renderAdminRosterPage('zh_TW', false);
    const fields = new Map<string, Record<string, unknown>>();
    const makeEl = (tag = 'div'): Record<string, unknown> => {
      let text = '';
      const children: Array<Record<string, unknown>> = [];
      return {
        tag,
        children,
        options: children,
        dataset: {},
        style: {},
        disabled: false,
        hidden: false,
        value: '',
        files: [],
        get textContent(): string {
          return (
            text +
            children.map((c) => (typeof c.textContent === 'string' ? c.textContent : '')).join(' ')
          );
        },
        set textContent(v: string) {
          text = v;
          children.length = 0;
        },
        append(...els: Array<Record<string, unknown>>) {
          children.push(...els);
        },
        replaceChildren(...els: Array<Record<string, unknown>>) {
          text = '';
          children.length = 0;
          children.push(...els);
        },
        addEventListener: () => {}
      };
    };
    for (const m of html.matchAll(/\bid="([^"]+)"/g)) fields.set(m[1]!, makeEl());
    const document = {
      cookie: '__Host-qigong-admin-csrf=mock-csrf',
      getElementById: (id: string) => fields.get(id),
      createElement: (tag: string) => makeEl(tag)
    };
    const fetchMock = vi.fn<typeof fetch>(fetchImpl);
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    if (!script) throw new Error('Missing script');
    vm.runInNewContext(
      script,
      {
        document,
        fetch: fetchMock,
        URLSearchParams,
        AbortController,
        AbortSignal: overrides.AbortSignal ?? AbortSignal,
        setTimeout: overrides.setTimeout ?? setTimeout,
        clearTimeout: overrides.clearTimeout ?? clearTimeout,
        Blob,
        URL,
        location: { href: 'https://checkin.baiyinqigong.org/admin/learner-roster', search: '' },
        confirm: () => true
      },
      { timeout: 1000 }
    );
    return { fields, fetchMock };
  };
  const settle = async () => {
    for (let i = 0; i < 6; i++) await setImmediate();
  };

  it('keeps list scope independent of import and resets pagination when filtering', async () => {
    const urls: string[] = [];
    const page = runPage(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      urls.push(url);
      if (url.endsWith('/capabilities'))
        return Response.json({
          canImportRoster: true,
          hasGlobalScope: true,
          canFilterRegion: true,
          regions: [{ code: 'my-general', nameZhTw: '馬來西亞' }]
        });
      return Response.json({
        total: 21,
        entries: [{ name: 'Example', className: 'ABC', email: 'mock@example.org' }]
      });
    });
    await settle();
    const field = (key: string) => page.fields.get('roster-' + key)!;
    (field('next').onclick as () => void)();
    await settle();
    expect(field('range').textContent).toBe('21–21 / 21');
    const scope = field('scope');
    expect(scope.hidden).toBe(false);
    scope.value = 'my-general';
    field('query').value = 'ABC';
    (scope.onchange as () => void)();
    await settle();
    expect(urls.at(-1)).toBe('/admin/api/learner-roster?page=1&q=ABC&region=my-general');
    expect(field('region').value).toBe('');
    expect(field('entries').textContent).toContain('mock@example.org');
    expect(field('count').textContent).toBe('21');
  });

  it('retains the auto-approval count after refreshing a successful import', async () => {
    const page = runPage(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/capabilities'))
        return Response.json({ canImportRoster: true, hasGlobalScope: true, regions: [] });
      if (url.endsWith('/import'))
        return Response.json({ importedCount: 2, totalRows: 2, autoApprovedCount: 1, errors: [] });
      return Response.json({ total: 0, entries: [] });
    });
    await settle();
    page.fields.get('roster-file')!.files = [{ text: async () => 'synthetic' }];
    const submit = page.fields.get('roster-upload-form')!.onsubmit as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    await submit({ preventDefault: () => {} });
    await settle();
    expect(page.fields.get('status')!.textContent).toContain('已自動核准 1 筆待審核申請');
  });

  it('waits for capabilities before reading roster, blocks writes on capabilities failure, locks filters during writes, and aborts stale reads without cancelling writes', async () => {
    let resolveCap!: (r: Response) => void;
    let resolveFirstList!: (r: Response) => void;
    let resolveImport!: (r: Response) => void;
    const signals: Array<{ url: string; signal: AbortSignal | null | undefined }> = [];
    let listCalls = 0;
    const page = runPage(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      signals.push({ url, signal: init?.signal });
      if (url.includes('/capabilities')) {
        return new Promise<Response>((r) => {
          resolveCap = r;
        });
      }
      if (url.includes('/import')) {
        return new Promise<Response>((r) => {
          resolveImport = r;
        });
      }
      listCalls++;
      if (listCalls === 1) {
        return new Promise<Response>((r) => {
          resolveFirstList = r;
        });
      }
      if (listCalls === 2) {
        return Response.json({
          total: 1,
          entries: [
            {
              id: 'e2',
              name: 'New Learner',
              phone: null,
              email: null,
              className: 'C1',
              regionCode: null
            }
          ]
        });
      }
      return Response.json({ error: 'roster_access_denied' }, { status: 403 });
    });

    // List does NOT start until capabilities succeeds.
    expect(signals.map((s) => s.url)).toEqual(['/admin/api/learner-roster/capabilities']);
    resolveCap(Response.json({ canImportRoster: true, hasGlobalScope: true, regions: [] }));
    await settle();
    expect(signals.map((s) => s.url)).toEqual([
      '/admin/api/learner-roster/capabilities',
      '/admin/api/learner-roster?page=1&q='
    ]);

    // Triggering a reload while first list is in-flight aborts the first read signal.
    const reload = page.fields.get('roster-reload')!.onclick as () => void;
    reload();
    await settle();
    expect(signals[1]!.signal?.aborted).toBe(true);
    expect((page.fields.get('status')!.dataset as Record<string, string>).error).toBe('false');
    expect(page.fields.get('roster-entries')!.textContent).toContain('New Learner');

    // Out-of-order resolution of first list does not overwrite New Learner.
    resolveFirstList(
      Response.json({
        total: 1,
        entries: [
          {
            id: 'e1',
            name: 'Stale Learner',
            phone: null,
            email: null,
            className: 'C1',
            regionCode: null
          }
        ]
      })
    );
    await settle();
    expect(page.fields.get('roster-entries')!.textContent).toContain('New Learner');
    expect(page.fields.get('roster-entries')!.textContent).not.toContain('Stale Learner');

    // Import (write) locks filters & duplicate submits and does not attach the read AbortController.
    page.fields.get('roster-file')!.files = [
      { text: async () => 'name,phone,email,class\nA,0912345678,,C' }
    ];
    const submit = page.fields.get('roster-upload-form')!.onsubmit as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    const importPromise = submit({ preventDefault: () => {} });
    await settle();
    expect(page.fields.get('roster-search-btn')!.disabled).toBe(true);
    expect(page.fields.get('roster-import-btn')!.disabled).toBe(true);
    const filterSubmit = page.fields.get('roster-filter')!.onsubmit as (e: {
      preventDefault: () => void;
    }) => void;
    const callsBeforeBlockedFilter = signals.length;
    filterSubmit({ preventDefault: () => {} });
    expect(signals).toHaveLength(callsBeforeBlockedFilter);
    resolveImport(Response.json({ batchId: 'b1', importedCount: 1, totalRows: 1, errors: [] }));
    await importPromise;
    await settle();
    const importCall = signals.find((s) => s.url.includes('/import'));
    expect(importCall).toBeDefined();
    expect(importCall!.signal?.aborted).toBe(false);

    // 403 on list clears entries and marks status error + locks controls.
    expect((page.fields.get('status')!.dataset as Record<string, string>).error).toBe('true');
    expect(page.fields.get('roster-entries')!.children).toHaveLength(0);

    // Capabilities failure never calls list and blocks writes with default region/country code.
    const capFailCalls: string[] = [];
    const capFailPage = runPage(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      capFailCalls.push(url);
      return Response.json({ error: 'roster_access_denied' }, { status: 403 });
    });
    await settle();
    expect(capFailCalls).toEqual(['/admin/api/learner-roster/capabilities']);
    expect((capFailPage.fields.get('status')!.dataset as Record<string, string>).error).toBe(
      'true'
    );
    expect(capFailPage.fields.get('roster-import-btn')!.disabled).toBe(true);
    capFailPage.fields.get('roster-file')!.files = [
      { text: async () => 'name,phone,email,class\nA,0912345678,,C' }
    ];
    const capFailSubmit = capFailPage.fields.get('roster-upload-form')!.onsubmit as (e: {
      preventDefault: () => void;
    }) => Promise<void>;
    await capFailSubmit({ preventDefault: () => {} });
    expect(capFailCalls).toEqual(['/admin/api/learner-roster/capabilities']);
  });

  it('supports active abort and 30s timeout via fake timers even without AbortSignal.any, without unlocking concurrent writes', async () => {
    vi.useFakeTimers();
    try {
      const NoAnySignal = { timeout: AbortSignal.timeout.bind(AbortSignal) };
      let listCall = 0;
      const readSignals: Array<AbortSignal | null | undefined> = [];
      const page = runPage(
        async (input, init) => {
          const url =
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          if (url.includes('/capabilities')) {
            return Response.json({ canImportRoster: true, hasGlobalScope: true, regions: [] });
          }
          listCall++;
          readSignals.push(init?.signal);
          if (listCall === 1) {
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () =>
                reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
              );
            });
          }
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }))
            );
          });
        },
        { AbortSignal: NoAnySignal, setTimeout, clearTimeout }
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(readSignals).toHaveLength(1);
      expect(readSignals[0]?.aborted).toBe(false);

      // Active reload aborts first read without AbortSignal.any.
      const reload = page.fields.get('roster-reload')!.onclick as () => void;
      reload();
      await vi.advanceTimersByTimeAsync(0);
      expect(readSignals[0]?.aborted).toBe(true);
      expect(readSignals).toHaveLength(2);
      expect((page.fields.get('status')!.dataset as Record<string, string>).error).toBe('false');

      // Advancing 30s triggers timeout on second read, shows error, and unlocks readBusy.
      await vi.advanceTimersByTimeAsync(30000);
      expect(readSignals[1]?.aborted).toBe(true);
      expect((page.fields.get('status')!.dataset as Record<string, string>).error).toBe('true');
      expect(page.fields.get('roster-import-btn')!.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('revokes access, clears sensitive entries, and stays locked on POST or DELETE 401/403 without auto-retry', async () => {
    for (const statusCode of [401, 403] as const) {
      const seenUrls: string[] = [];
      const page = runPage(async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        seenUrls.push(url);
        if (url.includes('/capabilities')) {
          return Response.json({ canImportRoster: true, hasGlobalScope: true, regions: [] });
        }
        if (url.includes('/import')) {
          return Response.json({ error: 'denied' }, { status: statusCode });
        }
        return Response.json({
          total: 1,
          entries: [
            {
              id: 'e1',
              name: 'Sensitive Learner',
              phone: '+886912345678',
              email: 's@example.com',
              className: 'C1',
              regionCode: null
            }
          ]
        });
      });
      await settle();
      expect(page.fields.get('roster-entries')!.textContent).toContain('Sensitive Learner');

      page.fields.get('roster-file')!.files = [
        { text: async () => 'name,phone,email,class\nA,0912345678,,C' }
      ];
      const submit = page.fields.get('roster-upload-form')!.onsubmit as (e: {
        preventDefault: () => void;
      }) => Promise<void>;
      await submit({ preventDefault: () => {} });
      await settle();

      expect((page.fields.get('status')!.dataset as Record<string, string>).error).toBe('true');
      expect(page.fields.get('roster-entries')!.children).toHaveLength(0);
      expect(page.fields.get('roster-region')!.children).toHaveLength(0);
      expect(page.fields.get('roster-import-btn')!.disabled).toBe(true);
      expect(page.fields.get('roster-search-btn')!.disabled).toBe(true);
      expect(seenUrls.filter((u) => u.includes('/import'))).toHaveLength(1);
    }

    // Also test DELETE 403 clears entries and locks controls.
    const delPage = runPage(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/capabilities')) {
        return Response.json({ canImportRoster: true, hasGlobalScope: true, regions: [] });
      }
      if (url.includes('/learner-roster/e1')) {
        return Response.json({ error: 'denied' }, { status: 403 });
      }
      return Response.json({
        total: 1,
        entries: [
          {
            id: 'e1',
            name: 'Delete Target',
            phone: null,
            email: null,
            className: 'C1',
            regionCode: null
          }
        ]
      });
    });
    await settle();
    const delBtn = (
      (delPage.fields.get('roster-entries')!.children as Array<Record<string, unknown>>)[0]!
        .children as Array<Record<string, unknown>>
    ).at(-1)!;
    await (delBtn.onclick as () => Promise<void>)();
    await settle();
    expect((delPage.fields.get('status')!.dataset as Record<string, string>).error).toBe('true');
    expect(delPage.fields.get('roster-entries')!.children).toHaveLength(0);
    expect(delPage.fields.get('roster-import-btn')!.disabled).toBe(true);
    expect(delPage.fields.get('roster-search-btn')!.disabled).toBe(true);
  });

  it('handles 401/403 on GET, POST, and DELETE immediately despite pending or rejected body cancellation', async () => {
    vi.useFakeTimers();
    try {
      for (const methodKind of ['GET', 'POST', 'DELETE'] as const) {
        for (const statusCode of [401, 403] as const) {
          let listCalls = 0;
          let bodyCancelled = false;
          const makeHangingOrFailingResponse = (): Response =>
            ({
              ok: false,
              status: statusCode,
              body: {
                cancel: () => {
                  bodyCancelled = true;
                  return statusCode === 401
                    ? new Promise<void>(() => {})
                    : Promise.reject(new Error('cancel failed'));
                }
              },
              json:
                statusCode === 401
                  ? () => new Promise(() => {}) // hanging body
                  : () => Promise.reject(new Error('corrupt body')) // failing body
            }) as unknown as Response;

          const page = runPage(
            async (input) => {
              const url =
                typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
              if (url.includes('/capabilities')) {
                return Response.json({ canImportRoster: true, hasGlobalScope: true, regions: [] });
              }
              if (methodKind === 'POST' && url.includes('/import')) {
                return makeHangingOrFailingResponse();
              }
              if (methodKind === 'DELETE' && url.includes('/learner-roster/e1')) {
                return makeHangingOrFailingResponse();
              }
              listCalls++;
              if (methodKind === 'GET' && listCalls === 2) {
                return makeHangingOrFailingResponse();
              }
              return Response.json({
                total: 1,
                entries: [
                  {
                    id: 'e1',
                    name: 'Sensitive Learner',
                    phone: '+886912345678',
                    email: 's@example.com',
                    className: 'C1',
                    regionCode: null
                  }
                ]
              });
            },
            { setTimeout, clearTimeout }
          );
          await vi.advanceTimersByTimeAsync(0);
          expect(page.fields.get('roster-entries')!.textContent).toContain('Sensitive Learner');

          if (methodKind === 'GET') {
            (page.fields.get('roster-reload')!.onclick as () => void)();
          } else if (methodKind === 'POST') {
            page.fields.get('roster-file')!.files = [
              { text: async () => 'name,phone,email,class\nA,0912345678,,C' }
            ];
            void (
              page.fields.get('roster-upload-form')!.onsubmit as (e: {
                preventDefault: () => void;
              }) => Promise<void>
            )({ preventDefault: () => {} });
          } else {
            const delBtn = (
              (page.fields.get('roster-entries')!.children as Array<Record<string, unknown>>)[0]!
                .children as Array<Record<string, unknown>>
            ).at(-1)!;
            void (delBtn.onclick as () => Promise<void>)();
          }

          // Immediately before 30s timeout: entries/regions cleared, error shown, controls locked, body cancelled.
          await vi.advanceTimersByTimeAsync(0);
          expect(bodyCancelled).toBe(true);
          expect((page.fields.get('status')!.dataset as Record<string, string>).error).toBe('true');
          expect(page.fields.get('roster-entries')!.children).toHaveLength(0);
          expect(page.fields.get('roster-region')!.children).toHaveLength(0);
          expect(page.fields.get('roster-import-btn')!.disabled).toBe(true);
          expect(page.fields.get('roster-search-btn')!.disabled).toBe(true);

          // After 30s timeout: still locked and error state preserved.
          await vi.advanceTimersByTimeAsync(30000);
          expect((page.fields.get('status')!.dataset as Record<string, string>).error).toBe('true');
          expect(page.fields.get('roster-entries')!.children).toHaveLength(0);
          expect(page.fields.get('roster-import-btn')!.disabled).toBe(true);
          expect(page.fields.get('roster-search-btn')!.disabled).toBe(true);
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
