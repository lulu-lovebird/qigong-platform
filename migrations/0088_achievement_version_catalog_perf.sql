-- Optimize admin.achievement_version_catalog by materializing visible people once
-- instead of scanning admin._achievement_people 4x per badge identity in a loop.

CREATE OR REPLACE FUNCTION admin.achievement_version_catalog(
  input_locale TEXT,
  input_region UUID,
  input_platform TEXT,
  input_query TEXT,
  input_year INTEGER
) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  base JSONB;
  result JSONB := '[]'::jsonb;
BEGIN
  base := admin.achievement_catalog(input_locale, input_region, input_platform, input_query, input_year);

  WITH visible AS MATERIALIZED (
    SELECT person_id FROM admin._achievement_people(input_region, input_platform, input_query)
  ),
  awarded_all AS MATERIALIZED (
    SELECT b.badge_code, b.rule_version, b.person_id, b.period, b.revoked_at
    FROM core.person_practice_badges b
    JOIN visible v ON v.person_id = b.person_id
  ),
  identities AS (
    SELECT
      i.code,
      coalesce(
        (
          SELECT r.rule_version
          FROM core.achievement_runtime_versions r
          WHERE r.code = i.code
            AND NOT EXISTS (
              SELECT 1 FROM core.achievement_activation_cancellations c WHERE c.candidate_id = r.candidate_id
            )
          ORDER BY r.effective_date DESC, r.rule_version DESC
          LIMIT 1
        ),
        (
          SELECT r.rule_version
          FROM core.achievement_runtime_versions r
          WHERE r.code = i.code
          ORDER BY r.rule_version DESC
          LIMIT 1
        ),
        (SELECT d.rule_version FROM core.practice_badge_definitions d WHERE d.code = i.code),
        (
          SELECT max(v.rule_version)
          FROM core.achievement_rule_versions v
          WHERE v.badge_code = i.code AND v.provenance = 'legacy_snapshot'
        )
      ) AS selected
    FROM core.achievement_badge_identities i
  ),
  selected_meta AS (
    SELECT
      i.code,
      i.selected,
      admin._achievement_version_definition(i.code, i.selected, input_locale) AS meta
    FROM identities i
  ),
  badge_versions AS (
    SELECT v.badge_code AS code, v.rule_version
    FROM core.achievement_rule_versions v
    WHERE v.provenance = 'legacy_snapshot'
    UNION
    SELECT v.code, v.rule_version
    FROM core.achievement_runtime_versions v
    UNION
    SELECT a.badge_code AS code, a.rule_version
    FROM awarded_all a
  ),
  defs AS (
    SELECT
      bv.code,
      bv.rule_version,
      admin._achievement_version_definition(bv.code, bv.rule_version, input_locale) AS data
    FROM badge_versions bv
  ),
  per_badge AS (
    SELECT
      sm.code,
      sm.meta || jsonb_build_object(
        'versions',
        coalesce(
          (
            SELECT jsonb_agg(
              d.data || jsonb_build_object(
                'isCurrent', d.rule_version = sm.selected,
                'recipientCount',
                coalesce(
                  (
                    SELECT count(DISTINCT a.person_id)
                    FROM awarded_all a
                    WHERE a.badge_code = sm.code
                      AND a.rule_version = d.rule_version
                      AND a.revoked_at IS NULL
                      AND (input_year IS NULL OR d.data->>'kind' NOT IN ('summer', 'winter') OR a.period = input_year::text)
                  ),
                  0
                )
              )
              ORDER BY d.rule_version DESC
            )
            FROM defs d
            WHERE d.code = sm.code
          ),
          '[]'::jsonb
        ),
        'recipientCount',
        coalesce(
          (
            SELECT count(DISTINCT a.person_id)::integer
            FROM awarded_all a
            WHERE a.badge_code = sm.code
              AND a.rule_version = sm.selected
              AND a.revoked_at IS NULL
              AND (input_year IS NULL OR sm.meta->>'kind' NOT IN ('summer', 'winter') OR a.period = input_year::text)
          ),
          0
        ),
        'periods',
        coalesce(
          (
            SELECT jsonb_agg(jsonb_build_object('period', p.period, 'recipientCount', p.n) ORDER BY p.period)
            FROM (
              SELECT a.period, count(DISTINCT a.person_id) AS n
              FROM awarded_all a
              WHERE a.badge_code = sm.code
                AND a.rule_version = sm.selected
                AND a.revoked_at IS NULL
                AND (input_year IS NULL OR sm.meta->>'kind' NOT IN ('summer', 'winter') OR a.period = input_year::text)
              GROUP BY a.period
            ) p
          ),
          '[]'::jsonb
        )
      ) AS badge_json
    FROM selected_meta sm
  )
  SELECT coalesce(jsonb_agg(pb.badge_json ORDER BY pb.code), '[]'::jsonb)
  INTO result
  FROM per_badge pb;

  RETURN base || jsonb_build_object('badges', result, 'versioned', true);
END
$$;
