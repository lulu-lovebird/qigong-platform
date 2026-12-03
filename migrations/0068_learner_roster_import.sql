-- Pre-approved learner roster CSV import and automatic onboarding verification.
-- Adds learner.roster_import permission, identity.learner_roster_entries table with RLS,
-- admin import/list/delete functions, and automatic roster matching during normal onboarding.
-- Invite code flows (redeem_line_invite, redeem_channel_invite) remain unchanged.

INSERT INTO admin.permissions (code, description)
VALUES ('learner.roster_import', 'Import and manage pre-approved learner roster CSV entries')
ON CONFLICT (code) DO NOTHING;

INSERT INTO admin.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM admin.roles r
JOIN admin.permissions p ON p.code = 'learner.roster_import'
WHERE r.code IN ('super_admin', 'master_admin', 'global_viewer', 'regional_admin')
ON CONFLICT DO NOTHING;

CREATE TABLE identity.learner_roster_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  region_id UUID REFERENCES core.regions(id),
  learner_name TEXT NOT NULL CHECK (length(trim(learner_name)) BETWEEN 1 AND 150 AND learner_name !~ '[[:cntrl:]]'),
  phone_e164 TEXT NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  website_email TEXT NOT NULL CHECK (
    length(website_email) <= 254
    AND website_email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ),
  class_name TEXT NOT NULL CHECK (length(trim(class_name)) BETWEEN 1 AND 150 AND class_name !~ '[[:cntrl:]]'),
  import_batch_id UUID NOT NULL,
  uploaded_by_principal_id UUID NOT NULL REFERENCES admin.principals(id),
  consumed_at TIMESTAMPTZ,
  consumed_by_application_id UUID REFERENCES identity.onboarding_applications(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE UNIQUE INDEX learner_roster_entries_identity_idx
  ON identity.learner_roster_entries (
    COALESCE(region_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(trim(learner_name)),
    phone_e164,
    lower(trim(website_email))
  );

CREATE INDEX learner_roster_entries_match_idx
  ON identity.learner_roster_entries (
    phone_e164,
    lower(trim(website_email)),
    lower(trim(learner_name))
  );

ALTER TABLE identity.learner_roster_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON identity.learner_roster_entries FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

CREATE FUNCTION admin.can_access_roster_region(target_region_id UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN target_region_id IS NOT NULL THEN admin.can_access_region(target_region_id, 'learner.roster_import')
    ELSE EXISTS (
      SELECT 1
      FROM admin.role_grants g
      JOIN admin.principals p ON p.id = g.principal_id
      JOIN admin.role_permissions rp ON rp.role_id = g.role_id
      JOIN admin.permissions perm ON perm.id = rp.permission_id
      WHERE g.principal_id = admin.request_principal_id()
        AND p.status = 'active'
        AND perm.code = 'learner.roster_import'
        AND g.scope_type = 'global'
        AND g.valid_from <= CURRENT_TIMESTAMP
        AND (g.valid_to IS NULL OR g.valid_to > CURRENT_TIMESTAMP)
    )
  END;
$$;

REVOKE ALL ON FUNCTION admin.can_access_roster_region(UUID) FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

CREATE FUNCTION admin.roster_uploader_active(input_principal UUID, target_region_id UUID) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1
    FROM admin.role_grants g
    JOIN admin.principals p ON p.id = g.principal_id
    JOIN admin.role_permissions rp ON rp.role_id = g.role_id
    JOIN admin.permissions perm ON perm.id = rp.permission_id
    WHERE g.principal_id = input_principal
      AND p.status = 'active'
      AND perm.code = 'learner.roster_import'
      AND g.valid_from <= clock_timestamp()
      AND (g.valid_to IS NULL OR g.valid_to > clock_timestamp())
      AND (
        g.scope_type = 'global'
        OR (target_region_id IS NOT NULL AND g.scope_type = 'region' AND g.region_id = target_region_id)
      )
  );
$$;

REVOKE ALL ON FUNCTION admin.roster_uploader_active(UUID, UUID) FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

CREATE FUNCTION admin.roster_import_capabilities() RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object(
    'canImportRoster', admin.has_permission('learner.roster_import'),
    'hasGlobalScope', admin.can_access_roster_region(NULL),
    'regions', COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object('code', r.code, 'nameZhTw', r.name_zh_tw, 'nameEn', r.name_en)
          ORDER BY r.code
        )
        FROM core.regions r
        WHERE r.active AND r.region_type = 'operational'
          AND admin.can_access_region(r.id, 'learner.roster_import')
      ),
      '[]'::jsonb
    )
  );
$$;

REVOKE ALL ON FUNCTION admin.roster_import_capabilities() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin.roster_import_capabilities() TO qigong_api_runtime;

CREATE FUNCTION admin.import_learner_roster(input_region_code TEXT, input_entries JSONB) RETURNS JSONB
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
    v_phone := trim(coalesce(entry->>'phone', ''));
    v_email := lower(trim(coalesce(entry->>'email', '')));
    v_class := trim(coalesce(entry->>'className', ''));

    IF length(v_name) NOT BETWEEN 1 AND 150 OR v_name ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'invalid roster entry name';
    END IF;
    IF v_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
      RAISE EXCEPTION 'invalid roster entry phone';
    END IF;
    IF length(v_email) > 254 OR v_email !~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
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
      phone_e164,
      lower(trim(website_email))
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

REVOKE ALL ON FUNCTION admin.import_learner_roster(TEXT, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin.import_learner_roster(TEXT, JSONB) TO qigong_api_runtime;

CREATE FUNCTION admin.list_learner_roster(input_page INTEGER DEFAULT 1, input_query TEXT DEFAULT '') RETURNS JSONB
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
      OR strpos(lower(e.phone_e164), v_query) > 0
      OR strpos(lower(e.website_email), v_query) > 0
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
        OR strpos(lower(e.phone_e164), v_query) > 0
        OR strpos(lower(e.website_email), v_query) > 0
        OR strpos(lower(e.class_name), v_query) > 0
      )
    ORDER BY e.updated_at DESC, e.id DESC
    LIMIT 20 OFFSET (v_page - 1) * 20
  ) sub;

  RETURN jsonb_build_object('total', v_total, 'entries', v_entries);
END;
$$;

REVOKE ALL ON FUNCTION admin.list_learner_roster(INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin.list_learner_roster(INTEGER, TEXT) TO qigong_api_runtime;

CREATE FUNCTION admin.delete_learner_roster_entry(input_id UUID) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  actor UUID := admin.request_principal_id();
  deleted_row identity.learner_roster_entries%ROWTYPE;
BEGIN
  IF actor IS NULL OR NOT admin.has_permission('learner.roster_import') THEN
    RAISE EXCEPTION 'roster import access denied' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO deleted_row FROM identity.learner_roster_entries WHERE id = input_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'roster entry unavailable';
  END IF;
  IF NOT admin.can_access_roster_region(deleted_row.region_id) THEN
    RAISE EXCEPTION 'roster import access denied' USING ERRCODE = '42501';
  END IF;

  DELETE FROM identity.learner_roster_entries WHERE id = input_id;

  INSERT INTO audit.events (
    request_id,
    actor_principal_id,
    action,
    target_type,
    target_id,
    scope_type,
    scope_id,
    outcome
  )
  VALUES (
    admin.request_id(),
    actor,
    'learner_roster.delete',
    'learner_roster_entry',
    input_id::text,
    CASE WHEN deleted_row.region_id IS NULL THEN 'global' ELSE 'region' END,
    deleted_row.region_id,
    'success'
  );

  RETURN jsonb_build_object('deleted', TRUE, 'id', input_id);
END;
$$;

REVOKE ALL ON FUNCTION admin.delete_learner_roster_entry(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin.delete_learner_roster_entry(UUID) TO qigong_api_runtime;

-- Internal helper called within serialized onboarding submission transactions.
-- If name, phone_e164, and email all match an eligible roster entry, immediately approve.
-- Otherwise leave status = 'pending' for manual admin review.
CREATE FUNCTION platform.try_auto_approve_from_roster(input_platform TEXT, input_subject TEXT) RETURNS TEXT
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

  SELECT * INTO roster_row
  FROM identity.learner_roster_entries
  WHERE consumed_at IS NULL
    AND phone_e164 = app_row.phone_e164
    AND lower(trim(website_email)) = lower(trim(app_row.website_email))
    AND lower(trim(learner_name)) = lower(trim(app_row.learner_name))
    AND (region_id IS NULL OR region_id = app_row.requested_region_id)
    AND admin.roster_uploader_active(uploaded_by_principal_id, region_id)
  ORDER BY (region_id IS NOT NULL) DESC, updated_at DESC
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
      'personId', new_person_id
    )
  );

  RETURN 'approved';
END;
$$;

REVOKE ALL ON FUNCTION platform.try_auto_approve_from_roster(TEXT, TEXT) FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

-- Wrap LINE, Telegram, and WhatsApp normal application submissions to check roster match.
ALTER FUNCTION platform.submit_line_application(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)
  RENAME TO _pre_roster_submit_line_application;
REVOKE ALL ON FUNCTION platform._pre_roster_submit_line_application(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

CREATE FUNCTION platform.submit_line_application(
  input_user TEXT,
  input_token TEXT,
  input_name TEXT,
  input_email TEXT,
  input_phone TEXT,
  input_region TEXT
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  result TEXT;
BEGIN
  result := platform._pre_roster_submit_line_application(
    input_user, input_token, input_name, input_email, input_phone, input_region
  );
  IF result = 'pending' THEN
    RETURN platform.try_auto_approve_from_roster('line', input_user);
  END IF;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION platform.submit_line_application(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.submit_line_application(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO qigong_api_runtime;

ALTER FUNCTION platform.submit_telegram_application(TEXT, TEXT, TEXT, TEXT, TEXT)
  RENAME TO _pre_roster_submit_telegram_application;
REVOKE ALL ON FUNCTION platform._pre_roster_submit_telegram_application(TEXT, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

CREATE FUNCTION platform.submit_telegram_application(
  input_token TEXT,
  input_name TEXT,
  input_email TEXT,
  input_phone TEXT,
  input_region TEXT
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  result TEXT;
  target TEXT;
BEGIN
  result := platform._pre_roster_submit_telegram_application(
    input_token, input_name, input_email, input_phone, input_region
  );
  IF result = 'pending' THEN
    SELECT telegram_user_id INTO target
    FROM platform.telegram_application_links
    WHERE token_hash = public.digest(input_token, 'sha256')
      AND used_at IS NOT NULL;
    IF target IS NOT NULL THEN
      RETURN platform.try_auto_approve_from_roster('telegram', target);
    END IF;
  END IF;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION platform.submit_telegram_application(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.submit_telegram_application(TEXT, TEXT, TEXT, TEXT, TEXT) TO qigong_api_runtime;

ALTER FUNCTION platform.submit_whatsapp_application(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN)
  RENAME TO _pre_roster_submit_whatsapp_application;
REVOKE ALL ON FUNCTION platform._pre_roster_submit_whatsapp_application(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN)
  FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

CREATE FUNCTION platform.submit_whatsapp_application(
  input_token TEXT,
  input_name TEXT,
  input_email TEXT,
  input_phone TEXT,
  input_region TEXT,
  input_locale TEXT,
  input_consent BOOLEAN
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  result TEXT;
  target TEXT;
BEGIN
  result := platform._pre_roster_submit_whatsapp_application(
    input_token, input_name, input_email, input_phone, input_region, input_locale, input_consent
  );
  IF result = 'pending' THEN
    SELECT subject INTO target
    FROM platform.whatsapp_links
    WHERE token_hash = public.digest(input_token, 'sha256')
      AND purpose = 'apply'
      AND used_at IS NOT NULL;
    IF target IS NOT NULL THEN
      RETURN platform.try_auto_approve_from_roster('whatsapp', target);
    END IF;
  END IF;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION platform.submit_whatsapp_application(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.submit_whatsapp_application(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO qigong_api_runtime;

-- Update v2 wrappers to record telegram_review_notice_version even when roster auto-approves.
CREATE OR REPLACE FUNCTION platform.submit_line_application_v2(
  input_user TEXT,
  input_token TEXT,
  input_name TEXT,
  input_email TEXT,
  input_phone TEXT,
  input_region TEXT,
  input_notice_version TEXT
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  result TEXT;
BEGIN
  IF input_notice_version IS DISTINCT FROM 'telegram-learner-review-v1' THEN
    RAISE EXCEPTION 'invalid application notice version';
  END IF;
  result := platform.submit_line_application(
    input_user, input_token, input_name, input_email, input_phone, input_region
  );
  UPDATE identity.onboarding_applications
  SET telegram_review_notice_version = input_notice_version
  WHERE result IN ('pending', 'approved')
    AND platform = 'line'
    AND external_subject_id = input_user
    AND status = result
    AND learner_name IS NOT NULL
    AND website_email IS NOT NULL
    AND phone_e164 IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'application receipt unavailable';
  END IF;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION platform.submit_telegram_application_v2(
  input_token TEXT,
  input_name TEXT,
  input_email TEXT,
  input_phone TEXT,
  input_region TEXT,
  input_notice_version TEXT
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  result TEXT;
  target TEXT;
BEGIN
  IF input_notice_version IS DISTINCT FROM 'telegram-learner-review-v1' THEN
    RAISE EXCEPTION 'invalid application notice version';
  END IF;
  result := platform.submit_telegram_application(
    input_token, input_name, input_email, input_phone, input_region
  );
  SELECT telegram_user_id INTO target
  FROM platform.telegram_application_links
  WHERE token_hash = public.digest(input_token, 'sha256')
    AND used_at IS NOT NULL;
  UPDATE identity.onboarding_applications
  SET telegram_review_notice_version = input_notice_version
  WHERE result IN ('pending', 'approved')
    AND platform = 'telegram'
    AND external_subject_id = target
    AND status = result
    AND learner_name IS NOT NULL
    AND website_email IS NOT NULL
    AND phone_e164 IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'application receipt unavailable';
  END IF;
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION platform.submit_whatsapp_application_v2(
  input_token TEXT,
  input_name TEXT,
  input_email TEXT,
  input_phone TEXT,
  input_region TEXT,
  input_locale TEXT,
  input_consent BOOLEAN,
  input_notice_version TEXT
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  result TEXT;
  target TEXT;
BEGIN
  IF input_notice_version IS DISTINCT FROM 'telegram-learner-review-v1' THEN
    RAISE EXCEPTION 'invalid application notice version';
  END IF;
  result := platform.submit_whatsapp_application(
    input_token, input_name, input_email, input_phone, input_region, input_locale, input_consent
  );
  SELECT subject INTO target
  FROM platform.whatsapp_links
  WHERE token_hash = public.digest(input_token, 'sha256')
    AND purpose = 'apply'
    AND used_at IS NOT NULL;
  UPDATE identity.onboarding_applications
  SET telegram_review_notice_version = input_notice_version
  WHERE result IN ('pending', 'approved')
    AND platform = 'whatsapp'
    AND external_subject_id = target
    AND status = result
    AND learner_name IS NOT NULL
    AND website_email IS NOT NULL
    AND phone_e164 IS NOT NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'application receipt unavailable';
  END IF;
  RETURN result;
END;
$$;
