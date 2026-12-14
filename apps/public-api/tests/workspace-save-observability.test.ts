import { randomBytes, randomUUID } from 'node:crypto';
import Fastify, { type FastifyBaseLogger } from 'fastify';
import pg from 'pg';
import { runMigrations, withRequestContext, type Pool } from '@qigong/database';
import { describe, expect, it, vi } from 'vitest';
import { createIsolatedTestDatabase } from '../../../packages/database/tests/test-database.js';
import { registerChannelWorkspace } from '../src/channel-workspace.js';
import { registerTelegramWorkspace } from '../src/telegram-workspace.js';
import { createPrivacyLogger } from '../src/log-privacy.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const integration = databaseUrl ? describe : describe.skip;
const headers = { origin: 'https://checkin.baiyinqigong.org', 'content-type': 'application/json' };

describe('Telegram save telemetry and error mapping', () => {
  it.each([
    ['statement', 'workspace version conflict', '40001', 409, 'version'],
    ['statement', 'workspace request conflict', '40001', 409, 'request_payload'],
    ['statement', 'practice date has no region assignment', 'P0001', 409, 'region_assignment'],
    ['statement', 'workspace timezone unconfirmed', 'P0001', 409, 'timezone_unconfirmed'],
    ['statement', 'synthetic private database error', '23505', 409, 'unique_constraint'],
    ['commit', 'synthetic private database error', '40001', 409, 'serialization'],
    ['statement', 'synthetic private database error', '55P03', 503, undefined],
    ['statement', 'synthetic private database error', '57014', 503, undefined],
    ['acquire', 'synthetic private database error', 'ETIMEDOUT', 503, undefined],
    ['commit', 'synthetic private database error', '08006', 503, undefined]
  ] as const)(
    'records %s / %s / %s with a fixed outcome',
    async (phase, message, code, status, reason) => {
      const failure = Object.assign(Error(message), { code, detail: 'private-sql-bind' });
      const logs = vi.fn();
      const sink: FastifyBaseLogger = {
        level: 'info',
        fatal: logs,
        error: logs,
        warn: logs,
        info: logs,
        debug: logs,
        trace: logs,
        silent: logs,
        child: () => sink
      };
      const id = randomUUID();
      const app = Fastify({
        genReqId: () => id,
        loggerInstance: createPrivacyLogger(sink, new Set(['/telegram/workspace/save']))
      });
      const query = vi.fn(async (sql: string) => {
        if (sql.includes('community_workspace_save') && phase === 'statement') throw failure;
        if (sql === 'COMMIT' && phase === 'commit') throw failure;
        return { rows: [{ data: { version: 1 } }] };
      });
      const pool = {
        connect: async () => {
          if (phase === 'acquire') throw failure;
          return { query, release: vi.fn() };
        }
      } as unknown as Pool;
      try {
        registerTelegramWorkspace(app, pool);
        const result = await app.inject({
          method: 'POST',
          url: '/telegram/workspace/save',
          headers,
          payload: {
            token: 't'.repeat(43),
            requestId: randomUUID(),
            date: '2030-01-01',
            methods: ['dayan_chu'],
            version: 0,
            practiceNote: 'private-workspace-note'
          }
        });
        expect(result.statusCode).toBe(status);
        expect(result.json()).toEqual({
          error: status === 409 ? 'workspace_conflict' : 'workspace_unavailable'
        });
        const diagnostics = logs.mock.calls
          .filter(([, event]) => String(event).startsWith('checkin_'))
          .map(([record]) => record as Record<string, unknown>);
        expect(diagnostics.filter((record) => record.event === 'checkin_save_conflict')).toEqual(
          reason ? [{ event: 'checkin_save_conflict', channel: 'telegram', reason }] : []
        );
        expect(diagnostics).toContainEqual(
          expect.objectContaining({
            event: 'checkin_db_phase',
            channel: 'telegram',
            phase,
            ok: false
          })
        );
        for (const sentinel of [
          id,
          't'.repeat(43),
          'private-workspace-note',
          'synthetic private database error',
          'private-sql-bind'
        ])
          expect(JSON.stringify(diagnostics)).not.toContain(sentinel);
        expect(
          query.mock.calls.filter(([sql]) => sql.includes('community_workspace_save'))
        ).toHaveLength(phase === 'acquire' ? 0 : 1);
      } finally {
        await app.close();
      }
    }
  );
});

integration('LINE workspace save conflict with real PostgreSQL', () => {
  it('returns a conflict without creating a check-in or receipt when no assignment covers today', async () => {
    const database = await createIsolatedTestDatabase(databaseUrl!);
    const root = database.pool;
    const role = `qigong_workspace_${randomUUID().replaceAll('-', '')}`;
    const password = randomBytes(24).toString('hex');
    const connection = new URL(database.databaseUrl);
    connection.username = role;
    connection.password = password;
    const runtime = new pg.Pool({ connectionString: connection.href });
    const app = Fastify({ genReqId: () => randomUUID() });
    let roleCreated = false;
    try {
      await runMigrations(
        root,
        new URL('../../../migrations', import.meta.url).pathname,
        'workspace-test'
      );
      await root.query(`CREATE ROLE ${role} LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${password}'`);
      roleCreated = true;
      await root.query(`GRANT qigong_api_runtime TO ${role}`);
      const subject = 'U' + randomBytes(16).toString('hex');
      const { person, date } = (
        await root.query<{ person: string; date: string }>(`
        INSERT INTO identity.people(preferred_name,practice_timezone) VALUES('Synthetic learner','UTC')
        RETURNING id person,(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date::text date
      `)
      ).rows[0]!;
      const identity = (
        await root.query<{ id: string }>(
          `
        INSERT INTO identity.platform_identities(person_id,platform,external_subject_id)
        VALUES($1,'line',$2) RETURNING id
      `,
          [person, subject]
        )
      ).rows[0]!.id;
      await root.query(
        `INSERT INTO identity.person_interaction_channels(person_id,platform_identity_id,activation_source)
        VALUES($1,$2,'onboarding')`,
        [person, identity]
      );
      // Onboarding requires a requested region; it does not supply today's assignment.
      const global = (
        await root.query<{
          id: string;
        }>(`INSERT INTO core.regions(code,region_type,name_zh_tw,name_en)
        VALUES('observe-global','global','全球','Global') RETURNING id`)
      ).rows[0]!.id;
      const country = (
        await root.query<{ id: string }>(
          `INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en)
        VALUES($1,'observe-country','country','國家','Country') RETURNING id`,
          [global]
        )
      ).rows[0]!.id;
      const region = (
        await root.query<{ id: string }>(
          `INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en)
        VALUES($1,'observe-region','operational','地區','Region') RETURNING id`,
          [country]
        )
      ).rows[0]!.id;
      const principal = (
        await root.query<{
          id: string;
        }>(`INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name)
        VALUES('https://issuer.test','root','Synthetic administrator') RETURNING id`)
      ).rows[0]!.id;
      await root.query(
        `INSERT INTO identity.onboarding_applications(platform,external_subject_id,display_name,learner_name,website_email,phone_e164,requested_region_id,status,person_id,decided_at,decided_by_principal_id)
        VALUES('line',$1,'Synthetic learner','Synthetic learner','learner@example.test','+886912345600',$2,'approved',$3,CURRENT_TIMESTAMP,$4)`,
        [subject, region, person, principal]
      );
      await root.query(
        `INSERT INTO platform.telegram_workspace_preferences(person_id) VALUES($1)`,
        [person]
      );
      const requestId = randomUUID();
      await expect(
        withRequestContext(runtime, 'qigong_api_runtime', { requestId: randomUUID() }, (c) =>
          c.query(
            `SELECT platform.community_workspace_save('line',$1,$2,$3,0,ARRAY['dayan_chu'],NULL,NULL,NULL)`,
            [subject, requestId, date]
          )
        )
      ).rejects.toMatchObject({ code: 'P0001', message: 'practice date has no region assignment' });
      registerChannelWorkspace(
        app,
        runtime,
        { platform: 'line', liffId: 'synthetic' },
        () => subject
      );
      const response = await app.inject({
        method: 'POST',
        url: '/line/workspace/save',
        headers,
        payload: {
          idToken: 'synthetic-token',
          requestId,
          date,
          version: 0,
          methods: ['dayan_chu'],
          lineReceiptMode: 'liff-summary-v1'
        }
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: 'workspace_conflict' });
      expect(
        (await root.query(`SELECT id FROM core.checkins WHERE person_id=$1`, [person])).rowCount
      ).toBe(0);
      expect(
        (
          await root.query(`SELECT id FROM ops.channel_practice_receipts WHERE person_id=$1`, [
            person
          ])
        ).rowCount
      ).toBe(0);
    } finally {
      await app.close();
      await runtime.end();
      if (roleCreated) {
        await root.query(`DROP OWNED BY ${role}`);
        await root.query(`DROP ROLE ${role}`);
      }
      await database.dispose();
    }
  });
});
