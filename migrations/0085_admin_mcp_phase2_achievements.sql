-- 0085_admin_mcp_phase2_achievements.sql
-- Phase 2D controlled writes for Admin MCP Activities & Achievements management:
--   - Read helpers:
--       admin.mcp_read_achievement_catalog()
--       admin.mcp_read_achievement_drafts(page)
--       admin.mcp_read_achievement_draft(draft_id) -- includes publicationReview hashes & eligibility
--       admin.mcp_read_achievement_candidates(page)
--   - Atomic commit facade:
--       admin.mcp_op_commit_achievement(operation_id, client_id, commit_key)
--       supporting ONLY: achievement_save_draft, achievement_archive_draft, achievement_prepare_publication.
--   - Security boundary: final activation (activate_achievement_version) and cancellation remain
--     exclusively Web-Admin-only and are NEVER exposed to MCP.

-- 1. Restricted read helpers for achievements/activities management
CREATE FUNCTION admin.mcp_read_achievement_catalog() RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  RETURN admin.achievement_management_catalog();
END;
$$;

CREATE FUNCTION admin.mcp_read_achievement_drafts(p_page INTEGER DEFAULT 1) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_page INTEGER := coalesce(p_page, 1);
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF v_page NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'invalid_achievement_query' USING ERRCODE = '22023';
  END IF;
  RETURN admin.achievement_config_drafts(v_page);
END;
$$;

CREATE FUNCTION admin.mcp_read_achievement_draft(p_draft_id UUID) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_draft JSONB;
  v_review JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_draft_id IS NULL THEN
    RAISE EXCEPTION 'invalid_achievement_query' USING ERRCODE = '22023';
  END IF;

  BEGIN
    v_draft := admin.achievement_config_draft(p_draft_id);
    v_review := admin.achievement_publication_review(p_draft_id);
  EXCEPTION
    WHEN no_data_found THEN
      RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END;

  RETURN jsonb_build_object(
    'draft', v_draft,
    'publicationReview', v_review
  );
END;
$$;

CREATE FUNCTION admin.mcp_read_achievement_candidates(p_page INTEGER DEFAULT 1) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_page INTEGER := coalesce(p_page, 1);
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF v_page NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'invalid_achievement_query' USING ERRCODE = '22023';
  END IF;
  RETURN admin.achievement_publication_candidates(v_page);
END;
$$;

-- 2. Atomic commit for approved Phase 2D achievement operations (draft & publication candidate ONLY; NO activation)
CREATE FUNCTION admin.mcp_op_commit_achievement(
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
  v_draft_row admin.achievement_config_drafts%ROWTYPE;
  v_draft_id UUID;
  v_expected_rev INTEGER;
  v_saved JSONB;
  v_candidate JSONB;
  v_target_type TEXT;
  v_target_id UUID;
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

  IF v_op.operation_type NOT IN (
    'achievement_save_draft',
    'achievement_archive_draft',
    'achievement_prepare_publication'
  ) THEN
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

  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  CASE v_op.operation_type
    WHEN 'achievement_save_draft' THEN
      v_target_type := 'achievement_draft';
      v_draft_id := v_op.target_id;
      v_expected_rev := coalesce((v_op.payload->>'expectedRevision')::integer, 0);

      IF v_draft_id IS NOT NULL THEN
        SELECT * INTO v_draft_row
        FROM admin.achievement_config_drafts
        WHERE id = v_draft_id
        FOR UPDATE;

        IF NOT FOUND OR v_draft_row.state <> 'draft' OR v_draft_row.revision IS DISTINCT FROM v_expected_rev THEN
          UPDATE admin.mcp_operations
          SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
          WHERE id = v_op.id
          RETURNING * INTO v_op;
          RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
        END IF;
      END IF;

      BEGIN
        v_saved := admin.save_achievement_config_draft(
          v_draft_id,
          v_expected_rev,
          v_op.payload->>'subject',
          v_op.payload->>'code',
          (v_op.payload->>'year')::integer,
          v_op.payload->'config',
          v_op.reason
        );
      EXCEPTION
        WHEN serialization_failure OR object_not_in_prerequisite_state THEN
          UPDATE admin.mcp_operations
          SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
          WHERE id = v_op.id
          RETURNING * INTO v_op;
          RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
      END;

      v_target_id := (v_saved->>'id')::uuid;
      v_result := jsonb_build_object(
        'draftId', v_target_id,
        'subject', v_saved->>'subject',
        'code', v_saved->>'code',
        'year', v_saved->'year',
        'revision', (v_saved->>'revision')::integer,
        'state', v_saved->>'state',
        'baseHash', v_saved->>'baseHash'
      );

    WHEN 'achievement_archive_draft' THEN
      v_target_type := 'achievement_draft';
      v_draft_id := v_op.target_id;
      v_expected_rev := v_op.expected_revision;

      SELECT * INTO v_draft_row
      FROM admin.achievement_config_drafts
      WHERE id = v_draft_id
      FOR UPDATE;

      IF NOT FOUND OR v_draft_row.state <> 'draft' OR v_draft_row.revision IS DISTINCT FROM v_expected_rev THEN
        UPDATE admin.mcp_operations
        SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
        WHERE id = v_op.id
        RETURNING * INTO v_op;
        RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
      END IF;

      BEGIN
        v_saved := admin.archive_achievement_config_draft(
          v_draft_id,
          v_expected_rev,
          v_op.reason
        );
      EXCEPTION
        WHEN serialization_failure THEN
          UPDATE admin.mcp_operations
          SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
          WHERE id = v_op.id
          RETURNING * INTO v_op;
          RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
      END;

      v_target_id := v_draft_id;
      v_result := jsonb_build_object(
        'draftId', v_draft_id,
        'code', v_saved->>'code',
        'revision', (v_saved->>'revision')::integer,
        'state', v_saved->>'state'
      );

    WHEN 'achievement_prepare_publication' THEN
      v_target_type := 'achievement_publication_candidate';
      v_draft_id := v_op.target_id;
      v_expected_rev := v_op.expected_revision;

      SELECT * INTO v_draft_row
      FROM admin.achievement_config_drafts
      WHERE id = v_draft_id
      FOR UPDATE;

      IF NOT FOUND OR v_draft_row.state <> 'draft' OR v_draft_row.revision IS DISTINCT FROM v_expected_rev THEN
        UPDATE admin.mcp_operations
        SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
        WHERE id = v_op.id
        RETURNING * INTO v_op;
        RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
      END IF;

      BEGIN
        -- Confirmed=TRUE is supplied ONLY after human Web Admin approval.
        -- Activation remains strictly Web-Admin-only (activationEnabled=false).
        v_candidate := admin.prepare_achievement_publication(
          v_draft_id,
          v_expected_rev,
          v_op.payload->>'expectedConfigHash',
          v_op.payload->>'expectedBaseHash',
          v_op.payload->>'expectedSourceHash',
          v_op.reason,
          TRUE
        );
      EXCEPTION
        WHEN serialization_failure OR object_not_in_prerequisite_state THEN
          UPDATE admin.mcp_operations
          SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
          WHERE id = v_op.id
          RETURNING * INTO v_op;
          RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
      END;

      v_target_id := (v_candidate->>'id')::uuid;
      v_result := jsonb_build_object(
        'candidateId', v_target_id,
        'draftId', v_draft_id,
        'draftRevision', (v_candidate->>'draftRevision')::integer,
        'code', v_candidate->>'code',
        'candidateVersion', (v_candidate->>'candidateVersion')::integer,
        'snapshotHash', v_candidate->>'snapshotHash',
        'effectiveDate', v_candidate->>'effectiveDate',
        'state', v_candidate->>'state',
        'activationEnabled', FALSE,
        'activationPath', '/admin/achievement-management'
      );
  END CASE;

  UPDATE admin.mcp_operations
  SET status = 'succeeded',
      commit_idempotency_key = p_commit_key,
      target_id = coalesce(target_id, v_target_id),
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
    reason,
    outcome,
    metadata
  ) VALUES (
    v_request_id,
    v_principal,
    'mcp_operation.commit.' || v_op.operation_type,
    v_target_type,
    v_target_id::text,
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

REVOKE ALL ON FUNCTION
  admin.mcp_read_achievement_catalog(),
  admin.mcp_read_achievement_drafts(INTEGER),
  admin.mcp_read_achievement_draft(UUID),
  admin.mcp_read_achievement_candidates(INTEGER),
  admin.mcp_op_commit_achievement(UUID, TEXT, TEXT)
FROM PUBLIC, qigong_worker_runtime;

GRANT EXECUTE ON FUNCTION
  admin.mcp_read_achievement_catalog(),
  admin.mcp_read_achievement_drafts(INTEGER),
  admin.mcp_read_achievement_draft(UUID),
  admin.mcp_read_achievement_candidates(INTEGER),
  admin.mcp_op_commit_achievement(UUID, TEXT, TEXT)
TO qigong_api_runtime;
