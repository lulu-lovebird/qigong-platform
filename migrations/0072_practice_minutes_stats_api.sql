-- Fixed practice minutes per method and a read-only aggregate practice-stats feed for the
-- organisation's website backend. The website authenticates as an Authgear machine-to-machine
-- (client credentials) client; the API verifies the JWT and SQL authorizes the matching
-- admin.principals row through an explicit, non-delegable website_integration grant.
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

-- Website integration identity: an Authgear M2M client provisioned as an admin principal by a
-- controlled operator (docs/operations/website-integration.md). The role carries no admin
-- permission other than reading practice statistics, and is not offered by the grant UI.
INSERT INTO admin.roles(code,description) VALUES
  ('website_integration','Server-to-server website backend (Authgear M2M client); practice statistics only');
INSERT INTO admin.permissions(code,description) VALUES
  ('practice.website_read','Read aggregate and linked-learner practice statistics for the website backend');
INSERT INTO admin.role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM admin.roles r CROSS JOIN admin.permissions p
WHERE r.code='website_integration' AND p.code='practice.website_read';

CREATE TABLE platform.website_integration_usage (
  principal_id UUID PRIMARY KEY REFERENCES admin.principals(id),
  rate_window TIMESTAMPTZ NOT NULL,
  rate_used INTEGER NOT NULL CHECK (rate_used>=0)
);
ALTER TABLE platform.website_integration_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.website_integration_usage FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform.website_integration_usage FROM PUBLIC;

-- Internal: issuer/subject come from an Authgear JWT the API has already verified (signature,
-- issuer, audience = website API resource, allowed client, scope, expiry). SQL stays
-- authoritative for principal status and grant validity; nothing is cached.
CREATE FUNCTION platform.website_integration_principal(input_issuer TEXT,input_subject TEXT) RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE principal UUID; now_time TIMESTAMPTZ:=clock_timestamp(); used INTEGER;
BEGIN
  SELECT p.id INTO principal FROM admin.principals p
  WHERE p.oidc_issuer=input_issuer AND p.oidc_subject=input_subject AND p.status='active'
    AND EXISTS(SELECT 1 FROM admin.role_grants g
      JOIN admin.role_permissions rp ON rp.role_id=g.role_id
      JOIN admin.permissions perm ON perm.id=rp.permission_id AND perm.code='practice.website_read'
      WHERE g.principal_id=p.id AND g.scope_type='global'
        AND g.valid_from<=now_time AND (g.valid_to IS NULL OR g.valid_to>now_time));
  IF principal IS NULL THEN RAISE EXCEPTION 'website integration unauthorized' USING ERRCODE='42501'; END IF;
  INSERT INTO platform.website_integration_usage AS u(principal_id,rate_window,rate_used)
  VALUES(principal,now_time,1)
  ON CONFLICT(principal_id) DO UPDATE SET
    rate_window=CASE WHEN u.rate_window<=now_time-INTERVAL '1 minute' THEN now_time ELSE u.rate_window END,
    rate_used=CASE WHEN u.rate_window<=now_time-INTERVAL '1 minute' THEN 1 ELSE u.rate_used+1 END
  RETURNING rate_used INTO used;
  IF used>120 THEN RAISE EXCEPTION 'website integration rate limited'; END IF;
  RETURN principal;
END;
$$;

CREATE FUNCTION platform.website_practice_stats(input_issuer TEXT,input_subject TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE principal UUID;
BEGIN
  principal:=platform.website_integration_principal(input_issuer,input_subject);
  INSERT INTO audit.events(request_id,actor_principal_id,action,target_type,outcome)
  VALUES(admin.request_id(),principal,'practice_stats.website_read','practice_stats','success');
  RETURN core.practice_stats_summary((clock_timestamp() AT TIME ZONE 'Asia/Taipei')::date);
END;
$$;

REVOKE ALL ON FUNCTION core.practice_stats_summary(DATE),
  platform.website_integration_principal(TEXT,TEXT),
  platform.website_practice_stats(TEXT,TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.website_practice_stats(TEXT,TEXT) TO qigong_api_runtime;
