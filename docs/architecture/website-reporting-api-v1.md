# 白雁官網打卡報表 API v1

狀態：已確認產品範圍；本批僅交付 TypeScript 邊界契約與測試。**沒有上線端點、WordPress 外掛、憑證、資料庫異動或正式授權。**

## 1. 使用範圍與身分

- 所有端點皆唯讀，僅供已登入的白雁官網會員使用。瀏覽器呼叫 WordPress 自身的受保護介面，由 WordPress 後端呼叫打卡平台。服務端須同時驗證 WordPress 的專用短效服務授權與可信會員聲明；服務憑證不等於會員身分。不使用 Web Admin 或 MCP 憑證。服務端驗證機制、金鑰管理與撤銷另案審查；以 `reports:read`、`leaderboard:read`、`achievements:read`、`learner:self:read` 分離用途。
- 本人查詢由 WordPress 後端從登入帳號取得已驗證 Email，放入已簽署的會員聲明（`X-Baiyin-Member-Assertion`，`EdDSA`／`Ed25519` 或 `ES256`，與全體報表使用同一把 `kid`）；不得接受瀏覽器指定的 Email。不要求 WordPress 會員 ID。依 2026-12-10 PR #35 拍板規則，Email 為兩個平台對接的唯一值：後端將會員聲明內的 Email（去頭尾空白、小寫）與 `onboarding_applications.website_email`（已核准 `approved` 且對應有效 `active` 學員、位於服務端授權區域內）做完全比對；電話、姓名僅供輔助，不拿來配對。對不到、停用、撞號（對應多位不同有效學員）或不在授權區域時，一律 fail-closed 回傳 `HTTP 200` + `matched: false`（不回錯誤、不揭露原因），讓官網決定隱藏區塊或顯示申請按鈕。內部以學員 ID 讀取，不回傳該 ID，不自動綁定或合併。
- 排行榜及具名成就只顯示確認既有同意涵蓋會員間展示、且目前可展示的公開暱稱；不以真名補缺。撤回後移除並失效任何既有展示快取。不新增或推定同意。資格如何取證是資料層發行閘門。
- 不讀心得、電話、GPS、邀請、管理員資料，不提供 CSV 或寫入，不因讀取而重算成就。日課與團練場出席不同，v1 不混合。

## 2. 端點與輸入

基底：`/api/website/v1`；v1 固定 `Asia/Taipei`，日期為 `YYYY-MM-DD`，`from` 含、`until` 不含，必填且跨度 1–366 個曆日。`region` 為選填 UUID，仍受服務端授權範圍限制，不帶不代表全站。未知欄位拒絕；HTTP 層亦應拒絕重複查詢參數及巢狀 query。分頁預設 20 筆、最多 50 筆；`cursor` 為不透明 base64url 字元字串（無 padding，最長 512）。後續實作須綁定端點、篩選與有效權限，本人游標另綁本人；後頁仍重新驗權。

| 方法、路徑                                     | 額外輸入                                                                                           | `data` 欄位（皆含 `window`）                                                                                                                                                                 |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /reports/overview`                        | `region?`                                                                                          | `totals`、`days: [{ date, totals }]`                                                                                                                                                         |
| `GET /reports/methods`                         | `region?`                                                                                          | `items: [{ code, title, totals }]`                                                                                                                                                           |
| `GET /reports/minutes-summary`                 | `region?`                                                                                          | `asOfDate`、`timezone`、`region`、`week: { start, end, totals }`、`year: { year, totals }`、`methods: [{ code, title, standardMinutes }]`（無榜單；受 `k=5` 抑制）                           |
| `GET /reports/leaderboard`                     | `region?`, `limit?`, `cursor?`                                                                     | `items: [{ rank, displayName, checkinDays }]`                                                                                                                                                |
| `GET /reports/achievements`                    | `region?`, `limit?`, `cursor?`                                                                     | `items: [{ code, version, title, recipients }]`                                                                                                                                              |
| `GET /reports/achievements/{code}/leaderboard` | `region?`, `limit?`, `cursor?`                                                                     | `achievement: { code, version, title }`；`board: { mode, items }`                                                                                                                            |
| `POST /learners/me/records`                    | JSON `email?`, `from?`, `until?`, `limit?`, `cursor?`（`email` 必填於已簽署會員聲明；無 `region`） | `matched: false`，或 `matched: true` 含 `window`、`today`、`week`、`streaks`、`cumulative`、`frequentMethods`、`achievements`、`achievementsTruncated`、`annualReview`、`summary`、`records` |

GET 的 `limit` 是十進位查詢字串，POST 的 `limit` 是 JSON 整數。Email 採平台現有的去除首尾空白及小寫比對，不做移除加號或 Gmail 點號等別名猜測。回應 `window` 有 `from`、`until`、`timezone`；報表另含 `region`（未指定則 `null`）。

## 3. 回應與統計口徑

```json
{
  "schemaVersion": 1,
  "requestId": "20000000-0000-4000-8000-000000000001",
  "asOf": "2026-12-01T01:00:00Z",
  "data": {
    "window": {
      "from": "2026-11-01",
      "until": "2026-12-01",
      "timezone": "Asia/Taipei",
      "region": null
    },
    "totals": { "status": "available", "checkinCount": 130, "learnerCount": 34 },
    "days": [{ "date": "2026-11-01", "totals": { "status": "suppressed" } }]
  },
  "nextCursor": null
}
```

- 使用日課已保存的 `practice_date`，不是依 API 主機或請求時區重算歷史日期。區間打卡人次計有效打卡筆數、不重複人數計該範圍內不同學員。個人日數與排行榜分數計不同打卡日期。各種總計涵蓋完整授權範圍，不由分頁筆數推算。依相同口徑與 Web Admin 對帳；官網的資料範圍、抑制與榜單公開資格可能不同。
- 一筆可有多個練功方式；各方式以選到該方式的打卡筆數及不同學員計算，不可將分項直接相加當總量。總覽與方法不分頁，`nextCursor` 固定 `null`。
- `totals` 可為 `{ "status": "suppressed" }`，不附隱藏數字；成就 `recipients` 可為同型態，或 `{ "status": "available", "learnerCount": 34 }`。實際小樣本門檻、可用切片及互補抑制另由資料層驗證，不能只靠回應 schema。
- 日課榜同分同名次，下一名依競賽排名跳號（如 1、1、3），在同分內使用穩定排序，不輸出背後識別碼。成就查已發布規則與有效授獎；如果沒有正式排名口徑，`board.mode` 為 `recipients`，項目只有 `displayName`；有排名時為 `ranked`，項目為 `rank`、`displayName`、整數 `score`。不把不同版本的排名混在一起；返回所選的成就版本。
- 本人紀錄（`POST /learners/me/records`，需 `learner:self:read` scope）以日期倒序，一天一列。同一日期的方式按代碼去重，分鐘數依 `minutes-summary` 的 `standardMinutes` 計算（每個功法固定分鐘，一天勾選之葉節點功法加總；無設定者如 `sanwo` 計 `0`）。`from`/`until` 未帶時預設為台北時間最近 30 日（含今天），最長 366 天；無論期間參數為何，`today`、`week`（台北時間週一至週日）、`streaks`（`currentStreak`、`maxStreak`，與後台排行榜同一套連續天數演算法）、`cumulative`（不限期間累計 `checkinCount`、`checkinDays`、`minutes`、`firstCheckinDate`、`lastCheckinDate`）、`frequentMethods` 與 `annualReview` 皆依完整歷史／對應週期計算。`summary` 與 `records` 反映所選 `[from, until)` 區間；個人有效成就依授獎時間倒序、最多 50 筆；`achievementsTruncated` 表示成就不只 50 筆，`nextCursor` 只用於每日紀錄。

## 4. 錯誤與資料保護

```json
{
  "schemaVersion": 1,
  "requestId": "20000000-0000-4000-8000-000000000001",
  "error": { "code": "records_unavailable" }
}
```

| HTTP | 錯誤代碼              | 用途                                     |
| ---- | --------------------- | ---------------------------------------- |
| 400  | `invalid_request`     | 欄位、日期或游標無效                     |
| 401  | `unauthenticated`     | 缺少或無效的服務／會員授權               |
| 403  | `forbidden`           | 權限或區域不足                           |
| 404  | `records_unavailable` | 本人對應不可用；不區分未綁定、重複或停用 |
| 404  | `report_unavailable`  | 指定成就報表不存在或不可展示             |
| 429  | `rate_limited`        | 達到頻率限制；回 `Retry-After`           |
| 503  | `service_unavailable` | 暫時無法提供，避免回傳內部錯誤           |

首版 API 回應皆 `Cache-Control: private, no-store`，WordPress 登入後頁面不得由 CDN 或匿名頁面快取誤供。Email 只走 POST body，不進網址、代理／應用日誌或分析；憑證不進瀏覽器、模型、日誌。錯誤只回固定代碼與 request ID。上線前須用合成帳號驗證跨人拒絕、未登入拒絕、資料撞號、撤回同意、游標隔離、快取隔離及與 Web Admin 對帳，簽核前不啟用本人端點。
