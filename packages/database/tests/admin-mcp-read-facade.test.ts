/** Developed with ❤️ by Bean, Bird & Badminton Tech Consulting */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations, withRequestContext, type Pool } from '../src/index.js';
import { createIsolatedTestDatabase } from './test-database.js';
import { createAdminMcpPgReadAdapter } from '../../../apps/public-api/src/admin-mcp-pg-read-adapter.js';
import { createAdminMcpReadService } from '../../../apps/public-api/src/admin-mcp-read-service.js';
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
    expect(first.applied.at(-1)).toBe('0081_admin_mcp_phase1_read_facade.sql');
    expect(first.applied).toContain('0064_admin_mcp_read_facade.sql');
    expect(first.applied).toContain('0080_admin_mcp_oidc_principal_resolver.sql');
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
    expect(result.rows).toHaveLength(11);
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
});
