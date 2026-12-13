/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations, withRequestContext, type Pool } from '../src/index.js';
import { createIsolatedTestDatabase } from './test-database.js';
import { createAdminMcpPgReadAdapter } from '../../../apps/public-api/src/admin-mcp-pg-read-adapter.js';
import { createAdminMcpReadService } from '../../../apps/public-api/src/admin-mcp-read-service.js';
import { decryptInviteRevealPayload } from '../../../apps/public-api/src/admin-mcp-invite-reveal.js';
import { createAdminMcpPhase2Service } from '../../../apps/public-api/src/admin-mcp-write-service.js';
import type { AdminMcpReadContext } from '../../../apps/public-api/src/admin-mcp-dispatch.js';

const directory = fileURLToPath(new URL('../../../migrations/', import.meta.url));
const sql = readFileSync(
  new URL('../../../migrations/0064_admin_mcp_read_facade.sql', import.meta.url),
  'utf8'
);
const sql0081 = readFileSync(
  new URL('../../../migrations/0081_admin_mcp_phase1_read_facade.sql', import.meta.url),
  'utf8'
);
const campaignKeys = [
  'id',
  'title',
  'startDate',
  'endDate',
  'timezone',
  'isActive',
  'createdAt',
  'updatedAt'
].sort();
const entryKeys = ['id', 'guideDate', 'title', 'content', 'createdAt', 'updatedAt'].sort();
const venueKeys = ['id', 'regionId', 'code', 'name', 'isActive'].sort();
const campaignId = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const venueId = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const range = { from: '2026-11-01', until: '2026-12-01', timezone: 'Asia/Taipei' };
const calls = [
  ['SELECT admin.mcp_read_guidance_campaigns($1::uuid, $2::integer) AS data', [null, 2]],
  [
    'SELECT admin.mcp_read_guidance_entries($1::uuid, $2::date, $3::integer) AS data',
    [campaignId(1), null, 2]
  ],
  ['SELECT admin.mcp_read_venues($1::uuid, $2::uuid, $3::integer) AS data', [venueId(1), null, 2]]
] as const;

describe('0064 source safety contracts (not execution evidence)', () => {
  it('has exactly three pinned definer reads, each guarded before limit/selectors', () => {
    expect(sql.match(/CREATE FUNCTION admin\.mcp_read_/g)).toHaveLength(3);
    expect(sql.match(/SECURITY DEFINER SET search_path = pg_catalog/g)).toHaveLength(3);
    expect(sql.match(/IF admin\.is_super_admin\(\) IS NOT TRUE THEN/g)).toHaveLength(3);
    expect(sql.match(/p_fetch_limit IS NULL OR p_fetch_limit NOT BETWEEN 1 AND 51/g)).toHaveLength(
      3
    );
    expect(sql.match(/LIMIT p_fetch_limit/g)).toHaveLength(3);
    expect(sql).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|EXECUTE)\b(?! ON| TO)/);
  });
  it('restricts execute grants and never selects whole rows', () => {
    expect(sql).toContain('FROM PUBLIC, qigong_worker_runtime');
    expect(sql).toContain('TO qigong_api_runtime');
    expect(sql).not.toMatch(
      /SELECT \*|to_jsonb\(|jsonb_build_object\([^)]*(?:latitude|longitude|created_by|email|token)/
    );
    expect(sql).not.toMatch(/DISABLE ROW LEVEL SECURITY|BYPASSRLS|GRANT SELECT/);
  });
});

describe('0081 source safety contracts (not execution evidence)', () => {
  it('has eight pinned definer reads, each guarded by super_admin and bounded', () => {
    expect(sql0081.match(/CREATE FUNCTION admin\.mcp_read_/g)).toHaveLength(8);
    expect(sql0081.match(/SECURITY DEFINER SET search_path = pg_catalog/g)).toHaveLength(8);
    expect(sql0081.match(/IF admin\.is_super_admin\(\) IS NOT TRUE THEN/g)).toHaveLength(8);
    expect(sql0081.match(/p_fetch_limit NOT BETWEEN 1 AND 51/g)).toHaveLength(5);
    expect(sql0081).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|TRUNCATE|EXECUTE)\b(?! ON| TO)/);
    expect(sql0081).toContain('FROM PUBLIC, qigong_worker_runtime');
    expect(sql0081).toContain('TO qigong_api_runtime');
    expect(sql0081).not.toMatch(
      /SELECT \*|to_jsonb\(|jsonb_build_object\([^)]*(?:latitude|longitude|email|phone|token_hash|legal_name|before_data|after_data)/
    );
    expect(sql0081).not.toMatch(/DISABLE ROW LEVEL SECURITY|BYPASSRLS|GRANT SELECT/);
  });
});

const databaseUrl = process.env.TEST_DATABASE_URL;
describe.runIf(Boolean(databaseUrl))('0064 real PostgreSQL restricted read facade', () => {
  let pool: Pool;
  let dispose: (() => Promise<void>) | undefined;
  let superPrincipal: string;
  let region: string;
  const deniedPrincipals = new Map<string, string>();
  const read = async (
    statement: string,
    values: readonly unknown[],
    principalId: string | null = superPrincipal,
    selectors = true,
    role: 'qigong_api_runtime' | 'qigong_worker_runtime' = 'qigong_api_runtime'
  ): Promise<unknown> =>
    withRequestContext(
      pool,
      role,
      { requestId: randomUUID(), ...(principalId === null ? {} : { principalId }) },
      async (client) => {
        if (selectors)
          await client.query(
            `SELECT set_config('qigong.mcp_read_from', $1, TRUE),
                    set_config('qigong.mcp_read_until', $2, TRUE),
                    set_config('qigong.mcp_read_timezone', $3, TRUE)`,
            [range.from, range.until, range.timezone]
          );
        const result = await client.query<{ data: unknown }>(statement, [...values]);
        return result.rows[0]?.data;
      }
    );

  beforeAll(async () => {
    const database = await createIsolatedTestDatabase(databaseUrl!);
    pool = database.pool;
    dispose = () => database.dispose();
    const first = await runMigrations(pool, directory);
    expect(first.applied.at(-1)).toBe('0094_sg_my_hk_cross_script_email_phone_match.sql');
    expect(first.applied).toContain('0064_admin_mcp_read_facade.sql');
    expect(first.applied).toContain('0080_admin_mcp_oidc_principal_resolver.sql');
    expect(first.applied).toContain('0081_admin_mcp_phase1_read_facade.sql');
    expect((await runMigrations(pool, directory)).applied).toEqual([]);
    const regions = await pool.query<{ id: string }>(
      `WITH g AS (
         INSERT INTO core.regions(code, region_type, name_zh_tw, name_en)
         VALUES ('mcp-global', 'global', '測試', 'Test') RETURNING id
       ), c AS (
         INSERT INTO core.regions(parent_region_id, code, region_type, name_zh_tw, name_en)
         SELECT id, 'mcp-country', 'country', '測試', 'Test' FROM g RETURNING id
       ) INSERT INTO core.regions(parent_region_id, code, region_type, name_zh_tw, name_en)
         SELECT c.id, 'mcp-region-' || n, 'operational', '測試', 'Test'
         FROM c CROSS JOIN generate_series(1, 2) n RETURNING id`
    );
    region = regions.rows[0]!.id;
    for (const kind of [
      'super',
      'master',
      'viewer',
      'none',
      'suspended',
      'disabled',
      'expired',
      'future',
      'revoked'
    ]) {
      const principal = await pool.query<{ id: string }>(
        `INSERT INTO admin.principals(oidc_issuer, oidc_subject, display_name, status)
         VALUES ('https://mcp.example.invalid', $1, 'Synthetic reviewer', $2) RETURNING id`,
        [kind, kind === 'suspended' || kind === 'disabled' ? kind : 'active']
      );
      const id = principal.rows[0]!.id;
      if (kind === 'super') superPrincipal = id;
      else deniedPrincipals.set(kind, id);
      if (kind !== 'none')
        await pool.query(
          `INSERT INTO admin.role_grants(principal_id, role_id, scope_type, reason, valid_from, valid_to)
           SELECT $1, id, 'global', 'synthetic test grant',
             CASE WHEN $3 = 'future' THEN clock_timestamp() + interval '1 day' ELSE clock_timestamp() - interval '2 days' END,
             CASE WHEN $3 IN ('expired', 'revoked') THEN clock_timestamp() - interval '1 day' ELSE NULL END
           FROM admin.roles WHERE code = $2`,
          [
            id,
            kind === 'master'
              ? 'master_admin'
              : kind === 'viewer'
                ? 'global_viewer'
                : 'super_admin',
            kind
          ]
        );
    }
    await pool.query(
      `INSERT INTO core.practice_guidance_campaigns(id, title, start_date, end_date, timezone, created_by)
       SELECT ('10000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, 'Guidance ' || n,
         '2026-11-01'::date, '2026-12-31'::date, 'Asia/Taipei', $1
       FROM generate_series(1,60) n`,
      [superPrincipal]
    );
    // Low IDs outside each selector must be excluded BEFORE LIMIT, not filtered in JS.
    await pool.query(
      `INSERT INTO core.practice_guidance_campaigns(id, title, start_date, end_date, timezone, created_by)
       VALUES ('00000000-0000-4000-8000-000000000001', 'wrong zone', '2026-11-01', '2026-11-30', 'UTC', $1),
         ('00000000-0000-4000-8000-000000000002', 'ends before window', '2026-10-01', '2026-10-31', 'Asia/Taipei', $1),
         ('00000000-0000-4000-8000-000000000003', 'starts at until', '2026-12-01', '2026-12-31', 'Asia/Taipei', $1)`,
      [superPrincipal]
    );
    await pool.query(
      `INSERT INTO core.practice_guidance_entries(campaign_id, guide_date, title, content)
       SELECT $1, '2026-11-01'::date + n, NULL, 'Inert guidance ' || n FROM generate_series(0,59) n`,
      [campaignId(1)]
    );
    await pool.query(
      `INSERT INTO core.practice_fields(id, region_id, code, name_zh_tw, latitude, longitude, is_active)
       SELECT ('20000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, $1,
         'mcp-venue-' || n, '測試場地', 25, 121, n % 2 = 0 FROM generate_series(1,60) n`,
      [region]
    );
    await pool.query(
      `INSERT INTO core.practice_fields(id, region_id, code, name_zh_tw, latitude, longitude)
       VALUES ('00000000-0000-4000-8000-000000000001', $1, 'other-region', 'Other', 25, 121)`,
      [regions.rows[1]!.id]
    );
  }, 30_000);
  afterAll(async () => {
    await dispose?.();
  });

  it('returns only approved campaign/entry/venue fields in ordered bounded pages', async () => {
    const campaigns = await read(calls[0][0], [null, 51]);
    expect(campaigns).toBeInstanceOf(Array);
    const rows = campaigns as Record<string, unknown>[];
    expect(rows).toHaveLength(51);
    expect(rows[0]?.id).toBe(campaignId(1));
    expect(rows.at(-1)?.id).toBe(campaignId(51));
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(campaignKeys);
    expect(await read(calls[0][0], [campaignId(51), 51])).toHaveLength(9);
    const guidance = (await read(calls[1][0], [campaignId(1), '2026-11-01', 51])) as {
      campaign: Record<string, unknown>;
      entries: Record<string, unknown>[];
    };
    expect(Object.keys(guidance).sort()).toEqual(['campaign', 'entries']);
    expect(Object.keys(guidance.campaign).sort()).toEqual(campaignKeys);
    expect(guidance.entries).toHaveLength(51);
    expect(guidance.entries[0]?.guideDate).toBe('2026-11-02');
    for (const row of guidance.entries) expect(Object.keys(row).sort()).toEqual(entryKeys);
    const fields = (await read(calls[2][0], [region, venueId(1), 51])) as Record<string, unknown>[];
    expect(fields).toHaveLength(51);
    expect(fields[0]?.id).toBe(venueId(2));
    for (const row of fields) {
      expect(Object.keys(row).sort()).toEqual(venueKeys);
      expect(row.regionId).toBe(region);
    }
  });

  it.each([0, -1, 52, null])(
    'rejects invalid SQL fetch limit %s in every function',
    async (limit) => {
      for (const [statement, values] of calls) {
        const parameters: unknown[] = [...values];
        parameters[parameters.length - 1] = limit;
        await expect(read(statement, parameters)).rejects.toMatchObject({ code: '22023' });
      }
    }
  );

  it('denies missing/non-Super-Admin/inactive/expired/future principals before existence or selectors', async () => {
    for (const principal of [null, ...deniedPrincipals.values()])
      for (const [statement, values] of calls)
        await expect(read(statement, values, principal, false)).rejects.toMatchObject({
          code: '42501'
        });
  });

  it('denies worker execution even with a valid active global Super Admin', async () => {
    for (const [statement, values] of calls)
      await expect(
        read(statement, values, superPrincipal, true, 'qigong_worker_runtime')
      ).rejects.toMatchObject({ code: '42501' });
  });

  it('requires complete transaction-local guidance selectors and does not leak them between reads', async () => {
    await read(calls[0][0], [null, 2]);
    await expect(read(calls[0][0], [null, 2], superPrincipal, false)).rejects.toMatchObject({
      code: '22023'
    });
  });

  it('returns empty pages and reports authorized missing campaigns as P0002 only', async () => {
    expect(await read(calls[0][0], [campaignId(999), 2])).toEqual([]);
    expect(await read(calls[2][0], [randomUUID(), null, 2])).toEqual([]);
    expect(await read(calls[1][0], [campaignId(2), null, 2])).toMatchObject({ entries: [] });
    await expect(read(calls[1][0], [randomUUID(), null, 2])).rejects.toMatchObject({
      code: 'P0002'
    });
  });

  it('catalog ACLs deny PUBLIC/workers; all functions pin search_path and are security definers', async () => {
    const result = await pool.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[];
      api: boolean;
      worker: boolean;
      public_execute: boolean;
    }>(
      `SELECT p.proname, p.prosecdef, p.proconfig,
         has_function_privilege('qigong_api_runtime', p.oid, 'EXECUTE') AS api,
         has_function_privilege('qigong_worker_runtime', p.oid, 'EXECUTE') AS worker,
         EXISTS(SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
       FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='admin' AND p.proname LIKE 'mcp_read_%'`
    );
    expect(result.rows).toHaveLength(20);
    for (const row of result.rows)
      expect(row).toMatchObject({
        prosecdef: true,
        proconfig: ['search_path=pg_catalog'],
        api: true,
        worker: false,
        public_execute: false
      });
  });

  it('runs all operations through the real adapter/service and rechecks grants on the next page', async () => {
    const ctx: AdminMcpReadContext = {
      requestId: randomUUID(),
      signal: new AbortController().signal,
      authorization: {
        principalId: superPrincipal,
        clientId: 'fixture-client',
        principalActive: true,
        isSuperAdmin: true,
        clientAuthorized: true,
        expiresAt: '2099-01-01T00:00:00Z',
        scopes: ['admin:guidance:read', 'admin:venues:read']
      }
    };
    const service = createAdminMcpReadService(createAdminMcpPgReadAdapter(pool, () => 'published'));
    const request = { tool: 'guidance_list', arguments: { ...range, limit: 50, cursor: null } };
    const first = await service.read(request, ctx);
    expect(first).toMatchObject({ ok: true, truncated: true });
    if (!first.ok) throw new Error('fixture');
    expect(
      await service.read(
        { ...request, arguments: { ...request.arguments, cursor: first.nextCursor } },
        ctx
      )
    ).toMatchObject({ ok: true, truncated: false });
    expect(
      await service.read(
        { tool: 'guidance_get', arguments: { campaignId: campaignId(1), limit: 50, cursor: null } },
        ctx
      )
    ).toMatchObject({ ok: true, truncated: true });
    expect(
      await service.read(
        { tool: 'venues_list', arguments: { regionId: region, limit: 50, cursor: null } },
        ctx
      )
    ).toMatchObject({ ok: true, truncated: true });
    await pool.query(
      'UPDATE admin.role_grants SET valid_to=clock_timestamp() WHERE principal_id=$1',
      [superPrincipal]
    );
    try {
      const denied = await service.read(
        { ...request, arguments: { ...request.arguments, cursor: first.nextCursor } },
        ctx
      );
      expect(denied).toMatchObject({ ok: false, error: { code: 'permission_denied' } });
    } finally {
      await pool.query('UPDATE admin.role_grants SET valid_to=NULL WHERE principal_id=$1', [
        superPrincipal
      ]);
    }
  });

  it('resolves only active global super_admin via admin.mcp_resolve_super_admin under qigong_api_runtime', async () => {
    const resolve = (issuerUrl: string, sub: string) =>
      withRequestContext(pool, 'qigong_api_runtime', { requestId: randomUUID() }, (client) =>
        client.query<{ id: string; status: string; role_code: string }>(
          'SELECT id, status, role_code FROM admin.mcp_resolve_super_admin($1, $2)',
          [issuerUrl, sub]
        )
      );

    const active = await resolve('https://mcp.example.invalid', 'super');
    expect(active.rows).toEqual([
      { id: superPrincipal, status: 'active', role_code: 'super_admin' }
    ]);

    for (const denied of [
      'master',
      'viewer',
      'none',
      'suspended',
      'disabled',
      'expired',
      'future',
      'revoked',
      'unknown'
    ]) {
      expect((await resolve('https://mcp.example.invalid', denied)).rows).toEqual([]);
    }
    expect((await resolve('https://wrong.example.invalid', 'super')).rows).toEqual([]);

    await expect(
      withRequestContext(pool, 'qigong_worker_runtime', { requestId: randomUUID() }, (client) =>
        client.query('SELECT * FROM admin.mcp_resolve_super_admin($1, $2)', [
          'https://mcp.example.invalid',
          'super'
        ])
      )
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('serves all eight 0081 phase-one read tools with 0073 minutes and zero PII under qigong_api_runtime', async () => {
    const person = (
      await pool.query<{ id: string }>(
        `INSERT INTO identity.people(preferred_name, legal_name, status)
         VALUES ('王小明', 'Secret Legal Name', 'active') RETURNING id`
      )
    ).rows[0]!.id;
    const identity = (
      await pool.query<{ id: string }>(
        `INSERT INTO identity.platform_identities(person_id, platform, external_subject_id, display_name)
         VALUES ($1, 'line', 'U0123456789abcdef0123456789abcdef', '王小明') RETURNING id`,
        [person]
      )
    ).rows[0]!.id;
    const assignment = (
      await pool.query<{ id: string }>(
        `INSERT INTO core.person_region_assignments(person_id, region_id, assignment_type, valid_from, assigned_by_principal_id)
         VALUES ($1, $2, 'primary', CURRENT_DATE - 30, $3) RETURNING id`,
        [person, region, superPrincipal]
      )
    ).rows[0]!.id;
    const checkin = (
      await pool.query<{ id: string }>(
        `INSERT INTO core.checkins(person_id, submitted_via_identity_id, practice_date, practice_timezone, entry_kind, region_assignment_id)
         VALUES ($1, $2, '2026-11-10', 'Asia/Taipei', 'regular', $3) RETURNING id`,
        [person, identity, assignment]
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO core.checkin_method_selections(checkin_id, practice_method_id)
       SELECT $1, id FROM core.practice_methods WHERE code IN ('dayan_chu', 'huichun_chu')`,
      [checkin]
    );
    const pendingApp = (
      await pool.query<{ id: string }>(
        `INSERT INTO identity.onboarding_applications(platform, external_subject_id, display_name, learner_name, website_email, phone_e164, requested_region_id, status)
         VALUES ('whatsapp', '6591234567', '新學員小華', '新學員小華', 'secret@example.invalid', '+6591234567', $1, 'pending') RETURNING id`,
        [region]
      )
    ).rows[0]!.id;
    const lineInvite = (
      await pool.query<{ id: string }>(
        `INSERT INTO platform.line_invites(token_hash, label, region_id, issuer_id, expires_at, max_uses, uses)
         VALUES (public.digest('mcp-line-invite-active', 'sha256'), 'LINE 測試', $1, $2, clock_timestamp() + interval '7 days', 10, 2) RETURNING id`,
        [region, superPrincipal]
      )
    ).rows[0]!.id;
    const waInviteRevoked = (
      await pool.query<{ id: string }>(
        `INSERT INTO platform.channel_invites(platform, token_hash, label, region_id, issuer_id, expires_at, max_uses, uses, revoked_at)
         VALUES ('whatsapp', public.digest('mcp-wa-invite-revoked', 'sha256'), 'WA 撤銷', $1, $2, clock_timestamp() + interval '7 days', 5, 1, clock_timestamp()) RETURNING id`,
        [region, superPrincipal]
      )
    ).rows[0]!.id;
    const realAttendance = (
      await pool.query<{ id: string }>(
        `INSERT INTO core.field_attendance(person_id, field_id, checkin_method, distance_meters, checkin_at, attendance_date, attendance_timezone, is_test, verification_mode)
         VALUES ($1, $2, 'qr_gps', 12.5, '2026-11-15T00:00:00Z', '2026-11-15', 'Asia/Taipei', FALSE, 'standard') RETURNING id`,
        [person, venueId(2)]
      )
    ).rows[0]!.id;
    // Test/debug attendance must be excluded from MCP summaries and search results.
    await pool.query(
      `INSERT INTO core.field_attendance(person_id, field_id, checkin_method, distance_meters, checkin_at, attendance_date, attendance_timezone, is_test, verification_mode)
       VALUES ($1, $2, 'qr_gps', 999.0, '2026-11-15T00:05:00Z', '2026-11-15', 'Asia/Taipei', TRUE, 'distance_debug')`,
      [person, venueId(2)]
    );
    const auditTarget = randomUUID();
    const auditEvent = (
      await pool.query<{ id: string }>(
        `INSERT INTO audit.events(occurred_at, request_id, actor_principal_id, action, target_type, target_id, scope_type, scope_id, reason, outcome)
         VALUES ('2026-11-12T04:00:00Z', $1, $2, 'channel_invite.revoke', 'channel_invite', $3, 'region', $4, 'private reason', 'success') RETURNING id`,
        [randomUUID(), superPrincipal, auditTarget, region]
      )
    ).rows[0]!.id;

    const fullCtx: AdminMcpReadContext = {
      requestId: randomUUID(),
      signal: new AbortController().signal,
      authorization: {
        principalId: superPrincipal,
        clientId: 'fixture-client',
        principalActive: true,
        isSuperAdmin: true,
        clientAuthorized: true,
        expiresAt: '2099-01-01T00:00:00Z',
        scopes: [
          'admin:summary:read',
          'admin:learners:read',
          'admin:invites:read',
          'admin:guidance:read',
          'admin:venues:read',
          'admin:audit:read'
        ]
      }
    };
    // Adapter without campaignStatus still supports all non-guidance tools.
    const service = createAdminMcpReadService(createAdminMcpPgReadAdapter(pool));

    const summary = await service.read(
      { tool: 'dashboard_get_summary', arguments: { regionId: region, ...range } },
      fullCtx
    );
    expect(summary).toMatchObject({
      ok: true,
      warnings: [],
      truncated: false,
      nextCursor: null,
      data: {
        regionId: region,
        ...range,
        basis: 'all_matching_records',
        learnerCount: 1,
        pendingApplicationCount: 1,
        attendanceCount: 1,
        practiceCheckinCount: 1,
        practiceMinutesTotal: 29
      }
    });

    const searched = await service.read(
      {
        tool: 'learners_search',
        arguments: { regionId: region, query: '小明', cursor: null, limit: 10 }
      },
      fullCtx
    );
    expect(searched).toMatchObject({
      ok: true,
      data: { items: [{ learnerId: person, displayName: '王小明', regionId: region }] }
    });
    expect(JSON.stringify(searched)).not.toContain('Secret Legal Name');

    const learner = await service.read(
      { tool: 'learners_get', arguments: { learnerId: person } },
      fullCtx
    );
    expect(learner).toMatchObject({
      ok: true,
      warnings: [],
      data: { learnerId: person, displayName: '王小明', regionId: region }
    });

    const apps = await service.read(
      {
        tool: 'applications_list',
        arguments: { regionId: region, status: 'pending', cursor: null, limit: 10 }
      },
      fullCtx
    );
    expect(apps).toMatchObject({
      ok: true,
      data: {
        items: [
          {
            applicationId: pendingApp,
            regionId: region,
            displayName: '新學員小華',
            status: 'pending'
          }
        ]
      }
    });
    expect(JSON.stringify(apps)).not.toContain('secret@example.invalid');
    expect(JSON.stringify(apps)).not.toContain('+6591234567');

    const lineInvites = await service.read(
      {
        tool: 'invites_list',
        arguments: { regionId: region, channel: 'line', status: 'active', cursor: null, limit: 10 }
      },
      fullCtx
    );
    expect(lineInvites).toMatchObject({
      ok: true,
      data: {
        items: [
          {
            inviteId: lineInvite,
            regionId: region,
            channel: 'line',
            status: 'active',
            usedCount: 2,
            maxUses: 10
          }
        ]
      }
    });

    const waInvites = await service.read(
      {
        tool: 'invites_list',
        arguments: {
          regionId: region,
          channel: 'whatsapp',
          status: 'revoked',
          cursor: null,
          limit: 10
        }
      },
      fullCtx
    );
    expect(waInvites).toMatchObject({
      ok: true,
      data: {
        items: [
          {
            inviteId: waInviteRevoked,
            regionId: region,
            channel: 'whatsapp',
            status: 'revoked',
            usedCount: 1,
            maxUses: 5
          }
        ]
      }
    });

    const attendance = await service.read(
      {
        tool: 'attendance_search',
        arguments: {
          regionId: region,
          ...range,
          venueId: venueId(2),
          learnerId: person,
          cursor: null,
          limit: 10
        }
      },
      fullCtx
    );
    expect(attendance).toMatchObject({
      ok: true,
      data: {
        items: [
          {
            attendanceId: realAttendance,
            learnerId: person,
            venueId: venueId(2),
            regionId: region,
            date: '2026-11-15',
            method: 'qr_gps'
          }
        ]
      }
    });

    const attendanceSummary = await service.read(
      {
        tool: 'attendance_get_summary',
        arguments: { regionId: region, ...range, venueId: null }
      },
      fullCtx
    );
    expect(attendanceSummary).toMatchObject({
      ok: true,
      warnings: [],
      data: {
        regionId: region,
        ...range,
        basis: 'all_matching_records',
        venueId: null,
        attendanceCount: 1,
        learnerCount: 1,
        attendanceDays: 1
      }
    });

    const audits = await service.read(
      {
        tool: 'audit_search',
        arguments: { regionId: region, ...range, targetId: auditTarget, cursor: null, limit: 10 }
      },
      fullCtx
    );
    expect(audits).toMatchObject({
      ok: true,
      data: {
        items: [
          {
            auditId: auditEvent,
            targetId: auditTarget,
            regionId: region,
            action: 'revoke',
            outcome: 'succeeded'
          }
        ]
      }
    });
    expect(JSON.stringify(audits)).not.toContain('private reason');

    // Non-super-admin principal is rejected at the SQL boundary.
    const masterCtx: AdminMcpReadContext = {
      ...fullCtx,
      authorization: { ...fullCtx.authorization, principalId: deniedPrincipals.get('master')! }
    };
    expect(
      await service.read(
        { tool: 'dashboard_get_summary', arguments: { regionId: region, ...range } },
        masterCtx
      )
    ).toMatchObject({ ok: false, error: { code: 'permission_denied' } });
  });

  it('enforces Phase 2A two-step human approval, idempotency, revision locking, client binding, and ACLs under real PG16', async () => {
    // 1. Verify all 0082 admin.mcp_op_* functions have pinned search_path, SECURITY DEFINER, and runtime-only EXECUTE.
    const opAcls = await pool.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[];
      api: boolean;
      worker: boolean;
      public_execute: boolean;
    }>(
      `SELECT p.proname, p.prosecdef, p.proconfig,
         has_function_privilege('qigong_api_runtime', p.oid, 'EXECUTE') AS api,
         has_function_privilege('qigong_worker_runtime', p.oid, 'EXECUTE') AS worker,
         EXISTS(SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute
       FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
       WHERE n.nspname='admin' AND p.proname LIKE 'mcp_op_%'`
    );
    expect(opAcls.rows).toHaveLength(9);
    for (const row of opAcls.rows) {
      expect(row).toMatchObject({
        prosecdef: true,
        proconfig: ['search_path=pg_catalog'],
        api: true,
        worker: false,
        public_execute: false
      });
    }

    // Create a real Web Admin session for superPrincipal so mcp_op_decide_for_web validates it authentically.
    const webSession = 'mcp-phase2a-web-session-token-0123456789abcdef';
    await pool.query(
      `INSERT INTO admin.sessions (principal_id, token_hash, expires_at)
       VALUES ($1, public.digest($2, 'sha256'), clock_timestamp() + interval '1 hour')`,
      [superPrincipal, webSession]
    );
    const decideWeb = (
      operationId: string,
      decision: 'approve' | 'reject' | 'cancel',
      note?: string
    ) =>
      withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: randomUUID(), principalId: superPrincipal },
        (client) =>
          client.query<{ data: Record<string, unknown> }>(
            'SELECT admin.mcp_op_decide_for_web($1::text, $2::uuid, $3::text, $4::text, 900) AS data',
            [webSession, operationId, decision, note ?? null]
          )
      );

    const phase2 = createAdminMcpPhase2Service({
      pool,
      publicOrigin: 'https://checkin.baiyinqigong.org'
    });
    const makeCtx = (
      clientId = 'codex-client',
      scopes: readonly string[] = [
        'admin:summary:read',
        'admin:guidance:read',
        'admin:guidance:manage'
      ]
    ): AdminMcpReadContext => ({
      requestId: randomUUID(),
      signal: new AbortController().signal,
      authorization: {
        principalId: superPrincipal,
        clientId,
        principalActive: true,
        isSuperAdmin: true,
        clientAuthorized: true,
        expiresAt: '2099-01-01T00:00:00Z',
        scopes
      }
    });

    // 2. regions_list returns operational regions
    const regionsRes = await phase2.execute('regions_list', {}, makeCtx());
    expect(regionsRes.ok).toBe(true);
    if (!regionsRes.ok) throw new Error('expected regions');
    expect(Array.isArray(regionsRes.data.items)).toBe(true);
    expect(
      (regionsRes.data.items as { regionId: string }[]).some((r) => r.regionId === region)
    ).toBe(true);

    // 3. Prepare creating a guidance campaign (no DB mutation yet)
    const createArgs = {
      title: 'Phase 2A 測試指引',
      from: '2027-01-01',
      until: '2027-01-04',
      timezone: 'Asia/Taipei',
      active: false,
      entries: [{ date: '2027-01-01', title: '第一天', content: '靜心調息，專注當下。' }],
      reason: 'Phase 2A integration test',
      idempotencyKey: 'prep-create-1'
    };
    const prep1 = await phase2.execute('guidance_prepare_create', createArgs, makeCtx());
    expect(prep1.ok).toBe(true);
    if (!prep1.ok) throw new Error('expected prepared');
    const opId = prep1.data.operationId as string;
    expect(prep1.data.status).toBe('pending_approval');
    expect(prep1.data.approvalUrl).toBe(
      `https://checkin.baiyinqigong.org/admin/mcp-operations?op=${opId}`
    );

    // Idempotent replay with identical payload returns same operationId; modified payload conflicts.
    const prepReplay = await phase2.execute('guidance_prepare_create', createArgs, makeCtx());
    expect(prepReplay).toMatchObject({ ok: true, data: { operationId: opId } });
    const prepConflict = await phase2.execute(
      'guidance_prepare_create',
      { ...createArgs, title: 'Different Title' },
      makeCtx()
    );
    expect(prepConflict).toMatchObject({ ok: false, error: { code: 'idempotency_conflict' } });

    // Commit BEFORE approval fails with approval_required
    const unapprovedCommit = await phase2.execute(
      'operations_commit',
      { operationId: opId, idempotencyKey: 'commit-1' },
      makeCtx()
    );
    expect(unapprovedCommit).toMatchObject({ ok: false, error: { code: 'approval_required' } });

    // Wrong client cannot inspect or commit
    const wrongClientGet = await phase2.execute(
      'operations_get',
      { operationId: opId },
      makeCtx('other-client')
    );
    expect(wrongClientGet).toMatchObject({ ok: false, error: { code: 'result_unavailable' } });

    // Web Admin approves — still MUST NOT create the campaign yet!
    const approved = await decideWeb(opId, 'approve', 'Looks good');
    expect(approved.rows[0]?.data).toMatchObject({ status: 'approved' });
    const countBeforeCommit = await pool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM core.practice_guidance_campaigns WHERE title = 'Phase 2A 測試指引'`
    );
    expect(countBeforeCommit.rows[0]?.cnt).toBe(0);

    // Commit executes atomically and creates campaign + entry
    const committed = await phase2.execute(
      'operations_commit',
      { operationId: opId, idempotencyKey: 'commit-1' },
      makeCtx()
    );
    expect(committed.ok).toBe(true);
    if (!committed.ok) throw new Error('expected committed');
    expect(committed.data.status).toBe('succeeded');
    const createdResult = committed.data.result as {
      campaignId: string;
      revision: number;
      entryCount: number;
    };
    expect(createdResult.entryCount).toBe(1);
    const createdCampaignId = createdResult.campaignId;

    // Replay commit with same key succeeds idempotently without duplicate insert; different key conflicts.
    const commitReplay = await phase2.execute(
      'operations_commit',
      { operationId: opId, idempotencyKey: 'commit-1' },
      makeCtx()
    );
    expect(commitReplay).toMatchObject({
      ok: true,
      data: { status: 'succeeded', result: createdResult }
    });
    const commitConflict = await phase2.execute(
      'operations_commit',
      { operationId: opId, idempotencyKey: 'commit-different' },
      makeCtx()
    );
    expect(commitConflict).toMatchObject({ ok: false, error: { code: 'idempotency_conflict' } });

    // 4. Stale revision protection on guidance_prepare_update
    const state1 = await phase2.execute(
      'guidance_get_state',
      { campaignId: createdCampaignId },
      makeCtx()
    );
    expect(state1.ok).toBe(true);
    if (!state1.ok) throw new Error('expected state');
    const rev1 = state1.data.revision as number;

    const prepUpdate = await phase2.execute(
      'guidance_prepare_update',
      {
        campaignId: createdCampaignId,
        expectedRevision: rev1,
        title: 'Phase 2A 新標題',
        reason: 'Test stale detection',
        idempotencyKey: 'prep-update-stale'
      },
      makeCtx()
    );
    expect(prepUpdate.ok).toBe(true);
    if (!prepUpdate.ok) throw new Error('expected prepUpdate');
    const staleOpId = prepUpdate.data.operationId as string;
    await decideWeb(staleOpId, 'approve');

    // Out-of-band Web Admin edit bumps revision via trigger!
    await pool.query(
      `UPDATE core.practice_guidance_campaigns SET title = 'Out-of-band Edit' WHERE id = $1`,
      [createdCampaignId]
    );
    const staleCommit = await phase2.execute(
      'operations_commit',
      { operationId: staleOpId, idempotencyKey: 'commit-stale' },
      makeCtx()
    );
    expect(staleCommit).toMatchObject({ ok: false, error: { code: 'version_conflict' } });
    const staleStatus = await phase2.execute(
      'operations_get',
      { operationId: staleOpId },
      makeCtx()
    );
    expect(staleStatus).toMatchObject({ ok: true, data: { status: 'stale' } });

    // 5. guidance_prepare_import + commit, then guidance_prepare_delete + commit
    const state2 = await phase2.execute(
      'guidance_get_state',
      { campaignId: createdCampaignId },
      makeCtx()
    );
    if (!state2.ok) throw new Error('expected state2');
    const rev2 = state2.data.revision as number;
    expect(rev2).toBeGreaterThan(rev1);

    const prepImport = await phase2.execute(
      'guidance_prepare_import',
      {
        campaignId: createdCampaignId,
        expectedRevision: rev2,
        overwriteExisting: false,
        entries: [
          { date: '2027-01-01', content: 'Should be skipped' },
          { date: '2027-01-02', content: '第二天指引內容' }
        ],
        reason: 'Import day 2',
        idempotencyKey: 'prep-import-1'
      },
      makeCtx()
    );
    if (!prepImport.ok) throw new Error('expected prepImport');
    await decideWeb(prepImport.data.operationId as string, 'approve');
    const importCommit = await phase2.execute(
      'operations_commit',
      { operationId: prepImport.data.operationId as string, idempotencyKey: 'commit-import-1' },
      makeCtx()
    );
    expect(importCommit).toMatchObject({
      ok: true,
      data: {
        status: 'succeeded',
        result: {
          campaignId: createdCampaignId,
          insertedCount: 1,
          updatedCount: 0,
          skippedCount: 1
        }
      }
    });

    const state3 = await phase2.execute(
      'guidance_get_state',
      { campaignId: createdCampaignId },
      makeCtx()
    );
    if (!state3.ok) throw new Error('expected state3');
    const prepDelete = await phase2.execute(
      'guidance_prepare_delete',
      {
        campaignId: createdCampaignId,
        expectedRevision: state3.data.revision as number,
        reason: 'Clean up test campaign',
        idempotencyKey: 'prep-delete-1'
      },
      makeCtx()
    );
    if (!prepDelete.ok) throw new Error('expected prepDelete');
    await decideWeb(prepDelete.data.operationId as string, 'approve');

    // Revoking super_admin AFTER Web Admin approval must block commit!
    await pool.query(
      'UPDATE admin.role_grants SET valid_to = clock_timestamp() WHERE principal_id = $1',
      [superPrincipal]
    );
    try {
      const revokedCommit = await phase2.execute(
        'operations_commit',
        { operationId: prepDelete.data.operationId as string, idempotencyKey: 'commit-delete-1' },
        makeCtx()
      );
      expect(revokedCommit).toMatchObject({ ok: false, error: { code: 'permission_denied' } });
    } finally {
      await pool.query('UPDATE admin.role_grants SET valid_to = NULL WHERE principal_id = $1', [
        superPrincipal
      ]);
    }

    // Restoring super_admin allows delete commit to succeed cleanly
    const deleteCommit = await phase2.execute(
      'operations_commit',
      { operationId: prepDelete.data.operationId as string, idempotencyKey: 'commit-delete-1' },
      makeCtx()
    );
    expect(deleteCommit).toMatchObject({
      ok: true,
      data: { status: 'succeeded', result: { campaignId: createdCampaignId, deletedEntries: 2 } }
    });
  });

  it('enforces Phase 2B invite create/revoke two-step approvals and single-use encrypted reveal', async () => {
    const revealKey = randomBytes(32);
    const webSessionToken = 'p2b-web-session-' + 'b'.repeat(28);
    await pool.query(
      `INSERT INTO admin.sessions(principal_id, token_hash, expires_at)
       VALUES ($1, public.digest($2, 'sha256'), clock_timestamp() + INTERVAL '1 hour')`,
      [superPrincipal, webSessionToken]
    );

    // Ensure an allowed operational invite region ('sg-general') exists under the active country region
    const sgRegionRes = await pool.query<{ id: string }>(
      `INSERT INTO core.regions(parent_region_id, code, region_type, name_zh_tw, name_en, active)
       SELECT id, 'sg-general', 'operational', '新加坡', 'Singapore', TRUE
       FROM core.regions
       WHERE code = 'mcp-country'
       ON CONFLICT (code) DO UPDATE SET active = TRUE
       RETURNING id`
    );
    const sgRegionId = sgRegionRes.rows[0]!.id;

    // Runtime role cannot read admin.mcp_invite_reveals directly (FORCE RLS + REVOKE ALL)
    await expect(
      withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: randomUUID(), principalId: superPrincipal },
        (client) => client.query('SELECT * FROM admin.mcp_invite_reveals')
      )
    ).rejects.toThrow(/permission denied/);

    const phase2 = createAdminMcpPhase2Service({
      pool,
      publicOrigin: 'https://checkin.baiyinqigong.org',
      inviteRevealKey: revealKey,
      lineLiffId: '2009000000-AbCd1234',
      inviteTransports: { whatsapp: '886912345678', telegram: 'baiyin_checkin_bot' }
    });
    const makeCtx = () => ({
      requestId: randomUUID(),
      signal: new AbortController().signal,
      authorization: {
        principalId: superPrincipal,
        clientId: 'codex-phase2b',
        principalActive: true as const,
        isSuperAdmin: true as const,
        clientAuthorized: true as const,
        scopes: ['admin:summary:read', 'admin:invites:read', 'admin:invites:manage'],
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      }
    });
    const decideWeb = async (operationId: string, decision: 'approve' | 'reject' | 'cancel') =>
      withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: randomUUID(), principalId: superPrincipal },
        (client) =>
          client.query<{ data: Record<string, unknown> }>(
            'SELECT admin.mcp_op_decide_for_web($1::text, $2::uuid, $3::text, $4::text, 900) AS data',
            [webSessionToken, operationId, decision, 'Reviewed invite']
          )
      );

    // 1. Prepare WhatsApp invite create -> approve -> commit
    const prepWa = await phase2.execute(
      'invites_prepare_create',
      {
        channel: 'whatsapp',
        label: '新馬測試邀請',
        regionId: sgRegionId,
        days: 7,
        maxUses: 25,
        reason: '新馬試辦',
        idempotencyKey: 'wa-prep-1'
      },
      makeCtx()
    );
    expect(prepWa.ok).toBe(true);
    if (!prepWa.ok) throw new Error('expected prepWa');
    const waOpId = prepWa.data.operationId as string;

    await decideWeb(waOpId, 'approve');
    const waCommit = await phase2.execute(
      'operations_commit',
      { operationId: waOpId, idempotencyKey: 'wa-commit-1' },
      makeCtx()
    );
    expect(waCommit.ok).toBe(true);
    if (!waCommit.ok) throw new Error('expected waCommit');
    const waResult = waCommit.data.result as { inviteId: string; revision: number };
    expect(waResult.revision).toBe(1);
    expect(JSON.stringify(waCommit.data)).not.toContain('/whatsapp/join#');
    expect(JSON.stringify(waCommit.data)).not.toContain('wa.me');

    // Idempotent commit replay returns the same result without creating another invite
    const waReplay = await phase2.execute(
      'operations_commit',
      { operationId: waOpId, idempotencyKey: 'wa-commit-1' },
      makeCtx()
    );
    expect(waReplay.ok).toBe(true);
    if (waReplay.ok) {
      expect((waReplay.data.result as { inviteId: string }).inviteId).toBe(waResult.inviteId);
    }

    // 2. Web Admin list shows reveal available (never ciphertext), then single-use reveal decrypts exact token
    const webList = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: randomUUID(), principalId: superPrincipal },
      (client) =>
        client.query<{ data: { items: Array<Record<string, unknown>> } }>(
          "SELECT admin.mcp_op_list_for_web($1::text, 'succeeded', 20) AS data",
          [webSessionToken]
        )
    );
    const listedWa = webList.rows[0]!.data.items.find((item) => item.operationId === waOpId);
    expect(listedWa?.inviteReveal).toMatchObject({ status: 'available', channel: 'whatsapp' });
    expect(JSON.stringify(listedWa)).not.toContain('ciphertext');

    const revealFirst = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: randomUUID(), principalId: superPrincipal },
      (client) =>
        client.query<{ data: Record<string, unknown> }>(
          'SELECT admin.mcp_invite_reveal_for_web($1::text, $2::uuid) AS data',
          [webSessionToken, waOpId]
        )
    );
    expect(revealFirst.rows[0]!.data.status).toBe('revealed');
    const decrypted = decryptInviteRevealPayload(
      revealKey,
      { operationId: waOpId, principalId: superPrincipal },
      revealFirst.rows[0]!.data.ciphertext as string
    );
    const rawToken = decrypted.inviteUrl.split('#')[1]!;
    expect(rawToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Verify stored SHA-256 hash in platform.channel_invites matches the revealed raw token!
    const dbInvite = await pool.query<{ token_hash: Buffer; label: string }>(
      'SELECT token_hash, label FROM platform.channel_invites WHERE id = $1',
      [waResult.inviteId]
    );
    const expectedHash = createHash('sha256').update(rawToken).digest();
    expect(dbInvite.rows[0]!.token_hash.equals(expectedHash)).toBe(true);
    expect(dbInvite.rows[0]!.label).toBe('新馬測試邀請');

    // Second reveal must fail with consumed AND DB ciphertext must be NULL
    const revealSecond = await withRequestContext(
      pool,
      'qigong_api_runtime',
      { requestId: randomUUID(), principalId: superPrincipal },
      (client) =>
        client.query<{ data: Record<string, unknown> }>(
          'SELECT admin.mcp_invite_reveal_for_web($1::text, $2::uuid) AS data',
          [webSessionToken, waOpId]
        )
    );
    expect(revealSecond.rows[0]!.data).toEqual({
      status: 'consumed',
      errorCode: 'invite_reveal_consumed'
    });
    const wipedRow = await pool.query<{ ciphertext: string | null; revealed_at: Date | null }>(
      'SELECT ciphertext, revealed_at FROM admin.mcp_invite_reveals WHERE operation_id = $1',
      [waOpId]
    );
    expect(wipedRow.rows[0]!.ciphertext).toBeNull();
    expect(wipedRow.rows[0]!.revealed_at).not.toBeNull();

    // 3. LINE invite create + invites_get_state + optimistic revision conflict + revoke
    const prepLine = await phase2.execute(
      'invites_prepare_create',
      {
        channel: 'line',
        label: 'LINE 測試邀請',
        regionId: sgRegionId,
        days: 3,
        maxUses: 10,
        reason: 'LINE 邀請',
        idempotencyKey: 'line-prep-1'
      },
      makeCtx()
    );
    if (!prepLine.ok) throw new Error('expected prepLine');
    await decideWeb(prepLine.data.operationId as string, 'approve');
    const lineCommit = await phase2.execute(
      'operations_commit',
      { operationId: prepLine.data.operationId as string, idempotencyKey: 'line-commit-1' },
      makeCtx()
    );
    if (!lineCommit.ok) throw new Error('expected lineCommit');
    const lineInviteId = (lineCommit.data.result as { inviteId: string }).inviteId;

    const lineState = await phase2.execute(
      'invites_get_state',
      { channel: 'line', inviteId: lineInviteId },
      makeCtx()
    );
    expect(lineState).toMatchObject({
      ok: true,
      data: { inviteId: lineInviteId, channel: 'line', status: 'active', revision: 1 }
    });

    // Prepare revoke at revision 1, then simulate concurrent revision bump -> commit must return version_conflict (stale)
    const prepStaleRevoke = await phase2.execute(
      'invites_prepare_revoke',
      {
        channel: 'line',
        inviteId: lineInviteId,
        expectedRevision: 1,
        reason: 'Stale revoke test',
        idempotencyKey: 'line-revoke-stale'
      },
      makeCtx()
    );
    if (!prepStaleRevoke.ok) throw new Error('expected prepStaleRevoke');
    await decideWeb(prepStaleRevoke.data.operationId as string, 'approve');
    await pool.query('UPDATE platform.line_invites SET revision = revision + 1 WHERE id = $1', [
      lineInviteId
    ]);
    const staleCommit = await phase2.execute(
      'operations_commit',
      {
        operationId: prepStaleRevoke.data.operationId as string,
        idempotencyKey: 'line-revoke-stale-commit'
      },
      makeCtx()
    );
    expect(staleCommit).toMatchObject({ ok: false, error: { code: 'version_conflict' } });

    // Prepare revoke at fresh revision 2 -> approve -> commit succeeds
    const prepRevoke2 = await phase2.execute(
      'invites_prepare_revoke',
      {
        channel: 'line',
        inviteId: lineInviteId,
        expectedRevision: 2,
        reason: 'Valid revoke',
        idempotencyKey: 'line-revoke-ok'
      },
      makeCtx()
    );
    if (!prepRevoke2.ok) throw new Error('expected prepRevoke2');
    await decideWeb(prepRevoke2.data.operationId as string, 'approve');
    const revokeCommit = await phase2.execute(
      'operations_commit',
      {
        operationId: prepRevoke2.data.operationId as string,
        idempotencyKey: 'line-revoke-ok-commit'
      },
      makeCtx()
    );
    expect(revokeCommit).toMatchObject({
      ok: true,
      data: {
        status: 'succeeded',
        result: { inviteId: lineInviteId, channel: 'line', revoked: true, revision: 3 }
      }
    });
  });

  it('enforces Phase 2C feeling tags and venue controlled writes with version locking and attendance freeze under real PG16', async () => {
    const webSessionToken = 'p2c-web-session-' + 'c'.repeat(28);
    await pool.query(
      `INSERT INTO admin.sessions(principal_id, token_hash, expires_at)
       VALUES ($1, public.digest($2, 'sha256'), clock_timestamp() + INTERVAL '1 hour')`,
      [superPrincipal, webSessionToken]
    );

    const phase2 = createAdminMcpPhase2Service({
      pool,
      publicOrigin: 'https://checkin.baiyinqigong.org'
    });
    const makeCtx = () => ({
      requestId: randomUUID(),
      signal: new AbortController().signal,
      authorization: {
        principalId: superPrincipal,
        clientId: 'codex-phase2c',
        principalActive: true as const,
        isSuperAdmin: true as const,
        clientAuthorized: true as const,
        scopes: [
          'admin:summary:read',
          'admin:venues:read',
          'admin:tags:manage',
          'admin:venues:manage'
        ],
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      }
    });
    const decideWeb = async (operationId: string, decision: 'approve' | 'reject' | 'cancel') =>
      withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: randomUUID(), principalId: superPrincipal },
        (client) =>
          client.query<{ data: Record<string, unknown> }>(
            'SELECT admin.mcp_op_decide_for_web($1::text, $2::uuid, $3::text, $4::text, 900) AS data',
            [webSessionToken, operationId, decision, 'Reviewed Phase 2C']
          )
      );

    // 1. Quick Feeling Tags: list -> prepare save (add new tag + keep all existing) -> approve -> commit
    const initialTagsRes = await phase2.execute('feeling_tags_list', {}, makeCtx());
    expect(initialTagsRes.ok).toBe(true);
    if (!initialTagsRes.ok) throw new Error('expected initialTagsRes');
    const initialVersion = initialTagsRes.data.version as number;
    const existingTags = initialTagsRes.data.tags as Array<{
      id: string;
      nameZhTw: string;
      nameEn: string;
      nameZhCn: string | null;
      active: boolean;
    }>;

    const prepTags = await phase2.execute(
      'feeling_tags_prepare_save',
      {
        expectedRevision: initialVersion,
        tags: [
          ...existingTags.map((t) => ({
            id: t.id,
            nameZhTw: t.nameZhTw,
            nameEn: t.nameEn,
            ...(t.nameZhCn !== null ? { nameZhCn: t.nameZhCn } : {}),
            active: t.active
          })),
          {
            nameZhTw: '氣血暢通',
            nameEn: 'Smooth Qi Flow',
            nameZhCn: '气血畅通',
            active: true
          }
        ],
        reason: '新增 MCP 測試快速標籤',
        idempotencyKey: 'p2c-tags-1'
      },
      makeCtx()
    );
    expect(prepTags.ok).toBe(true);
    if (!prepTags.ok) throw new Error('expected prepTags');
    await decideWeb(prepTags.data.operationId as string, 'approve');
    const tagsCommit = await phase2.execute(
      'operations_commit',
      { operationId: prepTags.data.operationId as string, idempotencyKey: 'p2c-tags-commit-1' },
      makeCtx()
    );
    expect(tagsCommit).toMatchObject({
      ok: true,
      data: {
        status: 'succeeded',
        result: { version: initialVersion + 1, tagCount: existingTags.length + 1 }
      }
    });

    // Stale version conflict on feeling tags
    const staleTagPrep = await phase2.execute(
      'feeling_tags_prepare_save',
      {
        expectedRevision: initialVersion,
        tags: [
          ...existingTags.map((t) => ({
            id: t.id,
            nameZhTw: t.nameZhTw,
            nameEn: t.nameEn,
            active: t.active
          })),
          {
            nameZhTw: '舊版本測試',
            nameEn: 'Stale Version Test',
            active: true
          }
        ],
        reason: 'stale version',
        idempotencyKey: 'p2c-tags-stale'
      },
      makeCtx()
    );
    expect(staleTagPrep).toMatchObject({ ok: false, error: { code: 'version_conflict' } });

    // 2. Practice Venues: create -> venues_get -> update -> attendance freeze check
    const prepVenueCreate = await phase2.execute(
      'venues_prepare_create',
      {
        regionId: region,
        code: 'tw-mcp-phase2c-park',
        nameZhTw: 'MCP 測試團練公園',
        nameEn: 'MCP Test Park',
        address: '台北市測試路 1 號',
        latitude: 25.033,
        longitude: 121.565,
        radiusMeters: 150,
        timezone: 'Asia/Taipei',
        activeTimeRules: { day_of_week: [0, 6], start_time: '06:30', end_time: '09:00' },
        isActive: true,
        reason: '新增測試團練場地',
        idempotencyKey: 'p2c-venue-create-1'
      },
      makeCtx()
    );
    expect(prepVenueCreate.ok).toBe(true);
    if (!prepVenueCreate.ok) throw new Error('expected prepVenueCreate');
    await decideWeb(prepVenueCreate.data.operationId as string, 'approve');
    const venueCreateCommit = await phase2.execute(
      'operations_commit',
      {
        operationId: prepVenueCreate.data.operationId as string,
        idempotencyKey: 'p2c-venue-create-commit-1'
      },
      makeCtx()
    );
    expect(venueCreateCommit.ok).toBe(true);
    if (!venueCreateCommit.ok) throw new Error('expected venueCreateCommit');
    const createdVenueId = (venueCreateCommit.data.result as { venueId: string }).venueId;

    const venueGet1 = await phase2.execute('venues_get', { venueId: createdVenueId }, makeCtx());
    expect(venueGet1).toMatchObject({
      ok: true,
      data: {
        venueId: createdVenueId,
        code: 'tw-mcp-phase2c-park',
        version: 1,
        hasAttendance: false,
        radiusMeters: 150
      }
    });

    // Update radiusMeters & address -> version becomes 2
    const prepVenueUpdate = await phase2.execute(
      'venues_prepare_update',
      {
        venueId: createdVenueId,
        expectedRevision: 1,
        radiusMeters: 200,
        address: '台北市測試路 2 號',
        reason: '放寬打卡半徑',
        idempotencyKey: 'p2c-venue-upd-1'
      },
      makeCtx()
    );
    expect(prepVenueUpdate.ok).toBe(true);
    if (!prepVenueUpdate.ok) throw new Error('expected prepVenueUpdate');
    await decideWeb(prepVenueUpdate.data.operationId as string, 'approve');
    const venueUpdCommit = await phase2.execute(
      'operations_commit',
      {
        operationId: prepVenueUpdate.data.operationId as string,
        idempotencyKey: 'p2c-venue-upd-commit-1'
      },
      makeCtx()
    );
    expect(venueUpdCommit).toMatchObject({
      ok: true,
      data: { status: 'succeeded', result: { venueId: createdVenueId, version: 2 } }
    });

    // Prepare timezone change BEFORE attendance exists, approve it, then insert a real attendance row
    // -> commit MUST detect attendance freeze and mark operation stale (version_conflict)!
    const prepTzChange = await phase2.execute(
      'venues_prepare_update',
      {
        venueId: createdVenueId,
        expectedRevision: 2,
        timezone: 'Asia/Singapore',
        reason: '測試已有打卡後禁止變更時區',
        idempotencyKey: 'p2c-venue-tz-race'
      },
      makeCtx()
    );
    expect(prepTzChange.ok).toBe(true);
    if (!prepTzChange.ok) throw new Error('expected prepTzChange');
    await decideWeb(prepTzChange.data.operationId as string, 'approve');

    const learnerRow = await pool.query<{ id: string }>('SELECT id FROM identity.people LIMIT 1');
    await pool.query(
      `INSERT INTO core.field_attendance (
         person_id, field_id, checkin_method, distance_meters, checkin_at,
         attendance_date, attendance_timezone, is_test, verification_mode
       ) VALUES (
         $1, $2, 'qr_gps', 10.0, '2026-06-06T07:00:00+08:00'::timestamptz,
         '2026-06-06', 'Asia/Taipei', FALSE, 'standard'
       )`,
      [learnerRow.rows[0]!.id, createdVenueId]
    );

    const frozenCommit = await phase2.execute(
      'operations_commit',
      {
        operationId: prepTzChange.data.operationId as string,
        idempotencyKey: 'p2c-venue-tz-race-commit'
      },
      makeCtx()
    );
    expect(frozenCommit).toMatchObject({ ok: false, error: { code: 'version_conflict' } });

    const venueGet2 = await phase2.execute('venues_get', { venueId: createdVenueId }, makeCtx());
    expect(venueGet2).toMatchObject({
      ok: true,
      data: { venueId: createdVenueId, version: 2, timezone: 'Asia/Taipei', hasAttendance: true }
    });
  });

  it('enforces Phase 2D achievement draft & publication candidate writes without activating rules under real PG16', async () => {
    const webSessionToken = 'p2d-web-session-' + 'd'.repeat(28);
    await pool.query(
      `INSERT INTO admin.sessions(principal_id, token_hash, expires_at)
       VALUES ($1, public.digest($2, 'sha256'), clock_timestamp() + INTERVAL '1 hour')`,
      [superPrincipal, webSessionToken]
    );

    const phase2 = createAdminMcpPhase2Service({
      pool,
      publicOrigin: 'https://checkin.baiyinqigong.org'
    });
    const makeCtx = () => ({
      requestId: randomUUID(),
      signal: new AbortController().signal,
      authorization: {
        principalId: superPrincipal,
        clientId: 'codex-phase2d',
        principalActive: true as const,
        isSuperAdmin: true as const,
        clientAuthorized: true as const,
        scopes: ['admin:summary:read', 'admin:achievements:manage'],
        expiresAt: new Date(Date.now() + 60_000).toISOString()
      }
    });
    const decideWeb = async (operationId: string, decision: 'approve' | 'reject' | 'cancel') =>
      withRequestContext(
        pool,
        'qigong_api_runtime',
        { requestId: randomUUID(), principalId: superPrincipal },
        (client) =>
          client.query<{ data: Record<string, unknown> }>(
            'SELECT admin.mcp_op_decide_for_web($1::text, $2::uuid, $3::text, $4::text, 900) AS data',
            [webSessionToken, operationId, decision, 'Reviewed Phase 2D']
          )
      );

    // 1. Read catalog
    const catalogRes = await phase2.execute('achievements_get_catalog', {}, makeCtx());
    expect(catalogRes.ok).toBe(true);
    if (!catalogRes.ok) throw new Error('expected catalogRes');
    expect(Array.isArray(catalogRes.data.definitions)).toBe(true);

    // 2. Create an independent event draft (future effectiveDate so it is eligible for publication candidate)
    const futureYear = new Date().getUTCFullYear() + 2;
    const startDate = `${futureYear}-07-01`;
    const endDate = `${futureYear}-07-31`;
    const prepCreate = await phase2.execute(
      'achievements_prepare_save_draft',
      {
        expectedRevision: 0,
        subject: 'event',
        code: null,
        year: null,
        config: {
          nameZhTw: 'MCP 測試夏季築基',
          nameZhCn: 'MCP 测试夏季筑基',
          nameEn: 'MCP Test Summer Event',
          description: '由 MCP 建立並於 Web Admin 核准之活動草稿',
          effectiveDate: startDate,
          startDate,
          endDate,
          timezone: 'Asia/Taipei',
          requiredDays: 14,
          continuous: false
        },
        reason: '建立測試活動草稿',
        idempotencyKey: 'p2d-create-1'
      },
      makeCtx()
    );
    expect(prepCreate.ok).toBe(true);
    if (!prepCreate.ok) throw new Error('expected prepCreate');
    await decideWeb(prepCreate.data.operationId as string, 'approve');
    const createCommit = await phase2.execute(
      'operations_commit',
      { operationId: prepCreate.data.operationId as string, idempotencyKey: 'p2d-create-commit-1' },
      makeCtx()
    );
    expect(createCommit.ok).toBe(true);
    if (!createCommit.ok) throw new Error('expected createCommit');
    const draftResult = createCommit.data.result as {
      draftId: string;
      code: string;
      revision: number;
    };
    expect(draftResult.revision).toBe(1);
    expect(draftResult.code).toMatch(/^event_[a-f0-9]{32}$/);

    // 3. List & get draft + publicationReview
    const listDrafts = await phase2.execute('achievements_list_drafts', { page: 1 }, makeCtx());
    expect(listDrafts.ok).toBe(true);

    const getDraft1 = await phase2.execute(
      'achievements_get_draft',
      { draftId: draftResult.draftId },
      makeCtx()
    );
    expect(getDraft1.ok).toBe(true);
    if (!getDraft1.ok) throw new Error('expected getDraft1');
    const review1 = getDraft1.data.publicationReview as {
      revision: number;
      configHash: string;
      baseHash: string;
      sourceHash: string;
      eligible: boolean;
    };
    expect(review1.eligible).toBe(true);

    // 4. Update draft (revision 1 -> 2)
    const prepUpdate = await phase2.execute(
      'achievements_prepare_save_draft',
      {
        draftId: draftResult.draftId,
        expectedRevision: 1,
        subject: 'event',
        code: draftResult.code,
        year: null,
        config: {
          nameZhTw: 'MCP 測試夏季築基（更新版）',
          nameZhCn: 'MCP 测试夏季筑基（更新版）',
          nameEn: 'MCP Test Summer Event v2',
          description: '更新門檻為 21 天',
          effectiveDate: startDate,
          startDate,
          endDate,
          timezone: 'Asia/Taipei',
          requiredDays: 21,
          continuous: true
        },
        reason: '調整達標天數',
        idempotencyKey: 'p2d-update-1'
      },
      makeCtx()
    );
    expect(prepUpdate.ok).toBe(true);
    if (!prepUpdate.ok) throw new Error('expected prepUpdate');
    await decideWeb(prepUpdate.data.operationId as string, 'approve');
    const updateCommit = await phase2.execute(
      'operations_commit',
      { operationId: prepUpdate.data.operationId as string, idempotencyKey: 'p2d-update-commit-1' },
      makeCtx()
    );
    expect(updateCommit).toMatchObject({
      ok: true,
      data: { status: 'succeeded', result: { draftId: draftResult.draftId, revision: 2 } }
    });

    // 5. Prepare publication candidate (awaiting_activation ONLY — NEVER activated!)
    const getDraft2 = await phase2.execute(
      'achievements_get_draft',
      { draftId: draftResult.draftId },
      makeCtx()
    );
    if (!getDraft2.ok) throw new Error('expected getDraft2');
    const review2 = getDraft2.data.publicationReview as {
      revision: number;
      configHash: string;
      baseHash: string;
      sourceHash: string;
      eligible: boolean;
    };
    expect(review2.revision).toBe(2);
    expect(review2.eligible).toBe(true);

    const prepPub = await phase2.execute(
      'achievements_prepare_publication',
      {
        draftId: draftResult.draftId,
        expectedRevision: review2.revision,
        expectedConfigHash: review2.configHash,
        expectedBaseHash: review2.baseHash,
        expectedSourceHash: review2.sourceHash,
        reason: '建立候選發布版本待 Web Admin 正式啟用',
        idempotencyKey: 'p2d-pub-1'
      },
      makeCtx()
    );
    expect(prepPub.ok).toBe(true);
    if (!prepPub.ok) throw new Error('expected prepPub');
    await decideWeb(prepPub.data.operationId as string, 'approve');
    const pubCommit = await phase2.execute(
      'operations_commit',
      { operationId: prepPub.data.operationId as string, idempotencyKey: 'p2d-pub-commit-1' },
      makeCtx()
    );
    expect(pubCommit).toMatchObject({
      ok: true,
      data: {
        status: 'succeeded',
        result: {
          draftId: draftResult.draftId,
          code: draftResult.code,
          state: 'awaiting_activation',
          activationEnabled: false
        }
      }
    });

    // Verify NO live rule version was activated in core.achievement_rule_versions!
    const liveRuleCount = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM core.achievement_rule_versions WHERE badge_code = $1',
      [draftResult.code]
    );
    expect(liveRuleCount.rows[0]!.count).toBe('0');

    // List candidates includes the newly prepared candidate
    const listCandidates = await phase2.execute(
      'achievements_list_candidates',
      { page: 1 },
      makeCtx()
    );
    expect(listCandidates.ok).toBe(true);
    if (listCandidates.ok) {
      const rows = listCandidates.data.rows as Array<{ code: string; state: string }>;
      expect(
        rows.some((r) => r.code === draftResult.code && r.state === 'awaiting_activation')
      ).toBe(true);
    }

    // 6. Archive draft
    const prepArchive = await phase2.execute(
      'achievements_prepare_archive_draft',
      {
        draftId: draftResult.draftId,
        expectedRevision: 2,
        reason: '測試封存草稿',
        idempotencyKey: 'p2d-archive-1'
      },
      makeCtx()
    );
    expect(prepArchive.ok).toBe(true);
    if (!prepArchive.ok) throw new Error('expected prepArchive');
    await decideWeb(prepArchive.data.operationId as string, 'approve');
    const archiveCommit = await phase2.execute(
      'operations_commit',
      {
        operationId: prepArchive.data.operationId as string,
        idempotencyKey: 'p2d-archive-commit-1'
      },
      makeCtx()
    );
    expect(archiveCommit).toMatchObject({
      ok: true,
      data: {
        status: 'succeeded',
        result: { draftId: draftResult.draftId, revision: 3, state: 'archived' }
      }
    });
  });
});
