-- A single calendar for all readers. Practice dates remain the saved local dates.
-- This private helper is called only by the existing authenticated report entry points.
CREATE OR REPLACE FUNCTION platform.global_learner_leaderboard(
  provider text, credential text, lang text, period_key text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  viewer uuid;
  viewer_subject text;
  anchor date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Taipei')::date;
  start_day date;
  result jsonb;
BEGIN
  viewer := CASE WHEN provider = 'telegram' THEN platform.practice_person(provider,credential)
                 ELSE platform.channel_workspace_person(provider,credential) END;
  IF lang IS NULL OR lang NOT IN ('zh_TW','zh_CN','en') OR period_key IS NULL
     OR period_key NOT IN ('week','month','quarter','year','all') THEN
    RAISE EXCEPTION 'invalid workspace query';
  END IF;
  start_day := CASE WHEN period_key='all' THEN DATE '2000-01-01'
                    ELSE date_trunc(period_key,anchor::timestamp)::date END;
  viewer_subject := platform.privacy_credential_subject(provider,credential);
  PERFORM 1 FROM identity.platform_identities i
    JOIN identity.people p ON p.id=i.person_id AND p.status='active'
    JOIN identity.person_interaction_channels ch ON ch.platform_identity_id=i.id AND ch.person_id=p.id
    JOIN identity.onboarding_applications ap ON ap.person_id=p.id AND ap.platform=i.platform
      AND ap.external_subject_id=i.external_subject_id AND ap.status='approved'
    WHERE p.id=viewer AND i.platform=provider AND i.external_subject_id=viewer_subject
      AND i.revoked_at IS NULL AND ch.valid_from<=CURRENT_TIMESTAMP AND ch.valid_to IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'practice identity unavailable'; END IF;
  IF NOT EXISTS (SELECT 1 FROM core.person_region_assignments a WHERE a.person_id=viewer
      AND a.assignment_type='primary' AND a.valid_from<=anchor AND (a.valid_to IS NULL OR a.valid_to>anchor)) THEN
    RAISE EXCEPTION 'workspace region unavailable';
  END IF;

  WITH counts AS (
    SELECT p.id, count(DISTINCT c.practice_date)::integer AS days
    FROM identity.people p JOIN core.checkins c ON c.person_id=p.id
    WHERE p.status='active' AND c.practice_date BETWEEN start_day AND anchor
      AND EXISTS (SELECT 1 FROM core.person_region_assignments a WHERE a.person_id=p.id
        AND a.assignment_type='primary' AND a.valid_from<=anchor AND (a.valid_to IS NULL OR a.valid_to>anchor))
      AND EXISTS (
        SELECT 1 FROM identity.platform_identities i
        JOIN identity.person_interaction_channels ch ON ch.platform_identity_id=i.id AND ch.person_id=p.id
        JOIN identity.onboarding_applications ap ON ap.person_id=p.id AND ap.platform=i.platform
          AND ap.external_subject_id=i.external_subject_id AND ap.status='approved'
        WHERE i.person_id=p.id AND i.platform IN ('line','telegram','whatsapp') AND i.revoked_at IS NULL
          AND ch.valid_from<=CURRENT_TIMESTAMP AND ch.valid_to IS NULL)
    GROUP BY p.id
  ), ranked AS (
    SELECT id,days,rank() OVER (ORDER BY days DESC)::integer AS position FROM counts
  ), leaders AS (
    SELECT * FROM ranked ORDER BY position,id LIMIT 30
  ), profiles AS MATERIALIZED (
    -- There is at most one open interaction channel per person. Resolve only the
    -- visible 30, using each learner's active source, not the viewer's platform.
    SELECT l.id, i.external_subject_id,
      platform.privacy_status(i.platform,i.external_subject_id) AS privacy,
      CASE i.platform
      WHEN 'line' THEN btrim(lp.display_name)
      WHEN 'telegram' THEN btrim(tp.display_name)
      WHEN 'whatsapp' THEN btrim(wp.display_name)
    END AS nickname
    FROM leaders l
    JOIN identity.person_interaction_channels ch ON ch.person_id=l.id
      AND ch.valid_from<=CURRENT_TIMESTAMP AND ch.valid_to IS NULL
    JOIN identity.platform_identities i ON i.id=ch.platform_identity_id AND i.person_id=l.id
      AND i.revoked_at IS NULL
    LEFT JOIN platform.line_verified_profiles lp ON lp.identity_id=i.id
    LEFT JOIN platform.telegram_verified_profiles tp ON tp.identity_id=i.id
    LEFT JOIN platform.whatsapp_verified_profiles wp ON wp.identity_id=i.id
  ), labelled AS (
    SELECT l.*, CASE WHEN p.privacy @> '{"required":false,"unavailable":false}'::jsonb
      AND p.nickname<>'' AND lower(p.nickname)<>lower(p.external_subject_id)
      AND p.nickname !~ '[^[:space:]@]+@[^[:space:]@]+'
      AND regexp_replace(normalize(p.nickname,NFKC),'[^0-9]','','g') !~ '[0-9]{7}'
      THEN p.nickname END AS nickname
    FROM leaders l LEFT JOIN profiles p ON p.id=l.id
  )
  SELECT jsonb_build_object('scope','global_source_nicknames','period',period_key,'start',start_day,'end',anchor,
    'ownRank',(SELECT position FROM ranked WHERE id=viewer),
    'ownDays',coalesce((SELECT days FROM ranked WHERE id=viewer),0),
    'rows',coalesce(jsonb_agg(jsonb_build_object('rank',position,'days',days,'self',id=viewer,
      'label',CASE WHEN id=viewer THEN
        CASE WHEN nullif(trim(nickname),'') IS NULL THEN CASE WHEN lang='en' THEN 'You' ELSE '你' END
             ELSE nickname || CASE WHEN lang='en' THEN ' (you)' ELSE '（你）' END END
        WHEN nickname IS NOT NULL THEN nickname
        ELSE CASE lang WHEN 'en' THEN 'Anonymous learner ' WHEN 'zh_CN' THEN '匿名学员 ' ELSE '匿名學員 ' END
             || left(encode(public.digest('global-rank:'||period_key||':'||start_day::text||':'||id::text,'sha256'),'hex'),8)
        END) ORDER BY position,id),'[]'::jsonb)) INTO result FROM labelled;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION platform.global_learner_leaderboard(text,text,text,text) FROM PUBLIC,qigong_api_runtime,qigong_worker_runtime;
