import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { runMigrations } from '../src/index.js';
import { createIsolatedTestDatabase } from './test-database.js';
const base = process.env.TEST_DATABASE_URL;
const suite = base ? describe : describe.skip;
suite('Guishou course digest', () => {
  it('counts eligible learners without roster links, resets streaks and reserves the pinned preview once', async () => {
    const db = await createIsolatedTestDatabase(base!);
    const pool = db.pool;
    try {
      await runMigrations(pool, fileURLToPath(new URL('../../../migrations', import.meta.url)));
      await pool.query(`DO $$ DECLARE p uuid; u uuid; i uuid; a uuid; r uuid; region uuid; BEGIN
 INSERT INTO admin.principals(oidc_issuer,oidc_subject,display_name) VALUES('https://fixture.test','digest','Synthetic') RETURNING id INTO p;
 INSERT INTO admin.role_grants(principal_id,role_id,scope_type,valid_from,reason) SELECT p,id,'global',now()-interval '1 day','Synthetic' FROM admin.roles WHERE code='super_admin';
 INSERT INTO admin.review_notification_preferences(principal_id,telegram_subject) VALUES(p,'12345');
 INSERT INTO ops.guishou_subscription(principal_id,binding_hash,batch_id,preview_enabled) VALUES(p,encode(public.digest('12345','sha256'),'hex'),gen_random_uuid(),true);
 INSERT INTO core.regions(code,region_type,name_zh_tw,name_en) VALUES('digest-global','global','全球','Global') RETURNING id INTO region;
 INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES(region,'digest-country','country','國家','Country') RETURNING id INTO region;
 INSERT INTO core.regions(parent_region_id,code,region_type,name_zh_tw,name_en) VALUES(region,'digest-region','operational','區域','Region') RETURNING id INTO region;
 INSERT INTO identity.people(preferred_name) VALUES('Synthetic') RETURNING id INTO u;
 INSERT INTO identity.platform_identities(person_id,platform,external_subject_id) VALUES(u,'telegram','1234567') RETURNING id INTO i;
 INSERT INTO identity.person_interaction_channels(person_id,platform_identity_id,activation_source) VALUES(u,i,'onboarding');
 INSERT INTO identity.onboarding_applications(platform,external_subject_id,display_name,learner_name,website_email,phone_e164,requested_region_id,status,person_id,decided_at,decided_by_principal_id) VALUES('telegram','1234567','Synthetic','Synthetic','private@example.test','+886912345600',region,'approved',u,'2026-12-12T16:00Z',p) RETURNING id INTO a;
 INSERT INTO identity.learner_roster_entries(learner_name,website_email,class_name,import_batch_id,uploaded_by_principal_id,consumed_by_application_id,consumed_at) SELECT 'Synthetic','private@example.test','龜壽功',batch_id,p,a,now() FROM ops.guishou_subscription;
 INSERT INTO identity.learner_roster_entries(learner_name,website_email,class_name,import_batch_id,uploaded_by_principal_id) SELECT 'Unconfirmed','unused@example.test','龜壽功',batch_id,p FROM ops.guishou_subscription;
 INSERT INTO core.person_region_assignments(person_id,region_id,assignment_type,valid_from) VALUES(u,region,'primary','2020-01-01') RETURNING id INTO r;
 INSERT INTO core.checkins(person_id,submitted_via_identity_id,practice_date,practice_timezone,entry_kind,region_assignment_id) SELECT u,i,date '2026-12-13'+n,'Asia/Taipei','makeup',r FROM generate_series(0,3) n;
 INSERT INTO core.checkin_method_selections SELECT c.id,m.id FROM core.checkins c CROSS JOIN core.practice_methods m WHERE c.person_id=u AND m.code IN ('guishou_bagua','guishou_fengxiang_guishuo','guishou_qiankun') AND (c.practice_date<>'2026-12-15' OR m.code='guishou_bagua');
 END $$`);
      const summary = async (day: string) =>
        (
          await pool.query(
            'SELECT ops.guishou_summary($1,batch_id) AS report FROM ops.guishou_subscription',
            [day]
          )
        ).rows[0].report;
      expect(await summary('2026-12-13')).toMatchObject({
        members: 1,
        scope: 'all-active-v1',
        added: 1,
        perfect: 1
      });
      expect(await summary('2026-12-13')).not.toHaveProperty('roster');
      await pool.query('DELETE FROM identity.learner_roster_entries');
      expect(await summary('2026-12-13')).toMatchObject({
        members: 1,
        added: 1,
        checked: 1,
        full: 1
      });
      await pool.query(
        `UPDATE core.person_region_assignments SET valid_to='2021-01-01' WHERE valid_from='2020-01-01'`
      );
      expect(await summary('2026-12-13')).toMatchObject({
        members: 0,
        added: 0,
        checked: 0,
        full: 0
      });
      await pool.query(
        `UPDATE core.person_region_assignments SET valid_to=NULL WHERE valid_from='2020-01-01'`
      );
      expect(await summary('2026-12-14')).toMatchObject({ runs: { 2: 1 }, perfect: 1 });
      expect(await summary('2026-12-15')).toMatchObject({ interrupted: 1, partial: 1, full: 0 });
      expect(await summary('2026-12-16')).toMatchObject({ runs: { 1: 1 }, perfect: 0, full: 1 });
      expect(
        (
          await pool.query(
            `SELECT has_function_privilege('qigong_api_runtime','ops.claim_guishou_digest(boolean)','EXECUTE') api,has_function_privilege('qigong_worker_runtime','ops.guishou_summary(date,uuid)','EXECUTE') raw,has_table_privilege('qigong_worker_runtime','ops.guishou_subscription','SELECT') config`
          )
        ).rows[0]
      ).toEqual({ api: false, raw: false, config: false });
      // Freeze only the isolated fixture's clock, leaving the external worker ABI unchanged.
      const definition: string = (
        await pool.query(
          `SELECT pg_get_functiondef('ops.claim_guishou_digest(boolean)'::regprocedure) def`
        )
      ).rows[0].def;
      await pool.query(
        definition.replace(
          "clock_timestamp() AT TIME ZONE 'Asia/Taipei'",
          "timestamp '2026-12-17 07:59'"
        )
      );
      const claim = async () =>
        (await pool.query('SELECT ops.claim_guishou_digest(true) AS job')).rows[0].job;
      await pool.query(`UPDATE admin.review_notification_preferences SET telegram_subject='999'`);
      expect(await claim()).toBeNull();
      await pool.query(
        `UPDATE admin.review_notification_preferences SET telegram_subject='12345';UPDATE ops.guishou_subscription SET daily_enabled=true`
      );
      expect(
        (await pool.query('SELECT ops.claim_guishou_digest(false) AS job')).rows[0].job
      ).toBeNull();
      await pool.query(
        `INSERT INTO ops.guishou_dispatch(report_day,preview,state,summary) VALUES ('2026-12-15',false,'accepted','{"roster":2,"trend":[]}')`
      );
      const jobs = (await Promise.all([claim(), claim()])).filter(Boolean);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({ recipient: '12345', report: { day: '2026-12-16', full: 1 } });
      const recheck = async () =>
        (await pool.query('SELECT ops.check_guishou_target($1) AS target', [jobs[0].ticket]))
          .rows[0].target;
      expect(await recheck()).toBe('12345');
      await pool.query(
        `UPDATE admin.principals SET status='suspended' WHERE oidc_subject='digest'`
      );
      expect(await recheck()).toBeNull();
      await pool.query(`UPDATE admin.principals SET status='active' WHERE oidc_subject='digest'`);
      await pool.query(`SELECT ops.finish_guishou_digest($1,'unknown')`, [jobs[0].ticket]);
      expect(await recheck()).toBeNull();
      expect(await claim()).toBeNull();
      await pool.query(
        definition.replace(
          "clock_timestamp() AT TIME ZONE 'Asia/Taipei'",
          "timestamp '2026-12-17 08:00'"
        )
      );
      expect(
        (await pool.query('SELECT ops.claim_guishou_digest(false) AS job')).rows[0].job
      ).toMatchObject({
        previous: null,
        report: { scope: 'all-active-v1', members: 1, day: '2026-12-16' }
      });
      expect(
        (await pool.query('SELECT ops.claim_guishou_digest(false) AS job')).rows[0].job
      ).toBeNull();
    } finally {
      await db.dispose();
    }
  });
});
