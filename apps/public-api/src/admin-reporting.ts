import { localeSchema } from './ui-localization.js';
import type { PoolClient } from '@qigong/database';
import { z } from 'zod';
import { adminNameColumn, type AdminLocale } from './admin-locale.js';

export const reportViewSchema = z.enum([
  'filters',
  'overview',
  'status',
  'leaderboard',
  'methods',
  'search',
  'person'
]);
export const reportQuerySchema = z
  .object({
    lang: localeSchema.optional(),
    period: z.enum(['week', 'month', 'quarter', 'year', '30d', '90d']).default('week'),
    date: z.iso
      .date()
      .refine((value) => value >= '0001-01-01')
      .optional(),
    region: z.uuid().optional(),
    platform: z.enum(['telegram', 'line', 'whatsapp']).optional(),
    q: z.string().trim().max(100).default(''),
    personId: z.uuid().optional(),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    top: z.coerce
      .number()
      .pipe(z.union([z.literal(10), z.literal(20), z.literal(30)]))
      .default(10),
    state: z.enum(['checked', 'pending']).default('checked'),
    timezone: z.string().min(1).max(100).default('Asia/Taipei')
  })
  .strict();
export type ReportQuery = z.infer<typeof reportQuerySchema>;
export type ReportView = z.infer<typeof reportViewSchema>;
export interface ReportRange {
  today: string;
  start: string;
  end: string;
  timezone: string;
}
export class ReportError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

const displayNameExpr = (locale: AdminLocale) =>
  `coalesce(nullif(person.preferred_name,''),person.legal_name,person.public_nickname,${locale === 'en' ? "'Unnamed learner'" : "'未命名學員'"})`;

// Every data query runs as qigong_api_runtime with a real session principal.
// RLS is the second boundary, even when filters or IDs are forged by the browser.
const eligibleIdsFor = (locale: AdminLocale, includeDisplayName = false) => `WITH eligible_ids AS (
  SELECT person.id${includeDisplayName ? `, ${displayNameExpr(locale)} AS display_name` : ''}, person.practice_timezone, assignment.region_id
  FROM identity.people person
  LEFT JOIN core.person_region_assignments assignment ON assignment.person_id=person.id
    AND assignment.assignment_type='primary' AND assignment.valid_from<=CURRENT_DATE
    AND (assignment.valid_to IS NULL OR assignment.valid_to>CURRENT_DATE)
  WHERE person.status='active' AND admin.can_access_person(person.id,'stats.read')
    AND admin.can_access_person(person.id,'checkin.read')
    AND ($1::uuid IS NULL OR assignment.region_id=$1)
    AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM identity.platform_identities identity
      WHERE identity.person_id=person.id AND identity.platform=$2 AND identity.revoked_at IS NULL))
    AND ($3::text IS NULL OR ${displayNameExpr(locale)} ILIKE $3 ESCAPE E'\\\\')
    AND ($4::uuid IS NULL OR person.id=$4)
)`;
const parameters = (query: ReportQuery, personId = query.personId) => [
  query.region ?? null,
  query.platform ?? null,
  query.q ? '%' + query.q.replace(/[\\%_]/g, '\\$&') + '%' : null,
  personId ?? null
];
const pageResult = <T>(rows: T[], total: number, query: ReportQuery) => ({
  rows,
  total,
  page: query.page,
  limit: query.limit,
  totalPages: Math.max(1, Math.ceil(total / query.limit))
});

export const getReportRange = async (
  client: PoolClient,
  query: ReportQuery
): Promise<ReportRange> => {
  const zone = await client.query('SELECT 1 FROM pg_timezone_names WHERE name=$1', [
    query.timezone
  ]);
  if (!zone.rowCount) throw new ReportError(400, 'invalid_timezone');
  const range = await client.query<ReportRange>(
    `WITH clock AS (SELECT (CURRENT_TIMESTAMP AT TIME ZONE $1)::date AS today), bounds AS (
    SELECT today,CASE $2 WHEN '30d' THEN today-29 WHEN '90d' THEN today-89
      ELSE date_trunc($2,today::timestamp)::date END AS start FROM clock)
    SELECT today::text,start::text,(today+1)::text AS end,$1::text AS timezone FROM bounds`,
    [query.timezone, query.period]
  );
  const result = range.rows[0]!;
  if (query.date && query.date > result.today) throw new ReportError(400, 'future_report_date');
  return result;
};

interface LearnerRow {
  id: string;
  display_name: string;
  region_name: string | null;
  platforms: string | null;
  practice_timezone: string;
}
interface RankingRow extends LearnerRow {
  total_days: number;
  period_days: number;
  max_streak: number;
  current_streak: number;
  last_checkin: string | null;
}
interface MethodRow {
  code: string;
  name: string;
  parent_name: string | null;
  days: number;
  share: number;
}

const methodSummary = async (
  client: PoolClient,
  query: ReportQuery,
  start: string,
  end: string
) => {
  const eligible = eligibleIdsFor(query.lang ?? 'zh_TW', false);
  const nameColumn = adminNameColumn(query.lang ?? 'zh_TW');
  const methods = await client.query<MethodRow>(
    eligible +
      `, selections AS (
    SELECT selection.practice_method_id
    FROM core.checkins checkin
    JOIN eligible_ids ON eligible_ids.id=checkin.person_id
    JOIN identity.platform_identities identity ON identity.id=checkin.submitted_via_identity_id
    JOIN core.checkin_method_selections selection ON selection.checkin_id=checkin.id
    WHERE checkin.practice_date >= $5::date AND checkin.practice_date < $6::date
      AND ($2::text IS NULL OR identity.platform=$2))
    SELECT method.code,method.${nameColumn} AS name,parent.${nameColumn} AS parent_name,count(*)::integer AS days,
      round(count(*)::numeric*100/nullif(sum(count(*)) OVER (),0),1)::float8 AS share
    FROM selections JOIN core.practice_methods method ON method.id=selections.practice_method_id
    LEFT JOIN core.practice_methods parent ON parent.id=method.parent_id
    GROUP BY method.id,parent.${nameColumn} ORDER BY days DESC,method.sort_order,method.code`,
    [...parameters(query), start, end]
  );
  return methods.rows;
};

export const getAdminReport = async (client: PoolClient, view: ReportView, query: ReportQuery) => {
  const locale = query.lang ?? 'zh_TW';
  const nameColumn = adminNameColumn(locale);
  const access = await client.query<{
    allowed: boolean;
  }>(`SELECT admin.request_principal_id() IS NOT NULL
    AND admin.has_permission('learner.read') AND admin.has_permission('checkin.read') AND admin.has_permission('stats.read') AS allowed`);
  if (!access.rows[0]?.allowed) throw new ReportError(403, 'report_permission_denied');
  const range = await getReportRange(client, query);
  const accessibleRegions = async () =>
    (
      await client.query<{ id: string; name: string }>(
        `SELECT id,${nameColumn} AS name FROM core.regions
      WHERE active AND region_type='operational' AND admin.can_access_region(id,'stats.read')
      AND admin.can_access_region(id,'learner.read') AND admin.can_access_region(id,'checkin.read') ORDER BY code`
      )
    ).rows;
  if (view === 'filters') {
    return { range, regions: await accessibleRegions() };
  }
  const args = parameters(query);
  if (view === 'overview') {
    const summary = await client.query<{
      kpis: {
        active_users: number;
        total_checkins: number;
        learners: number;
        average_daily: number;
      };
      trend: Array<{ date: string; count: number }>;
    }>(
      eligibleIdsFor(locale, false) +
        `, period_practices AS (
        SELECT checkin.person_id, checkin.practice_date
        FROM core.checkins checkin
        JOIN eligible_ids ON eligible_ids.id=checkin.person_id
        JOIN identity.platform_identities identity ON identity.id=checkin.submitted_via_identity_id
        WHERE checkin.practice_date >= $5::date AND checkin.practice_date < $6::date
          AND ($2::text IS NULL OR identity.platform=$2)
      ), kpi_agg AS (
        SELECT count(DISTINCT person_id)::integer AS active_users, count(*)::integer AS total_checkins,
          (SELECT count(*)::integer FROM eligible_ids) AS learners,
          round(count(*)::numeric / greatest($6::date-$5::date,1),1)::float8 AS average_daily
        FROM period_practices
      ), daily_counts AS (
        SELECT practice_date, count(*)::integer AS count FROM period_practices GROUP BY practice_date
      ), trend_rows AS (
        SELECT day::date::text AS date, coalesce(daily_counts.count,0)::integer AS count
        FROM generate_series($5::date::timestamp,($6::date-1)::timestamp,INTERVAL '1 day') day
        LEFT JOIN daily_counts ON daily_counts.practice_date=day::date ORDER BY day
      )
      SELECT
        (SELECT row_to_json(kpi_agg) FROM kpi_agg) AS kpis,
        coalesce((SELECT jsonb_agg(trend_rows) FROM trend_rows),'[]'::jsonb) AS trend`,
      [...args, range.start, range.end]
    );
    const { kpis, trend } = summary.rows[0]!;
    return { range, kpis, trend, regions: await accessibleRegions() };
  }
  if (view === 'status' || view === 'search') {
    const targetDate = query.date ?? range.today;
    const condition =
      view === 'search'
        ? ''
        : `WHERE ${query.state === 'pending' ? 'NOT' : ''} EXISTS (
            SELECT 1 FROM core.checkins checkin
            JOIN identity.platform_identities identity ON identity.id=checkin.submitted_via_identity_id
            WHERE checkin.person_id=eligible_ids.id AND checkin.practice_date=$5::date
              AND ($2::text IS NULL OR identity.platform=$2))
          ${
            query.state === 'pending'
              ? `AND EXISTS (SELECT 1 FROM core.person_region_assignments membership WHERE membership.person_id=eligible_ids.id
            AND membership.assignment_type='primary' AND membership.valid_from<=$5::date
            AND (membership.valid_to IS NULL OR membership.valid_to>$5::date))`
              : ''
          }`;
    // Parameter $5 also appears in the search condition so PostgreSQL can infer it.
    const result = await client.query<{ total: number; rows: LearnerRow[] }>(
      eligibleIdsFor(locale, true) +
        `, selected AS (SELECT id,display_name,practice_timezone,region_id FROM eligible_ids ${condition || 'WHERE $5::date IS NOT NULL'}),
      counted AS (SELECT count(*)::integer AS total FROM selected),
      paged AS (SELECT id,display_name,practice_timezone,region_id FROM selected ORDER BY display_name,id LIMIT $6 OFFSET $7),
      enriched AS (
        SELECT paged.id,paged.display_name,paged.region_id,region.${nameColumn} AS region_name,
          (SELECT string_agg(DISTINCT identity.platform, ', ' ORDER BY identity.platform)
            FROM identity.platform_identities identity WHERE identity.person_id=paged.id AND identity.revoked_at IS NULL) AS platforms,
          paged.practice_timezone
        FROM paged
        LEFT JOIN core.regions region ON region.id=paged.region_id
        ORDER BY paged.display_name,paged.id
      )
      SELECT (SELECT total FROM counted) AS total,
        coalesce((SELECT jsonb_agg(enriched) FROM enriched),'[]'::jsonb) AS rows`,
      [...args, targetDate, query.limit, (query.page - 1) * query.limit]
    );
    const { total, rows } = result.rows[0]!;
    return { range, date: targetDate, state: query.state, ...pageResult(rows, total, query) };
  }
  if (view === 'methods')
    return { range, methods: await methodSummary(client, query, range.start, range.end) };
  if (view === 'leaderboard') {
    const result = await client.query<{
      total: number;
      rows: RankingRow[];
      top: RankingRow[];
      streaks: RankingRow[];
    }>(
      eligibleIdsFor(locale, true) +
        `, practices AS (
        SELECT checkin.person_id,checkin.practice_date
        FROM core.checkins checkin
        JOIN eligible_ids ON eligible_ids.id=checkin.person_id
        JOIN identity.platform_identities identity ON identity.id=checkin.submitted_via_identity_id
        WHERE ($2::text IS NULL OR identity.platform=$2)
      ),
      lifetime_dates AS (
        SELECT person_id,practice_date,
          practice_date-row_number() OVER (PARTITION BY person_id ORDER BY practice_date)::integer AS run
        FROM practices
      ),
      lifetime_runs AS (
        SELECT person_id,count(*)::integer AS length,max(practice_date) AS last_date
        FROM lifetime_dates GROUP BY person_id,run
      ),
      lifetime_stats AS (
        SELECT eligible_ids.id AS person_id,
          coalesce(sum(lr.length),0)::integer AS total_days,
          max(lr.last_date)::text AS last_checkin,
          coalesce(max(lr.length) FILTER (
            WHERE lr.last_date >= (CURRENT_TIMESTAMP AT TIME ZONE eligible_ids.practice_timezone)::date-1
          ),0)::integer AS current_streak
        FROM eligible_ids
        LEFT JOIN lifetime_runs lr ON lr.person_id=eligible_ids.id
        GROUP BY eligible_ids.id,eligible_ids.practice_timezone
      ),
      period_dates AS (
        SELECT person_id,practice_date,
          practice_date-row_number() OVER (PARTITION BY person_id ORDER BY practice_date)::integer AS run
        FROM practices WHERE practice_date >= $5::date AND practice_date < $6::date
      ),
      period_runs AS (
        SELECT person_id,count(*)::integer AS length FROM period_dates GROUP BY person_id,run
      ),
      period_stats AS (
        SELECT person_id,coalesce(sum(length),0)::integer AS period_days,coalesce(max(length),0)::integer AS max_streak
        FROM period_runs GROUP BY person_id
      ),
      ranked AS (
        SELECT eligible_ids.id,eligible_ids.display_name,eligible_ids.practice_timezone,eligible_ids.region_id,
          ls.total_days,coalesce(ps.period_days,0)::integer AS period_days,
          coalesce(ps.max_streak,0)::integer AS max_streak,ls.current_streak,ls.last_checkin
        FROM eligible_ids
        JOIN lifetime_stats ls ON ls.person_id=eligible_ids.id
        LEFT JOIN period_stats ps ON ps.person_id=eligible_ids.id
      ),
      paged_rows AS (
        SELECT * FROM ranked ORDER BY total_days DESC,current_streak DESC,display_name,id LIMIT $7 OFFSET $8
      ),
      top_rows AS (
        SELECT * FROM ranked WHERE period_days>0 ORDER BY period_days DESC,max_streak DESC,display_name,id LIMIT $9
      ),
      streak_rows AS (
        SELECT * FROM ranked WHERE max_streak>0 ORDER BY max_streak DESC,period_days DESC,display_name,id LIMIT $9
      ),
      needed_ids AS (
        SELECT id,region_id FROM paged_rows
        UNION SELECT id,region_id FROM top_rows
        UNION SELECT id,region_id FROM streak_rows
      ),
      details AS (
        SELECT needed_ids.id,region.${nameColumn} AS region_name,
          (SELECT string_agg(DISTINCT identity.platform, ', ' ORDER BY identity.platform)
            FROM identity.platform_identities identity WHERE identity.person_id=needed_ids.id AND identity.revoked_at IS NULL) AS platforms
        FROM needed_ids
        LEFT JOIN core.regions region ON region.id=needed_ids.region_id
      )
      SELECT
        (SELECT count(*)::integer FROM eligible_ids) AS total,
        coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id',r.id,'display_name',r.display_name,'region_id',r.region_id,'region_name',d.region_name,'platforms',d.platforms,
          'practice_timezone',r.practice_timezone,'total_days',r.total_days,'period_days',r.period_days,
          'max_streak',r.max_streak,'current_streak',r.current_streak,'last_checkin',r.last_checkin
        ) ORDER BY r.total_days DESC,r.current_streak DESC,r.display_name,r.id) FROM paged_rows r JOIN details d ON d.id=r.id),'[]'::jsonb) AS rows,
        coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id',r.id,'display_name',r.display_name,'region_id',r.region_id,'region_name',d.region_name,'platforms',d.platforms,
          'practice_timezone',r.practice_timezone,'total_days',r.total_days,'period_days',r.period_days,
          'max_streak',r.max_streak,'current_streak',r.current_streak,'last_checkin',r.last_checkin
        ) ORDER BY r.period_days DESC,r.max_streak DESC,r.display_name,r.id) FROM top_rows r JOIN details d ON d.id=r.id),'[]'::jsonb) AS top,
        coalesce((SELECT jsonb_agg(jsonb_build_object(
          'id',r.id,'display_name',r.display_name,'region_id',r.region_id,'region_name',d.region_name,'platforms',d.platforms,
          'practice_timezone',r.practice_timezone,'total_days',r.total_days,'period_days',r.period_days,
          'max_streak',r.max_streak,'current_streak',r.current_streak,'last_checkin',r.last_checkin
        ) ORDER BY r.max_streak DESC,r.period_days DESC,r.display_name,r.id) FROM streak_rows r JOIN details d ON d.id=r.id),'[]'::jsonb) AS streaks`,
      [...args, range.start, range.end, query.limit, (query.page - 1) * query.limit, query.top]
    );
    const { total, rows, top, streaks } = result.rows[0]!;
    return { range, ...pageResult(rows, total, query), top, streaks };
  }
  if (!query.personId) throw new ReportError(400, 'person_id_required');
  const person = (
    await client.query<LearnerRow>(
      eligibleIdsFor(locale, true) +
        `, details AS (
        SELECT eligible_ids.id,eligible_ids.display_name,eligible_ids.region_id,region.${nameColumn} AS region_name,
          (SELECT string_agg(DISTINCT identity.platform, ', ' ORDER BY identity.platform)
            FROM identity.platform_identities identity WHERE identity.person_id=eligible_ids.id AND identity.revoked_at IS NULL) AS platforms,
          eligible_ids.practice_timezone
        FROM eligible_ids LEFT JOIN core.regions region ON region.id=eligible_ids.region_id
      ) SELECT * FROM details`,
      args
    )
  ).rows[0];
  if (!person) throw new ReportError(404, 'learner_not_found');
  const windowQuery = await client.query<{
    start30: string;
    start90: string;
    total30: number;
    total90: number;
    methods30: MethodRow[];
    methods90: MethodRow[];
  }>(
    eligibleIdsFor(locale, false) +
      `, bounds AS (
      SELECT ($5::date - 29)::date AS start30, ($5::date - 89)::date AS start90
    ),
    window_practices AS (
      SELECT checkin.id,checkin.practice_date, (checkin.practice_date >= bounds.start30) AS in30
      FROM core.checkins checkin
      CROSS JOIN bounds
      JOIN eligible_ids ON eligible_ids.id=checkin.person_id
      JOIN identity.platform_identities identity ON identity.id=checkin.submitted_via_identity_id
      WHERE checkin.practice_date >= bounds.start90 AND checkin.practice_date < $6::date
        AND ($2::text IS NULL OR identity.platform=$2)
    ),
    window_selections AS (
      SELECT wp.in30,selection.practice_method_id
      FROM window_practices wp
      JOIN core.checkin_method_selections selection ON selection.checkin_id=wp.id
    ),
    agg30 AS (
      SELECT method.code,method.${nameColumn} AS name,parent.${nameColumn} AS parent_name,count(*)::integer AS days,
        round(count(*)::numeric*100/nullif(sum(count(*)) OVER (),0),1)::float8 AS share,
        method.sort_order
      FROM window_selections ws
      JOIN core.practice_methods method ON method.id=ws.practice_method_id
      LEFT JOIN core.practice_methods parent ON parent.id=method.parent_id
      WHERE ws.in30
      GROUP BY method.id,parent.${nameColumn}
    ),
    agg90 AS (
      SELECT method.code,method.${nameColumn} AS name,parent.${nameColumn} AS parent_name,count(*)::integer AS days,
        round(count(*)::numeric*100/nullif(sum(count(*)) OVER (),0),1)::float8 AS share,
        method.sort_order
      FROM window_selections ws
      JOIN core.practice_methods method ON method.id=ws.practice_method_id
      LEFT JOIN core.practice_methods parent ON parent.id=method.parent_id
      GROUP BY method.id,parent.${nameColumn}
    )
    SELECT
      (SELECT start30::text FROM bounds) AS start30,
      (SELECT start90::text FROM bounds) AS start90,
      (SELECT count(*)::integer FROM window_practices WHERE in30) AS total30,
      (SELECT count(*)::integer FROM window_practices) AS total90,
      coalesce((SELECT jsonb_agg(jsonb_build_object('code',code,'name',name,'parent_name',parent_name,'days',days,'share',share) ORDER BY days DESC,sort_order,code) FROM agg30),'[]'::jsonb) AS methods30,
      coalesce((SELECT jsonb_agg(jsonb_build_object('code',code,'name',name,'parent_name',parent_name,'days',days,'share',share) ORDER BY days DESC,sort_order,code) FROM agg90),'[]'::jsonb) AS methods90`,
    [...args, range.today, range.end]
  );
  const w = windowQuery.rows[0]!;
  const analyses = [
    { days: 30, totalDays: w.total30, methods: w.methods30 },
    { days: 90, totalDays: w.total90, methods: w.methods90 }
  ];
  const historyResult = await client.query<{
    total: number;
    rows: Array<{
      id: string;
      practice_date: string;
      practice_timezone: string;
      entry_kind: string;
      platform: string;
      created_at: Date;
      methods: string[];
    }>;
  }>(
    eligibleIdsFor(locale, false) +
      `, practices AS (
      SELECT checkin.id,checkin.practice_date,checkin.practice_timezone,checkin.entry_kind,identity.platform,checkin.created_at
      FROM core.checkins checkin
      JOIN eligible_ids ON eligible_ids.id=checkin.person_id
      JOIN identity.platform_identities identity ON identity.id=checkin.submitted_via_identity_id
      WHERE ($2::text IS NULL OR identity.platform=$2)
    ),
    counted AS (SELECT count(*)::integer AS total FROM practices),
    paged AS (SELECT * FROM practices ORDER BY practice_date DESC,id LIMIT $5 OFFSET $6),
    enriched AS (
      SELECT paged.id,paged.practice_date::text,paged.practice_timezone,paged.entry_kind,paged.platform,paged.created_at,
        coalesce((SELECT array_agg(method.${nameColumn} ORDER BY method.sort_order,method.code)
          FROM core.checkin_method_selections selection JOIN core.practice_methods method ON method.id=selection.practice_method_id WHERE selection.checkin_id=paged.id),ARRAY[]::text[]) AS methods
      FROM paged ORDER BY paged.practice_date DESC,paged.id
    )
    SELECT (SELECT total FROM counted) AS total,
      coalesce((SELECT jsonb_agg(enriched) FROM enriched),'[]'::jsonb) AS rows`,
    [...args, query.limit, (query.page - 1) * query.limit]
  );
  const history = historyResult.rows[0]!;
  const historyRows = history.rows.map((row) => ({
    ...row,
    created_at: row.created_at instanceof Date ? row.created_at : new Date(row.created_at)
  }));
  return { range, person, analyses, history: pageResult(historyRows, history.total, query) };
};
