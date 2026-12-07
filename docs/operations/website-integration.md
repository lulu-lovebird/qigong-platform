# 官網（e-qi.org）讀取練功統計：Authgear M2M 認證

## 目的與範圍

官網 WordPress 後端（伺服器對伺服器）讀取：

1. `GET /api/v1/practice-stats`：全體練功統計（本週／今年人數、次數、分鐘、前 20 名遮名暱稱）。
2. `POST /api/v1/practice-person`：**已登入官網的那一位學員**自己的練功統計（第 2 步 PR）。官網只在學員登入後、用他自己的官網帳號資料（姓名／Email／電話）查詢；瀏覽器永遠拿不到 token，也不能直接呼叫。

不開放任何寫入、名單匯出或查別人資料的能力。

## 認證流程

```
WordPress 後端 ──client_credentials──▶ Authgear /oauth2/token
                ◀── access token（JWT RS256，約 30 分鐘）
WordPress 後端 ──Authorization: Bearer <JWT>──▶ 小幫手 API
小幫手 API：驗 JWT（JWKS 簽章、iss、aud＝網站 API resource、client_id 白名單、scope practice:read、exp/nbf）
          → SQL：admin.principals(oidc_issuer, oidc_subject) 有效
                 且有有效的 global `website_integration` grant（權限 practice.website_read）
          → 每個 principal 每分鐘最多 120 次；每次讀取寫 audit.events（actor_principal_id＝此 principal）
```

- 與管理員登入同一個 Authgear 專案（`ADMIN_OIDC_ISSUER_URL`），沿用 ADR 0005：**Authgear 只證明身分，權限一律以本平台 SQL 授權為準**；不採用 token 內的 role claim。
- `website_integration` 角色只有 `practice.website_read` 一個權限，不是管理員；super_admin 也**不會**自動擁有此權限。管理員授權畫面不提供此角色（只能由受控程序配置），但「管理現有授權」會列出，super admin 可隨時撤銷；撤銷或 principal 停用後下一次請求即拒絕（不快取）。
- 停用整個串接：Authgear 停用該 M2M client，或撤銷 grant，或移除下方環境變數（路由不註冊）。

## 一次性設定

### 1. Authgear Portal（IAM 管理員）

1. **API Resources** → 新增：
   - Identifier：`https://checkin.baiyinqigong.org/api/website`（這個值就是 token 的 `aud`）
   - Scope：`practice:read`
2. **Applications** → 新增 Machine-to-Machine application，名稱「e-qi.org 官網後端」：
   - 授權上面的 API resource，只勾 `practice:read`
   - 記下 Client ID；Client Secret **只交給官網管理者自己貼進 wp-config**，不經聊天、不進 repo。

### 2. 小幫手環境變數

```
WEBSITE_API_RESOURCE=https://checkin.baiyinqigong.org/api/website
WEBSITE_OIDC_CLIENT_IDS=<上一步的 Client ID>（多個用逗號分隔；輪換時可暫時兩個）
```

兩個都設才啟用路由，只設一個則啟動失敗。issuer 沿用 `ADMIN_OIDC_ISSUER_URL`。

### 3. 建立 principal 與 grant（受控 DB owner 操作，比照 admin-access.md 的 bootstrap）

M2M client 不會走瀏覽器登入，所以由 DBA 依 Authgear 顯示的 Client ID 建立。Authgear M2M token 的 `sub` 是 `client_id_<Client ID>`；**先用一次真實 token 核對 `sub` 格式再執行**（解碼 payload 即可，不要把 token 貼到聊天或 repo）。

```sql
BEGIN;
WITH principal AS (
  INSERT INTO admin.principals (oidc_issuer, oidc_subject, display_name)
  VALUES (:'issuer', :'m2m_subject', 'e-qi.org 官網後端（M2M）')
  RETURNING id
), granted AS (
  INSERT INTO admin.role_grants (principal_id, role_id, scope_type, valid_to, reason)
  SELECT principal.id, r.id, 'global', CURRENT_TIMESTAMP + INTERVAL '1 year',
    'Website practice statistics integration (Authgear M2M)'
  FROM principal CROSS JOIN admin.roles r WHERE r.code = 'website_integration'
  RETURNING principal_id
)
INSERT INTO audit.events (request_id, action, target_type, target_id, reason, outcome)
SELECT gen_random_uuid(), 'website_integration.provision', 'admin_principal',
  principal_id::text, 'Website practice statistics integration (Authgear M2M)', 'success'
FROM granted;
COMMIT;
```

grant 預設一年到期，到期前續期；輪換 Client Secret 不需要改資料庫。

### 4. WordPress 端

`wp-config.php`（官網管理者自己貼）：

```php
define( 'EQ_AUTHGEAR_ISSUER', 'https://<project>.authgear.cloud' );
define( 'EQ_AUTHGEAR_CLIENT_ID', '...' );
define( 'EQ_AUTHGEAR_CLIENT_SECRET', '...' );
define( 'EQ_PRACTICE_RESOURCE', 'https://checkin.baiyinqigong.org/api/website' );
```

外掛向 `<issuer>/oauth2/token` 以 `grant_type=client_credentials`、`resource`、`client_id`、`client_secret`（form body）取 token，快取到 `exp` 前 60 秒；API 回 401 時丟掉快取重取一次。

## 錯誤碼

| HTTP | error                           | 意思                                                  |
| ---- | ------------------------------- | ----------------------------------------------------- |
| 401  | `integration_unauthorized`      | 沒帶／無效／過期 JWT（重取 token）                    |
| 403  | `server_integration_required`   | 帶了 `Origin`（瀏覽器呼叫）                           |
| 403  | `integration_forbidden`         | JWT 有效但 principal 停用、沒有或已過期 website grant |
| 429  | `integration_rate_limited`      | 超過每分鐘 120 次                                     |
| 503  | `practice_stats_unavailable` 等 | 資料庫暫時不可用                                      |
