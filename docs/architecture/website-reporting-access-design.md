# 白雁官網打卡報表：Authgear OAuth 與 Email 對應設計（方案一）

狀態：設計修訂版（已定案採「獨立官網 Authgear Project M2M ＋ WordPress 會員單次 JWS」方案一），對應 [官網報表 API v1](website-reporting-api-v1.md) 與 [website-reporting-contract.ts](../../apps/public-api/src/website-reporting-contract.ts)。目前仍未新增路由、金鑰、角色、migration 或正式設定；本文件不授權直接上線，須另行提交實作計畫並通過 §5 驗收閘門。

---

## 1. 信任邊界與 Authgear 專案隔離

```text
會員瀏覽器 (WordPress 登入 Session Cookie，不接觸任何 API 憑證或簽章金鑰)
  │
  ▼ HTTPS（WordPress 受保護介面，先驗登入狀態與 CSRF/Nonce）
WordPress 後端
  ├── (1) 向「官網整合專用 Authgear Project」以 client_credentials 換短效服務 JWT
  └── (2) 讀取當前登入且有效的白雁會員狀態，簽發單次會員 JWS（TTL ≤ 60s）
  │
  ▼ HTTPS（雙 Header：Authorization + X-Baiyin-Member-Assertion）
qigong-platform 官網報表 API（/api/website/v1/*）
  ├── (A) 透過官網專用 Authgear JWKS 驗證服務 JWT（iss / aud / client_id / scope / exp）
  ├── (B) 驗證會員單次 JWS（獨立公鑰 / azp == client_id / req_hash / PG 原子消耗 jti）
  ├── (C) 執行服務端區域白名單、限流與異常列舉熔斷、小樣本互補抑制
  ▼
PostgreSQL 專用唯讀 Role（qigong_website_ro，僅呼叫受限報表／投影函式）
```

### 核心安全邊界

- **Authgear 專案嚴格隔離（Tenant Isolation）**：依 [authgear-admin-oidc.md](../operations/authgear-admin-oidc.md)，現行小幫手後台使用的 Authgear Project 為**平台管理員專用**。本整合必須在 Authgear 開立**獨立的「官網整合專用 Project」**（獨立 Issuer URL 與 JWKS），絕不與管理員專案混用帳號或共用 OIDC Client；`/admin/auth/*` 與 `/api/website/v1/*` 的 Issuer、Audience、Client ID 與驗簽邏輯完全不互通。
- **零匿名、零代查**：全部端點皆須同時具備有效的服務授權與當前登入會員聲明，不存在匿名版、WordPress 服務帳號查任意學員模式或管理員代查模式。禁止重用 Web Admin Cookie、MCP 憑證、WordPress 帳密或學員平台 token。
- **授權與判定收斂於打卡平台**：WordPress 僅為資料使用方與會員狀態聲明方，不能指定打卡平台 `principal`、`person_id`、授權區域、隱私狀態或 SQL。對應關係、區域範圍、小樣本抑制與同意範圍一律由打卡平台自行裁決。
- **會員驗證真實性**：信任的是實際會員系統的登入狀態與已驗證 Email，不是任意 WordPress 帳號的未驗證 `user_email` 或瀏覽器請求參數。Email 改址後舊的驗證狀態不得沿用。
- **單點失陷風險與演進路線**：在方案一中，若 WordPress 主機遭入侵而同時取得服務憑證與會員 JWS 簽章權，該主機失陷仍是剩餘風險；因此須透過「私鑰隔離、限流與異常 `404` 列舉熔斷、可即時撤銷」降低影響。若未來白雁官網會員登入也全面導入「會員專用 Authgear OIDC（方案二）」，可升級為直接由 Authgear 簽發具不可變 `sub` 的會員 User Access Token，進一步移除 WordPress 主機偽造任意會員身分的風險。

---

## 2. 驗證與請求綁定契約（Authgear M2M ＋ 會員單次 JWS）

### 2.1 Authgear Portal 設定（官網專用 Project）

1. **建立 API Resource**：
   - Identifier（即 JWT `aud`）：`https://checkin.baiyinqigong.org/api/website/v1`
   - 細粒度 Scopes（同時作為分階段上線開關）：
     - `reports:read`（Stage 1／Phase A：總覽、練功方式）
     - `leaderboard:read`（Stage 2／Phase B：日課排行榜）
     - `achievements:read`（Stage 2／Phase B：成就統計與成就榜）
     - `learner:self:read`（Stage 3／Phase C：本人紀錄 `POST /learners/me/records`；**未通過 §3.3 前不得勾選**）
2. **建立專用 M2M Application**（例：`baiyin-website-wp-prod`、測試環境另建 `baiyin-website-wp-staging`）：
   - 僅授予當前核准階段的 Scope。
   - WordPress 後端以 `POST https://<website-authgear-project>/oauth2/token`（`grant_type=client_credentials`、`resource=https://checkin.baiyinqigong.org/api/website/v1`、`scope=...`）取得短效 JWT，並僅於 WordPress 後端安全快取至 `exp - 60s`。
   - `client_secret` 置於伺服器環境變數或受限權限設定檔，**禁止進入 Git、瀏覽器或 WordPress DB `wp_options`**。

### 2.2 雙 Header 驗證與互綁規格

1. **Header 1 — 服務身分（`Authorization: Bearer <Authgear M2M JWT>`）**：
   - `qigong-platform` 透過官網專用 Authgear OIDC Discovery / JWKS 離線驗簽，嚴格檢查：
     - `iss === WEBSITE_AUTHGEAR_ISSUER`
     - `aud === "https://checkin.baiyinqigong.org/api/website/v1"`
     - `client_id` 存在於服務端設定白名單且處於啟用狀態
     - `scope` 包含該路由所需權限
     - `exp` / `iat` 有效（拒絕過期或未來簽發）
   - 該 `client_id` 允許存取的區域清單與功能開關一律由打卡平台服務端設定決定；無設定視為拒絕，不解讀為全站。
2. **Header 2 — 會員單次聲明（`X-Baiyin-Member-Assertion: <JWS>`）**：
   - 由 WordPress 後端在確認目前登入且有效的會員狀態後，針對單次 API 請求即時簽發。
   - **演算法與金鑰白名單**：僅允許部署設定指定的非對稱演算法（`EdDSA`／Ed25519 或 `ES256`）及已註冊公鑰 `kid`；拒絕 `none`、`HS*` 與 token header 自帶的 `jku`、`x5u`、`jwk`。
   - **必要 Claims**：
     - `iss`：官網會員聲明簽發方識別（如 `https://www.baiyinqigong.org`）
     - `aud`：`https://checkin.baiyinqigong.org/api/website/v1`
     - `azp`：**必須嚴格等於 Header 1 的 Authgear `client_id`**（強制雙證互綁，防止跨系統挪用）
     - `iat`、`exp`：`exp - iat <= 60` 秒，最大允許時鐘偏差 `clockSkew <= 10` 秒
     - `jti`：一次性 UUIDv4
     - `req_hash`：請求綁定雜湊（見 §2.3）
   - **本人端點額外 Claims（僅 `POST /learners/me/records` 允許攜帶）**：
     - `email`：經 `trim().toLowerCase()` 正規化之當前登入會員已驗證 Email，**必須與 POST JSON body 內的 `email` 正規化後完全相等**
     - `email_verified: true` 與 `email_verified_at`（ISO 8601 時間戳）
     - `wp_member_ref`（選用，不可變帳號雜湊或參考值，僅供防同址換人比對，不取代 Email 對應）
   - **最小化原則**：`reports:read`、`leaderboard:read`、`achievements:read` 等路由**嚴禁**在會員 JWS 或請求中夾帶會員 Email 或會員 ID；WordPress 一律從登入 session 產生聲明與 body，絕不採信瀏覽器傳入的 Email。

### 2.3 請求綁定正規化與 PostgreSQL 原子 `jti` 防重送

- **Canonical Request 摘要**：
  ```text
  req_hash = SHA256_HEX(
    UPPER(METHOD) + "\n" +
    EXACT_VERSIONED_PATH + "\n" +
    CANONICAL_QUERY + "\n" +
    SHA256_HEX(RAW_BODY_BYTES)
  )
  ```
  - `GET` 請求的 `RAW_BODY_BYTES` 為空字串；`CANONICAL_QUERY` 將已解析之單值參數依鍵名字典序（UTF-8 code point）排序並做標準 RFC 3986 percent-encoding 串接。
  - `POST` 請求直接對**原始 UTF-8 HTTP body 位元組**計算 SHA-256，避免 PHP 與 Node.js JSON 鍵序或空白差異造成驗簽不一致或參數走私。
  - HTTP 層必須先拒絕重複 query key（HTTP Parameter Pollution）、巢狀 query、未知欄位、路徑正規化異常與非 UTF-8 body，再進驗簽與契約驗證。
- **原子 `jti` 去重（Fail-Closed）**：
  - 驗簽通過後，於 PostgreSQL 專用 `jti` 去重表以 `(client_id, jti)` 唯一鍵原子寫入並保留至 `exp + clockSkew`（定期清理過期列）；**不得只存單機記憶體**（避免服務重啟導致 60 秒內可重放）。
  - 遇重複 `jti` 立即回 `401 unauthenticated`；去重表寫入失敗或系統時鐘不可信時 fail-closed 回 `503 service_unavailable`。
  - WordPress 端重試一律重新簽發新的會員 JWS（新 `jti`、`iat`、`exp`），禁止重放舊聲明。

### 2.4 私鑰隔離、限流熔斷、撤銷與日誌／快取保護

- **私鑰與憑證隔離**：Authgear M2M `client_secret` 與會員 JWS 簽章私鑰應分開保管並可分別撤銷、定期輪替（限制舊 `kid` 過渡視窗）；建議將會員 JWS 簽章權與 WordPress PHP 進程隔離（例如受限本機簽章代理或獨立權限憑證檔，不放入 `wp-config.php`、WP DB、前端外掛或管理工具）。
- **限流與異常列舉熔斷**：對所有端點實施每 `client_id` 限流（`429 rate_limited` 附 `Retry-After`）；對 `POST /learners/me/records` 額外實施每 Email 滑動視窗限流與**異常 `404 records_unavailable` 列舉熔斷**（短時間內大量不同 Email 或高比例 `404` 自動觸發告警並可自動暫停該 `client_id`）。
- **即時停用能力**：可在 Authgear Portal 立即停用 M2M Client 或拔除單一 Scope，亦可於 `qigong-platform` 服務端立即關閉整個整合、特定 `client_id`、特定簽章公鑰 `kid` 或本人查詢能力。
- **日誌與快取隔離**：
  - 稽核與應用日誌僅記 `requestId`、`client_id`、端點類別、HTTP／錯誤代碼、時間與必要區域／區間；**嚴禁記錄 Email、`Authorization`、`X-Baiyin-Member-Assertion`、POST body、查詢輸出、含原始輸入值的 Zod/JWT 錯誤細節或內部堆疊**。
  - WordPress 外掛層、CDN、APM 與 `WP_DEBUG_LOG` 適用相同脫敏標準。
  - 所有 API 回應強制 `Cache-Control: private, no-store`；WordPress 登入會員報表頁不得由 CDN 或匿名整頁快取誤供。

---

## 3. 沿用既有學員 Email 對應

### 3.1 現有證據與限制

- `migrations/0068_learner_roster_import.sql`：`identity.learner_roster_entries.consumed_by_application_id` 可追溯自動核准申請；名冊不是供 API runtime 直接廣泛讀取的公開資料。
- `migrations/0070_learner_roster_flexible_match.sql`：`platform.try_auto_approve_from_roster` 在 `name_phone_email`、`name_email` 與 `name_phone` 三種模式下皆會核准 `identity.onboarding_applications` 並填入 `person_id`，僅於 `audit.events.metadata->>'matchMode'` 寫入模式。其中 `name_phone` 模式名冊本身無 `website_email`，**不能把僅靠姓名＋電話核准或有自填 `website_email` 的申請視為已核對 Email**。
- **禁止在 runtime 查詢 `audit.events`**：受限唯讀資料層不得為判斷 `matchMode` 而讀取 `audit.events`；應直接依結構化關聯欄位判定（例如 `consumed_by_application_id` 對應名冊列須滿足 `website_email IS NOT NULL` 且與核准申請的正規化 `website_email` 相符），或另行以受審查的結構化核驗狀態欄位記錄人工／既有可信 Email 核對結果；未證實的一律不啟用，不能按日期或字串推定。
- 已消耗的名冊與已核准申請皆為**歷史證據**，不直接證明今天仍是同一個 Email 控制者；WordPress 已驗證 Email 也不自動證明歷史紀錄可交付給當前控制者。

### 3.2 本人資料判定與執行順序

通過 §2 雙重驗證後，JWS 聲明與 POST body 共用同一 `normalizeWebsiteEmail()`（僅 `trim().toLowerCase()`，不做加號或 Gmail 點號別名猜測）。資料層必須在**同一受限唯讀交易**中依序完成：

1. **全域唯一性與有效證據檢查（先於區域過濾）**：在**全域有效學員範圍**檢查該正規化 Email 是否**唯一**對應到單一未停用、未撤銷且具備可稽核 Email 核對證據的 `person_id`。不得先截斷、不得先按授權區域過濾再判唯一（防止漏抓跨區活動學員的同址撞號），亦不得因同一 `person_id` 綁定多平台（如 LINE + WhatsApp）而誤判為多人。
2. **區域授權檢查**：確認該唯一 `person_id` 的有效區域指派落於本 `client_id` 的服務端授權區域範圍內。
3. **統一模糊回應**：任一條件不符（無對應、僅電話核對、撞號、停用、已撤銷或不在授權區域）皆統一回 `404 records_unavailable`，不揭露衝突者、對應狀態或個資；儲存故障回 `503 service_unavailable`，不以空陣列假裝成功。
4. **分頁重驗**：內部 `person_id` 僅由資料層解析，不得由瀏覽器、WordPress 或游標指定；每次分頁皆重新執行完整授權與對應檢查，並注意與撤銷／異動交易的併發可見性（已交付資料無法收回）。
5. **非侵入原則**：不合併舊帳號、不回補歷史對應、不修改名冊列、不提供任意 Email 搜尋端點。

### 3.3 Phase C 上線硬性條件：改址、停用與重新分配

WordPress／會員系統營運方須先確認並落地：

- 當前會員有效狀態判定與改址後強制重新驗證 Email（附單調更新之 `email_verified_at`）；
- 當會員發生 **Email 改址、帳號停用、帳號刪除或同址重新註冊** 時，能透過主動撤銷 Webhook（含失敗重試與最長延遲 SLA）或可驗證同步機制，讓打卡平台先使舊 Email 對應失效，避免新地址持有人繼承舊人練功與成就紀錄；新對應僅能於既有可信流程重新確認後才恢復可讀。
- **硬性閘門**：若未能確認足以識別同址換人的撤銷／同步機制（且尚未轉用方案二之會員 Authgear 穩定 `sub`），**Authgear 不授予 `learner:self:read`，本人紀錄端點維持關閉**。不以短效 token、Email 唯一性或歷史同意替代這項保證。

---

## 4. 資料層隔離、游標與分階段發行順序

- **獨立受限唯讀資料層**：建立專用 PostgreSQL 唯讀 Role（如 `qigong_website_ro`，與 `qigong_api_runtime` 分離），僅授予呼叫官網報表專用 `SECURITY DEFINER` 函式與 `jti` 去重表必要權限；不開放名冊表、日課原表、心得、GPS、電話或 `audit.events` 讀取權限。任何新增 migration、角色或相依套件須另提實作計畫與安全審查。
- **Stage 1 — Phase A（Authgear Scope：`reports:read`）**：會員聚合統計（`/reports/overview`）、練功方式（`/reports/methods`）。與 Web Admin 共用統計口徑但不共用管理員權限；區域越權直接 `403 forbidden`。實作前須定案可驗收的**小樣本門檻 $k$**、**時間窗差集防護規則**與**同維度／區域互補抑制策略**（當單一區域或單一分項被抑制時，同步抑制次小項目或上層加總，不得只隱藏單一儲存格）。
- **Stage 2 — Phase B（Authgear Scopes：`leaderboard:read`、`achievements:read`）**：排行榜、成就統計與成就榜。須先由法務／營運確認既有隱私同意涵蓋官網登入會員專區展示，並確認公開暱稱欄位來源與撤回流程；只輸出白名單公開暱稱，絕不以真名補缺，且不讓報表執行授獎。**WordPress 後端禁止將含個人暱稱的榜單寫入長期 transient、object cache 或 CDN 快取**；未核可前僅維持聚合或關閉具名榜單。
- **Stage 3 — Phase C（Authgear Scope：`learner:self:read`）**：本人紀錄（`POST /learners/me/records`）。僅在 §3.3 通過並另案簽核後開啟，與 Phase A/B 分開控管開關。只回傳日課與成就投影，不含聯絡方式、心得、GPS、內部識別碼或團練場出席。
- **認證游標（`cursor`）規格**：長度上限 512 字元 base64url（無 padding），格式為 `payload + HMAC-SHA256`（含密鑰輪替 `kid` 與短效過期時間）。MAC 覆蓋端點路徑、正規化篩選條件、服務授權範圍雜湊、`resolvedPersonId`（本人端點）與排序鍵載荷；**載荷禁止包含明文 `person_id` 或 `email`**。驗章失敗、條件不符或對應狀態失效一律回 `400 invalid_request`（或本人無權時 `404 records_unavailable`）。資料層與 HTTP 層皆設明確上限、查詢逾時與退避。

---

## 5. 驗收閘門（隔離環境必驗）

| 類別                    | 隔離環境必驗案例                                                                                                                                                                                                                                         |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authgear 隔離與雙重授權 | 官網專用 Authgear Project 與 Admin Project 互不相通（Admin token 呼叫報表端點必拒、官網 M2M token 呼叫 `/admin/*` 必拒）；僅帶服務 JWT 或僅帶會員 JWS、過期、`clockSkew` 超限、`azp != client_id`、錯誤 `iss`/`aud`/`client_id`/`scope` 均回 `401`/`403` |
| 請求綁定與重送          | 竄改方法／路徑／query／POST body、重複 query 鍵（HPP）、重送同一個 `jti`（含服務重啟後重送）均拒絕；`jti` 儲存異常時 fail-closed 回 `503`                                                                                                                |
| 本人對應與撤銷          | 具 Email 核對證據之本人成功；他人 Email、僅 `name_phone` 自動核准、無對應、跨區同址撞號、停用、改址、重新分配與撤銷後之游標均回 `404 records_unavailable`；大量 `404` 列舉觸發限流／熔斷                                                                 |
| 統計、抑制與榜單        | 固定 `Asia/Taipei` 日界線、同範圍與 Web Admin 對帳一致、越區回 `403`、小樣本與時間窗／區域互補抑制通過、未同意或撤回者不在名單且不以真名補缺、所有輸出通過 `website-reporting-contract.ts` 驗證                                                          |
| 稽核與快取隔離          | 兩位合成會員連續開同一 WordPress 頁面互不串資料；URL、反向代理、WordPress（含 `WP_DEBUG_LOG`）、Fastify 應用與 APM 不留 Email、憑證、會員 JWS 或本人資料；Authgear 撤銷 client／scope 與榜單撤回快取失效實際演練                                         |

---

## 6. 進入實作計畫前仍須確認的參數清單

1. **Authgear 官網專用 Project 確認**：確認 Authgear 方案已啟用 **API Resources + M2M Application**，並取得獨立 Project 的 Issuer URL（測試與正式分離）。
2. **WordPress 端簽章與會員來源**：官網負責人確認會員登入與 Email 驗證真實來源、會員 JWS 簽章私鑰的隔離保管方式，以及可用於聯調的 WordPress 測試環境。
3. **Phase A 小樣本策略**：敲定最小人數門檻 $k$ 值、時間窗粒度／防差集規則與區域互補抑制規格。
4. **Phase B 法務與暱稱**：確認既有同意涵蓋官網會員專區展示、公開暱稱對應資料欄位，以及 WP 端停用持久快取的實作方式。
5. **Phase C 改址／停用／重分配契約**：確認 WP 主動撤銷 Webhook 規格與最長失效 SLA（未確認前僅推進 Phase A/B，Phase C 維持關閉）。

正式憑證與真實學員資料不得用於測試環境或測試證據；合成測試通過不等於 WordPress 真人驗收。
