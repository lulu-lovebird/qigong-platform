-- 0081_admin_mcp_phase1_read_facade.sql
-- Restricted Phase 1 read-only MCP SQL facade for the remaining eight tools:
-- dashboard_get_summary (with 0073 practice minutes), learners_search, learners_get,
-- applications_list, invites_list, attendance_search, attendance_get_summary, audit_search.
-- Enforces active global super_admin via admin.is_super_admin(), bounded keyset pagination,
-- and zero PII / secret / raw-payload projection.

CREATE FUNCTION admin.mcp_read_dashboard_summary(
  p_region_id UUID,
  p_from DATE,
  p_until DATE,
  p_timezone TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_today DATE;
  v_learner_count INTEGER;
  v_pending_app_count INTEGER;
  v_attendance_count INTEGER;
  v_practice_checkin_count INTEGER;
  v_practice_minutes_total BIGINT;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_region_id IS NULL
    OR p_from IS NULL OR p_until IS NULL OR p_until <= p_from OR p_until - p_from > 93
    OR p_timezone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = p_timezone) THEN
    RAISE EXCEPTION 'invalid dashboard selectors' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.regions WHERE id = p_region_id) THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;

  v_today := (clock_timestamp() AT TIME ZONE p_timezone)::date;

  SELECT count(*)::integer INTO v_learner_count
  FROM identity.people p
  JOIN core.person_region_assignments a
    ON a.person_id = p.id
   AND a.region_id = p_region_id
   AND a.assignment_type = 'primary'
   AND a.valid_from <= v_today
   AND (a.valid_to IS NULL OR a.valid_to > v_today)
  WHERE p.status = 'active';

  SELECT count(*)::integer INTO v_pending_app_count
  FROM identity.onboarding_applications a
  WHERE a.requested_region_id = p_region_id
    AND a.status = 'pending';

  SELECT count(*)::integer INTO v_attendance_count
  FROM core.field_attendance fa
  JOIN core.practice_fields pf ON pf.id = fa.field_id
  WHERE pf.region_id = p_region_id
    AND fa.is_test IS FALSE
    AND fa.attendance_date >= p_from
    AND fa.attendance_date < p_until;

  WITH scoped_checkins AS (
    SELECT
      c.id,
      coalesce(
        (
          SELECT sum(leaf.standard_minutes)::bigint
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
        0::bigint
      ) AS minutes
    FROM core.checkins c
    JOIN core.person_region_assignments a
      ON a.id = c.region_assignment_id
     AND a.person_id = c.person_id
    JOIN identity.people p ON p.id = c.person_id
    WHERE a.region_id = p_region_id
      AND p.status = 'active'
      AND c.practice_date >= p_from
      AND c.practice_date < p_until
  )
  SELECT
    count(*)::integer,
    coalesce(sum(minutes), 0::bigint)
  INTO v_practice_checkin_count, v_practice_minutes_total
  FROM scoped_checkins;

  RETURN jsonb_build_object(
    'regionId', p_region_id,
    'from', p_from::text,
    'until', p_until::text,
    'timezone', p_timezone,
    'basis', 'all_matching_records',
    'learnerCount', coalesce(v_learner_count, 0),
    'pendingApplicationCount', coalesce(v_pending_app_count, 0),
    'attendanceCount', coalesce(v_attendance_count, 0),
    'practiceCheckinCount', coalesce(v_practice_checkin_count, 0),
    'practiceMinutesTotal', coalesce(v_practice_minutes_total, 0)
  );
END;
$$;

CREATE FUNCTION admin.mcp_read_learners_search(
  p_region_id UUID,
  p_query TEXT,
  p_cursor_after UUID,
  p_fetch_limit INTEGER
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_escaped TEXT;
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_region_id IS NULL
    OR p_query IS NULL OR length(btrim(p_query)) NOT BETWEEN 1 AND 100 OR p_query ~ '[[:cntrl:]]'
    OR p_fetch_limit IS NULL OR p_fetch_limit NOT BETWEEN 1 AND 51 THEN
    RAISE EXCEPTION 'invalid learner search selectors' USING ERRCODE = '22023';
  END IF;

  v_escaped := replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_');

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'learnerId', row_data.id,
    'displayName', row_data.display_name,
    'regionId', row_data.region_id
  ) ORDER BY row_data.id), '[]'::jsonb) INTO v_result
  FROM (
    SELECT
      p.id,
      a.region_id,
      coalesce(
        nullif(
          left(
            btrim(
              regexp_replace(
                coalesce(nullif(btrim(p.preferred_name), ''), nullif(btrim(p.public_nickname), ''), ''),
                '[[:cntrl:]]',
                '',
                'g'
              )
            ),
            120
          ),
          ''
        ),
        'Learner'
      ) AS display_name
    FROM identity.people p
    JOIN core.person_region_assignments a
      ON a.person_id = p.id
     AND a.region_id = p_region_id
     AND a.assignment_type = 'primary'
     AND a.valid_from <= CURRENT_DATE
     AND (a.valid_to IS NULL OR a.valid_to > CURRENT_DATE)
    WHERE p.status = 'active'
      AND (
        coalesce(p.preferred_name, '') ILIKE ('%' || v_escaped || '%') ESCAPE '\'
        OR coalesce(p.public_nickname, '') ILIKE ('%' || v_escaped || '%') ESCAPE '\'
      )
      AND (p_cursor_after IS NULL OR p.id > p_cursor_after)
    ORDER BY p.id
    LIMIT p_fetch_limit
  ) row_data;

  RETURN v_result;
END;
$$;

CREATE FUNCTION admin.mcp_read_learner(
  p_learner_id UUID
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_learner_id IS NULL THEN
    RAISE EXCEPTION 'invalid learner selector' USING ERRCODE = '22023';
  END IF;

  SELECT jsonb_build_object(
    'learnerId', p.id,
    'displayName', coalesce(
      nullif(
        left(
          btrim(
            regexp_replace(
              coalesce(nullif(btrim(p.preferred_name), ''), nullif(btrim(p.public_nickname), ''), ''),
              '[[:cntrl:]]',
              '',
              'g'
            )
          ),
          120
        ),
        ''
      ),
      'Learner'
    ),
    'regionId', reg.region_id
  ) INTO v_result
  FROM identity.people p
  JOIN LATERAL (
    SELECT a.region_id
    FROM core.person_region_assignments a
    WHERE a.person_id = p.id
      AND a.assignment_type = 'primary'
    ORDER BY
      (a.valid_from <= CURRENT_DATE AND (a.valid_to IS NULL OR a.valid_to > CURRENT_DATE)) DESC,
      a.valid_from DESC
    LIMIT 1
  ) reg ON TRUE
  WHERE p.id = p_learner_id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;
  RETURN v_result;
END;
$$;

CREATE FUNCTION admin.mcp_read_applications_list(
  p_region_id UUID,
  p_cursor_after UUID,
  p_fetch_limit INTEGER
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_region_id IS NULL
    OR p_fetch_limit IS NULL OR p_fetch_limit NOT BETWEEN 1 AND 51 THEN
    RAISE EXCEPTION 'invalid application selectors' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'applicationId', row_data.id,
    'regionId', row_data.requested_region_id,
    'displayName', row_data.display_name,
    'status', row_data.status,
    'submittedAt', row_data.created_at
  ) ORDER BY row_data.id), '[]'::jsonb) INTO v_result
  FROM (
    SELECT
      a.id,
      a.requested_region_id,
      a.status,
      a.created_at,
      coalesce(
        nullif(
          left(
            btrim(
              regexp_replace(
                coalesce(nullif(btrim(a.display_name), ''), nullif(btrim(a.learner_name), ''), ''),
                '[[:cntrl:]]',
                '',
                'g'
              )
            ),
            120
          ),
          ''
        ),
        'Pending applicant'
      ) AS display_name
    FROM identity.onboarding_applications a
    WHERE a.requested_region_id = p_region_id
      AND a.status = 'pending'
      AND (p_cursor_after IS NULL OR a.id > p_cursor_after)
    ORDER BY a.id
    LIMIT p_fetch_limit
  ) row_data;

  RETURN v_result;
END;
$$;

CREATE FUNCTION admin.mcp_read_invites_list(
  p_region_id UUID,
  p_channel TEXT,
  p_status TEXT,
  p_cursor_after UUID,
  p_fetch_limit INTEGER
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_region_id IS NULL
    OR p_channel IS NULL OR p_channel NOT IN ('line', 'telegram', 'whatsapp')
    OR p_status IS NULL OR p_status NOT IN ('active', 'expired', 'revoked', 'exhausted')
    OR p_fetch_limit IS NULL OR p_fetch_limit NOT BETWEEN 1 AND 51 THEN
    RAISE EXCEPTION 'invalid invite selectors' USING ERRCODE = '22023';
  END IF;

  IF p_channel = 'line' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'inviteId', row_data.id,
      'regionId', row_data.region_id,
      'channel', 'line',
      'status', row_data.derived_status,
      'expiresAt', row_data.expires_at,
      'usedCount', row_data.uses,
      'maxUses', row_data.max_uses
    ) ORDER BY row_data.id), '[]'::jsonb) INTO v_result
    FROM (
      SELECT
        i.id,
        i.region_id,
        i.expires_at,
        i.uses,
        i.max_uses,
        CASE
          WHEN i.revoked_at IS NOT NULL THEN 'revoked'
          WHEN i.uses >= i.max_uses THEN 'exhausted'
          WHEN i.expires_at <= v_now THEN 'expired'
          ELSE 'active'
        END AS derived_status
      FROM platform.line_invites i
      WHERE i.region_id = p_region_id
        AND (p_cursor_after IS NULL OR i.id > p_cursor_after)
        AND (
          CASE
            WHEN i.revoked_at IS NOT NULL THEN 'revoked'
            WHEN i.uses >= i.max_uses THEN 'exhausted'
            WHEN i.expires_at <= v_now THEN 'expired'
            ELSE 'active'
          END
        ) = p_status
      ORDER BY i.id
      LIMIT p_fetch_limit
    ) row_data;
  ELSE
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'inviteId', row_data.id,
      'regionId', row_data.region_id,
      'channel', row_data.platform,
      'status', row_data.derived_status,
      'expiresAt', row_data.expires_at,
      'usedCount', row_data.uses,
      'maxUses', row_data.max_uses
    ) ORDER BY row_data.id), '[]'::jsonb) INTO v_result
    FROM (
      SELECT
        i.id,
        i.region_id,
        i.platform,
        i.expires_at,
        i.uses,
        i.max_uses,
        CASE
          WHEN i.revoked_at IS NOT NULL THEN 'revoked'
          WHEN i.uses >= i.max_uses THEN 'exhausted'
          WHEN i.expires_at <= v_now THEN 'expired'
          ELSE 'active'
        END AS derived_status
      FROM platform.channel_invites i
      WHERE i.region_id = p_region_id
        AND i.platform = p_channel
        AND (p_cursor_after IS NULL OR i.id > p_cursor_after)
        AND (
          CASE
            WHEN i.revoked_at IS NOT NULL THEN 'revoked'
            WHEN i.uses >= i.max_uses THEN 'exhausted'
            WHEN i.expires_at <= v_now THEN 'expired'
            ELSE 'active'
          END
        ) = p_status
      ORDER BY i.id
      LIMIT p_fetch_limit
    ) row_data;
  END IF;

  RETURN v_result;
END;
$$;

CREATE FUNCTION admin.mcp_read_attendance_search(
  p_region_id UUID,
  p_from DATE,
  p_until DATE,
  p_timezone TEXT,
  p_venue_id UUID,
  p_learner_id UUID,
  p_cursor_after UUID,
  p_fetch_limit INTEGER
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_region_id IS NULL
    OR p_from IS NULL OR p_until IS NULL OR p_until <= p_from OR p_until - p_from > 93
    OR p_timezone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = p_timezone)
    OR p_fetch_limit IS NULL OR p_fetch_limit NOT BETWEEN 1 AND 51 THEN
    RAISE EXCEPTION 'invalid attendance search selectors' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'attendanceId', row_data.id,
    'learnerId', row_data.person_id,
    'venueId', row_data.field_id,
    'regionId', row_data.region_id,
    'date', row_data.attendance_date::text,
    'method', row_data.checkin_method
  ) ORDER BY row_data.id), '[]'::jsonb) INTO v_result
  FROM (
    SELECT
      fa.id,
      fa.person_id,
      fa.field_id,
      pf.region_id,
      fa.attendance_date,
      fa.checkin_method
    FROM core.field_attendance fa
    JOIN core.practice_fields pf ON pf.id = fa.field_id
    WHERE pf.region_id = p_region_id
      AND fa.is_test IS FALSE
      AND fa.attendance_date >= p_from
      AND fa.attendance_date < p_until
      AND (p_venue_id IS NULL OR fa.field_id = p_venue_id)
      AND (p_learner_id IS NULL OR fa.person_id = p_learner_id)
      AND (p_cursor_after IS NULL OR fa.id > p_cursor_after)
    ORDER BY fa.id
    LIMIT p_fetch_limit
  ) row_data;

  RETURN v_result;
END;
$$;

CREATE FUNCTION admin.mcp_read_attendance_summary(
  p_region_id UUID,
  p_from DATE,
  p_until DATE,
  p_timezone TEXT,
  p_venue_id UUID
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_attendance_count INTEGER;
  v_learner_count INTEGER;
  v_attendance_days INTEGER;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_region_id IS NULL
    OR p_from IS NULL OR p_until IS NULL OR p_until <= p_from OR p_until - p_from > 93
    OR p_timezone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = p_timezone) THEN
    RAISE EXCEPTION 'invalid attendance summary selectors' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM core.regions WHERE id = p_region_id) THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;

  SELECT
    count(*)::integer,
    count(DISTINCT fa.person_id)::integer,
    count(DISTINCT fa.attendance_date)::integer
  INTO v_attendance_count, v_learner_count, v_attendance_days
  FROM core.field_attendance fa
  JOIN core.practice_fields pf ON pf.id = fa.field_id
  WHERE pf.region_id = p_region_id
    AND fa.is_test IS FALSE
    AND fa.attendance_date >= p_from
    AND fa.attendance_date < p_until
    AND (p_venue_id IS NULL OR fa.field_id = p_venue_id);

  RETURN jsonb_build_object(
    'regionId', p_region_id,
    'from', p_from::text,
    'until', p_until::text,
    'timezone', p_timezone,
    'basis', 'all_matching_records',
    'venueId', p_venue_id,
    'attendanceCount', coalesce(v_attendance_count, 0),
    'learnerCount', coalesce(v_learner_count, 0),
    'attendanceDays', coalesce(v_attendance_days, 0)
  );
END;
$$;

CREATE FUNCTION admin.mcp_read_audit_search(
  p_region_id UUID,
  p_from DATE,
  p_until DATE,
  p_timezone TEXT,
  p_target_id UUID,
  p_cursor_after UUID,
  p_fetch_limit INTEGER
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_region_id IS NULL
    OR p_from IS NULL OR p_until IS NULL OR p_until <= p_from OR p_until - p_from > 93
    OR p_timezone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = p_timezone)
    OR p_fetch_limit IS NULL OR p_fetch_limit NOT BETWEEN 1 AND 51 THEN
    RAISE EXCEPTION 'invalid audit search selectors' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'auditId', row_data.id,
    'targetId', row_data.target_uuid,
    'regionId', row_data.scope_id,
    'occurredAt', row_data.occurred_at,
    'action', row_data.normalized_action,
    'outcome', row_data.normalized_outcome
  ) ORDER BY row_data.id), '[]'::jsonb) INTO v_result
  FROM (
    SELECT
      e.id,
      lower(e.target_id)::uuid AS target_uuid,
      e.scope_id,
      e.occurred_at,
      CASE
        WHEN e.action ~* '(^|[._-])(delete|remove|anonymize|purge)($|[._-])' THEN 'delete'
        WHEN e.action ~* '(^|[._-])(revoke|suspend|reject|cancel|disable)($|[._-])' THEN 'revoke'
        WHEN e.action ~* '(^|[._-])(create|submit|approve|redeem|import|grant|publish|activate|add|insert)($|[._-])' THEN 'create'
        WHEN e.action ~* '(^|[._-])(read|list|get|search|view|export|summary)($|[._-])' THEN 'read'
        ELSE 'update'
      END AS normalized_action,
      CASE e.outcome
        WHEN 'success' THEN 'succeeded'
        WHEN 'denied' THEN 'denied'
        ELSE 'failed'
      END AS normalized_outcome
    FROM audit.events e
    WHERE e.scope_type = 'region'
      AND e.scope_id = p_region_id
      AND e.target_id IS NOT NULL
      AND e.target_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND (p_target_id IS NULL OR lower(e.target_id) = lower(p_target_id::text))
      AND (e.occurred_at AT TIME ZONE p_timezone)::date >= p_from
      AND (e.occurred_at AT TIME ZONE p_timezone)::date < p_until
      AND (p_cursor_after IS NULL OR e.id > p_cursor_after)
    ORDER BY e.id
    LIMIT p_fetch_limit
  ) row_data;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION
  admin.mcp_read_dashboard_summary(UUID, DATE, DATE, TEXT),
  admin.mcp_read_learners_search(UUID, TEXT, UUID, INTEGER),
  admin.mcp_read_learner(UUID),
  admin.mcp_read_applications_list(UUID, UUID, INTEGER),
  admin.mcp_read_invites_list(UUID, TEXT, TEXT, UUID, INTEGER),
  admin.mcp_read_attendance_search(UUID, DATE, DATE, TEXT, UUID, UUID, UUID, INTEGER),
  admin.mcp_read_attendance_summary(UUID, DATE, DATE, TEXT, UUID),
  admin.mcp_read_audit_search(UUID, DATE, DATE, TEXT, UUID, UUID, INTEGER)
FROM PUBLIC, qigong_worker_runtime;

GRANT EXECUTE ON FUNCTION
  admin.mcp_read_dashboard_summary(UUID, DATE, DATE, TEXT),
  admin.mcp_read_learners_search(UUID, TEXT, UUID, INTEGER),
  admin.mcp_read_learner(UUID),
  admin.mcp_read_applications_list(UUID, UUID, INTEGER),
  admin.mcp_read_invites_list(UUID, TEXT, TEXT, UUID, INTEGER),
  admin.mcp_read_attendance_search(UUID, DATE, DATE, TEXT, UUID, UUID, UUID, INTEGER),
  admin.mcp_read_attendance_summary(UUID, DATE, DATE, TEXT, UUID),
  admin.mcp_read_audit_search(UUID, DATE, DATE, TEXT, UUID, UUID, INTEGER)
TO qigong_api_runtime;
