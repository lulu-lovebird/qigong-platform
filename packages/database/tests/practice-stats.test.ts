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

interface MinuteStatsAvailable {
  status: 'available';
  checkinCount: number;
  learnerCount: number;
  minutes: number;
}

type MinuteStats = MinuteStatsAvailable | { status: 'suppressed' };

interface MinutesSummary {
  asOfDate: string;
  week: { start: string; end: string; totals: MinuteStats };
  year: { year: number; totals: MinuteStats };
  methods: { code: string; title: string; standardMinutes: number | null }[];
}

suite('Practice minutes and website_reporting minutes summary', () => {
  let pool: Pool;
  let runtime: Pool;
  let role: string;
  let dispose: () => Promise<void>;
  let regionA: string;
  let regionB: string;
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
    const global = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(code,region_type,name_zh_tw,name_en) VALUES('stats-global','global','全球','Global') RETURNING id"
      )
    ).rows[0]!.id;
    const country = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES($1,'stats-country','country','國家','Country') RETURNING id",
        [global]
      )
    ).rows[0]!.id;
    regionA = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES($1,'stats-region-a','operational','區域A','Region A') RETURNING id",
        [country]
      )
    ).rows[0]!.id;
    regionB = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES($1,'stats-region-b','operational','區域B','Region B') RETURNING id",
        [country]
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

  const learner = async (targetRegion = regionA) => {
    const person = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.people(preferred_name,public_nickname,practice_timezone) VALUES('Private legal name','小雁','Asia/Taipei') RETURNING id"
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
        [person, targetRegion]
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

  const readSummary = async (opts: {
    allowAll?: boolean;
    allowedRegions?: string[];
    region?: string | null;
    today: string;
    minLearners?: number;
  }) =>
    (
      await withRequestContext(runtime, 'qigong_api_runtime', { requestId: randomUUID() }, (c) =>
        c.query<{ report: MinutesSummary }>(
          'SELECT website_reporting.read_minutes_summary($1, $2::uuid[], $3::uuid, $4::date, $5) AS report',
          [
            opts.allowAll ?? false,
            opts.allowedRegions ?? [regionA],
            opts.region ?? null,
            opts.today,
            opts.minLearners ?? 5
          ]
        )
      )
    ).rows[0]!.report;

  it('credits fixed minutes once per leaf per day, expands selected groups, and validates standard_minutes bounds', async () => {
    const a = await learner();
    await checkin(a, '2027-01-04', ['dayan_chu']);
    await checkin(a, '2027-01-05', ['dayan', 'dayan_chu']);
    await checkin(a, '2027-01-06', ['sanwo']);

    let data = await readSummary({ today: '2027-01-06', minLearners: 1 });
    expect(data.week).toEqual({
      start: '2027-01-04',
      end: '2027-01-10',
      totals: {
        status: 'available',
        learnerCount: 1,
        checkinCount: 3,
        minutes: 11 + 18
      }
    });
    expect(data.methods.find((m) => m.code === 'dayan_chu')?.standardMinutes).toBe(11);
    expect(data.methods.find((m) => m.code === 'dayan_gao')?.standardMinutes).toBe(7);
    expect(data.methods.find((m) => m.code === 'sanwo')?.standardMinutes).toBeNull();
    // Never exposes learner names or nicknames on reports:read.
    expect(JSON.stringify(data)).not.toContain('Private legal name');
    expect(JSON.stringify(data)).not.toContain('小雁');

    await pool.query("UPDATE core.practice_methods SET standard_minutes=20 WHERE code='sanwo'");
    data = await readSummary({ today: '2027-01-06', minLearners: 1 });
    expect(data.week.totals).toEqual({
      status: 'available',
      learnerCount: 1,
      checkinCount: 3,
      minutes: 11 + 18 + 20
    });

    await expect(
      pool.query("UPDATE core.practice_methods SET standard_minutes=0 WHERE code='sanwo'")
    ).rejects.toThrow();
    await expect(
      pool.query("UPDATE core.practice_methods SET standard_minutes=241 WHERE code='sanwo'")
    ).rejects.toThrow();
  });

  it('separates week and year windows, excludes suspended people, and enforces k=5 small-sample & multi-region suppression', async () => {
    const people = [];
    for (let i = 0; i < 5; i++) people.push(await learner(regionA));
    // 5 learners check in during 2027-01-04..06 (this week), plus 1 extra check-in on 2027-01-02 (YTD only)
    // and 1 on 2026-12-31 (previous year, excluded) and 2027-01-07 (future relative to 2027-01-06, excluded).
    await checkin(people[0]!, '2026-12-31', ['dayan_chu']);
    await checkin(people[0]!, '2027-01-02', ['dayan_chu']);
    await checkin(people[0]!, '2027-01-07', ['dayan_chu']);
    for (const p of people) await checkin(p, '2027-01-05', ['dayan_chu']);

    const full = await readSummary({ today: '2027-01-06', minLearners: 5 });
    expect(full.week.totals).toEqual({
      status: 'available',
      learnerCount: 5,
      checkinCount: 5,
      minutes: 55
    });
    expect(full.year.totals).toEqual({
      status: 'available',
      learnerCount: 5,
      checkinCount: 6,
      minutes: 66
    });

    // Multi-region complementary suppression: add 1 learner in regionB -> querying [regionA, regionB] suppresses aggregate.
    const smallB = await learner(regionB);
    await checkin(smallB, '2027-01-05', ['dayan_chu']);
    const multi = await readSummary({
      allowedRegions: [regionA, regionB],
      today: '2027-01-06',
      minLearners: 5
    });
    expect(multi.week.totals).toEqual({ status: 'suppressed' });
    expect(multi.year.totals).toEqual({ status: 'suppressed' });

    // Suspending one learner in regionA drops regionA from 5 to 4 -> suppressed under k=5.
    await pool.query("UPDATE identity.people SET status='suspended' WHERE id=$1", [
      people[4]!.person
    ]);
    const suppressed = await readSummary({ today: '2027-01-06', minLearners: 5 });
    expect(suppressed.week.totals).toEqual({ status: 'suppressed' });
    expect(suppressed.year.totals).toEqual({ status: 'suppressed' });
  });

  it('rejects unauthorized regions with 42501 and denies direct table access to website_reporting.used_jti', async () => {
    await expect(
      readSummary({ allowedRegions: [regionA], region: regionB, today: '2027-01-06' })
    ).rejects.toThrow(/forbidden/);

    await expect(
      withRequestContext(runtime, 'qigong_api_runtime', { requestId: randomUUID() }, (c) =>
        c.query('SELECT * FROM website_reporting.used_jti')
      )
    ).rejects.toThrow(/permission denied/);
  });
});
