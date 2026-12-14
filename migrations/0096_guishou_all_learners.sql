-- Retain the existing owner-only signature and subscriber configuration for upgrades.
-- The legacy batch argument no longer filters statistics. Never compare different scopes.
CREATE OR REPLACE FUNCTION ops.guishou_summary(d date,batch uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
WITH members AS MATERIALIZED (
  SELECT p.id,min((a.decided_at AT TIME ZONE 'Asia/Taipei')::date) joined
  FROM identity.onboarding_applications a
  JOIN identity.people p ON p.id=a.person_id
  WHERE a.status='approved' AND p.status='active'
    AND EXISTS(SELECT 1 FROM identity.person_interaction_channels ch
      JOIN identity.platform_identities i ON i.id=ch.platform_identity_id AND i.person_id=ch.person_id
      WHERE ch.person_id=p.id AND ch.valid_from<=now() AND ch.valid_to IS NULL AND i.revoked_at IS NULL)
    AND EXISTS(SELECT 1 FROM core.person_region_assignments ra WHERE ra.person_id=p.id
      AND ra.assignment_type='primary' AND ra.valid_from<=(now() AT TIME ZONE 'Asia/Taipei')::date
      AND (ra.valid_to IS NULL OR ra.valid_to>(now() AT TIME ZONE 'Asia/Taipei')::date))
  GROUP BY p.id
), days AS MATERIALIZED (
  SELECT c.person_id,c.practice_date,count(DISTINCT m.code) methods
  FROM members p JOIN core.checkins c ON c.person_id=p.id
  LEFT JOIN core.checkin_method_selections s ON s.checkin_id=c.id
  LEFT JOIN core.practice_methods m ON m.id=s.practice_method_id
    AND m.code IN ('guishou_bagua','guishou_fengxiang_guishuo','guishou_qiankun')
  WHERE c.practice_date BETWEEN DATE '2026-12-13' AND d GROUP BY c.person_id,c.practice_date
), runs AS (
  SELECT person_id,practice_date,practice_date-row_number() OVER(PARTITION BY person_id ORDER BY practice_date)::int island
  FROM days WHERE methods=3
), streaks AS (
  SELECT person_id,count(*) FILTER(WHERE island=latest) streak FROM (
    SELECT *,max(island) FILTER(WHERE practice_date=d) OVER(PARTITION BY person_id) latest FROM runs
  ) x GROUP BY person_id
), stats AS (
  SELECT p.joined,t.methods,s.streak,EXISTS(SELECT 1 FROM core.person_practice_badges b
    WHERE b.person_id=p.id AND b.badge_code='challenge_7e9f290d36f74174ba4aa33ea65e9da8'
    AND b.revoked_at IS NULL) awarded
  FROM members p LEFT JOIN days t ON t.person_id=p.id AND t.practice_date=d
  LEFT JOIN streaks s ON s.person_id=p.id
), trend AS (
  SELECT d-n AS trend_date,count(t.person_id) FILTER(WHERE t.methods=3) complete,count(t.person_id) checked
  FROM generate_series(0,least(6,d-DATE '2026-12-13')) n LEFT JOIN days t ON t.practice_date=d-n GROUP BY n
)
SELECT jsonb_build_object('day',d,'dayNumber',d-DATE '2026-12-13'+1,'scope','all-active-v1',
  'members',count(*),'added',count(*) FILTER(WHERE joined=d),'checked',count(methods),
  'full',count(*) FILTER(WHERE methods=3),'partial',count(*) FILTER(WHERE methods IN(1,2)),
  'other',count(*) FILTER(WHERE methods=0),'perfect',count(*) FILTER(WHERE streak=d-DATE '2026-12-13'+1),
  'awarded',count(*) FILTER(WHERE awarded),'interrupted',count(*) FILTER(WHERE streak=0),
  'never',count(*) FILTER(WHERE streak IS NULL),
  'runs',coalesce((SELECT jsonb_object_agg(k,total) FROM (
    SELECT least(streak,18) k,count(*) total FROM stats WHERE streak>0 GROUP BY 1) grouped),'{}'::jsonb),
  'trend',(SELECT jsonb_agg(jsonb_build_object('day',trend_date,'full',complete,'checked',checked) ORDER BY trend_date) FROM trend))
FROM stats;
$$;

CREATE OR REPLACE FUNCTION ops.claim_guishou_digest(is_preview boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE local_now timestamp:=clock_timestamp() AT TIME ZONE 'Asia/Taipei';
  d date:=local_now::date-1; batch uuid; destination text; ticket uuid; report jsonb; previous jsonb;
BEGIN
  IF is_preview IS NULL OR d<DATE '2026-12-13' OR (NOT is_preview AND local_now::time<TIME '08:00') THEN RETURN NULL; END IF;
  SELECT batch_id,recipient INTO batch,destination FROM ops.guishou_target(is_preview);
  IF NOT FOUND OR EXISTS(SELECT 1 FROM ops.guishou_dispatch WHERE preview=is_preview AND (is_preview OR report_day=d)) THEN RETURN NULL; END IF;
  report:=ops.guishou_summary(d,batch);
  IF report->>'scope' IS DISTINCT FROM 'all-active-v1' THEN RAISE EXCEPTION 'unexpected digest scope'; END IF;
  SELECT summary->'trend' INTO previous FROM ops.guishou_dispatch
    WHERE NOT preview AND state='accepted' AND report_day=d-1 AND summary->>'scope'='all-active-v1';
  INSERT INTO ops.guishou_dispatch(report_day,preview,summary) VALUES(d,is_preview,report)
    ON CONFLICT DO NOTHING RETURNING claim_id INTO ticket;
  IF ticket IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('ticket',ticket,'recipient',destination,'report',report,'previous',previous);
END;
$$;
