-- Link check-in people to the organisation website's user accounts and expose per-person
-- practice statistics to the website backend (server-to-server, shared-journal credential).
-- The website sends the signed-in user's own name/email/phone; they are compared with
-- approved onboarding applications and never stored here. Rule (teacher decision
-- 2026-12-07): any 2 of name/email/phone. Ties are never auto-linked; a strictly better
-- match may move an earlier automatic link; admin/self links are never moved.

CREATE TABLE identity.website_links (
  person_id UUID PRIMARY KEY REFERENCES identity.people(id),
  website_user_id TEXT NOT NULL CHECK (website_user_id ~ '^[1-9][0-9]{0,19}$'),
  matched_fields TEXT[] NOT NULL CHECK (matched_fields <@ ARRAY['name','email','phone']::TEXT[]),
  link_source TEXT NOT NULL CHECK (link_source IN ('auto','admin','self')),
  linked_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX website_links_user_idx ON identity.website_links(website_user_id);
ALTER TABLE identity.website_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.website_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON identity.website_links FROM PUBLIC;

-- Name key: drop titles (老師/教練/測試), hyphens and spacing; Latin names compare as
-- sorted lower-case words so "Chen Hui-Ni" equals "Hui-Ni Chen".
CREATE FUNCTION core.learner_name_key(input TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE
    WHEN c.cleaned='' THEN NULL
    WHEN c.cleaned ~ '[a-z]' THEN (SELECT string_agg(t,' ' ORDER BY t)
      FROM regexp_split_to_table(c.cleaned,'[[:space:],.·・]+') t WHERE t<>'')
    ELSE regexp_replace(c.cleaned,'[[:space:],.·・]+','','g') END
  FROM (SELECT trim(replace(regexp_replace(lower(coalesce(input,'')),'老師|老师|教練|教练|測試|测试','','g'),'-','')) cleaned) c
$$;

-- Phone key: E.164. Taiwan local 09xxxxxxxx becomes +8869xxxxxxxx; "+886 09…" drops the
-- trunk 0; other numbers must carry a country code (+ or 00) or they do not match.
CREATE FUNCTION core.learner_phone_key(input TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT regexp_replace(CASE
    WHEN x.d IS NULL OR length(x.d)<8 OR length(x.d)>15 THEN NULL
    WHEN x.plus THEN '+'||x.d
    WHEN x.d ~ '^00' THEN '+'||substr(x.d,3)
    WHEN x.d ~ '^09[0-9]{8}$' THEN '+886'||substr(x.d,2)
    WHEN x.d ~ '^8869[0-9]{8}$' THEN '+'||x.d
    ELSE NULL END,'^\+8860','+886')
  FROM (SELECT nullif(regexp_replace(coalesce(input,''),'[^0-9]','','g'),'') d,
    trim(coalesce(input,'')) LIKE '+%' plus) x
$$;

-- Personal practice statistics over one or more linked people (one website account).
-- Days and streaks count once per date; minutes count each leaf method once per date.
CREATE FUNCTION core.practice_person_stats(input_people UUID[], input_today DATE) RETURNS JSONB
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH own AS (
    SELECT c.id,c.practice_date FROM core.checkins c
    JOIN identity.people p ON p.id=c.person_id AND p.status='active'
    WHERE c.person_id=ANY(input_people) AND c.practice_date<=input_today
  ), leaves AS (
    SELECT DISTINCT o.practice_date,leaf.code,leaf.name_zh_tw,leaf.name_en,leaf.sort_order,leaf.standard_minutes
    FROM own o
    JOIN core.checkin_method_selections s ON s.checkin_id=o.id
    JOIN core.practice_methods sel ON sel.id=s.practice_method_id
    JOIN core.practice_methods leaf ON leaf.method_type='leaf'
      AND (leaf.id=sel.id OR (sel.method_type='group' AND leaf.parent_id=sel.id))
  ), dates AS (
    SELECT DISTINCT practice_date d FROM own
  ), runs AS (
    SELECT max(i.d) last_day,count(*)::int run_length FROM (
      SELECT d,d-(row_number() OVER (ORDER BY d))::int grp FROM dates) i GROUP BY i.grp
  ), bounds AS (
    SELECT date_trunc('week',input_today)::date week_start,
      make_date(extract(year FROM input_today)::int,1,1) year_start
  )
  SELECT jsonb_build_object(
    'asOf',input_today,
    'totalDays',(SELECT count(*)::int FROM dates),
    'weekDays',(SELECT count(*)::int FROM dates,bounds b WHERE d>=b.week_start),
    'yearDays',(SELECT count(*)::int FROM dates,bounds b WHERE d>=b.year_start),
    'firstPracticeDate',(SELECT min(d) FROM dates),
    'lastPracticeDate',(SELECT max(d) FROM dates),
    'currentStreak',coalesce((SELECT run_length FROM runs WHERE last_day>=input_today-1),0),
    'longestStreak',coalesce((SELECT max(run_length) FROM runs),0),
    'minutes',(SELECT jsonb_build_object(
      'today',coalesce(sum(l.standard_minutes) FILTER (WHERE l.practice_date=input_today),0)::int,
      'week',coalesce(sum(l.standard_minutes) FILTER (WHERE l.practice_date>=b.week_start),0)::int,
      'year',coalesce(sum(l.standard_minutes) FILTER (WHERE l.practice_date>=b.year_start),0)::int,
      'total',coalesce(sum(l.standard_minutes),0)::int) FROM bounds b LEFT JOIN leaves l ON TRUE GROUP BY b.week_start,b.year_start),
    'methods',(SELECT coalesce(jsonb_agg(jsonb_build_object('code',m.code,'nameZhTw',m.name_zh_tw,
      'nameEn',m.name_en,'days',m.days,'minutes',m.minutes) ORDER BY m.sort_order,m.code),'[]'::jsonb)
      FROM (SELECT code,name_zh_tw,name_en,sort_order,count(*)::int days,
        coalesce(sum(standard_minutes),0)::int minutes FROM leaves
        GROUP BY code,name_zh_tw,name_en,sort_order) m)
  )
$$;

CREATE FUNCTION platform.external_practice_person(input_token TEXT,input_website_user TEXT,
  input_name TEXT,input_email TEXT,input_phone TEXT) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE credential platform.journal_api_clients%ROWTYPE; now_time TIMESTAMPTZ;
  key_name TEXT; key_email TEXT; key_phone TEXT;
  best_person UUID; best_fields TEXT[]; best_count INTEGER; best_tied BOOLEAN;
  current_link identity.website_links%ROWTYPE; match_status TEXT; linked_people UUID[];
BEGIN
  SELECT * INTO credential FROM platform.journal_api_clients WHERE token_hash=public.digest(input_token,'sha256') FOR UPDATE;
  now_time:=clock_timestamp();
  IF NOT FOUND OR credential.revoked_at IS NOT NULL OR credential.expires_at<=now_time THEN RAISE EXCEPTION 'journal client unauthorized' USING ERRCODE='42501'; END IF;
  IF credential.rate_window<=now_time-INTERVAL '1 minute' THEN credential.rate_used:=0;credential.rate_window:=now_time; END IF;
  IF credential.rate_used>=60 THEN RAISE EXCEPTION 'journal rate limited'; END IF;
  UPDATE platform.journal_api_clients SET rate_window=credential.rate_window,rate_used=credential.rate_used+1 WHERE id=credential.id;
  IF input_website_user IS NULL OR input_website_user !~ '^[1-9][0-9]{0,19}$'
    OR length(coalesce(input_name,''))>200 OR length(coalesce(input_email,''))>320 OR length(coalesce(input_phone,''))>40
    THEN RAISE EXCEPTION 'invalid practice person query'; END IF;

  key_name:=core.learner_name_key(input_name);
  key_email:=nullif(lower(trim(coalesce(input_email,''))),'');
  key_phone:=core.learner_phone_key(input_phone);

  WITH candidates AS (
    SELECT a.person_id,array_remove(ARRAY[
      CASE WHEN key_name IS NOT NULL AND bool_or(core.learner_name_key(a.learner_name)=key_name) THEN 'name' END,
      CASE WHEN key_email IS NOT NULL AND bool_or(lower(trim(a.website_email))=key_email) THEN 'email' END,
      CASE WHEN key_phone IS NOT NULL AND bool_or(core.learner_phone_key(a.phone_e164)=key_phone) THEN 'phone' END
    ],NULL) fields
    FROM identity.onboarding_applications a
    JOIN identity.people p ON p.id=a.person_id AND p.status='active'
    WHERE a.status='approved'
      AND (lower(trim(a.website_email))=key_email OR core.learner_phone_key(a.phone_e164)=key_phone
        OR core.learner_name_key(a.learner_name)=key_name)
    GROUP BY a.person_id
  ), scored AS (
    SELECT person_id,fields,cardinality(fields) n,
      count(*) OVER (PARTITION BY cardinality(fields)) same,
      rank() OVER (ORDER BY cardinality(fields) DESC) rnk
    FROM candidates
  )
  SELECT person_id,fields,n,same>1 INTO best_person,best_fields,best_count,best_tied
  FROM scored WHERE rnk=1 ORDER BY person_id LIMIT 1;

  match_status:='no_match';
  IF best_person IS NOT NULL AND best_count>=2 THEN
    IF best_tied THEN
      match_status:='ambiguous';
    ELSE
      INSERT INTO identity.website_links(person_id,website_user_id,matched_fields,link_source)
      VALUES(best_person,input_website_user,best_fields,'auto') ON CONFLICT (person_id) DO NOTHING;
      SELECT * INTO current_link FROM identity.website_links WHERE person_id=best_person FOR UPDATE;
      IF current_link.website_user_id=input_website_user THEN
        match_status:='linked';
      ELSIF current_link.link_source='auto' AND cardinality(current_link.matched_fields)<best_count THEN
        UPDATE identity.website_links SET website_user_id=input_website_user,matched_fields=best_fields,linked_at=now_time
        WHERE person_id=best_person;
        match_status:='linked';
      ELSE
        match_status:='conflict';
      END IF;
    END IF;
  END IF;

  SELECT array_agg(l.person_id ORDER BY l.person_id) INTO linked_people
  FROM identity.website_links l JOIN identity.people p ON p.id=l.person_id AND p.status='active'
  WHERE l.website_user_id=input_website_user;

  INSERT INTO audit.events(request_id,action,target_type,target_id,outcome,metadata)
  VALUES(admin.request_id(),'practice_person.external_read','journal_api_client',credential.id,'success',
    jsonb_build_object('match',match_status,'linked',linked_people IS NOT NULL));

  RETURN jsonb_build_object(
    'linked',linked_people IS NOT NULL,
    'match',match_status,
    'stats',CASE WHEN linked_people IS NULL THEN NULL
      ELSE core.practice_person_stats(linked_people,(now_time AT TIME ZONE 'Asia/Taipei')::date) END);
END;
$$;

REVOKE ALL ON FUNCTION core.learner_name_key(TEXT),core.learner_phone_key(TEXT),
  core.practice_person_stats(UUID[],DATE),
  platform.external_practice_person(TEXT,TEXT,TEXT,TEXT,TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.external_practice_person(TEXT,TEXT,TEXT,TEXT,TEXT) TO qigong_api_runtime;
