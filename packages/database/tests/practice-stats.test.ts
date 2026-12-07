import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations, withRequestContext, type Pool } from '../src/index.js';
import { createIsolatedTestDatabase } from './test-database.js';

const base = process.env.TEST_DATABASE_URL;
const suite = base ? describe : describe.skip;
const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../migrations');

interface Summary {
  asOf: string;
  week: { start: string; end: string; practitioners: number; checkins: number; minutes: number };
  year: { year: number; practitioners: number; checkins: number; minutes: number };
  top: { rank: number; days: number; minutes: number; nickname: string | null }[];
  methods: { code: string; standardMinutes: number | null }[];
}

suite('Practice minutes and aggregate practice stats', () => {
  let pool: Pool;
  let runtime: Pool;
  let role: string;
  let dispose: () => Promise<void>;
  let principal: string;
  let region: string;
  let sequence = 300000;

  beforeEach(async () => {
    const isolated = await createIsolatedTestDatabase(base!);
    pool = isolated.pool;
    dispose = () => isolated.dispose();
    await runMigrations(pool, directory, 'practice-stats-test');
    role = 'qigong_stats_' + randomUUID().replaceAll('-', '');
    const password = randomBytes(24).toString('hex');
    await pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${password}'`);
    await pool.query(`GRANT qigong_api_runtime TO ${role}`);
    const url = new URL(isolated.databaseUrl);
    url.username = role;
    url.password = password;
    runtime = new pg.Pool({ connectionString: url.href });
    principal = (
      await pool.query<{ id: string }>(
        "INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES('https://stats.test','root','Stats test') RETURNING id"
      )
    ).rows[0]!.id;
    const global = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(code,region_type,name_zh_tw,name_en) VALUES('stats-global','global','全球','Global') RETURNING id"
      )
    ).rows[0]!.id;
    region = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES($1,'stats-region','operational','區域','Region') RETURNING id",
        [global]
      )
    ).rows[0]!.id;
  });
  afterEach(async () => {
    await runtime?.end();
    if (role) {
      await pool.query(`DROP OWNED BY ${role}`);
      await pool.query(`DROP ROLE ${role}`);
    }
    await dispose?.();
  });

  const learner = async (nickname: string | null = null) => {
    const person = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.people(preferred_name,public_nickname,practice_timezone) VALUES('Private legal name',$1,'Asia/Taipei') RETURNING id",
        [nickname]
      )
    ).rows[0]!.id;
    const identity = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.platform_identities(person_id,platform,external_subject_id) VALUES($1,'line',$2) RETURNING id",
        [person, 'U' + String(++sequence)]
      )
    ).rows[0]!.id;
    const assignment = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.person_region_assignments(person_id,region_id,assignment_type,valid_from) VALUES($1,$2,'primary',DATE '2025-01-01') RETURNING id",
        [person, region]
      )
    ).rows[0]!.id;
    return { person, identity, assignment };
  };
  const checkin = async (
    who: { person: string; identity: string; assignment: string },
    date: string,
    methods: string[]
  ) => {
    const id = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.checkins(person_id,submitted_via_identity_id,practice_date,practice_timezone,entry_kind,region_assignment_id) VALUES($1,$2,$3::date,'Asia/Taipei','regular',$4) RETURNING id",
        [who.person, who.identity, date, who.assignment]
      )
    ).rows[0]!.id;
    await pool.query(
      'INSERT INTO core.checkin_method_selections(checkin_id,practice_method_id) SELECT $1,id FROM core.practice_methods WHERE code=ANY($2::text[])',
      [id, methods]
    );
  };
  const summary = async (date: string) =>
    (
      await pool.query<{ data: Summary }>('SELECT core.practice_stats_summary($1::date) data', [
        date
      ])
    ).rows[0]!.data;
  const website = (issuer: string, subject: string) =>
    withRequestContext(runtime, 'qigong_api_runtime', { requestId: randomUUID() }, (c) =>
      c.query<{ data: Summary }>('SELECT platform.website_practice_stats($1,$2) data', [
        issuer,
        subject
      ])
    );

  it('credits fixed minutes once per leaf per day and expands selected groups', async () => {
    const a = await learner();
    await checkin(a, '2027-01-04', ['dayan_chu']);
    await checkin(a, '2027-01-05', ['dayan', 'dayan_chu']);
    await checkin(a, '2027-01-06', ['sanwo']);
    let data = await summary('2027-01-06');
    expect(data.week).toMatchObject({
      start: '2027-01-04',
      end: '2027-01-10',
      practitioners: 1,
      checkins: 3,
      minutes: 11 + 18
    });
    expect(data.methods.find((m) => m.code === 'dayan_chu')?.standardMinutes).toBe(11);
    expect(data.methods.find((m) => m.code === 'dayan_gao')?.standardMinutes).toBe(7);
    expect(data.methods.find((m) => m.code === 'sanwo')?.standardMinutes).toBeNull();
    await pool.query("UPDATE core.practice_methods SET standard_minutes=20 WHERE code='sanwo'");
    data = await summary('2027-01-06');
    expect(data.week.minutes).toBe(11 + 18 + 20);
    await expect(
      pool.query("UPDATE core.practice_methods SET standard_minutes=0 WHERE code='sanwo'")
    ).rejects.toThrow();
  });

  it('separates week and year windows and ignores suspended people', async () => {
    const a = await learner(),
      b = await learner();
    await checkin(a, '2026-12-31', ['dayan_chu']);
    await checkin(a, '2027-01-02', ['dayan_chu']);
    await checkin(a, '2027-01-04', ['dayan_chu']);
    await checkin(b, '2027-01-05', ['dayan_chu']);
    await checkin(b, '2027-01-07', ['dayan_chu']);
    const data = await summary('2027-01-06');
    expect(data.week).toMatchObject({ practitioners: 2, checkins: 2, minutes: 22 });
    expect(data.year).toMatchObject({ year: 2027, practitioners: 2, checkins: 3, minutes: 33 });
    await pool.query("UPDATE identity.people SET status='suspended' WHERE id=$1", [b.person]);
    expect((await summary('2027-01-06')).week).toMatchObject({ practitioners: 1, checkins: 1 });
  });

  it('ranks the week top 20 with only masked self-chosen nicknames', async () => {
    const named = await learner('王小明'),
      unnamed = await learner();
    for (const date of ['2027-01-04', '2027-01-05']) await checkin(named, date, ['dayan_chu']);
    await checkin(unnamed, '2027-01-04', ['dayan_chu']);
    for (let i = 0; i < 21; i++) await checkin(await learner(), '2027-01-06', []);
    const data = await summary('2027-01-06');
    expect(data.top).toHaveLength(20);
    expect(data.top[0]).toEqual({ rank: 1, days: 2, minutes: 22, nickname: '王◯明' });
    expect(data.top[1]).toEqual({ rank: 2, days: 1, minutes: 11, nickname: null });
    expect(JSON.stringify(data)).not.toContain('Private legal name');
  });

  it('serves the summary only to an M2M principal with a live website_integration grant', async () => {
    const issuer = 'https://stats.test';
    const subject = 'client_id_website';
    const m2m = (
      await pool.query<{ id: string }>(
        "INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES($1,$2,'e-qi.org website') RETURNING id",
        [issuer, subject]
      )
    ).rows[0]!.id;
    // An unknown subject and a principal without the website grant are both refused.
    await expect(website(issuer, 'client_id_other')).rejects.toThrow(
      'website integration unauthorized'
    );
    await expect(website(issuer, subject)).rejects.toThrow('website integration unauthorized');
    // A super admin principal does not implicitly get the website integration permission.
    await pool.query(
      "INSERT INTO admin.role_grants(principal_id,role_id,scope_type,reason) SELECT $1,id,'global','Isolated stats test' FROM admin.roles WHERE code='super_admin'",
      [principal]
    );
    await expect(website(issuer, 'root')).rejects.toThrow('website integration unauthorized');
    const grant = (
      await pool.query<{ id: string }>(
        "INSERT INTO admin.role_grants(principal_id,role_id,scope_type,reason) SELECT $1,id,'global','Website M2M test' FROM admin.roles WHERE code='website_integration' RETURNING id",
        [m2m]
      )
    ).rows[0]!.id;
    const data = (await website(issuer, subject)).rows[0]!.data;
    expect(data.week.practitioners).toBe(0);
    await expect(website('https://other.test', subject)).rejects.toThrow(
      'website integration unauthorized'
    );
    const audit = await pool.query<{ count: number; actor: string }>(
      "SELECT count(*)::int count,max(actor_principal_id::text) actor FROM audit.events WHERE action='practice_stats.website_read'"
    );
    expect(audit.rows[0]).toEqual({ count: 1, actor: m2m });
    // Expired grant and suspended principal are refused (SQL is authoritative, nothing cached).
    await pool.query('UPDATE admin.role_grants SET valid_to=clock_timestamp() WHERE id=$1', [
      grant
    ]);
    await expect(website(issuer, subject)).rejects.toThrow('website integration unauthorized');
    await pool.query('UPDATE admin.role_grants SET valid_to=NULL WHERE id=$1', [grant]);
    await pool.query("UPDATE admin.principals SET status='suspended' WHERE id=$1", [m2m]);
    await expect(website(issuer, subject)).rejects.toThrow('website integration unauthorized');
    await pool.query("UPDATE admin.principals SET status='active' WHERE id=$1", [m2m]);
    // 120 requests per minute per principal.
    await pool.query(
      'UPDATE platform.website_integration_usage SET rate_used=120,rate_window=clock_timestamp() WHERE principal_id=$1',
      [m2m]
    );
    await expect(website(issuer, subject)).rejects.toThrow('website integration rate limited');
    for (const sql of [
      "SELECT core.practice_stats_summary(DATE '2027-01-06')",
      "SELECT platform.website_integration_principal('https://stats.test','client_id_website')"
    ])
      await expect(
        withRequestContext(runtime, 'qigong_api_runtime', { requestId: randomUUID() }, (c) =>
          c.query(sql)
        )
      ).rejects.toThrow(/permission denied/);
  });
});
