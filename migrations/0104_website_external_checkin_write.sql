-- 0104_website_external_checkin_write.sql
-- Adds idempotent, silent external check-in write support for 3rd-party apps
-- (iOS / Android / Web guided-music apps) via POST /api/website/v1/learners/me/checkins,
-- plus GET /api/website/v1/catalog/methods via website_reporting.list_active_methods().
-- Enforces today-only (learner practice_timezone), merges methods without overwriting
-- existing check-ins on the same day, evaluates badges immediately, and sends NO bot receipts.

CREATE TABLE website_reporting.external_checkin_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  person_id UUID NOT NULL REFERENCES identity.people(id),
  checkin_id UUID NOT NULL REFERENCES core.checkins(id),
  practice_date DATE NOT NULL,
  method_codes TEXT[] NOT NULL,
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR duration_seconds BETWEEN 1 AND 14400),
  source_app TEXT CHECK (source_app IS NULL OR source_app ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  completed_at TIMESTAMPTZ,
  response_snapshot JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (client_id, person_id, idempotency_key)
);

ALTER TABLE website_reporting.external_checkin_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE website_reporting.external_checkin_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON website_reporting.external_checkin_events FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

CREATE FUNCTION website_reporting.list_active_methods()
RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object(
    'methods',
    coalesce(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'code', m.code,
            'nameZhTw', m.name_zh_tw,
            'nameEn', m.name_en,
            'standardMinutes', m.standard_minutes
          )
          ORDER BY m.sort_order ASC, m.code ASC
        )
        FROM core.practice_methods m
        WHERE m.active AND m.method_type = 'leaf'
      ),
      '[]'::jsonb
    )
  );
$$;

CREATE FUNCTION website_reporting.record_learner_checkin(
  p_client_id TEXT,
  p_idempotency_key TEXT,
  p_request_hash TEXT,
  p_allow_all_operational BOOLEAN,
  p_allowed_region_ids UUID[],
  p_email TEXT,
  p_practice_date DATE,
  p_method_codes TEXT[],
  p_duration_seconds INTEGER DEFAULT NULL,
  p_source_app TEXT DEFAULT NULL,
  p_completed_at TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_email TEXT := lower(btrim(p_email));
  v_existing website_reporting.external_checkin_events%ROWTYPE;
  v_scope_regions UUID[];
  v_person_ids UUID[];
  v_person_id UUID;
  v_timezone TEXT;
  v_today DATE;
  v_practice_date DATE;
  v_assignment_id UUID;
  v_identity_id UUID;
  v_dedup_codes TEXT[];
  v_method_ids UUID[];
  v_found_count INTEGER;
  v_before_badges JSONB;
  v_checkin_id UUID;
  v_entry_kind TEXT;
  v_added_ids UUID[];
  v_methods_added TEXT[];
  v_methods_json JSONB;
  v_unlocked_raw JSONB := '[]'::jsonb;
  v_unlocked_json JSONB := '[]'::jsonb;
  v_prev_achievement_cause TEXT;
  v_total_days INTEGER := 0;
  v_current_streak INTEGER := 0;
  v_response JSONB;
BEGIN
  IF p_client_id IS NULL OR length(p_client_id) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'invalid client_id' USING ERRCODE = '22023';
  END IF;
  IF p_idempotency_key IS NULL OR p_idempotency_key !~ '^[A-Za-z0-9._:-]{8,128}$' THEN
    RAISE EXCEPTION 'invalid idempotency_key' USING ERRCODE = '22023';
  END IF;
  IF p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid request_hash' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NULL OR length(v_email) NOT BETWEEN 3 AND 254
     OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'invalid email' USING ERRCODE = '22023';
  END IF;
  IF p_duration_seconds IS NOT NULL AND p_duration_seconds NOT BETWEEN 1 AND 14400 THEN
    RAISE EXCEPTION 'invalid duration_seconds' USING ERRCODE = '22023';
  END IF;
  IF p_source_app IS NOT NULL AND p_source_app !~ '^[a-z0-9][a-z0-9._-]{0,63}$' THEN
    RAISE EXCEPTION 'invalid source_app' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE(p_allow_all_operational, FALSE)
     AND (p_allowed_region_ids IS NULL OR cardinality(p_allowed_region_ids) = 0) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(array_agg(DISTINCT code), ARRAY[]::text[]) INTO v_dedup_codes
  FROM unnest(coalesce(p_method_codes, ARRAY[]::text[])) AS t(code)
  WHERE code IS NOT NULL;
  IF cardinality(v_dedup_codes) NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'invalid method_codes' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(array_agg(r.id), ARRAY[]::uuid[]) INTO v_scope_regions
  FROM core.regions r
  WHERE r.active
    AND r.region_type = 'operational'
    AND (COALESCE(p_allow_all_operational, FALSE) OR r.id = ANY(p_allowed_region_ids));
  IF cardinality(v_scope_regions) = 0 THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(array_agg(DISTINCT p.id), ARRAY[]::uuid[]) INTO v_person_ids
  FROM identity.onboarding_applications a
  JOIN identity.people p ON p.id = a.person_id
  WHERE a.status = 'approved'
    AND a.website_email IS NOT NULL
    AND lower(btrim(a.website_email)) = v_email
    AND p.status = 'active';

  IF cardinality(v_person_ids) = 0 THEN
    RETURN jsonb_build_object('recorded', false, 'matchStatus', 'unmatched');
  END IF;
  IF cardinality(v_person_ids) > 1 THEN
    RETURN jsonb_build_object('recorded', false, 'matchStatus', 'ambiguous');
  END IF;

  v_person_id := v_person_ids[1];

  SELECT p.practice_timezone INTO v_timezone
  FROM identity.people p
  WHERE p.id = v_person_id;
  IF v_timezone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names tz WHERE tz.name = v_timezone) THEN
    v_timezone := 'Asia/Taipei';
  END IF;
  v_today := (clock_timestamp() AT TIME ZONE v_timezone)::date;

  SELECT assignment.id INTO v_assignment_id
  FROM core.person_region_assignments assignment
  WHERE assignment.person_id = v_person_id
    AND assignment.assignment_type = 'primary'
    AND assignment.valid_from <= v_today
    AND (assignment.valid_to IS NULL OR assignment.valid_to > v_today)
    AND assignment.region_id = ANY(v_scope_regions)
  ORDER BY assignment.valid_from DESC
  LIMIT 1;
  IF v_assignment_id IS NULL THEN
    RETURN jsonb_build_object('recorded', false, 'matchStatus', 'out_of_region');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'website-external-checkin:' || p_client_id || ':' || v_person_id::text || ':' || p_idempotency_key,
      0
    )
  );

  SELECT * INTO v_existing
  FROM website_reporting.external_checkin_events e
  WHERE e.client_id = p_client_id
    AND e.person_id = v_person_id
    AND e.idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.request_hash <> p_request_hash THEN
      RAISE EXCEPTION 'idempotency conflict' USING ERRCODE = '23505';
    END IF;
    RETURN v_existing.response_snapshot || jsonb_build_object('replayed', true);
  END IF;

  v_practice_date := coalesce(p_practice_date, v_today);
  IF v_practice_date <> v_today THEN
    RAISE EXCEPTION 'only today check-in allowed' USING ERRCODE = '22023';
  END IF;

  SELECT
    count(*)::integer,
    coalesce(array_agg(m.id ORDER BY m.sort_order ASC, m.code ASC), ARRAY[]::uuid[])
  INTO v_found_count, v_method_ids
  FROM core.practice_methods m
  WHERE m.active
    AND m.method_type = 'leaf'
    AND m.code = ANY(v_dedup_codes);
  IF v_found_count <> cardinality(v_dedup_codes) THEN
    RAISE EXCEPTION 'invalid practice method' USING ERRCODE = '22023';
  END IF;

  SELECT i.id INTO v_identity_id
  FROM identity.platform_identities i
  WHERE i.person_id = v_person_id
    AND i.revoked_at IS NULL
  ORDER BY i.created_at DESC, i.id DESC
  LIMIT 1;
  IF v_identity_id IS NULL THEN
    RETURN jsonb_build_object('recorded', false, 'matchStatus', 'unmatched');
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('website-checkin-person-date:' || v_person_id::text || ':' || v_today::text, 0)
  );

  v_prev_achievement_cause := current_setting('qigong.achievement_cause', TRUE);
  BEGIN
    PERFORM ops._evaluate_achievement_person(v_person_id, TRUE);
    v_before_badges := core._practice_receipt_badge_keys(v_person_id);
    PERFORM set_config('qigong.achievement_cause', coalesce(v_prev_achievement_cause, ''), TRUE);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('qigong.achievement_cause', coalesce(v_prev_achievement_cause, ''), TRUE);
    RAISE;
  END;

  INSERT INTO core.checkins (
    person_id,
    submitted_via_identity_id,
    practice_date,
    practice_timezone,
    entry_kind,
    region_assignment_id
  )
  VALUES (
    v_person_id,
    v_identity_id,
    v_today,
    v_timezone,
    'regular',
    v_assignment_id
  )
  ON CONFLICT (person_id, practice_date) DO NOTHING;

  SELECT c.id, c.entry_kind INTO v_checkin_id, v_entry_kind
  FROM core.checkins c
  WHERE c.person_id = v_person_id AND c.practice_date = v_today;

  WITH inserted AS (
    INSERT INTO core.checkin_method_selections (checkin_id, practice_method_id)
    SELECT v_checkin_id, mid
    FROM unnest(v_method_ids) AS t(mid)
    ON CONFLICT (checkin_id, practice_method_id) DO NOTHING
    RETURNING practice_method_id
  )
  SELECT coalesce(array_agg(i.practice_method_id), ARRAY[]::uuid[]) INTO v_added_ids
  FROM inserted i;

  SELECT coalesce(array_agg(m.code ORDER BY m.sort_order ASC, m.code ASC), ARRAY[]::text[])
  INTO v_methods_added
  FROM core.practice_methods m
  WHERE m.id = ANY(v_added_ids);

  IF cardinality(v_added_ids) > 0 THEN
    BEGIN
      PERFORM ops._evaluate_achievement_person(v_person_id, FALSE);
      PERFORM set_config('qigong.achievement_cause', coalesce(v_prev_achievement_cause, ''), TRUE);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('qigong.achievement_cause', coalesce(v_prev_achievement_cause, ''), TRUE);
      RAISE;
    END;
    v_unlocked_raw := coalesce(
      core._practice_receipt_new_badges(v_person_id, v_before_badges, 'zh_TW'),
      '[]'::jsonb
    );
    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object(
          'code', item->>'code',
          'title', item->>'name'
        )
      ),
      '[]'::jsonb
    )
    INTO v_unlocked_json
    FROM jsonb_array_elements(v_unlocked_raw) AS item
    WHERE jsonb_typeof(item->'code') = 'string'
      AND jsonb_typeof(item->'name') = 'string'
      AND btrim(item->>'name') <> '';
  END IF;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object('code', m.code, 'title', m.name_zh_tw)
      ORDER BY m.sort_order ASC, m.code ASC
    ),
    '[]'::jsonb
  )
  INTO v_methods_json
  FROM core.checkin_method_selections s
  JOIN core.practice_methods m ON m.id = s.practice_method_id
  WHERE s.checkin_id = v_checkin_id;

  SELECT count(DISTINCT c.practice_date)::integer INTO v_total_days
  FROM core.checkins c
  WHERE c.person_id = v_person_id
    AND c.practice_date <= v_today;

  WITH days AS (
    SELECT DISTINCT c.practice_date AS d
    FROM core.checkins c
    WHERE c.person_id = v_person_id
      AND c.practice_date <= v_today
  ),
  ranked AS (
    SELECT d, (v_today - d)::integer AS days_ago, row_number() OVER (ORDER BY d DESC)::integer AS rn
    FROM days
  )
  SELECT count(*)::integer INTO v_current_streak
  FROM ranked
  WHERE days_ago = rn - 1;

  v_response := jsonb_build_object(
    'recorded', true,
    'matchStatus', 'matched',
    'replayed', false,
    'checkin', jsonb_build_object(
      'id', v_checkin_id,
      'practiceDate', v_today,
      'entryKind', v_entry_kind,
      'timezone', v_timezone,
      'methodsAdded', to_jsonb(v_methods_added),
      'methods', v_methods_json
    ),
    'streaks', jsonb_build_object(
      'currentDays', v_current_streak,
      'totalDays', v_total_days
    ),
    'unlockedBadges', v_unlocked_json
  );

  INSERT INTO website_reporting.external_checkin_events (
    client_id,
    idempotency_key,
    request_hash,
    person_id,
    checkin_id,
    practice_date,
    method_codes,
    duration_seconds,
    source_app,
    completed_at,
    response_snapshot
  ) VALUES (
    p_client_id,
    p_idempotency_key,
    p_request_hash,
    v_person_id,
    v_checkin_id,
    v_today,
    v_dedup_codes,
    p_duration_seconds,
    p_source_app,
    p_completed_at,
    v_response
  );

  RETURN v_response;
END;
$$;

REVOKE ALL ON FUNCTION website_reporting.list_active_methods() FROM PUBLIC, qigong_worker_runtime;
REVOKE ALL ON FUNCTION website_reporting.record_learner_checkin(
  TEXT, TEXT, TEXT, BOOLEAN, UUID[], TEXT, DATE, TEXT[], INTEGER, TEXT, TIMESTAMPTZ
) FROM PUBLIC, qigong_worker_runtime;

GRANT EXECUTE ON FUNCTION website_reporting.list_active_methods() TO qigong_api_runtime;
GRANT EXECUTE ON FUNCTION website_reporting.record_learner_checkin(
  TEXT, TEXT, TEXT, BOOLEAN, UUID[], TEXT, DATE, TEXT[], INTEGER, TEXT, TIMESTAMPTZ
) TO qigong_api_runtime;
