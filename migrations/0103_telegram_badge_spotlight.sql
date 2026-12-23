-- Add weekly Telegram Badge of the Week spotlight (Monday 09:00-11:00 local time).
-- Shares nudge_enabled opt-out flag so learners can pause all non-manual nudges in one tap.
ALTER TABLE ops.telegram_reminders
  DROP CONSTRAINT telegram_reminders_kind_check;

ALTER TABLE ops.telegram_reminders
  ADD CONSTRAINT telegram_reminders_kind_check
  CHECK (
    kind IN (
      'daily',
      'preview',
      'missed_1d',
      'missed_2d',
      'welcome_checkin',
      'badge_spotlight'
    )
  );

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
        OR (j.kind = 'badge_spotlight' AND s.nudge_enabled)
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

CREATE FUNCTION ops.queue_telegram_badge_spotlights(input_limit INTEGER DEFAULT 100) RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  r RECORD;
  n INTEGER := 0;
BEGIN
  IF input_limit IS NULL OR input_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'invalid reminder batch';
  END IF;

  WITH valid_tz AS MATERIALIZED (
    SELECT p.id, p.practice_timezone, i.id AS identity_id, i.external_subject_id AS subject
    FROM identity.people p
    JOIN identity.platform_identities i
      ON i.person_id = p.id AND i.platform = 'telegram' AND i.revoked_at IS NULL
    LEFT JOIN platform.telegram_reminder_settings s ON s.person_id = p.id
    WHERE p.status = 'active'
      AND s.person_id IS NULL
      AND EXISTS (SELECT 1 FROM pg_timezone_names tz WHERE tz.name = p.practice_timezone)
  ),
  seed_window AS MATERIALIZED (
    SELECT v.id, v.practice_timezone, v.identity_id, v.subject
    FROM valid_tz v
    WHERE EXTRACT(ISODOW FROM (clock_timestamp() AT TIME ZONE v.practice_timezone))::integer = 1
      AND EXTRACT(HOUR FROM (clock_timestamp() AT TIME ZONE v.practice_timezone))::integer IN (9, 10)
  )
  INSERT INTO platform.telegram_reminder_settings(person_id, timezone)
  SELECT DISTINCT w.id, w.practice_timezone
  FROM seed_window w
  WHERE platform.telegram_reminder_identity(w.subject) = w.identity_id
  ON CONFLICT DO NOTHING;

  FOR r IN
    WITH in_window AS MATERIALIZED (
      SELECT
        s.person_id,
        s.revision,
        s.timezone,
        i.id AS identity_id,
        i.external_subject_id AS subject,
        (clock_timestamp() AT TIME ZONE s.timezone)::date AS local_date
      FROM platform.telegram_reminder_settings s
      JOIN identity.platform_identities i
        ON i.person_id = s.person_id AND i.platform = 'telegram' AND i.revoked_at IS NULL
      WHERE s.nudge_enabled
        AND EXTRACT(ISODOW FROM (clock_timestamp() AT TIME ZONE s.timezone))::integer = 1
        AND EXTRACT(HOUR FROM (clock_timestamp() AT TIME ZONE s.timezone))::integer IN (9, 10)
    )
    SELECT
      w.person_id,
      w.revision,
      w.identity_id,
      w.subject,
      'badge_spotlight:' || to_char(w.local_date, 'IYYY-IW') AS dedup_key,
      ((w.local_date + make_time(11, 0, 0)) AT TIME ZONE w.timezone) AS expires_at
    FROM in_window w
    WHERE platform.telegram_reminder_identity(w.subject) = w.identity_id
      AND NOT EXISTS (
        SELECT 1
        FROM ops.telegram_reminders j
        WHERE j.identity_id = w.identity_id
          AND j.dedup_key = 'badge_spotlight:' || to_char(w.local_date, 'IYYY-IW')
      )
    ORDER BY w.person_id
    LIMIT input_limit
  LOOP
    INSERT INTO ops.telegram_reminders(person_id, identity_id, dedup_key, kind, settings_revision, locale, expires_at)
    VALUES (
      r.person_id,
      r.identity_id,
      r.dedup_key,
      'badge_spotlight',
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

REVOKE ALL ON FUNCTION ops.telegram_reminder_eligible(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION ops.queue_telegram_badge_spotlights(INTEGER) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION ops.queue_telegram_badge_spotlights(INTEGER) TO qigong_worker_runtime;
