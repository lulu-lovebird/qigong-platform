/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting */
import { withRequestContext, type Pool } from '@qigong/database';
import { trustedVenueOrigin } from './venue-management.js';
import { venueDebugMigrationVersion } from './venue-debug.js';

export const venueEntryGuidanceMigrationVersion = '0060_venue_entry_guidance.sql';
const telegramLearnerReviewMigrationVersion = '0059_telegram_learner_review.sql';

export const schema91MigrationVersions = [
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
  '0091_update_practice_method_english_names.sql'
] as const;
const schema91MigrationListSql = schema91MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
// Exact-set ledger guard for schema91: rejects any missing predecessor (e.g. 0089)
// or unknown/substituted version even when count(*)=91 and max(version)=0091.
const schema91LedgerPredicate = `(count(*)=${schema91MigrationVersions.length} AND count(DISTINCT version)=${schema91MigrationVersions.length} AND max(version)='0091_update_practice_method_english_names.sql' AND bool_and(version=ANY(ARRAY[${schema91MigrationListSql}]::text[])))`;

export const schema92MigrationVersions = [
  ...schema91MigrationVersions,
  '0092_telegram_optional_locale.sql'
] as const;
const schema92MigrationListSql = schema92MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema92LedgerPredicate = `(count(*)=${schema92MigrationVersions.length} AND count(DISTINCT version)=${schema92MigrationVersions.length} AND max(version)='0092_telegram_optional_locale.sql' AND bool_and(version=ANY(ARRAY[${schema92MigrationListSql}]::text[])))`;

export const schema93MigrationVersions = [
  ...schema92MigrationVersions,
  '0093_sg_my_hk_roster_partial_match.sql'
] as const;
const schema93MigrationListSql = schema93MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema93LedgerPredicate = `(count(*)=${schema93MigrationVersions.length} AND count(DISTINCT version)=${schema93MigrationVersions.length} AND max(version)='0093_sg_my_hk_roster_partial_match.sql' AND bool_and(version=ANY(ARRAY[${schema93MigrationListSql}]::text[])))`;

export const schema94MigrationVersions = [
  ...schema93MigrationVersions,
  '0094_sg_my_hk_cross_script_email_phone_match.sql'
] as const;
const schema94MigrationListSql = schema94MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema94LedgerPredicate = `(count(*)=${schema94MigrationVersions.length} AND count(DISTINCT version)=${schema94MigrationVersions.length} AND max(version)='0094_sg_my_hk_cross_script_email_phone_match.sql' AND bool_and(version=ANY(ARRAY[${schema94MigrationListSql}]::text[])))`;

export const schema95MigrationVersions = [
  ...schema94MigrationVersions,
  '0095_guishou_daily_digest.sql'
] as const;
const schema95MigrationListSql = schema95MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema95LedgerPredicate = `(count(*)=${schema95MigrationVersions.length} AND count(DISTINCT version)=${schema95MigrationVersions.length} AND max(version)='0095_guishou_daily_digest.sql' AND bool_and(version=ANY(ARRAY[${schema95MigrationListSql}]::text[])))`;

export const schema96MigrationVersions = [
  ...schema95MigrationVersions,
  '0096_guishou_all_learners.sql'
] as const;
const schema96MigrationListSql = schema96MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema96LedgerPredicate = `(count(*)=${schema96MigrationVersions.length} AND count(DISTINCT version)=${schema96MigrationVersions.length} AND max(version)='0096_guishou_all_learners.sql' AND bool_and(version=ANY(ARRAY[${schema96MigrationListSql}]::text[])))`;

export const schema97MigrationVersions = [
  ...schema96MigrationVersions,
  '0097_reconsider_learner_applications.sql'
] as const;
const schema97MigrationListSql = schema97MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema97LedgerPredicate = `(count(*)=${schema97MigrationVersions.length} AND count(DISTINCT version)=${schema97MigrationVersions.length} AND max(version)='0097_reconsider_learner_applications.sql' AND bool_and(version=ANY(ARRAY[${schema97MigrationListSql}]::text[])))`;

export const schema98MigrationVersions = [
  ...schema97MigrationVersions,
  '0098_roster_pending_recheck.sql'
] as const;
const schema98MigrationListSql = schema98MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema98LedgerPredicate = `(count(*)=${schema98MigrationVersions.length} AND count(DISTINCT version)=${schema98MigrationVersions.length} AND max(version)='0098_roster_pending_recheck.sql' AND bool_and(version=ANY(ARRAY[${schema98MigrationListSql}]::text[])))`;

export const schema99MigrationVersions = [
  ...schema98MigrationVersions,
  '0099_roster_region_filter.sql'
] as const;
const schema99MigrationListSql = schema99MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema99LedgerPredicate = `(count(*)=${schema99MigrationVersions.length} AND count(DISTINCT version)=${schema99MigrationVersions.length} AND max(version)='0099_roster_region_filter.sql' AND bool_and(version=ANY(ARRAY[${schema99MigrationListSql}]::text[])))`;

export const schema100MigrationVersions = [
  ...schema99MigrationVersions,
  '0100_admin_edit_pending_application.sql'
] as const;
const schema100MigrationListSql = schema100MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema100LedgerPredicate = `(count(*)=${schema100MigrationVersions.length} AND count(DISTINCT version)=${schema100MigrationVersions.length} AND max(version)='0100_admin_edit_pending_application.sql' AND bool_and(version=ANY(ARRAY[${schema100MigrationListSql}]::text[])))`;

export const schema101MigrationVersions = [
  ...schema100MigrationVersions,
  '0101_line_entry_status.sql'
] as const;
const schema101MigrationListSql = schema101MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema101LedgerPredicate = `(count(*)=${schema101MigrationVersions.length} AND count(DISTINCT version)=${schema101MigrationVersions.length} AND max(version)='0101_line_entry_status.sql' AND bool_and(version=ANY(ARRAY[${schema101MigrationListSql}]::text[])))`;

export const schema102MigrationVersions = [
  ...schema101MigrationVersions,
  '0102_telegram_nudge_reminders.sql'
] as const;
const schema102MigrationListSql = schema102MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema102LedgerPredicate = `(count(*)=${schema102MigrationVersions.length} AND count(DISTINCT version)=${schema102MigrationVersions.length} AND max(version)='0102_telegram_nudge_reminders.sql' AND bool_and(version=ANY(ARRAY[${schema102MigrationListSql}]::text[])))`;

export const schema103MigrationVersions = [
  ...schema102MigrationVersions,
  '0103_telegram_badge_spotlight.sql'
] as const;
const schema103MigrationListSql = schema103MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema103LedgerPredicate = `(count(*)=${schema103MigrationVersions.length} AND count(DISTINCT version)=${schema103MigrationVersions.length} AND max(version)='0103_telegram_badge_spotlight.sql' AND bool_and(version=ANY(ARRAY[${schema103MigrationListSql}]::text[])))`;

export const schema104MigrationVersions = [
  ...schema103MigrationVersions,
  '0104_website_external_checkin_write.sql'
] as const;
const schema104MigrationListSql = schema104MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema104LedgerPredicate = `(count(*)=${schema104MigrationVersions.length} AND count(DISTINCT version)=${schema104MigrationVersions.length} AND max(version)='0104_website_external_checkin_write.sql' AND bool_and(version=ANY(ARRAY[${schema104MigrationListSql}]::text[])))`;
export const schema105MigrationVersions = [
  ...schema104MigrationVersions,
  '0105_jinggong_leaves.sql'
] as const;
const schema105MigrationListSql = schema105MigrationVersions
  .map((version) => `'${version}'`)
  .join(',');
const schema105LedgerPredicate = `(count(*)=${schema105MigrationVersions.length} AND count(DISTINCT version)=${schema105MigrationVersions.length} AND max(version)='0105_jinggong_leaves.sql' AND bool_and(version=ANY(ARRAY[${schema105MigrationListSql}]::text[])))`;

// Input-only helper is never executed here. Bind the exact ACL to the ledger:
// schema58/59 require two nonowner grants, schema60–64 three, schema65/66 four.
// Only schema65/66 admit the isolated WhatsApp writer's input-only helper grant. OID overloads
// are null-safe when the entry role does not exist on a historical schema.
const windowCapabilityPredicate = `EXISTS(
              SELECT 1 FROM pg_proc h CROSS JOIN (
                SELECT CASE
                  WHEN (count(*)=58 AND max(version)='0058_venue_early_checkin_window.sql')
                    OR (count(*)=59 AND max(version)='0059_telegram_learner_review.sql'
                      AND bool_or(version='0058_venue_early_checkin_window.sql')) THEN 2
                  WHEN count(*)=60 AND max(version)='0060_venue_entry_guidance.sql'
                    AND bool_or(version='0058_venue_early_checkin_window.sql')
                    AND bool_or(version='0059_telegram_learner_review.sql') THEN 3
                  WHEN count(*)=61 AND max(version)='0061_venue_attendance_reporting.sql'
                    AND bool_or(version='0058_venue_early_checkin_window.sql')
                    AND bool_or(version='0059_telegram_learner_review.sql')
                    AND bool_or(version='0060_venue_entry_guidance.sql') THEN 3
                  WHEN count(*)=62 AND max(version)='0062_venue_attendance_badges.sql'
                    AND bool_or(version='0058_venue_early_checkin_window.sql')
                    AND bool_or(version='0059_telegram_learner_review.sql')
                    AND bool_or(version='0060_venue_entry_guidance.sql')
                    AND bool_or(version='0061_venue_attendance_reporting.sql') THEN 3
                  WHEN count(*)=63 AND max(version)='0063_practice_guidance.sql'
                    AND bool_or(version='0058_venue_early_checkin_window.sql')
                    AND bool_or(version='0059_telegram_learner_review.sql')
                    AND bool_or(version='0060_venue_entry_guidance.sql')
                    AND bool_or(version='0061_venue_attendance_reporting.sql')
                    AND bool_or(version='0062_venue_attendance_badges.sql') THEN 3
                  WHEN count(*)=64 AND max(version)='0064_admin_mcp_read_facade.sql'
                    AND bool_or(version='0058_venue_early_checkin_window.sql')
                    AND bool_or(version='0059_telegram_learner_review.sql')
                    AND bool_or(version='0060_venue_entry_guidance.sql')
                    AND bool_or(version='0061_venue_attendance_reporting.sql')
                    AND bool_or(version='0062_venue_attendance_badges.sql')
                    AND bool_or(version='0063_practice_guidance.sql') THEN 3
                  WHEN count(*)=65 AND max(version)='0065_whatsapp_venue_authority.sql'
                    AND bool_or(version='0058_venue_early_checkin_window.sql')
                    AND bool_or(version='0059_telegram_learner_review.sql')
                    AND bool_or(version='0060_venue_entry_guidance.sql')
                    AND bool_or(version='0061_venue_attendance_reporting.sql')
                    AND bool_or(version='0062_venue_attendance_badges.sql')
                    AND bool_or(version='0063_practice_guidance.sql')
                    AND bool_or(version='0064_admin_mcp_read_facade.sql') THEN 4
                  WHEN ((count(*)=66 AND max(version)='0066_practice_badge_receipts.sql') OR (count(*)=67 AND max(version)='0067_line_profile_change_only.sql' AND bool_or(version='0066_practice_badge_receipts.sql')) OR (count(*)=68 AND max(version)='0068_learner_roster_import.sql' AND bool_or(version='0067_line_profile_change_only.sql')) OR (count(*)=69 AND max(version)='0069_practice_guidance_rich_cards.sql' AND bool_or(version='0068_learner_roster_import.sql')) OR (count(*)=70 AND max(version)='0070_learner_roster_flexible_match.sql' AND bool_or(version='0069_practice_guidance_rich_cards.sql')) OR (count(*)=71 AND max(version)='0071_whatsapp_author_names.sql' AND bool_or(version='0070_learner_roster_flexible_match.sql')) OR (count(*)=72 AND max(version)='0072_website_reporting_phase_a.sql' AND bool_or(version='0071_whatsapp_author_names.sql')) OR (count(*)=73 AND max(version)='0073_practice_minutes_stats.sql' AND bool_or(version='0072_website_reporting_phase_a.sql')) OR (count(*)=74 AND max(version)='0074_whatsapp_community_notes.sql' AND bool_or(version='0073_practice_minutes_stats.sql')) OR (count(*)=75 AND max(version)='0075_admin_learner_directory.sql' AND bool_or(version='0074_whatsapp_community_notes.sql')) OR (count(*)=76 AND max(version)='0076_editable_privacy_policy.sql' AND bool_or(version='0075_admin_learner_directory.sql')) OR (count(*)=77 AND max(version)='0077_website_learner_records.sql' AND bool_or(version='0076_editable_privacy_policy.sql')) OR (count(*)=78 AND max(version)='0078_retire_combo_jinggong_and_add_wujing.sql' AND bool_or(version='0077_website_learner_records.sql')) OR (count(*)=79 AND max(version)='0079_wujing_in_jinggong_stats_and_badges.sql' AND bool_or(version='0078_retire_combo_jinggong_and_add_wujing.sql')) OR (count(*)=80 AND max(version)='0080_admin_mcp_oidc_principal_resolver.sql' AND bool_or(version='0079_wujing_in_jinggong_stats_and_badges.sql')) OR (count(*)=81 AND max(version)='0081_admin_mcp_phase1_read_facade.sql' AND bool_or(version='0080_admin_mcp_oidc_principal_resolver.sql')) OR (count(*)=82 AND max(version)='0082_admin_mcp_phase2_operations.sql' AND bool_or(version='0081_admin_mcp_phase1_read_facade.sql')) OR (count(*)=83 AND max(version)='0083_admin_mcp_phase2_invites.sql' AND bool_or(version='0082_admin_mcp_phase2_operations.sql')) OR (count(*)=84 AND max(version)='0084_admin_mcp_phase2_tags_venues.sql' AND bool_or(version='0083_admin_mcp_phase2_invites.sql')) OR (count(*)=85 AND max(version)='0085_admin_mcp_phase2_achievements.sql' AND bool_or(version='0084_admin_mcp_phase2_tags_venues.sql')) OR (count(*)=86 AND max(version)='0086_admin_achievement_phase2_icons.sql' AND bool_or(version='0085_admin_mcp_phase2_achievements.sql')) OR (count(*)=87 AND max(version)='0087_global_learner_leaderboard.sql' AND bool_or(version='0086_admin_achievement_phase2_icons.sql')) OR (count(*)=88 AND max(version)='0088_achievement_version_catalog_perf.sql' AND bool_or(version='0087_global_learner_leaderboard.sql')) OR (count(*)=89 AND max(version)='0089_update_privacy_policy_my_shares_copy.sql' AND bool_or(version='0088_achievement_version_catalog_perf.sql')) OR (count(*)=90 AND max(version)='0090_global_source_nicknames.sql' AND bool_or(version='0089_update_privacy_policy_my_shares_copy.sql')) OR ${schema91LedgerPredicate} OR ${schema92LedgerPredicate} OR ${schema93LedgerPredicate} OR ${schema94LedgerPredicate} OR ${schema95LedgerPredicate} OR ${schema96LedgerPredicate} OR ${schema97LedgerPredicate} OR ${schema98LedgerPredicate} OR ${schema99LedgerPredicate} OR ${schema100LedgerPredicate} OR ${schema101LedgerPredicate} OR ${schema102LedgerPredicate} OR ${schema103LedgerPredicate} OR ${schema104LedgerPredicate} OR ${schema105LedgerPredicate})
                    AND bool_or(version='0058_venue_early_checkin_window.sql')
                    AND bool_or(version='0059_telegram_learner_review.sql')
                    AND bool_or(version='0060_venue_entry_guidance.sql')
                    AND bool_or(version='0061_venue_attendance_reporting.sql')
                    AND bool_or(version='0062_venue_attendance_badges.sql')
                    AND bool_or(version='0063_practice_guidance.sql')
                    AND bool_or(version='0064_admin_mcp_read_facade.sql')
                    AND bool_or(version='0065_whatsapp_venue_authority.sql') THEN 4
                  ELSE 0 END AS expected_grantees FROM public.schema_migrations
              ) window_ledger
              WHERE h.oid=to_regprocedure('platform.venue_checkin_window(jsonb,text,timestamptz)')
                AND window_ledger.expected_grantees IN (2,3,4)
                AND NOT h.prosecdef AND h.proconfig=ARRAY['search_path=pg_catalog']
                AND h.provolatile='s' AND h.prokind='f' AND h.prorettype='boolean'::regtype
                AND h.proowner=(SELECT nspowner FROM pg_namespace WHERE nspname='platform')
                AND has_function_privilege(to_regrole('qigong_venue_qr_writer')::oid,h.oid,'EXECUTE')
                AND has_function_privilege(to_regrole('qigong_venue_debug')::oid,h.oid,'EXECUTE')
                AND (window_ledger.expected_grantees=2 OR
                  has_function_privilege(to_regrole('qigong_venue_entry_reader')::oid,h.oid,'EXECUTE'))
                AND (window_ledger.expected_grantees<>4 OR
                  has_function_privilege(to_regrole('qigong_whatsapp_venue_writer')::oid,h.oid,'EXECUTE'))
                AND NOT has_function_privilege(to_regrole('qigong_api_runtime')::oid,h.oid,'EXECUTE')
                AND NOT has_function_privilege(to_regrole('qigong_worker_runtime')::oid,h.oid,'EXECUTE')
                AND (SELECT count(*) FROM aclexplode(coalesce(h.proacl,acldefault('f',h.proowner))) a
                  WHERE a.grantee<>h.proowner)=window_ledger.expected_grantees
                AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(h.proacl,acldefault('f',h.proowner))) a
                  WHERE a.grantee<>h.proowner AND (a.grantee=0 OR a.is_grantable
                    OR a.privilege_type<>'EXECUTE' OR a.grantee NOT IN
                    (SELECT oid FROM pg_roles WHERE rolname IN ('qigong_venue_qr_writer','qigong_venue_debug')
                      OR (rolname='qigong_venue_entry_reader' AND window_ledger.expected_grantees IN (3,4))
                      OR (rolname='qigong_whatsapp_venue_writer' AND window_ledger.expected_grantees=4)))))`;
export const checkVenueWindowReadiness = async (pool: Pool) => {
  try {
    const ready = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: crypto.randomUUID() },
      async (client) => {
        const result = await client.query<{ ready: boolean }>(
          `SELECT ${windowCapabilityPredicate} AS ready`
        );
        return result.rows[0]?.ready === true;
      }
    );
    return { feature: 'window' as const, ready };
  } catch {
    return { feature: 'window' as const, ready: false };
  }
};

const entryOwnerNames = [
  'qigong_venue_entry_reader',
  'qigong_venue_entry_identity_reader'
] as const;
const entryFunctionContracts = [
  {
    signature: 'platform.venue_entry_availability(text)',
    owner: entryOwnerNames[0],
    definer: true,
    configuration: ['search_path=pg_catalog', 'row_security=on'],
    volatility: 'v',
    api_execute: true
  },
  {
    signature: 'platform.venue_entry_learner_status(text)',
    owner: entryOwnerNames[1],
    definer: true,
    configuration: ['search_path=pg_catalog', 'row_security=on', 'qigong.venue_entry_subject='],
    volatility: 'v',
    api_execute: true
  },
  {
    signature: 'platform.venue_entry_schedule_context(jsonb,text,timestamptz)',
    owner: entryOwnerNames[0],
    definer: false,
    configuration: ['search_path=pg_catalog', 'row_security=on'],
    volatility: 's',
    api_execute: false
  }
] as const;
// Expected expressions use canonical pg_get_expr case and schema qualification.
// Strip formatting whitespace only outside single-quoted SQL literals, preserving
// literal case/spaces (including doubled-quote parity). These are fixed catalog
// expressions, not user input or function-source hashes.
const entryRelationContracts = [
  {
    relation: 'core.practice_fields',
    owner: entryOwnerNames[0],
    column_names: [
      'code',
      'name_zh_tw',
      'name_en',
      'is_active',
      'timezone',
      'active_time_rules',
      'region_id'
    ],
    force_rls: true,
    policy_name: 'venue_entry_public_fields',
    qual: 'true'
  },
  {
    relation: 'core.regions',
    owner: entryOwnerNames[0],
    column_names: ['id', 'parent_region_id', 'region_type', 'active'],
    force_rls: false,
    policy_name: 'venue_entry_public_regions',
    qual: 'true'
  },
  {
    relation: 'identity.people',
    owner: entryOwnerNames[1],
    column_names: ['id', 'status'],
    force_rls: true,
    policy_name: 'venue_entry_subject_person',
    qual: '(EXISTS(SELECT1FROMidentity.platform_identitiesiWHERE(i.person_id=people.id)))'
  },
  {
    relation: 'identity.platform_identities',
    owner: entryOwnerNames[1],
    column_names: [
      'id',
      'person_id',
      'platform',
      'external_subject_id',
      'revoked_at',
      'verified_at'
    ],
    force_rls: true,
    policy_name: 'venue_entry_subject_identity',
    qual: "((platform='line'::text)AND(external_subject_id=current_setting('qigong.venue_entry_subject'::text,true)))"
  },
  {
    relation: 'identity.person_interaction_channels',
    owner: entryOwnerNames[1],
    column_names: ['person_id', 'platform_identity_id', 'valid_from', 'valid_to'],
    force_rls: true,
    policy_name: 'venue_entry_subject_channel',
    qual: '(EXISTS(SELECT1FROMidentity.platform_identitiesiWHERE(i.person_id=person_interaction_channels.person_id)))'
  },
  {
    relation: 'identity.onboarding_applications',
    owner: entryOwnerNames[1],
    column_names: ['person_id', 'platform', 'external_subject_id', 'status'],
    force_rls: true,
    policy_name: 'venue_entry_subject_application',
    qual: "((platform='line'::text)AND(external_subject_id=current_setting('qigong.venue_entry_subject'::text,true)))"
  }
] as const;
const entryProjectSchemas = [
  'core',
  'identity',
  'platform',
  'admin',
  'audit',
  'ops',
  'reporting'
] as const;

/** Catalog evidence only, never an invocation of entry, identity or clock helpers.
 * core.regions deliberately retains its preexisting RLS setting. The other five
 * inputs must FORCE RLS. PUBLIC schema_migrations SELECT is unrelated to PII.
 * This probe is a release gate, not formal proof of function bodies/SQL semantics. */
export const checkVenueEntryGuidanceReadiness = async (pool: Pool) => {
  try {
    const ready = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: crypto.randomUUID() },
      async (client) => {
        // pg_get_expr qualification must not depend on the caller's ambient path.
        // SET LOCAL is restored by this existing transaction's COMMIT/ROLLBACK;
        // never change the migration pool, role defaults or session settings.
        await client.query('SET LOCAL search_path=pg_catalog');
        const result = await client.query<{ ready: boolean }>(
          `WITH entry_functions AS (
          SELECT * FROM jsonb_to_recordset($3::jsonb) AS e(signature text,owner text,definer boolean,configuration text[],volatility text,api_execute boolean)
        ), entry_relations AS (
          SELECT e.*,to_regclass(e.relation)::oid AS relation_oid,to_regrole(e.owner)::oid AS owner_oid
          FROM jsonb_to_recordset($4::jsonb) AS e(relation text,owner text,column_names text[],force_rls boolean,policy_name text,qual text)
        ), entry_roles AS (
          SELECT * FROM pg_roles WHERE rolname=ANY($2::text[])
        ) SELECT
          (SELECT ((count(*)=60 AND max(version)=$6)
                OR (count(*)=61 AND max(version)='0061_venue_attendance_reporting.sql')
                OR (count(*)=62 AND max(version)='0062_venue_attendance_badges.sql')
                OR (count(*)=63 AND max(version)='0063_practice_guidance.sql')
                OR (count(*)=64 AND max(version)='0064_admin_mcp_read_facade.sql')
                OR (count(*)=65 AND max(version)='0065_whatsapp_venue_authority.sql')
                OR (count(*)=66 AND max(version)='0066_practice_badge_receipts.sql')
                OR (count(*)=67 AND max(version)='0067_line_profile_change_only.sql' AND bool_or(version='0066_practice_badge_receipts.sql'))
                OR (count(*)=68 AND max(version)='0068_learner_roster_import.sql' AND bool_or(version='0067_line_profile_change_only.sql'))
                OR (count(*)=69 AND max(version)='0069_practice_guidance_rich_cards.sql' AND bool_or(version='0068_learner_roster_import.sql'))
                OR (count(*)=70 AND max(version)='0070_learner_roster_flexible_match.sql' AND bool_or(version='0069_practice_guidance_rich_cards.sql'))
                OR (count(*)=71 AND max(version)='0071_whatsapp_author_names.sql' AND bool_or(version='0070_learner_roster_flexible_match.sql'))
                OR (count(*)=72 AND max(version)='0072_website_reporting_phase_a.sql' AND bool_or(version='0071_whatsapp_author_names.sql'))
                OR (count(*)=73 AND max(version)='0073_practice_minutes_stats.sql' AND bool_or(version='0072_website_reporting_phase_a.sql')) OR (count(*)=74 AND max(version)='0074_whatsapp_community_notes.sql' AND bool_or(version='0073_practice_minutes_stats.sql')) OR (count(*)=75 AND max(version)='0075_admin_learner_directory.sql' AND bool_or(version='0074_whatsapp_community_notes.sql')) OR (count(*)=76 AND max(version)='0076_editable_privacy_policy.sql' AND bool_or(version='0075_admin_learner_directory.sql')) OR (count(*)=77 AND max(version)='0077_website_learner_records.sql' AND bool_or(version='0076_editable_privacy_policy.sql')) OR (count(*)=78 AND max(version)='0078_retire_combo_jinggong_and_add_wujing.sql' AND bool_or(version='0077_website_learner_records.sql')) OR (count(*)=79 AND max(version)='0079_wujing_in_jinggong_stats_and_badges.sql' AND bool_or(version='0078_retire_combo_jinggong_and_add_wujing.sql')) OR (count(*)=80 AND max(version)='0080_admin_mcp_oidc_principal_resolver.sql' AND bool_or(version='0079_wujing_in_jinggong_stats_and_badges.sql')) OR (count(*)=81 AND max(version)='0081_admin_mcp_phase1_read_facade.sql' AND bool_or(version='0080_admin_mcp_oidc_principal_resolver.sql')) OR (count(*)=82 AND max(version)='0082_admin_mcp_phase2_operations.sql' AND bool_or(version='0081_admin_mcp_phase1_read_facade.sql')) OR (count(*)=83 AND max(version)='0083_admin_mcp_phase2_invites.sql' AND bool_or(version='0082_admin_mcp_phase2_operations.sql')) OR (count(*)=84 AND max(version)='0084_admin_mcp_phase2_tags_venues.sql' AND bool_or(version='0083_admin_mcp_phase2_invites.sql')) OR (count(*)=85 AND max(version)='0085_admin_mcp_phase2_achievements.sql' AND bool_or(version='0084_admin_mcp_phase2_tags_venues.sql')) OR (count(*)=86 AND max(version)='0086_admin_achievement_phase2_icons.sql' AND bool_or(version='0085_admin_mcp_phase2_achievements.sql')) OR (count(*)=87 AND max(version)='0087_global_learner_leaderboard.sql' AND bool_or(version='0086_admin_achievement_phase2_icons.sql')) OR (count(*)=88 AND max(version)='0088_achievement_version_catalog_perf.sql' AND bool_or(version='0087_global_learner_leaderboard.sql')) OR (count(*)=89 AND max(version)='0089_update_privacy_policy_my_shares_copy.sql' AND bool_or(version='0088_achievement_version_catalog_perf.sql')) OR (count(*)=90 AND max(version)='0090_global_source_nicknames.sql' AND bool_or(version='0089_update_privacy_policy_my_shares_copy.sql')) OR ${schema91LedgerPredicate} OR ${schema92LedgerPredicate} OR ${schema93LedgerPredicate} OR ${schema94LedgerPredicate} OR ${schema95LedgerPredicate} OR ${schema96LedgerPredicate} OR ${schema97LedgerPredicate} OR ${schema98LedgerPredicate} OR ${schema99LedgerPredicate} OR ${schema100LedgerPredicate} OR ${schema101LedgerPredicate} OR ${schema102LedgerPredicate} OR ${schema103LedgerPredicate} OR ${schema104LedgerPredicate} OR ${schema105LedgerPredicate})
            AND bool_or(version=$7) AND bool_or(version=$8) FROM public.schema_migrations)
          AND ${windowCapabilityPredicate}
          AND (SELECT count(*)=cardinality($2::text[]) AND bool_and(
            NOT(r.rolsuper OR r.rolcanlogin OR r.rolinherit OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
            AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.roleid=r.oid OR m.member=r.oid)
            AND NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.relowner=r.oid)
            AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE has_schema_privilege(r.oid,n.oid,'CREATE')))
            FROM entry_roles r)
          AND (SELECT count(*)=cardinality($1::text[]) AND bool_and(
            p.proowner=to_regrole(e.owner)::oid AND p.prosecdef=e.definer
            AND p.proconfig IS NOT NULL AND p.proconfig=e.configuration AND p.provolatile::text=e.volatility
            AND p.prokind='f' AND p.prorettype='jsonb'::regtype
            AND has_schema_privilege(p.proowner,p.pronamespace,'USAGE')
            AND has_function_privilege(p.proowner,p.oid,'EXECUTE')
            AND has_function_privilege(to_regrole('qigong_api_runtime')::oid,p.oid,'EXECUTE')=e.api_execute
            AND NOT has_function_privilege(to_regrole('qigong_worker_runtime')::oid,p.oid,'EXECUTE')
            AND (SELECT count(*) FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
              WHERE a.grantee<>p.proowner)=CASE WHEN e.api_execute THEN 1 ELSE 0 END
            AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
              WHERE a.grantee<>p.proowner AND (NOT e.api_execute OR a.grantee<>to_regrole('qigong_api_runtime')::oid
                OR a.is_grantable OR a.privilege_type<>'EXECUTE')))
            FROM entry_functions e JOIN pg_proc p ON p.oid=to_regprocedure(e.signature))
          AND (SELECT count(*)=6 AND bool_and(c.relkind IN ('r','p') AND c.relowner<>e.owner_oid
            AND has_schema_privilege(e.owner_oid,c.relnamespace,'USAGE')
            AND (NOT e.force_rls OR (c.relrowsecurity AND c.relforcerowsecurity)))
            FROM entry_relations e JOIN pg_class c ON c.oid=e.relation_oid)
          AND NOT EXISTS(SELECT 1 FROM entry_relations e CROSS JOIN LATERAL unnest(e.column_names) col(name)
            LEFT JOIN pg_attribute a ON a.attrelid=e.relation_oid AND a.attname=col.name AND a.attnum>0 AND NOT a.attisdropped
            WHERE a.attnum IS NULL OR NOT has_column_privilege(e.owner_oid,e.relation_oid,a.attnum,'SELECT'))
          AND NOT EXISTS(SELECT 1 FROM entry_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            JOIN pg_attribute a ON a.attrelid=c.oid
            WHERE n.nspname=ANY($5::text[]) AND c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped
              AND has_column_privilege(r.oid,c.oid,a.attnum,'SELECT')
              AND NOT EXISTS(SELECT 1 FROM entry_relations e WHERE e.owner_oid=r.oid AND e.relation_oid=c.oid AND a.attname=ANY(e.column_names)))
          AND NOT EXISTS(SELECT 1 FROM entry_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE n.nspname=ANY($5::text[]) AND c.relkind IN ('r','p','v','m','f')
              AND (has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                OR has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE,REFERENCES')))
          AND NOT EXISTS(SELECT 1 FROM pg_roles r CROSS JOIN entry_relations e
            WHERE r.rolname IN ('qigong_api_runtime','qigong_worker_runtime') AND e.relation=$9
              AND has_any_column_privilege(r.oid,e.relation_oid,'SELECT'))
          AND (SELECT count(*)=6 AND bool_and(p.polcmd='r' AND p.polpermissive
            AND p.polroles=ARRAY[e.owner_oid] AND p.polwithcheck IS NULL AND p.polqual IS NOT NULL
            AND regexp_replace(pg_get_expr(p.polqual,p.polrelid),'[[:space:]]+(?=(?:[^'']*''[^'']*'')*[^'']*$)','','g')=e.qual)
            FROM entry_relations e JOIN pg_policy p ON p.polrelid=e.relation_oid AND p.polname=e.policy_name)
          AND NOT EXISTS(SELECT 1 FROM entry_relations e JOIN pg_policy p ON p.polrelid=e.relation_oid
            WHERE p.polcmd IN ('r','*') AND (0=ANY(p.polroles) OR e.owner_oid=ANY(p.polroles)) AND p.polname<>e.policy_name)
          AS ready`,
          [
            entryFunctionContracts.map((f) => f.signature),
            entryOwnerNames,
            JSON.stringify(entryFunctionContracts),
            JSON.stringify(entryRelationContracts),
            entryProjectSchemas,
            venueEntryGuidanceMigrationVersion,
            venueDebugMigrationVersion,
            telegramLearnerReviewMigrationVersion,
            entryRelationContracts[0].relation
          ]
        );
        return result.rows.length === 1 && result.rows[0]?.ready === true;
      }
    );
    return { feature: 'entry' as const, ready };
  } catch {
    return { feature: 'entry' as const, ready: false };
  }
};

export const venueSuiteMigrationVersion = '0054_venue_people_read.sql';
export interface VenueFeatureConfig {
  readonly enabled: true;
  readonly publicOrigin: string;
}
export interface VenueSuiteConfig {
  readonly history?: VenueFeatureConfig;
  readonly management?: VenueFeatureConfig;
  readonly people?: VenueFeatureConfig;
}
export type VenueSuiteFeature = keyof VenueSuiteConfig;
export const validateVenueSuiteConfig = (config: VenueSuiteConfig): VenueSuiteConfig => {
  const result: VenueSuiteConfig = Object.fromEntries(
    Object.entries(config).map(([key, value]: [string, VenueFeatureConfig]) => {
      if (!['history', 'management', 'people'].includes(key) || value.enabled !== true)
        throw new Error('invalid venue feature configuration');
      return [
        key,
        Object.freeze({ enabled: true, publicOrigin: trustedVenueOrigin(value.publicOrigin) })
      ];
    })
  );
  return Object.freeze(result);
};

const contracts = {
  debug: {
    functions: [
      'platform.venue_debug_checkin(text,text,double precision,double precision,bigint,bigint,text)',
      'platform.venue_debug_history(text,text,text,text,bigint)'
    ],
    owners: ['qigong_venue_debug', 'qigong_venue_debug_region_guard'],
    tables: [
      'core.field_attendance',
      'core.practice_fields',
      'audit.events',
      'platform.venue_debug_config',
      'platform.venue_debug_context'
    ]
  },
  history: {
    functions: ['platform.venue_personal_history(text,text,text,text,bigint)'],
    owners: ['qigong_venue_history_reader'],
    tables: ['core.field_attendance', 'core.practice_fields', 'platform.venue_history_context']
  },
  management: {
    functions: [
      'admin.venue_management(text,text,uuid,uuid,integer,jsonb,text)',
      'admin.venue_management_lookup(text)'
    ],
    owners: ['qigong_venue_manager', 'qigong_venue_config_guard'],
    tables: ['core.practice_fields', 'core.field_attendance', 'admin.sessions', 'audit.events']
  },
  people: {
    functions: [
      'admin.venue_people_read(text,uuid,date,date,uuid,uuid,text,text,text,text,integer,integer,boolean)'
    ],
    owners: ['qigong_venue_people_reader'],
    tables: ['core.practice_fields', 'core.field_attendance', 'identity.people', 'audit.events']
  }
} as const;

/** Version compatibility is not capability. Probe each enabled feature separately
 * as runtime, never by executing learner/admin operations or selecting PII. */
export const checkVenueFeatureReadiness = async (
  pool: Pool,
  feature: VenueSuiteFeature | 'debug'
) => {
  const contract = contracts[feature];
  try {
    const ready = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: crypto.randomUUID() },
      async (client) => {
        const result = await client.query<{ ready: boolean }>(
          `SELECT
            (SELECT (count(*)=54 AND max(version)=$4 AND NOT $6)
              OR (count(*)=55 AND max(version)='0055_venue_distance_debug.sql' AND NOT $6)
              OR (count(*)=56 AND max(version)='0056_venue_cks_distance_debug.sql' AND NOT $6)
              OR (count(*)=57 AND max(version)='0057_venue_test_scope.sql' AND NOT $6)
              OR (count(*)=58 AND max(version)=$5)
              OR (count(*)=59 AND max(version)='0059_telegram_learner_review.sql')
              OR (count(*)=60 AND max(version)='0060_venue_entry_guidance.sql')
              OR (count(*)=61 AND max(version)='0061_venue_attendance_reporting.sql')
              OR (count(*)=62 AND max(version)='0062_venue_attendance_badges.sql')
              OR (count(*)=63 AND max(version)='0063_practice_guidance.sql')
              OR (count(*)=64 AND max(version)='0064_admin_mcp_read_facade.sql')
              OR (count(*)=65 AND max(version)='0065_whatsapp_venue_authority.sql')
              OR (count(*)=66 AND max(version)='0066_practice_badge_receipts.sql')
              OR (count(*)=67 AND max(version)='0067_line_profile_change_only.sql' AND bool_or(version='0066_practice_badge_receipts.sql'))
              OR (count(*)=68 AND max(version)='0068_learner_roster_import.sql' AND bool_or(version='0067_line_profile_change_only.sql'))
              OR (count(*)=69 AND max(version)='0069_practice_guidance_rich_cards.sql' AND bool_or(version='0068_learner_roster_import.sql'))
              OR (count(*)=70 AND max(version)='0070_learner_roster_flexible_match.sql' AND bool_or(version='0069_practice_guidance_rich_cards.sql'))
              OR (count(*)=71 AND max(version)='0071_whatsapp_author_names.sql' AND bool_or(version='0070_learner_roster_flexible_match.sql'))
              OR (count(*)=72 AND max(version)='0072_website_reporting_phase_a.sql' AND bool_or(version='0071_whatsapp_author_names.sql'))
              OR (count(*)=73 AND max(version)='0073_practice_minutes_stats.sql' AND bool_or(version='0072_website_reporting_phase_a.sql')) OR (count(*)=74 AND max(version)='0074_whatsapp_community_notes.sql' AND bool_or(version='0073_practice_minutes_stats.sql')) OR (count(*)=75 AND max(version)='0075_admin_learner_directory.sql' AND bool_or(version='0074_whatsapp_community_notes.sql')) OR (count(*)=76 AND max(version)='0076_editable_privacy_policy.sql' AND bool_or(version='0075_admin_learner_directory.sql')) OR (count(*)=77 AND max(version)='0077_website_learner_records.sql' AND bool_or(version='0076_editable_privacy_policy.sql')) OR (count(*)=78 AND max(version)='0078_retire_combo_jinggong_and_add_wujing.sql' AND bool_or(version='0077_website_learner_records.sql')) OR (count(*)=79 AND max(version)='0079_wujing_in_jinggong_stats_and_badges.sql' AND bool_or(version='0078_retire_combo_jinggong_and_add_wujing.sql')) OR (count(*)=80 AND max(version)='0080_admin_mcp_oidc_principal_resolver.sql' AND bool_or(version='0079_wujing_in_jinggong_stats_and_badges.sql')) OR (count(*)=81 AND max(version)='0081_admin_mcp_phase1_read_facade.sql' AND bool_or(version='0080_admin_mcp_oidc_principal_resolver.sql')) OR (count(*)=82 AND max(version)='0082_admin_mcp_phase2_operations.sql' AND bool_or(version='0081_admin_mcp_phase1_read_facade.sql')) OR (count(*)=83 AND max(version)='0083_admin_mcp_phase2_invites.sql' AND bool_or(version='0082_admin_mcp_phase2_operations.sql')) OR (count(*)=84 AND max(version)='0084_admin_mcp_phase2_tags_venues.sql' AND bool_or(version='0083_admin_mcp_phase2_invites.sql')) OR (count(*)=85 AND max(version)='0085_admin_mcp_phase2_achievements.sql' AND bool_or(version='0084_admin_mcp_phase2_tags_venues.sql')) OR (count(*)=86 AND max(version)='0086_admin_achievement_phase2_icons.sql' AND bool_or(version='0085_admin_mcp_phase2_achievements.sql')) OR (count(*)=87 AND max(version)='0087_global_learner_leaderboard.sql' AND bool_or(version='0086_admin_achievement_phase2_icons.sql')) OR (count(*)=88 AND max(version)='0088_achievement_version_catalog_perf.sql' AND bool_or(version='0087_global_learner_leaderboard.sql')) OR (count(*)=89 AND max(version)='0089_update_privacy_policy_my_shares_copy.sql' AND bool_or(version='0088_achievement_version_catalog_perf.sql')) OR (count(*)=90 AND max(version)='0090_global_source_nicknames.sql' AND bool_or(version='0089_update_privacy_policy_my_shares_copy.sql')) OR ${schema91LedgerPredicate} OR ${schema92LedgerPredicate} OR ${schema93LedgerPredicate} OR ${schema94LedgerPredicate} OR ${schema95LedgerPredicate} OR ${schema96LedgerPredicate} OR ${schema97LedgerPredicate} OR ${schema98LedgerPredicate} OR ${schema99LedgerPredicate} OR ${schema100LedgerPredicate} OR ${schema101LedgerPredicate} OR ${schema102LedgerPredicate} OR ${schema103LedgerPredicate} OR ${schema104LedgerPredicate} OR ${schema105LedgerPredicate} FROM public.schema_migrations)
            AND (NOT EXISTS(SELECT 1 FROM public.schema_migrations WHERE version=$5) OR ${windowCapabilityPredicate})
            AND (NOT $6 OR EXISTS(SELECT 1 FROM pg_proc g
              WHERE g.oid=to_regprocedure('platform.venue_debug_region_active(uuid)')
                AND g.prosecdef AND g.proconfig @> ARRAY['search_path=pg_catalog','row_security=on']
                AND pg_get_userbyid(g.proowner)='qigong_venue_debug_region_guard'
                AND has_function_privilege('qigong_venue_debug',g.oid,'EXECUTE')
                AND has_column_privilege('qigong_venue_debug_region_guard','core.regions','id','SELECT')
                AND has_column_privilege('qigong_venue_debug_region_guard','core.regions','parent_region_id','SELECT')
                AND has_column_privilege('qigong_venue_debug_region_guard','core.regions','region_type','SELECT')
                AND has_column_privilege('qigong_venue_debug_region_guard','core.regions','active','SELECT')
                AND NOT has_table_privilege('qigong_venue_debug_region_guard','core.regions','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                AND NOT has_function_privilege('qigong_api_runtime',g.oid,'EXECUTE')
                AND NOT has_function_privilege('qigong_worker_runtime',g.oid,'EXECUTE')
                AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(g.proacl,acldefault('f',g.proowner))) a
                  WHERE a.grantee=0 AND a.privilege_type='EXECUTE')))
            AND (SELECT count(*)=cardinality($1::text[]) AND bool_and(
              p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog','row_security=on']
              AND pg_get_userbyid(p.proowner)=ANY($2::text[])
              AND has_function_privilege(current_user,p.oid,'EXECUTE')
              AND NOT has_function_privilege('qigong_worker_runtime',p.oid,'EXECUTE')
              AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                WHERE a.grantee=0 AND a.privilege_type='EXECUTE'))
              FROM pg_proc p WHERE p.oid IN (SELECT to_regprocedure(signature) FROM unnest($1::text[]) signature))
            AND (SELECT count(*)=cardinality($2::text[]) AND bool_and(
              NOT (r.rolsuper OR r.rolcanlogin OR r.rolinherit OR r.rolcreatedb
                OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
              AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.roleid=r.oid OR m.member=r.oid)
              AND NOT EXISTS(SELECT 1 FROM pg_class c WHERE c.relowner=r.oid))
              FROM pg_roles r WHERE r.rolname=ANY($2::text[]))
            AND (SELECT count(*)=cardinality($3::text[]) AND bool_and(c.relrowsecurity AND c.relforcerowsecurity)
              FROM pg_class c WHERE c.oid IN (SELECT to_regclass(name) FROM unnest($3::text[]) name)) AS ready`,
          [
            contract.functions,
            contract.owners,
            contract.tables,
            venueSuiteMigrationVersion,
            venueDebugMigrationVersion,
            feature === 'debug'
          ]
        );
        return result.rows[0]?.ready === true;
      }
    );
    return { feature, ready };
  } catch {
    return { feature, ready: false };
  }
};
