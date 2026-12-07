-- 0073_practice_minutes_stats.sql
-- Integrates PR #34 fixed practice minutes per leaf method into the website_reporting architecture.
-- Minutes are derived at read time (group expands to leaf children, each leaf counted once per
-- check-in day) with zero check-in write-path changes. Enforces region scope and k-learner
-- small-sample / complementary suppression; leaderboard top-20 stays deferred to Phase B.

ALTER TABLE core.practice_methods
  ADD COLUMN standard_minutes SMALLINT
  CHECK (standard_minutes IS NULL OR standard_minutes BETWEEN 1 AND 240);

COMMENT ON COLUMN core.practice_methods.standard_minutes IS
  'Fixed minutes credited once per checked-in day for this leaf method (length of its guided music). NULL = not configured yet.';

-- Lengths of the guided music, rounded to whole minutes (confirmed by the teacher 2026-12-07).
-- sanwo intentionally stays NULL (not credited).
UPDATE core.practice_methods m
SET standard_minutes = v.minutes
FROM (
  VALUES
    ('dayan_chu', 11),
    ('dayan_gao', 7),
    ('huichun_chu', 18),
    ('huichun_zhong', 18),
    ('zhengyang_morning', 11),
    ('zhengyang_night', 12),
    ('wuqinxi_xiong', 4),
    ('wuqinxi_he', 4),
    ('wuqinxi_yuan', 4),
    ('wuqinxi_hu', 4),
    ('wuqinxi_lu', 5),
    ('guishou_fengxiang_guishuo', 8),
    ('guishou_bagua', 5),
    ('guishou_qiankun', 6),
    ('jinggong_zhoutian', 12),
    ('jinggong_songjing', 4),
    ('jinggong_qixing', 15),
    ('huanghai', 13),
    ('liuyin', 16),
    ('lotus', 11),
    ('heqi', 11)
) AS v(code, minutes)
WHERE m.code = v.code;

CREATE FUNCTION website_reporting.read_minutes_summary(
  p_allow_all_operational BOOLEAN,
  p_allowed_region_ids UUID[],
  p_region_id UUID,
  p_today DATE DEFAULT NULL,
  p_min_learners INTEGER DEFAULT 5
) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_today DATE := COALESCE(p_today, (clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date);
  v_week_start DATE := date_trunc('week', v_today)::date;
  v_year_start DATE := make_date(extract(year FROM v_today)::int, 1, 1);
  v_scope_regions UUID[];
  v_multi_region BOOLEAN;
  v_week_checkins INTEGER;
  v_week_learners INTEGER;
  v_week_minutes INTEGER;
  v_week_single_small BOOLEAN := FALSE;
  v_year_checkins INTEGER;
  v_year_learners INTEGER;
  v_year_minutes INTEGER;
  v_year_single_small BOOLEAN := FALSE;
  v_week_totals JSONB;
  v_year_totals JSONB;
  v_methods JSONB;
BEGIN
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
  days AS (
    SELECT
      c.id,
      c.person_id,
      c.practice_date,
      e.region_id,
      coalesce(
        (
          SELECT sum(leaf.standard_minutes)
          FROM core.practice_methods leaf
          WHERE leaf.method_type = 'leaf'
            AND EXISTS (
              SELECT 1
              FROM core.checkin_method_selections s
              JOIN core.practice_methods sel ON sel.id = s.practice_method_id
              WHERE s.checkin_id = c.id
                AND (sel.id = leaf.id OR (sel.method_type = 'group' AND leaf.parent_id = sel.id))
            )
        ),
        0
      )::integer AS minutes
    FROM core.checkins c
    JOIN eligible e ON e.id = c.person_id
    JOIN identity.platform_identities i ON i.id = c.submitted_via_identity_id
    WHERE c.practice_date BETWEEN least(v_week_start, v_year_start) AND v_today
  ),
  week_rows AS (
    SELECT * FROM days WHERE practice_date >= v_week_start
  ),
  year_rows AS (
    SELECT * FROM days WHERE practice_date >= v_year_start
  ),
  week_regions AS (
    SELECT region_id, count(DISTINCT person_id)::integer AS learners
    FROM week_rows
    GROUP BY region_id
  ),
  year_regions AS (
    SELECT region_id, count(DISTINCT person_id)::integer AS learners
    FROM year_rows
    GROUP BY region_id
  )
  SELECT
    coalesce((SELECT count(*)::integer FROM week_rows), 0),
    coalesce((SELECT count(DISTINCT person_id)::integer FROM week_rows), 0),
    coalesce((SELECT sum(minutes)::integer FROM week_rows), 0),
    (
      v_multi_region
      AND (SELECT count(*) FROM week_regions WHERE learners > 0 AND learners < p_min_learners) = 1
    ),
    coalesce((SELECT count(*)::integer FROM year_rows), 0),
    coalesce((SELECT count(DISTINCT person_id)::integer FROM year_rows), 0),
    coalesce((SELECT sum(minutes)::integer FROM year_rows), 0),
    (
      v_multi_region
      AND (SELECT count(*) FROM year_regions WHERE learners > 0 AND learners < p_min_learners) = 1
    )
  INTO
    v_week_checkins,
    v_week_learners,
    v_week_minutes,
    v_week_single_small,
    v_year_checkins,
    v_year_learners,
    v_year_minutes,
    v_year_single_small;

  v_week_totals := CASE
    WHEN (v_week_learners > 0 AND v_week_learners < p_min_learners) OR v_week_single_small THEN
      jsonb_build_object('status', 'suppressed')
    ELSE
      jsonb_build_object(
        'status', 'available',
        'checkinCount', v_week_checkins,
        'learnerCount', v_week_learners,
        'minutes', v_week_minutes
      )
  END;

  v_year_totals := CASE
    WHEN (v_year_learners > 0 AND v_year_learners < p_min_learners) OR v_year_single_small THEN
      jsonb_build_object('status', 'suppressed')
    ELSE
      jsonb_build_object(
        'status', 'available',
        'checkinCount', v_year_checkins,
        'learnerCount', v_year_learners,
        'minutes', v_year_minutes
      )
  END;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'code', m.code,
        'title', m.name_zh_tw,
        'standardMinutes', m.standard_minutes
      )
      ORDER BY m.sort_order ASC, m.code ASC
    ),
    '[]'::jsonb
  ) INTO v_methods
  FROM core.practice_methods m
  WHERE m.method_type = 'leaf' AND m.active;

  RETURN jsonb_build_object(
    'asOfDate', v_today::text,
    'week', jsonb_build_object(
      'start', v_week_start::text,
      'end', (v_week_start + 6)::text,
      'totals', v_week_totals
    ),
    'year', jsonb_build_object(
      'year', extract(year FROM v_today)::int,
      'totals', v_year_totals
    ),
    'methods', v_methods
  );
END;
$$;

REVOKE ALL ON FUNCTION website_reporting.read_minutes_summary(BOOLEAN, UUID[], UUID, DATE, INTEGER)
FROM PUBLIC, qigong_worker_runtime;

GRANT EXECUTE ON FUNCTION website_reporting.read_minutes_summary(BOOLEAN, UUID[], UUID, DATE, INTEGER)
TO qigong_api_runtime;
