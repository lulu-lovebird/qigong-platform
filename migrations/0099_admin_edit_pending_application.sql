-- Allow authorized reviewers to correct a pending learner application's region, email, or phone.
-- Regional admins may edit pending applications in their own region (including transferring out);
-- global admins may edit any region. Writes a full audit record and retires prior routing events.
CREATE FUNCTION identity.update_pending_application(
  input_id UUID,
  input_revision TEXT,
  input_region_id UUID,
  input_email TEXT,
  input_phone TEXT,
  input_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  a identity.onboarding_applications%ROWTYPE;
  actor UUID := admin.request_principal_id();
  normalized_email TEXT;
  normalized_phone TEXT;
  normalized_reason TEXT;
  region_changed BOOLEAN;
  email_changed BOOLEAN;
  phone_changed BOOLEAN;
  retired JSONB;
  new_updated_at TIMESTAMPTZ;
BEGIN
  IF actor IS NULL THEN
    RAISE EXCEPTION 'onboarding review permission denied' USING ERRCODE = '42501';
  END IF;

  IF input_reason IS NULL OR position(chr(0) IN input_reason) > 0 THEN
    RAISE EXCEPTION 'invalid application edit reason' USING ERRCODE = '22023';
  END IF;
  normalized_reason := btrim(input_reason);
  IF char_length(normalized_reason) NOT BETWEEN 1 AND 500
     OR normalized_reason !~ '[^[:space:]]' THEN
    RAISE EXCEPTION 'invalid application edit reason' USING ERRCODE = '22023';
  END IF;

  IF input_email IS NULL OR position(chr(0) IN input_email) > 0 THEN
    RAISE EXCEPTION 'invalid application email' USING ERRCODE = '22023';
  END IF;
  normalized_email := lower(btrim(input_email));
  IF char_length(normalized_email) NOT BETWEEN 3 AND 254
     OR normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'invalid application email' USING ERRCODE = '22023';
  END IF;

  IF input_phone IS NULL OR position(chr(0) IN input_phone) > 0 THEN
    RAISE EXCEPTION 'invalid application phone' USING ERRCODE = '22023';
  END IF;
  normalized_phone := btrim(input_phone);
  IF normalized_phone !~ '^\+[1-9][0-9]{6,14}$' THEN
    RAISE EXCEPTION 'invalid application phone' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO a
  FROM identity.onboarding_applications
  WHERE id = input_id
    AND status = 'pending'
    AND learner_name IS NOT NULL
    AND website_email IS NOT NULL
    AND phone_e164 IS NOT NULL
    AND admin.can_review_application(requested_region_id)
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'application is not pending';
  END IF;

  IF input_revision IS DISTINCT FROM extract(epoch FROM a.updated_at)::text THEN
    RAISE EXCEPTION 'application edit conflict';
  END IF;

  IF input_region_id IS NULL THEN
    RAISE EXCEPTION 'invalid application region' USING ERRCODE = '22023';
  END IF;
  PERFORM 1
  FROM core.regions
  WHERE id = input_region_id AND active AND region_type = 'operational'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid application region' USING ERRCODE = '22023';
  END IF;

  region_changed := input_region_id IS DISTINCT FROM a.requested_region_id;
  email_changed := normalized_email IS DISTINCT FROM a.website_email;
  phone_changed := normalized_phone IS DISTINCT FROM a.phone_e164;

  IF NOT (region_changed OR email_changed OR phone_changed) THEN
    RAISE EXCEPTION 'no application changes' USING ERRCODE = '22023';
  END IF;

  IF region_changed THEN
    WITH prior AS (
      UPDATE ops.review_notification_events
      SET region_id = NULL
      WHERE kind = 'learner'
        AND target_id = a.id
        AND region_id = a.requested_region_id
      RETURNING id
    )
    SELECT jsonb_agg(id) INTO retired FROM prior;
  END IF;

  UPDATE identity.onboarding_applications
  SET requested_region_id = input_region_id,
      website_email = normalized_email,
      phone_e164 = normalized_phone,
      updated_at = clock_timestamp()
  WHERE id = a.id
  RETURNING updated_at INTO new_updated_at;

  INSERT INTO audit.events (
    request_id,
    actor_principal_id,
    action,
    target_type,
    target_id,
    scope_type,
    scope_id,
    reason,
    before_data,
    after_data,
    outcome
  ) VALUES (
    admin.request_id(),
    actor,
    'onboarding.application_corrected',
    'onboarding_application',
    a.id::text,
    'region',
    a.requested_region_id,
    normalized_reason,
    jsonb_build_object(
      'requested_region_id', a.requested_region_id,
      'website_email_sha256', encode(public.digest(a.website_email, 'sha256'), 'hex'),
      'phone_e164_sha256', encode(public.digest(a.phone_e164, 'sha256'), 'hex'),
      'retired_review_events', retired
    ),
    jsonb_build_object(
      'requested_region_id', input_region_id,
      'region_changed', region_changed,
      'email_changed', email_changed,
      'phone_changed', phone_changed,
      'website_email_sha256', encode(public.digest(normalized_email, 'sha256'), 'hex'),
      'phone_e164_sha256', encode(public.digest(normalized_phone, 'sha256'), 'hex')
    ),
    'success'
  );

  RETURN jsonb_build_object(
    'id', a.id,
    'requestedRegionId', input_region_id,
    'websiteEmail', normalized_email,
    'phoneE164', normalized_phone,
    'revision', extract(epoch FROM new_updated_at)::text
  );
END;
$$;

REVOKE ALL ON FUNCTION identity.update_pending_application(UUID, TEXT, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.update_pending_application(UUID, TEXT, UUID, TEXT, TEXT, TEXT) TO qigong_api_runtime;
