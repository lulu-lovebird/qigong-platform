-- Guard against a stale pending form approving a later, reopened round.
CREATE FUNCTION identity.review_pending_application(
  input_id UUID, input_revision TEXT, input_decision TEXT, input_reason TEXT
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE a identity.onboarding_applications%ROWTYPE;
BEGIN
  SELECT * INTO a FROM identity.onboarding_applications WHERE id=input_id AND status='pending'
    AND admin.can_review_application(requested_region_id) FOR UPDATE;
  IF NOT FOUND OR input_decision IS NULL OR input_decision NOT IN ('approved','rejected')
    OR (input_revision IS NOT NULL AND input_revision <> extract(epoch FROM a.updated_at)::text)
    OR (input_revision IS NULL AND EXISTS (SELECT 1 FROM audit.events
        WHERE target_type='onboarding_application' AND target_id=a.id::text AND action='onboarding.reopened')) THEN
    RAISE EXCEPTION 'application is not pending';
  END IF;
  RETURN identity.decide_application(input_id,input_decision,input_reason);
END;
$$;
REVOKE ALL ON FUNCTION identity.review_pending_application(UUID,TEXT,TEXT,TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.review_pending_application(UUID,TEXT,TEXT,TEXT) TO qigong_api_runtime;

-- Reopen the same application. No grants on application or outbox tables are added.
-- The normal pending decision remains the only way to create a person and channel.
CREATE FUNCTION identity.reconsider_application(
  input_id UUID, input_revision TEXT, input_decision TEXT, input_reason TEXT
) RETURNS UUID LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  a identity.onboarding_applications%ROWTYPE;
  n ops.onboarding_notifications%ROWTYPE;
  actor UUID := admin.request_principal_id();
  retired JSONB;
  approved_person UUID;
BEGIN
  IF actor IS NULL OR input_decision IS NULL OR input_decision NOT IN ('pending','approved')
    OR input_reason IS NULL OR char_length(btrim(input_reason)) NOT BETWEEN 1 AND 1000
    OR input_reason !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'application reconsideration conflict';
  END IF;
  SELECT * INTO a FROM identity.onboarding_applications
    WHERE id=input_id AND status='rejected' AND admin.can_review_application(requested_region_id)
    FOR UPDATE;
  IF NOT FOUND OR admin.can_review_application(a.requested_region_id) IS NOT TRUE
    OR input_revision IS DISTINCT FROM extract(epoch FROM a.updated_at)::text
    OR a.learner_name IS NULL OR a.website_email IS NULL OR a.phone_e164 IS NULL
    OR a.person_id IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM core.regions WHERE id=a.requested_region_id AND active AND region_type='operational'
    ) OR EXISTS (
      SELECT 1 FROM identity.platform_identities WHERE platform=a.platform AND external_subject_id=a.external_subject_id
    ) THEN
    RAISE EXCEPTION 'application reconsideration conflict';
  END IF;
  PERFORM platform.require_privacy_subject(a.platform,a.external_subject_id);

  -- Serialize with the notification worker. Never remove a claimed delivery, even if expired.
  SELECT * INTO n FROM ops.onboarding_notifications WHERE application_id=a.id FOR UPDATE;
  IF FOUND THEN
    IF n.decision <> 'rejected' OR n.platform <> a.platform OR n.external_subject_id <> a.external_subject_id
      OR n.status='sending' OR n.lease_id IS NOT NULL THEN
      RAISE EXCEPTION 'application reconsideration conflict';
    END IF;
    DELETE FROM ops.onboarding_notifications WHERE id=n.id;
  END IF;

  -- Both review workers match by target + region. Detach previous routing, retaining
  -- event ids, prompt tombstones and deliveries; archive the old scope in the audit.
  WITH prior AS (
    UPDATE ops.review_notification_events SET region_id=NULL
    WHERE kind='learner' AND target_id=a.id AND region_id=a.requested_region_id RETURNING id
  ) SELECT jsonb_agg(id) INTO retired FROM prior;

  UPDATE identity.onboarding_applications SET status='pending',rejection_reason=NULL,
    decided_by_principal_id=NULL,decided_at=NULL,updated_at=clock_timestamp() WHERE id=a.id;
  INSERT INTO audit.events(request_id,actor_principal_id,action,target_type,target_id,
    scope_type,scope_id,reason,before_data,after_data,outcome)
  VALUES (admin.request_id(),actor,'onboarding.reopened','onboarding_application',a.id::text,
    'region',a.requested_region_id,btrim(input_reason),
    jsonb_build_object('status',a.status,'decided_at',a.decided_at,'decided_by',a.decided_by_principal_id,
      'rejection_reason',a.rejection_reason,'retired_review_events',retired,
      'notification',CASE WHEN n.id IS NOT NULL THEN jsonb_build_object('id',n.id,'decision',n.decision,
        'status',n.status,'attempts',n.attempts,'created_at',n.created_at,'delivered_at',n.delivered_at) END),
    jsonb_build_object('status','pending','requested_decision',input_decision),'success');
  IF input_decision='approved' THEN
    approved_person := identity.decide_application(a.id,'approved',NULL);
    IF approved_person IS NULL THEN RAISE EXCEPTION 'application reconsideration conflict'; END IF;
  END IF;
  RETURN approved_person;
END;
$$;
REVOKE ALL ON FUNCTION identity.reconsider_application(UUID,TEXT,TEXT,TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.reconsider_application(UUID,TEXT,TEXT,TEXT) TO qigong_api_runtime;
