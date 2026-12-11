# Admin MCP：Authgear Portal 與遠端 MCP 客戶端設置指南（Batch 1）

本指南對應 [admin-mcp-v1.md](../architecture/admin-mcp-v1.md) 與 [admin-mcp-client-acceptance.md](admin-mcp-client-acceptance.md)，涵蓋 Batch 1 完成的：

- **獨立 OAuth Client ＋ 專屬 API Resource Audience 驗證**（`ADMIN_MCP_OIDC_RESOURCE_AUDIENCE`）
- **RLS 相容的即時 Super Admin 驗證**（`0080_admin_mcp_oidc_principal_resolver.sql`）
- **RFC 9728 OAuth Protected Resource Metadata**（`/.well-known/oauth-protected-resource/mcp/admin`）
- **標準 MCP Streamable HTTP（JSON-RPC 2.0）**：`initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`

> **安全隔離提醒**：
> Admin MCP 使用的是**平台管理員專用 Authgear Project（`ADMIN_OIDC_ISSUER_URL`）**，與白雁官網 Website API 的獨立 Authgear Project（`garden-c63pyd.authgear.cloud`）完全隔離；兩邊憑證、Client ID 與 API Resource 嚴格禁止混用。

---

## 1. 管理員 Authgear Portal 設定步驟

### Step 1：建立 Admin MCP 專屬 API Resource

1. 登入 [Authgear Portal](https://portal.authgear.com/)，進入**小幫手管理員專用 Project**（即 `ADMIN_OIDC_ISSUER_URL` 對應的專案）。
2. 左側選單 **API Resources** → 新增一筆 Resource：
   - **Name**：`Qigong Admin MCP v1`
   - **Identifier**（即 JWT `aud` 與 `ADMIN_MCP_OIDC_RESOURCE_AUDIENCE`）：
     ```text
     https://checkin.baiyinqigong.org/mcp/admin
     ```
3. 在此 API Resource 下新增 6 個唯讀 **Scopes**：
   - `admin:summary:read`
   - `admin:learners:read`
   - `admin:invites:read`
   - `admin:guidance:read`
   - `admin:venues:read`
   - `admin:audit:read`

### Step 2：建立 Admin MCP 專屬 OAuth Client（禁止共用 Web Admin Client）

1. 左側選單 **Applications** → **Add Application** → 建立獨立的 OIDC Client（**Native / Public Client with PKCE S256**，與現有 Web Admin 的 `ADMIN_OIDC_CLIENT_ID` 區分）：
   - **Name**：`Qigong Admin MCP Client`
   - 授權存取 Step 1 的 API Resource `https://checkin.baiyinqigong.org/mcp/admin` 並勾選上述 6 個唯讀 Scopes。
   - **Redirect URIs**：依實際要連線的 MCP 客戶端加入官方核准的 Callback URI（例如本機 loopback `http://127.0.0.1:<port>/callback` 或 Claude 遠端 MCP 官方 Callback URI；禁止使用萬用字元 `*`）。
2. 記下新建立的 **Client ID**（即 `ADMIN_MCP_OIDC_CLIENT_ID`）。

---

## 2. 打卡小幫手（`do-droplets`）環境變數設定

在套用 `0080_admin_mcp_oidc_principal_resolver.sql` 並部署新版本後，於 `/etc/qigong-platform/api.env` 確認以下三個設定皆齊備（`ADMIN_MCP_OIDC_CLIENT_ID` **不可**等於 `ADMIN_OIDC_CLIENT_ID`）：

```dotenv
ADMIN_MCP_ENABLED=true
ADMIN_MCP_OIDC_CLIENT_ID=<步驟2建立的獨立 MCP Client ID>
ADMIN_MCP_OIDC_RESOURCE_AUDIENCE=https://checkin.baiyinqigong.org/mcp/admin
```

重啟並驗證服務啟動：

```bash
systemctl restart qigong-platform-api
curl -fsS https://checkin.baiyinqigong.org/health/ready
```

---

## 3. 驗證 OAuth Discovery 與 MCP 端點

### 3.1 驗證 RFC 9728 Protected Resource Metadata（免登入）

```bash
curl -fsS https://checkin.baiyinqigong.org/.well-known/oauth-protected-resource/mcp/admin | jq .
```

預期回傳：

```json
{
  "resource": "https://checkin.baiyinqigong.org/mcp/admin",
  "authorization_servers": ["<ADMIN_OIDC_ISSUER_URL>"],
  "bearer_methods_supported": ["header"],
  "scopes_supported": [
    "admin:summary:read",
    "admin:learners:read",
    "admin:invites:read",
    "admin:guidance:read",
    "admin:venues:read",
    "admin:audit:read"
  ]
}
```

### 3.2 驗證未帶憑證回傳 `401` + `resource_metadata`

```bash
curl -sS -i https://checkin.baiyinqigong.org/mcp/admin | grep -iE "^(HTTP/|www-authenticate:|cache-control:)"
```

預期標頭包含：

- `HTTP/2 401`
- `www-authenticate: Bearer realm="admin-mcp", resource_metadata="https://checkin.baiyinqigong.org/.well-known/oauth-protected-resource/mcp/admin"`
- `cache-control: no-store`

### 3.3 驗證標準 MCP JSON-RPC 2.0 呼叫（取得真人 Super Admin OAuth Token 後）

MCP 端點：`https://checkin.baiyinqigong.org/mcp/admin`（`POST`，`Content-Type: application/json`，`Authorization: Bearer <Super Admin Access Token>`）：

- `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}`
- `{"jsonrpc":"2.0","method":"notifications/initialized"}` → 回傳 `HTTP 202`
- `{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}` → 僅列出當前啟用且授權的 Phase 1 唯讀工具（完整 12 項：`admin_get_capabilities`、`dashboard_get_summary`、`learners_search`、`learners_get`、`applications_list`、`invites_list`、`guidance_list`、`guidance_get`、`venues_list`、`attendance_search`、`attendance_get_summary`、`audit_search`）
- `{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"admin_get_capabilities","arguments":{}}}`

---

## 4. 權限與緊急停用

- **即時權限生效**：每次呼叫都會在 PostgreSQL 透過 `admin.mcp_resolve_super_admin` 即時檢查該登入帳號是否仍為 `active` 且具有效 global `super_admin` grant，**不快取角色狀態**；在 Web Admin 停用管理員或撤銷 grant 後立即失效。
- **緊急關閉**：於 `/etc/qigong-platform/api.env` 設 `ADMIN_MCP_ENABLED=false` 並重啟 `qigong-platform-api`，或在 Authgear Portal 停用該 MCP OAuth Client。
