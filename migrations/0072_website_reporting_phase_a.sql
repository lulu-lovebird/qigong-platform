-- 0072_website_reporting_phase_a.sql
-- Phase A website reporting read facade (overview + methods) and atomic JTI replay protection.
-- Isolated under website_reporting schema; grants EXECUTE only on SECURITY DEFINER functions
-- to qigong_api_runtime. Never reads learner roster, notes, email, phone, GPS, or audit.events.

CREATE SCHEMA website_reporting;
REVOKE ALL ON SCHEMA website_reporting FROM PUBLIC;
GRANT USAGE ON SCHEMA website_reporting TO qigong_api_runtime;

CREATE TABLE website_reporting.used_jti (
  client_id TEXT NOT NULL CHECK (length(client_id) BETWEEN 1 AND 128 AND client_id !~ '[[:cntrl:][:space:]]'),
  jti TEXT NOT NULL CHECK (length(jti) BETWEEN 1 AND 128 AND jti !~ '[[:cntrl:][:space:]]'),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (client_id, jti)
);

CREATE INDEX website_reporting_used_jti_expires_idx
  ON website_reporting.used_jti (expires_at);

REVOKE ALL ON website_reporting.used_jti FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

CREATE FUNCTION website_reporting.consume_jti(
  p_client_id TEXT,
  p_jti TEXT,
  p_expires_at TIMESTAMPTZ
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_client_id IS NULL OR length(p_client_id) NOT BETWEEN 1 AND 128 OR p_client_id ~ '[[:cntrl:][:space:]]' THEN
    RAISE EXCEPTION 'invalid client_id' USING ERRCODE = '22023';
  END IF;
  IF p_jti IS NULL OR length(p_jti) NOT BETWEEN 1 AND 128 OR p_jti ~ '[[:cntrl:][:space:]]' THEN
    RAISE EXCEPTION 'invalid jti' USING ERRCODE = '22023';
  END IF;
  IF p_expires_at IS NULL OR p_expires_at <= v_now OR p_expires_at > v_now + INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'invalid expires_at' USING ERRCODE = '22023';
  END IF;

  DELETE FROM website_reporting.used_jti
  WHERE expires_at <= v_now;

  INSERT INTO website_reporting.used_jti (client_id, jti, expires_at)
  VALUES (p_client_id, p_jti, p_expires_at)
  ON CONFLICT (client_id, jti) DO NOTHING;

  RETURN FOUND;
END;
$$;

CREATE FUNCTION website_reporting.read_overview(
  p_allow_all_operational BOOLEAN,
  p_allowed_region_ids UUID[],
  p_region_id UUID,
  p_from DATE,
  p_until DATE,
  p_min_learners INTEGER DEFAULT 5
) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_scope_regions UUID[];
  v_multi_region BOOLEAN;
  v_totals_checkins INTEGER;
  v_totals_learners INTEGER;
  v_totals_single_small_region BOOLEAN := FALSE;
  v_totals_suppressed BOOLEAN := FALSE;
  v_totals_json JSONB;
  v_days_json JSONB;
BEGIN
  IF p_from IS NULL OR p_until IS NULL OR p_until <= p_from OR (p_until - p_from) > 366 THEN
    RAISE EXCEPTION 'invalid date range' USING ERRCODE = '22023';
  END IF;
  IF p_min_learners IS NULL OR p_min_learners < 1 THEN
    RAISE EXCEPTION 'invalid min_learners' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE(p_allow_all_operational, FALSE)
     AND (p_allowed_region_ids IS NULL OR cardinality(p_allowed_region_ids) = 0) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(array_agg(r.id), ARRAY[]::uuid[]) INTO v_scope_regions
  FROM core.regions r
  WHERE r.active
    AND r.region_type = 'operational'
    AND (COALESCE(p_allow_all_operational, FALSE) OR r.id = ANY(p_allowed_region_ids));

  IF cardinality(v_scope_regions) = 0 THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_region_id IS NOT NULL AND NOT (p_region_id = ANY(v_scope_regions)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  v_multi_region := (p_region_id IS NULL AND cardinality(v_scope_regions) > 1);

  WITH eligible AS (
    SELECT person.id, assignment.region_id
    FROM identity.people person
    JOIN core.person_region_assignments assignment
      ON assignment.person_id = person.id
     AND assignment.assignment_type = 'primary'
     AND assignment.valid_from <= CURRENT_DATE
     AND (assignment.valid_to IS NULL OR assignment.valid_to > CURRENT_DATE)
    WHERE person.status = 'active'
      AND assignment.region_id = ANY(v_scope_regions)
      AND (p_region_id IS NULL OR assignment.region_id = p_region_id)
  ),
  practices AS (
    SELECT c.id, c.person_id, e.region_id
    FROM core.checkins c
    JOIN eligible e ON e.id = c.person_id
    JOIN identity.platform_identities i ON i.id = c.submitted_via_identity_id
    WHERE c.practice_date >= p_from AND c.practice_date < p_until
  ),
  per_region AS (
    SELECT region_id, count(DISTINCT person_id)::integer AS learners
    FROM practices
    GROUP BY region_id
  )
  SELECT
    coalesce((SELECT count(*)::integer FROM practices), 0),
    coalesce((SELECT count(DISTINCT person_id)::integer FROM practices), 0),
    (
      v_multi_region
      AND (SELECT count(*) FROM per_region WHERE learners > 0 AND learners < p_min_learners) = 1
    )
  INTO v_totals_checkins, v_totals_learners, v_totals_single_small_region;

  v_totals_suppressed := (
    (v_totals_learners > 0 AND v_totals_learners < p_min_learners)
    OR v_totals_single_small_region
  );

  v_totals_json := CASE
    WHEN v_totals_suppressed THEN jsonb_build_object('status', 'suppressed')
    ELSE jsonb_build_object(
      'status', 'available',
      'checkinCount', v_totals_checkins,
      'learnerCount', v_totals_learners
    )
  END;

  WITH eligible AS (
    SELECT person.id, assignment.region_id
    FROM identity.people person
    JOIN core.person_region_assignments assignment
      ON assignment.person_id = person.id
     AND assignment.assignment_type = 'primary'
     AND assignment.valid_from <= CURRENT_DATE
     AND (assignment.valid_to IS NULL OR assignment.valid_to > CURRENT_DATE)
    WHERE person.status = 'active'
      AND assignment.region_id = ANY(v_scope_regions)
      AND (p_region_id IS NULL OR assignment.region_id = p_region_id)
  ),
  practices AS (
    SELECT c.id, c.person_id, c.practice_date, e.region_id
    FROM core.checkins c
    JOIN eligible e ON e.id = c.person_id
    JOIN identity.platform_identities i ON i.id = c.submitted_via_identity_id
    WHERE c.practice_date >= p_from AND c.practice_date < p_until
  ),
  calendar AS (
    SELECT gs::date AS day_date
    FROM generate_series(p_from::timestamp, (p_until - 1)::timestamp, INTERVAL '1 day') AS gs
  ),
  day_region_counts AS (
    SELECT practice_date, region_id, count(DISTINCT person_id)::integer AS learners
    FROM practices
    GROUP BY practice_date, region_id
  ),
  day_stats AS (
    SELECT
      cal.day_date,
      coalesce(count(p.id)::integer, 0) AS checkin_count,
      coalesce(count(DISTINCT p.person_id)::integer, 0) AS learner_count,
      (
        v_multi_region
        AND (
          SELECT count(*)
          FROM day_region_counts drc
          WHERE drc.practice_date = cal.day_date
            AND drc.learners > 0
            AND drc.learners < p_min_learners
        ) = 1
      ) AS single_small_region
    FROM calendar cal
    LEFT JOIN practices p ON p.practice_date = cal.day_date
    GROUP BY cal.day_date
  ),
  primary_marked AS (
    SELECT
      day_date,
      checkin_count,
      learner_count,
      (
        (learner_count > 0 AND learner_count < p_min_learners)
        OR single_small_region
        OR (v_totals_suppressed AND learner_count > 0)
      ) AS is_suppressed
    FROM day_stats
  ),
  suppressed_summary AS (
    SELECT count(*) FILTER (WHERE is_suppressed)::integer AS suppressed_count
    FROM primary_marked
  ),
  complementary_target AS (
    SELECT day_date
    FROM primary_marked
    WHERE NOT is_suppressed
      AND learner_count > 0
      AND NOT v_totals_suppressed
      AND (SELECT suppressed_count FROM suppressed_summary) = 1
    ORDER BY learner_count ASC, checkin_count ASC, day_date ASC
    LIMIT 1
  )
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'date', pm.day_date::text,
        'totals', CASE
          WHEN pm.is_suppressed OR pm.day_date = (SELECT day_date FROM complementary_target) THEN
            jsonb_build_object('status', 'suppressed')
          ELSE
            jsonb_build_object(
              'status', 'available',
              'checkinCount', pm.checkin_count,
              'learnerCount', pm.learner_count
            )
        END
      )
      ORDER BY pm.day_date ASC
    ),
    '[]'::jsonb
  ) INTO v_days_json
  FROM primary_marked pm;

  RETURN jsonb_build_object(
    'totals', v_totals_json,
    'days', v_days_json
  );
END;
$$;

CREATE FUNCTION website_reporting.read_methods(
  p_allow_all_operational BOOLEAN,
  p_allowed_region_ids UUID[],
  p_region_id UUID,
  p_from DATE,
  p_until DATE,
  p_min_learners INTEGER DEFAULT 5
) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_scope_regions UUID[];
  v_multi_region BOOLEAN;
  v_items_json JSONB;
BEGIN
  IF p_from IS NULL OR p_until IS NULL OR p_until <= p_from OR (p_until - p_from) > 366 THEN
    RAISE EXCEPTION 'invalid date range' USING ERRCODE = '22023';
  END IF;
  IF p_min_learners IS NULL OR p_min_learners < 1 THEN
    RAISE EXCEPTION 'invalid min_learners' USING ERRCODE = '22023';
  END IF;
  IF NOT COALESCE(p_allow_all_operational, FALSE)
     AND (p_allowed_region_ids IS NULL OR cardinality(p_allowed_region_ids) = 0) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(array_agg(r.id), ARRAY[]::uuid[]) INTO v_scope_regions
  FROM core.regions r
  WHERE r.active
    AND r.region_type = 'operational'
    AND (COALESCE(p_allow_all_operational, FALSE) OR r.id = ANY(p_allowed_region_ids));

  IF cardinality(v_scope_regions) = 0 THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_region_id IS NOT NULL AND NOT (p_region_id = ANY(v_scope_regions)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  v_multi_region := (p_region_id IS NULL AND cardinality(v_scope_regions) > 1);

  WITH eligible AS (
    SELECT person.id, assignment.region_id
    FROM identity.people person
    JOIN core.person_region_assignments assignment
      ON assignment.person_id = person.id
     AND assignment.assignment_type = 'primary'
     AND assignment.valid_from <= CURRENT_DATE
     AND (assignment.valid_to IS NULL OR assignment.valid_to > CURRENT_DATE)
    WHERE person.status = 'active'
      AND assignment.region_id = ANY(v_scope_regions)
      AND (p_region_id IS NULL OR assignment.region_id = p_region_id)
  ),
  practices AS (
    SELECT c.id, c.person_id, e.region_id
    FROM core.checkins c
    JOIN eligible e ON e.id = c.person_id
    JOIN identity.platform_identities i ON i.id = c.submitted_via_identity_id
    WHERE c.practice_date >= p_from AND c.practice_date < p_until
  ),
  selections AS (
    SELECT s.practice_method_id, p.person_id, p.region_id
    FROM practices p
    JOIN core.checkin_method_selections s ON s.checkin_id = p.id
  ),
  method_region_counts AS (
    SELECT practice_method_id, region_id, count(DISTINCT person_id)::integer AS learners
    FROM selections
    GROUP BY practice_method_id, region_id
  ),
  method_stats AS (
    SELECT
      m.id AS method_id,
      m.code,
      m.name_zh_tw AS title,
      m.sort_order,
      count(*)::integer AS checkin_count,
      count(DISTINCT sel.person_id)::integer AS learner_count,
      (
        v_multi_region
        AND (
          SELECT count(*)
          FROM method_region_counts mrc
          WHERE mrc.practice_method_id = m.id
            AND mrc.learners > 0
            AND mrc.learners < p_min_learners
        ) = 1
      ) AS single_small_region
    FROM selections sel
    JOIN core.practice_methods m ON m.id = sel.practice_method_id
    GROUP BY m.id, m.code, m.name_zh_tw, m.sort_order
    ORDER BY count(*) DESC, m.sort_order ASC, m.code ASC
    LIMIT 200
  ),
  primary_marked AS (
    SELECT
      method_id,
      code,
      title,
      sort_order,
      checkin_count,
      learner_count,
      (
        (learner_count > 0 AND learner_count < p_min_learners)
        OR single_small_region
      ) AS is_suppressed
    FROM method_stats
  ),
  suppressed_summary AS (
    SELECT count(*) FILTER (WHERE is_suppressed)::integer AS suppressed_count
    FROM primary_marked
  ),
  complementary_target AS (
    SELECT method_id
    FROM primary_marked
    WHERE NOT is_suppressed
      AND (SELECT suppressed_count FROM suppressed_summary) = 1
    ORDER BY learner_count ASC, checkin_count ASC, sort_order DESC, code DESC
    LIMIT 1
  )
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'code', pm.code,
        'title', pm.title,
        'totals', CASE
          WHEN pm.is_suppressed OR pm.method_id = (SELECT method_id FROM complementary_target) THEN
            jsonb_build_object('status', 'suppressed')
          ELSE
            jsonb_build_object(
              'status', 'available',
              'checkinCount', pm.checkin_count,
              'learnerCount', pm.learner_count
            )
        END
      )
      ORDER BY pm.checkin_count DESC, pm.sort_order ASC, pm.code ASC
    ),
    '[]'::jsonb
  ) INTO v_items_json
  FROM primary_marked pm;

  RETURN jsonb_build_object('items', v_items_json);
END;
$$;

REVOKE ALL ON FUNCTION
  website_reporting.consume_jti(TEXT, TEXT, TIMESTAMPTZ),
  website_reporting.read_overview(BOOLEAN, UUID[], UUID, DATE, DATE, INTEGER),
  website_reporting.read_methods(BOOLEAN, UUID[], UUID, DATE, DATE, INTEGER)
FROM PUBLIC, qigong_worker_runtime;

GRANT EXECUTE ON FUNCTION
  website_reporting.consume_jti(TEXT, TEXT, TIMESTAMPTZ),
  website_reporting.read_overview(BOOLEAN, UUID[], UUID, DATE, DATE, INTEGER),
  website_reporting.read_methods(BOOLEAN, UUID[], UUID, DATE, DATE, INTEGER)
TO qigong_api_runtime;
