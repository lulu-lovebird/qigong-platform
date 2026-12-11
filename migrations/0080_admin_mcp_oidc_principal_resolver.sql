-- 0080_admin_mcp_oidc_principal_resolver.sql
-- Adds a narrow SECURITY DEFINER helper so qigong_api_runtime (called via withRequestContext)
-- can verify whether an Authgear OIDC (issuer, subject) maps to an active global super_admin
-- principal under FORCE ROW LEVEL SECURITY on admin.principals / admin.role_grants / admin.roles.

CREATE FUNCTION admin.mcp_resolve_super_admin(p_issuer TEXT, p_subject TEXT)
RETURNS TABLE(id UUID, status TEXT, role_code TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF p_issuer IS NULL OR length(trim(p_issuer)) = 0
     OR p_subject IS NULL OR length(trim(p_subject)) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT p.id, p.status::text, r.code::text AS role_code
  FROM admin.principals p
  JOIN admin.role_grants g ON g.principal_id = p.id
  JOIN admin.roles r ON r.id = g.role_id
  WHERE p.oidc_issuer = p_issuer
    AND p.oidc_subject = p_subject
    AND p.status = 'active'
    AND r.code = 'super_admin'
    AND g.scope_type = 'global'
    AND g.valid_from <= clock_timestamp()
    AND (g.valid_to IS NULL OR g.valid_to > clock_timestamp())
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION admin.mcp_resolve_super_admin(TEXT, TEXT)
FROM PUBLIC, qigong_worker_runtime;

GRANT EXECUTE ON FUNCTION admin.mcp_resolve_super_admin(TEXT, TEXT)
TO qigong_api_runtime;
