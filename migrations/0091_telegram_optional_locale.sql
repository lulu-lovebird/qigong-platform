CREATE FUNCTION platform.find_identity_locale(input_platform TEXT, input_subject TEXT)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT locale
  FROM platform.identity_preferences
  WHERE platform = input_platform
    AND external_subject_id = input_subject
  LIMIT 1
$$;

-- Remove even migration-owner default-ACL residue, on this function only.
REVOKE ALL ON FUNCTION platform.find_identity_locale(TEXT, TEXT) FROM PUBLIC;
DO $$
DECLARE grantee_name TEXT;
BEGIN
  FOR grantee_name IN
    SELECT r.rolname
    FROM pg_proc p, aclexplode(p.proacl) a
    JOIN pg_roles r ON r.oid = a.grantee
    WHERE p.oid = 'platform.find_identity_locale(text,text)'::regprocedure
      AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION platform.find_identity_locale(TEXT,TEXT) FROM %I', grantee_name);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION platform.find_identity_locale(TEXT, TEXT) TO qigong_api_runtime;
