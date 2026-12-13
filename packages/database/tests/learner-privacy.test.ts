import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations, withRequestContext, type Pool } from '../src/index.js';
import { createIsolatedTestDatabase } from './test-database.js';

const base = process.env.TEST_DATABASE_URL;
const suite = base ? describe : describe.skip;
const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../migrations');
suite('Learner consent and scoped suspension', () => {
  let pool: Pool;
  let runtime: Pool;
  let role: string;
  let dispose: () => Promise<void>;
  let principal: string;
  let region: string;
  let otherRegion: string;
  let person: string;
  let identity: string;
  let assignment: string;
  let token: string;
  let sequence: number;
  const query = <Row extends pg.QueryResultRow>(
    sql: string,
    values: unknown[] = [],
    worker = false
  ) =>
    withRequestContext(
      runtime,
      worker ? 'qigong_worker_runtime' : 'qigong_api_runtime',
      { requestId: randomUUID() },
      (client) => client.query<Row>(sql, values)
    );
  const learner = async (targetRegion = region, name = 'Secret legal learner name') => {
    const subject = String(++sequence);
    const target = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.people(preferred_name,practice_timezone) VALUES($1,'UTC') RETURNING id",
        [name]
      )
    ).rows[0]!.id;
    const ident = (
      await pool.query<{ id: string }>(
        "INSERT INTO identity.platform_identities(person_id,platform,external_subject_id) VALUES($1,'telegram',$2) RETURNING id",
        [target, subject]
      )
    ).rows[0]!.id;
    await pool.query(
      "INSERT INTO identity.person_interaction_channels(person_id,platform_identity_id,activation_source,valid_from) VALUES($1,$2,'onboarding',clock_timestamp()-INTERVAL '1 day')",
      [target, ident]
    );
    await pool.query(
      "INSERT INTO identity.onboarding_applications(platform,external_subject_id,display_name,learner_name,website_email,phone_e164,requested_region_id,status,person_id,decided_at,decided_by_principal_id) VALUES('telegram',$1,$2,$2,'private@example.test','+886912345600',$3,'approved',$4,CURRENT_TIMESTAMP,$5)",
      [subject, name, targetRegion, target, principal]
    );
    const assign = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.person_region_assignments(person_id,region_id,assignment_type,valid_from) VALUES($1,$2,'primary',CURRENT_DATE-500) RETURNING id",
        [target, targetRegion]
      )
    ).rows[0]!.id;
    const credential = randomBytes(32).toString('base64url');
    if (
      (await pool.query("SELECT 1 FROM platform.learner_privacy_policies WHERE state='active'"))
        .rowCount
    )
      await accept('telegram', subject);
    await query('SELECT platform.begin_telegram_checkin($1,$2)', [subject, credential]);
    return { person: target, identity: ident, assignment: assign, token: credential, subject };
  };
  const seed = async (
    offset: number,
    methods = ['dayan_chu'],
    target = { person, identity, assignment },
    kind = 'regular',
    hour = 6
  ) => {
    const id = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.checkins(person_id,submitted_via_identity_id,practice_date,practice_timezone,entry_kind,region_assignment_id,created_at) VALUES($1,$2,CURRENT_DATE+$3::integer,'UTC',$4,$5,(CURRENT_DATE+$3::integer+make_time($6::integer,0,0)) AT TIME ZONE 'UTC') RETURNING id",
        [target.person, target.identity, offset, kind, target.assignment, hour]
      )
    ).rows[0]!.id;
    await pool.query(
      'INSERT INTO core.checkin_method_selections(checkin_id,practice_method_id) SELECT $1,id FROM core.practice_methods WHERE code=ANY($2::text[])',
      [id, methods]
    );
    return id;
  };
  beforeEach(async () => {
    const isolated = await createIsolatedTestDatabase(base!);
    pool = isolated.pool;
    dispose = () => isolated.dispose();
    await runMigrations(pool, directory, 'journal-test');
    role = 'qigong_workspace_' + randomUUID().replaceAll('-', '');
    const password = randomBytes(24).toString('hex');
    await pool.query(`CREATE ROLE ${role} LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${password}'`);
    await pool.query(`GRANT qigong_api_runtime,qigong_worker_runtime TO ${role}`);
    const url = new URL(isolated.databaseUrl);
    url.username = role;
    url.password = password;
    runtime = new pg.Pool({ connectionString: url.href });
    principal = (
      await pool.query<{ id: string }>(
        "INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES('https://workspace.test','root','Workspace test') RETURNING id"
      )
    ).rows[0]!.id;
    const global = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(code,region_type,name_zh_tw,name_en) VALUES('workspace-global','global','全球','Global') RETURNING id"
      )
    ).rows[0]!.id;
    const country = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES($1,'workspace-country','country','國家','Country') RETURNING id",
        [global]
      )
    ).rows[0]!.id;
    const regions = (
      await pool.query<{ id: string }>(
        "INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES($1,'workspace-region','operational','區域','Region'),($1,'workspace-other','operational','他區','Other') RETURNING id",
        [country]
      )
    ).rows;
    region = regions[0]!.id;
    otherRegion = regions[1]!.id;
    sequence = 200000;
    ({ person, identity, assignment, token } = await learner());
  });
  afterEach(async () => {
    await runtime?.end();
    if (role) {
      await pool.query(`DROP OWNED BY ${role}`);
      await pool.query(`DROP ROLE ${role}`);
    }
    await dispose?.();
  });

  const policy = async () => {
    const notice = (
      await query<{ data: { version: string; hash: string } }>(
        'SELECT platform.privacy_notice() data'
      )
    ).rows[0]!.data;
    await pool.query(
      "UPDATE platform.learner_privacy_policies SET state='active' WHERE version=$1",
      [notice.version]
    );
    return notice;
  };
  const subject = async () =>
    (
      await pool.query<{ subject: string }>(
        'SELECT external_subject_id subject FROM identity.platform_identities WHERE id=$1',
        [identity]
      )
    ).rows[0]!.subject;
  const accept = async (platform = 'telegram', external?: string, reflections = true) => {
    const p = await policy(),
      secret = randomBytes(32).toString('base64url'),
      s = external ?? (await subject());
    await query('SELECT platform.begin_privacy_gate($1,$2,$3)', [platform, s, secret]);
    await query('SELECT platform.accept_privacy($1,$2,$3,$4,$5,TRUE,$6)', [
      platform,
      secret,
      p.version,
      p.hash,
      'en',
      reflections
    ]);
    return { secret, ...p };
  };
  const adminQuery = <Row extends pg.QueryResultRow>(sql: string, values: unknown[] = []) =>
    withRequestContext(
      runtime,
      'qigong_api_runtime',
      { requestId: randomUUID(), principalId: principal },
      (c) => c.query<Row>(sql, values)
    );
  const grant = async (code = 'super_admin', scope: string | null = null) => {
    await pool.query('DELETE FROM admin.role_grants WHERE principal_id=$1', [principal]);
    await pool.query(
      "INSERT INTO admin.role_grants(principal_id,role_id,scope_type,region_id,valid_from,reason) SELECT $1,id,$2,$3,clock_timestamp()-INTERVAL '1 day','Consent fixture' FROM admin.roles WHERE code=$4",
      [principal, scope ? 'region' : 'global', scope, code]
    );
  };
  it('starts draft, without acceptance or publications or direct runtime access', async () => {
    expect(
      (await query<{ data: { active: boolean } }>('SELECT platform.privacy_notice() data')).rows[0]!
        .data.active
    ).toBe(false);
    expect(
      (await pool.query<{ count: string }>('SELECT count(*) FROM core.journal_publications'))
        .rows[0]!.count
    ).toBe('0');
    for (const table of [
      'learner_privacy_policies',
      'learner_privacy_sessions',
      'learner_privacy_acceptances',
      'learner_access_states'
    ])
      await expect(query('SELECT * FROM platform.' + table)).rejects.toThrow('permission denied');
    await expect(
      query('SELECT platform._pre_privacy_telegram_checkin_person($1)', [token])
    ).rejects.toThrow('permission denied');
  });
  it('blocks existing credentials and binds explicit acceptance to provider, version and document hash', async () => {
    await policy();
    await expect(
      query(
        'SELECT identity.submit_application($1,$2,$3,$4)',
        ['telegram', await subject(), 'Worker attempt', region],
        true
      )
    ).rejects.toThrow('privacy acceptance required');
    await expect(query('SELECT platform.telegram_checkin_history($1)', [token])).rejects.toThrow(
      'privacy acceptance required'
    );
    const p = await accept();
    expect((await query('SELECT platform.telegram_checkin_history($1)', [token])).rowCount).toBe(1);
    await expect(
      query('SELECT platform.accept_privacy($1,$2,$3,$4,$5,TRUE,TRUE)', [
        'line',
        p.secret,
        p.version,
        p.hash,
        'en'
      ])
    ).rejects.toThrow('privacy session unavailable');
    await expect(
      query('SELECT platform.accept_privacy($1,$2,$3,$4,$5,FALSE,TRUE)', [
        'telegram',
        p.secret,
        p.version,
        p.hash,
        'en'
      ])
    ).rejects.toThrow('invalid privacy acceptance');
    await expect(
      query('SELECT platform.accept_privacy($1,$2,$3,$4,$5,TRUE,TRUE)', [
        'telegram',
        p.secret,
        p.version,
        '0'.repeat(64),
        'en'
      ])
    ).rejects.toThrow('privacy policy conflict');
  });
  it.each(['line', 'whatsapp'] as const)(
    'requires %s consent independently before onboarding or reading',
    async (provider) => {
      const external = provider === 'line' ? 'U' + 'a'.repeat(32) : '886912345678';
      await policy();
      const s = randomBytes(32).toString('base64url');
      await expect(
        query(
          provider === 'line'
            ? 'SELECT platform.begin_line_link($1,$2)'
            : "SELECT platform.begin_whatsapp_link($1,$2,'apply')",
          [external, s]
        )
      ).rejects.toThrow('privacy acceptance required');
      await accept(provider, external);
      expect(
        (
          await query(
            provider === 'line'
              ? 'SELECT platform.begin_line_link($1,$2)'
              : "SELECT platform.begin_whatsapp_link($1,$2,'apply')",
            [external, s]
          )
        ).rowCount
      ).toBe(1);
    }
  );
  it('does not publish old private corrections, but defaults new practice-only entries to sharing', async () => {
    const old = await seed(-1);
    await accept();
    await pool.query(
      "INSERT INTO core.checkin_notes(checkin_id,person_id,practice_note) VALUES($1,$2,'Old private')",
      [old, person]
    );
    expect(
      (await pool.query<{ count: string }>('SELECT count(*) FROM core.journal_publications'))
        .rows[0]!.count
    ).toBe('0');
    const current = await seed(0);
    expect(
      (
        await pool.query(
          'SELECT active,external_enabled,shared_with_staff,note_snapshot FROM core.journal_publications WHERE checkin_id=$1',
          [current]
        )
      ).rows[0]
    ).toMatchObject({
      active: true,
      external_enabled: false,
      shared_with_staff: true,
      note_snapshot: ''
    });
  });
  it('requires optional reflection consent before saving notes without preventing practice-only use', async () => {
    await accept('telegram', undefined, false);
    const id = await seed(0);
    await expect(
      query('SELECT platform.save_practice_note($1,$2,$3,$4,$5)', [
        'telegram',
        token,
        id,
        'Health-related reflection',
        []
      ])
    ).rejects.toThrow('reflection consent required');
    await accept();
    await query('SELECT platform.save_practice_note($1,$2,$3,$4,$5)', [
      'telegram',
      token,
      id,
      'Consented reflection',
      []
    ]);
    expect(
      (
        await pool.query<{ note_snapshot: string }>(
          'SELECT note_snapshot FROM core.journal_publications WHERE checkin_id=$1',
          [id]
        )
      ).rows[0]!.note_snapshot
    ).toBe('Consented reflection');
    const v = (
      await pool.query<{ revision: number }>(
        'SELECT revision FROM core.journal_publications WHERE checkin_id=$1',
        [id]
      )
    ).rows[0]!.revision;
    await query('SELECT platform.journal_publish($1,$2,$3,FALSE,TRUE,FALSE,FALSE,$4,$5)', [
      token,
      id,
      v,
      'Alias',
      '0'.repeat(64)
    ]);
    await query('SELECT platform.save_practice_note($1,$2,$3,$4,$5)', [
      'telegram',
      token,
      id,
      'Edited withdrawn reflection',
      []
    ]);
    expect(
      (
        await pool.query<{ active: boolean }>(
          'SELECT active FROM core.journal_publications WHERE checkin_id=$1',
          [id]
        )
      ).rows[0]!.active
    ).toBe(false);
  });
  it('stops reflection sharing on consent withdrawal and requires fresh external opt-in after corrections', async () => {
    await accept();
    const id = await seed(0);
    await query('SELECT platform.save_practice_note($1,$2,$3,$4,$5)', [
      'telegram',
      token,
      id,
      'Original reflection',
      []
    ]);
    const row = (
      await pool.query<{ revision: number; hash: string }>(
        "SELECT p.revision,encode(public.digest(platform.journal_source($1)::text,'sha256'),'hex') hash FROM core.journal_publications p WHERE checkin_id=$1",
        [id]
      )
    ).rows[0]!;
    await query('SELECT platform.journal_publish($1,$2,$3,TRUE,TRUE,FALSE,TRUE,$4,$5)', [
      token,
      id,
      row.revision,
      'Alias',
      row.hash
    ]);
    expect(
      (
        await pool.query<{ external_enabled: boolean }>(
          'SELECT external_enabled FROM core.journal_publications WHERE checkin_id=$1',
          [id]
        )
      ).rows[0]!.external_enabled
    ).toBe(true);
    await query('SELECT platform.save_practice_note($1,$2,$3,$4,$5)', [
      'telegram',
      token,
      id,
      'Corrected reflection',
      []
    ]);
    expect(
      (
        await pool.query<{ external_enabled: boolean }>(
          'SELECT external_enabled FROM core.journal_publications WHERE checkin_id=$1',
          [id]
        )
      ).rows[0]!.external_enabled
    ).toBe(false);
    await accept('telegram', undefined, false);
    expect(
      (
        await pool.query<{ note_snapshot: string }>(
          'SELECT note_snapshot FROM core.journal_publications WHERE checkin_id=$1',
          [id]
        )
      ).rows[0]!.note_snapshot
    ).toBe('');
    expect(
      (
        await pool.query<{ practice_note: string }>(
          'SELECT practice_note FROM core.checkin_notes WHERE checkin_id=$1',
          [id]
        )
      ).rows[0]!.practice_note
    ).toBe('Corrected reflection');
  });
  it('suspends only scoped learners, preserves independent accounts and requires versions', async () => {
    await accept();
    const current = await seed(0);
    await grant('regional_admin', region);
    const outside = await learner(otherRegion);
    await expect(
      adminQuery('SELECT admin.suspend_learner($1,1,$2)', [outside.person, 'Withdrawn'])
    ).rejects.toThrow('learner unavailable');
    await expect(
      adminQuery('SELECT admin.suspend_learner($1,9,$2)', [person, 'Withdrawn'])
    ).rejects.toThrow('learner access conflict');
    const result = await adminQuery<{ data: { status: string; version: number } }>(
      'SELECT admin.suspend_learner($1,1,$2) data',
      [person, 'Course withdrawn']
    );
    expect(result.rows[0]!.data).toEqual({ version: 2, status: 'suspended' });
    expect(
      (
        await pool.query<{ status: string }>('SELECT status FROM identity.people WHERE id=$1', [
          outside.person
        ])
      ).rows[0]!.status
    ).toBe('active');
    expect((await pool.query('SELECT id FROM core.checkins WHERE id=$1', [current])).rowCount).toBe(
      1
    );
    await expect(
      query('SELECT platform.telegram_workspace_report($1,$2,$3)', [token, 'profile', 'en'])
    ).rejects.toThrow();
  });
  it('reproduces invalid future-start closure without weakening constraints, then suspends a historical active fixture', async () => {
    await grant('regional_admin', region);
    await expect(
      pool.query(
        'UPDATE identity.person_interaction_channels SET valid_to=valid_from WHERE person_id=$1',
        [person]
      )
    ).rejects.toMatchObject({ code: '23514', constraint: 'person_interaction_channels_check' });
    await pool.query(
      "UPDATE identity.person_interaction_channels SET valid_from=clock_timestamp()+INTERVAL '1 day' WHERE person_id=$1",
      [person]
    );
    await expect(
      adminQuery('SELECT admin.suspend_learner($1,1,$2)', [
        person,
        'Synthetic future-start reproduction'
      ])
    ).rejects.toMatchObject({ code: '23514', constraint: 'person_interaction_channels_check' });
    expect(
      (
        await pool.query<{ status: string }>('SELECT status FROM identity.people WHERE id=$1', [
          person
        ])
      ).rows[0]?.status
    ).toBe('active');
    expect(
      (
        await pool.query(
          'SELECT id FROM identity.person_interaction_channels WHERE person_id=$1 AND valid_to IS NULL',
          [person]
        )
      ).rowCount
    ).toBe(1);
    // Repair only the disposable fixture: this learner is meant to be active already.
    await pool.query(
      "UPDATE identity.person_interaction_channels SET valid_from=clock_timestamp()-INTERVAL '1 day' WHERE person_id=$1",
      [person]
    );
    await adminQuery('SELECT admin.suspend_learner($1,1,$2)', [
      person,
      'Synthetic historical fixture'
    ]);
    expect(
      (
        await pool.query<{ closed: boolean }>(
          'SELECT valid_to>valid_from AS closed FROM identity.person_interaction_channels WHERE person_id=$1',
          [person]
        )
      ).rows[0]?.closed
    ).toBe(true);
    await expect(
      query('SELECT platform.telegram_workspace_report($1,$2,$3)', [token, 'profile', 'en'])
    ).rejects.toThrow();
  });
  it('rechecks regional grant expiry after waiting for the authorization lock', async () => {
    await grant('regional_admin', region);
    const hold = await pool.connect();
    await hold.query('BEGIN');
    await hold.query('SELECT pg_advisory_xact_lock(1919,1)');
    const pending = adminQuery('SELECT admin.suspend_learner($1,1,$2)', [
      person,
      'Queued suspension'
    ]).then(
      () => true,
      () => false
    );
    let queued = false;
    for (let i = 0; i < 80; i++) {
      const q = await pool.query<{ n: string }>(
        "SELECT count(*) n FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock' AND query LIKE '%admin.suspend_learner%'",
        [role]
      );
      if (Number(q.rows[0]!.n) > 0) {
        queued = true;
        break;
      }
      await delay(10);
    }
    await pool.query(
      "UPDATE admin.role_grants SET valid_to=clock_timestamp()+INTERVAL '100 milliseconds' WHERE principal_id=$1",
      [principal]
    );
    await delay(200);
    await hold.query('COMMIT');
    hold.release();
    expect(queued).toBe(true);
    expect(await pending).toBe(false);
    expect(
      (
        await pool.query<{ status: string }>('SELECT status FROM identity.people WHERE id=$1', [
          person
        ])
      ).rows[0]!.status
    ).toBe('active');
  });
  it('hides retired shares from learners but retains authorized staff history without exposing old private entries', async () => {
    const old = await seed(-1);
    await pool.query(
      "INSERT INTO core.checkin_notes(checkin_id,person_id,practice_note) VALUES($1,$2,'Older private reflection')",
      [old, person]
    );
    await accept();
    const id = await seed(0);
    await query('SELECT platform.save_practice_note($1,$2,$3,$4,$5)', [
      'telegram',
      token,
      id,
      'Shared reflection',
      []
    ]);
    const other = await learner(otherRegion);
    await grant('regional_admin', region);
    await adminQuery('SELECT admin.suspend_learner($1,1,$2)', [person, 'Course paused']);
    expect(
      (
        await query<{ data: { total: number } }>('SELECT platform.journal_feed($1,$2,1) data', [
          other.token,
          'en'
        ])
      ).rows[0]!.data.total
    ).toBe(0);
    await grant('global_viewer');
    const staff = (
      await adminQuery<{ data: { total: number; entries: unknown[] } }>(
        'SELECT admin.shared_journal($1,1) data',
        ['en']
      )
    ).rows[0]!.data;
    expect(staff.total).toBe(1);
    expect(JSON.stringify(staff)).toContain('Shared reflection');
    expect(JSON.stringify(staff)).not.toContain('Older private reflection');
    await expect(adminQuery("SELECT admin.practice_journal(NULL,1,'en')")).rejects.toThrow(
      'journal access denied'
    );
    await grant('regional_viewer', region);
    expect(
      (
        await adminQuery<{ data: { total: number } }>(
          "SELECT admin.practice_journal(NULL,1,'en') data"
        )
      ).rows[0]!.data.total
    ).toBe(2);
    await grant('regional_viewer', otherRegion);
    expect(
      (
        await adminQuery<{ data: { total: number } }>(
          "SELECT admin.practice_journal(NULL,1,'en') data"
        )
      ).rows[0]!.data.total
    ).toBe(0);
  });
  it('only lets a super admin explicitly publish the exact draft policy with a reason', async () => {
    const p = (
      await query<{ data: { version: string; hash: string } }>(
        'SELECT platform.privacy_notice() data'
      )
    ).rows[0]!.data;
    await grant('coach_admin');
    await expect(
      adminQuery('SELECT admin.publish_privacy_policy($1,$2,$3)', [p.version, p.hash, 'Reviewed'])
    ).rejects.toThrow('privacy publication denied');
    await grant();
    await adminQuery('SELECT admin.publish_privacy_policy($1,$2,$3)', [
      p.version,
      p.hash,
      'Operator reviewed'
    ]);
    expect(
      (await query<{ data: { active: boolean } }>('SELECT platform.privacy_notice() data')).rows[0]!
        .data.active
    ).toBe(true);
  });
  it('returns scoped learner directory rows with email, privacy status, check-in stats, and attention notices', async () => {
    await grant('coach_admin');
    await expect(adminQuery('SELECT admin.learner_directory() data')).rejects.toThrow(
      'learner access management denied'
    );

    await grant();
    const policy = (
      await query<{ data: { version: string; hash: string } }>(
        'SELECT platform.privacy_notice() data'
      )
    ).rows[0]!.data;
    await adminQuery('SELECT admin.publish_privacy_policy($1,$2,$3)', [
      policy.version,
      policy.hash,
      'Publish for directory test'
    ]);

    const other = await learner(otherRegion, 'Other Region Learner');
    await seed(-20, ['dayan_chu'], { person, identity, assignment });

    await grant('regional_admin', region);
    const dir = (
      await adminQuery<{
        data: {
          total: number;
          summary: {
            totalLearners: number;
            activeCount: number;
            suspendedCount: number;
            attentionCount: number;
          };
          entries: Array<{
            id: string;
            name: string;
            email: string | null;
            privacyStatus: string;
            totalCheckins: number;
            notices: string[];
          }>;
        };
      }>('SELECT admin.learner_directory(1,50,$1,$2,$3,$4,$5,$6,$7) data', [
        'private@example.test',
        'all',
        'all',
        '',
        null,
        'attention',
        'zh_TW'
      ])
    ).rows[0]!.data;
    expect(dir.total).toBe(1);
    expect(dir.summary).toMatchObject({
      totalLearners: 1,
      activeCount: 1,
      suspendedCount: 0,
      attentionCount: 1
    });
    expect(dir.entries[0]).toMatchObject({
      id: person,
      name: 'Secret legal learner name',
      email: 'private@example.test',
      privacyStatus: 'pending',
      totalCheckins: 1,
      notices: ['privacy_pending', 'inactive_14d']
    });
    expect(dir.entries.some((e) => e.id === other.person)).toBe(false);

    await adminQuery('SELECT admin.suspend_learner($1,1,$2)', [person, 'Paused by admin']);
    const afterSuspend = (
      await adminQuery<{
        data: {
          summary: { activeCount: number; suspendedCount: number };
          entries: Array<{ status: string; suspensionReason: string | null; notices: string[] }>;
        };
      }>('SELECT admin.learner_directory(1,50,$1,$2,$3) data', ['', 'suspended', 'suspended'])
    ).rows[0]!.data;
    expect(afterSuspend.summary).toMatchObject({ activeCount: 0, suspendedCount: 1 });
    expect(afterSuspend.entries[0]).toMatchObject({
      status: 'suspended',
      suspensionReason: 'Paused by admin',
      notices: ['suspended']
    });
  });
  it('stores editable bilingual policy content, enforces super_admin and optimistic lock, and updates acceptance hash', async () => {
    const initial = (
      await query<{
        data: {
          version: string;
          hash: string;
          active: boolean;
          contentZhTw: string;
          contentEn: string;
        };
      }>('SELECT platform.privacy_document() data')
    ).rows[0]!.data;
    expect(initial.contentZhTw).toContain('白雁氣功打卡小幫手隱私政策');
    expect(initial.contentEn).toContain('Baiyin Qigong Check-in Helper Privacy Policy');

    await grant('coach_admin');
    await expect(
      adminQuery('SELECT admin.save_privacy_policy($1,$2,$3,$4,$5,$6) data', [
        initial.version,
        initial.hash,
        'a'.repeat(64),
        '# ZH',
        '# EN',
        'Unauthorized'
      ])
    ).rejects.toThrow('privacy publication denied');

    await grant();
    await expect(
      adminQuery('SELECT admin.save_privacy_policy($1,$2,$3,$4,$5,$6) data', [
        initial.version,
        'f'.repeat(64),
        'a'.repeat(64),
        '# ZH',
        '# EN',
        'Conflict'
      ])
    ).rejects.toThrow('privacy policy conflict');

    const newHash = 'b'.repeat(64);
    const saved = (
      await adminQuery<{ data: { hash: string; contentZhTw: string; contentEn: string } }>(
        'SELECT admin.save_privacy_policy($1,$2,$3,$4,$5,$6) data',
        [initial.version, initial.hash, newHash, '# 新版條款', '# Updated Policy', 'Reviewed edit']
      )
    ).rows[0]!.data;
    expect(saved.hash).toBe(newHash);
    expect(saved.contentZhTw).toBe('# 新版條款');
    expect(saved.contentEn).toBe('# Updated Policy');

    await adminQuery('SELECT admin.publish_privacy_policy($1,$2,$3)', [
      initial.version,
      newHash,
      'Publish updated content'
    ]);
    const learnerSubject = await subject();
    await accept('telegram', learnerSubject);
    const checkinId = await seed(0);
    await query('SELECT platform.save_practice_note($1,$2,$3,$4,$5)', [
      'telegram',
      token,
      checkinId,
      'Note shared under revision B',
      []
    ]);
    expect(
      (
        await pool.query<{ note_snapshot: string }>(
          'SELECT note_snapshot FROM core.journal_publications WHERE checkin_id=$1',
          [checkinId]
        )
      ).rows[0]!.note_snapshot
    ).toBe('Note shared under revision B');

    const editedHash = 'c'.repeat(64);
    await adminQuery('SELECT admin.save_privacy_policy($1,$2,$3,$4,$5,$6) data', [
      initial.version,
      newHash,
      editedHash,
      '# 第二次編修條款',
      '# Second Edit Policy',
      'Second edit'
    ]);
    const statusAfterEdit = (
      await pool.query<{ data: { required: boolean } }>(
        'SELECT platform.privacy_status($1,$2) data',
        ['telegram', learnerSubject]
      )
    ).rows[0]!.data;
    expect(statusAfterEdit.required).toBe(true);

    // Re-accept under revision C with reflectionConsent = false (consent withdrawal).
    const gateRes = randomBytes(32).toString('base64url');
    await query('SELECT platform.begin_privacy_gate($1,$2,$3)', [
      'telegram',
      learnerSubject,
      gateRes
    ]);
    await query('SELECT platform.accept_privacy($1,$2,$3,$4,$5,TRUE,FALSE)', [
      'telegram',
      gateRes,
      initial.version,
      editedHash,
      'zh_TW'
    ]);
    const statusAfterReaccept = (
      await pool.query<{ data: { required: boolean; reflectionConsent: boolean } }>(
        'SELECT platform.privacy_status($1,$2) data',
        ['telegram', learnerSubject]
      )
    ).rows[0]!.data;
    expect(statusAfterReaccept.required).toBe(false);
    expect(statusAfterReaccept.reflectionConsent).toBe(false);

    // Historical acceptance provenance remains intact while revision C records withdrawal.
    const historyRows = (
      await pool.query<{ document_hash: string; reflection_consent: boolean }>(
        'SELECT document_hash, reflection_consent FROM platform.learner_privacy_acceptances WHERE platform=$1 ORDER BY accepted_at ASC',
        ['telegram']
      )
    ).rows;
    expect(historyRows).toEqual([
      { document_hash: newHash, reflection_consent: true },
      { document_hash: editedHash, reflection_consent: false }
    ]);

    // Later method edit on the older check-in must NOT republish scrubbed notes.
    await query('SELECT platform.correct_telegram_checkin($1,$2,$3)', [
      token,
      checkinId,
      ['dayan_gao']
    ]);
    expect(
      (
        await pool.query<{ note_snapshot: string; method_snapshot: string[] }>(
          'SELECT note_snapshot, method_snapshot FROM core.journal_publications WHERE checkin_id=$1',
          [checkinId]
        )
      ).rows[0]
    ).toMatchObject({
      note_snapshot: '',
      method_snapshot: [{ en: 'EnerQi Advanced', zh_TW: '大雁高' }]
    });

    // Immutable bilingual revision history retains A, B, and C texts even after subsequent overwrites.
    const revisions = (
      await pool.query<{ document_hash: string; content_zh_tw: string; content_en: string }>(
        'SELECT document_hash, content_zh_tw, content_en FROM platform.learner_privacy_policy_revisions WHERE policy_version=$1',
        [initial.version]
      )
    ).rows;
    expect(revisions.find((r) => r.document_hash === initial.hash)?.content_zh_tw).toContain(
      '白雁氣功打卡小幫手隱私政策'
    );
    expect(revisions.find((r) => r.document_hash === newHash)).toMatchObject({
      content_zh_tw: '# 新版條款',
      content_en: '# Updated Policy'
    });
    expect(revisions.find((r) => r.document_hash === editedHash)).toMatchObject({
      content_zh_tw: '# 第二次編修條款',
      content_en: '# Second Edit Policy'
    });
    await expect(
      pool.query("UPDATE platform.learner_privacy_policy_revisions SET content_en='tampered'")
    ).rejects.toThrow('privacy policy revisions are immutable');

    // Editing a legacy extra policy row with NULL inline content must NOT fabricate an H1 archive row.
    const legacyHash = 'd'.repeat(64);
    const nextLegacyHash = 'e'.repeat(64);
    await pool.query(
      "INSERT INTO platform.learner_privacy_policies(version, document_hash, state, content_zh_tw, content_en) VALUES('legacy-extra-v0', $1, 'draft', NULL, NULL)",
      [legacyHash]
    );
    await adminQuery('SELECT admin.save_privacy_policy($1,$2,$3,$4,$5,$6) data', [
      'legacy-extra-v0',
      legacyHash,
      nextLegacyHash,
      '# 補齊遺留版本繁中',
      '# Backfilled legacy policy',
      'Populate legacy draft'
    ]);
    const legacyRevisions = (
      await pool.query<{ document_hash: string; content_zh_tw: string; content_en: string }>(
        "SELECT document_hash, content_zh_tw, content_en FROM platform.learner_privacy_policy_revisions WHERE policy_version='legacy-extra-v0'"
      )
    ).rows;
    expect(legacyRevisions).toEqual([
      {
        document_hash: nextLegacyHash,
        content_zh_tw: '# 補齊遺留版本繁中',
        content_en: '# Backfilled legacy policy'
      }
    ]);
  });
});
