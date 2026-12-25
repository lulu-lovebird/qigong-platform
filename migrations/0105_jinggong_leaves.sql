-- Append to the existing group. Abort rather than reparent or overwrite a method.
DO $$
DECLARE parent uuid;
BEGIN
  SELECT id INTO STRICT parent FROM core.practice_methods
  WHERE code='jinggong' AND method_type='group' AND active FOR UPDATE;
  IF EXISTS (SELECT FROM core.practice_methods WHERE sort_order BETWEEN 114 AND 116
             OR name_zh_tw IN ('固握功','五靈功','龍潛底')) THEN
    RAISE EXCEPTION 'jinggong leaf catalog conflict';
  END IF;
  INSERT INTO core.practice_methods
    (parent_id,code,method_type,name_zh_tw,name_en,sort_order,active,standard_minutes)
  VALUES
    (parent,'jinggong_guwo','leaf','固握功','Guwo Gong',114,true,9),
    (parent,'jinggong_wuling','leaf','五靈功','Wuling Gong',115,true,10),
    (parent,'jinggong_longqiandi','leaf','龍潛底','Long Qian Di',116,true,10);
END
$$;

CREATE OR REPLACE FUNCTION core._achievement_method_any_match(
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
        -- Frozen whole-group rules name the original three leaves. Retain the
        -- standalone rollup and include new siblings, not subset or combo rules.
        OR (
          allow_rollup
          AND cardinality(input_methods) = 3
          AND input_methods @> ARRAY['jinggong_zhoutian','jinggong_qixing','jinggong_songjing']::text[]
          AND (m.code IN ('jinggong_guwo','jinggong_wuling','jinggong_longqiandi')
               OR gr.group_code = 'jinggong')
        )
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
