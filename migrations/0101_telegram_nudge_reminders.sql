-- Add opt-out Telegram missed-day nudges (20:00-22:00 local time) and welcome check-in nudge.
-- Never sends when the learner has already checked in today or has an explicit daily reminder on.
ALTER TABLE platform.telegram_reminder_settings
  ADD COLUMN nudge_enabled BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE ops.telegram_reminders
  DROP CONSTRAINT telegram_reminders_kind_check;

ALTER TABLE ops.telegram_reminders
  ADD CONSTRAINT telegram_reminders_kind_check
  CHECK (kind IN ('daily', 'preview', 'missed_1d', 'missed_2d', 'welcome_checkin'));

CREATE OR REPLACE FUNCTION platform.telegram_reminder_command(
  input_update BIGINT,
  input_subject TEXT,
  input_action TEXT,
  input_value TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  ident UUID;
  target UUID;
  pref platform.telegram_reminder_settings;
  old platform.telegram_reminder_updates;
  finger BYTEA;
  result JSONB;
  preview BOOLEAN := FALSE;
BEGIN
  IF input_update IS NULL OR input_update < 0 OR input_subject IS NULL
     OR input_subject !~ '^[0-9]{1,20}$'
     OR input_action IS NULL
     OR input_action NOT IN ('read', 'on', 'off', 'nudge_on', 'nudge_off', 'hour', 'timezone', 'preview') THEN
    RAISE EXCEPTION 'invalid reminder command';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('telegram-reminder-update:' || input_update, 0));
  finger := public.digest(jsonb_build_array(input_action, input_value)::text, 'sha256');
  SELECT * INTO old FROM platform.telegram_reminder_updates WHERE update_id = input_update;
  IF FOUND THEN
    IF old.subject_hash <> platform.privacy_subject_hash('telegram', input_subject)
       OR old.fingerprint <> finger THEN
      RAISE EXCEPTION 'reminder update conflict';
    END IF;
    RETURN old.result || jsonb_build_object('replayed', TRUE);
  END IF;
  SELECT id, person_id INTO ident, target
  FROM identity.platform_identities
  WHERE platform = 'telegram' AND external_subject_id = input_subject;
  IF ident IS NULL THEN
    RAISE EXCEPTION 'reminder access unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM identity.people WHERE id = target FOR UPDATE;
  IF input_action NOT IN ('off', 'nudge_off')
     AND platform.telegram_reminder_identity(input_subject) IS DISTINCT FROM ident THEN
    RAISE EXCEPTION 'reminder access unavailable' USING ERRCODE = '42501';
  END IF;
  INSERT INTO platform.telegram_reminder_settings(person_id, timezone)
  SELECT id, practice_timezone FROM identity.people WHERE id = target
  ON CONFLICT DO NOTHING;
  SELECT * INTO pref FROM platform.telegram_reminder_settings WHERE person_id = target FOR UPDATE;
  IF input_action = 'hour' THEN
    IF input_value IS NULL OR input_value !~ '^[0-9]{1,2}$'
       OR input_value::integer NOT BETWEEN 0 AND 23 THEN
      RAISE EXCEPTION 'invalid reminder hour';
    END IF;
    pref.hour := input_value::integer;
    pref.enabled := TRUE;
  ELSIF input_action = 'timezone' THEN
    IF input_value IS NULL OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = input_value) THEN
      RAISE EXCEPTION 'invalid reminder timezone';
    END IF;
    pref.timezone := input_value;
  ELSIF input_action IN ('on', 'off') THEN
    pref.enabled := input_action = 'on';
  ELSIF input_action IN ('nudge_on', 'nudge_off') THEN
    pref.nudge_enabled := input_action = 'nudge_on';
  ELSIF input_action = 'preview' THEN
    IF pref.last_preview_at > clock_timestamp() - INTERVAL '5 minutes' THEN
      RAISE EXCEPTION 'reminder preview rate limited';
    END IF;
    UPDATE platform.telegram_reminder_settings
    SET last_preview_at = clock_timestamp()
    WHERE person_id = target;
    INSERT INTO ops.telegram_reminders(person_id, identity_id, dedup_key, kind, settings_revision, locale, expires_at)
    VALUES (
      target,
      ident,
      'preview:' || input_update,
      'preview',
      pref.revision,
      platform.get_identity_locale('telegram', input_subject),
      clock_timestamp() + INTERVAL '5 minutes'
    );
    preview := TRUE;
  END IF;
  IF input_action IN ('on', 'off', 'nudge_on', 'nudge_off', 'hour', 'timezone') THEN
    UPDATE platform.telegram_reminder_settings
    SET enabled = pref.enabled,
        nudge_enabled = pref.nudge_enabled,
        hour = pref.hour,
        timezone = pref.timezone,
        revision = revision + 1,
        updated_at = clock_timestamp()
    WHERE person_id = target
    RETURNING * INTO pref;
    UPDATE ops.telegram_reminders
    SET status = 'cancelled', lease_id = NULL, leased_until = NULL
    WHERE person_id = target AND status IN ('pending', 'sending');
    INSERT INTO audit.events(request_id, action, target_type, target_id, outcome, metadata)
    VALUES (
      admin.request_id(),
      'telegram.reminder_settings',
      'person',
      target::text,
      'success',
      jsonb_build_object(
        'enabled', pref.enabled,
        'nudgeEnabled', pref.nudge_enabled,
        'hour', pref.hour,
        'timezone', pref.timezone
      )
    );
  END IF;
  result := jsonb_build_object(
    'enabled', pref.enabled,
    'nudgeEnabled', pref.nudge_enabled,
    'hour', pref.hour,
    'timezone', pref.timezone,
    'revision', pref.revision,
    'previewQueued', preview,
    'replayed', FALSE
  );
  INSERT INTO platform.telegram_reminder_updates
  VALUES (input_update, platform.privacy_subject_hash('telegram', input_subject), finger, result);
  RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION ops.telegram_reminder_eligible(input_id UUID) RETURNS BOOLEAN
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT EXISTS(
    SELECT 1
    FROM ops.telegram_reminders j
    JOIN platform.telegram_reminder_settings s ON s.person_id = j.person_id
    JOIN identity.platform_identities i ON i.id = j.identity_id AND i.person_id = j.person_id
    WHERE j.id = input_id
      AND j.expires_at > clock_timestamp()
      AND s.revision = j.settings_revision
      AND (
        j.kind = 'preview'
        OR (j.kind = 'daily' AND s.enabled)
        OR (
          j.kind IN ('missed_1d', 'missed_2d', 'welcome_checkin')
          AND s.nudge_enabled
          AND NOT s.enabled
          AND NOT EXISTS (
            SELECT 1
            FROM core.checkins c
            WHERE c.person_id = j.person_id
              AND c.practice_date = (clock_timestamp() AT TIME ZONE s.timezone)::date
          )
        )
      )
      AND platform.telegram_reminder_identity(i.external_subject_id) = i.id
  )
$$;

CREATE FUNCTION ops.queue_telegram_nudges(input_limit INTEGER DEFAULT 100) RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  r RECORD;
  n INTEGER := 0;
BEGIN
  IF input_limit IS NULL OR input_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid reminder batch';
  END IF;

  INSERT INTO platform.telegram_reminder_settings(person_id, timezone)
  SELECT DISTINCT p.id, p.practice_timezone
  FROM identity.people p
  JOIN identity.platform_identities i
    ON i.person_id = p.id AND i.platform = 'telegram' AND i.revoked_at IS NULL
  LEFT JOIN platform.telegram_reminder_settings s ON s.person_id = p.id
  WHERE p.status = 'active'
    AND s.person_id IS NULL
    AND platform.telegram_reminder_identity(i.external_subject_id) = i.id
    AND EXISTS (SELECT 1 FROM pg_timezone_names tz WHERE tz.name = p.practice_timezone)
  ON CONFLICT DO NOTHING;

  UPDATE ops.telegram_reminders
  SET status = 'cancelled', lease_id = NULL, leased_until = NULL
  WHERE status IN ('pending', 'sending') AND NOT ops.telegram_reminder_eligible(id);

  FOR r IN
    WITH candidate AS (
      SELECT
        s.person_id,
        s.revision,
        s.timezone,
        i.id AS identity_id,
        i.external_subject_id AS subject,
        (clock_timestamp() AT TIME ZONE s.timezone)::date AS local_date,
        EXTRACT(HOUR FROM (clock_timestamp() AT TIME ZONE s.timezone))::integer AS local_hour,
        (SELECT max(c.practice_date) FROM core.checkins c WHERE c.person_id = s.person_id) AS last_date,
        (
          SELECT min(a.decided_at)
          FROM identity.onboarding_applications a
          WHERE a.person_id = s.person_id
            AND a.platform = 'telegram'
            AND a.external_subject_id = i.external_subject_id
            AND a.status = 'approved'
        ) AS approved_at
      FROM platform.telegram_reminder_settings s
      JOIN identity.platform_identities i
        ON i.person_id = s.person_id AND i.platform = 'telegram' AND i.revoked_at IS NULL
      WHERE s.nudge_enabled
        AND NOT s.enabled
        AND platform.telegram_reminder_identity(i.external_subject_id) = i.id
    ),
    classified AS (
      SELECT
        c.*,
        CASE
          WHEN c.last_date = c.local_date - 1 THEN 'missed_1d'
          WHEN c.last_date = c.local_date - 2 THEN 'missed_2d'
          WHEN c.last_date IS NULL
               AND c.approved_at IS NOT NULL
               AND c.approved_at <= clock_timestamp() - INTERVAL '24 hours'
            THEN 'welcome_checkin'
          ELSE NULL
        END AS nudge_kind
      FROM candidate c
      WHERE c.local_hour >= 20
        AND c.local_hour < 22
        AND (c.last_date IS NULL OR c.last_date < c.local_date)
    )
    SELECT
      cl.person_id,
      cl.revision,
      cl.identity_id,
      cl.subject,
      cl.nudge_kind,
      CASE
        WHEN cl.nudge_kind = 'welcome_checkin' THEN 'welcome_checkin:once'
        ELSE cl.nudge_kind || ':' || cl.local_date
      END AS dedup_key,
      ((cl.local_date + make_time(22, 0, 0)) AT TIME ZONE cl.timezone) AS expires_at
    FROM classified cl
    WHERE cl.nudge_kind IS NOT NULL
      AND NOT EXISTS (
        SELECT 1
        FROM ops.telegram_reminders j
        WHERE j.identity_id = cl.identity_id
          AND j.dedup_key = CASE
            WHEN cl.nudge_kind = 'welcome_checkin' THEN 'welcome_checkin:once'
            ELSE cl.nudge_kind || ':' || cl.local_date
          END
      )
    ORDER BY cl.person_id
    LIMIT input_limit
  LOOP
    INSERT INTO ops.telegram_reminders(person_id, identity_id, dedup_key, kind, settings_revision, locale, expires_at)
    VALUES (
      r.person_id,
      r.identity_id,
      r.dedup_key,
      r.nudge_kind,
      r.revision,
      platform.get_identity_locale('telegram', r.subject),
      r.expires_at
    )
    ON CONFLICT DO NOTHING;
    IF FOUND THEN
      n := n + 1;
    END IF;
  END LOOP;

  RETURN n;
END;
$$;

DROP FUNCTION ops.claim_telegram_reminders(INTEGER);

CREATE FUNCTION ops.claim_telegram_reminders(input_limit INTEGER DEFAULT 25)
RETURNS TABLE(id UUID, lease_id UUID, recipient TEXT, locale TEXT, kind TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  r RECORD;
  lease UUID;
BEGIN
  IF input_limit IS NULL OR input_limit NOT BETWEEN 1 AND 25 THEN
    RAISE EXCEPTION 'invalid reminder batch';
  END IF;
  UPDATE ops.telegram_reminders j
  SET status = 'cancelled', lease_id = NULL, leased_until = NULL
  WHERE j.status IN ('pending', 'sending') AND NOT ops.telegram_reminder_eligible(j.id);
  FOR r IN
    SELECT j.id, i.external_subject_id, j.locale, j.kind
    FROM ops.telegram_reminders j
    JOIN identity.platform_identities i ON i.id = j.identity_id
    WHERE j.next_attempt_at <= clock_timestamp()
      AND (j.status = 'pending' OR (j.status = 'sending' AND j.leased_until < clock_timestamp()))
      AND j.attempts < 5
      AND ops.telegram_reminder_eligible(j.id)
    ORDER BY (j.kind = 'preview') DESC, j.next_attempt_at, j.id
    LIMIT input_limit
    FOR UPDATE OF j SKIP LOCKED
  LOOP
    lease := gen_random_uuid();
    UPDATE ops.telegram_reminders j
    SET status = 'sending',
        lease_id = lease,
        leased_until = clock_timestamp() + INTERVAL '2 minutes',
        attempts = attempts + 1
    WHERE j.id = r.id;
    id := r.id;
    lease_id := lease;
    recipient := r.external_subject_id;
    locale := r.locale;
    kind := r.kind;
    RETURN NEXT;
  END LOOP;
  UPDATE ops.telegram_reminders j
  SET status = 'failed', lease_id = NULL, leased_until = NULL
  WHERE j.status = 'sending' AND j.attempts >= 5 AND j.leased_until < clock_timestamp();
END;
$$;

REVOKE ALL ON FUNCTION platform.telegram_reminder_command(BIGINT, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.telegram_reminder_eligible(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.queue_telegram_nudges(INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.claim_telegram_reminders(INTEGER) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION platform.telegram_reminder_command(BIGINT, TEXT, TEXT, TEXT) TO qigong_api_runtime;
GRANT EXECUTE ON FUNCTION ops.queue_telegram_nudges(INTEGER) TO qigong_worker_runtime;
GRANT EXECUTE ON FUNCTION ops.claim_telegram_reminders(INTEGER) TO qigong_worker_runtime;
