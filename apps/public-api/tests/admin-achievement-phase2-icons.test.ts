/**
 * Tests for Phase 2 Achievement & Activity Management badge icons & descriptions:
 *   1. Curated emoji icon picker in Web Admin /admin/achievement-management UI
 *   2. Draft schema optional `icon` preservation (omitted = unchanged hash, provided = validated)
 *   3. Practice receipt & badge catalog icon resolution
 *   4. Real PG16 round-trip: save draft with custom icon -> prepare publication -> activate ->
 *      verify admin.achievement_version_catalog & platform._achievement_version_badges return icon & description
 * Developed with ❤️ by Bean, Bird & Badminton Tech Consulting
 */
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations, withRequestContext, type Pool } from '@qigong/database';
import { createIsolatedTestDatabase } from '../../../packages/database/tests/test-database.js';
import { achievementDraftInputSchema } from '../src/admin-achievement-management.js';
import { renderAdminActivityPage } from '../src/admin-activity-page.js';
import {
  curatedActivityBadgeIcons,
  fallbackBadgeIcon,
  resolveBadgeIcon
} from '../src/badge-icons.js';
import { buildTelegramPracticeSummary } from '../src/telegram-practice-receipts.js';

describe('Phase 2 curated badge icons & Web Admin UI', () => {
  it('renders curated emoji icon picker in Web Admin activity page and resolves icons safely', () => {
    expect(curatedActivityBadgeIcons.length).toBeGreaterThanOrEqual(10);
    expect(resolveBadgeIcon('event_abc', '🌟')).toBe('🌟');
    expect(resolveBadgeIcon('event_abc', null)).toBe(fallbackBadgeIcon);
    expect(resolveBadgeIcon('streak_3', null)).toBe('🥉');

    const html = renderAdminActivityPage('zh_TW', true);
    expect(html).toContain('id="management-icon-picker"');
    expect(html).toContain('data-icon="🌟"');
    expect(html).toContain('徽章圖示');

    const parsedWithIcon = achievementDraftInputSchema.parse({
      subject: 'event',
      code: null,
      year: null,
      config: {
        nameZhTw: '春季築基活動',
        description: '連續練習 21 天',
        icon: '🌟',
        effectiveDate: '2027-05-01',
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        timezone: 'Asia/Taipei',
        requiredDays: 21,
        continuous: true
      },
      reason: '新增活動徽章',
      expectedRevision: 0
    });
    expect(parsedWithIcon.config.icon).toBe('🌟');

    const parsedWithoutIcon = achievementDraftInputSchema.parse({
      subject: 'event',
      code: null,
      year: null,
      config: {
        nameZhTw: '無圖示活動',
        effectiveDate: '2027-05-01',
        startDate: '2027-05-01',
        endDate: '2027-05-31',
        timezone: 'Asia/Taipei',
        requiredDays: 7
      },
      reason: '無圖示相容性',
      expectedRevision: 0
    });
    expect(parsedWithoutIcon.config).not.toHaveProperty('icon');

    const receipt = buildTelegramPracticeSummary({
      date: '2026-12-12',
      action: 'regular',
      locale: 'zh_TW',
      methods: ['大雁'],
      currentStreak: 1,
      totalDays: 1,
      unlockedBadges: [
        {
          code: 'event_custom123',
          name: '春季築基活動',
          icon: '🌟',
          period: '2027',
          ruleVersion: 1
        }
      ]
    });
    expect(receipt).toContain('🌟 春季築基活動');
  });
});

const databaseUrl = process.env.TEST_DATABASE_URL;
const pgSuite = databaseUrl ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL('../../../migrations/', import.meta.url));

pgSuite('Phase 2 achievement custom icon PG16 integration', () => {
  let pool: Pool;
  let dispose: (() => Promise<void>) | undefined;
  let principalId: string;
  let personId: string;

  beforeAll(async () => {
    const db = await createIsolatedTestDatabase(databaseUrl!);
    pool = db.pool;
    dispose = () => db.dispose();
    const migrated = await runMigrations(pool, migrationsDir);
    expect(migrated.applied).toContain('0086_admin_achievement_phase2_icons.sql');
    expect(migrated.applied).toContain('0088_achievement_version_catalog_perf.sql');
    expect(migrated.applied).toContain('0089_update_privacy_policy_my_shares_copy.sql');
    expect(migrated.applied).toContain('0090_global_source_nicknames.sql');
    expect(migrated.applied).toContain('0091_update_practice_method_english_names.sql');
    expect(migrated.applied).toContain('0092_telegram_optional_locale.sql');
    expect(migrated.applied).toContain('0093_sg_my_hk_roster_partial_match.sql');
    expect(migrated.applied).toContain('0094_sg_my_hk_cross_script_email_phone_match.sql');
    expect(migrated.applied).toContain('0095_guishou_daily_digest.sql');
    expect(migrated.applied).toContain('0096_guishou_all_learners.sql');
    expect(migrated.applied).toContain('0097_reconsider_learner_applications.sql');
    expect(migrated.applied).toContain('0098_roster_pending_recheck.sql');
    expect(migrated.applied).toContain('0100_admin_edit_pending_application.sql');
    expect(migrated.applied.at(-1)).toBe('0104_website_external_checkin_write.sql');

    await pool.query('UPDATE ops.versioned_achievement_control SET enabled = TRUE');
    principalId = (
      await pool.query<{ id: string }>(
        `INSERT INTO admin.principals (oidc_issuer, oidc_subject, display_name)
         VALUES ('https://issuer.test', 'phase2-icon-admin', 'Admin')
         RETURNING id`
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO admin.role_grants (principal_id, role_id, scope_type, valid_from, reason)
       SELECT $1, id, 'global', clock_timestamp() - INTERVAL '1 day', 'test'
       FROM admin.roles WHERE code = 'super_admin'`,
      [principalId]
    );
    const regionId = (
      await pool.query<{ id: string }>(
        `WITH g AS (
           INSERT INTO core.regions(code, region_type, name_zh_tw, name_en)
           VALUES ('p2i-g', 'global', '全球', 'Global') RETURNING id
         ), c AS (
           INSERT INTO core.regions(parent_region_id, code, region_type, name_zh_tw, name_en)
           SELECT id, 'p2i-c', 'country', '台灣', 'Taiwan' FROM g RETURNING id
         )
         INSERT INTO core.regions(parent_region_id, code, region_type, name_zh_tw, name_en)
         SELECT id, 'p2i-r', 'operational', '台北', 'Taipei' FROM c RETURNING id`
      )
    ).rows[0]!.id;
    personId = (
      await pool.query<{ id: string }>(
        `INSERT INTO identity.people(preferred_name) VALUES ('測試學員') RETURNING id`
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO core.person_region_assignments(person_id, region_id, assignment_type, valid_from)
       VALUES ($1, $2, 'primary', CURRENT_DATE - 10)`,
      [personId, regionId]
    );
  }, 30_000);

  afterAll(async () => {
    await dispose?.();
  });

  it('persists custom icon and description through draft -> candidate -> activate -> runtime readers', async () => {
    const futureYear = new Date().getUTCFullYear() + 2;
    const startDate = `${futureYear}-08-01`;
    const endDate = `${futureYear}-08-21`;

    const saved = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: randomUUID(), principalId },
      async (client) => {
        const draftRes = await client.query<{ data: { id: string; code: string } }>(
          'SELECT admin.save_achievement_config_draft(NULL, 0, $1, NULL, NULL, $2::jsonb, $3) AS data',
          [
            'event',
            JSON.stringify({
              nameZhTw: '八月精進徽章',
              nameZhCn: '八月精进徽章',
              nameEn: 'August Practice Badge',
              description: '八月連續完成 14 天打卡',
              icon: '🏮',
              effectiveDate: startDate,
              startDate,
              endDate,
              timezone: 'Asia/Taipei',
              requiredDays: 14,
              continuous: true
            }),
            '建立自訂圖示活動'
          ]
        );
        const draftId = draftRes.rows[0]!.data.id;
        const revRes = await client.query<{
          data: { revision: number; configHash: string; baseHash: string; sourceHash: string };
        }>('SELECT admin.achievement_publication_review($1) AS data', [draftId]);
        const r = revRes.rows[0]!.data;
        const candRes = await client.query<{ data: { id: string; snapshotHash: string } }>(
          'SELECT admin.prepare_achievement_publication($1, $2, $3, $4, $5, $6, TRUE) AS data',
          [draftId, r.revision, r.configHash, r.baseHash, r.sourceHash, '準備發布']
        );
        const cand = candRes.rows[0]!.data;
        await client.query('SELECT admin.activate_achievement_version($1, $2, $3, TRUE)', [
          cand.id,
          cand.snapshotHash,
          '正式排程啟用'
        ]);
        const adminCat = await client.query<{
          data: {
            badges: Array<{ code: string; icon?: string | null; description?: string | null }>;
          };
        }>("SELECT admin.achievement_version_catalog('zh_TW', NULL, NULL, '', NULL) AS data");
        return {
          code: draftRes.rows[0]!.data.code,
          adminBadges: adminCat.rows[0]!.data.badges
        };
      }
    );

    const learnerBadgesRes = await pool.query<{
      data: Array<{ code: string; icon?: string | null; description?: string | null }>;
    }>("SELECT platform._achievement_version_badges($1, 'zh_TW') AS data", [personId]);
    const learnerBadges = learnerBadgesRes.rows[0]!.data;

    const adminBadge = saved.adminBadges.find((b) => b.code === saved.code);
    expect(adminBadge).toMatchObject({
      code: saved.code,
      icon: '🏮',
      description: '八月連續完成 14 天打卡'
    });

    const learnerBadge = learnerBadges.find((b) => b.code === saved.code);
    expect(learnerBadge).toMatchObject({
      code: saved.code,
      icon: '🏮',
      description: '八月連續完成 14 天打卡'
    });
  });
});
