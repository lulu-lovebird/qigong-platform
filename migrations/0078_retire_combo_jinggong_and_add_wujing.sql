-- 0078_retire_combo_jinggong_and_add_wujing.sql
-- Retires combo_jinggong_7 from active evaluation, check-in receipts, and learner views while
-- keeping immutable rule snapshots and historical audit awards intact; adds standalone practice
-- method 'wujing_shenghua' (五靜昇華) between Guishou (40) and Zhengyang (50).

CREATE TABLE core.retired_practice_badges (
  badge_code TEXT PRIMARY KEY REFERENCES core.achievement_badge_identities(code),
  retired_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  reason TEXT NOT NULL CHECK (char_length(trim(reason)) > 0)
);

ALTER TABLE core.retired_practice_badges ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.retired_practice_badges FORCE ROW LEVEL SECURITY;
REVOKE ALL ON core.retired_practice_badges FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

INSERT INTO core.retired_practice_badges (badge_code, reason)
VALUES ('combo_jinggong_7', 'Replaced by upcoming jinggong achievement');

DO $$
DECLARE
  def TEXT;
BEGIN
  def := pg_get_functiondef('core.evaluate_practice_badges(uuid)'::regprocedure);
  def := replace(
    def,
    'SELECT code,rule_version,bool_or(issue) issue FROM versions GROUP BY code,rule_version ORDER BY code,rule_version LOOP',
    'SELECT code,rule_version,bool_or(issue) issue FROM versions WHERE NOT EXISTS (SELECT 1 FROM core.retired_practice_badges r WHERE r.badge_code=versions.code) GROUP BY code,rule_version ORDER BY code,rule_version LOOP'
  );
  IF position('retired_practice_badges' IN def) = 0 THEN
    RAISE EXCEPTION 'unexpected definition for core.evaluate_practice_badges(uuid)';
  END IF;
  EXECUTE def;

  def := pg_get_functiondef('core._legacy_evaluate_practice_badges(uuid)'::regprocedure);
  def := replace(
    def,
    'FOR definition IN SELECT * FROM core.practice_badge_definitions ORDER BY code LOOP',
    'FOR definition IN SELECT * FROM core.practice_badge_definitions d WHERE NOT EXISTS (SELECT 1 FROM core.retired_practice_badges r WHERE r.badge_code=d.code) ORDER BY d.code LOOP'
  );
  IF position('retired_practice_badges' IN def) = 0 THEN
    RAISE EXCEPTION 'unexpected definition for core._legacy_evaluate_practice_badges(uuid)';
  END IF;
  EXECUTE def;

  def := pg_get_functiondef('platform._achievement_version_badges(uuid,text)'::regprocedure);
  def := replace(
    def,
    $old$ORDER BY d.code,d.rule_version DESC),'[]') FROM definitions d$old$,
    $new$ORDER BY d.code,d.rule_version DESC),'[]') FROM definitions d WHERE NOT EXISTS (SELECT 1 FROM core.retired_practice_badges r WHERE r.badge_code=d.code)$new$
  );
  IF position('retired_practice_badges' IN def) = 0 THEN
    RAISE EXCEPTION 'unexpected definition for platform._achievement_version_badges(uuid,text)';
  END IF;
  EXECUTE def;

  def := pg_get_functiondef('platform._pre_privacy_telegram_workspace_report(text,text,text,text,integer,date)'::regprocedure);
  def := replace(
    def,
    'INTO result FROM core.practice_badge_definitions d;',
    'INTO result FROM core.practice_badge_definitions d WHERE NOT EXISTS (SELECT 1 FROM core.retired_practice_badges r WHERE r.badge_code=d.code);'
  );
  IF position('retired_practice_badges' IN def) = 0 THEN
    RAISE EXCEPTION 'unexpected definition for platform._pre_privacy_telegram_workspace_report';
  END IF;
  EXECUTE def;

  def := pg_get_functiondef('platform._pre_line_profile_channel_workspace_report(text,text,text,text,text,integer,date)'::regprocedure);
  def := replace(
    def,
    'INTO result FROM core.practice_badge_definitions d;',
    'INTO result FROM core.practice_badge_definitions d WHERE NOT EXISTS (SELECT 1 FROM core.retired_practice_badges r WHERE r.badge_code=d.code);'
  );
  IF position('retired_practice_badges' IN def) = 0 THEN
    RAISE EXCEPTION 'unexpected definition for platform._pre_line_profile_channel_workspace_report';
  END IF;
  EXECUTE def;
END
$$;

CREATE OR REPLACE FUNCTION core._practice_receipt_new_badges(target UUID, before_keys JSONB, input_locale TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
  SELECT coalesce(jsonb_agg(admin._achievement_version_definition(badge_code, rule_version, input_locale)
    || jsonb_build_object('period', period) ORDER BY badge_code, rule_version, period), '[]'::jsonb)
  FROM core.person_practice_badges b
  WHERE b.person_id = target
    AND b.revoked_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM core.retired_practice_badges r WHERE r.badge_code = b.badge_code)
    AND NOT coalesce(before_keys, '[]'::jsonb) @> jsonb_build_array(jsonb_build_array(b.badge_code, b.rule_version, b.period))
$$;

REVOKE ALL ON FUNCTION core._practice_receipt_new_badges(UUID, JSONB, TEXT)
  FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

INSERT INTO core.practice_methods (code, method_type, name_zh_tw, name_en, sort_order, active)
VALUES ('wujing_shenghua', 'leaf', '五靜昇華', 'Wujing Shenghua', 45, TRUE)
ON CONFLICT (code) DO UPDATE SET
  method_type = EXCLUDED.method_type,
  name_zh_tw = EXCLUDED.name_zh_tw,
  name_en = EXCLUDED.name_en,
  sort_order = EXCLUDED.sort_order,
  active = TRUE;
