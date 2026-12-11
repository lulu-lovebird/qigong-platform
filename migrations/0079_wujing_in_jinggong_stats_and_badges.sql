-- 0079_wujing_in_jinggong_stats_and_badges.sql
-- Rolls standalone 'wujing_shenghua' (五靜昇華) into 'jinggong' (靜功) for method-analysis mix
-- and whole-group cumulative 'method_jinggong_*' badge evaluation & draft previews, while keeping
-- wujing_shenghua at sort_order = 45 between Guishou and Zhengyang in check-in lists and leaving
-- immutable v1 rule snapshots untouched.

CREATE TABLE core.practice_method_group_rollups (
  method_code TEXT PRIMARY KEY REFERENCES core.practice_methods(code),
  group_code TEXT NOT NULL REFERENCES core.practice_methods(code),
  CHECK (method_code <> group_code)
);

ALTER TABLE core.practice_method_group_rollups ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.practice_method_group_rollups FORCE ROW LEVEL SECURITY;
REVOKE ALL ON core.practice_method_group_rollups FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

INSERT INTO core.practice_method_group_rollups (method_code, group_code)
VALUES ('wujing_shenghua', 'jinggong');

CREATE FUNCTION core._achievement_method_any_match(
  input_checkin UUID,
  input_methods TEXT[],
  allow_rollup BOOLEAN
) RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM core.checkin_method_selections s
    JOIN core.practice_methods m ON m.id = s.practice_method_id
    LEFT JOIN core.practice_method_group_rollups gr
      ON allow_rollup AND gr.method_code = m.code
    LEFT JOIN core.practice_methods grp
      ON grp.code = gr.group_code
    WHERE s.checkin_id = input_checkin
      AND (
        m.code = ANY(input_methods)
        OR (
          allow_rollup
          AND grp.id IS NOT NULL
          AND EXISTS (SELECT 1 FROM core.practice_methods sib WHERE sib.parent_id = grp.id)
          AND NOT EXISTS (
            SELECT 1
            FROM core.practice_methods sib
            WHERE sib.parent_id = grp.id
              AND NOT (sib.code = ANY(input_methods))
          )
        )
      )
  )
$$;

REVOKE ALL ON FUNCTION core._achievement_method_any_match(UUID, TEXT[], BOOLEAN)
  FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

DO $$
DECLARE
  def TEXT;
  old_mix TEXT;
  new_mix TEXT;
BEGIN
  def := pg_get_functiondef('core._achievement_period_qualifies(uuid,text,text[],boolean,boolean,integer,date,date,text,timestamptz)'::regprocedure);
  def := replace(
    def,
    'ELSE EXISTS(SELECT 1 FROM core.checkin_method_selections s JOIN core.practice_methods m ON m.id=s.practice_method_id WHERE s.checkin_id=c.id AND m.code=ANY(input_methods)) END)',
    'ELSE core._achievement_method_any_match(c.id,input_methods,input_kind=''method'') END)'
  );
  IF position('_achievement_method_any_match' IN def) = 0 THEN
    RAISE EXCEPTION 'unexpected definition for core._achievement_period_qualifies';
  END IF;
  EXECUTE def;

  def := pg_get_functiondef('core._legacy_evaluate_practice_badges(uuid)'::regprocedure);
  def := replace(
    def,
    $old$        SELECT count(DISTINCT c.practice_date) INTO count_days FROM core.checkins c
          JOIN core.checkin_method_selections s ON s.checkin_id=c.id
          JOIN core.practice_methods m ON m.id=s.practice_method_id
          WHERE c.person_id=target AND c.practice_date<=anchor AND m.code=ANY(definition.method_codes);$old$,
    $new$        SELECT count(DISTINCT c.practice_date) INTO count_days FROM core.checkins c
          WHERE c.person_id=target AND c.practice_date<=anchor AND core._achievement_method_any_match(c.id,definition.method_codes,TRUE);$new$
  );
  IF position('_achievement_method_any_match' IN def) = 0 THEN
    RAISE EXCEPTION 'unexpected definition for core._legacy_evaluate_practice_badges(uuid)';
  END IF;
  EXECUTE def;

  def := pg_get_functiondef('admin.compute_achievement_config_preview(uuid,integer)'::regprocedure);
  def := replace(
    def,
    'EXISTS(SELECT 1 FROM core.checkin_method_selections s JOIN core.practice_methods m ON m.id=s.practice_method_id WHERE s.checkin_id=c.id AND m.code=ANY(codes)) any_method,',
    'core._achievement_method_any_match(c.id,codes,kind=''method'') any_method,'
  );
  IF position('_achievement_method_any_match' IN def) = 0 THEN
    RAISE EXCEPTION 'unexpected definition for admin.compute_achievement_config_preview(uuid,integer)';
  END IF;
  EXECUTE def;

  old_mix := $old$        SELECT coalesce(p.code,m.code) code,CASE WHEN input_locale='en' THEN coalesce(p.name_en,m.name_en) ELSE coalesce(p.name_zh_tw,m.name_zh_tw) END name,
          count(DISTINCT c.practice_date)::integer days
        FROM core.checkins c JOIN core.checkin_method_selections s ON s.checkin_id=c.id
          JOIN core.practice_methods m ON m.id=s.practice_method_id LEFT JOIN core.practice_methods p ON p.id=m.parent_id
        WHERE c.person_id=target AND c.practice_date BETWEEN start_day AND anchor GROUP BY coalesce(p.code,m.code),2$old$;

  new_mix := $new$        SELECT coalesce(p.code,rg.code,m.code) code,CASE WHEN input_locale='en' THEN coalesce(p.name_en,rg.name_en,m.name_en) ELSE coalesce(p.name_zh_tw,rg.name_zh_tw,m.name_zh_tw) END name,
          count(DISTINCT c.practice_date)::integer days
        FROM core.checkins c JOIN core.checkin_method_selections s ON s.checkin_id=c.id
          JOIN core.practice_methods m ON m.id=s.practice_method_id LEFT JOIN core.practice_methods p ON p.id=m.parent_id
          LEFT JOIN core.practice_method_group_rollups gr ON gr.method_code=m.code LEFT JOIN core.practice_methods rg ON rg.code=gr.group_code
        WHERE c.person_id=target AND c.practice_date BETWEEN start_day AND anchor GROUP BY coalesce(p.code,rg.code,m.code),2$new$;

  def := pg_get_functiondef('platform._pre_privacy_telegram_workspace_report(text,text,text,text,integer,date)'::regprocedure);
  def := replace(def, old_mix, new_mix);
  IF position('practice_method_group_rollups' IN def) = 0 THEN
    RAISE EXCEPTION 'unexpected definition for platform._pre_privacy_telegram_workspace_report';
  END IF;
  EXECUTE def;

  def := pg_get_functiondef('platform._pre_line_profile_channel_workspace_report(text,text,text,text,text,integer,date)'::regprocedure);
  def := replace(def, old_mix, new_mix);
  IF position('practice_method_group_rollups' IN def) = 0 THEN
    RAISE EXCEPTION 'unexpected definition for platform._pre_line_profile_channel_workspace_report';
  END IF;
  EXECUTE def;
END
$$;
