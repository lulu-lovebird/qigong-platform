-- 0076_editable_privacy_policy.sql
-- Stores the published bilingual privacy policy content in platform.learner_privacy_policies
-- (seeded from the 2026-12-06 published Baiyin Qigong Check-in Helper Privacy Policy),
-- adds platform.privacy_document() and admin.save_privacy_policy(...), and updates
-- platform.accept_privacy(...) so updated hashes are recorded on re-acceptance.

ALTER TABLE platform.learner_privacy_policies
  ADD COLUMN content_zh_tw TEXT,
  ADD COLUMN content_en TEXT,
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN updated_by UUID REFERENCES admin.principals(id);

UPDATE platform.learner_privacy_policies
SET
  content_zh_tw = $zh$# 白雁氣功打卡小幫手隱私政策

營運單位：白雁時尚氣功　｜　服務品牌：白雁氣功（Baiyin Qigong）
文件更新日期：2026 年 12 月 6 日

本政策適用於白雁氣功的 LINE 聊天機器人、Telegram Bot、WhatsApp 小幫手，以及由這些服務開啟的申請、打卡、心得與查詢網頁。學員申請、審核及隱私請求均以白雁氣功為對口。[如何請求刪除資料](#data-deletion)

## 一、適用對象與課程同意書

小幫手提供給已報名白雁氣功課程、經核對具學員資格的人使用，用於記錄練功、查看進度、接收練功指引及選擇是否分享心得。尚未完成核對者仍可閱讀本政策、申請資格或聯絡我們；提出申請不代表可以閱覽學員內容。

本政策補充[白雁官網隱私政策](https://app.getterms.io/view/4ZncR/privacy/en-us)，不取代原政策、適用法律或您的資料權利。繳交課程同意書，不等於同意公開心得、提供位置、接收 WhatsApp 主動通知或讓外部系統讀取資料。需要另行告知或同意的功能，依使用當下的說明與選擇辦理。

## 二、處理的資料與用途

- **加入及資格核對：**您填寫的姓名、官網註冊 Email、電話、申請地區，以及來源平台識別碼與暱稱，用來核對資格、審核申請與告知結果。
- **練功紀錄：**練習日期、時區、功法及補登或更正狀態，用於保存紀錄、產生回條、顯示月曆、累計及連續天數、排名、勳章與當日指引。
- **心得與感受：**均為選填，可以只記錄功法。請勿填寫病歷、診斷、他人個資或不必要的聯絡資料。本服務不提供醫療診斷或治療。
- **聊天與操作：**為回應指令、提供專用連結與回條、維持登入、防止冒用及排除故障，可能處理訊息或指令、平台訊息識別碼、通知狀態、必要的工作階段 Cookie，以及安全、同意與稽核紀錄。
- **場地出席：**僅在平台及場地已開放、且您主動選擇現場打卡時，依畫面說明請求當次位置，以檢查是否在場地範圍並記錄出席結果。一般日常練功打卡不需要 GPS。

平台識別碼不等於自選帳號名稱。我們不會只因姓名、暱稱、Email 或電話相同，就合併不同平台的紀錄。

## 三、誰可以看到資料

報名及聯絡資料不列入學員排行榜或心得卡片。工作人員依職務、地區與授權處理資料。Bean, Bird & Badminton Tech Consulting 提供系統技術服務，並非學員申請或隱私請求的主要對口。

**申請審核：**為審核本次申請，系統可能將姓名、電話、Email、來源平台暱稱、已驗證的平台識別碼與申請地區，傳送給已明確同意接收且仍具權限的審核員，使用其私人 Telegram 雲端聊天。這不是端對端加密的秘密聊天。審核員不得轉傳或另作他用；已送達或轉傳的副本無法保證收回。

**學員分享：**當欄位標示「打卡心得供所有學員閱讀」，送出新心得即可讓其他有效學員看到，不一定需要再按一次「發布」。依功能也可能顯示暱稱、練功日期與地區、功法、感受及練功統計。不想分享時請勿填寫該欄位。既有私密心得不會因本政策發布而自動公開。

排名、勳章與統計依畫面所示範圍顯示。聊天回條可能包括練功摘要、成就與指引，不會包含私人心得原文。學員交流不是向一般網路公開，但熟人仍可能從暱稱或內容辨識您。可在支援的頁面管理或撤下分享，無法收回他人先前的截圖或副本。本政策不授權販售學員個資、廣告使用、AI 模型訓練或任意外部系統讀取。

## 四、三個聊天平台的差異

- **LINE：**透過 LINE 身分驗證、官方帳號及 LIFF 網頁提供服務。支援的聊天情境可將回條送回原聊天；打卡已儲存不等於回條已送達。
- **Telegram：**Bot 或 Mini App 使用平台提供的帳號驗證資訊回應指令、開啟打卡頁及傳送回條。請勿轉傳個人專用連結。
- **WhatsApp：**透過 Meta WhatsApp Cloud API 接收指令、提供專用連結與服務回覆。若另行同意，系統可使用通知範本傳送申請結果。回覆 **STOP** 或「停止通知」可退出；這不會刪除資料。在共用裝置上請勿記住登入，使用後請登出。

聊天平台也會依其自身政策處理帳號與訊息。刪除聊天、封鎖 Bot 或停止通知，不會自動刪除小幫手已保存的申請與打卡紀錄。

## 五、服務提供者、跨境處理、安全與保存

白雁氣功使用雲端主機及網路安全服務。小幫手的主要服務主機位於新加坡；依您選用的聊天平台及相關服務商的作業安排，資料也可能在您所在地以外處理。我們採取身分驗證、存取權限限制與稽核措施，但無法保證任何服務完全沒有風險。

資料僅在提供服務、處理申請與爭議、安全稽核及履行法律義務所需期間保存。目的消失且無其他合法保留理由時，依適用情形刪除或匿名化。停課、退學或停用資格會限制後續使用，不等於已刪除所有歷史資料。

## 六、如何查詢、更正、撤回或刪除資料 {#data-deletion}

1. 不需登入。請寄信至隱私窗口**邱伶婷**（[eqibaiyin@gmail.com](mailto:eqibaiyin@gmail.com)），主旨填寫「打卡小幫手資料請求」。
2. 告知使用的平台（LINE、Telegram 或 WhatsApp）及請求範圍，例如刪除帳戶與打卡紀錄、查詢、更正、撤下分享或限制處理。請勿寄送密碼、簡訊驗證碼、私人登入連結或存取權杖。
3. 我們將以合理且必要的方式核對本人，說明處理方式及對打卡、歷史、排名或勳章的影響。依官網政策，在適用的帳戶刪除情形，個人資料於**帳戶刪除後 30 日內**刪除。若有特定法律上的保留例外，我們會向您說明。第三方聊天、截圖或轉傳的副本可能無法由我們刪除。

## 七、政策變更

本頁標示文件更新日期。若資料用途、分享對象或處理範圍重大變更，我們會適當通知，並在需要時重新取得同意。閱讀本頁不會建立同意紀錄；已繳交的課程同意書或既有申請不會被回填為已同意新版。
$zh$,
  content_en = $en$# Baiyin Qigong Check-in Helper Privacy Policy

Operator: 白雁時尚氣功. Service brand: Baiyin Qigong (白雁氣功).
Document updated: December 6, 2026.

This policy covers our LINE chatbot, Telegram bot, WhatsApp helper, and the application, practice, reflection and history pages they open. Baiyin Qigong is your contact for learner applications, reviews and privacy requests. [How to request data deletion](#data-deletion).

## 1. Who the service is for

The helper is for people enrolled in Baiyin Qigong courses whose eligibility has been verified. It lets learners record practice, view progress, receive guidance and choose whether to share reflections. Before approval, you may still read this policy, apply for access or exercise your privacy rights. Applying does not grant access to learner content.

This policy supplements the [Baiyin website privacy policy](https://app.getterms.io/view/4ZncR/privacy/en-us). It does not replace that policy, applicable law or your rights. Signing a course agreement does not, by itself, authorize publication of reflections, location access, proactive WhatsApp notifications or external access to your data. Features that require a separate notice or choice use the notice and choices presented when you use them.

## 2. Information we process and why

- **Application and verification:** We use the name, website registration email, phone number and region you provide, along with your source-platform identifier and nickname, to verify eligibility, review your application and communicate the result.
- **Practice records:** Practice dates, time zone, methods, late entries and corrections let us maintain records and provide receipts, calendars, totals, streaks, rankings, badges and daily guidance.
- **Reflections and feelings:** Both are optional. You can record methods without a reflection. Do not enter medical records, diagnoses, another person’s information or unnecessary contact details. The helper does not provide medical diagnosis or treatment.
- **Messages and service operation:** We may process messages or commands, platform message identifiers, notification status, necessary session cookies, and security, consent and audit records to respond, provide private links or receipts, maintain sessions, prevent misuse and troubleshoot problems.
- **Venue attendance:** Only where a platform and venue support it, and only if you choose on-site check-in, the page requests your location for that check-in to check the venue boundary and record attendance. Ordinary daily practice check-in does not require GPS.

A platform identifier is not necessarily your chosen handle. We do not merge accounts across platforms solely because names, nicknames, emails or phone numbers match.

## 3. Who can see your information

Application and contact details do not appear on learner leaderboards or reflection cards. Staff access depends on role, region and authorization. Bean, Bird & Badminton Tech Consulting provides the technology; Baiyin Qigong, not the system provider, is the primary contact for learners and privacy requests.

**Application review:** Solely to review your application, the system may send your name, phone, email, source-platform nickname, verified platform identifier and requested region to authorized reviewers who explicitly opted in, using their private Telegram cloud chats. These are not end-to-end encrypted Secret Chats. Reviewers must not forward or reuse the information. We cannot guarantee recall of copies already delivered or forwarded.

**Learner sharing:** Where a field says that reflections are shared with learners, submitting a new reflection can make it visible to other eligible learners without a separate Publish step. Depending on the feature, they may also see your nickname, practice date and region, methods, selected feelings and practice statistics. Leave that field blank if you do not wish to share. Publishing this policy does not make older private reflections visible.

Rankings, badges and statistics are shown within the scope stated on the page. Chat receipts may include a summary, achievements and guidance, but not the text of a private reflection. Sharing within the learner community is not publication on the open internet. Someone who knows you may nevertheless recognize you. You may manage or withdraw shares on supported pages, but cannot recall screenshots or copies others already hold. This policy does not authorize selling learner data, using it for advertising or AI model training, or allowing arbitrary external systems to read it.

## 4. Differences between chat platforms

- **LINE:** The helper uses LINE identity verification, an official account and LIFF web pages. In supported chat contexts, a receipt can be sent back to the original chat. Saving a check-in and delivering its receipt are separate events.
- **Telegram:** The bot or Mini App uses account verification information supplied by Telegram to respond to commands, open check-in pages and send receipts. Do not forward your private links.
- **WhatsApp:** We use Meta WhatsApp Cloud API to receive commands and provide private links and service replies. With your separate agreement we may send application decisions using notification templates. Reply **STOP** or 停止通知 to opt out. This does not delete data. Do not remember your login on shared devices; sign out when finished.

Chat platforms also process accounts and messages under their own policies. Deleting a chat, blocking a bot or opting out of notifications does not automatically delete application or check-in records held by the helper.

## 5. Service providers, international processing, security and retention

We use cloud hosting and network security services. The helper’s main service host is in Singapore. Depending on the chat platform you choose and the operations of relevant service providers, your data may also be processed outside your place of residence. We use identity verification, access controls and audit measures. No service is entirely free of risk.

We retain information only as needed to provide the service, handle applications and disputes, maintain security and audit records, or comply with legal obligations. When these purposes end and there is no other lawful reason to retain it, we delete or anonymize it as applicable. Suspension, withdrawal from a course or loss of eligibility restricts access; it is not the same as deleting historical records.

## 6. Access, correction, withdrawal and deletion requests {#data-deletion}

1. No login is required. Email the privacy contact, **邱伶婷**, at [eqibaiyin@gmail.com](mailto:eqibaiyin@gmail.com) with the subject “Check-in Helper data request”.
2. Tell us which platform you used (LINE, Telegram or WhatsApp) and what you want us to do, such as delete your account and practice records, provide access, correct information, withdraw a share or restrict processing. Do not send passwords, verification codes, private login links or access tokens.
3. We will take reasonable steps necessary to verify your identity and explain how the request affects check-ins, history, rankings or badges. Under the website policy, where the account-deletion provision applies, we delete personal information **within 30 days after account deletion**. If a specific legal retention exception applies, we will explain it. Copies in third-party chats, screenshots or forwarded messages may be outside our ability to delete.

## 7. Policy changes

This page shows its update date. We will notify learners of material changes to purposes, audiences or processing, and seek fresh consent where needed. Reading this page does not create a consent record. Earlier course agreements and applications will not be marked as acceptance of a new policy.
$en$,
  document_hash = '1170bb34752f2b2484d0715f3fefa1474bd8fbb2345f82f575f358d6f7f65e82',
  updated_at = clock_timestamp()
WHERE version = 'baiyin-checkin-supplement-v1'
  AND content_zh_tw IS NULL;

ALTER TABLE core.checkin_privacy_origins
  ADD COLUMN reflection_withdrawn_at TIMESTAMPTZ DEFAULT NULL;

CREATE TABLE platform.learner_privacy_policy_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_version TEXT NOT NULL REFERENCES platform.learner_privacy_policies(version),
  document_hash TEXT NOT NULL CHECK (document_hash ~ '^[0-9a-f]{64}$'),
  content_zh_tw TEXT NOT NULL CHECK (length(btrim(content_zh_tw)) > 0),
  content_en TEXT NOT NULL CHECK (length(btrim(content_en)) > 0),
  state_at_archive TEXT NOT NULL CHECK (state_at_archive IN ('draft', 'active', 'superseded')),
  archived_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  archived_by UUID REFERENCES admin.principals(id),
  UNIQUE (policy_version, document_hash)
);

ALTER TABLE platform.learner_privacy_policy_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.learner_privacy_policy_revisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform.learner_privacy_policy_revisions FROM PUBLIC, qigong_api_runtime, qigong_worker_runtime;

CREATE FUNCTION platform.prevent_privacy_revision_mutation() RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'privacy policy revisions are immutable' USING ERRCODE = '42501';
END;
$$;

CREATE TRIGGER prevent_privacy_revision_mutation
  BEFORE UPDATE OR DELETE ON platform.learner_privacy_policy_revisions
  FOR EACH ROW EXECUTE FUNCTION platform.prevent_privacy_revision_mutation();

INSERT INTO platform.learner_privacy_policy_revisions (
  policy_version,
  document_hash,
  content_zh_tw,
  content_en,
  state_at_archive
)
SELECT version, document_hash, content_zh_tw, content_en, state
FROM platform.learner_privacy_policies
WHERE content_zh_tw IS NOT NULL AND content_en IS NOT NULL
ON CONFLICT (policy_version, document_hash) DO NOTHING;

ALTER TABLE platform.learner_privacy_policies
  ADD CONSTRAINT learner_privacy_policies_content_nonempty CHECK (
    (content_zh_tw IS NULL AND content_en IS NULL AND version <> 'baiyin-checkin-supplement-v1')
    OR (
      content_zh_tw IS NOT NULL
      AND content_en IS NOT NULL
      AND length(btrim(content_zh_tw)) > 0
      AND length(btrim(content_en)) > 0
    )
  );

DO $$
DECLARE
  con_name TEXT;
BEGIN
  SELECT c.conname INTO con_name
  FROM pg_constraint c
  WHERE c.conrelid = 'platform.learner_privacy_acceptances'::regclass
    AND c.contype = 'u'
    AND (
      SELECT array_agg(a.attname::text ORDER BY u.ord)
      FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
    ) = ARRAY['platform', 'subject_hash', 'policy_version'];
  IF con_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE platform.learner_privacy_acceptances DROP CONSTRAINT %I', con_name);
  END IF;
END
$$;

ALTER TABLE platform.learner_privacy_acceptances
  ADD CONSTRAINT learner_privacy_acceptances_version_hash_key UNIQUE (
    platform,
    subject_hash,
    policy_version,
    document_hash
  );

CREATE FUNCTION platform.privacy_document() RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'version', version,
    'hash', document_hash,
    'active', state = 'active',
    'contentZhTw', content_zh_tw,
    'contentEn', content_en,
    'updatedAt', updated_at
  )
  FROM platform.learner_privacy_policies
  WHERE content_zh_tw IS NOT NULL AND content_en IS NOT NULL
  ORDER BY (state = 'active') DESC, version DESC
  LIMIT 1
$$;

CREATE FUNCTION admin.save_privacy_policy(
  input_version TEXT,
  input_expected_hash TEXT,
  input_new_hash TEXT,
  input_content_zh_tw TEXT,
  input_content_en TEXT,
  input_reason TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  current_row platform.learner_privacy_policies%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(1919, 1);
  IF admin.is_super_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'privacy publication denied' USING ERRCODE = '42501';
  END IF;
  IF input_version IS NULL OR length(btrim(input_version)) NOT BETWEEN 1 AND 100
    OR input_expected_hash IS NULL OR input_expected_hash !~ '^[0-9a-f]{64}$'
    OR input_new_hash IS NULL OR input_new_hash !~ '^[0-9a-f]{64}$'
    OR input_content_zh_tw IS NULL OR length(btrim(input_content_zh_tw)) NOT BETWEEN 1 AND 50000
    OR input_content_en IS NULL OR length(btrim(input_content_en)) NOT BETWEEN 1 AND 50000
    OR input_reason IS NULL OR length(btrim(input_reason)) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'invalid privacy update';
  END IF;

  SELECT * INTO current_row
  FROM platform.learner_privacy_policies
  WHERE version = input_version
  FOR UPDATE;

  IF NOT FOUND OR current_row.state NOT IN ('draft', 'active') OR current_row.document_hash IS DISTINCT FROM input_expected_hash THEN
    RAISE EXCEPTION 'privacy policy conflict' USING ERRCODE = '40001';
  END IF;

  IF current_row.content_zh_tw IS NOT NULL AND current_row.content_en IS NOT NULL THEN
    INSERT INTO platform.learner_privacy_policy_revisions (
      policy_version,
      document_hash,
      content_zh_tw,
      content_en,
      state_at_archive,
      archived_by
    )
    VALUES (
      current_row.version,
      current_row.document_hash,
      current_row.content_zh_tw,
      current_row.content_en,
      current_row.state,
      admin.request_principal_id()
    )
    ON CONFLICT (policy_version, document_hash) DO NOTHING;
  END IF;

  UPDATE platform.learner_privacy_policies
  SET
    content_zh_tw = input_content_zh_tw,
    content_en = input_content_en,
    document_hash = input_new_hash,
    updated_at = clock_timestamp(),
    updated_by = admin.request_principal_id()
  WHERE version = input_version;

  INSERT INTO platform.learner_privacy_policy_revisions (
    policy_version,
    document_hash,
    content_zh_tw,
    content_en,
    state_at_archive,
    archived_by
  )
  VALUES (
    input_version,
    input_new_hash,
    input_content_zh_tw,
    input_content_en,
    current_row.state,
    admin.request_principal_id()
  )
  ON CONFLICT (policy_version, document_hash) DO NOTHING;

  INSERT INTO audit.events (
    request_id,
    actor_principal_id,
    action,
    target_type,
    outcome,
    reason,
    metadata
  )
  VALUES (
    coalesce(admin.request_id(), gen_random_uuid()),
    admin.request_principal_id(),
    'privacy.update',
    'privacy_policy',
    'success',
    btrim(input_reason),
    jsonb_build_object(
      'version', input_version,
      'previousHash', input_expected_hash,
      'hash', input_new_hash,
      'active', current_row.state = 'active'
    )
  );

  RETURN platform.privacy_document();
END;
$$;

CREATE OR REPLACE FUNCTION platform.accept_privacy(
  input_platform TEXT,
  input_token TEXT,
  input_version TEXT,
  input_hash TEXT,
  input_locale TEXT,
  input_accepted BOOLEAN,
  input_reflections BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  session platform.learner_privacy_sessions;
  policy platform.learner_privacy_policies;
  acceptance UUID;
BEGIN
  IF input_accepted IS NOT TRUE
    OR input_reflections IS NULL
    OR input_locale IS NULL
    OR input_locale NOT IN ('zh_TW', 'en')
    OR input_token IS NULL
    OR input_token !~ '^[A-Za-z0-9_-]{43}$' THEN
    RAISE EXCEPTION 'invalid privacy acceptance';
  END IF;
  SELECT * INTO session
  FROM platform.learner_privacy_sessions
  WHERE token_hash = public.digest(input_token, 'sha256')
    AND platform = input_platform
    AND expires_at > clock_timestamp()
  FOR UPDATE;
  IF session.token_hash IS NULL OR session.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'privacy session unavailable' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('privacy:' || encode(session.subject_hash, 'hex'), 0));
  IF EXISTS (
    SELECT 1
    FROM identity.platform_identities i
    JOIN identity.people p ON p.id = i.person_id
    WHERE i.platform = input_platform
      AND platform.privacy_subject_hash(i.platform, i.external_subject_id) = session.subject_hash
      AND (p.status <> 'active' OR i.revoked_at IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'learner eligibility unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO policy
  FROM platform.learner_privacy_policies pp
  WHERE pp.state = 'active'
  FOR SHARE;
  IF policy.version IS NULL OR input_version IS DISTINCT FROM policy.version OR input_hash IS DISTINCT FROM policy.document_hash THEN
    RAISE EXCEPTION 'privacy policy conflict' USING ERRCODE = '40001';
  END IF;
  INSERT INTO platform.learner_privacy_acceptances(
    platform,
    subject_hash,
    policy_version,
    document_hash,
    locale,
    reflection_consent
  )
  VALUES (
    input_platform,
    session.subject_hash,
    policy.version,
    policy.document_hash,
    input_locale,
    input_reflections
  )
  ON CONFLICT (platform, subject_hash, policy_version, document_hash) DO UPDATE SET
    reflection_consent = EXCLUDED.reflection_consent,
    locale = EXCLUDED.locale,
    revoked_at = NULL
  RETURNING id INTO acceptance;
  IF NOT input_reflections THEN
    UPDATE core.checkin_privacy_origins o
    SET reflection_withdrawn_at = coalesce(o.reflection_withdrawn_at, clock_timestamp())
    FROM core.checkins c
    JOIN identity.platform_identities i ON i.id = c.submitted_via_identity_id
    WHERE o.checkin_id = c.id
      AND o.reflection_withdrawn_at IS NULL
      AND i.platform = input_platform
      AND platform.privacy_subject_hash(i.platform, i.external_subject_id) = session.subject_hash;

    UPDATE core.journal_publications j
    SET
      note_snapshot = '',
      tag_snapshot = '[]',
      share_note = FALSE,
      share_feelings = FALSE,
      external_enabled = FALSE,
      revision = j.revision + 1
    WHERE j.active
      AND (j.note_snapshot <> '' OR jsonb_array_length(j.tag_snapshot) > 0)
      AND EXISTS (
        SELECT 1
        FROM identity.platform_identities i
        WHERE i.id = j.identity_id
          AND i.platform = input_platform
          AND platform.privacy_subject_hash(i.platform, i.external_subject_id) = session.subject_hash
      );
  END IF;
  UPDATE platform.learner_privacy_sessions
  SET accepted_at = coalesce(accepted_at, clock_timestamp())
  WHERE token_hash = session.token_hash;
  INSERT INTO audit.events(request_id, action, target_type, target_id, outcome, metadata)
  VALUES (
    coalesce(admin.request_id(), gen_random_uuid()),
    'privacy.accept',
    'privacy_acceptance',
    acceptance,
    'success',
    jsonb_build_object('version', policy.version, 'hash', policy.document_hash, 'locale', input_locale, 'reflections', input_reflections)
  );
  RETURN jsonb_build_object('accepted', TRUE, 'version', policy.version, 'reflectionConsent', input_reflections);
END;
$$;

CREATE OR REPLACE FUNCTION core.refresh_default_publication() RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  practice UUID;
  entry core.checkins;
  origin platform.learner_privacy_acceptances;
  origin_withdrawn TIMESTAMPTZ;
  origin_acceptance_id UUID;
  current_reflection_consent BOOLEAN;
  allow_reflection BOOLEAN;
  source JSONB;
  prior core.journal_publications;
  note TEXT;
  tags JSONB;
  label TEXT;
BEGIN
  IF TG_TABLE_NAME = 'checkins' THEN
    practice := coalesce(NEW.id, OLD.id);
  ELSE
    practice := coalesce(NEW.checkin_id, OLD.checkin_id);
  END IF;
  SELECT c.* INTO entry FROM core.checkins c WHERE c.id = practice;
  IF entry.id IS NULL THEN RETURN NULL; END IF;
  -- These records are refreshed only by a save that carries the displayed community notice.
  IF EXISTS (SELECT 1 FROM core.community_note_origins WHERE checkin_id = practice) THEN RETURN NULL; END IF;
  SELECT o.acceptance_id, o.reflection_withdrawn_at INTO origin_acceptance_id, origin_withdrawn
  FROM core.checkin_privacy_origins o
  WHERE o.checkin_id = practice;
  IF origin_acceptance_id IS NOT NULL THEN
    SELECT a.* INTO origin
    FROM platform.learner_privacy_acceptances a
    WHERE a.id = origin_acceptance_id AND a.revoked_at IS NULL;
  END IF;
  IF origin.id IS NULL OR NOT EXISTS (SELECT 1 FROM identity.people WHERE id = entry.person_id AND status = 'active') THEN
    RETURN NULL;
  END IF;
  SELECT a.reflection_consent INTO current_reflection_consent
  FROM platform.learner_privacy_acceptances a
  WHERE a.platform = origin.platform
    AND a.subject_hash = origin.subject_hash
    AND a.revoked_at IS NULL
  ORDER BY a.accepted_at DESC, a.id DESC
  LIMIT 1;
  allow_reflection := origin.reflection_consent
    AND origin_withdrawn IS NULL
    AND coalesce(current_reflection_consent, FALSE);
  source := platform.journal_source(practice);
  note := CASE WHEN allow_reflection THEN source->>'note' ELSE '' END;
  tags := CASE WHEN allow_reflection THEN source->'tags' ELSE '[]'::jsonb END;
  SELECT * INTO prior FROM core.journal_publications WHERE checkin_id = practice FOR UPDATE;
  IF prior.id IS NOT NULL AND (NOT prior.active OR EXISTS (SELECT 1 FROM identity.platform_identities WHERE id = entry.submitted_via_identity_id AND platform = 'whatsapp')) THEN
    RETURN NULL;
  END IF;
  IF prior.id IS NOT NULL AND prior.note_snapshot = note AND prior.tag_snapshot = tags AND prior.method_snapshot = source->'methods' THEN
    RETURN NULL;
  END IF;
  label := coalesce(prior.alias, 'Learner ' || substr(encode(public.digest(entry.person_id::text, 'sha256'), 'hex'), 1, 8));
  INSERT INTO core.journal_publications(checkin_id, person_id, identity_id, revision, active, external_enabled, share_note, share_feelings, alias, practice_date, note_snapshot, method_snapshot, tag_snapshot, shared_with_staff)
  VALUES(practice, entry.person_id, entry.submitted_via_identity_id, 1, TRUE, FALSE, note <> '', jsonb_array_length(tags) > 0, label, entry.practice_date, note, source->'methods', tags, TRUE)
  ON CONFLICT(checkin_id) DO UPDATE SET
    revision = journal_publications.revision + 1,
    external_enabled = FALSE,
    note_snapshot = EXCLUDED.note_snapshot,
    method_snapshot = EXCLUDED.method_snapshot,
    tag_snapshot = EXCLUDED.tag_snapshot,
    share_note = EXCLUDED.share_note,
    share_feelings = EXCLUDED.share_feelings,
    shared_with_staff = TRUE,
    published_at = clock_timestamp();
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION platform.prevent_privacy_revision_mutation() FROM PUBLIC;
REVOKE ALL ON FUNCTION core.refresh_default_publication() FROM PUBLIC;
REVOKE ALL ON FUNCTION platform.privacy_document() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.privacy_document() TO qigong_api_runtime;
REVOKE ALL ON FUNCTION admin.save_privacy_policy(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin.save_privacy_policy(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO qigong_api_runtime;
