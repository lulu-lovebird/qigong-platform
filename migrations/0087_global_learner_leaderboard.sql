-- A single calendar for all readers. Practice dates remain the saved local dates.
-- This private helper is called only by the existing authenticated report entry points.
CREATE FUNCTION platform.global_learner_leaderboard(
  provider text, credential text, lang text, period_key text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  viewer uuid;
  viewer_subject text;
  own_name text;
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
  -- A verified profile is not consent to show a nickname to other regions/platforms.
  SELECT CASE provider WHEN 'line' THEN platform.line_public_profile_name(i.id)
                       WHEN 'telegram' THEN t.display_name ELSE w.display_name END
    INTO own_name
    FROM identity.platform_identities i
    JOIN identity.people p ON p.id=i.person_id AND p.status='active'
    JOIN identity.person_interaction_channels ch ON ch.platform_identity_id=i.id AND ch.person_id=p.id
    JOIN identity.onboarding_applications ap ON ap.person_id=p.id AND ap.platform=i.platform
      AND ap.external_subject_id=i.external_subject_id AND ap.status='approved'
    LEFT JOIN platform.telegram_verified_profiles t ON t.identity_id=i.id
    LEFT JOIN platform.whatsapp_verified_profiles w ON w.identity_id=i.id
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
  )
  SELECT jsonb_build_object('scope','global_masked','period',period_key,'start',start_day,'end',anchor,
    'ownRank',(SELECT position FROM ranked WHERE id=viewer),
    'ownDays',coalesce((SELECT days FROM ranked WHERE id=viewer),0),
    'rows',coalesce(jsonb_agg(jsonb_build_object('rank',position,'days',days,'self',id=viewer,
      'label',CASE WHEN id=viewer THEN
        CASE WHEN nullif(trim(own_name),'') IS NULL THEN CASE WHEN lang='en' THEN 'You' ELSE '你' END
             ELSE own_name || CASE WHEN lang='en' THEN ' (you)' ELSE '（你）' END END
        ELSE CASE lang WHEN 'en' THEN 'Anonymous learner ' WHEN 'zh_CN' THEN '匿名学员 ' ELSE '匿名學員 ' END
             || left(encode(public.digest('global-rank:'||period_key||':'||start_day::text||':'||id::text,'sha256'),'hex'),8)
        END) ORDER BY position,id),'[]'::jsonb)) INTO result FROM leaders;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION platform.global_learner_leaderboard(text,text,text,text) FROM PUBLIC,qigong_api_runtime,qigong_worker_runtime;

CREATE OR REPLACE FUNCTION platform.telegram_workspace_report(input_token text,input_view text,input_locale text,input_period text DEFAULT 'month',input_days integer DEFAULT 30,input_month date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM platform.require_privacy_token('telegram',input_token);
  IF input_view='leaderboard' THEN
    RETURN platform.global_learner_leaderboard('telegram',input_token,input_locale,input_period);
  END IF;
  RETURN platform._pre_privacy_telegram_workspace_report($1,$2,$3,$4,$5,$6);
END;
$$;

CREATE OR REPLACE FUNCTION platform.channel_workspace_report(input_platform text,input_credential text,input_view text,input_locale text,input_period text DEFAULT 'month',input_days integer DEFAULT 30,input_month date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF input_view='leaderboard' THEN
    IF input_platform IS NULL OR input_platform NOT IN ('line','whatsapp') THEN RAISE EXCEPTION 'invalid workspace platform'; END IF;
    PERFORM platform.require_privacy_token(input_platform,input_credential);
    RETURN platform.global_learner_leaderboard(input_platform,input_credential,input_locale,input_period);
  END IF;
  RETURN platform._pre_line_profile_channel_workspace_report($1,$2,$3,$4,$5,$6,$7);
END;
$$;
