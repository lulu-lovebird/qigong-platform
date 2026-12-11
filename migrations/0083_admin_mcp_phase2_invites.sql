-- 0083_admin_mcp_phase2_invites.sql
-- Phase 2B controlled writes for Admin MCP invitations (LINE, Telegram, WhatsApp):
--   1. admin.mcp_invite_reveals: short-lived (10m) single-use encrypted reveal buffer (AES-256-GCM ciphertext)
--      with FORCE RLS and database-level invariant that ciphertext is wiped once revealed.
--   2. admin.mcp_read_invite_state(channel, invite_id): read helper returning label + revision (no token/hash).
--   3. admin.mcp_op_commit_invite(...): atomic commit for approved invite_create and invite_revoke operations.
--   4. admin.mcp_invite_reveal_for_web(session, operation_id): single-use reveal & atomic ciphertext wipe for Web Admin.
--   5. Updated admin.mcp_op_list_for_web(...): lazily wipes expired reveal ciphertexts and surfaces reveal availability.

-- 1. Short-lived encrypted one-time invite reveal buffer
CREATE TABLE admin.mcp_invite_reveals (
  operation_id UUID PRIMARY KEY REFERENCES admin.mcp_operations(id) ON DELETE CASCADE,
  principal_id UUID NOT NULL REFERENCES admin.principals(id),
  invite_id UUID NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('line', 'telegram', 'whatsapp')),
  ciphertext TEXT CHECK (ciphertext IS NULL OR length(ciphertext) BETWEEN 32 AND 4096),
  expires_at TIMESTAMPTZ NOT NULL,
  revealed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (expires_at > created_at),
  CHECK (revealed_at IS NULL OR ciphertext IS NULL)
);

CREATE INDEX idx_mcp_invite_reveals_principal_expires
  ON admin.mcp_invite_reveals (principal_id, expires_at);

ALTER TABLE admin.mcp_invite_reveals ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin.mcp_invite_reveals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON admin.mcp_invite_reveals FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

-- 2. Read helper for invite state (returns label, status, uses, revision; never token or token_hash)
CREATE FUNCTION admin.mcp_read_invite_state(
  p_channel TEXT,
  p_invite_id UUID
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_result JSONB;
BEGIN
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_channel IS NULL OR p_channel NOT IN ('line', 'telegram', 'whatsapp') OR p_invite_id IS NULL THEN
    RAISE EXCEPTION 'invalid_invite_query' USING ERRCODE = '22023';
  END IF;

  IF p_channel = 'line' THEN
    SELECT jsonb_build_object(
      'inviteId', i.id,
      'channel', 'line',
      'label', i.label,
      'regionId', i.region_id,
      'regionCode', r.code,
      'status', CASE
        WHEN i.revoked_at IS NOT NULL THEN 'revoked'
        WHEN i.uses >= i.max_uses THEN 'exhausted'
        WHEN i.expires_at <= v_now THEN 'expired'
        ELSE 'active'
      END,
      'expiresAt', i.expires_at,
      'maxUses', i.max_uses,
      'usedCount', i.uses,
      'revision', i.revision,
      'revokedAt', i.revoked_at
    ) INTO v_result
    FROM platform.line_invites i
    JOIN core.regions r ON r.id = i.region_id
    WHERE i.id = p_invite_id;
  ELSE
    SELECT jsonb_build_object(
      'inviteId', i.id,
      'channel', i.platform,
      'label', i.label,
      'regionId', i.region_id,
      'regionCode', r.code,
      'status', CASE
        WHEN i.revoked_at IS NOT NULL THEN 'revoked'
        WHEN i.uses >= i.max_uses THEN 'exhausted'
        WHEN i.expires_at <= v_now THEN 'expired'
        ELSE 'active'
      END,
      'expiresAt', i.expires_at,
      'maxUses', i.max_uses,
      'usedCount', i.uses,
      'revision', i.revision,
      'revokedAt', i.revoked_at
    ) INTO v_result
    FROM platform.channel_invites i
    JOIN core.regions r ON r.id = i.region_id
    WHERE i.id = p_invite_id
      AND i.platform = p_channel;
  END IF;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_result;
END;
$$;

-- 3. Update Web Admin list helper to lazily purge expired reveal ciphertexts and expose reveal status (never ciphertext)
CREATE OR REPLACE FUNCTION admin.mcp_op_list_for_web(
  p_session TEXT,
  p_status TEXT DEFAULT 'all',
  p_limit INTEGER DEFAULT 50
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_limit INTEGER := coalesce(p_limit, 50);
  v_status TEXT := coalesce(nullif(btrim(p_status), ''), 'all');
  v_now TIMESTAMPTZ := clock_timestamp();
  v_items JSONB;
BEGIN
  v_principal := admin._mcp_web_super_admin(p_session);
  IF v_limit NOT BETWEEN 1 AND 100
    OR v_status NOT IN ('all', 'pending_approval', 'approved', 'rejected', 'cancelled', 'expired', 'stale', 'succeeded', 'failed') THEN
    RAISE EXCEPTION 'invalid_operation_query' USING ERRCODE = '22023';
  END IF;

  -- Lazily expire overdue operation proposals belonging to this Super Admin.
  UPDATE admin.mcp_operations
  SET status = 'expired', updated_at = v_now
  WHERE principal_id = v_principal
    AND (
      (status = 'pending_approval' AND expires_at <= v_now)
      OR (status = 'approved' AND approval_expires_at <= v_now)
    );

  -- Lazily wipe any expired one-time invite reveal ciphertexts for this Super Admin.
  UPDATE admin.mcp_invite_reveals
  SET ciphertext = NULL
  WHERE principal_id = v_principal
    AND expires_at <= v_now
    AND ciphertext IS NOT NULL;

  SELECT coalesce(
    jsonb_agg(
      CASE
        WHEN rev.operation_id IS NULL THEN admin._mcp_op_json(op)
        ELSE admin._mcp_op_json(op) || jsonb_build_object(
          'inviteReveal',
          jsonb_build_object(
            'status',
            CASE
              WHEN rev.revealed_at IS NOT NULL THEN 'consumed'
              WHEN rev.expires_at <= v_now OR rev.ciphertext IS NULL THEN 'expired'
              ELSE 'available'
            END,
            'expiresAt', rev.expires_at,
            'revealedAt', rev.revealed_at,
            'channel', rev.channel,
            'inviteId', rev.invite_id
          )
        )
      END
      ORDER BY op.created_at DESC, op.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_items
  FROM (
    SELECT *
    FROM admin.mcp_operations
    WHERE principal_id = v_principal
      AND (v_status = 'all' OR status = v_status)
    ORDER BY created_at DESC, id DESC
    LIMIT v_limit
  ) op
  LEFT JOIN admin.mcp_invite_reveals rev
    ON rev.operation_id = op.id
   AND rev.principal_id = v_principal;

  RETURN jsonb_build_object('items', v_items);
END;
$$;

-- 4. Atomic commit for approved Phase 2B invite operations (invite_create, invite_revoke)
CREATE FUNCTION admin.mcp_op_commit_invite(
  p_operation_id UUID,
  p_client_id TEXT,
  p_commit_key TEXT,
  p_raw_token TEXT DEFAULT NULL,
  p_reveal_ciphertext TEXT DEFAULT NULL,
  p_reveal_ttl_seconds INTEGER DEFAULT 600
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_request_id UUID;
  v_op admin.mcp_operations%ROWTYPE;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_reveal_ttl INTEGER := coalesce(p_reveal_ttl_seconds, 600);
  v_channel TEXT;
  v_label TEXT;
  v_region_id UUID;
  v_region_code TEXT;
  v_days INTEGER;
  v_max_uses INTEGER;
  v_token_hash BYTEA;
  v_invite_id UUID;
  v_revision INTEGER;
  v_expires_at TIMESTAMPTZ;
  v_revoked_at TIMESTAMPTZ;
  v_reveal_expires_at TIMESTAMPTZ;
  v_line_row platform.line_invites%ROWTYPE;
  v_chan_row platform.channel_invites%ROWTYPE;
  v_target_type TEXT;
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
    OR p_commit_key IS NULL OR length(btrim(p_commit_key)) NOT BETWEEN 1 AND 128 OR p_commit_key ~ '[[:cntrl:]]'
    OR v_reveal_ttl NOT BETWEEN 60 AND 900 THEN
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

  IF v_op.operation_type NOT IN ('invite_create', 'invite_revoke') THEN
    RAISE EXCEPTION 'unsupported_operation_type' USING ERRCODE = '22023';
  END IF;

  -- Idempotent replay of already succeeded commit (never returns raw token)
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

  -- Revalidate live super_admin status after taking advisory + row locks
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  CASE v_op.operation_type
    WHEN 'invite_create' THEN
      IF p_raw_token IS NULL OR p_raw_token !~ '^[A-Za-z0-9_-]{43}$'
        OR p_reveal_ciphertext IS NULL OR length(p_reveal_ciphertext) NOT BETWEEN 32 AND 4096 THEN
        RAISE EXCEPTION 'invalid_invite_token' USING ERRCODE = '22023';
      END IF;

      v_channel := v_op.payload->>'channel';
      v_label := btrim(coalesce(v_op.payload->>'label', ''));
      v_region_id := (v_op.payload->>'regionId')::uuid;
      v_days := (v_op.payload->>'days')::integer;
      v_max_uses := (v_op.payload->>'maxUses')::integer;

      IF v_channel IS NULL OR v_channel NOT IN ('line', 'telegram', 'whatsapp')
        OR length(v_label) NOT BETWEEN 1 AND 100 OR v_label ~ '[[:cntrl:]]'
        OR v_region_id IS NULL
        OR v_days IS NULL OR v_days NOT BETWEEN 1 AND 30
        OR v_max_uses IS NULL OR v_max_uses NOT BETWEEN 1 AND 10000 THEN
        RAISE EXCEPTION 'invalid_invite_payload' USING ERRCODE = '22023';
      END IF;

      SELECT r.code INTO v_region_code
      FROM core.regions r
      WHERE r.id = v_region_id
        AND r.code IN ('tw-general', 'my-general', 'sg-general', 'hk-general', 'other-general')
        AND r.region_type = 'operational'
        AND r.active;

      IF v_region_code IS NULL THEN
        RAISE EXCEPTION 'invalid_invite_region' USING ERRCODE = '22023';
      END IF;

      v_expires_at := v_now + make_interval(days => v_days);
      v_token_hash := public.digest(p_raw_token, 'sha256');
      v_reveal_expires_at := v_now + make_interval(secs => v_reveal_ttl);

      IF v_channel = 'line' THEN
        v_target_type := 'line_invite';
        INSERT INTO platform.line_invites (
          token_hash, label, region_id, issuer_id, expires_at, max_uses
        ) VALUES (
          v_token_hash, v_label, v_region_id, v_principal, v_expires_at, v_max_uses
        ) RETURNING id, revision, expires_at INTO v_invite_id, v_revision, v_expires_at;

        INSERT INTO audit.events (
          request_id, actor_principal_id, action, target_type, target_id,
          scope_type, scope_id, reason, outcome, metadata
        ) VALUES (
          v_request_id, v_principal, 'line_invite.create', 'line_invite', v_invite_id::text,
          'region', v_region_id, v_op.reason, 'success',
          jsonb_build_object(
            'source', 'admin_mcp',
            'operationId', v_op.id,
            'label', v_label,
            'maxUses', v_max_uses,
            'expiresAt', v_expires_at
          )
        );
      ELSE
        v_target_type := 'channel_invite';
        INSERT INTO platform.channel_invites (
          platform, token_hash, label, region_id, issuer_id, expires_at, max_uses
        ) VALUES (
          v_channel, v_token_hash, v_label, v_region_id, v_principal, v_expires_at, v_max_uses
        ) RETURNING id, revision, expires_at INTO v_invite_id, v_revision, v_expires_at;

        INSERT INTO audit.events (
          request_id, actor_principal_id, action, target_type, target_id,
          scope_type, scope_id, reason, outcome, metadata
        ) VALUES (
          v_request_id, v_principal, 'channel_invite.create', 'channel_invite', v_invite_id::text,
          'region', v_region_id, v_op.reason, 'success',
          jsonb_build_object(
            'source', 'admin_mcp',
            'operationId', v_op.id,
            'platform', v_channel,
            'label', v_label,
            'maxUses', v_max_uses,
            'expiresAt', v_expires_at
          )
        );
      END IF;

      -- Store encrypted one-time reveal buffer for Web Admin (never returned to AI/MCP)
      INSERT INTO admin.mcp_invite_reveals (
        operation_id, principal_id, invite_id, channel, ciphertext, expires_at
      ) VALUES (
        v_op.id, v_principal, v_invite_id, v_channel, p_reveal_ciphertext, v_reveal_expires_at
      );

      v_result := jsonb_build_object(
        'inviteId', v_invite_id,
        'channel', v_channel,
        'label', v_label,
        'regionId', v_region_id,
        'regionCode', v_region_code,
        'expiresAt', v_expires_at,
        'maxUses', v_max_uses,
        'revision', v_revision,
        'revealAvailable', TRUE,
        'revealExpiresAt', v_reveal_expires_at
      );

    WHEN 'invite_revoke' THEN
      v_channel := v_op.payload->>'channel';
      v_invite_id := v_op.target_id;
      IF v_channel IS NULL OR v_channel NOT IN ('line', 'telegram', 'whatsapp') OR v_invite_id IS NULL THEN
        RAISE EXCEPTION 'invalid_invite_payload' USING ERRCODE = '22023';
      END IF;

      IF v_channel = 'line' THEN
        v_target_type := 'line_invite';
        SELECT * INTO v_line_row
        FROM platform.line_invites
        WHERE id = v_invite_id
        FOR UPDATE;

        IF NOT FOUND OR v_line_row.revision IS DISTINCT FROM v_op.expected_revision THEN
          UPDATE admin.mcp_operations
          SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
          WHERE id = v_op.id
          RETURNING * INTO v_op;
          RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
        END IF;

        v_region_id := v_line_row.region_id;
        IF v_line_row.revoked_at IS NULL THEN
          UPDATE platform.line_invites
          SET revoked_at = v_now, revision = revision + 1
          WHERE id = v_invite_id
          RETURNING revision, revoked_at INTO v_revision, v_revoked_at;

          INSERT INTO audit.events (
            request_id, actor_principal_id, action, target_type, target_id,
            scope_type, scope_id, reason, outcome, metadata
          ) VALUES (
            v_request_id, v_principal, 'line_invite.revoke', 'line_invite', v_invite_id::text,
            'region', v_region_id, v_op.reason, 'success',
            jsonb_build_object('source', 'admin_mcp', 'operationId', v_op.id, 'revision', v_revision)
          );
        ELSE
          v_revision := v_line_row.revision;
          v_revoked_at := v_line_row.revoked_at;
        END IF;
      ELSE
        v_target_type := 'channel_invite';
        SELECT * INTO v_chan_row
        FROM platform.channel_invites
        WHERE id = v_invite_id
          AND platform = v_channel
        FOR UPDATE;

        IF NOT FOUND OR v_chan_row.revision IS DISTINCT FROM v_op.expected_revision THEN
          UPDATE admin.mcp_operations
          SET status = 'stale', error_code = 'version_conflict', updated_at = v_now
          WHERE id = v_op.id
          RETURNING * INTO v_op;
          RETURN jsonb_build_object('status', 'stale', 'errorCode', 'version_conflict', 'operation', admin._mcp_op_json(v_op));
        END IF;

        v_region_id := v_chan_row.region_id;
        IF v_chan_row.revoked_at IS NULL THEN
          UPDATE platform.channel_invites
          SET revoked_at = v_now, revision = revision + 1
          WHERE id = v_invite_id
          RETURNING revision, revoked_at INTO v_revision, v_revoked_at;

          INSERT INTO audit.events (
            request_id, actor_principal_id, action, target_type, target_id,
            scope_type, scope_id, reason, outcome, metadata
          ) VALUES (
            v_request_id, v_principal, 'channel_invite.revoke', 'channel_invite', v_invite_id::text,
            'region', v_region_id, v_op.reason, 'success',
            jsonb_build_object(
              'source', 'admin_mcp',
              'operationId', v_op.id,
              'platform', v_channel,
              'revision', v_revision
            )
          );
        ELSE
          v_revision := v_chan_row.revision;
          v_revoked_at := v_chan_row.revoked_at;
        END IF;
      END IF;

      v_result := jsonb_build_object(
        'inviteId', v_invite_id,
        'channel', v_channel,
        'revoked', TRUE,
        'revokedAt', v_revoked_at,
        'revision', v_revision
      );
  END CASE;

  UPDATE admin.mcp_operations
  SET status = 'succeeded',
      commit_idempotency_key = p_commit_key,
      target_id = coalesce(target_id, v_invite_id),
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
    v_target_type,
    v_invite_id::text,
    'region',
    v_region_id,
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

-- 5. Web Admin one-time invite reveal: atomically returns ciphertext once and wipes it from the DB
CREATE FUNCTION admin.mcp_invite_reveal_for_web(
  p_session TEXT,
  p_operation_id UUID
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_request_id UUID;
  v_now TIMESTAMPTZ := clock_timestamp();
  v_row admin.mcp_invite_reveals%ROWTYPE;
  v_ciphertext TEXT;
BEGIN
  v_principal := admin._mcp_web_super_admin(p_session);
  v_request_id := admin.request_id();
  IF v_request_id IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_operation_id IS NULL THEN
    RAISE EXCEPTION 'invalid_reveal_request' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_row
  FROM admin.mcp_invite_reveals
  WHERE operation_id = p_operation_id
    AND principal_id = v_principal
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_row.revealed_at IS NOT NULL THEN
    RETURN jsonb_build_object(
      'status', 'consumed',
      'errorCode', 'invite_reveal_consumed'
    );
  END IF;

  IF v_row.expires_at <= v_now OR v_row.ciphertext IS NULL THEN
    UPDATE admin.mcp_invite_reveals
    SET ciphertext = NULL
    WHERE operation_id = v_row.operation_id;

    RETURN jsonb_build_object(
      'status', 'expired',
      'errorCode', 'invite_reveal_expired'
    );
  END IF;

  v_ciphertext := v_row.ciphertext;

  UPDATE admin.mcp_invite_reveals
  SET ciphertext = NULL,
      revealed_at = v_now
  WHERE operation_id = v_row.operation_id;

  INSERT INTO audit.events (
    request_id,
    actor_principal_id,
    action,
    target_type,
    target_id,
    scope_type,
    outcome,
    metadata
  ) VALUES (
    v_request_id,
    v_principal,
    'mcp_invite_reveal.consumed',
    'mcp_operation',
    p_operation_id::text,
    'global',
    'success',
    jsonb_build_object(
      'operationId', p_operation_id,
      'inviteId', v_row.invite_id,
      'channel', v_row.channel
    )
  );

  RETURN jsonb_build_object(
    'status', 'revealed',
    'operationId', v_row.operation_id,
    'inviteId', v_row.invite_id,
    'channel', v_row.channel,
    'ciphertext', v_ciphertext
  );
END;
$$;

REVOKE ALL ON FUNCTION
  admin.mcp_read_invite_state(TEXT, UUID),
  admin.mcp_op_commit_invite(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER),
  admin.mcp_invite_reveal_for_web(TEXT, UUID)
FROM PUBLIC, qigong_worker_runtime;

GRANT EXECUTE ON FUNCTION
  admin.mcp_read_invite_state(TEXT, UUID),
  admin.mcp_op_commit_invite(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER),
  admin.mcp_invite_reveal_for_web(TEXT, UUID)
TO qigong_api_runtime;
