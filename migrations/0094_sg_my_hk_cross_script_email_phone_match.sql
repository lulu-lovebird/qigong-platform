-- 0094_sg_my_hk_cross_script_email_phone_match.sql
-- Extends SG/MY/HK roster auto-approval to also accept pure cross-script names
-- (one side pure Chinese >= 2 Han chars with no EN words, the other side pure English >= 1 EN word with no Han chars)
-- when BOTH website_email and phone_e164 match exactly.

CREATE FUNCTION platform.roster_names_cross_script(roster_name TEXT, app_name TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
DECLARE
  fw_from CONSTANT TEXT := chr(12288) || (
    SELECT pg_catalog.string_agg(chr(c), '') FROM (
      SELECT pg_catalog.generate_series(65296, 65305) AS c
      UNION ALL
      SELECT pg_catalog.generate_series(65313, 65338) AS c
      UNION ALL
      SELECT pg_catalog.generate_series(65345, 65370) AS c
    ) s
  );
  fw_to CONSTANT TEXT := ' 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  norm_roster TEXT;
  norm_app TEXT;
  zh_roster TEXT;
  zh_app TEXT;
  en_roster_cnt INTEGER;
  en_app_cnt INTEGER;
  joined_roster_len INTEGER;
  joined_app_len INTEGER;
BEGIN
  norm_roster := pg_catalog.lower(pg_catalog.translate(roster_name, fw_from, fw_to));
  norm_app := pg_catalog.lower(pg_catalog.translate(app_name, fw_from, fw_to));

  zh_roster := platform.canonical_zh_name(norm_roster);
  zh_app := platform.canonical_zh_name(norm_app);

  SELECT coalesce(pg_catalog.array_length(r.tokens, 1), 0) INTO en_roster_cnt
  FROM platform.roster_en_terms(norm_roster) r;

  SELECT coalesce(pg_catalog.array_length(a.tokens, 1), 0) INTO en_app_cnt
  FROM platform.roster_en_terms(norm_app) a;

  joined_roster_len := pg_catalog.length(pg_catalog.regexp_replace(norm_roster, '[^a-z]+', '', 'g'));
  joined_app_len := pg_catalog.length(pg_catalog.regexp_replace(norm_app, '[^a-z]+', '', 'g'));

  RETURN (
    pg_catalog.length(zh_roster) >= 2
    AND joined_roster_len = 0
    AND pg_catalog.length(zh_app) = 0
    AND en_app_cnt >= 1
    AND joined_app_len >= 3
  ) OR (
    pg_catalog.length(zh_app) >= 2
    AND joined_app_len = 0
    AND pg_catalog.length(zh_roster) = 0
    AND en_roster_cnt >= 1
    AND joined_roster_len >= 3
  );
END;
$$;

REVOKE ALL ON FUNCTION platform.roster_names_cross_script(TEXT, TEXT) FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

CREATE OR REPLACE FUNCTION platform.try_auto_approve_from_roster(input_platform TEXT, input_subject TEXT) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  app_row identity.onboarding_applications%ROWTYPE;
  roster_row identity.learner_roster_entries%ROWTYPE;
  matched_mode TEXT;
  is_sg_my_hk BOOLEAN := FALSE;
  canonical_display_name TEXT;
  new_person_id UUID;
  new_ident_id UUID;
  region_tz TEXT;
BEGIN
  -- Serialize with grant changes and privacy policy publication.
  PERFORM pg_advisory_xact_lock(1919, 1);

  SELECT * INTO app_row
  FROM identity.onboarding_applications
  WHERE platform = input_platform
    AND external_subject_id = input_subject
    AND status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'pending';
  END IF;

  IF app_row.requested_region_id IS NULL
    OR app_row.learner_name IS NULL
    OR app_row.website_email IS NULL
    OR app_row.phone_e164 IS NULL
  THEN
    RETURN 'pending';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM identity.platform_identities
    WHERE platform = app_row.platform
      AND external_subject_id = app_row.external_subject_id
  ) THEN
    RETURN 'pending';
  END IF;

  PERFORM platform.require_privacy_subject(app_row.platform, app_row.external_subject_id);

  SELECT EXISTS (
    SELECT 1
    FROM core.regions app_r
    JOIN core.regions country ON country.id = app_r.parent_region_id
    WHERE app_r.id = app_row.requested_region_id
      AND country.code IN ('sg', 'my', 'hk')
  ) INTO is_sg_my_hk;

  -- Match priority:
  --   1. exact name + phone + email
  --   2. exact name + email (roster phone_e164 IS NULL)
  --   3. exact name + phone (roster website_email IS NULL)
  --   4. (sg/my/hk only) partial/exact zh/en name + email + phone
  --   5. (sg/my/hk only) partial/exact zh/en name + email (regardless of phone)
  --   6. (sg/my/hk only) pure cross-script (zh-only vs en-only) + email + phone
  SELECT e.* INTO roster_row
  FROM identity.learner_roster_entries e
  WHERE e.consumed_at IS NULL
    AND (e.region_id IS NULL OR e.region_id = app_row.requested_region_id)
    AND admin.roster_uploader_active(e.uploaded_by_principal_id, e.region_id)
    AND (
      (
        lower(trim(e.learner_name)) = lower(trim(app_row.learner_name))
        AND e.phone_e164 IS NOT NULL
        AND e.website_email IS NOT NULL
        AND e.phone_e164 = app_row.phone_e164
        AND lower(trim(e.website_email)) = lower(trim(app_row.website_email))
      )
      OR (
        lower(trim(e.learner_name)) = lower(trim(app_row.learner_name))
        AND e.phone_e164 IS NULL
        AND e.website_email IS NOT NULL
        AND lower(trim(e.website_email)) = lower(trim(app_row.website_email))
      )
      OR (
        lower(trim(e.learner_name)) = lower(trim(app_row.learner_name))
        AND e.website_email IS NULL
        AND e.phone_e164 IS NOT NULL
        AND e.phone_e164 = app_row.phone_e164
      )
      OR (
        is_sg_my_hk
        AND e.website_email IS NOT NULL
        AND lower(trim(e.website_email)) = lower(trim(app_row.website_email))
        AND platform.roster_name_match_mode(e.learner_name, app_row.learner_name) IS NOT NULL
      )
      OR (
        is_sg_my_hk
        AND e.website_email IS NOT NULL
        AND e.phone_e164 IS NOT NULL
        AND lower(trim(e.website_email)) = lower(trim(app_row.website_email))
        AND e.phone_e164 = app_row.phone_e164
        AND platform.roster_names_cross_script(e.learner_name, app_row.learner_name)
      )
    )
  ORDER BY
    CASE
      WHEN lower(trim(e.learner_name)) = lower(trim(app_row.learner_name))
        AND e.phone_e164 IS NOT NULL
        AND e.website_email IS NOT NULL
        AND e.phone_e164 = app_row.phone_e164
        AND lower(trim(e.website_email)) = lower(trim(app_row.website_email))
      THEN 1
      WHEN lower(trim(e.learner_name)) = lower(trim(app_row.learner_name))
        AND e.phone_e164 IS NULL
        AND e.website_email IS NOT NULL
        AND lower(trim(e.website_email)) = lower(trim(app_row.website_email))
      THEN 2
      WHEN lower(trim(e.learner_name)) = lower(trim(app_row.learner_name))
        AND e.website_email IS NULL
        AND e.phone_e164 IS NOT NULL
        AND e.phone_e164 = app_row.phone_e164
      THEN 3
      WHEN is_sg_my_hk
        AND e.website_email IS NOT NULL
        AND lower(trim(e.website_email)) = lower(trim(app_row.website_email))
        AND e.phone_e164 IS NOT NULL
        AND e.phone_e164 = app_row.phone_e164
        AND platform.roster_name_match_mode(e.learner_name, app_row.learner_name) IS NOT NULL
      THEN 4
      WHEN is_sg_my_hk
        AND e.website_email IS NOT NULL
        AND lower(trim(e.website_email)) = lower(trim(app_row.website_email))
        AND platform.roster_name_match_mode(e.learner_name, app_row.learner_name) IS NOT NULL
      THEN 5
      ELSE 6
    END ASC,
    (e.region_id IS NOT NULL) DESC,
    e.updated_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'pending';
  END IF;

  matched_mode := CASE
    WHEN lower(trim(roster_row.learner_name)) = lower(trim(app_row.learner_name)) THEN 'exact'
    ELSE coalesce(
      platform.roster_name_match_mode(roster_row.learner_name, app_row.learner_name),
      CASE
        WHEN is_sg_my_hk
          AND roster_row.phone_e164 IS NOT NULL
          AND roster_row.phone_e164 = app_row.phone_e164
          AND platform.roster_names_cross_script(roster_row.learner_name, app_row.learner_name)
        THEN 'cross_script_email_phone'
        ELSE 'exact'
      END
    )
  END;

  canonical_display_name := coalesce(nullif(trim(roster_row.learner_name), ''), trim(app_row.learner_name));

  SELECT coalesce(default_timezone, 'Asia/Taipei') INTO region_tz
  FROM core.regions
  WHERE id = app_row.requested_region_id;

  INSERT INTO identity.people (
    preferred_name,
    membership_status,
    practice_timezone,
    reminder_timezone
  )
  VALUES (
    canonical_display_name,
    'pending',
    coalesce(region_tz, 'Asia/Taipei'),
    coalesce(region_tz, 'Asia/Taipei')
  )
  RETURNING id INTO new_person_id;

  INSERT INTO identity.platform_identities (
    person_id,
    platform,
    external_subject_id,
    display_name
  )
  VALUES (
    new_person_id,
    app_row.platform,
    app_row.external_subject_id,
    canonical_display_name
  )
  RETURNING id INTO new_ident_id;

  INSERT INTO core.person_region_assignments (
    person_id,
    region_id,
    assignment_type,
    valid_from,
    assigned_by_principal_id
  )
  VALUES (
    new_person_id,
    app_row.requested_region_id,
    'primary',
    CURRENT_DATE,
    roster_row.uploaded_by_principal_id
  );

  INSERT INTO identity.person_interaction_channels (
    person_id,
    platform_identity_id,
    activation_source,
    activated_by_principal_id
  )
  VALUES (
    new_person_id,
    new_ident_id,
    'onboarding',
    roster_row.uploaded_by_principal_id
  );

  UPDATE identity.onboarding_applications
  SET status = 'approved',
      person_id = new_person_id,
      decided_by_principal_id = roster_row.uploaded_by_principal_id,
      decided_at = clock_timestamp(),
      updated_at = clock_timestamp()
  WHERE id = app_row.id;

  UPDATE identity.learner_roster_entries
  SET consumed_at = clock_timestamp(),
      consumed_by_application_id = app_row.id,
      updated_at = clock_timestamp()
  WHERE id = roster_row.id;

  INSERT INTO audit.events (
    request_id,
    actor_principal_id,
    action,
    target_type,
    target_id,
    scope_type,
    scope_id,
    outcome,
    metadata
  )
  VALUES (
    admin.request_id(),
    roster_row.uploaded_by_principal_id,
    'onboarding.roster_auto_approved',
    'onboarding_application',
    app_row.id::text,
    'region',
    app_row.requested_region_id,
    'success',
    jsonb_build_object(
      'rosterEntryId', roster_row.id,
      'className', roster_row.class_name,
      'personId', new_person_id,
      'matchMode', matched_mode,
      'phoneMatched', (roster_row.phone_e164 IS NOT NULL AND roster_row.phone_e164 = app_row.phone_e164)
    )
  );

  RETURN 'approved';
END;
$$;

REVOKE ALL ON FUNCTION platform.try_auto_approve_from_roster(TEXT, TEXT) FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;
