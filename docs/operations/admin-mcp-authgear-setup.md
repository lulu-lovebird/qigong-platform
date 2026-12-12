# Admin MCP：Authgear Portal 與遠端 MCP 客戶端設置指南（Phase 1 + Phase 2）

本指南對應 [admin-mcp-v1.md](../architecture/admin-mcp-v1.md) 與 [admin-mcp-client-acceptance.md](admin-mcp-client-acceptance.md)，涵蓋：

- **Phase 1（唯讀）**：獨立 OAuth Client ＋ API Resource Audience（`ADMIN_MCP_OIDC_RESOURCE_AUDIENCE`）、RLS 相容即時 Super Admin 驗證（`0080`–`0081`）、RFC 9728 Metadata、標準 MCP Streamable HTTP（12 項唯讀工具）
- **Phase 2（受控寫入，預設關閉，需明確啟用 `ADMIN_MCP_WRITE_ENABLED=true`）**：兩段式真人核准引擎（`0082`–`0085`）、Web Admin `/admin/mcp-operations` 審批介面，涵蓋練功指引、邀請碼（10 分鐘一次性 AES-256-GCM 領取）、快速標籤、團練場場地設定，以及活動與成就草稿／候選發布（**正式啟用僅限 Web Admin**）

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
- **緊急關閉**：於 `/etc/qigong-platform/api.env` 設 `ADMIN_MCP_ENABLED=false`（或僅關閉寫入 `ADMIN_MCP_WRITE_ENABLED=false`）並重啟 `qigong-platform-api`，或在 Authgear Portal 停用該 MCP OAuth Client。

---

## 5. Phase 2 受控寫入啟用步驟（Opt-In）

Phase 2 寫入工具由 `ADMIN_MCP_WRITE_ENABLED` 控管（預設 `false`）。所有寫入皆採嚴格**兩段式真人審批流程**：`*_prepare_*`（產生 15 分鐘提案）→ 真人於 Web Admin `/admin/mcp-operations` 檢視純文字 diff 並按 **Approve**（15 分鐘核准執行視窗）→ 原 AI 助理呼叫 `operations_commit`。

### Step 1：在 Authgear Portal 新增 5 個 Phase 2 寫入 Scopes

於管理員 Authgear Project 的 `Qigong Admin MCP v1` API Resource（`https://checkin.baiyinqigong.org/mcp/admin`）新增以下 5 個 Scopes，並授權給獨立的 MCP Client（`ADMIN_MCP_OIDC_CLIENT_ID`）：

| Scope                       | 對應功能模組                                | 安全邊界                                                                |
| --------------------------- | ------------------------------------------- | ----------------------------------------------------------------------- |
| `admin:guidance:manage`     | 練功指引（建立／更新／匯入／刪除）          | 樂觀鎖 `revision`、單次最多匯入 50 筆                                   |
| `admin:invites:manage`      | LINE / Telegram / WhatsApp 邀請碼建立與撤銷 | **原始 token／連結絕不回傳給 AI/MCP**；限 Web Admin 10 分鐘內一次性領取 |
| `admin:tags:manage`         | 快速標籤設定                                | 最多 30 個、既有標籤僅可停用不可刪除、版本樂觀鎖                        |
| `admin:venues:manage`       | 團練場場地建立與更新                        | `code` 不可變更、已有打卡後鎖定 `regionId`/`timezone`、禁止硬刪除       |
| `admin:achievements:manage` | 活動與成就草稿及候選發布建立                | **僅開放至候選發布（`awaiting_activation`），正式啟用僅限 Web Admin**   |

> 若某次只需要開放部分寫入能力（例如僅開放練功指引與快速標籤），可僅於 Authgear 勾選對應的 Scope。

### Step 2：設定 `/etc/qigong-platform/api.env`

在套用 migrations `0082`–`0085`（務必以 `postgres` 身分執行，使 `SECURITY DEFINER` 函數由 `postgres` 擁有）後，於 `/etc/qigong-platform/api.env` 加入：

```dotenv
ADMIN_MCP_WRITE_ENABLED=true
# 32-byte AES-256-GCM 一次性邀請連結加密金鑰（用 `openssl rand -hex 32` 產生，切勿提交到 git）
ADMIN_MCP_INVITE_REVEAL_KEY=<64-char-hex-key>
```

重啟並驗證 Discovery 已列出全部 11 個 Scopes（6 唯讀 + 5 寫入）：

```bash
systemctl restart qigong-platform-api
curl -fsS https://checkin.baiyinqigong.org/.well-known/oauth-protected-resource/mcp/admin | jq .scopes_supported
```

### Step 3：MCP 客戶端重新授權

在 Authgear 新增寫入 Scopes 後，MCP 客戶端（如 Codex）需重新完成一次 OAuth 登入，以取得包含新 Scopes 的 Access Token。

### Step 4：Web Admin 審批與領取操作

1. AI 助理呼叫任一 `*_prepare_*` 工具後，會回傳 `approvalUrl`（`https://checkin.baiyinqigong.org/admin/mcp-operations?op=<operationId>`）。
2. 真人 Super Admin 登入 Web Admin 開啟該頁面，檢視純文字變更預覽並點擊 **核准（Approve）** 或 **拒絕（Reject）**（GET 頁面零副作用；決策動作受 session + CSRF + Origin 保護）。
3. 核准後通知原 AI 助理執行 `operations_commit(operationId, idempotencyKey)`。
4. 若為**建立邀請碼**，請回到 Web Admin `/admin/mcp-operations` 該筆操作卡片，於 10 分鐘內點擊 **「領取邀請連結（一次性）」** 複製連結（領取後密文立即自資料庫清除）。
5. 若為**活動與成就候選發布**，請前往 Web Admin `/admin/achievement-management` 進行最終檢視與正式啟用。
