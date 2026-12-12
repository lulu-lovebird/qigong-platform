-- 0087_update_privacy_policy_my_shares_copy.sql
-- Removes the self-service "manage or withdraw shares on supported pages" text
-- from draft Baiyin Qigong Check-in Helper privacy policies while the My
-- Sharing UI entry is hidden, archiving the previous revision in
-- platform.learner_privacy_policy_revisions (active policies still go through
-- Super Admin review in /admin/privacy-policy).

DO $$
DECLARE
  old_hash CONSTANT TEXT := '1170bb34752f2b2484d0715f3fefa1474bd8fbb2345f82f575f358d6f7f65e82';
  new_hash CONSTANT TEXT := '71bc6a2aefb73e3c0010259f063f1cd445b95ff77a9801c2c4661e8a0301c4aa';
  new_zh CONSTANT TEXT := $zh$# 白雁氣功打卡小幫手隱私政策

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

排名、勳章與統計依畫面所示範圍顯示。聊天回條可能包括練功摘要、成就與指引，不會包含私人心得原文。學員交流不是向一般網路公開，但熟人仍可能從暱稱或內容辨識您，且無法收回他人先前的截圖或副本。本政策不授權販售學員個資、廣告使用、AI 模型訓練或任意外部系統讀取。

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
$zh$;
  new_en CONSTANT TEXT := $en$# Baiyin Qigong Check-in Helper Privacy Policy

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

Rankings, badges and statistics are shown within the scope stated on the page. Chat receipts may include a summary, achievements and guidance, but not the text of a private reflection. Sharing within the learner community is not publication on the open internet. Someone who knows you may nevertheless recognize you, and screenshots or copies others already hold cannot be recalled. This policy does not authorize selling learner data, using it for advertising or AI model training, or allowing arbitrary external systems to read it.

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
$en$;
  current_row platform.learner_privacy_policies%ROWTYPE;
BEGIN
  SELECT * INTO current_row
  FROM platform.learner_privacy_policies
  WHERE version = 'baiyin-checkin-supplement-v1'
  FOR UPDATE;

  IF NOT FOUND OR current_row.state <> 'draft' OR current_row.document_hash IS DISTINCT FROM old_hash THEN
    RETURN;
  END IF;

  IF current_row.content_zh_tw IS NOT NULL AND current_row.content_en IS NOT NULL THEN
    INSERT INTO platform.learner_privacy_policy_revisions (
      policy_version,
      document_hash,
      content_zh_tw,
      content_en,
      state_at_archive
    )
    VALUES (
      current_row.version,
      current_row.document_hash,
      current_row.content_zh_tw,
      current_row.content_en,
      current_row.state
    )
    ON CONFLICT (policy_version, document_hash) DO NOTHING;
  END IF;

  UPDATE platform.learner_privacy_policies
  SET
    content_zh_tw = new_zh,
    content_en = new_en,
    document_hash = new_hash,
    updated_at = clock_timestamp(),
    updated_by = NULL
  WHERE version = 'baiyin-checkin-supplement-v1';

  INSERT INTO platform.learner_privacy_policy_revisions (
    policy_version,
    document_hash,
    content_zh_tw,
    content_en,
    state_at_archive
  )
  VALUES (
    current_row.version,
    new_hash,
    new_zh,
    new_en,
    current_row.state
  )
  ON CONFLICT (policy_version, document_hash) DO NOTHING;
END
$$;
