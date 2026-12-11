-- 0082_admin_mcp_phase2_operations.sql
-- Phase 2A controlled write engine for Admin MCP:
--   1. Optimistic concurrency revision on core.practice_guidance_campaigns
--   2. Two-step human-approved operation ledger (admin.mcp_operations) with FORCE RLS
--   3. Restricted SECURITY DEFINER SQL facade for regions_list, guidance_get_state,
--      operations prepare/get/web-list/web-decide, and atomic guidance commits.

-- 1. Add optimistic revision tracking to practice guidance campaigns
ALTER TABLE core.practice_guidance_campaigns
  ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);

CREATE FUNCTION core.bump_guidance_campaign_revision() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF (
    NEW.title IS DISTINCT FROM OLD.title
    OR NEW.start_date IS DISTINCT FROM OLD.start_date
    OR NEW.end_date IS DISTINCT FROM OLD.end_date
    OR NEW.timezone IS DISTINCT FROM OLD.timezone
    OR NEW.is_active IS DISTINCT FROM OLD.is_active
  ) AND NEW.revision = OLD.revision THEN
    NEW.revision := OLD.revision + 1;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_guidance_campaign_bump_revision
BEFORE UPDATE ON core.practice_guidance_campaigns
FOR EACH ROW EXECUTE FUNCTION core.bump_guidance_campaign_revision();

CREATE FUNCTION core.bump_guidance_campaign_revision_from_entry() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_campaign_id UUID := coalesce(NEW.campaign_id, OLD.campaign_id);
BEGIN
  IF v_campaign_id IS NOT NULL THEN
    UPDATE core.practice_guidance_campaigns
    SET revision = revision + 1,
        updated_at = clock_timestamp()
    WHERE id = v_campaign_id;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER trg_guidance_entry_bump_campaign_revision
AFTER INSERT OR UPDATE OR DELETE ON core.practice_guidance_entries
FOR EACH ROW EXECUTE FUNCTION core.bump_guidance_campaign_revision_from_entry();

-- 2. Phase 2 MCP human-in-the-loop operations table
CREATE TABLE admin.mcp_operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_type TEXT NOT NULL CHECK (operation_type IN (
    'guidance_create',
    'guidance_update',
    'guidance_import',
    'guidance_delete',
    'invite_create',
    'invite_revoke',
    'feeling_tags_save',
    'venue_create',
    'venue_update',
    'achievement_save_draft',
    'achievement_archive_draft',
    'achievement_prepare_publication'
  )),
  status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN (
    'pending_approval',
    'approved',
    'rejected',
    'cancelled',
    'expired',
    'executing',
    'stale',
    'succeeded',
    'failed',
    'outcome_unknown'
  )),
  principal_id UUID NOT NULL REFERENCES admin.principals(id),
  client_id TEXT NOT NULL CHECK (length(client_id) BETWEEN 1 AND 200 AND client_id ~ '^[A-Za-z0-9._:-]+$'),
  prepare_idempotency_key TEXT NOT NULL CHECK (length(prepare_idempotency_key) BETWEEN 1 AND 128),
  commit_idempotency_key TEXT CHECK (commit_idempotency_key IS NULL OR length(commit_idempotency_key) BETWEEN 1 AND 128),
  target_type TEXT NOT NULL CHECK (length(btrim(target_type)) BETWEEN 1 AND 64),
  target_id UUID,
  expected_revision INTEGER CHECK (expected_revision IS NULL OR expected_revision > 0),
  payload JSONB NOT NULL,
  payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  preview JSONB NOT NULL,
  reason TEXT NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500 AND reason !~ '[[:cntrl:]]'),
  expires_at TIMESTAMPTZ NOT NULL,
  approved_at TIMESTAMPTZ,
  approval_expires_at TIMESTAMPTZ,
  decided_by_principal_id UUID REFERENCES admin.principals(id),
  decided_at TIMESTAMPTZ,
  decision_note TEXT CHECK (decision_note IS NULL OR (length(btrim(decision_note)) BETWEEN 1 AND 500 AND decision_note !~ '[[:cntrl:]]')),
  executed_at TIMESTAMPTZ,
  result JSONB,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (principal_id, client_id, prepare_idempotency_key),
  CHECK (expires_at > created_at)
);

CREATE INDEX idx_mcp_operations_principal_created
  ON admin.mcp_operations (principal_id, created_at DESC);

CREATE INDEX idx_mcp_operations_status_expires
  ON admin.mcp_operations (status, expires_at);

ALTER TABLE admin.mcp_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.mcp_operations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON admin.mcp_operations FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

-- Helper: serialize an operation row to canonical MCP JSON (no secrets)
CREATE FUNCTION admin._mcp_op_json(op admin.mcp_operations) RETURNS JSONB
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object(
    'operationId', op.id,
    'operationType', op.operation_type,
    'status', op.status,
    'targetType', op.target_type,
    'targetId', op.target_id,
    'expectedRevision', op.expected_revision,
    'payloadHash', op.payload_hash,
    'preview', op.preview,
    'reason', op.reason,
    'expiresAt', op.expires_at,
    'approvedAt', op.approved_at,
    'approvalExpiresAt', op.approval_expires_at,
    'decidedAt', op.decided_at,
    'decisionNote', op.decision_note,
    'executedAt', op.executed_at,
    'result', op.result,
    'errorCode', op.error_code,
    'createdAt', op.created_at,
    'updatedAt', op.updated_at
  )
$$;

-- Helper: verify Web Admin session belongs to an active global super_admin
CREATE FUNCTION admin._mcp_web_super_admin(p_session TEXT) RETURNS UUID
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
BEGIN
  IF p_session IS NULL OR length(p_session) NOT BETWEEN 32 AND 128 THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  v_principal := admin.session_principal(p_session);
  IF v_principal IS NULL OR v_principal IS DISTINCT FROM admin.request_principal_id() THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM admin.principals p
    JOIN admin.role_grants g ON g.principal_id = p.id
    JOIN admin.roles r ON r.id = g.role_id
    WHERE p.id = v_principal
      AND p.status = 'active'
      AND r.code = 'super_admin'
      AND g.scope_type = 'global'
      AND g.valid_from <= clock_timestamp()
      AND (g.valid_to IS NULL OR g.valid_to > clock_timestamp())
  ) THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  RETURN v_principal;
END;
$$;

-- 3. Restricted read helpers for Phase 2 workflows
CREATE FUNCTION admin.mcp_read_regions() RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'regionId', r.id,
    'code', r.code,
    'nameZhTw', r.name_zh_tw,
    'nameEn', r.name_en,
    'timezone', r.default_timezone
  ) ORDER BY r.code), '[]'::jsonb) INTO v_result
  FROM core.regions r
  WHERE r.active = TRUE
    AND r.region_type = 'operational';
  RETURN v_result;
END;
$$;

CREATE FUNCTION admin.mcp_read_guidance_state(p_campaign_id UUID) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_campaign_id IS NULL THEN
    RAISE EXCEPTION 'invalid campaign' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_build_object(
    'campaignId', c.id,
    'revision', c.revision,
    'title', c.title,
    'from', c.start_date::text,
    'until', (c.end_date + 1)::text,
    'timezone', c.timezone,
    'isActive', c.is_active,
    'entryCount', (SELECT count(*)::integer FROM core.practice_guidance_entries e WHERE e.campaign_id = c.id)
  ) INTO v_result
  FROM core.practice_guidance_campaigns c
  WHERE c.id = p_campaign_id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;
  RETURN v_result;
END;
$$;

-- 4. Prepare an immutable human-approval proposal (idempotent per principal + client + key)
CREATE FUNCTION admin.mcp_op_prepare(
  p_client_id TEXT,
  p_idempotency_key TEXT,
  p_operation_type TEXT,
  p_target_type TEXT,
  p_target_id UUID,
  p_expected_revision INTEGER,
  p_payload JSONB,
  p_payload_hash TEXT,
  p_preview JSONB,
  p_reason TEXT,
  p_ttl_seconds INTEGER DEFAULT 900
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_request_id UUID;
  v_existing admin.mcp_operations%ROWTYPE;
  v_created admin.mcp_operations%ROWTYPE;
  v_ttl INTEGER := coalesce(p_ttl_seconds, 900);
  v_pending_count INTEGER;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  v_principal := admin.request_principal_id();
  v_request_id := admin.request_id();
  IF v_principal IS NULL OR v_request_id IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_client_id IS NULL OR length(p_client_id) NOT BETWEEN 1 AND 200 OR p_client_id !~ '^[A-Za-z0-9._:-]+$'
    OR p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) NOT BETWEEN 1 AND 128 OR p_idempotency_key ~ '[[:cntrl:]]'
    OR p_operation_type IS NULL
    OR p_target_type IS NULL OR length(btrim(p_target_type)) NOT BETWEEN 1 AND 64
    OR p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'
    OR p_payload_hash IS NULL OR p_payload_hash !~ '^[0-9a-f]{64}$'
    OR p_preview IS NULL OR jsonb_typeof(p_preview) <> 'object'
    OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 OR p_reason ~ '[[:cntrl:]]'
    OR v_ttl NOT BETWEEN 60 AND 1800 THEN
    RAISE EXCEPTION 'invalid_operation_proposal' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('mcp-op-prepare:' || v_principal::text || ':' || p_client_id || ':' || p_idempotency_key, 0)
  );

  SELECT * INTO v_existing
  FROM admin.mcp_operations
  WHERE principal_id = v_principal
    AND client_id = p_client_id
    AND prepare_idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.operation_type = p_operation_type
      AND v_existing.payload_hash = p_payload_hash THEN
      IF v_existing.status = 'pending_approval' AND v_existing.expires_at <= clock_timestamp() THEN
        UPDATE admin.mcp_operations
        SET status = 'expired', updated_at = clock_timestamp()
        WHERE id = v_existing.id
        RETURNING * INTO v_existing;
      ELSIF v_existing.status = 'approved' AND v_existing.approval_expires_at <= clock_timestamp() THEN
        UPDATE admin.mcp_operations
        SET status = 'expired', updated_at = clock_timestamp()
        WHERE id = v_existing.id
        RETURNING * INTO v_existing;
      END IF;
      RETURN admin._mcp_op_json(v_existing);
    END IF;
    RAISE EXCEPTION 'idempotency_conflict' USING ERRCODE = '23505';
  END IF;

  -- Expire overdue pending proposals for this principal and cap active pending backlog at 25.
  UPDATE admin.mcp_operations
  SET status = 'expired', updated_at = clock_timestamp()
  WHERE principal_id = v_principal
    AND status = 'pending_approval'
    AND expires_at <= clock_timestamp();

  SELECT count(*)::integer INTO v_pending_count
  FROM admin.mcp_operations
  WHERE principal_id = v_principal
    AND status = 'pending_approval';

  IF v_pending_count >= 25 THEN
    RAISE EXCEPTION 'pending_proposal_limit_exceeded' USING ERRCODE = '54000';
  END IF;

  INSERT INTO admin.mcp_operations (
    operation_type,
    status,
    principal_id,
    client_id,
    prepare_idempotency_key,
    target_type,
    target_id,
    expected_revision,
    payload,
    payload_hash,
    preview,
    reason,
    expires_at
  ) VALUES (
    p_operation_type,
    'pending_approval',
    v_principal,
    p_client_id,
    p_idempotency_key,
    btrim(p_target_type),
    p_target_id,
    p_expected_revision,
    p_payload,
    p_payload_hash,
    p_preview,
    btrim(p_reason),
    clock_timestamp() + make_interval(secs => v_ttl)
  ) RETURNING * INTO v_created;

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
    'mcp_operation.prepare',
    'mcp_operation',
    v_created.id::text,
    'global',
    v_created.reason,
    'success',
    jsonb_build_object(
      'operationType', v_created.operation_type,
      'clientId', p_client_id,
      'targetType', v_created.target_type,
      'targetId', v_created.target_id,
      'expectedRevision', v_created.expected_revision,
      'payloadHash', v_created.payload_hash
    )
  );

  RETURN admin._mcp_op_json(v_created);
END;
$$;

-- 5. Get operation status (strictly bound to original principal + OAuth client)
CREATE FUNCTION admin.mcp_op_get(
  p_operation_id UUID,
  p_client_id TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_op admin.mcp_operations%ROWTYPE;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  v_principal := admin.request_principal_id();
  IF v_principal IS NULL OR p_operation_id IS NULL OR p_client_id IS NULL THEN
    RAISE EXCEPTION 'invalid_operation_query' USING ERRCODE = '22023';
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

  IF v_op.status = 'pending_approval' AND v_op.expires_at <= clock_timestamp() THEN
    UPDATE admin.mcp_operations
    SET status = 'expired', updated_at = clock_timestamp()
    WHERE id = v_op.id
    RETURNING * INTO v_op;
  ELSIF v_op.status = 'approved' AND v_op.approval_expires_at <= clock_timestamp() THEN
    UPDATE admin.mcp_operations
    SET status = 'expired', updated_at = clock_timestamp()
    WHERE id = v_op.id
    RETURNING * INTO v_op;
  END IF;

  RETURN admin._mcp_op_json(v_op);
END;
$$;

-- 6. Web Admin list operations for the logged-in Super Admin
CREATE FUNCTION admin.mcp_op_list_for_web(
  p_session TEXT,
  p_status TEXT DEFAULT 'all',
  p_limit INTEGER DEFAULT 50
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_limit INTEGER := coalesce(p_limit, 50);
  v_status TEXT := coalesce(nullif(btrim(p_status), ''), 'all');
  v_items JSONB;
BEGIN
  v_principal := admin._mcp_web_super_admin(p_session);
  IF v_limit NOT BETWEEN 1 AND 100
    OR v_status NOT IN ('all', 'pending_approval', 'approved', 'rejected', 'cancelled', 'expired', 'stale', 'succeeded', 'failed') THEN
    RAISE EXCEPTION 'invalid_operation_query' USING ERRCODE = '22023';
  END IF;

  -- Lazily expire overdue rows belonging to this Super Admin.
  UPDATE admin.mcp_operations
  SET status = 'expired', updated_at = clock_timestamp()
  WHERE principal_id = v_principal
    AND (
      (status = 'pending_approval' AND expires_at <= clock_timestamp())
      OR (status = 'approved' AND approval_expires_at <= clock_timestamp())
    );

  SELECT coalesce(jsonb_agg(admin._mcp_op_json(op) ORDER BY op.created_at DESC, op.id DESC), '[]'::jsonb)
  INTO v_items
  FROM (
    SELECT *
    FROM admin.mcp_operations
    WHERE principal_id = v_principal
      AND (v_status = 'all' OR status = v_status)
    ORDER BY created_at DESC, id DESC
    LIMIT v_limit
  ) op;

  RETURN jsonb_build_object('items', v_items);
END;
$$;

-- 7. Web Admin human decision (approve / reject / cancel) — NEVER executes business mutations
CREATE FUNCTION admin.mcp_op_decide_for_web(
  p_session TEXT,
  p_operation_id UUID,
  p_decision TEXT,
  p_note TEXT DEFAULT NULL,
  p_approval_ttl_seconds INTEGER DEFAULT 900
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_request_id UUID;
  v_op admin.mcp_operations%ROWTYPE;
  v_note TEXT := nullif(btrim(coalesce(p_note, '')), '');
  v_ttl INTEGER := coalesce(p_approval_ttl_seconds, 900);
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  v_principal := admin._mcp_web_super_admin(p_session);
  v_request_id := admin.request_id();
  IF v_request_id IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_operation_id IS NULL
    OR p_decision IS NULL OR p_decision NOT IN ('approve', 'reject', 'cancel')
    OR (v_note IS NOT NULL AND (length(v_note) > 500 OR v_note ~ '[[:cntrl:]]'))
    OR v_ttl NOT BETWEEN 60 AND 1800 THEN
    RAISE EXCEPTION 'invalid_decision' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_op
  FROM admin.mcp_operations
  WHERE id = p_operation_id
    AND principal_id = v_principal
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_op.status = 'pending_approval' AND v_op.expires_at <= v_now THEN
    UPDATE admin.mcp_operations
    SET status = 'expired', updated_at = v_now
    WHERE id = v_op.id
    RETURNING * INTO v_op;
    RETURN jsonb_build_object('status', 'expired', 'errorCode', 'proposal_expired', 'operation', admin._mcp_op_json(v_op));
  END IF;

  IF v_op.status = 'approved' AND p_decision = 'cancel' THEN
    IF v_op.approval_expires_at <= v_now THEN
      UPDATE admin.mcp_operations
      SET status = 'expired', updated_at = v_now
      WHERE id = v_op.id
      RETURNING * INTO v_op;
      RETURN jsonb_build_object('status', 'expired', 'errorCode', 'proposal_expired', 'operation', admin._mcp_op_json(v_op));
    END IF;
    UPDATE admin.mcp_operations
    SET status = 'cancelled',
        decided_by_principal_id = v_principal,
        decided_at = v_now,
        decision_note = coalesce(v_note, decision_note),
        updated_at = v_now
    WHERE id = v_op.id
    RETURNING * INTO v_op;
  ELSIF v_op.status <> 'pending_approval' THEN
    RAISE EXCEPTION 'operation_not_decidable' USING ERRCODE = '40001';
  ELSIF p_decision = 'approve' THEN
    UPDATE admin.mcp_operations
    SET status = 'approved',
        approved_at = v_now,
        approval_expires_at = v_now + make_interval(secs => v_ttl),
        decided_by_principal_id = v_principal,
        decided_at = v_now,
        decision_note = v_note,
        updated_at = v_now
    WHERE id = v_op.id
    RETURNING * INTO v_op;
  ELSIF p_decision = 'reject' THEN
    UPDATE admin.mcp_operations
    SET status = 'rejected',
        decided_by_principal_id = v_principal,
        decided_at = v_now,
        decision_note = v_note,
        updated_at = v_now
    WHERE id = v_op.id
    RETURNING * INTO v_op;
  ELSE
    UPDATE admin.mcp_operations
    SET status = 'cancelled',
        decided_by_principal_id = v_principal,
        decided_at = v_now,
        decision_note = v_note,
        updated_at = v_now
    WHERE id = v_op.id
    RETURNING * INTO v_op;
  END IF;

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
    'mcp_operation.' || p_decision,
    'mcp_operation',
    v_op.id::text,
    'global',
    coalesce(v_note, v_op.reason),
    'success',
    jsonb_build_object(
      'operationType', v_op.operation_type,
      'clientId', v_op.client_id,
      'status', v_op.status,
      'payloadHash', v_op.payload_hash
    )
  );

  RETURN jsonb_build_object('status', v_op.status, 'operation', admin._mcp_op_json(v_op));
END;
$$;

-- 8. Atomic commit for approved Phase 2A guidance operations
CREATE FUNCTION admin.mcp_op_commit_guidance(
  p_operation_id UUID,
  p_client_id TEXT,
  p_commit_key TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_request_id UUID;
  v_op admin.mcp_operations%ROWTYPE;
  v_campaign core.practice_guidance_campaigns%ROWTYPE;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_campaign_id UUID;
  v_revision INTEGER;
  v_entry RECORD;
  v_inserted INTEGER := 0;
  v_updated INTEGER := 0;
  v_skipped INTEGER := 0;
  v_deleted_entries INTEGER := 0;
  v_overwrite BOOLEAN;
  v_exists BOOLEAN;
  v_start DATE;
  v_end DATE;
  v_title TEXT;
  v_timezone TEXT;
  v_active BOOLEAN;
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

  IF v_op.operation_type NOT IN ('guidance_create', 'guidance_update', 'guidance_import', 'guidance_delete') THEN
    RAISE EXCEPTION 'unsupported_operation_type' USING ERRCODE = '22023';
  END IF;

  -- Idempotent replay of already succeeded commit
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

  -- Revalidate live super_admin status after taking the row lock
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  CASE v_op.operation_type
    WHEN 'guidance_create' THEN
      v_title := btrim(v_op.payload->>'title');
      v_start := (v_op.payload->>'from')::date;
      -- Contract uses exclusive local end date `until`; core.practice_guidance_campaigns stores inclusive `end_date`.
      v_end := ((v_op.payload->>'until')::date - 1);
      v_timezone := v_op.payload->>'timezone';
      v_active := coalesce((v_op.payload->>'active')::boolean, FALSE);

      IF v_title IS NULL OR length(v_title) NOT BETWEEN 1 AND 150
        OR v_start IS NULL OR v_end IS NULL OR v_end < v_start
        OR v_timezone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_timezone) THEN
        RAISE EXCEPTION 'invalid_guidance_payload' USING ERRCODE = '22023';
      END IF;

      INSERT INTO core.practice_guidance_campaigns (title, start_date, end_date, timezone, is_active, created_by)
      VALUES (v_title, v_start, v_end, v_timezone, v_active, v_principal)
      RETURNING id, revision INTO v_campaign_id, v_revision;

      IF v_op.payload ? 'entries' AND jsonb_typeof(v_op.payload->'entries') = 'array' THEN
        FOR v_entry IN
          SELECT * FROM jsonb_to_recordset(v_op.payload->'entries') AS x(date date, title text, content text)
        LOOP
          IF v_entry.date IS NULL OR v_entry.date < v_start OR v_entry.date > v_end
            OR v_entry.content IS NULL OR char_length(btrim(v_entry.content)) NOT BETWEEN 1 AND 500 THEN
            RAISE EXCEPTION 'invalid_guidance_entry' USING ERRCODE = '22023';
          END IF;
          INSERT INTO core.practice_guidance_entries (campaign_id, guide_date, title, content)
          VALUES (v_campaign_id, v_entry.date, nullif(btrim(v_entry.title), ''), btrim(v_entry.content));
          v_inserted := v_inserted + 1;
        END LOOP;
      END IF;

      SELECT revision INTO v_revision FROM core.practice_guidance_campaigns WHERE id = v_campaign_id;
      v_result := jsonb_build_object(
        'campaignId', v_campaign_id,
        'revision', v_revision,
        'entryCount', v_inserted
      );

    WHEN 'guidance_update' THEN
      v_campaign_id := v_op.target_id;
      SELECT * INTO v_campaign
      FROM core.practice_guidance_campaigns
      WHERE id = v_campaign_id
      FOR UPDATE;

      IF NOT FOUND OR v_campaign.revision IS DISTINCT FROM v_op.expected_revision THEN
        UPDATE admin.mcp_operations
        SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
        WHERE id = v_op.id
        RETURNING * INTO v_op;
        RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
      END IF;

      v_title := CASE WHEN v_op.payload ? 'title' THEN btrim(v_op.payload->>'title') ELSE v_campaign.title END;
      v_start := CASE WHEN v_op.payload ? 'from' THEN (v_op.payload->>'from')::date ELSE v_campaign.start_date END;
      v_end := CASE WHEN v_op.payload ? 'until' THEN ((v_op.payload->>'until')::date - 1) ELSE v_campaign.end_date END;
      v_timezone := CASE WHEN v_op.payload ? 'timezone' THEN v_op.payload->>'timezone' ELSE v_campaign.timezone END;
      v_active := CASE WHEN v_op.payload ? 'active' THEN (v_op.payload->>'active')::boolean ELSE v_campaign.is_active END;

      IF v_title IS NULL OR length(v_title) NOT BETWEEN 1 AND 150
        OR v_start IS NULL OR v_end IS NULL OR v_end < v_start
        OR v_timezone IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_timezone) THEN
        RAISE EXCEPTION 'invalid_guidance_payload' USING ERRCODE = '22023';
      END IF;

      IF EXISTS (
        SELECT 1 FROM core.practice_guidance_entries
        WHERE campaign_id = v_campaign_id
          AND (guide_date < v_start OR guide_date > v_end)
      ) THEN
        RAISE EXCEPTION 'guidance_entries_outside_range' USING ERRCODE = '22023';
      END IF;

      UPDATE core.practice_guidance_campaigns
      SET title = v_title,
          start_date = v_start,
          end_date = v_end,
          timezone = v_timezone,
          is_active = v_active,
          revision = revision + 1,
          updated_at = v_now
      WHERE id = v_campaign_id
      RETURNING revision INTO v_revision;

      v_result := jsonb_build_object(
        'campaignId', v_campaign_id,
        'revision', v_revision
      );

    WHEN 'guidance_import' THEN
      v_campaign_id := v_op.target_id;
      SELECT * INTO v_campaign
      FROM core.practice_guidance_campaigns
      WHERE id = v_campaign_id
      FOR UPDATE;

      IF NOT FOUND OR v_campaign.revision IS DISTINCT FROM v_op.expected_revision THEN
        UPDATE admin.mcp_operations
        SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
        WHERE id = v_op.id
        RETURNING * INTO v_op;
        RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
      END IF;

      v_overwrite := coalesce((v_op.payload->>'overwriteExisting')::boolean, FALSE);
      FOR v_entry IN
        SELECT * FROM jsonb_to_recordset(v_op.payload->'entries') AS x(date date, title text, content text)
      LOOP
        IF v_entry.date IS NULL OR v_entry.date < v_campaign.start_date OR v_entry.date > v_campaign.end_date
          OR v_entry.content IS NULL OR char_length(btrim(v_entry.content)) NOT BETWEEN 1 AND 500 THEN
          RAISE EXCEPTION 'invalid_guidance_entry' USING ERRCODE = '22023';
        END IF;
        SELECT EXISTS (
          SELECT 1 FROM core.practice_guidance_entries
          WHERE campaign_id = v_campaign_id AND guide_date = v_entry.date
        ) INTO v_exists;

        IF v_exists THEN
          IF v_overwrite THEN
            UPDATE core.practice_guidance_entries
            SET title = nullif(btrim(v_entry.title), ''),
                content = btrim(v_entry.content),
                updated_at = v_now
            WHERE campaign_id = v_campaign_id AND guide_date = v_entry.date;
            v_updated := v_updated + 1;
          ELSE
            v_skipped := v_skipped + 1;
          END IF;
        ELSE
          INSERT INTO core.practice_guidance_entries (campaign_id, guide_date, title, content)
          VALUES (v_campaign_id, v_entry.date, nullif(btrim(v_entry.title), ''), btrim(v_entry.content));
          v_inserted := v_inserted + 1;
        END IF;
      END LOOP;

      SELECT revision INTO v_revision FROM core.practice_guidance_campaigns WHERE id = v_campaign_id;
      v_result := jsonb_build_object(
        'campaignId', v_campaign_id,
        'revision', v_revision,
        'insertedCount', v_inserted,
        'updatedCount', v_updated,
        'skippedCount', v_skipped
      );

    WHEN 'guidance_delete' THEN
      v_campaign_id := v_op.target_id;
      SELECT * INTO v_campaign
      FROM core.practice_guidance_campaigns
      WHERE id = v_campaign_id
      FOR UPDATE;

      IF NOT FOUND OR v_campaign.revision IS DISTINCT FROM v_op.expected_revision THEN
        UPDATE admin.mcp_operations
        SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
        WHERE id = v_op.id
        RETURNING * INTO v_op;
        RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
      END IF;

      SELECT count(*)::integer INTO v_deleted_entries
      FROM core.practice_guidance_entries
      WHERE campaign_id = v_campaign_id;

      DELETE FROM core.practice_guidance_campaigns WHERE id = v_campaign_id;

      v_result := jsonb_build_object(
        'campaignId', v_campaign_id,
        'deletedEntries', v_deleted_entries
      );
  END CASE;

  UPDATE admin.mcp_operations
  SET status = 'succeeded',
      commit_idempotency_key = p_commit_key,
      target_id = coalesce(target_id, v_campaign_id),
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
    'practice_guidance_campaign',
    v_campaign_id::text,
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
  core.bump_guidance_campaign_revision(),
  core.bump_guidance_campaign_revision_from_entry(),
  admin._mcp_op_json(admin.mcp_operations),
  admin._mcp_web_super_admin(TEXT),
  admin.mcp_read_regions(),
  admin.mcp_read_guidance_state(UUID),
  admin.mcp_op_prepare(TEXT, TEXT, TEXT, TEXT, UUID, INTEGER, JSONB, TEXT, JSONB, TEXT, INTEGER),
  admin.mcp_op_get(UUID, TEXT),
  admin.mcp_op_list_for_web(TEXT, TEXT, INTEGER),
  admin.mcp_op_decide_for_web(TEXT, UUID, TEXT, TEXT, INTEGER),
  admin.mcp_op_commit_guidance(UUID, TEXT, TEXT)
FROM PUBLIC, qigong_worker_runtime;

GRANT EXECUTE ON FUNCTION
  admin.mcp_read_regions(),
  admin.mcp_read_guidance_state(UUID),
  admin.mcp_op_prepare(TEXT, TEXT, TEXT, TEXT, UUID, INTEGER, JSONB, TEXT, JSONB, TEXT, INTEGER),
  admin.mcp_op_get(UUID, TEXT),
  admin.mcp_op_list_for_web(TEXT, TEXT, INTEGER),
  admin.mcp_op_decide_for_web(TEXT, UUID, TEXT, TEXT, INTEGER),
  admin.mcp_op_commit_guidance(UUID, TEXT, TEXT)
TO qigong_api_runtime;
