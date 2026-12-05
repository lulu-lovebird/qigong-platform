-- 0069_practice_guidance_rich_cards.sql
-- Extends daily practice guidance with:
--   - Text 1: content (今日啟發, max 500 chars)
--   - Image 1: inspiration_image_id (今日啟發圖卡)
--   - Text 2: group_guide_text (群組留言指南 A/B/C/D, max 500 chars)
--   - Image 2: group_guide_image_id (群組留言指南圖卡)
-- Stores validated PNG/JPEG/WebP images in core.guidance_images for HTTPS delivery.

CREATE TABLE IF NOT EXISTS core.guidance_images (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sha256_hex TEXT NOT NULL CHECK (sha256_hex ~ '^[0-9a-f]{64}$'),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg')),
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 2097152),
  data BYTEA NOT NULL CHECK (octet_length(data) BETWEEN 1 AND 2097152),
  uploaded_by UUID NOT NULL REFERENCES admin.principals(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE core.guidance_images ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON core.guidance_images FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;
GRANT SELECT (id, sha256_hex, mime_type, byte_size, data) ON core.guidance_images TO qigong_api_runtime;

DROP POLICY IF EXISTS guidance_images_reader ON core.guidance_images;
CREATE POLICY guidance_images_reader ON core.guidance_images FOR SELECT USING (true);

ALTER TABLE core.practice_guidance_entries
  ADD COLUMN IF NOT EXISTS inspiration_image_id UUID REFERENCES core.guidance_images(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS group_guide_text TEXT CHECK (
    group_guide_text IS NULL OR char_length(trim(group_guide_text)) BETWEEN 1 AND 500
  ),
  ADD COLUMN IF NOT EXISTS group_guide_image_id UUID REFERENCES core.guidance_images(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION core.lookup_practice_guidance(input_date DATE)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE result JSONB;
BEGIN
  IF input_date IS NULL THEN RETURN NULL; END IF;

  SELECT jsonb_strip_nulls(
    jsonb_build_object(
      'campaignTitle', c.title,
      'guideDate', e.guide_date,
      'title', e.title,
      'content', e.content,
      'inspirationImageUrl', CASE
        WHEN i1.id IS NOT NULL THEN '/guidance/images/' || i1.id::text || '/' || i1.sha256_hex
        ELSE NULL
      END,
      'groupGuideText', e.group_guide_text,
      'groupGuideImageUrl', CASE
        WHEN i2.id IS NOT NULL THEN '/guidance/images/' || i2.id::text || '/' || i2.sha256_hex
        ELSE NULL
      END
    )
  ) INTO result
  FROM core.practice_guidance_entries e
  JOIN core.practice_guidance_campaigns c ON c.id = e.campaign_id
  LEFT JOIN core.guidance_images i1 ON i1.id = e.inspiration_image_id
  LEFT JOIN core.guidance_images i2 ON i2.id = e.group_guide_image_id
  WHERE c.is_active = true
    AND e.guide_date = input_date
    AND input_date BETWEEN c.start_date AND c.end_date
  ORDER BY c.created_at DESC
  LIMIT 1;

  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION core.lookup_practice_guidance(DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.lookup_practice_guidance(DATE) TO qigong_api_runtime, qigong_worker_runtime;

CREATE OR REPLACE FUNCTION admin.save_guidance_image(
  input_session TEXT,
  input_mime_type TEXT,
  input_data_base64 TEXT
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_is_authorized BOOLEAN;
  v_raw BYTEA;
  v_size INTEGER;
  v_sha TEXT;
  v_id UUID;
BEGIN
  SELECT admin.session_principal(input_session) INTO v_principal;
  IF v_principal IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE='28000';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM admin.role_grants g
    JOIN admin.roles r ON r.id = g.role_id
    WHERE g.principal_id = v_principal
      AND r.code IN ('super_admin', 'master_admin')
      AND g.valid_from <= clock_timestamp()
      AND (g.valid_to IS NULL OR g.valid_to > clock_timestamp())
  ) INTO v_is_authorized;

  IF NOT v_is_authorized THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE='42501';
  END IF;

  IF input_mime_type IS NULL OR input_mime_type NOT IN ('image/png', 'image/jpeg') THEN
    RAISE EXCEPTION 'invalid_image_type' USING ERRCODE='22023';
  END IF;

  IF input_data_base64 IS NULL OR length(input_data_base64) = 0 THEN
    RAISE EXCEPTION 'invalid_image_data' USING ERRCODE='22023';
  END IF;

  v_raw := decode(input_data_base64, 'base64');
  v_size := octet_length(v_raw);
  IF v_size < 1 OR v_size > 2097152 THEN
    RAISE EXCEPTION 'invalid_image_size' USING ERRCODE='22023';
  END IF;

  v_sha := encode(public.digest(v_raw, 'sha256'), 'hex');

  INSERT INTO core.guidance_images (sha256_hex, mime_type, byte_size, data, uploaded_by)
  VALUES (v_sha, input_mime_type, v_size, v_raw, v_principal)
  RETURNING id INTO v_id;

  RETURN jsonb_build_object(
    'id', v_id,
    'sha256Hex', v_sha,
    'mimeType', input_mime_type,
    'byteSize', v_size,
    'url', '/guidance/images/' || v_id::text || '/' || v_sha
  );
END;
$$;

REVOKE ALL ON FUNCTION admin.save_guidance_image(TEXT, TEXT, TEXT) FROM PUBLIC, qigong_worker_runtime;
GRANT EXECUTE ON FUNCTION admin.save_guidance_image(TEXT, TEXT, TEXT) TO qigong_api_runtime;

CREATE OR REPLACE FUNCTION admin.manage_guidance_campaign(
  input_action TEXT,
  input_session TEXT,
  input_payload JSONB
) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  v_principal UUID;
  v_is_authorized BOOLEAN;
  v_id UUID;
  v_title TEXT;
  v_start DATE;
  v_end DATE;
  v_active BOOLEAN;
  v_entries JSONB;
  v_entry RECORD;
  result JSONB;
BEGIN
  SELECT admin.session_principal(input_session) INTO v_principal;
  IF v_principal IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE='28000';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM admin.role_grants g
    JOIN admin.roles r ON r.id = g.role_id
    WHERE g.principal_id = v_principal
      AND r.code IN ('super_admin', 'master_admin')
      AND g.valid_from <= clock_timestamp()
      AND (g.valid_to IS NULL OR g.valid_to > clock_timestamp())
  ) INTO v_is_authorized;

  IF NOT v_is_authorized THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE='42501';
  END IF;

  CASE input_action
    WHEN 'list' THEN
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', c.id,
        'title', c.title,
        'startDate', c.start_date::text,
        'endDate', c.end_date::text,
        'timezone', c.timezone,
        'isActive', c.is_active,
        'entryCount', (SELECT count(*)::integer FROM core.practice_guidance_entries e WHERE e.campaign_id = c.id),
        'totalDays', (c.end_date - c.start_date + 1)::integer,
        'createdAt', c.created_at
      ) ORDER BY c.start_date DESC, c.created_at DESC), '[]'::jsonb) INTO result
      FROM core.practice_guidance_campaigns c;
      RETURN result;

    WHEN 'get' THEN
      v_id := (input_payload->>'id')::uuid;
      SELECT jsonb_build_object(
        'id', c.id,
        'title', c.title,
        'startDate', c.start_date::text,
        'endDate', c.end_date::text,
        'timezone', c.timezone,
        'isActive', c.is_active,
        'entries', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'id', e.id,
            'guideDate', e.guide_date::text,
            'title', e.title,
            'content', e.content,
            'inspirationImageId', e.inspiration_image_id,
            'inspirationImageUrl', CASE
              WHEN i1.id IS NOT NULL THEN '/guidance/images/' || i1.id::text || '/' || i1.sha256_hex
              ELSE NULL
            END,
            'groupGuideText', e.group_guide_text,
            'groupGuideImageId', e.group_guide_image_id,
            'groupGuideImageUrl', CASE
              WHEN i2.id IS NOT NULL THEN '/guidance/images/' || i2.id::text || '/' || i2.sha256_hex
              ELSE NULL
            END
          ) ORDER BY e.guide_date)
          FROM core.practice_guidance_entries e
          LEFT JOIN core.guidance_images i1 ON i1.id = e.inspiration_image_id
          LEFT JOIN core.guidance_images i2 ON i2.id = e.group_guide_image_id
          WHERE e.campaign_id = c.id
        ), '[]'::jsonb)
      ) INTO result
      FROM core.practice_guidance_campaigns c
      WHERE c.id = v_id;

      IF result IS NULL THEN
        RAISE EXCEPTION 'campaign_not_found' USING ERRCODE='P0002';
      END IF;
      RETURN result;

    WHEN 'create' THEN
      v_title := trim(input_payload->>'title');
      v_start := (input_payload->>'startDate')::date;
      v_end := (input_payload->>'endDate')::date;
      v_active := coalesce((input_payload->>'isActive')::boolean, true);

      IF v_title IS NULL OR char_length(v_title) = 0 OR v_start IS NULL OR v_end IS NULL OR v_end < v_start THEN
        RAISE EXCEPTION 'invalid_campaign_params' USING ERRCODE='22023';
      END IF;

      INSERT INTO core.practice_guidance_campaigns (title, start_date, end_date, is_active, created_by)
      VALUES (v_title, v_start, v_end, v_active, v_principal)
      RETURNING id INTO v_id;

      RETURN jsonb_build_object('ok', true, 'id', v_id);

    WHEN 'update' THEN
      v_id := (input_payload->>'id')::uuid;
      v_title := trim(input_payload->>'title');
      v_start := (input_payload->>'startDate')::date;
      v_end := (input_payload->>'endDate')::date;
      v_active := (input_payload->>'isActive')::boolean;

      UPDATE core.practice_guidance_campaigns
      SET title = coalesce(v_title, title),
          start_date = coalesce(v_start, start_date),
          end_date = coalesce(v_end, end_date),
          is_active = coalesce(v_active, is_active),
          updated_at = clock_timestamp()
      WHERE id = v_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'campaign_not_found' USING ERRCODE='P0002';
      END IF;
      RETURN jsonb_build_object('ok', true, 'id', v_id);

    WHEN 'upsert_entries' THEN
      v_id := (input_payload->>'campaignId')::uuid;
      v_entries := input_payload->'entries';

      IF NOT EXISTS (SELECT 1 FROM core.practice_guidance_campaigns WHERE id = v_id) THEN
        RAISE EXCEPTION 'campaign_not_found' USING ERRCODE='P0002';
      END IF;

      FOR v_entry IN
        SELECT * FROM jsonb_to_recordset(v_entries) AS x(
          guide_date date,
          title text,
          content text,
          inspiration_image_id uuid,
          group_guide_text text,
          group_guide_image_id uuid
        )
      LOOP
        IF v_entry.content IS NOT NULL AND char_length(trim(v_entry.content)) > 0 THEN
          INSERT INTO core.practice_guidance_entries (
            campaign_id,
            guide_date,
            title,
            content,
            inspiration_image_id,
            group_guide_text,
            group_guide_image_id,
            updated_at
          )
          VALUES (
            v_id,
            v_entry.guide_date,
            nullif(trim(v_entry.title), ''),
            trim(v_entry.content),
            v_entry.inspiration_image_id,
            nullif(trim(v_entry.group_guide_text), ''),
            v_entry.group_guide_image_id,
            clock_timestamp()
          )
          ON CONFLICT (campaign_id, guide_date) DO UPDATE SET
            title = EXCLUDED.title,
            content = EXCLUDED.content,
            inspiration_image_id = EXCLUDED.inspiration_image_id,
            group_guide_text = EXCLUDED.group_guide_text,
            group_guide_image_id = EXCLUDED.group_guide_image_id,
            updated_at = clock_timestamp();
        ELSE
          DELETE FROM core.practice_guidance_entries
          WHERE campaign_id = v_id AND guide_date = v_entry.guide_date;
        END IF;
      END LOOP;

      RETURN jsonb_build_object('ok', true, 'campaignId', v_id);

    WHEN 'delete' THEN
      v_id := (input_payload->>'id')::uuid;
      DELETE FROM core.practice_guidance_campaigns WHERE id = v_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'campaign_not_found' USING ERRCODE='P0002';
      END IF;
      RETURN jsonb_build_object('ok', true, 'id', v_id);

    ELSE
      RAISE EXCEPTION 'invalid_action' USING ERRCODE='22023';
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION admin.manage_guidance_campaign(TEXT, TEXT, JSONB) FROM PUBLIC, qigong_worker_runtime;
GRANT EXECUTE ON FUNCTION admin.manage_guidance_campaign(TEXT, TEXT, JSONB) TO qigong_api_runtime;
