-- 0077_website_learner_records.sql
-- Adds website_reporting.read_learner_records for POST /api/website/v1/learners/me/records.
-- Matches solely by normalized onboarding_applications.website_email (trimmed, lowercased)
-- for approved applications linked to active people within the client's allowed regions.
-- Fail-closed on unmatched, ambiguous (>1 active person), or out-of-region accounts.

CREATE FUNCTION website_reporting.read_learner_records(
  p_allow_all_operational BOOLEAN,
  p_allowed_region_ids UUID[],
  p_email TEXT,
  p_from DATE,
  p_until DATE,
  p_limit INTEGER DEFAULT 20,
  p_before_date DATE DEFAULT NULL,
  p_today DATE DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_email TEXT := lower(btrim(p_email));
  v_today DATE := COALESCE(p_today, (clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date);
  v_week_start DATE := date_trunc('week', v_today)::date;
  v_week_end DATE := v_week_start + 6;
  v_year INTEGER := extract(year FROM v_today)::int;
  v_year_start DATE := make_date(v_year, 1, 1);
  v_year_end DATE := make_date(v_year + 1, 1, 1);
  v_scope_regions UUID[];
  v_person_ids UUID[];
  v_person_id UUID;
  v_in_region BOOLEAN := FALSE;
  v_today_json JSONB;
  v_week_json JSONB;
  v_streaks_json JSONB;
  v_cumulative_json JSONB;
  v_frequent_methods_json JSONB;
  v_achievements_json JSONB;
  v_achievements_total INTEGER := 0;
  v_annual_review_json JSONB;
  v_summary_json JSONB;
  v_records_json JSONB;
  v_has_more BOOLEAN := FALSE;
  v_next_before_date DATE;
BEGIN
  IF v_email IS NULL OR length(v_email) NOT BETWEEN 3 AND 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'invalid email' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL OR p_until IS NULL OR p_until <= p_from OR (p_until - p_from) > 366 THEN
    RAISE EXCEPTION 'invalid date range' USING ERRCODE = '22023';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invalid limit' USING ERRCODE = '22023';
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

  SELECT coalesce(array_agg(DISTINCT p.id), ARRAY[]::uuid[]) INTO v_person_ids
  FROM identity.onboarding_applications a
  JOIN identity.people p ON p.id = a.person_id
  WHERE a.status = 'approved'
    AND a.website_email IS NOT NULL
    AND lower(btrim(a.website_email)) = v_email
    AND p.status = 'active';

  IF cardinality(v_person_ids) = 0 THEN
    RETURN jsonb_build_object('matched', false, 'matchStatus', 'unmatched');
  END IF;
  IF cardinality(v_person_ids) > 1 THEN
    RETURN jsonb_build_object('matched', false, 'matchStatus', 'ambiguous');
  END IF;

  v_person_id := v_person_ids[1];

  SELECT EXISTS (
    SELECT 1
    FROM core.person_region_assignments assignment
    WHERE assignment.person_id = v_person_id
      AND assignment.assignment_type = 'primary'
      AND assignment.valid_from <= CURRENT_DATE
      AND (assignment.valid_to IS NULL OR assignment.valid_to > CURRENT_DATE)
      AND assignment.region_id = ANY(v_scope_regions)
  ) INTO v_in_region;

  IF NOT v_in_region THEN
    RETURN jsonb_build_object('matched', false, 'matchStatus', 'out_of_region');
  END IF;

  -- Materialize per-checkin expanded leaf methods once for this person.
  WITH person_checkins AS (
    SELECT c.id, c.practice_date
    FROM core.checkins c
    JOIN identity.platform_identities i ON i.id = c.submitted_via_identity_id
    WHERE c.person_id = v_person_id
  ),
  checkin_leaves AS (
    SELECT DISTINCT
      pc.id AS checkin_id,
      pc.practice_date,
      leaf.id AS method_id,
      leaf.code,
      leaf.name_zh_tw AS title,
      leaf.sort_order,
      coalesce(leaf.standard_minutes, 0)::integer AS standard_minutes
    FROM person_checkins pc
    JOIN core.checkin_method_selections s ON s.checkin_id = pc.id
    JOIN core.practice_methods sel ON sel.id = s.practice_method_id
    JOIN core.practice_methods leaf
      ON leaf.method_type = 'leaf'
     AND (sel.id = leaf.id OR (sel.method_type = 'group' AND leaf.parent_id = sel.id))
  ),
  checkin_totals AS (
    SELECT
      pc.id AS checkin_id,
      pc.practice_date,
      coalesce(sum(cl.standard_minutes), 0)::integer AS minutes,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'code', cl.code,
            'title', cl.title,
            'minutes', cl.standard_minutes
          )
          ORDER BY cl.sort_order ASC, cl.code ASC
        ) FILTER (WHERE cl.method_id IS NOT NULL),
        '[]'::jsonb
      ) AS methods
    FROM person_checkins pc
    LEFT JOIN checkin_leaves cl ON cl.checkin_id = pc.id
    GROUP BY pc.id, pc.practice_date
  ),
  -- Streaks (same consecutive-day run algorithm as admin leaderboard).
  streak_dates AS (
    SELECT
      practice_date,
      practice_date - row_number() OVER (ORDER BY practice_date)::integer AS run
    FROM person_checkins
  ),
  streak_runs AS (
    SELECT count(*)::integer AS length, max(practice_date) AS last_date
    FROM streak_dates
    GROUP BY run
  ),
  -- Week days (Mon-Sun, Asia/Taipei).
  week_calendar AS (
    SELECT gs::date AS day_date
    FROM generate_series(v_week_start::timestamp, v_week_end::timestamp, INTERVAL '1 day') AS gs
  ),
  week_days AS (
    SELECT
      wc.day_date,
      (ct.checkin_id IS NOT NULL) AS checked_in,
      coalesce(ct.minutes, 0)::integer AS minutes
    FROM week_calendar wc
    LEFT JOIN checkin_totals ct ON ct.practice_date = wc.day_date
    ORDER BY wc.day_date ASC
  ),
  -- Frequent methods (all-time).
  frequent_methods AS (
    SELECT
      code,
      title,
      count(DISTINCT practice_date)::integer AS days,
      coalesce(sum(standard_minutes), 0)::integer AS minutes,
      min(sort_order) AS sort_order
    FROM checkin_leaves
    GROUP BY code, title
    ORDER BY days DESC, minutes DESC, sort_order ASC, code ASC
    LIMIT 200
  ),
  -- Annual review methods (current year).
  annual_methods AS (
    SELECT
      code,
      title,
      count(DISTINCT practice_date)::integer AS days,
      coalesce(sum(standard_minutes), 0)::integer AS minutes,
      min(sort_order) AS sort_order
    FROM checkin_leaves
    WHERE practice_date >= v_year_start AND practice_date < v_year_end
    GROUP BY code, title
    ORDER BY days DESC, minutes DESC, sort_order ASC, code ASC
    LIMIT 200
  ),
  -- Paginated period records.
  period_records AS (
    SELECT practice_date, minutes, methods
    FROM checkin_totals
    WHERE practice_date >= p_from
      AND practice_date < p_until
      AND (p_before_date IS NULL OR practice_date < p_before_date)
    ORDER BY practice_date DESC
    LIMIT p_limit + 1
  ),
  paged_records AS (
    SELECT practice_date, minutes, methods
    FROM period_records
    ORDER BY practice_date DESC
    LIMIT p_limit
  )
  SELECT
    -- today
    coalesce(
      (
        SELECT jsonb_build_object(
          'date', v_today::text,
          'checkedIn', true,
          'checkinCount', 1,
          'minutes', ct.minutes,
          'methods', ct.methods
        )
        FROM checkin_totals ct
        WHERE ct.practice_date = v_today
      ),
      jsonb_build_object(
        'date', v_today::text,
        'checkedIn', false,
        'checkinCount', 0,
        'minutes', 0,
        'methods', '[]'::jsonb
      )
    ),
    -- week
    jsonb_build_object(
      'start', v_week_start::text,
      'end', v_week_end::text,
      'checkinDays', coalesce((SELECT count(*) FILTER (WHERE checked_in)::integer FROM week_days), 0),
      'minutes', coalesce((SELECT sum(minutes)::integer FROM week_days), 0),
      'days', coalesce(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'date', wd.day_date::text,
              'checkedIn', wd.checked_in,
              'minutes', wd.minutes
            )
            ORDER BY wd.day_date ASC
          )
          FROM week_days wd
        ),
        '[]'::jsonb
      )
    ),
    -- streaks
    jsonb_build_object(
      'currentStreak', coalesce((SELECT max(length) FROM streak_runs WHERE last_date >= v_today - 1), 0),
      'maxStreak', coalesce((SELECT max(length) FROM streak_runs), 0)
    ),
    -- cumulative
    jsonb_build_object(
      'checkinCount', coalesce((SELECT count(*)::integer FROM checkin_totals), 0),
      'checkinDays', coalesce((SELECT count(DISTINCT practice_date)::integer FROM checkin_totals), 0),
      'minutes', coalesce((SELECT sum(minutes)::integer FROM checkin_totals), 0),
      'firstCheckinDate', (SELECT min(practice_date)::text FROM checkin_totals),
      'lastCheckinDate', (SELECT max(practice_date)::text FROM checkin_totals)
    ),
    -- frequentMethods
    coalesce(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'code', fm.code,
            'title', fm.title,
            'days', fm.days,
            'minutes', fm.minutes
          )
          ORDER BY fm.days DESC, fm.minutes DESC, fm.sort_order ASC, fm.code ASC
        )
        FROM frequent_methods fm
      ),
      '[]'::jsonb
    ),
    -- annualReview
    jsonb_build_object(
      'year', v_year,
      'checkinDays', coalesce(
        (SELECT count(DISTINCT practice_date)::integer FROM checkin_totals WHERE practice_date >= v_year_start AND practice_date < v_year_end),
        0
      ),
      'minutes', coalesce(
        (SELECT sum(minutes)::integer FROM checkin_totals WHERE practice_date >= v_year_start AND practice_date < v_year_end),
        0
      ),
      'methods', coalesce(
        (
          SELECT jsonb_agg(
            jsonb_build_object(
              'code', am.code,
              'title', am.title,
              'days', am.days,
              'minutes', am.minutes
            )
            ORDER BY am.days DESC, am.minutes DESC, am.sort_order ASC, am.code ASC
          )
          FROM annual_methods am
        ),
        '[]'::jsonb
      )
    ),
    -- period summary
    jsonb_build_object(
      'checkinCount', coalesce(
        (SELECT count(*)::integer FROM checkin_totals WHERE practice_date >= p_from AND practice_date < p_until),
        0
      ),
      'checkinDays', coalesce(
        (SELECT count(DISTINCT practice_date)::integer FROM checkin_totals WHERE practice_date >= p_from AND practice_date < p_until),
        0
      ),
      'minutes', coalesce(
        (SELECT sum(minutes)::integer FROM checkin_totals WHERE practice_date >= p_from AND practice_date < p_until),
        0
      )
    ),
    -- period records
    coalesce(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'date', pr.practice_date::text,
            'checkinCount', 1,
            'minutes', pr.minutes,
            'methods', pr.methods
          )
          ORDER BY pr.practice_date DESC
        )
        FROM paged_records pr
      ),
      '[]'::jsonb
    ),
    -- pagination
    ((SELECT count(*) FROM period_records) > p_limit),
    (SELECT min(practice_date) FROM paged_records)
  INTO
    v_today_json,
    v_week_json,
    v_streaks_json,
    v_cumulative_json,
    v_frequent_methods_json,
    v_annual_review_json,
    v_summary_json,
    v_records_json,
    v_has_more,
    v_next_before_date;

  -- Earned achievements (all-time, active non-revoked, max 50).
  SELECT count(*)::integer INTO v_achievements_total
  FROM core.person_practice_badges b
  WHERE b.person_id = v_person_id
    AND b.revoked_at IS NULL;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'code', sub.badge_code,
        'version', sub.rule_version,
        'title', sub.title,
        'period', sub.period,
        'earnedAt', sub.earned_at
      )
      ORDER BY sub.earned_at DESC, sub.badge_code ASC, sub.rule_version DESC
    ),
    '[]'::jsonb
  ) INTO v_achievements_json
  FROM (
    SELECT
      b.badge_code,
      b.rule_version,
      coalesce(v.snapshot->'definition'->>'name_zh_tw', d.name_zh_tw) AS title,
      b.period,
      b.earned_at
    FROM core.person_practice_badges b
    JOIN core.practice_badge_definitions d ON d.code = b.badge_code
    LEFT JOIN core.achievement_rule_versions v
      ON v.badge_code = b.badge_code AND v.rule_version = b.rule_version
    WHERE b.person_id = v_person_id
      AND b.revoked_at IS NULL
    ORDER BY b.earned_at DESC, b.badge_code ASC, b.rule_version DESC
    LIMIT 50
  ) sub;

  RETURN jsonb_build_object(
    'matched', true,
    'matchStatus', 'matched',
    'today', v_today_json,
    'week', v_week_json,
    'streaks', v_streaks_json,
    'cumulative', v_cumulative_json,
    'frequentMethods', v_frequent_methods_json,
    'achievements', v_achievements_json,
    'achievementsTruncated', (v_achievements_total > 50),
    'annualReview', v_annual_review_json,
    'summary', v_summary_json,
    'records', v_records_json,
    'hasMore', v_has_more,
    'nextBeforeDate', CASE WHEN v_has_more THEN v_next_before_date::text ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION website_reporting.read_learner_records(BOOLEAN, UUID[], TEXT, DATE, DATE, INTEGER, DATE, DATE)
FROM PUBLIC, qigong_worker_runtime;

GRANT EXECUTE ON FUNCTION website_reporting.read_learner_records(BOOLEAN, UUID[], TEXT, DATE, DATE, INTEGER, DATE, DATE)
TO qigong_api_runtime;
