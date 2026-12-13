import { randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { getMigrationStatus, runMigrations } from '../src/index.js';
import { createIsolatedTestDatabase } from './test-database.js';
import {
  checkVenueEntryGuidanceReadiness,
  checkVenueFeatureReadiness,
  checkVenueWindowReadiness
} from '../../../apps/public-api/src/venue-suite.js';

const base = process.env.TEST_DATABASE_URL;
const suite = base ? describe : describe.skip;
const migrationsDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../migrations'
);

interface PracticeMethodRow {
  code: string;
  method_type: string;
  name_zh_tw: string;
  name_en: string;
  sort_order: number;
  parent_id: string | null;
  active: boolean;
  standard_minutes: number | null;
}

const expectedLeafEnglishNames: Readonly<Record<string, string>> = {
  guishou_fengxiang_guishuo: 'Fèng Xiáng Yǔ Guī Suō Technique',
  guishou_qiankun: 'Qián Kūn Technique',
  guishou_bagua: 'Bā Guà Gōng (Eight Hexagrams)',
  dayan_chu: 'EnerQi Beginner',
  dayan_gao: 'EnerQi Advanced',
  huichun_chu: 'YoungQi Beginner',
  huichun_zhong: 'YoungQi Intermediate',
  zhengyang_morning: 'VitalQi Morning Technique',
  huanghai: 'FlowQi',
  zhengyang_night: 'VitalQi Night Technique',
  jinggong_zhoutian: 'Circulatory Tranquility Technique',
  jinggong_songjing: 'Stillness Technique',
  lotus: 'LotusQi',
  jinggong_qixing: 'Bio-Alignment Technique',
  liuyin: 'Sound Therapy',
  heqi: 'HarmonyQi',
  sanwo: 'Sanwo Technique',
  wujing_shenghua: 'Stillness 5',
  // 5 Wuqinxi leaf forms intentionally unchanged
  wuqinxi_xiong: 'Bear Form',
  wuqinxi_hu: 'Tiger Form',
  wuqinxi_lu: 'Deer Form',
  wuqinxi_he: 'Crane Form',
  wuqinxi_yuan: 'Monkey Form'
};

const expectedGroupEnglishNames: Readonly<Record<string, string>> = {
  guishou: 'Turtle Longevity',
  dayan: 'EnerQi',
  huichun: 'YoungQi',
  zhengyang: 'VitalQi',
  wuqinxi: 'Five Elements Rejuvenation Technique',
  jinggong: 'Tranquility Technique'
};

const expectedAllEnglishNames: Readonly<Record<string, string>> = {
  ...expectedLeafEnglishNames,
  ...expectedGroupEnglishNames
};

const stageMigrationsUpTo = async (exclusiveUpperBound: string): Promise<string> => {
  const staged = await mkdtemp(path.join(tmpdir(), 'qigong-methods91-'));
  for (const name of await readdir(migrationsDirectory)) {
    if (/^\d{4}_.+\.sql$/.test(name) && name < exclusiveUpperBound) {
      await copyFile(path.join(migrationsDirectory, name), path.join(staged, name));
    }
  }
  return staged;
};

suite('Practice method English names migration (0091)', () => {
  it('applies cleanly on a fresh database with exact NFC English names for all 23 leaves and 6 groups', async () => {
    const db = await createIsolatedTestDatabase(base!);
    const staged = await stageMigrationsUpTo('0092_');
    try {
      const first = await runMigrations(db.pool, staged, 'method-names-fresh');
      expect(first.currentVersion).toBe('0091_update_practice_method_english_names.sql');
      expect(first.applied.at(-1)).toBe('0091_update_practice_method_english_names.sql');
      expect((await runMigrations(db.pool, staged, 'method-names-fresh-repeat')).applied).toEqual(
        []
      );

      const rows = (
        await db.pool.query<PracticeMethodRow>(
          'SELECT code, method_type, name_zh_tw, name_en, sort_order, parent_id, active, standard_minutes FROM core.practice_methods ORDER BY code'
        )
      ).rows;

      const leaves = rows.filter((row) => row.method_type === 'leaf');
      const groups = rows.filter((row) => row.method_type === 'group');
      expect(leaves).toHaveLength(23);
      expect(groups).toHaveLength(6);
      expect(rows).toHaveLength(29);

      const leafMap = Object.fromEntries(leaves.map((row) => [row.code, row.name_en]));
      const groupMap = Object.fromEntries(groups.map((row) => [row.code, row.name_en]));
      expect(leafMap).toEqual(expectedLeafEnglishNames);
      expect(groupMap).toEqual(expectedGroupEnglishNames);

      for (const row of rows) {
        expect(row.name_en).toBe(row.name_en.normalize('NFC'));
      }
      expect(leafMap.guishou_fengxiang_guishuo).toBe(
        'F\u00e8ng Xi\u00e1ng Y\u01d4 Gu\u012b Su\u014d Technique'
      );
      expect(leafMap.guishou_qiankun).toBe('Qi\u00e1n K\u016bn Technique');
      expect(leafMap.guishou_bagua).toBe('B\u0101 Gu\u00e0 G\u014dng (Eight Hexagrams)');

      const status = await getMigrationStatus(
        db.pool,
        '0001_platform_baseline.sql',
        '0091_update_practice_method_english_names.sql'
      );
      expect(status).toEqual({
        currentVersion: '0091_update_practice_method_english_names.sql',
        minimumVersion: '0001_platform_baseline.sql',
        maximumVersion: '0091_update_practice_method_english_names.sql',
        ready: true
      });
    } finally {
      await rm(staged, { recursive: true, force: true });
      await db.dispose();
    }
  });

  it('upgrades cleanly from 0090 to 0091 while preserving non-name_en columns, rollups, badges, rule versions, and historical journal snapshots', async () => {
    const db = await createIsolatedTestDatabase(base!);
    const staged = await mkdtemp(path.join(tmpdir(), 'qigong-methods90-'));
    try {
      for (const name of await readdir(migrationsDirectory)) {
        if (/^\d{4}_.+\.sql$/.test(name) && name < '0091_') {
          await copyFile(path.join(migrationsDirectory, name), path.join(staged, name));
        }
      }
      const beforeMigration = await runMigrations(db.pool, staged, 'methods-0090');
      expect(beforeMigration.currentVersion).toBe('0090_global_source_nicknames.sql');

      // Seed a historical journal publication with pre-0091 method_snapshot.
      const checkinId = (
        await db.pool.query<{ id: string }>(
          `WITH g AS (
             INSERT INTO core.regions(code, region_type, name_zh_tw, name_en)
             VALUES ('m91-global', 'global', '全球', 'Global') RETURNING id
           ), c AS (
             INSERT INTO core.regions(parent_region_id, code, region_type, name_zh_tw, name_en)
             SELECT id, 'm91-country', 'country', '國家', 'Country' FROM g RETURNING id
           ), r AS (
             INSERT INTO core.regions(parent_region_id, code, region_type, name_zh_tw, name_en)
             SELECT id, 'm91-region', 'operational', '地區', 'Region' FROM c RETURNING id
           ), p AS (
             INSERT INTO identity.people(preferred_name) VALUES ('Synthetic learner') RETURNING id
           ), i AS (
             INSERT INTO identity.platform_identities(person_id, platform, external_subject_id)
             SELECT id, 'telegram', '9100910091' FROM p RETURNING id, person_id
           ), a AS (
             INSERT INTO core.person_region_assignments(person_id, region_id, assignment_type, valid_from)
             SELECT p.id, r.id, 'primary', CURRENT_DATE - 1 FROM p, r RETURNING id
           )
           INSERT INTO core.checkins(person_id, submitted_via_identity_id, practice_date, practice_timezone, entry_kind, region_assignment_id)
           SELECT i.person_id, i.id, CURRENT_DATE, 'UTC', 'regular', a.id FROM i, a RETURNING id`
        )
      ).rows[0]!.id;

      const historicalSnapshot = [{ en: 'Dayan Form 1', zh_TW: '大雁初' }];
      await db.pool.query(
        `INSERT INTO core.journal_publications(
           checkin_id, person_id, identity_id, revision, active, external_enabled,
           share_note, share_feelings, alias, practice_date, note_snapshot, method_snapshot, tag_snapshot
         )
         SELECT id, person_id, submitted_via_identity_id, 1, TRUE, FALSE,
           TRUE, FALSE, 'Synthetic alias', practice_date, 'Historical note', $2::jsonb, '[]'::jsonb
         FROM core.checkins WHERE id = $1`,
        [checkinId, JSON.stringify(historicalSnapshot)]
      );

      const beforeMethods = (
        await db.pool.query<PracticeMethodRow>(
          'SELECT code, method_type, name_zh_tw, name_en, sort_order, parent_id, active, standard_minutes FROM core.practice_methods ORDER BY code'
        )
      ).rows;
      const beforeRollups = (
        await db.pool.query('SELECT * FROM core.practice_method_group_rollups ORDER BY 1, 2')
      ).rows;
      const beforeBadgeDefs = (
        await db.pool.query('SELECT * FROM core.practice_badge_definitions ORDER BY code')
      ).rows;
      const beforeRuleVersions = (
        await db.pool.query(
          'SELECT * FROM core.achievement_rule_versions ORDER BY badge_code, rule_version'
        )
      ).rows;
      const beforeLedger = (
        await db.pool.query(
          "SELECT version, checksum FROM public.schema_migrations WHERE version < '0091_' ORDER BY version"
        )
      ).rows;

      await copyFile(
        path.join(migrationsDirectory, '0091_update_practice_method_english_names.sql'),
        path.join(staged, '0091_update_practice_method_english_names.sql')
      );

      const upgraded = await runMigrations(db.pool, staged, 'methods-0091');
      expect(upgraded.applied).toEqual(['0091_update_practice_method_english_names.sql']);
      expect(upgraded.currentVersion).toBe('0091_update_practice_method_english_names.sql');
      expect((await runMigrations(db.pool, staged, 'methods-0091-repeat')).applied).toEqual([]);

      const afterMethods = (
        await db.pool.query<PracticeMethodRow>(
          'SELECT code, method_type, name_zh_tw, name_en, sort_order, parent_id, active, standard_minutes FROM core.practice_methods ORDER BY code'
        )
      ).rows;

      expect(afterMethods).toHaveLength(beforeMethods.length);
      for (const [index, afterRow] of afterMethods.entries()) {
        const beforeRow = beforeMethods[index]!;
        expect(afterRow.code).toBe(beforeRow.code);
        expect(afterRow.method_type).toBe(beforeRow.method_type);
        expect(afterRow.name_zh_tw).toBe(beforeRow.name_zh_tw);
        expect(afterRow.sort_order).toBe(beforeRow.sort_order);
        expect(afterRow.parent_id).toBe(beforeRow.parent_id);
        expect(afterRow.active).toBe(beforeRow.active);
        expect(afterRow.standard_minutes).toBe(beforeRow.standard_minutes);
        expect(afterRow.name_en).toBe(expectedAllEnglishNames[afterRow.code]);
        expect(afterRow.name_en).toBe(afterRow.name_en.normalize('NFC'));
      }

      // 5 Wuqinxi leaves must remain completely identical to 0090.
      for (const wuqinxiCode of [
        'wuqinxi_xiong',
        'wuqinxi_hu',
        'wuqinxi_lu',
        'wuqinxi_he',
        'wuqinxi_yuan'
      ]) {
        const beforeRow = beforeMethods.find((row) => row.code === wuqinxiCode);
        const afterRow = afterMethods.find((row) => row.code === wuqinxiCode);
        expect(afterRow).toEqual(beforeRow);
      }

      // Rollups, badge definitions, achievement rule versions, and historical snapshots must be untouched.
      expect(
        (await db.pool.query('SELECT * FROM core.practice_method_group_rollups ORDER BY 1, 2')).rows
      ).toEqual(beforeRollups);
      expect(
        (await db.pool.query('SELECT * FROM core.practice_badge_definitions ORDER BY code')).rows
      ).toEqual(beforeBadgeDefs);
      expect(
        (
          await db.pool.query(
            'SELECT * FROM core.achievement_rule_versions ORDER BY badge_code, rule_version'
          )
        ).rows
      ).toEqual(beforeRuleVersions);
      expect(
        (
          await db.pool.query<{ method_snapshot: unknown }>(
            'SELECT method_snapshot FROM core.journal_publications WHERE checkin_id = $1',
            [checkinId]
          )
        ).rows[0]!.method_snapshot
      ).toEqual(historicalSnapshot);
      expect(
        (
          await db.pool.query(
            "SELECT version, checksum FROM public.schema_migrations WHERE version < '0091_' ORDER BY version"
          )
        ).rows
      ).toEqual(beforeLedger);
    } finally {
      await rm(staged, { recursive: true, force: true });
      await db.dispose();
    }
  });

  it('rejects schema91 venue readiness probes when a predecessor migration is missing or an unknown version is present', async () => {
    const db = await createIsolatedTestDatabase(base!);
    const staged = await stageMigrationsUpTo('0092_');
    const runtimeRole = 'method91_readiness_' + randomUUID().replaceAll('-', '');
    let runtimePool: pg.Pool | undefined;
    let roleCreated = false;
    try {
      const migrated = await runMigrations(db.pool, staged, 'methods-0091-guard');
      expect(migrated.currentVersion).toBe('0091_update_practice_method_english_names.sql');

      const password = randomBytes(24).toString('hex');
      await db.pool.query(
        `CREATE ROLE ${runtimeRole} LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${password}'`
      );
      roleCreated = true;
      await db.pool.query(`GRANT qigong_api_runtime TO ${runtimeRole}`);
      const runtimeUrl = new URL(db.databaseUrl);
      runtimeUrl.username = runtimeRole;
      runtimeUrl.password = password;
      runtimePool = new pg.Pool({ connectionString: runtimeUrl.href, max: 5 });

      const probeAll = async () => ({
        window: (await checkVenueWindowReadiness(runtimePool!)).ready,
        entry: (await checkVenueEntryGuidanceReadiness(runtimePool!)).ready,
        history: (await checkVenueFeatureReadiness(runtimePool!, 'history')).ready,
        debug: (await checkVenueFeatureReadiness(runtimePool!, 'debug')).ready
      });

      expect(await probeAll()).toEqual({ window: true, entry: true, history: true, debug: true });

      const saved0089 = (
        await db.pool.query<{
          version: string;
          checksum: string;
          applied_at: Date;
          duration_ms: number;
          deployed_by: string;
        }>(
          "SELECT version, checksum, applied_at, duration_ms, deployed_by FROM public.schema_migrations WHERE version = '0089_update_privacy_policy_my_shares_copy.sql'"
        )
      ).rows[0]!;

      // 1. Missing 0089 with count(*)=90 and max(version)=0091 must fail closed.
      await db.pool.query(
        "DELETE FROM public.schema_migrations WHERE version = '0089_update_privacy_policy_my_shares_copy.sql'"
      );
      expect(await probeAll()).toEqual({
        window: false,
        entry: false,
        history: false,
        debug: false
      });

      // 2. Missing 0089 substituted with an unknown version (count(*)=91, max=0091, 0090 present) must fail closed.
      await db.pool.query(
        "INSERT INTO public.schema_migrations(version, checksum, duration_ms, deployed_by) VALUES ('0089_unknown_forged.sql', $1, 1, 'tamper-test')",
        ['0'.repeat(64)]
      );
      expect(await probeAll()).toEqual({
        window: false,
        entry: false,
        history: false,
        debug: false
      });

      // Restore 0089 and remove forged 0089.
      await db.pool.query(
        "DELETE FROM public.schema_migrations WHERE version = '0089_unknown_forged.sql'"
      );
      await db.pool.query(
        'INSERT INTO public.schema_migrations(version, checksum, applied_at, duration_ms, deployed_by) VALUES ($1, $2, $3, $4, $5)',
        [
          saved0089.version,
          saved0089.checksum,
          saved0089.applied_at,
          saved0089.duration_ms,
          saved0089.deployed_by
        ]
      );

      // 3. Missing earlier predecessor (0064) substituted with an unknown version (count(*)=91, 0089+0090+0091 present) must fail closed.
      const saved0064 = (
        await db.pool.query<{
          version: string;
          checksum: string;
          applied_at: Date;
          duration_ms: number;
          deployed_by: string;
        }>(
          "SELECT version, checksum, applied_at, duration_ms, deployed_by FROM public.schema_migrations WHERE version = '0064_admin_mcp_read_facade.sql'"
        )
      ).rows[0]!;
      await db.pool.query(
        "DELETE FROM public.schema_migrations WHERE version = '0064_admin_mcp_read_facade.sql'"
      );
      await db.pool.query(
        "INSERT INTO public.schema_migrations(version, checksum, duration_ms, deployed_by) VALUES ('0064_unknown_forged.sql', $1, 1, 'tamper-test')",
        ['1'.repeat(64)]
      );
      expect(await probeAll()).toEqual({
        window: false,
        entry: false,
        history: false,
        debug: false
      });

      // Restore 0064 and remove forged 0064.
      await db.pool.query(
        "DELETE FROM public.schema_migrations WHERE version = '0064_unknown_forged.sql'"
      );
      await db.pool.query(
        'INSERT INTO public.schema_migrations(version, checksum, applied_at, duration_ms, deployed_by) VALUES ($1, $2, $3, $4, $5)',
        [
          saved0064.version,
          saved0064.checksum,
          saved0064.applied_at,
          saved0064.duration_ms,
          saved0064.deployed_by
        ]
      );

      // 4. Extra unknown version alongside all 91 valid migrations (count(*)=92, max=0091) must fail closed.
      await db.pool.query(
        "INSERT INTO public.schema_migrations(version, checksum, duration_ms, deployed_by) VALUES ('0000_unknown_extra.sql', $1, 1, 'tamper-test')",
        ['2'.repeat(64)]
      );
      expect(await probeAll()).toEqual({
        window: false,
        entry: false,
        history: false,
        debug: false
      });

      // Remove extra unknown version and confirm clean 0091 readiness recovers.
      await db.pool.query(
        "DELETE FROM public.schema_migrations WHERE version = '0000_unknown_extra.sql'"
      );
      expect(await probeAll()).toEqual({ window: true, entry: true, history: true, debug: true });
    } finally {
      await runtimePool?.end();
      if (roleCreated) await db.pool.query(`DROP ROLE ${runtimeRole}`);
      await rm(staged, { recursive: true, force: true });
      await db.dispose();
    }
  });
});
