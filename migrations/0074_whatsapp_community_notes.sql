-- Only newly disclosed WhatsApp reflections. No publication, consent, or origin backfill.
-- Existing LINE/Telegram save and receipt semantics remain behind their sealed facade.
DO $$
DECLARE signature REGPROCEDURE; definition TEXT; updated TEXT;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'core.capture_community_note_origin()'::regprocedure,
    'core.publish_community_note(uuid)'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(signature);
    updated := replace(definition, 'platform IN(''line'',''telegram'')', 'platform IN(''line'',''telegram'',''whatsapp'')');
    IF updated = definition THEN RAISE EXCEPTION 'unexpected community platform definition: %', signature; END IF;
    EXECUTE updated;
  END LOOP;
  -- Schema-73 WhatsApp publications have no community origin to carry manual_controlled.
  -- Conservatively retain any such row, including its external/visibility choices.
  -- The deferred privacy-origin refresh must respect this too: guarding adoption alone
  -- still lets it overwrite an active manual snapshot when the save commits.
  definition := pg_get_functiondef('core.refresh_default_publication()'::regprocedure);
  updated := replace(definition,
    'IF prior.id IS NOT NULL AND NOT prior.active THEN RETURN NULL;END IF;',
    'IF prior.id IS NOT NULL AND (NOT prior.active OR EXISTS(SELECT 1 FROM identity.platform_identities WHERE id=entry.submitted_via_identity_id AND platform=''whatsapp'')) THEN RETURN NULL;END IF;');
  IF updated = definition THEN RAISE EXCEPTION 'unexpected default publication definition'; END IF;
  EXECUTE updated;
END$$;

ALTER FUNCTION platform.community_workspace_save(TEXT,TEXT,UUID,DATE,INTEGER,TEXT[],TEXT,UUID[],TEXT)
  RENAME TO _pre_whatsapp_community_workspace_save;
REVOKE ALL ON FUNCTION platform._pre_whatsapp_community_workspace_save(TEXT,TEXT,UUID,DATE,INTEGER,TEXT[],TEXT,UUID[],TEXT)
  FROM PUBLIC,qigong_api_runtime,qigong_worker_runtime;

CREATE FUNCTION platform.community_workspace_save(
  input_platform TEXT,input_credential TEXT,input_request UUID,input_date DATE,input_version INTEGER,
  input_methods TEXT[],input_note TEXT,input_tags UUID[],input_notice TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  owner UUID; ident UUID; practice UUID; before_practice UUID; before_identity UUID;
  before_note TEXT; before_version INTEGER; response JSONB; mode TEXT; was_replay BOOLEAN;
  saved_notice TEXT:=current_setting('qigong.community_notice',TRUE);
  saved_cause TEXT:=current_setting('qigong.achievement_cause',TRUE);
  before_badges JSONB; new_badges JSONB;
BEGIN
  IF input_platform IS DISTINCT FROM 'whatsapp' THEN
    RETURN platform._pre_whatsapp_community_workspace_save(input_platform,input_credential,input_request,input_date,input_version,input_methods,input_note,input_tags,input_notice);
  END IF;
  IF input_notice IS NOT NULL AND input_notice<>'student-community-notes-v1' THEN
    RAISE EXCEPTION 'invalid community notice';
  END IF;
  -- Never interpret a WhatsApp credential as a raw subject. This verifies live link/session,
  -- learner eligibility and privacy through the existing browser-aware workspace facade.
  owner:=platform.channel_workspace_person('whatsapp',input_credential);
  PERFORM pg_advisory_xact_lock(hashtextextended('community-note:'||owner::text,0));
  PERFORM 1 FROM identity.people WHERE id=owner FOR UPDATE;
  IF NOT FOUND OR platform.channel_workspace_person('whatsapp',input_credential) IS DISTINCT FROM owner THEN
    RAISE EXCEPTION 'practice identity unavailable';
  END IF;
  ident:=platform.channel_workspace_identity('whatsapp',input_credential,owner);
  SELECT EXISTS(SELECT 1 FROM ops.channel_practice_requests WHERE identity_id=ident AND request_id=input_request) INTO was_replay;
  SELECT c.id,c.submitted_via_identity_id,coalesce(n.practice_note,''),coalesce(v.revision,0)
    INTO before_practice,before_identity,before_note,before_version
    FROM core.checkins c LEFT JOIN core.checkin_notes n ON n.checkin_id=c.id
    LEFT JOIN platform.telegram_practice_versions v ON v.checkin_id=c.id
    WHERE c.person_id=owner AND c.practice_date=input_date;
  IF NOT was_replay THEN
    PERFORM ops._evaluate_achievement_person(owner,TRUE);
    before_badges:=core._practice_receipt_badge_keys(owner);
  END IF;
  -- A retry without disclosure cannot create an origin; neither can a WhatsApp correction
  -- adopt a record submitted by a different linked identity/channel.
  PERFORM set_config('qigong.community_notice',CASE WHEN NOT was_replay AND (before_practice IS NULL OR before_identity=ident) THEN coalesce(input_notice,'') ELSE '' END,TRUE);
  -- Always enter the old save, even on replay: its fingerprint/auth/version checks govern.
  response:=platform.channel_workspace_save('whatsapp',input_credential,input_request,input_date,input_version,input_methods,input_note,input_tags);
  practice:=(response->>'checkinId')::uuid;
  IF NOT was_replay THEN
    PERFORM ops._evaluate_achievement_person(owner,FALSE);
    new_badges:=core._practice_receipt_new_badges(owner,before_badges,
      platform.get_identity_locale('whatsapp',platform.whatsapp_link_subject(input_credential,'checkin')));
    response:=response||jsonb_build_object('unlockedBadges',new_badges);
  END IF;
  -- WhatsApp has no practice receipt. Never look up or enqueue a LINE/TG receipt.
  response:=response||jsonb_build_object('receiptQueued',FALSE,'receiptDelivery','none');
  IF NOT was_replay AND input_notice IS NOT NULL
     AND EXISTS(SELECT 1 FROM core.checkins WHERE id=practice AND person_id=owner AND submitted_via_identity_id=ident) THEN
    -- New text on an older, empty record is new content only when no publication
    -- choice exists. A legacy publication/withdrawal without an origin stays manual.
    IF before_practice=practice AND trim(coalesce(before_note,''))='' AND trim(coalesce(input_note,''))<>''
       AND before_version=input_version AND (response->>'version')::integer>before_version
       AND NOT EXISTS(SELECT 1 FROM core.journal_publications WHERE checkin_id=practice) THEN
      INSERT INTO core.community_note_origins(checkin_id,notice_version) VALUES(practice,input_notice) ON CONFLICT(checkin_id) DO NOTHING;
    END IF;
    IF input_note IS NOT NULL AND (response->>'version')::integer=(SELECT revision FROM platform.telegram_practice_versions WHERE checkin_id=practice)
       AND (platform.journal_source(practice)->>'note') IS NOT DISTINCT FROM input_note THEN
      IF trim(input_note)<>'' THEN PERFORM platform.require_reflection_consent('whatsapp',input_credential); END IF;
      PERFORM core.publish_community_note(practice);
    END IF;
  END IF;
  IF input_notice IS NOT NULL THEN
    SELECT CASE WHEN before_identity IS NOT NULL AND before_identity<>ident THEN 'manual' WHEN o.checkin_id IS NULL THEN CASE WHEN EXISTS(SELECT 1 FROM core.journal_publications WHERE checkin_id=practice) THEN 'manual' ELSE 'legacy_private' END WHEN o.manual_controlled THEN 'manual' ELSE 'automatic' END
      INTO mode FROM (SELECT practice id) target LEFT JOIN core.community_note_origins o ON o.checkin_id=target.id;
    response:=response||jsonb_build_object('communitySharing',mode,'communityShared',EXISTS(
      SELECT 1 FROM core.journal_publications WHERE checkin_id=practice AND active AND share_note AND trim(note_snapshot)<>''));
  END IF;
  IF NOT was_replay THEN
    UPDATE ops.channel_practice_requests SET result=response WHERE identity_id=ident AND request_id=input_request;
  END IF;
  PERFORM set_config('qigong.community_notice',coalesce(saved_notice,''),TRUE);
  PERFORM set_config('qigong.achievement_cause',coalesce(saved_cause,''),TRUE);
  RETURN response;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('qigong.community_notice',coalesce(saved_notice,''),TRUE);
  PERFORM set_config('qigong.achievement_cause',coalesce(saved_cause,''),TRUE);
  RAISE;
END$$;
REVOKE ALL ON FUNCTION platform.community_workspace_save(TEXT,TEXT,UUID,DATE,INTEGER,TEXT[],TEXT,UUID[],TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.community_workspace_save(TEXT,TEXT,UUID,DATE,INTEGER,TEXT[],TEXT,UUID[],TEXT) TO qigong_api_runtime;
