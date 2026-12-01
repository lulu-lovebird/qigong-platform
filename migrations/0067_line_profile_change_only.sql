-- verified_at tracks verification of the stored name, not login or authorization freshness.
-- Keep the existing owner, ACL, and API contract; no backfill or profile reads granted.
CREATE OR REPLACE FUNCTION platform.refresh_verified_line_profile(input_subject TEXT,input_name TEXT) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE ident UUID; previous TEXT; normalized TEXT:=trim(input_name);
BEGIN
 IF input_subject IS NULL OR input_subject !~ '^U[0-9a-f]{32}$' OR input_name IS NULL OR length(normalized) NOT BETWEEN 1 AND 150 OR input_name ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'invalid verified LINE profile'; END IF;
 SELECT i.id,n.display_name INTO ident,previous FROM identity.platform_identities i
 JOIN identity.people p ON p.id=i.person_id LEFT JOIN platform.line_verified_profiles n ON n.identity_id=i.id
 WHERE i.platform='line' AND i.external_subject_id=input_subject AND i.revoked_at IS NULL AND p.status='active';
 IF NOT FOUND THEN RETURN FALSE; END IF;
 IF previous=normalized THEN RETURN TRUE; END IF;
 -- Only a potential change takes the original identity lock. Recheck eligibility and
 -- compare the current stored name at the write, including after a concurrent insert.
 PERFORM 1 FROM identity.platform_identities i JOIN identity.people p ON p.id=i.person_id
 WHERE i.id=ident AND i.platform='line' AND i.external_subject_id=input_subject AND i.revoked_at IS NULL AND p.status='active' FOR UPDATE OF i;
 IF NOT FOUND THEN RETURN FALSE; END IF;
 INSERT INTO platform.line_verified_profiles AS n(identity_id,display_name) VALUES(ident,normalized)
 ON CONFLICT(identity_id) DO UPDATE SET display_name=EXCLUDED.display_name,verified_at=clock_timestamp()
 WHERE n.display_name IS DISTINCT FROM EXCLUDED.display_name;
 IF FOUND THEN
  INSERT INTO audit.events(request_id,action,target_type,target_id,outcome,metadata) VALUES(admin.request_id(),'line.profile_refresh','platform_identity',ident::text,'success',jsonb_build_object('nameChanged',TRUE));
 END IF;
 RETURN TRUE;
END$$;
