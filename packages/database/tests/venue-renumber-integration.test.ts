import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const directory = new URL('../../../migrations/', import.meta.url);
const venueFiles = [
  '0048_practice_fields_and_nfc_attendance.sql',
  '0049_nfc_attendance_security_quarantine.sql',
  '0050_venue_attendance_security_contract.sql',
  '0051_venue_qr_attendance.sql'
];

describe('unpublished venue renumber integration (static, not deployment evidence)', () => {
  it('keeps one artifact per number, including the published invitation migration', () => {
    const files = readdirSync(directory).filter((file) => /^\d{4}_[a-z0-9_]+\.sql$/.test(file));
    expect(files).toHaveLength(105);
    expect(new Set(files.map((file) => file.slice(0, 4))).size).toBe(files.length);
    expect(files.sort().slice(46, 51)).toEqual(['0047_channel_invitations.sql', ...venueFiles]);
    expect(files.slice(51)).toEqual([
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
      '0104_website_external_checkin_write.sql',
      '0105_jinggong_leaves.sql'
    ]);
  });

  it('preserves the published invitation SQL checksum from origin/main@156d7dc', () => {
    expect(
      createHash('sha256')
        .update(readFileSync(new URL('0047_channel_invitations.sql', directory)))
        .digest('hex')
    ).toBe('8afe46a82202557afcd58182a2c213b0ffc91720837ef5d1c28c49603ebf6a13');
  });

  it('does not retain obsolete venue filenames alongside their replacements', () => {
    for (const file of venueFiles) {
      const original = `${String(Number(file.slice(0, 4)) - 1).padStart(4, '0')}${file.slice(4)}`;
      expect(existsSync(new URL(original, directory))).toBe(false);
    }
  });
});
