-- 0071_whatsapp_author_names.sql
-- Stores verified WhatsApp profile display names from Meta webhook contacts[].profile.name,
-- resolves WhatsApp author nicknames in platform.learner_public_author_name,
-- and enables learner_named_feed for WhatsApp in platform.community_feed.

CREATE TABLE platform.whatsapp_verified_profiles (
  identity_id UUID PRIMARY KEY REFERENCES identity.platform_identities(id),
  display_name TEXT NOT NULL CHECK (
    length(trim(display_name)) BETWEEN 1 AND 150
    AND display_name !~ '[[:cntrl:]]'
  ),
  profile_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE platform.whatsapp_verified_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.whatsapp_verified_profiles FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform.whatsapp_verified_profiles FROM PUBLIC;

CREATE FUNCTION platform.refresh_verified_whatsapp_profile(
  input_subject TEXT,
  input_name TEXT,
  input_profile_at TIMESTAMPTZ
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  ident UUID;
  prior platform.whatsapp_verified_profiles%ROWTYPE;
  clean_name TEXT := trim(coalesce(input_name, ''));
  name_changed BOOLEAN;
BEGIN
  IF input_subject IS NULL OR input_subject !~ '^[0-9]{1,20}$'
    OR length(clean_name) NOT BETWEEN 1 AND 150
    OR clean_name ~ '[[:cntrl:]]'
    OR input_profile_at IS NULL
    OR input_profile_at > clock_timestamp() + INTERVAL '60 seconds'
    OR input_profile_at < clock_timestamp() - INTERVAL '24 hours'
  THEN
    RAISE EXCEPTION 'invalid verified WhatsApp profile';
  END IF;

  SELECT i.id INTO ident
  FROM identity.platform_identities i
  JOIN identity.people p ON p.id = i.person_id AND p.status = 'active'
  WHERE i.platform = 'whatsapp'
    AND i.external_subject_id = input_subject
    AND i.revoked_at IS NULL
  FOR UPDATE OF i;

  IF ident IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT * INTO prior FROM platform.whatsapp_verified_profiles WHERE identity_id = ident;
  IF prior.identity_id IS NOT NULL AND input_profile_at <= prior.profile_at THEN
    RETURN FALSE;
  END IF;

  name_changed := prior.display_name IS DISTINCT FROM clean_name;
  IF prior.identity_id IS NOT NULL AND NOT name_changed THEN
    RETURN FALSE;
  END IF;

  INSERT INTO platform.whatsapp_verified_profiles (identity_id, display_name, profile_at)
  VALUES (ident, clean_name, input_profile_at)
  ON CONFLICT (identity_id) DO UPDATE SET
    display_name = EXCLUDED.display_name,
    profile_at = EXCLUDED.profile_at,
    verified_at = clock_timestamp();

  IF name_changed THEN
    INSERT INTO audit.events (request_id, action, target_type, target_id, outcome, metadata)
    VALUES (
      admin.request_id(),
      'whatsapp.profile_refresh',
      'platform_identity',
      ident::text,
      'success',
      jsonb_build_object('nameChanged', TRUE)
    );
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION platform.refresh_verified_whatsapp_profile(TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.refresh_verified_whatsapp_profile(TEXT, TEXT, TIMESTAMPTZ) TO qigong_api_runtime;

CREATE OR REPLACE FUNCTION platform.learner_public_author_name(
  input_identity UUID,
  input_alias TEXT,
  input_locale TEXT
) RETURNS TEXT
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  provider TEXT;
  subject TEXT;
  nickname TEXT;
  privacy JSONB;
  anon_label TEXT := CASE input_locale
    WHEN 'en' THEN 'Anonymous learner'
    WHEN 'zh_CN' THEN '匿名学员'
    ELSE '匿名學員'
  END;
BEGIN
  SELECT i.platform, i.external_subject_id
  INTO provider, subject
  FROM identity.platform_identities i
  JOIN identity.people p ON p.id = i.person_id AND p.status = 'active'
  WHERE i.id = input_identity
    AND i.revoked_at IS NULL
    AND EXISTS (
      SELECT 1
      FROM identity.person_interaction_channels ch
      WHERE ch.person_id = p.id
        AND ch.platform_identity_id = i.id
        AND ch.valid_from <= clock_timestamp()
        AND ch.valid_to IS NULL
    )
    AND EXISTS (
      SELECT 1
      FROM identity.onboarding_applications a
      WHERE a.person_id = p.id
        AND a.platform = i.platform
        AND a.external_subject_id = i.external_subject_id
        AND a.status = 'approved'
    );

  IF provider IS NULL THEN
    RETURN NULL;
  END IF;

  privacy := platform.privacy_status(provider, subject);
  IF coalesce((privacy->>'required')::boolean, FALSE)
    OR coalesce((privacy->>'unavailable')::boolean, FALSE)
  THEN
    RETURN CASE WHEN provider = 'line' THEN anon_label ELSE input_alias END;
  END IF;

  IF provider = 'line' THEN
    RETURN coalesce(platform.line_public_profile_name(input_identity), anon_label);
  END IF;

  IF provider = 'telegram' THEN
    SELECT display_name INTO nickname
    FROM platform.telegram_verified_profiles
    WHERE identity_id = input_identity;
  ELSIF provider = 'whatsapp' THEN
    SELECT coalesce(w.display_name, nullif(trim(p.public_nickname), '')) INTO nickname
    FROM identity.platform_identities i
    JOIN identity.people p ON p.id = i.person_id
    LEFT JOIN platform.whatsapp_verified_profiles w ON w.identity_id = i.id
    WHERE i.id = input_identity;
  END IF;

  RETURN coalesce(nickname, input_alias, anon_label);
END;
$$;

DO $$
DECLARE
  definition TEXT;
  updated TEXT;
BEGIN
  definition := pg_get_functiondef('platform.community_feed(text,text,text,integer)'::regprocedure);
  updated := replace(
    definition,
    'IF input_platform IN(''line'',''telegram'') THEN',
    'IF input_platform IN(''line'',''telegram'',''whatsapp'') THEN'
  );
  IF updated = definition THEN
    RAISE EXCEPTION 'unexpected community_feed definition';
  END IF;
  EXECUTE updated;
END;
$$;
