-- 0084_admin_mcp_phase2_tags_venues.sql
-- Phase 2C controlled writes for Admin MCP:
--   1. Quick Feeling Tags: admin.mcp_read_feeling_tags() + admin.mcp_op_commit_feeling_tags(...)
--      reusing core.practice_feeling_tag_state.version and 0036 admin.save_feeling_tags(...) rules.
--   2. Practice Venues: admin.mcp_read_venue(venue_id) + admin.mcp_op_commit_venue(...)
--      reusing core.practice_fields.version, 0051 validation trigger, and 0053 core.guard_venue_management()
--      without altering any 0053 role or RLS policy.

-- 1. Restricted read helper for Quick Feeling Tags catalog (with optimistic version)
CREATE FUNCTION admin.mcp_read_feeling_tags() RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_version INTEGER;
  v_tags JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT version INTO v_version
  FROM core.practice_feeling_tag_state
  LIMIT 1;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', t.id,
        'nameZhTw', t.name_zh_tw,
        'nameEn', t.name_en,
        'nameZhCn', t.name_zh_cn,
        'sortOrder', t.sort_order,
        'active', t.active
      )
      ORDER BY t.sort_order, t.id
    ),
    '[]'::jsonb
  ) INTO v_tags
  FROM core.practice_feeling_tags t;

  RETURN jsonb_build_object(
    'version', coalesce(v_version, 1),
    'tags', v_tags
  );
END;
$$;

-- 2. Restricted read helper for a single Practice Venue (full config + version + attendance freeze flag)
CREATE FUNCTION admin.mcp_read_venue(p_venue_id UUID) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_venue_id IS NULL THEN
    RAISE EXCEPTION 'invalid_venue_query' USING ERRCODE = '22023';
  END IF;

  SELECT jsonb_build_object(
    'venueId', f.id,
    'regionId', f.region_id,
    'regionCode', r.code,
    'code', f.code,
    'nameZhTw', f.name_zh_tw,
    'nameEn', f.name_en,
    'address', f.address,
    'latitude', f.latitude::double precision,
    'longitude', f.longitude::double precision,
    'radiusMeters', f.radius_meters,
    'timezone', f.timezone,
    'activeTimeRules', f.active_time_rules,
    'isActive', f.is_active,
    'version', f.version,
    'hasAttendance', EXISTS (SELECT 1 FROM core.field_attendance a WHERE a.field_id = f.id),
    'createdAt', f.created_at,
    'updatedAt', f.updated_at
  ) INTO v_result
  FROM core.practice_fields f
  JOIN core.regions r ON r.id = f.region_id
  WHERE f.id = p_venue_id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_result;
END;
$$;

-- 3. Atomic commit for approved Phase 2C feeling_tags_save operation
CREATE FUNCTION admin.mcp_op_commit_feeling_tags(
  p_operation_id UUID,
  p_client_id TEXT,
  p_commit_key TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_request_id UUID;
  v_op admin.mcp_operations%ROWTYPE;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_current_version INTEGER;
  v_saved JSONB;
  v_next_version INTEGER;
  v_tag_count INTEGER;
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  v_principal := admin.request_principal_id();
  v_request_id := admin.request_id();
  IF v_principal IS NULL OR v_request_id IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_operation_id IS NULL
    OR p_client_id IS NULL OR length(p_client_id) NOT BETWEEN 1 AND 200
    OR p_commit_key IS NULL OR length(btrim(p_commit_key)) NOT BETWEEN 1 AND 128 OR p_commit_key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid_commit_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_op
  FROM admin.mcp_operations
  WHERE id = p_operation_id
    AND principal_id = v_principal
    AND client_id = p_client_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_op.operation_type <> 'feeling_tags_save' THEN
    RAISE EXCEPTION 'unsupported_operation_type' USING ERRCODE = '22023';
  END IF;

  IF v_op.status = 'succeeded' THEN
    IF v_op.commit_idempotency_key IS NOT NULL AND v_op.commit_idempotency_key <> p_commit_key THEN
      RAISE EXCEPTION 'idempotency_conflict' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object('status', 'succeeded', 'operation', admin._mcp_op_json(v_op));
  END IF;

  IF v_op.status = 'pending_approval' THEN
    IF v_op.expires_at <= v_now THEN
      UPDATE admin.mcp_operations
      SET status = 'expired', error_code = 'proposal_expired', updated_at = v_now
      WHERE id = v_op.id
      RETURNING * INTO v_op;
      RETURN jsonb_build_object('status', 'expired', 'errorCode', 'proposal_expired', 'operation', admin._mcp_op_json(v_op));
    END IF;
    RETURN jsonb_build_object('status', 'pending_approval', 'errorCode', 'approval_required', 'operation', admin._mcp_op_json(v_op));
  END IF;

  IF v_op.status = 'stale' THEN
    RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
  END IF;

  IF v_op.status = 'expired' OR (v_op.status = 'approved' AND v_op.approval_expires_at <= v_now) THEN
    UPDATE admin.mcp_operations
    SET status = 'expired', error_code = 'proposal_expired', updated_at = v_now
    WHERE id = v_op.id
    RETURNING * INTO v_op;
    RETURN jsonb_build_object('status', 'expired', 'errorCode', 'proposal_expired', 'operation', admin._mcp_op_json(v_op));
  END IF;

  IF v_op.status <> 'approved' THEN
    RETURN jsonb_build_object('status', v_op.status, 'errorCode', 'approval_required', 'operation', admin._mcp_op_json(v_op));
  END IF;

  PERFORM pg_advisory_xact_lock(1919, 1);

  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT version INTO v_current_version
  FROM core.practice_feeling_tag_state
  FOR UPDATE;

  IF v_current_version IS DISTINCT FROM v_op.expected_revision THEN
    UPDATE admin.mcp_operations
    SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
    WHERE id = v_op.id
    RETURNING * INTO v_op;
    RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
  END IF;

  BEGIN
    v_saved := admin.save_feeling_tags(v_op.expected_revision, v_op.payload->'tags');
  EXCEPTION
    WHEN raise_exception THEN
      RAISE EXCEPTION 'invalid_feeling_tags_payload' USING ERRCODE = '22023';
  END;

  v_next_version := (v_saved->>'version')::integer;
  v_tag_count := jsonb_array_length(coalesce(v_saved->'tags', '[]'::jsonb));
  v_result := jsonb_build_object(
    'version', v_next_version,
    'tagCount', v_tag_count
  );

  UPDATE admin.mcp_operations
  SET status = 'succeeded',
      commit_idempotency_key = p_commit_key,
      executed_at = v_now,
      result = v_result,
      error_code = NULL,
      updated_at = v_now
  WHERE id = v_op.id
  RETURNING * INTO v_op;

  INSERT INTO audit.events (
    request_id,
    actor_principal_id,
    action,
    target_type,
    scope_type,
    reason,
    outcome,
    metadata
  ) VALUES (
    v_request_id,
    v_principal,
    'mcp_operation.commit.feeling_tags_save',
    'feeling_tag_catalog',
    'global',
    v_op.reason,
    'success',
    jsonb_build_object(
      'operationId', v_op.id,
      'clientId', p_client_id,
      'payloadHash', v_op.payload_hash,
      'result', v_result
    )
  );

  RETURN jsonb_build_object('status', 'succeeded', 'operation', admin._mcp_op_json(v_op));
END;
$$;

-- 4. Atomic commit for approved Phase 2C venue operations (venue_create, venue_update)
CREATE FUNCTION admin.mcp_op_commit_venue(
  p_operation_id UUID,
  p_client_id TEXT,
  p_commit_key TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_request_id UUID;
  v_op admin.mcp_operations%ROWTYPE;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_before core.practice_fields%ROWTYPE;
  v_after core.practice_fields%ROWTYPE;
  v_venue_id UUID;
  v_region_id UUID;
  v_code TEXT;
  v_name_zh_tw TEXT;
  v_name_en TEXT;
  v_address TEXT;
  v_latitude NUMERIC(10, 7);
  v_longitude NUMERIC(10, 7);
  v_radius INTEGER;
  v_timezone TEXT;
  v_rules JSONB;
  v_is_active BOOLEAN;
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  v_principal := admin.request_principal_id();
  v_request_id := admin.request_id();
  IF v_principal IS NULL OR v_request_id IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_operation_id IS NULL
    OR p_client_id IS NULL OR length(p_client_id) NOT BETWEEN 1 AND 200
    OR p_commit_key IS NULL OR length(btrim(p_commit_key)) NOT BETWEEN 1 AND 128 OR p_commit_key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'invalid_commit_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_op
  FROM admin.mcp_operations
  WHERE id = p_operation_id
    AND principal_id = v_principal
    AND client_id = p_client_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_op.operation_type NOT IN ('venue_create', 'venue_update') THEN
    RAISE EXCEPTION 'unsupported_operation_type' USING ERRCODE = '22023';
  END IF;

  IF v_op.status = 'succeeded' THEN
    IF v_op.commit_idempotency_key IS NOT NULL AND v_op.commit_idempotency_key <> p_commit_key THEN
      RAISE EXCEPTION 'idempotency_conflict' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object('status', 'succeeded', 'operation', admin._mcp_op_json(v_op));
  END IF;

  IF v_op.status = 'pending_approval' THEN
    IF v_op.expires_at <= v_now THEN
      UPDATE admin.mcp_operations
      SET status = 'expired', error_code = 'proposal_expired', updated_at = v_now
      WHERE id = v_op.id
      RETURNING * INTO v_op;
      RETURN jsonb_build_object('status', 'expired', 'errorCode', 'proposal_expired', 'operation', admin._mcp_op_json(v_op));
    END IF;
    RETURN jsonb_build_object('status', 'pending_approval', 'errorCode', 'approval_required', 'operation', admin._mcp_op_json(v_op));
  END IF;

  IF v_op.status = 'stale' THEN
    RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
  END IF;

  IF v_op.status = 'expired' OR (v_op.status = 'approved' AND v_op.approval_expires_at <= v_now) THEN
    UPDATE admin.mcp_operations
    SET status = 'expired', error_code = 'proposal_expired', updated_at = v_now
    WHERE id = v_op.id
    RETURNING * INTO v_op;
    RETURN jsonb_build_object('status', 'expired', 'errorCode', 'proposal_expired', 'operation', admin._mcp_op_json(v_op));
  END IF;

  IF v_op.status <> 'approved' THEN
    RETURN jsonb_build_object('status', v_op.status, 'errorCode', 'approval_required', 'operation', admin._mcp_op_json(v_op));
  END IF;

  CASE v_op.operation_type
    WHEN 'venue_create' THEN
      IF admin.is_super_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
      END IF;

      v_region_id := (v_op.payload->>'regionId')::uuid;
      v_code := btrim(coalesce(v_op.payload->>'code', ''));
      v_name_zh_tw := btrim(coalesce(v_op.payload->>'nameZhTw', ''));
      v_name_en := nullif(btrim(coalesce(v_op.payload->>'nameEn', '')), '');
      v_address := btrim(coalesce(v_op.payload->>'address', ''));
      v_latitude := (v_op.payload->>'latitude')::numeric(10, 7);
      v_longitude := (v_op.payload->>'longitude')::numeric(10, 7);
      v_radius := (v_op.payload->>'radiusMeters')::integer;
      v_timezone := v_op.payload->>'timezone';
      v_rules := v_op.payload->'activeTimeRules';
      v_is_active := coalesce((v_op.payload->>'isActive')::boolean, TRUE);

      IF v_region_id IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM core.regions
          WHERE id = v_region_id AND active AND region_type = 'operational'
        )
        OR (v_name_en IS NOT NULL AND (length(v_name_en) > 120 OR v_name_en ~ '[[:cntrl:]]'))
        OR length(v_address) > 500 OR v_address ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'invalid_venue_payload' USING ERRCODE = '22023';
      END IF;

      IF EXISTS (SELECT 1 FROM core.practice_fields WHERE code = v_code) THEN
        RAISE EXCEPTION 'venue_code_conflict' USING ERRCODE = '40001';
      END IF;

      INSERT INTO core.practice_fields (
        region_id, code, name_zh_tw, name_en, address,
        latitude, longitude, radius_meters, timezone, active_time_rules, is_active
      ) VALUES (
        v_region_id, v_code, v_name_zh_tw, v_name_en, v_address,
        v_latitude, v_longitude, v_radius, v_timezone, v_rules, v_is_active
      ) RETURNING * INTO v_after;

      v_venue_id := v_after.id;

      INSERT INTO audit.events (
        request_id, actor_principal_id, action, target_type, target_id,
        scope_type, scope_id, reason, outcome, metadata
      ) VALUES (
        v_request_id, v_principal, 'venue.management.create', 'practice_field', v_venue_id::text,
        'region', v_region_id, v_op.reason, 'success',
        jsonb_build_object(
          'source', 'admin_mcp',
          'operationId', v_op.id,
          'reason', v_op.reason,
          'before', NULL,
          'after', to_jsonb(v_after)
        )
      );

    WHEN 'venue_update' THEN
      v_venue_id := v_op.target_id;
      IF v_venue_id IS NULL THEN
        RAISE EXCEPTION 'invalid_venue_payload' USING ERRCODE = '22023';
      END IF;

      PERFORM pg_advisory_xact_lock(hashtextextended('venue-config:' || v_venue_id::text, 0));

      SELECT * INTO v_before
      FROM core.practice_fields
      WHERE id = v_venue_id
      FOR UPDATE;

      IF NOT FOUND OR v_before.version IS DISTINCT FROM v_op.expected_revision THEN
        UPDATE admin.mcp_operations
        SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
        WHERE id = v_op.id
        RETURNING * INTO v_op;
        RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
      END IF;

      IF admin.is_super_admin() IS NOT TRUE THEN
        RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
      END IF;

      v_region_id := CASE WHEN v_op.payload ? 'regionId' THEN (v_op.payload->>'regionId')::uuid ELSE v_before.region_id END;
      v_name_zh_tw := CASE WHEN v_op.payload ? 'nameZhTw' THEN btrim(v_op.payload->>'nameZhTw') ELSE v_before.name_zh_tw END;
      v_name_en := CASE WHEN v_op.payload ? 'nameEn' THEN nullif(btrim(coalesce(v_op.payload->>'nameEn', '')), '') ELSE v_before.name_en END;
      v_address := CASE WHEN v_op.payload ? 'address' THEN btrim(coalesce(v_op.payload->>'address', '')) ELSE v_before.address END;
      v_latitude := CASE WHEN v_op.payload ? 'latitude' THEN (v_op.payload->>'latitude')::numeric(10, 7) ELSE v_before.latitude END;
      v_longitude := CASE WHEN v_op.payload ? 'longitude' THEN (v_op.payload->>'longitude')::numeric(10, 7) ELSE v_before.longitude END;
      v_radius := CASE WHEN v_op.payload ? 'radiusMeters' THEN (v_op.payload->>'radiusMeters')::integer ELSE v_before.radius_meters END;
      v_timezone := CASE WHEN v_op.payload ? 'timezone' THEN v_op.payload->>'timezone' ELSE v_before.timezone END;
      v_rules := CASE WHEN v_op.payload ? 'activeTimeRules' THEN v_op.payload->'activeTimeRules' ELSE v_before.active_time_rules END;
      v_is_active := CASE WHEN v_op.payload ? 'isActive' THEN (v_op.payload->>'isActive')::boolean ELSE v_before.is_active END;

      IF v_region_id IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM core.regions
          WHERE id = v_region_id AND active AND region_type = 'operational'
        )
        OR (v_name_en IS NOT NULL AND (length(v_name_en) > 120 OR v_name_en ~ '[[:cntrl:]]'))
        OR length(v_address) > 500 OR v_address ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'invalid_venue_payload' USING ERRCODE = '22023';
      END IF;

      -- Attendance freeze check (mirrors 0053 core.guard_venue_management so stale status commits cleanly)
      IF (v_region_id IS DISTINCT FROM v_before.region_id OR v_timezone IS DISTINCT FROM v_before.timezone)
        AND EXISTS (SELECT 1 FROM core.field_attendance WHERE field_id = v_venue_id) THEN
        UPDATE admin.mcp_operations
        SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
        WHERE id = v_op.id
        RETURNING * INTO v_op;
        RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
      END IF;

      -- Note: code is intentionally excluded from UPDATE (immutable per 0053 venue_identity_immutable).
      UPDATE core.practice_fields
      SET region_id = v_region_id,
          name_zh_tw = v_name_zh_tw,
          name_en = v_name_en,
          address = v_address,
          latitude = v_latitude,
          longitude = v_longitude,
          radius_meters = v_radius,
          timezone = v_timezone,
          active_time_rules = v_rules,
          is_active = v_is_active,
          version = version + 1,
          updated_at = v_now
      WHERE id = v_venue_id
      RETURNING * INTO v_after;

      INSERT INTO audit.events (
        request_id, actor_principal_id, action, target_type, target_id,
        scope_type, scope_id, reason, outcome, metadata
      ) VALUES (
        v_request_id, v_principal, 'venue.management.update', 'practice_field', v_venue_id::text,
        'region', v_region_id, v_op.reason, 'success',
        jsonb_build_object(
          'source', 'admin_mcp',
          'operationId', v_op.id,
          'reason', v_op.reason,
          'before', to_jsonb(v_before),
          'after', to_jsonb(v_after)
        )
      );
  END CASE;

  v_result := jsonb_build_object(
    'venueId', v_after.id,
    'code', v_after.code,
    'regionId', v_after.region_id,
    'nameZhTw', v_after.name_zh_tw,
    'timezone', v_after.timezone,
    'isActive', v_after.is_active,
    'version', v_after.version
  );

  UPDATE admin.mcp_operations
  SET status = 'succeeded',
      commit_idempotency_key = p_commit_key,
      target_id = coalesce(target_id, v_after.id),
      executed_at = v_now,
      result = v_result,
      error_code = NULL,
      updated_at = v_now
  WHERE id = v_op.id
  RETURNING * INTO v_op;

  INSERT INTO audit.events (
    request_id,
    actor_principal_id,
    action,
    target_type,
    target_id,
    scope_type,
    scope_id,
    reason,
    outcome,
    metadata
  ) VALUES (
    v_request_id,
    v_principal,
    'mcp_operation.commit.' || v_op.operation_type,
    'practice_field',
    v_after.id::text,
    'region',
    v_after.region_id,
    v_op.reason,
    'success',
    jsonb_build_object(
      'operationId', v_op.id,
      'clientId', p_client_id,
      'payloadHash', v_op.payload_hash,
      'result', v_result
    )
  );

  RETURN jsonb_build_object('status', 'succeeded', 'operation', admin._mcp_op_json(v_op));
END;
$$;

REVOKE ALL ON FUNCTION
  admin.mcp_read_feeling_tags(),
  admin.mcp_read_venue(UUID),
  admin.mcp_op_commit_feeling_tags(UUID, TEXT, TEXT),
  admin.mcp_op_commit_venue(UUID, TEXT, TEXT)
FROM PUBLIC, qigong_worker_runtime;

GRANT EXECUTE ON FUNCTION
  admin.mcp_read_feeling_tags(),
  admin.mcp_read_venue(UUID),
  admin.mcp_op_commit_feeling_tags(UUID, TEXT, TEXT),
  admin.mcp_op_commit_venue(UUID, TEXT, TEXT)
TO qigong_api_runtime;
