import { randomBytes, randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { runMigrations, withRequestContext } from '../src/index.js';
import { createIsolatedTestDatabase } from './test-database.js';

const base = process.env.TEST_DATABASE_URL;
const suite = base ? describe : describe.skip;
const migrations = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../migrations'
);

interface Saved {
  checkinId: string;
  version: number;
  communitySharing?: string;
  communityShared?: boolean;
}

suite('WhatsApp community notes schema73 to74', () => {
  it.each([
    { active: true, privacyOrigin: true },
    { active: false, privacyOrigin: true },
    { active: true, privacyOrigin: false },
    { active: false, privacyOrigin: false }
  ])(
    'preserves an empty legacy manual row (active=$active, privacyOrigin=$privacyOrigin) through edits and retries',
    async ({ active, privacyOrigin }) => {
      const db = await createIsolatedTestDatabase(base!);
      const historical = await mkdtemp(path.join(tmpdir(), 'walegacy-schema73-'));
      const target = await mkdtemp(path.join(tmpdir(), 'walegacy-schema74-'));
      const role = 'qigong_walegacy_' + randomUUID().replaceAll('-', '');
      let runtime: pg.Pool | undefined;
      try {
        for (const name of await readdir(migrations)) {
          if (name.endsWith('.sql') && name < '0074_')
            await copyFile(path.join(migrations, name), path.join(historical, name));
          if (name.endsWith('.sql') && name < '0075_')
            await copyFile(path.join(migrations, name), path.join(target, name));
        }
        await runMigrations(db.pool, historical, 'walegacy-history');
        const password = randomBytes(24).toString('hex');
        await db.pool.query(
          `CREATE ROLE ${role} LOGIN NOINHERIT NOBYPASSRLS PASSWORD '${password}'`
        );
        await db.pool.query(`GRANT qigong_api_runtime TO ${role}`);
        const url = new URL(db.databaseUrl);
        url.username = role;
        url.password = password;
        runtime = new pg.Pool({ connectionString: url.href });
        const query = <R extends Record<string, unknown>>(sql: string, values: unknown[] = []) =>
          withRequestContext(runtime!, 'qigong_api_runtime', { requestId: randomUUID() }, (c) =>
            c.query<R>(sql, values)
          );
        const person = (
          await db.pool.query<{ id: string }>(
            "INSERT INTO identity.people(preferred_name,practice_timezone) VALUES('Synthetic legacy author','UTC') RETURNING id"
          )
        ).rows[0]!.id;
        const subject = '65918880001';
        const identity = (
          await db.pool.query<{ id: string }>(
            "INSERT INTO identity.platform_identities(person_id,platform,external_subject_id) VALUES($1,'whatsapp',$2) RETURNING id",
            [person, subject]
          )
        ).rows[0]!.id;
        const principal = (
          await db.pool.query<{ id: string }>(
            "INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES('https://walegacy.example.invalid','staff','Synthetic staff') RETURNING id"
          )
        ).rows[0]!.id;
        const region = (
          await db.pool.query<{ id: string }>(
            "WITH g AS (INSERT INTO core.regions(code,region_type,name_zh_tw,name_en) VALUES('walegacy-global','global','測試','Synthetic') RETURNING id), c AS (INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) SELECT id,'walegacy-country','country','測試','Synthetic' FROM g RETURNING id) INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) SELECT id,'walegacy-region','operational','測試','Synthetic' FROM c RETURNING id"
          )
        ).rows[0]!.id;
        await db.pool.query(
          "INSERT INTO core.person_region_assignments(person_id,region_id,assignment_type,valid_from) VALUES($1,$2,'primary',CURRENT_DATE-1)",
          [person, region]
        );
        await db.pool.query(
          "INSERT INTO identity.person_interaction_channels(person_id,platform_identity_id,activation_source,valid_from) VALUES($1,$2,'onboarding',clock_timestamp()-INTERVAL '1 day')",
          [person, identity]
        );
        await db.pool.query(
          "INSERT INTO identity.onboarding_applications(platform,external_subject_id,display_name,learner_name,website_email,phone_e164,requested_region_id,status,person_id,decided_at,decided_by_principal_id) VALUES('whatsapp',$1,'Synthetic','Synthetic','synthetic@example.invalid','+65918880001',$2,'approved',$3,clock_timestamp(),$4)",
          [subject, region, person, principal]
        );
        if (privacyOrigin) {
          await db.pool.query("UPDATE platform.learner_privacy_policies SET state='active'");
          const policy = (
            await db.pool.query<{ version: string; hash: string }>(
              "SELECT version,document_hash hash FROM platform.learner_privacy_policies WHERE state='active'"
            )
          ).rows[0]!;
          const proof = randomBytes(32).toString('base64url');
          await query("SELECT platform.begin_privacy_gate('whatsapp',$1,$2)", [subject, proof]);
          await query("SELECT platform.accept_privacy('whatsapp',$1,$2,$3,'zh_TW',TRUE,TRUE)", [
            proof,
            policy.version,
            policy.hash
          ]);
        }
        const link = randomBytes(32).toString('base64url');
        const credential = randomBytes(32).toString('base64url');
        await query("SELECT platform.begin_whatsapp_link($1,$2,'checkin')", [subject, link]);
        await query('SELECT platform.create_whatsapp_browser_session($1,$2,$3,TRUE)', [
          link,
          credential,
          randomBytes(32).toString('base64url')
        ]);
        await query("SELECT platform.channel_workspace_timezone('whatsapp',$1,'UTC')", [
          credential
        ]);
        const legacySave = async (note: string, version: number, request = randomUUID()) =>
          (
            await query<{ data: Saved }>(
              "SELECT platform.channel_workspace_save('whatsapp',$1,$2,CURRENT_DATE,$3,ARRAY['dayan_chu'],$4,ARRAY[]::uuid[]) data",
              [credential, request, version, note]
            )
          ).rows[0]!.data;
        const publish = async (checkin: string, enabled: boolean, shareNote: boolean) => {
          const source = (
            await db.pool.query<{ revision: number; hash: string }>(
              "SELECT coalesce((SELECT revision FROM core.journal_publications WHERE checkin_id=$1),0) revision,encode(public.digest(platform.journal_source($1)::text,'sha256'),'hex') hash",
              [checkin]
            )
          ).rows[0]!;
          await query(
            "SELECT platform.channel_journal_publish('whatsapp',$1,$2,$3,$4,$5,FALSE,TRUE,'Chosen legacy alias',$6)",
            [credential, checkin, source.revision, enabled, shareNote, source.hash]
          );
        };
        // Establish choices through schema-73's real writer and manual publication paths.
        const first = await legacySave('Original manual snapshot', 0);
        await publish(first.checkinId, true, true);
        const clearRequest = randomUUID();
        const empty = await legacySave('', first.version, clearRequest);
        // The old privacy refresh runs at COMMIT. Configure a methods-only publication
        // after clearing so its flags differ from that deferred automatic default.
        if (privacyOrigin) await publish(first.checkinId, true, false);
        if (!active) await publish(first.checkinId, false, true);
        const publication = async () =>
          (
            await db.pool.query<{ data: Record<string, unknown> }>(
              'SELECT to_jsonb(p) data FROM core.journal_publications p WHERE checkin_id=$1',
              [first.checkinId]
            )
          ).rows[0]!.data;
        const feed = async () =>
          (
            await query<{ data: { entries: unknown[] } }>(
              "SELECT platform.community_feed('whatsapp',$1,'zh_TW',1) data",
              [credential]
            )
          ).rows[0]!.data.entries;
        const before = await publication();
        expect(before).toMatchObject({
          active,
          external_enabled: active,
          share_note: !privacyOrigin,
          share_feelings: false,
          alias: 'Chosen legacy alias'
        });
        expect(
          (
            await db.pool.query(
              'SELECT practice_note FROM core.checkin_notes WHERE checkin_id=$1',
              [first.checkinId]
            )
          ).rows[0]!.practice_note
        ).toBe('');
        expect((await db.pool.query('SELECT * FROM core.community_note_origins')).rowCount).toBe(0);
        expect((await db.pool.query('SELECT * FROM core.checkin_privacy_origins')).rowCount).toBe(
          privacyOrigin ? 1 : 0
        );
        const feedBefore = await feed();
        if (!active) expect(feedBefore).toEqual([]);
        else expect(feedBefore).toHaveLength(1);
        expect((await runMigrations(db.pool, target, 'walegacy-upgrade')).applied).toEqual([
          '0074_whatsapp_community_notes.sql'
        ]);
        const save = async (
          note: string,
          version: number,
          request = randomUUID(),
          notice: string | null = 'student-community-notes-v1'
        ) =>
          (
            await query<{ data: Saved }>(
              "SELECT platform.community_workspace_save('whatsapp',$1,$2,CURRENT_DATE,$3,ARRAY['dayan_chu'],$4,ARRAY[]::uuid[],$5) data",
              [credential, request, version, note, notice]
            )
          ).rows[0]!.data;
        const unchanged = async () => {
          // Compare the whole row, including revision, timestamps, snapshots and every flag,
          // after the runtime transaction has committed its deferred triggers.
          expect(await publication()).toEqual(before);
          expect((await db.pool.query('SELECT * FROM core.community_note_origins')).rowCount).toBe(
            0
          );
          expect(await feed()).toEqual(feedBefore);
        };
        await unchanged();
        expect(await save('', first.version, clearRequest)).toMatchObject({
          communitySharing: 'manual'
        });
        await unchanged();
        const request = randomUUID();
        const edited = await save(
          'New text must not replace the manual snapshot',
          empty.version,
          request
        );
        expect(edited).toMatchObject({
          communitySharing: 'manual',
          communityShared: active && !privacyOrigin
        });
        expect(
          (
            await db.pool.query<{ result: Saved }>(
              'SELECT result FROM ops.channel_practice_requests WHERE identity_id=$1 AND request_id=$2',
              [identity, request]
            )
          ).rows[0]!.result
        ).toEqual(edited);
        await unchanged();
        expect(
          await save('New text must not replace the manual snapshot', empty.version, request)
        ).toEqual(edited);
        await unchanged();
        const privateRequest = randomUUID();
        const privateEdit = await save(
          'Undisclosed later edit',
          edited.version,
          privateRequest,
          null
        );
        expect(privateEdit).not.toHaveProperty('communitySharing');
        await unchanged();
        expect(await save('Undisclosed later edit', edited.version, privateRequest)).toMatchObject({
          communitySharing: 'manual'
        });
        await unchanged();
        await save('New text must not replace the manual snapshot', empty.version, request);
        await unchanged();
        const cleared = await save('', privateEdit.version);
        await unchanged();
        expect(await save('Another informed edit after clearing', cleared.version)).toMatchObject({
          communitySharing: 'manual'
        });
        await unchanged();
        // Undisclosed clients also still use the old facade directly.
        const current = (
          await db.pool.query<{ revision: number }>(
            'SELECT revision FROM platform.telegram_practice_versions WHERE checkin_id=$1',
            [first.checkinId]
          )
        ).rows[0]!.revision;
        await legacySave('Old-client undisclosed edit', current);
        await unchanged();
      } finally {
        await runtime?.end();
        if (runtime) {
          await db.pool.query(`DROP OWNED BY ${role}`);
          await db.pool.query(`DROP ROLE ${role}`);
        }
        await db.dispose();
        await rm(historical, { recursive: true, force: true });
        await rm(target, { recursive: true, force: true });
      }
    }
  );
  it('preserves existing private data, publication choices and credentials without a backfill', async () => {
    const db = await createIsolatedTestDatabase(base!);
    const historical = await mkdtemp(path.join(tmpdir(), 'washare-schema73-'));
    const target = await mkdtemp(path.join(tmpdir(), 'washare-schema74-'));
    try {
      for (const name of await readdir(migrations)) {
        if (name.endsWith('.sql') && name < '0074_')
          await copyFile(path.join(migrations, name), path.join(historical, name));
        if (name.endsWith('.sql') && name < '0075_')
          await copyFile(path.join(migrations, name), path.join(target, name));
      }
      await runMigrations(db.pool, historical, 'washare-history');
      const person = randomUUID(),
        identity = randomUUID(),
        region = randomUUID(),
        assignment = randomUUID(),
        checkin = randomUUID();
      await db.pool.query(
        "INSERT INTO identity.people(id,preferred_name,practice_timezone) VALUES($1,'Synthetic legacy author','UTC')",
        [person]
      );
      await db.pool.query(
        "INSERT INTO identity.platform_identities(id,person_id,platform,external_subject_id) VALUES($1,$2,'whatsapp','65918880001')",
        [identity, person]
      );
      await db.pool.query(
        "WITH g AS (INSERT INTO core.regions(code,region_type,name_zh_tw,name_en) VALUES('wa-upgrade-global','global','測試','Synthetic') RETURNING id), c AS (INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) SELECT id,'wa-upgrade-country','country','測試','Synthetic' FROM g RETURNING id) INSERT INTO core.regions(id,parent_region_id,code,region_type,name_zh_tw,name_en) SELECT $1,id,'wa-upgrade-region','operational','測試','Synthetic' FROM c",
        [region]
      );
      await db.pool.query(
        "INSERT INTO core.person_region_assignments(id,person_id,region_id,assignment_type,valid_from) VALUES($1,$2,$3,'primary',CURRENT_DATE-1)",
        [assignment, person, region]
      );
      await db.pool.query(
        "INSERT INTO core.checkins(id,person_id,submitted_via_identity_id,practice_date,practice_timezone,entry_kind,region_assignment_id) VALUES($1,$2,$3,CURRENT_DATE,'UTC','regular',$4)",
        [checkin, person, identity, assignment]
      );
      await db.pool.query(
        "INSERT INTO core.checkin_notes(checkin_id,person_id,practice_note) VALUES($1,$2,'Synthetic old private reflection')",
        [checkin, person]
      );
      const tables = [
        'identity.people',
        'identity.platform_identities',
        'core.checkins',
        'core.checkin_notes',
        'core.community_note_origins',
        'core.journal_publications',
        'platform.learner_privacy_acceptances',
        'platform.whatsapp_browser_sessions',
        'ops.channel_practice_requests',
        'ops.channel_practice_receipts'
      ];
      const snapshot = async () =>
        Promise.all(
          tables.map(
            async (table) =>
              (
                await db.pool.query(
                  `SELECT coalesce(jsonb_agg(row_to_json(t)::jsonb ORDER BY row_to_json(t)::text),'[]'::jsonb) data FROM ${table} t`
                )
              ).rows[0]!.data
          )
        );
      const before = await snapshot();
      expect((await runMigrations(db.pool, target, 'washare-upgrade')).applied).toEqual([
        '0074_whatsapp_community_notes.sql'
      ]);
      expect(await snapshot()).toEqual(before);
      expect((await runMigrations(db.pool, target)).applied).toEqual([]);
      expect(
        (
          await db.pool.query(
            "SELECT has_function_privilege('qigong_api_runtime','platform._pre_whatsapp_community_workspace_save(text,text,uuid,date,integer,text[],text,uuid[],text)','EXECUTE') allowed"
          )
        ).rows[0]!.allowed
      ).toBe(false);
      expect(
        (
          await db.pool.query(
            "SELECT has_function_privilege('qigong_api_runtime','platform.community_workspace_save(text,text,uuid,date,integer,text[],text,uuid[],text)','EXECUTE') allowed"
          )
        ).rows[0]!.allowed
      ).toBe(true);
    } finally {
      await db.dispose();
      await rm(historical, { recursive: true, force: true });
      await rm(target, { recursive: true, force: true });
    }
  });
});
