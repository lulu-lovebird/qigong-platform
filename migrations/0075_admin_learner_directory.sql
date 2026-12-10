-- 0075_admin_learner_directory.sql
-- Adds admin.learner_directory for scannable one-page learner management
-- including name, email, phone, region, platform, check-in summary, and attention notices.

CREATE FUNCTION admin.learner_directory(
  input_page INTEGER DEFAULT 1,
  input_limit INTEGER DEFAULT 50,
  input_query TEXT DEFAULT '',
  input_status TEXT DEFAULT 'all',
  input_attention TEXT DEFAULT 'all',
  input_platform TEXT DEFAULT '',
  input_region UUID DEFAULT NULL,
  input_sort TEXT DEFAULT 'attention',
  input_locale TEXT DEFAULT 'zh_TW'
) RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_page INTEGER := COALESCE(input_page, 1);
  v_limit INTEGER := COALESCE(input_limit, 50);
  v_query TEXT := lower(btrim(COALESCE(input_query, '')));
  v_status TEXT := COALESCE(NULLIF(btrim(input_status), ''), 'all');
  v_attention TEXT := COALESCE(NULLIF(btrim(input_attention), ''), 'all');
  v_platform TEXT := COALESCE(btrim(input_platform), '');
  v_sort TEXT := COALESCE(NULLIF(btrim(input_sort), ''), 'attention');
  v_locale TEXT := COALESCE(NULLIF(btrim(input_locale), ''), 'zh_TW');
  v_pending_applications INTEGER := NULL;
  v_result JSONB;
BEGIN
  IF admin.has_permission('learner.manage_profile') IS NOT TRUE THEN
    RAISE EXCEPTION 'learner access management denied' USING ERRCODE = '42501';
  END IF;

  IF v_page NOT BETWEEN 1 AND 100000
    OR v_limit NOT BETWEEN 1 AND 100
    OR length(COALESCE(input_query, '')) > 100
    OR v_status NOT IN ('all', 'active', 'suspended')
    OR v_attention NOT IN (
      'all',
      'attention',
      'suspended',
      'privacy_pending',
      'reflection_declined',
      'no_active_channel',
      'no_region',
      'pending_transfer',
      'open_privacy_case',
      'missing_email',
      'inactive'
    )
    OR v_platform NOT IN ('', 'line', 'telegram', 'whatsapp')
    OR v_sort NOT IN ('attention', 'name', 'last_checkin', 'joined')
    OR v_locale NOT IN ('zh_TW', 'zh_CN', 'en') THEN
    RAISE EXCEPTION 'invalid learner access query';
  END IF;

  IF admin.has_permission('onboarding.review') IS TRUE THEN
    SELECT count(*)::integer INTO v_pending_applications
    FROM identity.onboarding_applications a
    WHERE a.status = 'pending'
      AND a.learner_name IS NOT NULL
      AND a.website_email IS NOT NULL
      AND a.phone_e164 IS NOT NULL
      AND admin.can_review_application(a.requested_region_id);
  END IF;

  WITH active_policy AS (
    SELECT pp.version, pp.document_hash
    FROM platform.learner_privacy_policies pp
    WHERE pp.state = 'active'
    LIMIT 1
  ),
  scoped AS (
    SELECT
      p.id,
      COALESCE(
        NULLIF(btrim(p.preferred_name), ''),
        NULLIF(btrim(p.legal_name), ''),
        NULLIF(btrim(contact.learner_name), ''),
        NULLIF(btrim(ident.display_name), '')
      ) AS display_name,
      NULLIF(btrim(p.preferred_name), '') AS preferred_name,
      NULLIF(btrim(p.legal_name), '') AS legal_name,
      NULLIF(btrim(contact.learner_name), '') AS application_name,
      NULLIF(btrim(contact.website_email), '') AS email,
      NULLIF(btrim(contact.phone_e164), '') AS phone,
      p.status,
      COALESCE(s.revision, 1) AS version,
      s.suspended_at,
      NULLIF(btrim(s.reason), '') AS suspension_reason,
      reg.region_id,
      reg.region_code,
      reg.region_name,
      ident.platforms,
      ident.has_active_channel,
      CASE
        WHEN NOT EXISTS (SELECT 1 FROM active_policy) THEN 'not_required'
        WHEN priv.has_accepted IS TRUE THEN 'accepted'
        WHEN priv.has_revoked IS TRUE THEN 'revoked'
        ELSE 'pending'
      END AS privacy_status,
      CASE
        WHEN NOT EXISTS (SELECT 1 FROM active_policy) THEN NULL
        WHEN priv.has_accepted IS TRUE THEN COALESCE(priv.reflection_consent, FALSE)
        ELSE NULL
      END AS reflection_consent,
      COALESCE(cs.total_checkins, 0) AS total_checkins,
      cs.last_checkin_date,
      cs.days_since_last_checkin,
      COALESCE(contact.decided_at, p.created_at) AS joined_at,
      ((CURRENT_TIMESTAMP AT TIME ZONE COALESCE(reg.default_timezone, p.practice_timezone, 'Asia/Taipei'))::date
        - (COALESCE(contact.decided_at, p.created_at) AT TIME ZONE COALESCE(reg.default_timezone, p.practice_timezone, 'Asia/Taipei'))::date) AS days_since_joined,
      EXISTS (
        SELECT 1 FROM core.region_transfer_requests tr
        WHERE tr.person_id = p.id AND tr.status = 'pending'
      ) AS pending_transfer,
      EXISTS (
        SELECT 1 FROM admin.privacy_cases pc
        WHERE pc.person_id = p.id AND pc.status IN ('open', 'in_progress')
      ) AS open_privacy_case
    FROM identity.people p
    LEFT JOIN platform.learner_access_states s ON s.person_id = p.id
    LEFT JOIN LATERAL (
      SELECT app.learner_name, app.website_email, app.phone_e164, app.decided_at
      FROM identity.onboarding_applications app
      WHERE app.person_id = p.id AND app.status = 'approved'
      ORDER BY app.decided_at DESC NULLS LAST, app.created_at DESC, app.id DESC
      LIMIT 1
    ) contact ON TRUE
    LEFT JOIN LATERAL (
      SELECT
        r.id AS region_id,
        r.code AS region_code,
        CASE v_locale
          WHEN 'en' THEN r.name_en
          WHEN 'zh_CN' THEN COALESCE(NULLIF(r.name_zh_cn, ''), r.name_zh_tw)
          ELSE r.name_zh_tw
        END AS region_name,
        r.default_timezone
      FROM core.person_region_assignments a
      JOIN core.regions r ON r.id = a.region_id
      WHERE a.person_id = p.id
        AND a.assignment_type = 'primary'
        AND a.valid_from <= CURRENT_DATE
        AND (a.valid_to IS NULL OR a.valid_to > CURRENT_DATE)
      ORDER BY a.valid_from DESC
      LIMIT 1
    ) reg ON TRUE
    LEFT JOIN LATERAL (
      SELECT
        COALESCE(
          array_agg(DISTINCT i.platform ORDER BY i.platform) FILTER (WHERE i.revoked_at IS NULL),
          ARRAY[]::text[]
        ) AS platforms,
        (array_agg(NULLIF(btrim(i.display_name), '') ORDER BY i.verified_at DESC, i.id DESC)
          FILTER (WHERE i.revoked_at IS NULL AND NULLIF(btrim(i.display_name), '') IS NOT NULL))[1] AS display_name,
        EXISTS (
          SELECT 1
          FROM identity.person_interaction_channels ch
          JOIN identity.platform_identities ci ON ci.id = ch.platform_identity_id
          WHERE ch.person_id = p.id AND ch.valid_to IS NULL AND ci.revoked_at IS NULL
        ) AS has_active_channel
      FROM identity.platform_identities i
      WHERE i.person_id = p.id
    ) ident ON TRUE
    LEFT JOIN LATERAL (
      SELECT
        bool_or(a.id IS NOT NULL AND a.revoked_at IS NULL) AS has_accepted,
        bool_or(a.id IS NOT NULL AND a.revoked_at IS NOT NULL) AS has_revoked,
        bool_or(a.id IS NOT NULL AND a.revoked_at IS NULL AND a.reflection_consent) AS reflection_consent
      FROM active_policy ap
      JOIN identity.platform_identities i ON i.person_id = p.id AND i.revoked_at IS NULL
      LEFT JOIN identity.person_interaction_channels ch
        ON ch.person_id = p.id AND ch.platform_identity_id = i.id AND ch.valid_to IS NULL
      LEFT JOIN platform.learner_privacy_acceptances a
        ON a.platform = i.platform
       AND a.subject_hash = platform.privacy_subject_hash(i.platform, i.external_subject_id)
       AND a.policy_version = ap.version
       AND a.document_hash = ap.document_hash
      WHERE ch.id IS NOT NULL
         OR NOT EXISTS (
           SELECT 1 FROM identity.person_interaction_channels ch2
           WHERE ch2.person_id = p.id AND ch2.valid_to IS NULL
         )
    ) priv ON TRUE
    LEFT JOIN LATERAL (
      SELECT
        count(*)::integer AS total_checkins,
        max(c.practice_date)::text AS last_checkin_date,
        CASE
          WHEN max(c.practice_date) IS NOT NULL THEN
            ((CURRENT_TIMESTAMP AT TIME ZONE COALESCE(reg.default_timezone, p.practice_timezone, 'Asia/Taipei'))::date
              - max(c.practice_date))
          ELSE NULL
        END AS days_since_last_checkin
      FROM core.checkins c
      WHERE c.person_id = p.id
    ) cs ON TRUE
    WHERE p.status IN ('active', 'suspended')
      AND admin.can_manage_learner_now(p.id)
  ),
  annotated AS (
    SELECT
      sc.*,
      array_remove(ARRAY[
        CASE WHEN sc.status = 'suspended' THEN 'suspended' END,
        CASE WHEN sc.status = 'active' AND sc.privacy_status IN ('pending', 'revoked') THEN 'privacy_pending' END,
        CASE WHEN sc.status = 'active' AND sc.privacy_status = 'accepted' AND sc.reflection_consent IS FALSE THEN 'reflection_declined' END,
        CASE WHEN sc.status = 'active' AND NOT sc.has_active_channel THEN 'no_active_channel' END,
        CASE WHEN sc.status = 'active' AND sc.region_id IS NULL THEN 'no_region' END,
        CASE WHEN sc.pending_transfer THEN 'pending_transfer' END,
        CASE WHEN sc.open_privacy_case THEN 'open_privacy_case' END,
        CASE WHEN sc.email IS NULL THEN 'missing_email' END,
        CASE WHEN sc.status = 'active' AND sc.total_checkins = 0 AND sc.days_since_joined >= 7 THEN 'never_checked_in' END,
        CASE WHEN sc.status = 'active' AND sc.total_checkins > 0 AND sc.days_since_last_checkin >= 14 THEN 'inactive_14d' END
      ]::text[], NULL) AS notices
    FROM scoped sc
  ),
  filtered AS (
    SELECT *
    FROM annotated a
    WHERE (v_query = ''
        OR strpos(lower(COALESCE(a.display_name, '')), v_query) > 0
        OR strpos(lower(COALESCE(a.preferred_name, '')), v_query) > 0
        OR strpos(lower(COALESCE(a.legal_name, '')), v_query) > 0
        OR strpos(lower(COALESCE(a.application_name, '')), v_query) > 0
        OR strpos(lower(COALESCE(a.email, '')), v_query) > 0
        OR strpos(lower(COALESCE(a.phone, '')), v_query) > 0)
      AND (v_status = 'all' OR a.status = v_status)
      AND (v_platform = '' OR v_platform = ANY(a.platforms))
      AND (input_region IS NULL OR a.region_id = input_region)
      AND (
        v_attention = 'all'
        OR (v_attention = 'attention' AND cardinality(a.notices) > 0)
        OR (v_attention = 'inactive' AND ('never_checked_in' = ANY(a.notices) OR 'inactive_14d' = ANY(a.notices)))
        OR (v_attention NOT IN ('all', 'attention', 'inactive') AND v_attention = ANY(a.notices))
      )
  ),
  paged AS (
    SELECT *
    FROM filtered f
    ORDER BY
      CASE WHEN v_sort = 'attention' THEN (cardinality(f.notices) > 0) END DESC NULLS LAST,
      CASE WHEN v_sort = 'attention' THEN (f.status = 'active') END DESC NULLS LAST,
      CASE WHEN v_sort = 'attention' THEN cardinality(f.notices) END DESC NULLS LAST,
      CASE WHEN v_sort = 'last_checkin' THEN f.last_checkin_date END DESC NULLS LAST,
      CASE WHEN v_sort = 'joined' THEN f.joined_at END DESC NULLS LAST,
      lower(COALESCE(f.display_name, '')) ASC,
      f.id ASC
    LIMIT v_limit OFFSET (v_page - 1) * v_limit
  )
  SELECT jsonb_build_object(
    'page', v_page,
    'limit', v_limit,
    'total', (SELECT count(*)::integer FROM filtered),
    'summary', jsonb_build_object(
      'totalLearners', (SELECT count(*)::integer FROM annotated),
      'activeCount', (SELECT count(*)::integer FROM annotated WHERE status = 'active'),
      'suspendedCount', (SELECT count(*)::integer FROM annotated WHERE status = 'suspended'),
      'attentionCount', (SELECT count(*)::integer FROM annotated WHERE cardinality(notices) > 0),
      'pendingApplicationsCount', v_pending_applications
    ),
    'regions', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('id', r.region_id, 'code', r.region_code, 'name', r.region_name)
        ORDER BY r.region_name, r.region_code
      )
      FROM (
        SELECT DISTINCT region_id, region_code, region_name
        FROM annotated
        WHERE region_id IS NOT NULL
      ) r
    ), '[]'::jsonb),
    'entries', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', e.id,
          'name', e.display_name,
          'preferredName', e.preferred_name,
          'legalName', e.legal_name,
          'applicationName', e.application_name,
          'email', e.email,
          'phone', e.phone,
          'status', e.status,
          'version', e.version,
          'suspendedAt', e.suspended_at,
          'suspensionReason', e.suspension_reason,
          'regionId', e.region_id,
          'regionCode', e.region_code,
          'regionName', e.region_name,
          'platforms', to_jsonb(e.platforms),
          'hasActiveChannel', e.has_active_channel,
          'privacyStatus', e.privacy_status,
          'reflectionConsent', e.reflection_consent,
          'totalCheckins', e.total_checkins,
          'lastCheckinDate', e.last_checkin_date,
          'daysSinceLastCheckin', e.days_since_last_checkin,
          'joinedAt', e.joined_at,
          'notices', to_jsonb(e.notices)
        )
        ORDER BY
          CASE WHEN v_sort = 'attention' THEN (cardinality(e.notices) > 0) END DESC NULLS LAST,
          CASE WHEN v_sort = 'attention' THEN (e.status = 'active') END DESC NULLS LAST,
          CASE WHEN v_sort = 'attention' THEN cardinality(e.notices) END DESC NULLS LAST,
          CASE WHEN v_sort = 'last_checkin' THEN e.last_checkin_date END DESC NULLS LAST,
          CASE WHEN v_sort = 'joined' THEN e.joined_at END DESC NULLS LAST,
          lower(COALESCE(e.display_name, '')) ASC,
          e.id ASC
      )
      FROM paged e
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION admin.learner_directory(INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin.learner_directory(INTEGER, INTEGER, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT) TO qigong_api_runtime;
