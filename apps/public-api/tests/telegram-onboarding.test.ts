import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runMigrations, type Pool } from '@qigong/database';
import { buildApp } from '../src/app.js';
import { signMiniapp } from './telegram-miniapp-fixtures.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const migrationsDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../migrations'
);

const historyDiagnosticSchema = z.object({
  tokenFound: z.boolean(),
  tokenMatchesExpectedPerson: z.boolean(),
  personActive: z.boolean(),
  identityUnrevoked: z.boolean(),
  applicationApproved: z.boolean(),
  channelFound: z.boolean(),
  channelOpen: z.boolean(),
  tokenUnexpiredAtDiagnosticTransaction: z.boolean(),
  tokenUnexpiredAtDiagnosticWallClock: z.boolean(),
  channelStartedAtDiagnosticTransaction: z.boolean(),
  channelStartedAtDiagnosticWallClock: z.boolean(),
  clockMinusDiagnosticTransactionMs: z.number().finite(),
  channelStartMinusDiagnosticTransactionMs: z.number().finite().nullable(),
  channelStartMinusDiagnosticWallClockMs: z.number().finite().nullable(),
  tokenExpiresMinusDiagnosticTransactionMs: z.number().finite().nullable()
});
const diagnoseHistoryAfterResponse = async (pool: Pool, credential: string, personId: string) => {
  const observation = {
    phase: 'after_history_response_read_only_transaction',
    originalRequestTransaction: false
  } as const;
  const unavailable = { ...observation, available: false } as const;
  let diagnostic:
    | typeof unavailable
    | (typeof observation & { available: true } & z.infer<typeof historyDiagnosticSchema>) =
    unavailable;
  let client: pg.PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query('BEGIN READ ONLY');
    const result = await client.query<Record<string, unknown>>(
      `WITH observed AS MATERIALIZED (SELECT CURRENT_TIMESTAMP tx, clock_timestamp() wall)
       SELECT l.token_hash IS NOT NULL AS "tokenFound",
         i.id IS NOT NULL AS "tokenMatchesExpectedPerson",
         coalesce(p.status='active',FALSE) AS "personActive",
         i.id IS NOT NULL AND i.revoked_at IS NULL AS "identityUnrevoked",
         EXISTS(SELECT 1 FROM identity.onboarding_applications a
           WHERE a.person_id=p.id AND a.platform='telegram'
             AND a.external_subject_id=l.telegram_user_id AND a.status='approved') AS "applicationApproved",
         ch.id IS NOT NULL AS "channelFound",
         ch.id IS NOT NULL AND ch.valid_to IS NULL AS "channelOpen",
         coalesce(l.expires_at>o.tx,FALSE) AS "tokenUnexpiredAtDiagnosticTransaction",
         coalesce(l.expires_at>o.wall,FALSE) AS "tokenUnexpiredAtDiagnosticWallClock",
         coalesce(ch.valid_from<=o.tx,FALSE) AS "channelStartedAtDiagnosticTransaction",
         coalesce(ch.valid_from<=o.wall,FALSE) AS "channelStartedAtDiagnosticWallClock",
         (extract(epoch FROM(o.wall-o.tx))*1000)::double precision AS "clockMinusDiagnosticTransactionMs",
         (extract(epoch FROM(ch.valid_from-o.tx))*1000)::double precision AS "channelStartMinusDiagnosticTransactionMs",
         (extract(epoch FROM(ch.valid_from-o.wall))*1000)::double precision AS "channelStartMinusDiagnosticWallClockMs",
         (extract(epoch FROM(l.expires_at-o.tx))*1000)::double precision AS "tokenExpiresMinusDiagnosticTransactionMs"
       FROM observed o
       LEFT JOIN platform.telegram_checkin_links l ON l.token_hash=$1::bytea
       LEFT JOIN identity.people p ON p.id=$2::uuid
       LEFT JOIN identity.platform_identities i ON i.person_id=p.id AND i.platform='telegram'
         AND i.external_subject_id=l.telegram_user_id
       LEFT JOIN LATERAL(SELECT c.id,c.valid_from,c.valid_to
         FROM identity.person_interaction_channels c
         WHERE c.person_id=p.id AND c.platform_identity_id=i.id
         ORDER BY (c.valid_to IS NULL) DESC,c.valid_from DESC LIMIT 1) ch ON TRUE`,
      [createHash('sha256').update(credential).digest(), personId]
    );
    const parsed = historyDiagnosticSchema.safeParse(result.rows[0]);
    if (parsed.success) diagnostic = { ...observation, available: true, ...parsed.data };
  } catch {
    // Never leak connection details, SQL errors, credential hashes or provider subjects.
    diagnostic = unavailable;
  } finally {
    if (client) {
      let destroy = false;
      try {
        await client.query('ROLLBACK');
      } catch {
        destroy = true;
        diagnostic = unavailable;
      }
      try {
        client.release(destroy);
      } catch {
        diagnostic = unavailable;
      }
    }
  }
  return diagnostic;
};

describeWithDatabase('separate Telegram onboarding webhook', () => {
  let pool: Pool;
  let runtimePool: Pool;
  let loginRole: string;
  let databaseName: string;
  let regionId: string;
  const sendMessage = vi.fn(async (chatId: number, text: string) => {
    expect(chatId).toBeGreaterThan(0);
    expect(text.length).toBeGreaterThan(0);
  });
  const secret = 'new_platform_telegram_onboarding_secret';
  const update = (id: number, userId: number, chatType = 'private', text = '/start') => ({
    update_id: id,
    message: {
      chat: { id: userId, type: chatType },
      from: { id: userId, first_name: 'Test Learner' },
      text
    }
  });

  beforeAll(async () => {
    const maintenance = new pg.Client({ connectionString: databaseUrl });
    await maintenance.connect();
    databaseName = `qigong_telegram_test_${randomUUID().replaceAll('-', '')}`;
    await maintenance.query(`CREATE DATABASE ${databaseName}`);
    await maintenance.end();
    const url = new URL(databaseUrl!);
    url.pathname = `/${databaseName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    await runMigrations(pool, migrationsDirectory, 'vitest');
    loginRole = `qigong_telegram_${randomUUID().replaceAll('-', '')}`;
    const password = randomUUID().replaceAll('-', '');
    await pool.query(`CREATE ROLE ${loginRole} LOGIN PASSWORD '${password}' NOINHERIT NOBYPASSRLS`);
    await pool.query(`GRANT qigong_api_runtime TO ${loginRole}`);
    url.username = loginRole;
    url.password = password;
    runtimePool = new pg.Pool({ connectionString: url.toString() });
    const global = await pool.query<{ id: string }>(
      `INSERT INTO core.regions (code, region_type, name_zh_tw, name_en)
       VALUES ('telegram-global', 'global', '全球', 'Global') RETURNING id`
    );
    const country = await pool.query<{ id: string }>(
      `INSERT INTO core.regions (parent_region_id, code, region_type, name_zh_tw, name_en)
       VALUES ($1, 'telegram-country', 'country', '台灣', 'Taiwan') RETURNING id`,
      [global.rows[0]!.id]
    );
    const region = await pool.query<{ id: string }>(
      `INSERT INTO core.regions (parent_region_id, code, region_type, name_zh_tw, name_en)
       VALUES ($1, 'tw-general', 'operational', '測試地區', 'Pilot') RETURNING id`,
      [country.rows[0]!.id]
    );
    regionId = region.rows[0]!.id;
    const otherCountries = [
      ['my', 'Malaysia', '馬來西亞'],
      ['sg', 'Singapore', '新加坡'],
      ['hk', 'Hong Kong', '香港'],
      ['other', 'Other', '其它']
    ];
    for (const [code, nameEn, nameZh] of otherCountries) {
      await pool.query(
        `INSERT INTO core.regions (parent_region_id, code, region_type, name_zh_tw, name_en)
         VALUES ($1, $2, 'country', $3, $4)`,
        [global.rows[0]!.id, code, nameZh, nameEn]
      );
    }
    await pool.query(
      `INSERT INTO core.regions (parent_region_id, code, region_type, name_zh_tw, name_en)
       SELECT id, code || '-general', 'operational', name_zh_tw || '地區', name_en || ' Region'
       FROM core.regions WHERE code IN ('my', 'sg', 'hk', 'other')`
    );
  });

  afterAll(async () => {
    await runtimePool.end();
    await pool.query(`DROP OWNED BY ${loginRole}`);
    await pool.query(`DROP ROLE ${loginRole}`);
    await pool.end();
    const maintenance = new pg.Client({ connectionString: databaseUrl });
    await maintenance.connect();
    await maintenance.query(`DROP DATABASE ${databaseName}`);
    await maintenance.end();
  });

  it('rejects unauthenticated updates and deduplicates signed private requests', async () => {
    const app = buildApp({
      pool: runtimePool,
      logger: false,
      telegramOnboarding: {
        botToken: '123456:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        webhookSecret: secret,
        regionCode: 'tw-general',
        sendMessage
      }
    });
    const url = '/telegram/onboarding/webhook';
    const signed = { 'x-telegram-bot-api-secret-token': secret };
    expect(
      (await app.inject({ method: 'POST', url, payload: update(100, 12345) })).statusCode
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: { 'x-telegram-bot-api-secret-token': 'incorrect' },
          payload: update(100, 12345)
        })
      ).statusCode
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: signed,
          payload: { update_id: 'forged', message: {} }
        })
      ).statusCode
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: signed,
          payload: update(101, 12345, 'group')
        })
      ).statusCode
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: signed,
          payload: update(102, 12345, 'private', 'hello')
        })
      ).statusCode
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url, headers: signed, payload: update(103, 12345) }))
        .statusCode
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url, headers: signed, payload: update(103, 12345) }))
        .statusCode
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: signed,
          payload: update(104, 12345, 'private', '/apply')
        })
      ).statusCode
    ).toBe(200);
    const beforeSubmission = await pool.query<{ count: string }>(
      `SELECT count(*) FROM identity.onboarding_applications WHERE platform = 'telegram'`
    );
    expect(Number(beforeSubmission.rows[0]!.count)).toBe(0);
    expect(sendMessage).toHaveBeenCalledTimes(3);
    const linkText =
      sendMessage.mock.calls.find(([, text]) => text.includes('/telegram/apply#'))?.[1] ?? '';
    const token = linkText.match(/\/telegram\/apply#([A-Za-z0-9_-]{43})/)?.[1];
    expect(token).toBeTruthy();
    const submit = (body: Record<string, string>) =>
      app.inject({
        method: 'POST',
        url: '/telegram/onboarding/apply',
        headers: { origin: 'https://checkin.baiyinqigong.org' },
        payload: body
      });
    const details = {
      token: token!,
      name: 'True Learner',
      email: 'learner@example.com',
      phone: '+886912345678',
      region: 'tw-general'
    };
    expect((await submit({ ...details, phone: '0912345678' })).statusCode).toBe(400);
    expect(
      (await app.inject({ method: 'POST', url: '/telegram/onboarding/apply', payload: details }))
        .statusCode
    ).toBe(403);
    const submitted = await submit(details);
    expect(submitted.statusCode, submitted.body).toBe(200);
    expect((await submit(details)).statusCode).toBe(409);
    const applications = await pool.query<{ status: string; requested_region_id: string }>(
      `SELECT status, requested_region_id FROM identity.onboarding_applications
       WHERE platform = 'telegram' AND external_subject_id = '12345'`
    );
    expect(applications.rows).toEqual([{ status: 'pending', requested_region_id: regionId }]);
    const detailsRow = await pool.query<{
      learner_name: string;
      website_email: string;
      phone_e164: string;
    }>(
      `SELECT learner_name, website_email, phone_e164 FROM identity.onboarding_applications
       WHERE platform = 'telegram' AND external_subject_id = '12345'`
    );
    expect(detailsRow.rows).toEqual([
      {
        learner_name: 'True Learner',
        website_email: 'learner@example.com',
        phone_e164: '+886912345678'
      }
    ]);
    const formPage = await app.inject({ method: 'GET', url: '/telegram/apply' });
    expect(formPage.statusCode).toBe(200);
    expect(formPage.body).toContain('白雁官網註冊 Email');
    expect(formPage.body).toContain('馬來西亞');
    expect(formPage.headers['cache-control']).toBe('no-store');
    expect(formPage.headers['referrer-policy']).toBe('no-referrer');
    const choices = await pool.query<{ code: string }>(
      `SELECT code FROM core.regions WHERE code IN ('tw-general', 'my-general', 'sg-general', 'hk-general', 'other-general') ORDER BY code`
    );
    expect(choices.rows.map(({ code }) => code)).toEqual([
      'hk-general',
      'my-general',
      'other-general',
      'sg-general',
      'tw-general'
    ]);
    const events = await pool.query<{ update_id: string }>(
      `SELECT update_id FROM platform.telegram_onboarding_updates ORDER BY update_id`
    );
    expect(events.rows.map((row) => Number(row.update_id))).toEqual([103, 104]);
    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(sendMessage.mock.calls.every(([chatId]) => chatId === 12345)).toBe(true);
    expect(
      (await app.inject({ method: 'POST', url, headers: signed, payload: update(103, 98765) }))
        .statusCode
    ).toBe(503);
    const afterCollision = await pool.query<{ count: string }>(
      `SELECT count(*) FROM identity.onboarding_applications WHERE platform = 'telegram'`
    );
    expect(Number(afterCollision.rows[0]!.count)).toBe(1);
    await app.close();
  });

  it('permits only approved active Telegram learners to check in once per practice date', async () => {
    const app = buildApp({
      pool: runtimePool,
      logger: false,
      telegramOnboarding: {
        botToken: '123456:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        webhookSecret: secret,
        regionCode: 'tw-general',
        sendMessage
      }
    });
    const signed = { 'x-telegram-bot-api-secret-token': secret };
    const webhook = '/telegram/onboarding/webhook';
    const attempt = await app.inject({
      method: 'POST',
      url: webhook,
      headers: signed,
      payload: update(200, 54321, 'private', '/checkin')
    });
    expect(attempt.statusCode).toBe(200);
    expect(sendMessage.mock.calls.at(-1)?.[1]).toContain('尚未通過');

    const reviewer = await pool.query<{ id: string }>(
      `INSERT INTO admin.principals (oidc_issuer, oidc_subject, display_name)
       VALUES ('https://admin.example.com', 'checkin-reviewer', 'Reviewer') RETURNING id`
    );
    const person = await pool.query<{ id: string }>(
      `INSERT INTO identity.people (preferred_name, membership_status)
       VALUES ('Test Learner', 'pending') RETURNING id`
    );
    const identity = await pool.query<{ id: string }>(
      `INSERT INTO identity.platform_identities (person_id, platform, external_subject_id, display_name)
       VALUES ($1, 'telegram', '54321', 'Test Learner') RETURNING id`,
      [person.rows[0]!.id]
    );
    await pool.query(
      `INSERT INTO core.person_region_assignments
       (person_id, region_id, assignment_type, valid_from, assigned_by_principal_id)
       VALUES ($1, $2, 'primary', CURRENT_DATE - 1, $3)`,
      [person.rows[0]!.id, regionId, reviewer.rows[0]!.id]
    );
    await pool.query(
      `INSERT INTO identity.person_interaction_channels
       (person_id, platform_identity_id, activation_source, activated_by_principal_id)
       VALUES ($1, $2, 'onboarding', $3)`,
      [person.rows[0]!.id, identity.rows[0]!.id, reviewer.rows[0]!.id]
    );
    const application = await pool.query<{ id: string }>(
      `INSERT INTO identity.onboarding_applications
       (platform, external_subject_id, display_name, requested_region_id, learner_name,
        website_email, phone_e164)
       VALUES ('telegram', '54321', 'Test Learner', $1, 'Test Learner', 'learner@example.com', '+886912345678') RETURNING id`,
      [regionId]
    );
    await pool.query(
      `UPDATE identity.onboarding_applications SET status = 'approved', person_id = $1,
       decided_by_principal_id = $2, decided_at = CURRENT_TIMESTAMP WHERE id = $3`,
      [person.rows[0]!.id, reviewer.rows[0]!.id, application.rows[0]!.id]
    );

    const ready = await app.inject({
      method: 'POST',
      url: webhook,
      headers: signed,
      payload: update(201, 54321, 'private', '/checkin')
    });
    expect(ready.statusCode).toBe(200);
    const session = await app.inject({
      method: 'POST',
      url: '/telegram/workspace/session',
      headers: { origin: 'https://checkin.baiyinqigong.org' },
      payload: { initData: signMiniapp('123456:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 54321) }
    });
    expect(session.statusCode).toBe(200);
    const token = session.json<{ token: string }>().token;
    expect(token).toBeTruthy();
    const headers = { origin: 'https://checkin.baiyinqigong.org' };
    const methods = await app.inject({
      method: 'POST',
      url: '/telegram/checkin/methods',
      headers,
      payload: { token }
    });
    expect(methods.statusCode).toBe(200);
    expect(methods.json().methods).toHaveLength(26);
    expect(
      methods.json().methods.find((method: { code: string }) => method.code === 'dayan_chu')
    ).toMatchObject({ name_en: 'EnerQi Beginner', parent_name_en: 'EnerQi' });
    const methodRows = methods.json().methods as Array<{
      code: string;
      parent_code: string | null;
      parent_name_zh_tw: string | null;
    }>;
    const families: Record<string, string[]> = {
      dayan: ['dayan_chu', 'dayan_gao'],
      wuqinxi: ['wuqinxi_he', 'wuqinxi_yuan', 'wuqinxi_hu', 'wuqinxi_xiong', 'wuqinxi_lu'],
      huichun: ['huichun_chu', 'huichun_zhong'],
      guishou: ['guishou_bagua', 'guishou_qiankun', 'guishou_fengxiang_guishuo'],
      zhengyang: ['zhengyang_morning', 'zhengyang_night'],
      jinggong: [
        'jinggong_zhoutian',
        'jinggong_qixing',
        'jinggong_songjing',
        'jinggong_guwo',
        'jinggong_wuling',
        'jinggong_longqiandi'
      ]
    };
    for (const [parent, children] of Object.entries(families)) {
      expect(methodRows.filter((row) => row.parent_code === parent).map((row) => row.code)).toEqual(
        children
      );
      expect(methodRows.find((row) => row.parent_code === parent)?.parent_name_zh_tw).toBeTruthy();
    }
    expect(methodRows.filter((row) => row.parent_code === null)).toHaveLength(6);
    const codes = methodRows.map((row) => row.code);
    expect(codes.indexOf('wujing_shenghua')).toBeGreaterThan(
      codes.indexOf('guishou_fengxiang_guishuo')
    );
    expect(codes.indexOf('wujing_shenghua')).toBeLessThan(codes.indexOf('zhengyang_morning'));
    const history = (value: string | undefined) =>
      app.inject({
        method: 'POST',
        url: '/telegram/checkin/history',
        headers,
        payload: { token: value }
      });
    expect((await history(undefined)).statusCode).toBe(400);
    expect((await history('a'.repeat(43))).statusCode).toBe(403);
    const initial = await history(token);
    const initialFailure =
      initial.statusCode !== 200
        ? await diagnoseHistoryAfterResponse(pool, token, person.rows[0]!.id)
        : undefined;
    expect(initial.statusCode, JSON.stringify(initialFailure)).toBe(200);
    expect(initial.json().entries).toEqual([]);
    expect(initial.json().currentStreak).toBe(0);
    // Validate diagnostic projection after the initial request, without delaying that request.
    const invalidDiagnostic = await diagnoseHistoryAfterResponse(
      pool,
      'a'.repeat(43),
      person.rows[0]!.id
    );
    expect(invalidDiagnostic).toMatchObject({
      phase: 'after_history_response_read_only_transaction',
      originalRequestTransaction: false,
      available: true,
      tokenFound: false,
      tokenMatchesExpectedPerson: false
    });
    const validDiagnostic = await diagnoseHistoryAfterResponse(pool, token, person.rows[0]!.id);
    expect(validDiagnostic).toMatchObject({
      phase: 'after_history_response_read_only_transaction',
      originalRequestTransaction: false,
      available: true,
      tokenFound: true,
      tokenMatchesExpectedPerson: true,
      personActive: true,
      identityUnrevoked: true,
      applicationApproved: true,
      channelFound: true,
      channelOpen: true
    });
    const diagnosticText = JSON.stringify([invalidDiagnostic, validDiagnostic]);
    for (const forbidden of [
      token,
      'a'.repeat(43),
      ...[token, 'a'.repeat(43)].map((value) => createHash('sha256').update(value).digest('hex')),
      person.rows[0]!.id,
      identity.rows[0]!.id,
      'Test Learner',
      'learner@example.com',
      '+886912345678'
    ])
      expect(diagnosticText.includes(forbidden)).toBe(false);
    const submit = (methodCodes: string[]) =>
      app.inject({
        method: 'POST',
        url: '/telegram/checkin/submit',
        headers,
        payload: { token, methods: methodCodes, makeup: false }
      });
    expect((await submit(['unknown-method'])).statusCode).toBe(409);
    const completed = await submit(['dayan_chu']);
    expect(completed.statusCode, completed.body).toBe(200);
    expect(completed.json().entryKind).toBe('regular');
    expect((await submit(['dayan_chu'])).statusCode).toBe(409);
    const recorded = await history(token);
    expect(recorded.statusCode, recorded.body).toBe(200);
    expect(recorded.json().entries[0].method_codes).toEqual(['dayan_chu']);
    expect(recorded.json().entries[0].editable).toBe(true);
    expect(recorded.json().currentStreak).toBe(1);
    expect(recorded.json().totalDays).toBe(1);
    const englishHistory = await app.inject({
      method: 'POST',
      url: '/telegram/checkin/history',
      headers,
      payload: { token, locale: 'en' }
    });
    const englishName = await pool.query<{ name_en: string }>(
      "SELECT name_en FROM core.practice_methods WHERE code='dayan_chu'"
    );
    expect(englishHistory.json().entries[0].method_names).toEqual([englishName.rows[0]!.name_en]);
    const checkinId: string = recorded.json().entries[0].id;
    const correct = (value: string | undefined, id: string, codes: string[]) =>
      app.inject({
        method: 'POST',
        url: '/telegram/checkin/correct',
        headers,
        payload: { token: value, checkinId: id, methods: codes }
      });
    expect((await correct('a'.repeat(43), checkinId, ['dayan_gao'])).statusCode).toBe(409);
    expect((await correct(token, randomUUID(), ['dayan_gao'])).statusCode).toBe(409);
    expect((await correct(token, checkinId, ['dayan_gao', 'dayan_gao'])).statusCode).toBe(409);
    expect((await history(token)).json().entries[0].method_codes).toEqual(['dayan_chu']);
    expect((await correct(token, checkinId, ['dayan_gao'])).statusCode).toBe(200);
    expect((await history(token)).json().entries[0].method_codes).toEqual(['dayan_gao']);
    const anotherLink = await app.inject({
      method: 'POST',
      url: webhook,
      headers: signed,
      payload: update(202, 54321, 'private', '/checkin')
    });
    expect(anotherLink.statusCode).toBe(200);
    const secondToken = (
      await app.inject({
        method: 'POST',
        url: '/telegram/workspace/session',
        headers: { origin: 'https://checkin.baiyinqigong.org' },
        payload: { initData: signMiniapp('123456:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 54321) }
      })
    ).json<{ token: string }>().token;
    expect(secondToken).toBeTruthy();
    const duplicateDay = await app.inject({
      method: 'POST',
      url: '/telegram/checkin/submit',
      headers,
      payload: { token: secondToken, methods: ['dayan_gao'], makeup: false }
    });
    expect(duplicateDay.statusCode).toBe(409);
    expect((await correct(secondToken, checkinId, ['dayan_chu'])).statusCode).toBe(200);
    await pool.query(
      `UPDATE core.checkins SET practice_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei')::date - 2
       WHERE id = $1`,
      [checkinId]
    );
    expect((await correct(secondToken, checkinId, ['dayan_gao'])).statusCode).toBe(409);
    const stale = await history(secondToken);
    expect(stale.json().entries[0].editable).toBe(false);
    expect(stale.json().currentStreak).toBe(0);
    await pool.query(
      `UPDATE core.checkins SET practice_date = (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei')::date
       WHERE id = $1`,
      [checkinId]
    );
    await pool.query(
      'UPDATE identity.person_interaction_channels SET valid_to = CURRENT_TIMESTAMP WHERE person_id = $1',
      [person.rows[0]!.id]
    );
    const inactiveChannel = await app.inject({
      method: 'POST',
      url: webhook,
      headers: signed,
      payload: update(203, 54321, 'private', '/checkin')
    });
    expect(inactiveChannel.statusCode).toBe(200);
    expect(sendMessage.mock.calls.at(-1)?.[1]).toContain('主要打卡管道');
    expect((await history(secondToken)).statusCode).toBe(403);
    expect((await correct(secondToken, checkinId, ['dayan_gao'])).statusCode).toBe(409);
    const saved = await pool.query<{ code: string }>(
      `SELECT method.code FROM core.checkins checkin
       JOIN core.checkin_method_selections selection ON selection.checkin_id = checkin.id
       JOIN core.practice_methods method ON method.id = selection.practice_method_id
       WHERE checkin.person_id = $1`,
      [person.rows[0]!.id]
    );
    expect(saved.rows).toEqual([{ code: 'dayan_chu' }]);
    await app.close();
  });

  it('persists private Telegram language choices and requires a valid identity-bound link for page changes', async () => {
    const replies = vi.fn<(chatId: number, text: string) => Promise<void>>(async () => {});
    const app = buildApp({
      pool: runtimePool,
      logger: false,
      telegramOnboarding: {
        botToken: '123456:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        webhookSecret: secret,
        regionCode: 'tw-general',
        sendMessage: replies
      }
    });
    try {
      const webhook = (
        id: number,
        text: string,
        headers = { 'x-telegram-bot-api-secret-token': secret },
        chatType = 'private'
      ) =>
        app.inject({
          method: 'POST',
          url: '/telegram/onboarding/webhook',
          headers,
          payload: update(id, 77777, chatType, text)
        });
      expect(
        (await webhook(300, '/language en', { 'x-telegram-bot-api-secret-token': 'wrong' }))
          .statusCode
      ).toBe(401);
      expect((await webhook(301, '/language en', undefined, 'group')).statusCode).toBe(200);
      expect(
        (
          await pool.query(
            "SELECT * FROM platform.identity_preferences WHERE external_subject_id='77777'"
          )
        ).rowCount
      ).toBe(0);
      expect((await webhook(302, '/language en')).statusCode).toBe(200);
      expect(replies.mock.calls.at(-1)?.[1]).toContain('Language set to English');
      expect((await webhook(303, '/start')).statusCode).toBe(200);
      const text = replies.mock.calls.at(-1)?.[1] ?? '';
      expect(text).toContain('Within 30 minutes');
      const token = text.match(/apply\?lang=en#([A-Za-z0-9_-]{43})/)?.[1];
      expect(token).toBeTruthy();
      const preference = (
        value: string | undefined,
        locale: string,
        origin = 'https://checkin.baiyinqigong.org'
      ) =>
        app.inject({
          method: 'POST',
          url: '/telegram/preferences/language',
          headers: { origin },
          payload: { token: value, locale }
        });
      expect((await preference(token, 'zh_TW', 'https://attacker.example')).statusCode).toBe(403);
      expect((await preference(token, 'fr')).statusCode).toBe(400);
      expect((await preference('x'.repeat(43), 'zh_TW')).statusCode).toBe(403);
      expect((await preference(token, 'zh_TW')).statusCode).toBe(200);
      const replyCount = replies.mock.calls.length;
      expect((await webhook(302, '/language en')).statusCode).toBe(200);
      expect(replies.mock.calls).toHaveLength(replyCount);
      expect(
        (
          await pool.query<{ locale: string }>(
            "SELECT locale FROM platform.identity_preferences WHERE platform='telegram' AND external_subject_id='77777'"
          )
        ).rows
      ).toEqual([{ locale: 'zh_TW' }]);
      expect((await preference(token, 'zh_CN')).statusCode).toBe(200);
      expect((await webhook(304, '/language zh_CN')).statusCode).toBe(200);
      expect(replies.mock.calls.at(-1)?.[1]).toContain('已切换简体中文');
      expect((await webhook(305, '/start')).statusCode).toBe(200);
      expect(replies.mock.calls.at(-1)?.[1]).toContain('先前的申请连结仍有效');
      for (const [id, text] of [
        [306, '/language zh_CN'],
        [307, '/start']
      ] as const)
        expect(
          (
            await app.inject({
              method: 'POST',
              url: '/telegram/onboarding/webhook',
              headers: { 'x-telegram-bot-api-secret-token': secret },
              payload: update(id, 77778, 'private', text)
            })
          ).statusCode
        ).toBe(200);
      expect(replies.mock.calls.at(-1)?.[1]).toMatch(/apply\?lang=zh_CN#[A-Za-z0-9_-]{43}/);
      const count = replies.mock.calls.length;
      expect((await webhook(304, '/language en')).statusCode).toBe(200);
      expect(replies.mock.calls).toHaveLength(count);
      expect(
        (
          await pool.query(
            "SELECT locale FROM platform.identity_preferences WHERE platform='telegram' AND external_subject_id='77777'"
          )
        ).rows
      ).toEqual([{ locale: 'zh_CN' }]);
      expect((await app.inject('/telegram/checkin?lang=zh_CN')).body).toContain(
        '<html lang="zh-Hans">'
      );
      await pool.query(
        "UPDATE platform.telegram_application_links SET expires_at=CURRENT_TIMESTAMP-INTERVAL '1 second' WHERE telegram_user_id='77777'"
      );
      expect((await preference(token, 'en')).statusCode).toBe(403);
      expect((await app.inject({ method: 'GET', url: '/telegram/apply?lang=en' })).body).toContain(
        '<html lang="en">'
      );
      expect(
        (await app.inject({ method: 'GET', url: '/telegram/checkin?lang=en' })).body
      ).toContain('Practice check-in');
      expect(
        (await app.inject({ method: 'GET', url: '/telegram/checkin?lang=fr' })).body
      ).toContain('<html lang="zh-Hant">');
      await expect(
        runtimePool.query('SELECT * FROM platform.identity_preferences')
      ).rejects.toThrow('permission denied');
    } finally {
      await app.close();
    }
  });

  it('uses the learner practice timezone to enforce the noon makeup deadline', async () => {
    const app = buildApp({
      pool: runtimePool,
      logger: false,
      telegramOnboarding: {
        botToken: '123456:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        webhookSecret: secret,
        regionCode: 'tw-general',
        sendMessage
      }
    });
    const principal = await pool.query<{ id: string }>(
      `INSERT INTO admin.principals (oidc_issuer, oidc_subject, display_name)
       VALUES ('https://admin.example.com', 'timezone-reviewer', 'Timezone Reviewer') RETURNING id`
    );
    expect(principal.rows).toHaveLength(1);
    const person = await pool.query<{ id: string }>(
      `INSERT INTO identity.people (preferred_name, practice_timezone, membership_status)
       VALUES ('Timezone Learner', 'Pacific/Honolulu', 'pending') RETURNING id`
    );
    const identity = await pool.query<{ id: string }>(
      `INSERT INTO identity.platform_identities (person_id, platform, external_subject_id)
       VALUES ($1, 'telegram', '54322') RETURNING id`,
      [person.rows[0]!.id]
    );
    await pool.query(
      `INSERT INTO core.person_region_assignments
       (person_id, region_id, assignment_type, valid_from, assigned_by_principal_id)
       VALUES ($1, $2, 'primary', CURRENT_DATE - 3, $3)`,
      [person.rows[0]!.id, regionId, principal.rows[0]!.id]
    );
    await pool.query(
      `INSERT INTO identity.person_interaction_channels
       (person_id, platform_identity_id, activation_source, activated_by_principal_id)
       VALUES ($1, $2, 'onboarding', $3)`,
      [person.rows[0]!.id, identity.rows[0]!.id, principal.rows[0]!.id]
    );
    const application = await pool.query<{ id: string }>(
      `INSERT INTO identity.onboarding_applications
       (platform, external_subject_id, display_name, requested_region_id, learner_name,
        website_email, phone_e164)
       VALUES ('telegram', '54322', 'Timezone Learner', $1, 'Timezone Learner', 'tz@example.com', '+886912345680') RETURNING id`,
      [regionId]
    );
    await pool.query(
      `UPDATE identity.onboarding_applications SET status = 'approved', person_id = $1,
       decided_by_principal_id = $2, decided_at = CURRENT_TIMESTAMP WHERE id = $3`,
      [person.rows[0]!.id, principal.rows[0]!.id, application.rows[0]!.id]
    );
    const signed = { 'x-telegram-bot-api-secret-token': secret };
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/telegram/onboarding/webhook',
          headers: signed,
          payload: update(204, 54322, 'private', '/checkin')
        })
      ).statusCode
    ).toBe(200);
    const token = (
      await app.inject({
        method: 'POST',
        url: '/telegram/workspace/session',
        headers: { origin: 'https://checkin.baiyinqigong.org' },
        payload: { initData: signMiniapp('123456:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 54322) }
      })
    ).json<{ token: string }>().token;
    const someoneElse = await pool.query<{ id: string; person_id: string }>(
      `WITH other_person AS (
         INSERT INTO identity.people(preferred_name,practice_timezone,membership_status)
         VALUES('Synthetic ownership fixture','UTC','pending') RETURNING id
       ), other_identity AS (
         INSERT INTO identity.platform_identities(person_id,platform,external_subject_id)
         SELECT id,'telegram','54323' FROM other_person RETURNING id,person_id
       ), other_assignment AS (
         INSERT INTO core.person_region_assignments(person_id,region_id,assignment_type,valid_from,assigned_by_principal_id)
         SELECT id,$1,'primary',CURRENT_DATE-3,$2 FROM other_person RETURNING id,person_id
       ) INSERT INTO core.checkins(person_id,submitted_via_identity_id,practice_date,practice_timezone,entry_kind,region_assignment_id)
         SELECT p.id,i.id,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date,'UTC','regular',a.id
         FROM other_person p JOIN other_identity i ON i.person_id=p.id
         JOIN other_assignment a ON a.person_id=p.id RETURNING id,person_id`,
      [regionId, principal.rows[0]!.id]
    );
    expect(someoneElse.rows).toHaveLength(1);
    expect(someoneElse.rows[0]!.person_id === person.rows[0]!.id).toBe(false);
    const otherSelection = await pool.query(
      `INSERT INTO core.checkin_method_selections(checkin_id,practice_method_id)
       SELECT $1,id FROM core.practice_methods WHERE code='dayan_chu'`,
      [someoneElse.rows[0]!.id]
    );
    expect(otherSelection.rowCount).toBe(1);
    const otherCorrection = await app.inject({
      method: 'POST',
      url: '/telegram/checkin/correct',
      headers: { origin: 'https://checkin.baiyinqigong.org' },
      payload: { token, checkinId: someoneElse.rows[0]!.id, methods: ['dayan_gao'] }
    });
    expect(otherCorrection.statusCode).toBe(409);
    const response = await app.inject({
      method: 'POST',
      url: '/telegram/checkin/submit',
      headers: { origin: 'https://checkin.baiyinqigong.org' },
      payload: { token, methods: ['dayan_chu'], makeup: true }
    });
    const clock = await pool.query<{ before_noon: boolean; expected_date: string }>(
      `SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Pacific/Honolulu')::time < TIME '12:00' AS before_noon,
              ((CURRENT_TIMESTAMP AT TIME ZONE 'Pacific/Honolulu')::date - 1)::text AS expected_date`
    );
    if (clock.rows[0]!.before_noon) {
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().practiceDate).toBe(clock.rows[0]!.expected_date);
    } else {
      expect(response.statusCode).toBe(409);
    }
    await app.close();
  });

  it('presents /language inline options and saves clicked language callbacks idempotently', async () => {
    const replies = vi.fn<
      (
        chatId: number,
        text: string,
        buttons?: ReadonlyArray<{ text: string; url: string; webApp?: boolean }>
      ) => Promise<void>
    >(async () => {});
    const languageButtons = vi.fn<
      (
        chatId: number,
        text: string,
        buttons: ReadonlyArray<{ text: string; callbackData: string }>
      ) => Promise<void>
    >(async () => {});
    const answers = vi.fn<(callbackQueryId: string, text?: string) => Promise<void>>(
      async () => {}
    );
    const app = buildApp({
      pool: runtimePool,
      logger: false,
      telegramOnboarding: {
        botToken: '123456:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        webhookSecret: secret,
        regionCode: 'tw-general',
        sendMessage: replies,
        sendLanguageButtons: languageButtons,
        answerCallbackQuery: answers
      }
    });
    try {
      const pickerResponse = await app.inject({
        method: 'POST',
        url: '/telegram/onboarding/webhook',
        headers: { 'x-telegram-bot-api-secret-token': secret },
        payload: update(401, 77779, 'private', '/language')
      });
      expect(pickerResponse.statusCode).toBe(200);
      expect(languageButtons).toHaveBeenCalledWith(77779, expect.any(String), [
        { text: 'English', callbackData: 'lang:en' },
        { text: '繁體中文', callbackData: 'lang:zh_TW' },
        { text: '简体中文', callbackData: 'lang:zh_CN' }
      ]);

      const click = (updateId: number, data: string, overrides?: Record<string, unknown>) =>
        app.inject({
          method: 'POST',
          url: '/telegram/onboarding/webhook',
          headers: { 'x-telegram-bot-api-secret-token': secret },
          payload: {
            update_id: updateId,
            callback_query: {
              id: `cb_${updateId}`,
              from: { id: 77779, is_bot: false, first_name: 'Test Learner' },
              message: {
                chat: { id: 77779, type: 'private' },
                from: { id: 123456, is_bot: true },
                message_id: 10,
                date: 1700000000
              },
              data,
              ...overrides
            }
          }
        });

      expect((await click(402, 'lang:zh_CN')).statusCode).toBe(200);
      expect(answers).toHaveBeenCalledWith('cb_402');
      expect(replies.mock.calls.at(-1)?.[1]).toContain('已切换简体中文');
      expect(
        (
          await pool.query(
            "SELECT locale FROM platform.identity_preferences WHERE platform='telegram' AND external_subject_id='77779'"
          )
        ).rows
      ).toEqual([{ locale: 'zh_CN' }]);

      const replyCount = replies.mock.calls.length;
      expect((await click(402, 'lang:en')).statusCode).toBe(200);
      expect(replies.mock.calls).toHaveLength(replyCount);
      expect((await click(403, 'lang:en')).statusCode).toBe(200);
      expect(replies.mock.calls.at(-1)?.[1]).toContain('Language set to English');
    } finally {
      await app.close();
    }
  });
});

describe('telegram /language interactive picker webhook unit behavior', () => {
  const secret = 'unit_telegram_onboarding_secret';
  const botToken = '123456:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

  const makeMockPool = (changedResponses: boolean[]) => {
    const localeQueries: Array<{ sql: string; values: readonly unknown[] }> = [];
    const connect = vi.fn(async () => ({
      query: async (sql: string, values: readonly unknown[] = []) => {
        if (sql.includes('set_telegram_locale_from_update')) {
          localeQueries.push({ sql, values });
          return { rows: [{ changed: changedResponses.shift() ?? true }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => {}
    }));
    const pool = { connect } as unknown as Pool;
    return { pool, localeQueries, connect };
  };

  it('sends 3 clickable inline options for /language and persists callback selections even if answerCallbackQuery fails', async () => {
    const { pool, localeQueries, connect } = makeMockPool([true, false, true]);
    const sendMessage = vi.fn<
      (
        chatId: number,
        text: string,
        buttons?: ReadonlyArray<{ text: string; url: string; webApp?: boolean }>
      ) => Promise<void>
    >(async () => {});
    const sendLanguageButtons = vi.fn<
      (
        chatId: number,
        text: string,
        buttons: ReadonlyArray<{ text: string; callbackData: string }>
      ) => Promise<void>
    >(async () => {});
    const answerCallbackQuery = vi
      .fn<(callbackQueryId: string, text?: string) => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('telegram timeout'));

    const app = buildApp({
      pool,
      logger: false,
      telegramOnboarding: {
        botToken,
        webhookSecret: secret,
        regionCode: 'tw-general',
        sendMessage,
        sendLanguageButtons,
        answerCallbackQuery
      }
    });
    try {
      const postUpdate = (payload: Record<string, unknown>) =>
        app.inject({
          method: 'POST',
          url: '/telegram/onboarding/webhook',
          headers: { 'x-telegram-bot-api-secret-token': secret },
          payload
        });

      const bare = await postUpdate({
        update_id: 10,
        message: {
          chat: { id: 9001, type: 'private' },
          from: { id: 9001, first_name: 'Learner' },
          text: '/language'
        }
      });
      expect(bare.statusCode).toBe(200);
      expect(sendLanguageButtons).toHaveBeenCalledWith(9001, '請選擇介面語言：', [
        { text: 'English', callbackData: 'lang:en' },
        { text: '繁體中文', callbackData: 'lang:zh_TW' },
        { text: '简体中文', callbackData: 'lang:zh_CN' }
      ]);
      const bareRetry = await postUpdate({
        update_id: 10,
        message: {
          chat: { id: 9001, type: 'private' },
          from: { id: 9001, first_name: 'Learner' },
          text: '/language'
        }
      });
      expect(bareRetry.statusCode).toBe(200);
      expect(sendLanguageButtons).toHaveBeenCalledTimes(1);
      expect(sendMessage).not.toHaveBeenCalled();

      const selectEn = await postUpdate({
        update_id: 11,
        callback_query: {
          id: 'cb-11',
          from: { id: 9001, is_bot: false, first_name: 'Learner' },
          message: {
            chat: { id: 9001, type: 'private' },
            from: { id: 123456, is_bot: true },
            message_id: 50,
            date: 1700000000
          },
          data: 'lang:en'
        }
      });
      expect(selectEn.statusCode).toBe(200);
      expect(localeQueries.at(-1)?.values).toEqual([11, '9001', 'en']);
      expect(answerCallbackQuery).toHaveBeenCalledWith('cb-11');
      expect(sendMessage).toHaveBeenLastCalledWith(
        9001,
        'Language set to English. Send /start to apply or /checkin to practice.'
      );

      // Duplicate update_id (DB returns changed: false) answers callback without re-notifying.
      const duplicate = await postUpdate({
        update_id: 11,
        callback_query: {
          id: 'cb-11-dup',
          from: { id: 9001, is_bot: false, first_name: 'Learner' },
          message: {
            chat: { id: 9001, type: 'private' },
            from: { id: 123456, is_bot: true },
            message_id: 50,
            date: 1700000000
          },
          data: 'lang:zh_TW'
        }
      });
      expect(duplicate.statusCode).toBe(200);
      expect(answerCallbackQuery).toHaveBeenCalledWith('cb-11-dup');
      expect(sendMessage).toHaveBeenCalledTimes(1);

      // Even if answerCallbackQuery fails after SQL commit, confirmation text still sends cleanly.
      const selectCn = await postUpdate({
        update_id: 12,
        callback_query: {
          id: 'cb-12',
          from: { id: 9001, is_bot: false, first_name: 'Learner' },
          message: {
            chat: { id: 9001, type: 'private' },
            from: { id: 123456, is_bot: true },
            message_id: 50,
            date: 1700000000
          },
          data: 'lang:zh_CN'
        }
      });
      expect(selectCn.statusCode).toBe(200);
      expect(localeQueries.at(-1)?.values).toEqual([12, '9001', 'zh_CN']);
      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(sendMessage).toHaveBeenLastCalledWith(
        9001,
        '已切换简体中文。输入 /start 申请或 /checkin 打卡。'
      );

      // Single-field mutations from a valid callback and wrong webhook secret must never touch SQL.
      const priorQueries = localeQueries.length;
      const priorConnects = connect.mock.calls.length;
      const validCallback = () => ({
        id: 'cb-base',
        from: { id: 9001, is_bot: false, first_name: 'Learner' },
        message: {
          chat: { id: 9001, type: 'private' },
          from: { id: 123456, is_bot: true },
          message_id: 50,
          date: 1700000000
        },
        data: 'lang:en'
      });
      const mutate = (fn: (cb: Record<string, unknown>) => void) => {
        const cb = validCallback() as Record<string, unknown>;
        fn(cb);
        return cb;
      };
      for (const badCallback of [
        mutate((cb) => {
          (cb.message as Record<string, unknown>).chat = { id: -100, type: 'group' };
        }),
        mutate((cb) => {
          (cb.message as Record<string, unknown>).from = { id: 999999, is_bot: true };
        }),
        mutate((cb) => {
          (cb.message as Record<string, unknown>).from = { id: 123456, is_bot: false };
        }),
        mutate((cb) => {
          cb.from = { id: 9001, is_bot: true, first_name: 'Bot' };
        }),
        mutate((cb) => {
          (cb.message as Record<string, unknown>).forward_date = 1700000000;
        }),
        mutate((cb) => {
          delete cb.message;
          cb.inline_message_id = 'inline-1';
        }),
        mutate((cb) => {
          cb.data = 'lang:fr';
        })
      ]) {
        expect(
          (
            await postUpdate({
              update_id: 13,
              callback_query: badCallback
            })
          ).statusCode
        ).toBe(200);
      }
      const wrongSecret = await app.inject({
        method: 'POST',
        url: '/telegram/onboarding/webhook',
        headers: { 'x-telegram-bot-api-secret-token': 'wrong-secret' },
        payload: { update_id: 14, callback_query: validCallback() }
      });
      expect(wrongSecret.statusCode).toBe(401);
      expect(localeQueries).toHaveLength(priorQueries);
      expect(connect).toHaveBeenCalledTimes(priorConnects);

      // Confirmation sendMessage failure after commit still returns 200 without triggering retries.
      sendMessage.mockRejectedValueOnce(new Error('telegram unavailable'));
      const sendFailed = await postUpdate({
        update_id: 15,
        callback_query: {
          ...validCallback(),
          id: 'cb-15',
          data: 'lang:zh_TW'
        }
      });
      expect(sendFailed.statusCode).toBe(200);
      expect(localeQueries.at(-1)?.values).toEqual([15, '9001', 'zh_TW']);

      // Typed /language <locale> handles post-commit confirmation sendMessage failure identically.
      sendMessage.mockRejectedValueOnce(new Error('telegram unavailable'));
      const typedSendFailed = await postUpdate({
        update_id: 16,
        message: {
          chat: { id: 9001, type: 'private' },
          from: { id: 9001, is_bot: false, first_name: 'Learner' },
          text: '/language en'
        }
      });
      expect(typedSendFailed.statusCode).toBe(200);
      expect(localeQueries.at(-1)?.values).toEqual([16, '9001', 'en']);
    } finally {
      await app.close();
    }
  });

  it('calls the default Bot API answerCallbackQuery endpoint even when custom sendMessage is supplied and tolerates HTTP errors', async () => {
    const { pool, localeQueries } = makeMockPool([true, true]);
    const sendMessage = vi.fn<
      (
        chatId: number,
        text: string,
        buttons?: ReadonlyArray<{ text: string; url: string; webApp?: boolean }>
      ) => Promise<void>
    >(async () => {});
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    const app = buildApp({
      pool,
      logger: false,
      telegramOnboarding: {
        botToken,
        webhookSecret: secret,
        regionCode: 'tw-general',
        sendMessage
      }
    });
    try {
      const click = (updateId: number, data: string) =>
        app.inject({
          method: 'POST',
          url: '/telegram/onboarding/webhook',
          headers: { 'x-telegram-bot-api-secret-token': secret },
          payload: {
            update_id: updateId,
            callback_query: {
              id: `cb-default-${updateId}`,
              from: { id: 9002, is_bot: false, first_name: 'Learner' },
              message: {
                chat: { id: 9002, type: 'private' },
                from: { id: 123456, is_bot: true },
                message_id: 60,
                date: 1700000000
              },
              data
            }
          }
        });

      expect((await click(21, 'lang:en')).statusCode).toBe(200);
      expect(fetchMock).toHaveBeenCalledWith(
        `https://api.telegram.org/bot${botToken}/answerCallbackQuery`,
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ callback_query_id: 'cb-default-21' })
        })
      );
      expect(sendMessage).toHaveBeenCalledTimes(1);

      expect((await click(22, 'lang:zh_CN')).statusCode).toBe(200);
      expect(localeQueries.at(-1)?.values).toEqual([22, '9002', 'zh_CN']);
      expect(sendMessage).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      await app.close();
    }
  });
});
