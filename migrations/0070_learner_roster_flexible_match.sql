-- 0070_learner_roster_flexible_match.sql
-- Allows imported learner roster entries to omit phone OR email (at least one must be provided).
-- Matching priority in platform.try_auto_approve_from_roster:
--   1. name + phone + email (when both phone_e164 and website_email are present)
--   2. name + email (when phone_e164 IS NULL)
--   3. name + phone (when website_email IS NULL)

ALTER TABLE identity.learner_roster_entries
  ALTER COLUMN phone_e164 DROP NOT NULL,
  ALTER COLUMN website_email DROP NOT NULL;

ALTER TABLE identity.learner_roster_entries
  ADD CONSTRAINT learner_roster_contact_required
  CHECK (phone_e164 IS NOT NULL OR website_email IS NOT NULL);

DROP INDEX IF EXISTS identity.learner_roster_entries_identity_idx;
CREATE UNIQUE INDEX learner_roster_entries_identity_idx
  ON identity.learner_roster_entries (
    COALESCE(region_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(trim(learner_name)),
    COALESCE(phone_e164, ''),
    COALESCE(lower(trim(website_email)), '')
  );

DROP INDEX IF EXISTS identity.learner_roster_entries_match_idx;
CREATE INDEX learner_roster_entries_match_idx
  ON identity.learner_roster_entries (
    lower(trim(learner_name)),
    phone_e164,
    lower(trim(website_email))
  )
  WHERE consumed_at IS NULL;

CREATE OR REPLACE FUNCTION admin.import_learner_roster(input_region_code TEXT, input_entries JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  actor UUID := admin.request_principal_id();
  target_region_id UUID;
  resolved_region_code TEXT;
  batch_id UUID := gen_random_uuid();
  entry JSONB;
  v_name TEXT;
  v_phone TEXT;
  v_email TEXT;
  v_class TEXT;
  imported_count INTEGER := 0;
BEGIN
  IF actor IS NULL OR NOT admin.has_permission('learner.roster_import') THEN
    RAISE EXCEPTION 'roster import access denied' USING ERRCODE = '42501';
  END IF;

  IF input_entries IS NULL OR jsonb_typeof(input_entries) <> 'array' THEN
    RAISE EXCEPTION 'invalid roster entries';
  END IF;

  IF jsonb_array_length(input_entries) = 0 OR jsonb_array_length(input_entries) > 2000 THEN
    RAISE EXCEPTION 'invalid roster batch size';
  END IF;

  IF input_region_code IS NOT NULL AND length(trim(input_region_code)) > 0 THEN
    SELECT id, code INTO target_region_id, resolved_region_code
    FROM core.regions
    WHERE code = trim(input_region_code) AND active AND region_type = 'operational';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid roster region';
    END IF;
    IF NOT admin.can_access_roster_region(target_region_id) THEN
      RAISE EXCEPTION 'roster import access denied' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF admin.can_access_roster_region(NULL) THEN
      target_region_id := NULL;
      resolved_region_code := NULL;
    ELSE
      SELECT r.id, r.code INTO target_region_id, resolved_region_code
      FROM core.regions r
      WHERE r.active AND r.region_type = 'operational'
        AND admin.can_access_region(r.id, 'learner.roster_import')
      ORDER BY r.code
      LIMIT 1;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'roster import access denied' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  FOR entry IN SELECT value FROM jsonb_array_elements(input_entries) AS value LOOP
    v_name := trim(coalesce(entry->>'name', ''));
    v_phone := nullif(trim(coalesce(entry->>'phone', '')), '');
    v_email := nullif(lower(trim(coalesce(entry->>'email', ''))), '');
    v_class := trim(coalesce(entry->>'className', ''));

    IF length(v_name) NOT BETWEEN 1 AND 150 OR v_name ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'invalid roster entry name';
    END IF;
    IF v_phone IS NULL AND v_email IS NULL THEN
      RAISE EXCEPTION 'invalid roster entry contact';
    END IF;
    IF v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
      RAISE EXCEPTION 'invalid roster entry phone';
    END IF;
    IF v_email IS NOT NULL AND (length(v_email) > 254 OR v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') THEN
      RAISE EXCEPTION 'invalid roster entry email';
    END IF;
    IF length(v_class) NOT BETWEEN 1 AND 150 OR v_class ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'invalid roster entry class';
    END IF;

    INSERT INTO identity.learner_roster_entries (
      region_id,
      learner_name,
      phone_e164,
      website_email,
      class_name,
      import_batch_id,
      uploaded_by_principal_id
    )
    VALUES (
      target_region_id,
      v_name,
      v_phone,
      v_email,
      v_class,
      batch_id,
      actor
    )
    ON CONFLICT (
      COALESCE(region_id, '00000000-0000-0000-0000-000000000000'::uuid),
      lower(trim(learner_name)),
      COALESCE(phone_e164, ''),
      COALESCE(lower(trim(website_email)), '')
    )
    DO UPDATE SET
      class_name = EXCLUDED.class_name,
      import_batch_id = EXCLUDED.import_batch_id,
      uploaded_by_principal_id = EXCLUDED.uploaded_by_principal_id,
      updated_at = clock_timestamp();

    imported_count := imported_count + 1;
  END LOOP;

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
    actor,
    'learner_roster.import',
    'learner_roster_batch',
    batch_id::text,
    CASE WHEN target_region_id IS NULL THEN 'global' ELSE 'region' END,
    target_region_id,
    'success',
    jsonb_build_object('importedCount', imported_count, 'regionCode', resolved_region_code)
  );

  RETURN jsonb_build_object(
    'batchId', batch_id,
    'importedCount', imported_count,
    'regionCode', resolved_region_code
  );
END;
$$;

CREATE OR REPLACE FUNCTION admin.list_learner_roster(input_page INTEGER DEFAULT 1, input_query TEXT DEFAULT '') RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_page INTEGER := LEAST(1000, GREATEST(1, COALESCE(input_page, 1)));
  v_query TEXT := lower(trim(COALESCE(input_query, '')));
  v_total INTEGER;
  v_entries JSONB;
BEGIN
  IF admin.request_principal_id() IS NULL OR NOT admin.has_permission('learner.roster_import') THEN
    RAISE EXCEPTION 'roster import access denied' USING ERRCODE = '42501';
  END IF;

  SELECT count(*)::integer INTO v_total
  FROM identity.learner_roster_entries e
  WHERE admin.can_access_roster_region(e.region_id)
    AND (
      v_query = ''
      OR strpos(lower(e.learner_name), v_query) > 0
      OR strpos(lower(coalesce(e.phone_e164, '')), v_query) > 0
      OR strpos(lower(coalesce(e.website_email, '')), v_query) > 0
      OR strpos(lower(e.class_name), v_query) > 0
    );

  SELECT COALESCE(
    jsonb_agg(row_data),
    '[]'::jsonb
  ) INTO v_entries
  FROM (
    SELECT jsonb_build_object(
      'id', e.id,
      'name', e.learner_name,
      'phone', e.phone_e164,
      'email', e.website_email,
      'className', e.class_name,
      'regionCode', r.code,
      'regionNameZhTw', r.name_zh_tw,
      'regionNameEn', r.name_en,
      'consumedAt', e.consumed_at,
      'updatedAt', e.updated_at
    ) AS row_data
    FROM identity.learner_roster_entries e
    LEFT JOIN core.regions r ON r.id = e.region_id
    WHERE admin.can_access_roster_region(e.region_id)
      AND (
        v_query = ''
        OR strpos(lower(e.learner_name), v_query) > 0
        OR strpos(lower(coalesce(e.phone_e164, '')), v_query) > 0
        OR strpos(lower(coalesce(e.website_email, '')), v_query) > 0
        OR strpos(lower(e.class_name), v_query) > 0
      )
    ORDER BY e.updated_at DESC, e.id DESC
    LIMIT 20 OFFSET (v_page - 1) * 20
  ) sub;

  RETURN jsonb_build_object('total', v_total, 'entries', v_entries);
END;
$$;

CREATE OR REPLACE FUNCTION platform.try_auto_approve_from_roster(input_platform TEXT, input_subject TEXT) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  app_row identity.onboarding_applications%ROWTYPE;
  roster_row identity.learner_roster_entries%ROWTYPE;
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

  -- Match priority:
  --   1. name + phone + email (both present)
  --   2. name + email (roster phone_e164 IS NULL)
  --   3. name + phone (roster website_email IS NULL)
  SELECT * INTO roster_row
  FROM identity.learner_roster_entries
  WHERE consumed_at IS NULL
    AND lower(trim(learner_name)) = lower(trim(app_row.learner_name))
    AND (region_id IS NULL OR region_id = app_row.requested_region_id)
    AND admin.roster_uploader_active(uploaded_by_principal_id, region_id)
    AND (
      (
        phone_e164 IS NOT NULL
        AND website_email IS NOT NULL
        AND phone_e164 = app_row.phone_e164
        AND lower(trim(website_email)) = lower(trim(app_row.website_email))
      )
      OR (
        phone_e164 IS NULL
        AND website_email IS NOT NULL
        AND lower(trim(website_email)) = lower(trim(app_row.website_email))
      )
      OR (
        website_email IS NULL
        AND phone_e164 IS NOT NULL
        AND phone_e164 = app_row.phone_e164
      )
    )
  ORDER BY
    CASE
      WHEN phone_e164 IS NOT NULL AND website_email IS NOT NULL THEN 1
      WHEN phone_e164 IS NULL THEN 2
      ELSE 3
    END ASC,
    (region_id IS NOT NULL) DESC,
    updated_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'pending';
  END IF;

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
    trim(app_row.learner_name),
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
    trim(app_row.learner_name)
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
      'matchMode', CASE
        WHEN roster_row.phone_e164 IS NOT NULL AND roster_row.website_email IS NOT NULL THEN 'name_phone_email'
        WHEN roster_row.phone_e164 IS NULL THEN 'name_email'
        ELSE 'name_phone'
      END
    )
  );

  RETURN 'approved';
END;
$$;
