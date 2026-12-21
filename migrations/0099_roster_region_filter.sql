-- A region filter is an exact assignment, not the global roster. Unfiltered
-- requests still use the existing two-argument list function, including on 0098.
CREATE FUNCTION admin.list_learner_roster_region(input_page integer, input_query text, input_region text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  target uuid;
  term text := lower(trim(coalesce(input_query, '')));
  result jsonb;
BEGIN
  IF admin.request_principal_id() IS NULL OR admin.has_permission('learner.roster_import') IS NOT TRUE THEN
    RAISE EXCEPTION 'roster import access denied' USING ERRCODE='42501';
  END IF;
  SELECT id INTO target FROM core.regions
    WHERE code=input_region AND active AND region_type='operational';
  IF target IS NULL OR admin.can_access_roster_region(target) IS NOT TRUE THEN
    RETURN jsonb_build_object('total',0,'entries','[]'::jsonb);
  END IF;

  WITH matches AS MATERIALIZED (
    SELECT e.id,e.updated_at FROM identity.learner_roster_entries e
    WHERE e.region_id=target AND admin.can_access_roster_region(e.region_id)
      AND (term='' OR strpos(lower(e.learner_name),term)>0
        OR strpos(lower(e.phone_e164),term)>0 OR strpos(lower(e.website_email),term)>0
        OR strpos(lower(e.class_name),term)>0)
  ), page_rows AS (
    SELECT id FROM matches ORDER BY updated_at DESC,id DESC
    LIMIT 20 OFFSET (least(1000,greatest(1,input_page))-1)*20
  )
  SELECT jsonb_build_object('total',(SELECT count(*) FROM matches),'entries',
    coalesce(jsonb_agg(jsonb_build_object(
      'id',e.id,'name',e.learner_name,'phone',e.phone_e164,'email',e.website_email,
      'className',e.class_name,'regionCode',r.code,'regionNameZhTw',r.name_zh_tw,
      'regionNameEn',r.name_en,'consumedAt',e.consumed_at,'updatedAt',e.updated_at
    ) ORDER BY e.updated_at DESC,e.id DESC),'[]'::jsonb)) INTO result
    FROM page_rows p JOIN identity.learner_roster_entries e ON e.id=p.id
    JOIN core.regions r ON r.id=e.region_id;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION admin.list_learner_roster_region(integer,text,text) FROM PUBLIC,qigong_worker_runtime;
GRANT EXECUTE ON FUNCTION admin.list_learner_roster_region(integer,text,text) TO qigong_api_runtime;
