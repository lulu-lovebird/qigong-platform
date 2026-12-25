import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from '../src/index.js';
import { getMigrationStatus, runMigrations, withRequestContext } from '../src/index.js';
import { createIsolatedTestDatabase } from './test-database.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const currentMigrationsDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../migrations'
);

describeWithDatabase('repository migrations', () => {
  let pool: Pool;
  let dispose: () => Promise<void>;
  let migrationsDirectory: string;
  let profileMigrationsDirectory: string;

  // Controlled roles are cluster-wide; dispose each migrated DB before replaying the chain.
  beforeEach(async () => {
    const database = await createIsolatedTestDatabase(databaseUrl!);
    pool = database.pool;
    dispose = () => database.dispose();
    // Keep historical upgrade cases pinned to their schema25 artifact.
    migrationsDirectory = await mkdtemp(path.join(tmpdir(), 'qigong-historical-chain-'));
    profileMigrationsDirectory = await mkdtemp(path.join(tmpdir(), 'qigong-profile-chain-'));
    for (const name of await readdir(currentMigrationsDirectory))
      if (name.endsWith('.sql') && name < '0027_')
        await copyFile(
          path.join(currentMigrationsDirectory, name),
          path.join(profileMigrationsDirectory, name)
        );
    for (const name of await readdir(currentMigrationsDirectory))
      if (name.endsWith('.sql') && name < '0026_')
        await copyFile(
          path.join(currentMigrationsDirectory, name),
          path.join(migrationsDirectory, name)
        );
  });

  afterEach(async () => {
    await dispose();
    await rm(migrationsDirectory, { recursive: true, force: true });
    await rm(profileMigrationsDirectory, { recursive: true, force: true });
  });

  it('applies the checked-in chain idempotently and satisfies readiness', async () => {
    const first = await runMigrations(pool, currentMigrationsDirectory, 'vitest');
    const second = await runMigrations(pool, currentMigrationsDirectory, 'vitest');
    const status = await getMigrationStatus(
      pool,
      '0001_platform_baseline.sql',
      '0104_website_external_checkin_write.sql'
    );

    expect(first.applied).toEqual([
      '0001_platform_baseline.sql',
      '0002_identity_region_rbac.sql',
      '0003_runtime_roles_and_rls.sql',
      '0004_messaging_onboarding.sql',
      '0005_admin_sessions.sql',
      '0006_runtime_migration_visibility.sql',
      '0007_telegram_onboarding.sql',
      '0008_verified_onboarding_details.sql',
      '0009_onboarding_notifications.sql',
      '0010_telegram_checkins.sql',
      '0011_telegram_checkin_history.sql',
      '0012_telegram_method_hierarchy.sql',
      '0013_line_onboarding.sql',
      '0014_no_implicit_identity_linking.sql',
      '0015_channel_locales.sql',
      '0016_whatsapp_onboarding.sql',
      '0017_admin_reporting.sql',
      '0018_private_practice_notes_and_tags.sql',
      '0019_admin_access_approval.sql',
      '0020_admin_grant_management.sql',
      '0021_telegram_learner_workspace.sql',
      '0022_journal_sharing.sql',
      '0023_learner_privacy_consent.sql',
      '0024_learner_workspaces.sql',
      '0025_telegram_miniapp_sessions.sql',
      '0026_admin_oidc_profile.sql',
      '0027_whatsapp_browser_sessions.sql',
      '0028_telegram_reminders.sql',
      '0029_line_invites.sql',
      '0030_line_journal_stream.sql',
      '0031_line_verified_profile_names.sql',
      '0032_review_notifications.sql',
      '0033_line_invite_continuation.sql',
      '0034_community_note_sharing.sql',
      '0035_simplified_chinese_locale.sql',
      '0036_feeling_tag_simplified_labels.sql',
      '0037_learner_author_names.sql',
      '0038_admin_achievements.sql',
      '0039_achievement_personal_export.sql',
      '0040_achievement_management_drafts.sql',
      '0041_independent_activity_drafts.sql',
      '0042_activity_consecutive_drafts.sql',
      '0043_achievement_rule_versions.sql',
      '0044_achievement_publication_candidates.sql',
      '0045_versioned_achievement_runtime.sql',
      '0046_achievement_evaluation_and_readers.sql',
      '0047_channel_invitations.sql',
      '0048_practice_fields_and_nfc_attendance.sql',
      '0049_nfc_attendance_security_quarantine.sql',
      '0050_venue_attendance_security_contract.sql',
      '0051_venue_qr_attendance.sql',
      '0052_venue_personal_history.sql',
      '0053_venue_management.sql',
      '0054_venue_people_read.sql',
      '0055_venue_distance_debug.sql',
      '0056_venue_cks_distance_debug.sql',
      '0057_venue_test_scope.sql',
      '0058_venue_early_checkin_window.sql',
      '0059_telegram_learner_review.sql',
      '0060_venue_entry_guidance.sql',
      '0061_venue_attendance_reporting.sql',
      '0062_venue_attendance_badges.sql',
      '0063_practice_guidance.sql',
      '0064_admin_mcp_read_facade.sql',
      '0065_whatsapp_venue_authority.sql',
      '0066_practice_badge_receipts.sql',
      '0067_line_profile_change_only.sql',
      '0068_learner_roster_import.sql',
      '0069_practice_guidance_rich_cards.sql',
      '0070_learner_roster_flexible_match.sql',
      '0071_whatsapp_author_names.sql',
      '0072_website_reporting_phase_a.sql',
      '0073_practice_minutes_stats.sql',
      '0074_whatsapp_community_notes.sql',
      '0075_admin_learner_directory.sql',
      '0076_editable_privacy_policy.sql',
      '0077_website_learner_records.sql',
      '0078_retire_combo_jinggong_and_add_wujing.sql',
      '0079_wujing_in_jinggong_stats_and_badges.sql',
      '0080_admin_mcp_oidc_principal_resolver.sql',
      '0081_admin_mcp_phase1_read_facade.sql',
      '0082_admin_mcp_phase2_operations.sql',
      '0083_admin_mcp_phase2_invites.sql',
      '0084_admin_mcp_phase2_tags_venues.sql',
      '0085_admin_mcp_phase2_achievements.sql',
      '0086_admin_achievement_phase2_icons.sql',
      '0087_global_learner_leaderboard.sql',
      '0088_achievement_version_catalog_perf.sql',
      '0089_update_privacy_policy_my_shares_copy.sql',
      '0090_global_source_nicknames.sql',
      '0091_update_practice_method_english_names.sql',
      '0092_telegram_optional_locale.sql',
      '0093_sg_my_hk_roster_partial_match.sql',
      '0094_sg_my_hk_cross_script_email_phone_match.sql',
      '0095_guishou_daily_digest.sql',
      '0096_guishou_all_learners.sql',
      '0097_reconsider_learner_applications.sql',
      '0098_roster_pending_recheck.sql',
      '0099_roster_region_filter.sql',
      '0100_admin_edit_pending_application.sql',
      '0101_line_entry_status.sql',
      '0102_telegram_nudge_reminders.sql',
      '0103_telegram_badge_spotlight.sql',
      '0104_website_external_checkin_write.sql'
    ]);
    expect(second.applied).toEqual([]);
    expect(status).toEqual({
      currentVersion: '0104_website_external_checkin_write.sql',
      minimumVersion: '0001_platform_baseline.sql',
      maximumVersion: '0104_website_external_checkin_write.sql',
      ready: true
    });
    const optionalLocaleContract = await pool.query<{
      prosecdef: boolean;
      proconfig: string[];
      api_exec: boolean;
      public_exec: boolean;
      worker_exec: boolean;
      non_owner_exec_grantees: string[] | null;
      absent_locale: string | null;
    }>(
      `SELECT
         p.prosecdef,
         p.proconfig,
         has_function_privilege('qigong_api_runtime', p.oid, 'EXECUTE') AS api_exec,
         has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
         has_function_privilege('qigong_worker_runtime', p.oid, 'EXECUTE') AS worker_exec,
         (
           SELECT array_agg(DISTINCT r.rolname::text ORDER BY r.rolname::text)
           FROM aclexplode(p.proacl) a
           JOIN pg_roles r ON r.oid = a.grantee
           WHERE a.privilege_type = 'EXECUTE'
             AND a.grantee <> p.proowner
         ) AS non_owner_exec_grantees,
         platform.find_identity_locale('telegram', '000000000') AS absent_locale
       FROM pg_proc p
       WHERE p.oid = 'platform.find_identity_locale(text,text)'::regprocedure`
    );
    expect(optionalLocaleContract.rows).toEqual([
      {
        prosecdef: true,
        proconfig: ['search_path=pg_catalog'],
        api_exec: true,
        public_exec: false,
        worker_exec: false,
        non_owner_exec_grantees: ['qigong_api_runtime'],
        absent_locale: null
      }
    ]);
  });

  it('upgrades schema64 through65/66 to67 without changing existing identities, Session credentials or LINE venue writer ACLs', async () => {
    const oldDirectory = await mkdtemp(path.join(tmpdir(), 'qigong-schema64-upgrade-'));
    try {
      for (const name of await readdir(currentMigrationsDirectory))
        if (/^\d{4}_.+\.sql$/.test(name) && name < '0065_')
          await copyFile(
            path.join(currentMigrationsDirectory, name),
            path.join(oldDirectory, name)
          );
      expect((await runMigrations(pool, oldDirectory)).currentVersion).toBe(
        '0064_admin_mcp_read_facade.sql'
      );
      const person = (
        await pool.query<{ id: string }>(
          "INSERT INTO identity.people(preferred_name) VALUES('Synthetic upgrade learner') RETURNING id"
        )
      ).rows[0]!.id;
      const identity = (
        await pool.query<{ id: string }>(
          "INSERT INTO identity.platform_identities(person_id,platform,external_subject_id) VALUES($1,'whatsapp','60110000999') RETURNING id",
          [person]
        )
      ).rows[0]!.id;
      await pool.query(
        "INSERT INTO platform.whatsapp_browser_sessions(token_hash,csrf_hash,identity_id,person_id,remembered,expires_at) VALUES(public.digest('synthetic-upgrade-session','sha256'),public.digest('synthetic-upgrade-csrf','sha256'),$1,$2,TRUE,clock_timestamp()+INTERVAL '1 day')",
        [identity, person]
      );
      const before = {
        people: (await pool.query('SELECT * FROM identity.people ORDER BY id')).rows,
        identities: (await pool.query('SELECT * FROM identity.platform_identities ORDER BY id'))
          .rows,
        sessions: (await pool.query('SELECT * FROM platform.whatsapp_browser_sessions ORDER BY id'))
          .rows,
        ledger: (
          await pool.query('SELECT version,checksum FROM public.schema_migrations ORDER BY version')
        ).rows,
        line: (
          await pool.query(
            "SELECT oid::regprocedure::text signature,proacl::text acl,pg_get_functiondef(oid) definition FROM pg_proc WHERE oid IN ('platform.venue_qr_checkin(text,text,double precision,double precision)'::regprocedure,'platform.venue_debug_checkin(text,text,double precision,double precision,bigint,bigint,text)'::regprocedure) ORDER BY 1"
          )
        ).rows
      };
      expect((await runMigrations(pool, currentMigrationsDirectory)).applied).toEqual([
        '0065_whatsapp_venue_authority.sql',
        '0066_practice_badge_receipts.sql',
        '0067_line_profile_change_only.sql',
        '0068_learner_roster_import.sql',
        '0069_practice_guidance_rich_cards.sql',
        '0070_learner_roster_flexible_match.sql',
        '0071_whatsapp_author_names.sql',
        '0072_website_reporting_phase_a.sql',
        '0073_practice_minutes_stats.sql',
        '0074_whatsapp_community_notes.sql',
        '0075_admin_learner_directory.sql',
        '0076_editable_privacy_policy.sql',
        '0077_website_learner_records.sql',
        '0078_retire_combo_jinggong_and_add_wujing.sql',
        '0079_wujing_in_jinggong_stats_and_badges.sql',
        '0080_admin_mcp_oidc_principal_resolver.sql',
        '0081_admin_mcp_phase1_read_facade.sql',
        '0082_admin_mcp_phase2_operations.sql',
        '0083_admin_mcp_phase2_invites.sql',
        '0084_admin_mcp_phase2_tags_venues.sql',
        '0085_admin_mcp_phase2_achievements.sql',
        '0086_admin_achievement_phase2_icons.sql',
        '0087_global_learner_leaderboard.sql',
        '0088_achievement_version_catalog_perf.sql',
        '0089_update_privacy_policy_my_shares_copy.sql',
        '0090_global_source_nicknames.sql',
        '0091_update_practice_method_english_names.sql',
        '0092_telegram_optional_locale.sql',
        '0093_sg_my_hk_roster_partial_match.sql',
        '0094_sg_my_hk_cross_script_email_phone_match.sql',
        '0095_guishou_daily_digest.sql',
        '0096_guishou_all_learners.sql',
        '0097_reconsider_learner_applications.sql',
        '0098_roster_pending_recheck.sql',
        '0099_roster_region_filter.sql',
        '0100_admin_edit_pending_application.sql',
        '0101_line_entry_status.sql',
        '0102_telegram_nudge_reminders.sql',
        '0103_telegram_badge_spotlight.sql',
        '0104_website_external_checkin_write.sql'
      ]);
      expect((await runMigrations(pool, currentMigrationsDirectory)).applied).toEqual([]);
      expect((await pool.query('SELECT * FROM identity.people ORDER BY id')).rows).toEqual(
        before.people
      );
      expect(
        (await pool.query('SELECT * FROM identity.platform_identities ORDER BY id')).rows
      ).toEqual(before.identities);
      expect(
        (await pool.query('SELECT * FROM platform.whatsapp_browser_sessions ORDER BY id')).rows
      ).toEqual(before.sessions);
      expect(
        (
          await pool.query(
            "SELECT version,checksum FROM public.schema_migrations WHERE version<'0065_' ORDER BY version"
          )
        ).rows
      ).toEqual(before.ledger);
      expect(
        (
          await pool.query(
            "SELECT oid::regprocedure::text signature,proacl::text acl,pg_get_functiondef(oid) definition FROM pg_proc WHERE oid IN ('platform.venue_qr_checkin(text,text,double precision,double precision)'::regprocedure,'platform.venue_debug_checkin(text,text,double precision,double precision,bigint,bigint,text)'::regprocedure) ORDER BY 1"
          )
        ).rows
      ).toEqual(before.line);
      expect(
        await getMigrationStatus(
          pool,
          '0001_platform_baseline.sql',
          '0104_website_external_checkin_write.sql'
        )
      ).toMatchObject({ ready: true });
      expect(
        await getMigrationStatus(
          pool,
          '0001_platform_baseline.sql',
          '0066_practice_badge_receipts.sql'
        )
      ).toMatchObject({ ready: false });
      expect(
        await getMigrationStatus(
          pool,
          '0001_platform_baseline.sql',
          '0064_admin_mcp_read_facade.sql'
        )
      ).toMatchObject({ ready: false });
      expect(
        (await pool.query('SELECT count(*)::int count FROM core.field_attendance')).rows[0]
      ).toEqual({ count: 0 });
    } finally {
      await rm(oldDirectory, { recursive: true, force: true });
    }
  });

  it('upgrades 0025 to the profile contract without backfilling emails, changing permissions or invalidating sessions', async () => {
    await runMigrations(pool, migrationsDirectory, 'profile-old');
    const id = (
      await pool.query<{ id: string }>(
        "INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES('https://profile.example.invalid','preserved','Preserved administrator') RETURNING id"
      )
    ).rows[0]!.id;
    await pool.query(
      "INSERT INTO admin.role_grants(principal_id,role_id,scope_type,reason) SELECT $1,id,'global','Preserved grant' FROM admin.roles WHERE code='global_viewer'",
      [id]
    );
    await pool.query(
      "INSERT INTO admin.sessions(token_hash,principal_id,expires_at) VALUES(public.digest('synthetic','sha256'),$1,clock_timestamp()+INTERVAL '1 hour')",
      [id]
    );
    const tables = (
      await pool.query<{ schema: string; name: string }>(
        "SELECT schemaname schema,tablename name FROM pg_tables WHERE schemaname IN ('identity','core','platform','admin','audit','ops') AND NOT(schemaname='core' AND tablename='platform_metadata') ORDER BY 1,2"
      )
    ).rows;
    const hash = async (t: { schema: string; name: string }) =>
      (
        await pool.query<{ hash: string }>(
          "SELECT md5(coalesce(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text)::text,'')) hash FROM " +
            t.schema +
            '.' +
            t.name +
            ' r'
        )
      ).rows[0]!.hash;
    const before = await Promise.all(tables.map(hash));
    expect(
      (await pool.query('SELECT ops.telegram_miniapp_schema_ready() ready')).rows[0].ready
    ).toBe(true);
    expect((await runMigrations(pool, profileMigrationsDirectory, 'profile-new')).applied).toEqual([
      '0026_admin_oidc_profile.sql'
    ]);
    expect(
      (await runMigrations(pool, profileMigrationsDirectory, 'profile-repeat')).applied
    ).toEqual([]);
    expect(await Promise.all(tables.map(hash))).toEqual(before);
    expect(
      (await pool.query('SELECT email FROM admin.principals WHERE id=$1', [id])).rows[0].email
    ).toBeNull();
    expect(
      (
        await getMigrationStatus(
          pool,
          '0025_telegram_miniapp_sessions.sql',
          '0025_telegram_miniapp_sessions.sql'
        )
      ).ready
    ).toBe(false);
    expect(
      (await getMigrationStatus(pool, '0026_admin_oidc_profile.sql', '0026_admin_oidc_profile.sql'))
        .ready
    ).toBe(true);
    expect(
      (
        await pool.query(
          'SELECT ops.admin_oidc_profile_schema_ready() current,ops.telegram_miniapp_schema_ready() previous'
        )
      ).rows[0]
    ).toEqual({ current: true, previous: false });
  });
  it('upgrades 0021 with explicit regional consent boundaries and targeted session revocation', async () => {
    const staging = await mkdtemp(path.join(tmpdir(), 'qigong-journal-upgrade-'));
    try {
      for (const name of await readdir(migrationsDirectory))
        if (name.endsWith('.sql') && name < '0022_')
          await copyFile(path.join(migrationsDirectory, name), path.join(staging, name));
      await runMigrations(pool, staging, 'vitest');
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    const region = (
      await pool.query<{ id: string }>(
        "WITH g AS (INSERT INTO core.regions(code,region_type,name_zh_tw,name_en) VALUES('upgrade-global','global','全球','Global') RETURNING id),k AS (INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) SELECT id,'upgrade-country','country','國家','Country' FROM g RETURNING id) INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) SELECT id,'upgrade-region','operational','地區','Region' FROM k RETURNING id"
      )
    ).rows[0]!.id;
    const ids: string[] = [];
    for (const role of ['regional_viewer', 'global_viewer']) {
      const id = (
        await pool.query<{ id: string }>(
          "INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES('https://upgrade.example',$1,$1) RETURNING id",
          [role]
        )
      ).rows[0]!.id;
      ids.push(id);
      await pool.query(
        "INSERT INTO admin.role_grants(principal_id,role_id,scope_type,region_id,reason) SELECT $1,id,$2,$3,'Existing verified access' FROM admin.roles WHERE code=$4",
        [
          id,
          role === 'regional_viewer' ? 'region' : 'global',
          role === 'regional_viewer' ? region : null,
          role
        ]
      );
      await pool.query(
        "INSERT INTO admin.sessions(token_hash,principal_id,expires_at) VALUES(public.digest($1,'sha256'),$2,clock_timestamp()+INTERVAL '1 hour')",
        [role, id]
      );
    }
    const grants = (await pool.query('SELECT * FROM admin.role_grants ORDER BY id')).rows;
    expect((await runMigrations(pool, migrationsDirectory, 'vitest')).applied).toEqual([
      '0022_journal_sharing.sql',
      '0023_learner_privacy_consent.sql',
      '0024_learner_workspaces.sql',
      '0025_telegram_miniapp_sessions.sql'
    ]);
    expect((await runMigrations(pool, migrationsDirectory, 'vitest')).applied).toEqual([]);
    expect((await pool.query('SELECT * FROM admin.role_grants ORDER BY id')).rows).toEqual(grants);
    const sessions = (
      await pool.query<{ principal_id: string; revoked_at: Date | null }>(
        'SELECT principal_id,revoked_at FROM admin.sessions'
      )
    ).rows;
    expect(sessions.find((s) => s.principal_id === ids[0])?.revoked_at).not.toBeNull();
    expect(sessions.find((s) => s.principal_id === ids[1])?.revoked_at).toBeNull();
    expect(
      (await pool.query<{ count: string }>('SELECT count(*) FROM core.journal_publications'))
        .rows[0]!.count
    ).toBe('0');
    expect(
      (
        await pool.query<{ count: string }>(
          "SELECT count(*) FROM audit.events WHERE action='journal.regional_read_enabled'"
        )
      ).rows[0]!.count
    ).toBe('1');
    expect(
      (await pool.query<{ ready: boolean }>('SELECT ops.telegram_miniapp_schema_ready() ready'))
        .rows[0]!.ready
    ).toBe(true);
    expect(
      (await pool.query<{ ready: boolean }>('SELECT ops.telegram_workspace_schema_ready() ready'))
        .rows[0]!.ready
    ).toBe(false);
  });
  it('upgrades 0022 without publishing old data or accepting users, preserving journal and access history', async () => {
    const staging = await mkdtemp(path.join(tmpdir(), 'qigong-privacy-upgrade-'));
    try {
      for (const name of await readdir(migrationsDirectory))
        if (name.endsWith('.sql') && name < '0023_')
          await copyFile(path.join(migrationsDirectory, name), path.join(staging, name));
      await runMigrations(pool, staging, 'privacy-old');
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    const person = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.people(preferred_name,practice_timezone) VALUES('Preserved learner','UTC') RETURNING id"
      )
    ).rows[0]!.id;
    const identity = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.platform_identities(person_id,platform,external_subject_id) VALUES($1,'telegram','81234567') RETURNING id",
        [person]
      )
    ).rows[0]!.id;
    const region = (
      await pool.query<{ id: string }>(
        "WITH g AS(INSERT INTO core.regions(code,region_type,name_zh_tw,name_en) VALUES('privacy-global','global','全球','Global') RETURNING id),c AS(INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) SELECT id,'privacy-country','country','國家','Country' FROM g RETURNING id) INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) SELECT id,'privacy-region','operational','地區','Region' FROM c RETURNING id"
      )
    ).rows[0]!.id;
    const assignment = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.person_region_assignments(person_id,region_id,assignment_type,valid_from) VALUES($1,$2,'primary',CURRENT_DATE-1) RETURNING id",
        [person, region]
      )
    ).rows[0]!.id;
    const checkin = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.checkins(person_id,submitted_via_identity_id,practice_date,practice_timezone,entry_kind,region_assignment_id) VALUES($1,$2,CURRENT_DATE,'UTC','regular',$3) RETURNING id",
        [person, identity, assignment]
      )
    ).rows[0]!.id;
    await pool.query(
      "INSERT INTO core.checkin_notes(checkin_id,person_id,practice_note) VALUES($1,$2,'Private legacy reflection')",
      [checkin, person]
    );
    await pool.query(
      "INSERT INTO core.journal_publications(checkin_id,person_id,identity_id,revision,active,external_enabled,share_note,share_feelings,alias,practice_date,note_snapshot,method_snapshot,tag_snapshot) VALUES($1,$2,$3,1,FALSE,FALSE,TRUE,FALSE,'Old alias',CURRENT_DATE,'Older withdrawn snapshot','[]','[]')",
      [checkin, person, identity]
    );
    const before = {
      people: (await pool.query('SELECT * FROM identity.people ORDER BY id')).rows,
      notes: (await pool.query('SELECT * FROM core.checkin_notes ORDER BY checkin_id')).rows,
      publications: (
        await pool.query('SELECT to_jsonb(j) data FROM core.journal_publications j ORDER BY id')
      ).rows
    };
    expect((await runMigrations(pool, migrationsDirectory, 'privacy-new')).applied).toEqual([
      '0023_learner_privacy_consent.sql',
      '0024_learner_workspaces.sql',
      '0025_telegram_miniapp_sessions.sql'
    ]);
    expect((await runMigrations(pool, migrationsDirectory, 'privacy-repeat')).applied).toEqual([]);
    expect((await pool.query('SELECT * FROM identity.people ORDER BY id')).rows).toEqual(
      before.people
    );
    expect((await pool.query('SELECT * FROM core.checkin_notes ORDER BY checkin_id')).rows).toEqual(
      before.notes
    );
    expect(
      (
        await pool.query(
          "SELECT to_jsonb(j)-'shared_with_staff' data FROM core.journal_publications j ORDER BY id"
        )
      ).rows
    ).toEqual(before.publications);
    expect(
      (
        await pool.query<{ count: string }>(
          'SELECT count(*) FROM platform.learner_privacy_acceptances'
        )
      ).rows[0]!.count
    ).toBe('0');
    expect(
      (await pool.query<{ count: string }>('SELECT count(*) FROM core.checkin_privacy_origins'))
        .rows[0]!.count
    ).toBe('0');
    expect(
      (await pool.query<{ state: string }>('SELECT state FROM platform.learner_privacy_policies'))
        .rows[0]!.state
    ).toBe('draft');
    expect(
      (await getMigrationStatus(pool, '0022_journal_sharing.sql', '0022_journal_sharing.sql')).ready
    ).toBe(false);
    expect(
      (
        await getMigrationStatus(
          pool,
          '0025_telegram_miniapp_sessions.sql',
          '0025_telegram_miniapp_sessions.sql'
        )
      ).ready
    ).toBe(true);
  });
  it('upgrades 0023 idempotently without rewriting practice, policy or existing receipts', async () => {
    const staging = await mkdtemp(path.join(tmpdir(), 'qigong-channel-upgrade-'));
    try {
      for (const name of await readdir(migrationsDirectory))
        if (name.endsWith('.sql') && name < '0024_')
          await copyFile(path.join(migrationsDirectory, name), path.join(staging, name));
      await runMigrations(pool, staging, 'channel-old');
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    await pool.query(
      "INSERT INTO identity.people(preferred_name,practice_timezone) VALUES('Preserved actor','UTC')"
    );
    const tables = (
      await pool.query<{ schema: string; name: string }>(
        "SELECT schemaname AS schema,tablename AS name FROM pg_tables WHERE schemaname IN ('identity','core','platform','admin','ops','audit') AND NOT(schemaname='core' AND tablename='platform_metadata') ORDER BY 1,2"
      )
    ).rows;
    const fingerprint = async (schema: string, name: string) =>
      (
        await pool.query<{ hash: string }>(
          "SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,'')) hash FROM " +
            schema +
            '.' +
            name +
            ' t'
        )
      ).rows[0]!.hash;
    const before = await Promise.all(tables.map((t) => fingerprint(t.schema, t.name)));
    expect((await runMigrations(pool, migrationsDirectory, 'channel-new')).applied).toEqual([
      '0024_learner_workspaces.sql',
      '0025_telegram_miniapp_sessions.sql'
    ]);
    expect((await runMigrations(pool, migrationsDirectory, 'channel-repeat')).applied).toEqual([]);
    expect(await Promise.all(tables.map((t) => fingerprint(t.schema, t.name)))).toEqual(before);
    expect(
      (
        await getMigrationStatus(
          pool,
          '0023_learner_privacy_consent.sql',
          '0023_learner_privacy_consent.sql'
        )
      ).ready
    ).toBe(false);
    expect(
      (
        await getMigrationStatus(
          pool,
          '0025_telegram_miniapp_sessions.sql',
          '0025_telegram_miniapp_sessions.sql'
        )
      ).ready
    ).toBe(true);
    expect(
      (await pool.query<{ state: string }>('SELECT state FROM platform.learner_privacy_policies'))
        .rows[0]!.state
    ).toBe('draft');
  });
  it('upgrades 0024 preserving legacy capability rows while enabling multiple expiring sessions', async () => {
    const staging = await mkdtemp(path.join(tmpdir(), 'qigong-miniapp-upgrade-'));
    try {
      for (const name of await readdir(migrationsDirectory))
        if (name.endsWith('.sql') && name < '0025_')
          await copyFile(path.join(migrationsDirectory, name), path.join(staging, name));
      await runMigrations(pool, staging, 'miniapp-old');
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    await pool.query(
      "INSERT INTO platform.telegram_checkin_links(telegram_user_id,token_hash,expires_at) VALUES('912345',public.digest($1,'sha256'),clock_timestamp()+INTERVAL '15 minutes')",
      ['a'.repeat(43)]
    );
    const before = (
      await pool.query('SELECT * FROM platform.telegram_checkin_links ORDER BY token_hash')
    ).rows;
    expect((await runMigrations(pool, migrationsDirectory, 'miniapp-new')).applied).toEqual([
      '0025_telegram_miniapp_sessions.sql'
    ]);
    expect(
      (await pool.query('SELECT * FROM platform.telegram_checkin_links ORDER BY token_hash')).rows
    ).toEqual(before);
    await pool.query(
      "INSERT INTO platform.telegram_checkin_links(telegram_user_id,token_hash,expires_at) VALUES('912345',public.digest($1,'sha256'),clock_timestamp()+INTERVAL '15 minutes')",
      ['b'.repeat(43)]
    );
    expect((await pool.query('SELECT * FROM platform.telegram_checkin_links')).rowCount).toBe(2);
    expect((await runMigrations(pool, migrationsDirectory, 'miniapp-repeat')).applied).toEqual([]);
    expect(
      (await getMigrationStatus(pool, '0024_learner_workspaces.sql', '0024_learner_workspaces.sql'))
        .ready
    ).toBe(false);
    expect(
      (
        await getMigrationStatus(
          pool,
          '0025_telegram_miniapp_sessions.sql',
          '0025_telegram_miniapp_sessions.sql'
        )
      ).ready
    ).toBe(true);
  });
  it('upgrades 0013 to policy A without splitting existing linked people or rewriting history', async () => {
    const database = await createIsolatedTestDatabase(databaseUrl!);
    const legacyDirectory = await mkdtemp(path.join(tmpdir(), 'qigong-legacy-migrations-'));
    try {
      const files = (await readdir(migrationsDirectory)).filter(
        (file) => /^\d{4}_.+\.sql$/.test(file) && file < '0014_'
      );
      await Promise.all(
        files.map((file) =>
          copyFile(path.join(migrationsDirectory, file), path.join(legacyDirectory, file))
        )
      );
      await runMigrations(database.pool, legacyDirectory, 'vitest-legacy');
      const oldStatus = await getMigrationStatus(
        database.pool,
        '0014_no_implicit_identity_linking.sql',
        '0014_no_implicit_identity_linking.sql'
      );
      expect(oldStatus).toMatchObject({ currentVersion: '0013_line_onboarding.sql', ready: false });
      const region = await database.pool.query<{ id: string }>(
        `WITH global AS (INSERT INTO core.regions (code,region_type,name_zh_tw,name_en) VALUES ('upgrade-global','global','全球','Global') RETURNING id),
         country AS (INSERT INTO core.regions (parent_region_id,code,region_type,name_zh_tw,name_en) SELECT id,'upgrade-country','country','台灣','Taiwan' FROM global RETURNING id)
         INSERT INTO core.regions (parent_region_id,code,region_type,name_zh_tw,name_en) SELECT id,'upgrade-region','operational','地區','Region' FROM country RETURNING id`
      );
      const principal = await database.pool.query<{ id: string }>(
        `INSERT INTO admin.principals (oidc_issuer,oidc_subject,display_name) VALUES ('https://admin.example.com','upgrade-admin','Upgrade Admin') RETURNING id`
      );
      const principalId = principal.rows[0]!.id;
      await database.pool.query(
        `INSERT INTO admin.role_grants (principal_id,role_id,scope_type,region_id,valid_from,reason) SELECT $1,id,'region',$2,clock_timestamp()-INTERVAL '1 day','upgrade test' FROM admin.roles WHERE code='regional_admin'`,
        [principalId, region.rows[0]!.id]
      );
      // This fixture requires an already-effective reviewer, not a sub-millisecond grant boundary.
      const reviewer = await withRequestContext(
        database.pool,
        'qigong_api_runtime',
        { requestId: randomUUID(), principalId },
        (client) =>
          client.query<{ allowed: boolean }>('SELECT admin.can_review_application($1) allowed', [
            region.rows[0]!.id
          ])
      );
      expect(reviewer.rows[0]!.allowed).toBe(true);
      const application = async (platform: 'telegram' | 'line', subject: string) => {
        const result = await database.pool.query<{ id: string }>(
          `INSERT INTO identity.onboarding_applications (platform,external_subject_id,display_name,requested_region_id,learner_name,website_email,phone_e164)
           VALUES ($1,$2,'Upgrade Learner',$3,'Upgrade Learner','upgrade@example.com','+886912345699') RETURNING id`,
          [platform, subject, region.rows[0]!.id]
        );
        return result.rows[0]!.id;
      };
      const approve = async (id: string) => {
        const result = await withRequestContext(
          database.pool,
          'qigong_api_runtime',
          { requestId: randomUUID(), principalId },
          (client) =>
            client.query<{ person_id: string }>(
              'SELECT identity.decide_application($1,$2,$3) AS person_id',
              [id, 'approved', null]
            )
        );
        return result.rows[0]!.person_id;
      };
      const telegram = await application('telegram', 'legacy-telegram');
      const line = await application('line', 'U' + '1'.repeat(32));
      const originalPerson = await approve(telegram);
      expect(await approve(line)).toBe(originalPerson);
      const before = await database.pool.query(
        'SELECT version,checksum FROM schema_migrations ORDER BY version'
      );
      const identitiesBefore = await database.pool.query(
        'SELECT * FROM identity.platform_identities ORDER BY id'
      );
      const channelsBefore = await database.pool.query(
        'SELECT * FROM identity.person_interaction_channels ORDER BY id'
      );
      const result = await runMigrations(database.pool, migrationsDirectory, 'vitest-policy-a');
      expect(result.applied).toEqual([
        '0014_no_implicit_identity_linking.sql',
        '0015_channel_locales.sql',
        '0016_whatsapp_onboarding.sql',
        '0017_admin_reporting.sql',
        '0018_private_practice_notes_and_tags.sql',
        '0019_admin_access_approval.sql',
        '0020_admin_grant_management.sql',
        '0021_telegram_learner_workspace.sql',
        '0022_journal_sharing.sql',
        '0023_learner_privacy_consent.sql',
        '0024_learner_workspaces.sql',
        '0025_telegram_miniapp_sessions.sql'
      ]);
      expect(
        (
          await database.pool.query(
            'SELECT version,checksum FROM schema_migrations WHERE version<$1 ORDER BY version',
            ['0014_']
          )
        ).rows
      ).toEqual(before.rows);
      expect(
        (await database.pool.query('SELECT * FROM identity.platform_identities ORDER BY id')).rows
      ).toEqual(identitiesBefore.rows);
      expect(
        (
          await database.pool.query(
            'SELECT * FROM identity.person_interaction_channels ORDER BY id'
          )
        ).rows
      ).toEqual(channelsBefore.rows);
      expect(
        (
          await database.pool.query<{ person_id: string }>(
            'SELECT person_id FROM identity.onboarding_applications WHERE id=ANY($1::uuid[])',
            [[telegram, line]]
          )
        ).rows
      ).toEqual([{ person_id: originalPerson }, { person_id: originalPerson }]);
      const freshLine = await application('line', 'U' + '2'.repeat(32));
      expect(await approve(freshLine)).not.toBe(originalPerson);
      expect(
        (
          await getMigrationStatus(
            database.pool,
            '0025_telegram_miniapp_sessions.sql',
            '0025_telegram_miniapp_sessions.sql'
          )
        ).ready
      ).toBe(true);
    } finally {
      await database.dispose();
      await rm(legacyDirectory, { recursive: true, force: true });
    }
  });

  it('upgrades 0020 without changing existing application tables and rejects the old schema contract', async () => {
    const previous = await mkdtemp(path.join(tmpdir(), 'qigong-workspace-upgrade-'));
    try {
      const files = (await readdir(migrationsDirectory)).filter(
        (file) => /^\d{4}_.+\.sql$/.test(file) && file < '0021_'
      );
      await Promise.all(
        files.map((file) =>
          copyFile(path.join(migrationsDirectory, file), path.join(previous, file))
        )
      );
      await runMigrations(pool, previous, 'workspace-old');
      await pool.query(
        "INSERT INTO identity.people(preferred_name,practice_timezone) VALUES('Preserved learner','UTC')"
      );
      const tables = (
        await pool.query<{ schema: string; name: string }>(
          "SELECT schemaname AS schema,tablename AS name FROM pg_tables WHERE schemaname IN ('identity','core','platform','ops','admin','audit','reporting') AND NOT (schemaname='core' AND tablename='platform_metadata') ORDER BY schemaname,tablename"
        )
      ).rows;
      const fingerprint = async (schema: string, name: string) =>
        (
          await pool.query<{ digest: string }>(
            `SELECT md5(coalesce(jsonb_agg(data ORDER BY data::text)::text,'')) digest FROM (SELECT to_jsonb(t) data FROM ${schema}.${name} t ${schema === 'audit' && name === 'events' ? "WHERE action <> 'journal.regional_read_enabled'" : schema === 'admin' && name === 'role_permissions' ? "WHERE permission_id IS DISTINCT FROM (SELECT id FROM admin.permissions WHERE code='journal.read_shared') AND NOT (role_id=(SELECT id FROM admin.roles WHERE code='regional_viewer') AND permission_id=(SELECT id FROM admin.permissions WHERE code='checkin.read_private_note'))" : schema === 'admin' && name === 'permissions' ? "WHERE code<>'journal.read_shared'" : ''}) records`
          )
        ).rows[0]!.digest;
      const before = await Promise.all(
        tables.map((table) => fingerprint(table.schema, table.name))
      );
      expect((await runMigrations(pool, migrationsDirectory, 'workspace-new')).applied).toEqual([
        '0021_telegram_learner_workspace.sql',
        '0022_journal_sharing.sql',
        '0023_learner_privacy_consent.sql',
        '0024_learner_workspaces.sql',
        '0025_telegram_miniapp_sessions.sql'
      ]);
      expect(
        await Promise.all(tables.map((table) => fingerprint(table.schema, table.name)))
      ).toEqual(before);
      expect(
        (
          await getMigrationStatus(
            pool,
            '0020_admin_grant_management.sql',
            '0020_admin_grant_management.sql'
          )
        ).ready
      ).toBe(false);
      expect(
        (
          await getMigrationStatus(
            pool,
            '0025_telegram_miniapp_sessions.sql',
            '0025_telegram_miniapp_sessions.sql'
          )
        ).ready
      ).toBe(true);
      expect((await runMigrations(pool, migrationsDirectory, 'workspace-repeat')).applied).toEqual(
        []
      );
      expect((await pool.query('SELECT * FROM ops.practice_badge_jobs')).rowCount).toBe(1);
    } finally {
      await rm(previous, { recursive: true, force: true });
    }
  });
});
