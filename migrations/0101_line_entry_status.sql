-- A routing hint, never a credential. Reading it must not create/rotate a link.
CREATE FUNCTION platform.line_entry_status(input_subject text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE app identity.onboarding_applications;
BEGIN
  IF input_subject IS NULL OR input_subject !~ '^U[0-9a-f]{32}$' THEN
    RAISE EXCEPTION 'invalid LINE identity';
  END IF;
  PERFORM platform.require_privacy_subject('line',input_subject);
  SELECT * INTO app FROM identity.onboarding_applications
    WHERE platform='line' AND external_subject_id=input_subject;
  IF app.status='approved' THEN
    IF app.person_id IS NOT NULL AND platform.line_checkin_person(input_subject)=app.person_id THEN
      RETURN 'approved';
    END IF;
    RETURN 'unavailable';
  END IF;
  IF EXISTS (SELECT FROM identity.platform_identities WHERE platform='line' AND external_subject_id=input_subject)
    THEN RETURN 'unavailable'; END IF;
  IF app.status='rejected' THEN RETURN 'rejected'; END IF;
  IF app.status='pending' AND app.learner_name IS NOT NULL THEN RETURN 'pending'; END IF;
  RETURN 'form_required';
END $$;
REVOKE ALL ON FUNCTION platform.line_entry_status(text) FROM PUBLIC,qigong_worker_runtime;
GRANT EXECUTE ON FUNCTION platform.line_entry_status(text) TO qigong_api_runtime;
