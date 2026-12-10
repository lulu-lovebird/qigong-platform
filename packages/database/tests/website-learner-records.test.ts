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

interface LearnerRecordsDbResult {
  matched: boolean;
  matchStatus: 'matched' | 'unmatched' | 'ambiguous' | 'out_of_region';
  today?: {
    date: string;
    checkedIn: boolean;
    checkinCount: number;
    minutes: number;
    methods: { code: string; title: string; minutes: number }[];
  };
  week?: {
    start: string;
    end: string;
    checkinDays: number;
    minutes: number;
    days: { date: string; checkedIn: boolean; minutes: number }[];
  };
  streaks?: {
    currentStreak: number;
    maxStreak: number;
  };
  cumulative?: {
    checkinCount: number;
    checkinDays: number;
    minutes: number;
    firstCheckinDate: string | null;
    lastCheckinDate: string | null;
  };
  frequentMethods?: { code: string; title: string; days: number; minutes: number }[];
  achievements?: {
    code: string;
    version: number;
    title: string;
    period: string;
    earnedAt: string;
  }[];
  achievementsTruncated?: boolean;
  annualReview?: {
    year: number;
    checkinDays: number;
    minutes: number;
    methods: { code: string; title: string; days: number; minutes: number }[];
  };
  summary?: { checkinCount: number; checkinDays: number; minutes: number };
  records?: {
    date: string;
    checkinCount: number;
    minutes: number;
    methods: { code: string; title: string; minutes: number }[];
  }[];
  hasMore?: boolean;
  nextBeforeDate?: string | null;
}

suite('website_reporting.read_learner_records', () => {
  let pool: Pool;
  let runtime: Pool | undefined;
  let role: string;
  let dispose: () => Promise<void>;
  let regionA: string;
  let regionB: string;
  let principalId: string;
  let sequence = 400000;

  beforeEach(async () => {
    const isolated = await createIsolatedTestDatabase(base!);
    pool = isolated.pool;
    dispose = () => isolated.dispose();
    await runMigrations(pool, directory, 'website-learner-records-test');
    role = 'qigong_wlr_' + randomUUID().replaceAll('-', '');
    const password = randomBytes(24).toString('hex');
    await pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${password}'`);
    await pool.query(`GRANT qigong_api_runtime TO ${role}`);
    const url = new URL(isolated.databaseUrl);
    url.username = role;
    url.password = password;
    runtime = new pg.Pool({ connectionString: url.href });

    const global = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(code,region_type,name_zh_tw,name_en) VALUES('wlr-global','global','全球','Global') RETURNING id"
      )
    ).rows[0]!.id;
    const country = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES($1,'wlr-country','country','國家','Country') RETURNING id",
        [global]
      )
    ).rows[0]!.id;
    regionA = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES($1,'wlr-a','operational','A區','Region A') RETURNING id",
        [country]
      )
    ).rows[0]!.id;
    regionB = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES($1,'wlr-b','operational','B區','Region B') RETURNING id",
        [country]
      )
    ).rows[0]!.id;
    principalId = (
      await pool.query<{ id: string }>(
        "INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES('https://wlr.example.invalid','admin-wlr','Admin') RETURNING id"
      )
    ).rows[0]!.id;
  });

  afterEach(async () => {
    if (runtime) {
      await runtime.end();
      runtime = undefined;
    }
    if (pool && role) {
      await pool.query(`DROP ROLE IF EXISTS ${role}`);
    }
    await dispose();
  });

  async function seedLearner(opts: {
    email: string;
    regionId: string;
    appStatus?: 'approved' | 'pending' | 'rejected';
    personStatus?: 'active' | 'suspended';
  }) {
    const ext = String(++sequence);
    const personId = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.people(preferred_name,practice_timezone,status) VALUES('Synthetic Learner','Asia/Taipei',$1) RETURNING id",
        [opts.personStatus ?? 'active']
      )
    ).rows[0]!.id;
    const identityId = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.platform_identities(person_id,platform,external_subject_id) VALUES($1,'telegram',$2) RETURNING id",
        [personId, ext]
      )
    ).rows[0]!.id;
    const assignmentId = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.person_region_assignments(person_id,region_id,assignment_type,valid_from) VALUES($1,$2,'primary','2026-01-01') RETURNING id",
        [personId, opts.regionId]
      )
    ).rows[0]!.id;
    const appStatus = opts.appStatus ?? 'approved';
    if (appStatus === 'approved') {
      await pool.query(
        "INSERT INTO identity.onboarding_applications(platform,external_subject_id,display_name,learner_name,website_email,phone_e164,requested_region_id,status,person_id,decided_at,decided_by_principal_id) VALUES('telegram',$1,'Learner','Learner',$2,'+886912345678',$3,'approved',$4,clock_timestamp(),$5)",
        [ext, opts.email, opts.regionId, personId, principalId]
      );
    } else if (appStatus === 'pending') {
      await pool.query(
        "INSERT INTO identity.onboarding_applications(platform,external_subject_id,display_name,learner_name,website_email,phone_e164,requested_region_id,status) VALUES('telegram',$1,'Learner','Learner',$2,'+886912345678',$3,'pending')",
        [ext, opts.email, opts.regionId]
      );
    } else {
      await pool.query(
        "INSERT INTO identity.onboarding_applications(platform,external_subject_id,display_name,learner_name,website_email,phone_e164,requested_region_id,status,decided_at,decided_by_principal_id,rejection_reason) VALUES('telegram',$1,'Learner','Learner',$2,'+886912345678',$3,'rejected',clock_timestamp(),$4,'rejected')",
        [ext, opts.email, opts.regionId, principalId]
      );
    }
    return { personId, identityId, assignmentId };
  }

  async function addCheckin(
    learner: { personId: string; identityId: string; assignmentId: string },
    date: string,
    methodCodes: string[]
  ) {
    const checkinId = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.checkins(person_id,submitted_via_identity_id,practice_date,practice_timezone,entry_kind,region_assignment_id) VALUES($1,$2,$3::date,'Asia/Taipei','regular',$4) RETURNING id",
        [learner.personId, learner.identityId, date, learner.assignmentId]
      )
    ).rows[0]!.id;
    await pool.query(
      'INSERT INTO core.checkin_method_selections(checkin_id,practice_method_id) SELECT $1,id FROM core.practice_methods WHERE code = ANY($2::text[])',
      [checkinId, methodCodes]
    );
  }

  async function queryRecords(params: {
    allowAll?: boolean;
    allowedRegions?: string[];
    email: string;
    from?: string;
    until?: string;
    limit?: number;
    beforeDate?: string | null | undefined;
    today?: string;
  }) {
    return withRequestContext(
      runtime!,
      'qigong_api_runtime',
      { requestId: randomUUID() },
      async (client) => {
        const res = await client.query<{ report: LearnerRecordsDbResult }>(
          'SELECT website_reporting.read_learner_records($1, $2::uuid[], $3::text, $4::date, $5::date, $6, $7::date, $8::date) AS report',
          [
            params.allowAll ?? true,
            params.allowedRegions ?? [],
            params.email,
            params.from ?? '2026-10-01',
            params.until ?? '2026-12-11',
            params.limit ?? 20,
            params.beforeDate ?? null,
            params.today ?? '2026-12-10'
          ]
        );
        return res.rows[0]!.report;
      }
    );
  }

  it('matches solely by trimmed case-insensitive website_email and fails closed for unmatched/pending/disabled/ambiguous/out-of-region', async () => {
    await seedLearner({ email: 'Teacher@Example.ORG', regionId: regionA });
    await seedLearner({ email: 'pending@example.org', regionId: regionA, appStatus: 'pending' });
    await seedLearner({
      email: 'suspended@example.org',
      regionId: regionA,
      personStatus: 'suspended'
    });
    await seedLearner({ email: 'dup@example.org', regionId: regionA });
    await seedLearner({ email: 'dup@example.org', regionId: regionB });
    await seedLearner({ email: 'otherregion@example.org', regionId: regionB });

    const ok = await queryRecords({ email: '  teacher@example.org  ' });
    expect(ok.matched).toBe(true);
    expect(ok.matchStatus).toBe('matched');

    const unmatched = await queryRecords({ email: 'nobody@example.org' });
    expect(unmatched).toEqual({ matched: false, matchStatus: 'unmatched' });

    const pending = await queryRecords({ email: 'pending@example.org' });
    expect(pending).toEqual({ matched: false, matchStatus: 'unmatched' });

    const suspended = await queryRecords({ email: 'suspended@example.org' });
    expect(suspended).toEqual({ matched: false, matchStatus: 'unmatched' });

    const dup = await queryRecords({ email: 'dup@example.org' });
    expect(dup).toEqual({ matched: false, matchStatus: 'ambiguous' });

    const outOfRegion = await queryRecords({
      allowAll: false,
      allowedRegions: [regionA],
      email: 'otherregion@example.org'
    });
    expect(outOfRegion).toEqual({ matched: false, matchStatus: 'out_of_region' });
  });

  it('computes today, Mon-Sun week, streaks, all-time cumulative, frequentMethods, achievements, annualReview, and standardMinutes parity', async () => {
    const learner = await seedLearner({ email: 'teacher@example.org', regionId: regionA });

    // Seed 11 check-in days between 2026-10-12 and 2026-11-25 with a maxStreak of 4:
    // Run 1: 10-12, 10-13 (2 days) -> dayan_chu (11) each = 22
    // Run 2: 10-20, 10-21, 10-22, 10-23 (4 days, maxStreak=4) -> huichun_chu (18) + dayan_chu (11) = 29 each = 116
    // Run 3: 11-10, 11-11, 11-12 (3 days) -> liuyin (16) + heqi (11) + sanwo (0) = 27 each = 81
    // Run 4: 11-24, 11-25 (2 days) -> 97 each? Let's make total = 413:
    // 413 - (22 + 116 + 81) = 194 -> 97 per day? Wait: max single day sum: let's use 11-24: huichun_chu (18)+huichun_zhong (18)+liuyin (16)+heqi (11)+dayan_chu (11)+dayan_gao (7)+huanghai (13)+wuqinxi_lu (5) = 99; 11-25: 95 -> 194 -> 413!
    await addCheckin(learner, '2026-10-12', ['dayan_chu']);
    await addCheckin(learner, '2026-10-13', ['dayan_chu']);
    await addCheckin(learner, '2026-10-20', ['huichun_chu', 'dayan_chu']);
    await addCheckin(learner, '2026-10-21', ['huichun_chu', 'dayan_chu']);
    await addCheckin(learner, '2026-10-22', ['huichun_chu', 'dayan_chu']);
    await addCheckin(learner, '2026-10-23', ['huichun_chu', 'dayan_chu']);
    await addCheckin(learner, '2026-11-10', ['liuyin', 'heqi', 'sanwo']);
    await addCheckin(learner, '2026-11-11', ['liuyin', 'heqi', 'sanwo']);
    await addCheckin(learner, '2026-11-12', ['liuyin', 'heqi', 'sanwo']);
    await addCheckin(learner, '2026-11-24', [
      'huichun_chu',
      'huichun_zhong',
      'liuyin',
      'heqi',
      'dayan_chu',
      'dayan_gao',
      'huanghai',
      'wuqinxi_xiong'
    ]);
    await addCheckin(learner, '2026-11-25', [
      'huichun_chu',
      'huichun_zhong',
      'liuyin',
      'heqi',
      'dayan_chu',
      'huanghai',
      'wuqinxi_lu',
      'wuqinxi_xiong'
    ]);

    // Also add an earned badge and a revoked badge (revoked must be excluded).
    await pool.query(
      "INSERT INTO core.person_practice_badges(person_id,badge_code,period,rule_version,earned_at) VALUES($1,'streak_3','lifetime',1,'2026-10-22T08:00:00Z')",
      [learner.personId]
    );
    await pool.query(
      "INSERT INTO core.person_practice_badges(person_id,badge_code,period,rule_version,earned_at,revoked_at) VALUES($1,'streak_7','lifetime',1,'2026-10-23T08:00:00Z',clock_timestamp())",
      [learner.personId]
    );

    // Query as of 2026-12-10 with period limited to 2026-11-01..2026-12-01 (cumulative must still be all-time 11 days / 413 mins)
    const report = await queryRecords({
      email: 'teacher@example.org',
      from: '2026-11-01',
      until: '2026-12-01',
      today: '2026-12-10',
      limit: 3
    });

    expect(report.matched).toBe(true);
    expect(report.today).toEqual({
      date: '2026-12-10',
      checkedIn: false,
      checkinCount: 0,
      minutes: 0,
      methods: []
    });
    expect(report.week).toEqual({
      start: '2026-12-07',
      end: '2026-12-13',
      checkinDays: 0,
      minutes: 0,
      days: [
        { date: '2026-12-07', checkedIn: false, minutes: 0 },
        { date: '2026-12-08', checkedIn: false, minutes: 0 },
        { date: '2026-12-09', checkedIn: false, minutes: 0 },
        { date: '2026-12-10', checkedIn: false, minutes: 0 },
        { date: '2026-12-11', checkedIn: false, minutes: 0 },
        { date: '2026-12-12', checkedIn: false, minutes: 0 },
        { date: '2026-12-13', checkedIn: false, minutes: 0 }
      ]
    });
    expect(report.streaks).toEqual({ currentStreak: 0, maxStreak: 4 });
    expect(report.cumulative).toEqual({
      checkinCount: 11,
      checkinDays: 11,
      minutes: 413,
      firstCheckinDate: '2026-10-12',
      lastCheckinDate: '2026-11-25'
    });
    expect(report.annualReview?.year).toBe(2026);
    expect(report.annualReview?.checkinDays).toBe(11);
    expect(report.annualReview?.minutes).toBe(413);
    expect(report.frequentMethods?.find((m) => m.code === 'sanwo')).toEqual({
      code: 'sanwo',
      title: '三窩功',
      days: 3,
      minutes: 0
    });
    expect(report.achievements).toHaveLength(1);
    expect(report.achievements?.[0]?.code).toBe('streak_3');
    expect(report.achievementsTruncated).toBe(false);

    // Period summary reflects 2026-11-01..2026-12-01 (5 days: 11-10, 11-11, 11-12, 11-24, 11-25 = 275 mins)
    expect(report.summary).toEqual({ checkinCount: 5, checkinDays: 5, minutes: 275 });
    expect(report.records?.map((r) => r.date)).toEqual(['2026-11-25', '2026-11-24', '2026-11-12']);
    expect(report.hasMore).toBe(true);
    expect(report.nextBeforeDate).toBe('2026-11-12');

    // Page 2
    const page2 = await queryRecords({
      email: 'teacher@example.org',
      from: '2026-11-01',
      until: '2026-12-01',
      today: '2026-12-10',
      limit: 3,
      beforeDate: report.nextBeforeDate
    });
    expect(page2.records?.map((r) => r.date)).toEqual(['2026-11-11', '2026-11-10']);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextBeforeDate).toBeNull();
  });
});
