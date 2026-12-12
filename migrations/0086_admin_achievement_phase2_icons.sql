-- 0086_admin_achievement_phase2_icons.sql
-- Phase 2 Achievement & Activity Management UI polish:
--   1. Allow optional custom `icon` (1..16 chars, no control chars) inside draft config JSONB
--      while preserving exact byte/hash compatibility when `icon` is omitted.
--   2. Expose `icon` and `description` in core._achievement_runtime_definition(...) so
--      admin catalog, learner workspace, and practice receipts render custom event/challenge icons.

CREATE OR REPLACE FUNCTION admin._achievement_config_validate(
  input_subject TEXT,
  input_code TEXT,
  input_year INTEGER,
  input_config JSONB
) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  source JSONB;
  kind TEXT;
  k TEXT;
  effective DATE;
  start_day DATE;
  end_day DATE;
  threshold INTEGER;
  codes TEXT[];
  required TEXT[];
BEGIN
  source := admin._achievement_config_source(input_subject, input_code, input_year);
  kind := CASE WHEN input_subject = 'challenge' THEN 'challenge' ELSE source->'definition'->>'kind' END;
  IF input_config IS NULL OR jsonb_typeof(input_config) <> 'object' OR octet_length(input_config::text) > 16384 THEN
    RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
  END IF;

  required := ARRAY['nameZhTw', 'nameZhCn', 'nameEn', 'description', 'effectiveDate']
    || CASE
         WHEN input_subject IN ('activity', 'event') THEN ARRAY['startDate', 'endDate', 'timezone', 'requiredDays']
         ELSE ARRAY['threshold', 'methodCodes']
           || CASE WHEN input_subject = 'challenge' THEN ARRAY['continuous', 'methodMatch', 'startMode', 'startDate'] ELSE '{}'::text[] END
       END;

  IF input_subject = 'event' AND input_config ? 'continuous' THEN
    IF jsonb_typeof(input_config->'continuous') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
    END IF;
    required := required || ARRAY['continuous'];
  END IF;

  IF input_config ? 'icon' THEN
    IF jsonb_typeof(input_config->'icon') IS DISTINCT FROM 'string'
      OR char_length(btrim(input_config->>'icon')) NOT BETWEEN 1 AND 16
      OR (input_config->>'icon') ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
    END IF;
    required := required || ARRAY['icon'];
  END IF;

  IF (SELECT count(*) FROM jsonb_object_keys(input_config)) <> cardinality(required) OR NOT input_config ?& required THEN
    RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
  END IF;

  FOREACH k IN ARRAY ARRAY['nameZhTw', 'nameZhCn', 'nameEn', 'description', 'effectiveDate'] LOOP
    IF jsonb_typeof(input_config->k) <> 'string' THEN
      RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  IF char_length(btrim(input_config->>'nameZhTw')) NOT BETWEEN 1 AND 160
    OR char_length(input_config->>'nameZhCn') > 160
    OR char_length(input_config->>'nameEn') > 160
    OR char_length(input_config->>'description') > 2000
    OR (input_config->>'effectiveDate') !~ '^\d{4}-\d{2}-\d{2}$' THEN
    RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
  END IF;

  effective := (input_config->>'effectiveDate')::date;
  IF effective NOT BETWEEN DATE '2000-01-01' AND DATE '2201-12-31' THEN
    RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
  END IF;

  IF input_subject IN ('activity', 'event') THEN
    IF jsonb_typeof(input_config->'startDate') <> 'string'
      OR jsonb_typeof(input_config->'endDate') <> 'string'
      OR jsonb_typeof(input_config->'timezone') <> 'string'
      OR (input_config->>'startDate') !~ '^\d{4}-\d{2}-\d{2}$'
      OR (input_config->>'endDate') !~ '^\d{4}-\d{2}-\d{2}$'
      OR jsonb_typeof(input_config->'requiredDays') <> 'number'
      OR (input_config->>'requiredDays') !~ '^\d{1,4}$' THEN
      RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
    END IF;
    start_day := (input_config->>'startDate')::date;
    end_day := (input_config->>'endDate')::date;
    threshold := (input_config->>'requiredDays')::integer;
    IF start_day <> effective OR end_day < start_day OR end_day - start_day > 366 OR end_day > DATE '2201-12-31'
      OR threshold NOT BETWEEN 1 AND end_day - start_day + 1
      OR NOT EXISTS (
        SELECT 1 FROM pg_timezone_names
        WHERE name = input_config->>'timezone'
          AND (name = 'UTC' OR (position('/' IN name) > 0 AND name !~ '^(posix|right)/'))
      ) THEN
      RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF jsonb_typeof(input_config->'threshold') <> 'number'
      OR (input_config->>'threshold') !~ '^\d{1,5}$'
      OR jsonb_typeof(input_config->'methodCodes') <> 'array'
      OR jsonb_array_length(input_config->'methodCodes') > 100
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(input_config->'methodCodes') v WHERE jsonb_typeof(v) <> 'string') THEN
      RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
    END IF;
    threshold := (input_config->>'threshold')::integer;
    SELECT coalesce(array_agg(v ORDER BY v), '{}') INTO codes FROM jsonb_array_elements_text(input_config->'methodCodes') v;
    IF threshold NOT BETWEEN 1 AND 10000
      OR cardinality(codes) <> (SELECT count(DISTINCT v) FROM unnest(codes) v)
      OR (kind = 'combo' AND threshold <> 1)
      OR (kind IN ('method', 'combo', 'challenge') AND cardinality(codes) = 0)
      OR (kind NOT IN ('method', 'combo', 'challenge') AND cardinality(codes) > 0)
      OR EXISTS (
        SELECT 1 FROM unnest(codes) AS requested(code)
        WHERE NOT EXISTS (
          SELECT 1 FROM core.practice_methods m
          WHERE m.code = requested.code
            AND m.method_type = 'leaf'
            AND NOT EXISTS (SELECT 1 FROM core.practice_methods child WHERE child.parent_id = m.id)
        )
      ) THEN
      RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
    END IF;
    IF input_subject = 'challenge' THEN
      IF jsonb_typeof(input_config->'continuous') <> 'boolean'
        OR jsonb_typeof(input_config->'methodMatch') <> 'string'
        OR input_config->>'methodMatch' NOT IN ('any', 'all')
        OR jsonb_typeof(input_config->'startMode') <> 'string'
        OR input_config->>'startMode' NOT IN ('effective', 'date') THEN
        RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
      END IF;
      IF input_config->>'startMode' = 'effective' THEN
        IF input_config->'startDate' <> 'null'::jsonb THEN
          RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
        END IF;
      ELSE
        IF jsonb_typeof(input_config->'startDate') <> 'string'
          OR (input_config->>'startDate') !~ '^\d{4}-\d{2}-\d{2}$' THEN
          RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
        END IF;
        start_day := (input_config->>'startDate')::date;
        IF start_day < effective OR start_day > DATE '2201-12-31' THEN
          RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
        END IF;
      END IF;
    END IF;
    input_config := jsonb_set(input_config, '{methodCodes}', to_jsonb(codes));
  END IF;

  IF input_config ? 'icon' THEN
    input_config := jsonb_set(input_config, '{icon}', to_jsonb(btrim(input_config->>'icon')));
  END IF;

  RETURN input_config;
EXCEPTION
  WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation OR numeric_value_out_of_range THEN
    RAISE EXCEPTION 'invalid achievement configuration' USING ERRCODE = '22023';
END;
$$;

CREATE OR REPLACE FUNCTION core._achievement_runtime_definition(
  input_code TEXT,
  input_version INTEGER,
  input_locale TEXT
) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  row core.achievement_runtime_versions;
  cfg JSONB;
  d JSONB;
  kind TEXT;
  methods JSONB;
  seasons JSONB := '[]';
  state TEXT;
  name TEXT;
BEGIN
  SELECT * INTO row FROM core.achievement_runtime_versions v WHERE v.code = input_code AND v.rule_version = input_version;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  cfg := row.snapshot->'config';
  d := row.snapshot->'baseConfig'->'definition';
  kind := CASE WHEN row.subject IN ('event', 'challenge') THEN row.subject ELSE d->>'kind' END;
  name := CASE
    WHEN input_locale = 'en' THEN coalesce(nullif(cfg->>'nameEn', ''), cfg->>'nameZhTw')
    WHEN input_locale = 'zh_CN' THEN coalesce(nullif(cfg->>'nameZhCn', ''), cfg->>'nameZhTw')
    ELSE cfg->>'nameZhTw'
  END;
  methods := coalesce(cfg->'methodCodes', '[]'::jsonb);
  IF kind = 'winter' THEN
    methods := '["guishou_bagua","guishou_qiankun","guishou_fengxiang_guishuo"]'::jsonb;
  END IF;
  IF row.subject = 'activity' THEN
    seasons := jsonb_build_array(jsonb_build_object(
      'year', row.year,
      'startDate', cfg->>'startDate',
      'endDate', cfg->>'endDate',
      'timezone', cfg->>'timezone',
      'requiredDays', (cfg->>'requiredDays')::integer
    ));
  END IF;
  state := CASE
    WHEN EXISTS (SELECT 1 FROM core.achievement_activation_cancellations c WHERE c.candidate_id = row.candidate_id) THEN 'cancelled'
    WHEN row.earliest_start_at > clock_timestamp() THEN 'scheduled'
    ELSE 'published'
  END;
  RETURN jsonb_build_object(
    'code', row.code,
    'ruleVersion', row.rule_version,
    'name', name,
    'description', nullif(btrim(coalesce(cfg->>'description', '')), ''),
    'icon', nullif(btrim(coalesce(cfg->>'icon', '')), ''),
    'kind', kind,
    'threshold', coalesce((cfg->>'threshold')::integer, (cfg->>'requiredDays')::integer),
    'methodCodes', methods,
    'seasons', seasons,
    'configured', state <> 'cancelled',
    'configurationKnown', TRUE,
    'provenance', 'published_snapshot',
    'continuous', coalesce((cfg->>'continuous')::boolean, FALSE),
    'methodMatch', coalesce(cfg->>'methodMatch', 'any'),
    'effectiveDate', row.effective_date,
    'progressStartDate', CASE WHEN cfg->>'startMode' = 'date' THEN cfg->>'startDate' ELSE row.effective_date::text END,
    'startDate', cfg->>'startDate',
    'endDate', cfg->>'endDate',
    'activationState', state
  );
END;
$$;
