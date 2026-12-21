import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { adminTexts } from '../src/admin-locale.js';
import { renderReviewPage } from '../src/admin-pages.js';

describe('admin pending application editing (#83 Phase 1)', () => {
  it('renders localized inline edit controls for zh_TW, zh_CN, and en', () => {
    for (const locale of ['zh_TW', 'zh_CN', 'en'] as const) {
      const html = renderReviewPage(locale);
      const texts = adminTexts(locale);
      expect(html).toContain('/admin/api/applications/');
      expect(html).toContain("'/update'");
      expect(html).toContain('review-edit-form');
      expect(html).toContain(JSON.stringify(texts.editApplication));
      expect(html).toContain(JSON.stringify(texts.editRegionLabel));
      expect(html).toContain(JSON.stringify(texts.editEmailLabel));
      expect(html).toContain(JSON.stringify(texts.editPhoneLabel));
      expect(html).toContain(JSON.stringify(texts.editReasonPlaceholder));
      expect(html).toContain(JSON.stringify(texts.editConfirmTransfer));
    }
    expect(adminTexts('zh_TW').editApplication).toBe('修改資料');
    expect(adminTexts('en').editApplication).toBe('Edit details');
    expect(adminTexts('zh_CN').editApplication).toBe('修改资料');
  });

  it('defines SECURITY DEFINER update_pending_application with auth, optimistic lock, notification detach, and audit log', () => {
    const sql = readFileSync(
      new URL('../../../migrations/0100_admin_edit_pending_application.sql', import.meta.url),
      'utf8'
    );
    expect(sql).toContain('CREATE FUNCTION identity.update_pending_application(');
    expect(sql).toContain('SECURITY DEFINER SET search_path = pg_catalog');
    expect(sql).toContain('AND admin.can_review_application(requested_region_id)');
    expect(sql).toContain('AND learner_name IS NOT NULL');
    expect(sql).toContain('AND website_email IS NOT NULL');
    expect(sql).toContain('AND phone_e164 IS NOT NULL');
    expect(sql).toContain('FOR SHARE');
    expect(sql).toContain('extract(epoch FROM a.updated_at)::text');
    expect(sql).toContain("region_type = 'operational'");
    expect(sql).toContain('UPDATE ops.review_notification_events');
    expect(sql).toContain('SET region_id = NULL');
    expect(sql).toContain("'onboarding.application_corrected'");
    expect(sql).toContain("'website_email_sha256'");
    expect(sql).toContain("'phone_e164_sha256'");
    expect(sql).toContain('REVOKE ALL ON FUNCTION identity.update_pending_application(');
    expect(sql).toContain('TO qigong_api_runtime;');
  });
});
