-- Only future imports trigger a recheck. No scan that writes to historical applications.
CREATE INDEX roster_batch_recheck ON identity.learner_roster_entries(import_batch_id) WHERE consumed_at IS NULL;
CREATE INDEX roster_recheck_phone ON identity.learner_roster_entries(phone_e164);
CREATE INDEX roster_recheck_email ON identity.learner_roster_entries(lower(trim(website_email)));
CREATE INDEX pending_recheck_email ON identity.onboarding_applications(lower(trim(website_email))) WHERE status='pending';
CREATE INDEX pending_recheck_phone ON identity.onboarding_applications(phone_e164) WHERE status='pending';
CREATE INDEX roster_prior_decisions ON audit.events(target_id) WHERE target_type='onboarding_application'
  AND action IN ('onboarding.rejected','onboarding.reopened');

-- Mirror 0094 for counting candidates, never as a substitute for its authorization/consumption.
CREATE FUNCTION platform.roster_pair_matches(e identity.learner_roster_entries, a identity.onboarding_applications)
RETURNS BOOLEAN LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE same_email BOOLEAN := e.website_email IS NOT NULL AND lower(trim(e.website_email))=lower(trim(a.website_email));
        same_phone BOOLEAN := e.phone_e164 IS NOT NULL AND e.phone_e164=a.phone_e164;
BEGIN
  IF a.status <> 'pending' OR a.learner_name IS NULL OR a.website_email IS NULL OR a.phone_e164 IS NULL
     OR a.requested_region_id IS NULL OR (e.region_id IS NOT NULL AND e.region_id<>a.requested_region_id)
     OR NOT (same_email OR same_phone) THEN RETURN FALSE; END IF;
  IF lower(trim(e.learner_name))=lower(trim(a.learner_name))
     AND (e.website_email IS NULL OR same_email) AND (e.phone_e164 IS NULL OR same_phone) THEN RETURN TRUE; END IF;
  IF NOT same_email OR NOT EXISTS (
    SELECT FROM core.regions r JOIN core.regions c ON c.id=r.parent_region_id
    WHERE r.id=a.requested_region_id AND c.code IN ('sg','my','hk')
  ) THEN RETURN FALSE; END IF;
  RETURN platform.roster_name_match_mode(e.learner_name,a.learner_name) IS NOT NULL
      OR (same_phone AND platform.roster_names_cross_script(e.learner_name,a.learner_name));
END $$;
REVOKE ALL ON FUNCTION platform.roster_pair_matches(identity.learner_roster_entries,identity.onboarding_applications)
  FROM PUBLIC,qigong_api_runtime,qigong_worker_runtime;

ALTER FUNCTION platform.try_auto_approve_from_roster(TEXT,TEXT) RENAME TO _roster_approve_0094;
REVOKE ALL ON FUNCTION platform._roster_approve_0094(TEXT,TEXT) FROM PUBLIC,qigong_api_runtime,qigong_worker_runtime;

CREATE FUNCTION platform.approve_unique_roster_match(input_platform TEXT,input_subject TEXT,input_batch UUID)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a identity.onboarding_applications; e identity.learner_roster_entries; candidates UUID[]; result TEXT;
BEGIN
  PERFORM pg_advisory_xact_lock(1919,1);
  SELECT * INTO a FROM identity.onboarding_applications
   WHERE platform=input_platform AND external_subject_id=input_subject AND status='pending' FOR UPDATE;
  IF NOT FOUND OR a.person_id IS NOT NULL OR a.learner_name IS NULL OR a.website_email IS NULL OR a.phone_e164 IS NULL
    OR NOT EXISTS (SELECT FROM core.regions WHERE id=a.requested_region_id AND active AND region_type='operational')
    OR EXISTS (SELECT FROM audit.events WHERE target_type='onboarding_application' AND target_id=a.id::text
                 AND action IN ('onboarding.rejected','onboarding.reopened'))
    OR (input_batch IS NOT NULL AND admin.can_review_application(a.requested_region_id) IS NOT TRUE)
  THEN RETURN 'pending'; END IF;

  SELECT array_agg(id) INTO candidates FROM (
    SELECT r.id FROM identity.learner_roster_entries r
     WHERE r.consumed_at IS NULL AND (r.region_id IS NULL OR r.region_id=a.requested_region_id)
       AND (lower(trim(r.website_email))=lower(trim(a.website_email)) OR r.phone_e164=a.phone_e164)
       AND platform.roster_pair_matches(r,a) AND admin.roster_uploader_active(r.uploaded_by_principal_id,r.region_id)
     LIMIT 2
  ) matches;
  IF cardinality(candidates) IS DISTINCT FROM 1 THEN RETURN 'pending'; END IF;
  SELECT * INTO e FROM identity.learner_roster_entries WHERE id=candidates[1] AND consumed_at IS NULL FOR UPDATE;
  IF NOT FOUND OR (input_batch IS NOT NULL AND (e.import_batch_id<>input_batch
      OR e.uploaded_by_principal_id IS DISTINCT FROM admin.request_principal_id()
      OR admin.can_access_roster_region(e.region_id) IS NOT TRUE))
    OR EXISTS (SELECT FROM identity.onboarding_applications other
               WHERE other.status='pending' AND other.id<>a.id
                 AND (lower(trim(other.website_email))=lower(trim(e.website_email)) OR other.phone_e164=e.phone_e164)
                 AND platform.roster_pair_matches(e,other))
  THEN RETURN 'pending'; END IF;

  -- Submit already owns its subject lock. Imports must not wait for a subject holding
  -- that lock while waiting for the global approval lock. Leave busy cases for review.
  IF input_batch IS NOT NULL AND EXISTS(SELECT FROM platform.learner_privacy_policies WHERE state='active') THEN
    IF NOT pg_try_advisory_xact_lock(hashtextextended('privacy:'||encode(platform.privacy_subject_hash(a.platform,a.external_subject_id),'hex'),0))
    THEN RETURN 'pending'; END IF;
    BEGIN
      PERFORM platform.require_privacy_subject(a.platform,a.external_subject_id);
    EXCEPTION WHEN insufficient_privilege THEN RETURN 'pending';
    END;
  END IF;
  result:=platform._roster_approve_0094(a.platform,a.external_subject_id);
  IF result='approved' AND NOT EXISTS (SELECT FROM identity.learner_roster_entries WHERE id=e.id
      AND consumed_by_application_id=a.id AND consumed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'roster selection changed';
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION platform.approve_unique_roster_match(TEXT,TEXT,UUID) FROM PUBLIC,qigong_api_runtime,qigong_worker_runtime;

CREATE FUNCTION platform.try_auto_approve_from_roster(input_platform TEXT,input_subject TEXT) RETURNS TEXT
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT platform.approve_unique_roster_match(input_platform,input_subject,NULL)
$$;
REVOKE ALL ON FUNCTION platform.try_auto_approve_from_roster(TEXT,TEXT) FROM PUBLIC,qigong_api_runtime,qigong_worker_runtime;

ALTER FUNCTION admin.import_learner_roster(TEXT,JSONB) RENAME TO _import_roster_0070;
REVOKE ALL ON FUNCTION admin._import_roster_0070(TEXT,JSONB) FROM PUBLIC,qigong_api_runtime,qigong_worker_runtime;
CREATE FUNCTION admin.import_learner_roster(input_region_code TEXT,input_entries JSONB) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE receipt JSONB; batch UUID; candidate RECORD; approved INTEGER:=0;
BEGIN
  IF admin.request_principal_id() IS NULL OR admin.has_permission('learner.roster_import') IS NOT TRUE THEN
    RAISE EXCEPTION 'roster import access denied' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(1919,1);
  receipt:=admin._import_roster_0070(input_region_code,input_entries);
  batch:=(receipt->>'batchId')::uuid;
  FOR candidate IN
    SELECT a.platform,a.external_subject_id FROM identity.onboarding_applications a
     WHERE a.status='pending' AND a.learner_name IS NOT NULL AND a.website_email IS NOT NULL AND a.phone_e164 IS NOT NULL
       AND EXISTS (SELECT FROM identity.learner_roster_entries r
                    WHERE r.import_batch_id=batch AND r.consumed_at IS NULL
                      AND (r.region_id IS NULL OR r.region_id=a.requested_region_id)
                      AND (lower(trim(r.website_email))=lower(trim(a.website_email)) OR r.phone_e164=a.phone_e164)
                      AND platform.roster_pair_matches(r,a))
       AND admin.can_review_application(a.requested_region_id)
     ORDER BY a.id FOR UPDATE OF a SKIP LOCKED
  LOOP
    IF platform.approve_unique_roster_match(candidate.platform,candidate.external_subject_id,batch)='approved'
    THEN approved:=approved+1; END IF;
  END LOOP;
  RETURN receipt || jsonb_build_object('autoApprovedCount',approved);
END $$;
REVOKE ALL ON FUNCTION admin.import_learner_roster(TEXT,JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin.import_learner_roster(TEXT,JSONB) TO qigong_api_runtime;

-- A reviewer cannot probe arbitrary contacts. Only return an enum for a visible
-- application, and never reveal a global or out-of-scope roster to a regional user.
CREATE FUNCTION admin.pending_roster_hint(input_id UUID) RETURNS TEXT
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE a identity.onboarding_applications; e identity.learner_roster_entries; matched INTEGER:=0;
        used BOOLEAN:=FALSE; different BOOLEAN:=FALSE; ambiguous BOOLEAN:=FALSE;
BEGIN
  SELECT * INTO a FROM identity.onboarding_applications WHERE id=input_id AND status='pending'
    AND admin.can_review_application(requested_region_id) AND admin.can_access_roster_region(requested_region_id);
  IF NOT FOUND OR a.learner_name IS NULL OR a.website_email IS NULL OR a.phone_e164 IS NULL THEN RETURN NULL; END IF;
  FOR e IN SELECT r.* FROM identity.learner_roster_entries r
           WHERE (r.region_id=a.requested_region_id OR (r.region_id IS NULL AND admin.can_access_roster_region(NULL)))
             AND (lower(trim(r.website_email))=lower(trim(a.website_email)) OR r.phone_e164=a.phone_e164)
  LOOP
    IF platform.roster_pair_matches(e,a) THEN
      IF e.consumed_at IS NOT NULL THEN used:=TRUE;
      ELSIF admin.roster_uploader_active(e.uploaded_by_principal_id,e.region_id) THEN
        matched:=matched+1;
        IF EXISTS (SELECT FROM identity.onboarding_applications other WHERE other.status='pending' AND other.id<>a.id
           AND other.requested_region_id=a.requested_region_id
           AND (lower(trim(other.website_email))=lower(trim(e.website_email)) OR other.phone_e164=e.phone_e164)
           AND platform.roster_pair_matches(e,other)) THEN ambiguous:=TRUE; END IF;
      END IF;
    END IF;
    IF lower(trim(e.website_email))=lower(trim(a.website_email)) AND e.phone_e164=a.phone_e164
       AND lower(trim(e.learner_name))<>lower(trim(a.learner_name)) THEN different:=TRUE; END IF;
  END LOOP;
  RETURN CASE WHEN matched>1 OR ambiguous THEN 'ambiguous'
              WHEN matched=0 AND used THEN 'used' WHEN different THEN 'name_differs'
              WHEN matched=1 THEN 'matched' ELSE 'none' END;
END $$;
REVOKE ALL ON FUNCTION admin.pending_roster_hint(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin.pending_roster_hint(UUID) TO qigong_api_runtime;
