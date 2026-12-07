-- Fixed practice minutes per method and a read-only aggregate practice-stats feed for the
-- organisation's website backend (same server-to-server credential as the shared journal).
-- Minutes are derived at read time: no check-in write path changes.

ALTER TABLE core.practice_methods ADD COLUMN standard_minutes SMALLINT
  CHECK (standard_minutes IS NULL OR standard_minutes BETWEEN 1 AND 240);
COMMENT ON COLUMN core.practice_methods.standard_minutes IS
  'Fixed minutes credited once per checked-in day for this leaf method (length of its guided music). NULL = not configured yet.';
-- Lengths of the guided music, rounded to whole minutes (confirmed by the teacher 2026-12-07).
-- sanwo intentionally stays NULL (not credited).
UPDATE core.practice_methods m SET standard_minutes=v.minutes
FROM (VALUES
  ('dayan_chu',11),('dayan_gao',7),('huichun_chu',18),('huichun_zhong',18),
  ('zhengyang_morning',11),('zhengyang_night',12),
  ('wuqinxi_xiong',4),('wuqinxi_he',4),('wuqinxi_yuan',4),('wuqinxi_hu',4),('wuqinxi_lu',5),
  ('guishou_fengxiang_guishuo',8),('guishou_bagua',5),('guishou_qiankun',6),
  ('jinggong_zhoutian',12),('jinggong_songjing',4),('jinggong_qixing',15),
  ('huanghai',13),('liuyin',16),('lotus',11),('heqi',11)
) v(code,minutes) WHERE m.code=v.code;

-- Aggregate-only summary. A selected group method counts as all of its leaf children;
-- each leaf counts once per check-in day. Only active people are counted.
CREATE FUNCTION core.practice_stats_summary(input_today DATE) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH bounds AS (
    SELECT date_trunc('week',input_today)::date week_start,
      make_date(extract(year FROM input_today)::int,1,1) year_start
  ), days AS (
    SELECT c.id,c.person_id,c.practice_date,
      coalesce((SELECT sum(leaf.standard_minutes) FROM core.practice_methods leaf
        WHERE leaf.method_type='leaf' AND EXISTS(
          SELECT 1 FROM core.checkin_method_selections s JOIN core.practice_methods sel ON sel.id=s.practice_method_id
          WHERE s.checkin_id=c.id AND (sel.id=leaf.id OR (sel.method_type='group' AND leaf.parent_id=sel.id)))),0)::int minutes
    FROM core.checkins c JOIN identity.people p ON p.id=c.person_id AND p.status='active', bounds b
    WHERE c.practice_date BETWEEN least(b.week_start,b.year_start) AND input_today
  ), week AS (
    SELECT d.* FROM days d, bounds b WHERE d.practice_date>=b.week_start
  ), ytd AS (
    SELECT d.* FROM days d, bounds b WHERE d.practice_date>=b.year_start
  ), ranked AS (
    SELECT row_number() OVER (ORDER BY count(*) DESC,sum(w.minutes) DESC,w.person_id) position,
      count(*)::int days,sum(w.minutes)::int minutes,nullif(trim(p.public_nickname),'') nickname
    FROM week w JOIN identity.people p ON p.id=w.person_id
    GROUP BY w.person_id,p.public_nickname
  )
  SELECT jsonb_build_object(
    'asOf',input_today,
    'week',(SELECT jsonb_build_object('start',b.week_start,'end',b.week_start+6,
      'practitioners',(SELECT count(DISTINCT person_id)::int FROM week),
      'checkins',(SELECT count(*)::int FROM week),
      'minutes',(SELECT coalesce(sum(minutes),0)::int FROM week)) FROM bounds b),
    'year',(SELECT jsonb_build_object('year',extract(year FROM input_today)::int,
      'practitioners',(SELECT count(DISTINCT person_id)::int FROM ytd),
      'checkins',(SELECT count(*)::int FROM ytd),
      'minutes',(SELECT coalesce(sum(minutes),0)::int FROM ytd))),
    -- Only a self-chosen public nickname is ever returned, and masked; otherwise null.
    'top',(SELECT coalesce(jsonb_agg(jsonb_build_object('rank',r.position,'days',r.days,'minutes',r.minutes,
      'nickname',CASE WHEN r.nickname IS NULL THEN NULL
        WHEN char_length(r.nickname)<=1 THEN r.nickname
        WHEN char_length(r.nickname)=2 THEN left(r.nickname,1)||'◯'
        ELSE left(r.nickname,1)||repeat('◯',char_length(r.nickname)-2)||right(r.nickname,1) END)
      ORDER BY r.position),'[]'::jsonb) FROM ranked r WHERE r.position<=20),
    'methods',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',m.code,'nameZhTw',m.name_zh_tw,'nameEn',m.name_en,
      'standardMinutes',m.standard_minutes) ORDER BY m.sort_order,m.code),'[]'::jsonb)
      FROM core.practice_methods m WHERE m.method_type='leaf' AND m.active)
  )
$$;

CREATE FUNCTION platform.external_practice_stats(input_token TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE credential platform.journal_api_clients%ROWTYPE; now_time TIMESTAMPTZ;
BEGIN
  SELECT * INTO credential FROM platform.journal_api_clients WHERE token_hash=public.digest(input_token,'sha256') FOR UPDATE;
  now_time:=clock_timestamp();
  IF NOT FOUND OR credential.revoked_at IS NOT NULL OR credential.expires_at<=now_time THEN RAISE EXCEPTION 'journal client unauthorized' USING ERRCODE='42501'; END IF;
  IF credential.rate_window<=now_time-INTERVAL '1 minute' THEN credential.rate_used:=0;credential.rate_window:=now_time; END IF;
  IF credential.rate_used>=60 THEN RAISE EXCEPTION 'journal rate limited'; END IF;
  UPDATE platform.journal_api_clients SET rate_window=credential.rate_window,rate_used=credential.rate_used+1 WHERE id=credential.id;
  INSERT INTO audit.events(request_id,action,target_type,target_id,outcome) VALUES(admin.request_id(),'practice_stats.external_read','journal_api_client',credential.id,'success');
  RETURN core.practice_stats_summary((now_time AT TIME ZONE 'Asia/Taipei')::date);
END;
$$;

REVOKE ALL ON FUNCTION core.practice_stats_summary(DATE),platform.external_practice_stats(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.external_practice_stats(TEXT) TO qigong_api_runtime;
