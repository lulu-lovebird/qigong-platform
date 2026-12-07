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

interface Stats {
  totalDays: number;
  weekDays: number;
  currentStreak: number;
  longestStreak: number;
  lastPracticeDate: string | null;
  minutes: { today: number; week: number; year: number; total: number };
  methods: { code: string; days: number; minutes: number }[];
}
interface PersonResult {
  linked: boolean;
  match: 'linked' | 'no_match' | 'ambiguous' | 'conflict';
  stats: Stats | null;
}
interface Who {
  person: string;
  identity: string;
  assignment: string;
}

suite('Website person links and personal practice stats', () => {
  let pool: Pool;
  let runtime: Pool;
  let role: string;
  let dispose: () => Promise<void>;
  let principal: string;
  let region: string;
  let sequence = 400000;
  const issuer = 'https://person.test';
  const websiteSubject = 'client_id_website';

  beforeEach(async () => {
    const isolated = await createIsolatedTestDatabase(base!);
    pool = isolated.pool;
    dispose = () => isolated.dispose();
    await runMigrations(pool, directory, 'practice-person-test');
    role = 'qigong_person_' + randomUUID().replaceAll('-', '');
    const password = randomBytes(24).toString('hex');
    await pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${password}'`);
    await pool.query(`GRANT qigong_api_runtime TO ${role}`);
    const url = new URL(isolated.databaseUrl);
    url.username = role;
    url.password = password;
    runtime = new pg.Pool({ connectionString: url.href });
    principal = (
      await pool.query<{ id: string }>(
        "INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES('https://person.test','root','Person test') RETURNING id"
      )
    ).rows[0]!.id;
    const global = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(code,region_type,name_zh_tw,name_en) VALUES('person-global','global','全球','Global') RETURNING id"
      )
    ).rows[0]!.id;
    region = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES($1,'person-region','operational','區域','Region') RETURNING id",
        [global]
      )
    ).rows[0]!.id;
    await pool.query(
      'INSERT INTO admin.role_grants(principal_id,role_id,scope_type,region_id,reason) SELECT $1,id,$2,NULL,$3 FROM admin.roles WHERE code=$4',
      [principal, 'global', 'Isolated person test', 'super_admin']
    );
    // The website backend: an Authgear M2M principal with the website_integration grant.
    await pool.query(
      `WITH m2m AS (INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name)
         VALUES($1,$2,'Website M2M') RETURNING id)
       INSERT INTO admin.role_grants(principal_id,role_id,scope_type,reason)
       SELECT m2m.id,r.id,'global','Isolated person test' FROM m2m CROSS JOIN admin.roles r
       WHERE r.code='website_integration'`,
      [issuer, websiteSubject]
    );
  });
  afterEach(async () => {
    await runtime?.end();
    if (role) {
      await pool.query(`DROP OWNED BY ${role}`);
      await pool.query(`DROP ROLE ${role}`);
    }
    await dispose?.();
  });

  const learner = async (name: string, email: string, phone: string) => {
    const subject = 'U' + String(++sequence);
    const person = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.people(preferred_name,practice_timezone) VALUES($1,'Asia/Taipei') RETURNING id",
        [name]
      )
    ).rows[0]!.id;
    const identity = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.platform_identities(person_id,platform,external_subject_id) VALUES($1,'line',$2) RETURNING id",
        [person, subject]
      )
    ).rows[0]!.id;
    await pool.query(
      "INSERT INTO identity.onboarding_applications(platform,external_subject_id,display_name,learner_name,website_email,phone_e164,requested_region_id,status,person_id,decided_at,decided_by_principal_id) VALUES('line',$1,$2,$2,$3,$4,$5,'approved',$6,CURRENT_TIMESTAMP,$7)",
      [subject, name, email, phone, region, person, principal]
    );
    const assignment = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.person_region_assignments(person_id,region_id,assignment_type,valid_from) VALUES($1,$2,'primary',DATE '2025-01-01') RETURNING id",
        [person, region]
      )
    ).rows[0]!.id;
    return { person, identity, assignment };
  };
  const checkin = async (who: Who, daysAgo: number, methods = ['dayan_chu']) => {
    const id = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.checkins(person_id,submitted_via_identity_id,practice_date,practice_timezone,entry_kind,region_assignment_id) VALUES($1,$2,(now() AT TIME ZONE 'Asia/Taipei')::date-$3::integer,'Asia/Taipei','regular',$4) RETURNING id",
        [who.person, who.identity, daysAgo, who.assignment]
      )
    ).rows[0]!.id;
    await pool.query(
      'INSERT INTO core.checkin_method_selections(checkin_id,practice_method_id) SELECT $1,id FROM core.practice_methods WHERE code=ANY($2::text[])',
      [id, methods]
    );
  };
  const ask = async (
    websiteUserId: string,
    name: string | null,
    email: string | null,
    phone: string | null,
    subject = websiteSubject
  ) =>
    (
      await withRequestContext(runtime, 'qigong_api_runtime', { requestId: randomUUID() }, (c) =>
        c.query<{ data: PersonResult }>(
          'SELECT platform.website_practice_person($1,$2,$3,$4,$5,$6) data',
          [issuer, subject, websiteUserId, name, email, phone]
        )
      )
    ).rows[0]!.data;
  const link = async (person: string) =>
    (
      await pool.query<{ website_user_id: string; matched_fields: string[]; link_source: string }>(
        'SELECT website_user_id,matched_fields,link_source FROM identity.website_links WHERE person_id=$1',
        [person]
      )
    ).rows[0];

  it('normalizes names and phones before comparing', async () => {
    const key = async (fn: string, value: string) =>
      (await pool.query<{ k: string | null }>(`SELECT core.${fn}($1) k`, [value])).rows[0]!.k;
    expect(await key('learner_name_key', '王小明老師')).toBe(
      await key('learner_name_key', ' 王 小明 ')
    );
    expect(await key('learner_name_key', 'Chen Hui-Ni')).toBe(
      await key('learner_name_key', 'hui-ni CHEN')
    );
    expect(await key('learner_name_key', '測試')).toBeNull();
    expect(await key('learner_phone_key', '0912-345-678')).toBe('+886912345678');
    expect(await key('learner_phone_key', '+886 0912 345 678')).toBe('+886912345678');
    expect(await key('learner_phone_key', '+60 12-345 6789')).toBe('+60123456789');
    expect(await key('learner_phone_key', '012-3456789')).toBeNull();
  });

  it('links on name plus email, returns merged stats and audits without personal data', async () => {
    const a = await learner('王小明', 'Ming@Example.test', '+886912345678');
    await checkin(a, 0);
    await checkin(a, 1, ['dayan']);
    const result = await ask('101', '王小明老師', ' ming@example.test ', null);
    expect(result).toMatchObject({ linked: true, match: 'linked' });
    expect(result.stats).toMatchObject({
      totalDays: 2,
      currentStreak: 2,
      minutes: { today: 11, total: 11 + 18 }
    });
    expect(await link(a.person)).toEqual({
      website_user_id: '101',
      matched_fields: ['name', 'email'],
      link_source: 'auto'
    });
    expect((await ask('101', null, null, null)).linked).toBe(true);
    const audit = await pool.query<{ metadata: unknown }>(
      "SELECT metadata FROM audit.events WHERE action='practice_person.website_read'"
    );
    expect(audit.rowCount).toBe(2);
    expect(JSON.stringify(audit.rows)).not.toMatch(/example|王|0912/);
  });

  it('links on email plus phone even when the name differs, but never on one field', async () => {
    const a = await learner('陳大明', 'family@example.test', '+886922000111');
    expect(await ask('201', '林美華', null, '0922-000-111')).toMatchObject({
      linked: false,
      match: 'no_match',
      stats: null
    });
    expect(await link(a.person)).toBeUndefined();
    expect(await ask('201', '林美華', 'family@example.test', '0922000111')).toMatchObject({
      linked: true,
      match: 'linked'
    });
    expect((await link(a.person))?.matched_fields).toEqual(['email', 'phone']);
  });

  it('moves an automatic link to a strictly better match, never on ties or admin links', async () => {
    const husband = await learner('陳大明', 'family@example.test', '+886922000111');
    await ask('201', '林美華', 'family@example.test', '0922000111');
    expect((await link(husband.person))?.website_user_id).toBe('201');
    expect(await ask('202', '陳大明', 'family@example.test', '0922000111')).toMatchObject({
      linked: true,
      match: 'linked'
    });
    expect((await link(husband.person))?.website_user_id).toBe('202');
    expect(await ask('201', '林美華', 'family@example.test', '0922000111')).toMatchObject({
      linked: false,
      match: 'conflict'
    });
    await pool.query("UPDATE identity.website_links SET link_source='admin' WHERE person_id=$1", [
      husband.person
    ]);
    await pool.query(
      "UPDATE identity.website_links SET website_user_id='201',matched_fields='{email}' WHERE person_id=$1",
      [husband.person]
    );
    expect((await ask('202', '陳大明', 'family@example.test', '0922000111')).match).toBe(
      'conflict'
    );
    const twinA = await learner('甲', 'shared@example.test', '+886933000111');
    const twinB = await learner('乙', 'shared@example.test', '+886933000111');
    expect((await ask('301', '丙', 'shared@example.test', '0933000111')).match).toBe('ambiguous');
    expect(await link(twinA.person)).toBeUndefined();
    expect(await link(twinB.person)).toBeUndefined();
  });

  it('counts days and streaks once per date across linked people and ignores suspended people', async () => {
    const a = await learner('甲', 'a@example.test', '+886944000111'),
      b = await learner('乙', 'b@example.test', '+886944000222');
    for (const ago of [0, 1, 2, 5, 6, 7, 8]) await checkin(a, ago);
    await checkin(b, 0, ['dayan_chu', 'dayan_gao']);
    const stats = async () =>
      (
        await pool.query<{ data: Stats }>(
          "SELECT core.practice_person_stats($1::uuid[],(now() AT TIME ZONE 'Asia/Taipei')::date) data",
          [[a.person, b.person]]
        )
      ).rows[0]!.data;
    let data = await stats();
    expect(data).toMatchObject({ totalDays: 7, currentStreak: 3, longestStreak: 4 });
    expect(data.minutes.today).toBe(11 + 7);
    expect(data.methods.find((m) => m.code === 'dayan_chu')).toMatchObject({
      days: 7,
      minutes: 77
    });
    await pool.query("UPDATE identity.people SET status='suspended' WHERE id=$1", [b.person]);
    data = await stats();
    expect(data.minutes.today).toBe(11);
  });

  it('rejects unauthorized principals and malformed website user ids', async () => {
    await expect(ask('101', null, null, null, 'client_id_other')).rejects.toThrow(
      'website integration unauthorized'
    );
    // The super admin principal is not a website integration.
    await expect(ask('101', null, null, null, 'root')).rejects.toThrow(
      'website integration unauthorized'
    );
    await expect(ask('0', null, null, null)).rejects.toThrow('invalid practice person query');
    await expect(ask('12a', null, null, null)).rejects.toThrow('invalid practice person query');
    await expect(
      withRequestContext(runtime, 'qigong_api_runtime', { requestId: randomUUID() }, (c) =>
        c.query('SELECT * FROM identity.website_links')
      )
    ).rejects.toThrow(/permission denied/);
  });
});
