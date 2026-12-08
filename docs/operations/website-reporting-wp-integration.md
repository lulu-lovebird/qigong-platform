# 白雁官網 WordPress（BigScoots / PHP 8.3）串接 Authgear 與打卡小幫手 Website API 完整設置指南

本文件提供白雁官網 WordPress 開發與維運人員一套**從零到連線驗收**的完整操作手冊，說明如何：

1. 從 WordPress 後端連線獨立的 **Authgear M2M** 取得短效服務授權（Bearer JWT）。
2. 使用獨立的 **Ed25519 私鑰**為已登入會員簽發單次請求聲明（`X-Baiyin-Member-Assertion`）。
3. 呼叫打卡小幫手 `qigong-platform` 的 **Website Reporting API v1（Phase A）** 取得聚合統計與練功分鐘數。

對應架構與契約文件：

- [website-reporting-access-design.md](../architecture/website-reporting-access-design.md)（方案一：獨立官網 Authgear M2M ＋ 會員單次 JWS）
- [website-reporting-api-v1.md](../architecture/website-reporting-api-v1.md)（API v1 規格與錯誤碼）

---

## 1. 連線架構與固定參數總覽

### 1.1 請求流程（雙重授權，零匿名存取）

```text
會員瀏覽器（已登入 WordPress，持有 WP Session Cookie + X-WP-Nonce）
  │  ※ 瀏覽器永遠不接觸 Authgear client_secret、M2M JWT 或 Ed25519 私鑰
  ▼ 同源 HTTPS：GET /wp-json/baiyin-checkin/v1/minutes-summary（或 overview / methods）
WordPress 後端（BigScoots / PHP 8.3）
  ├── 步驟 1：驗證 is_user_logged_in() 與 WP REST Nonce
  ├── 步驟 2：向 Authgear /oauth2/token（client_credentials）換短效服務 JWT（可快取至 exp - 60s）
  ├── 步驟 3：依本次請求 METHOD + PATH + CANONICAL_QUERY + SHA256(BODY) 計算 req_hash
  └── 步驟 4：用 Webroot 外之 Ed25519 私鑰簽發單次會員 JWS（TTL = 45 秒、全新 UUIDv4 jti）
  │
  ▼ 伺服器對伺服器 HTTPS（雙 Header）
  │  Authorization: Bearer <Authgear M2M JWT>
  │  X-Baiyin-Member-Assertion: <單次會員 EdDSA JWS>
打卡小幫手 API（https://checkin.baiyinqigong.org/api/website/v1/reports/*）
  ├── (A) 以官網專用 Authgear JWKS 驗簽 RS256（iss / aud / client_id / scope=reports:read / exp）
  ├── (B) 以已註冊 Ed25519 公鑰驗簽會員 JWS（azp == client_id / TTL <= 60s / req_hash / PG 原子消耗 jti）
  ├── (C) 執行限流（120 次/分）與 PostgreSQL 唯讀聚合（k = 5 小樣本＋互補抑制）
  ▼
回傳 JSON（強制 Cache-Control: private, no-store）→ WordPress 透傳給前端渲染
```

### 1.2 正式環境固定參數對照表

| 項目                             | 值 / 說明                                           | 備註                                                            |
| -------------------------------- | --------------------------------------------------- | --------------------------------------------------------------- |
| Authgear 官網專用 Issuer (`iss`) | `https://garden-c63pyd.authgear.cloud`              | 與小幫手 Admin Project 完全隔離                                 |
| Authgear Token Endpoint          | `https://garden-c63pyd.authgear.cloud/oauth2/token` | `POST`、`application/x-www-form-urlencoded`                     |
| API Resource Identifier (`aud`)  | `https://checkin.baiyinqigong.org/api/website/v1`   | M2M JWT 與會員 JWS 皆須完全相符                                 |
| Authgear M2M Client ID           | `12cb67cf40faea81`                                  | 須與會員 JWS 內的 `azp` 完全一致                                |
| 目前開放 Scope（Phase A）        | `reports:read`                                      | 僅讀取聚合統計與分鐘數，不含個人紀錄                            |
| 會員聲明簽發方 (`memberIssuer`)  | `https://www.baiyinqigong.org`                      | 若官網實際網域不同（如 `https://e-qi.org`），雙方須設成完全一致 |
| 會員聲明 Header 名稱             | `X-Baiyin-Member-Assertion`                         | 每次請求必須重新簽發全新 `jti`                                  |
| 會員聲明演算法                   | `EdDSA`（Ed25519，推薦）或 `ES256`                  | PHP 8.3 原生內建 `libsodium`，零外部套件                        |
| 會員聲明 Key ID (`kid`)          | 例：`wp-member-2026-12`                             | 兩端設定須完全一致，輪替時換新 `kid`                            |
| 打卡小幫手 API Origin            | `https://checkin.baiyinqigong.org`                  | 僅限 HTTPS                                                      |

---

## 2. Step 1：產生會員聲明用 Ed25519 金鑰對

請為**測試環境**與**正式環境**分別產生獨立金鑰對（不要共用），執行後立刻依「公私分離」原則存放：

```bash
umask 077
# 產生 Ed25519 私鑰（PKCS#8 PEM）— 只放 BigScoots WordPress 主機私有目錄
openssl genpkey -algorithm ED25519 -out wp-member-assertion.private.pem

# 匯出對應公鑰（SPKI PEM）— 交給打卡小幫手維運人員放進 Droplet
openssl pkey -in wp-member-assertion.private.pem -pubout -out wp-member-assertion.public.pem
```

> **安全紅線**：
>
> - `wp-member-assertion.private.pem` 與 Authgear `client_secret` **絕對不可**放進 Git、不可放進 `public_html/` 或 `wp-content/`、不可寫入 WordPress 資料庫（`wp_options`）、也不可貼在聊天室。
> - 只有 `wp-member-assertion.public.pem`（公鑰）需要交付給打卡小幫手端。

---

## 3. Step 2：BigScoots（WordPress 主機端）環境設置

### 3.1 建立 Webroot 外的私有金鑰目錄

透過 BigScoots SSH（或 SFTP）登入主機，確認 WordPress 網站根目錄（通常為 `~/public_html` 或 `~/public`），在其**上一層目錄**建立私有資料夾：

```bash
# 確認 PHP 8.3 與 libsodium 已啟用
php -v
php -m | grep -i sodium

# 在 Webroot 之外建立私有目錄（假設 ABSPATH 為 /home/<user>/public_html/）
mkdir -p ~/private/baiyin-qigong
chmod 700 ~/private/baiyin-qigong
```

將兩份機密檔放入 `~/private/baiyin-qigong/` 並鎖定權限：

1. `~/private/baiyin-qigong/wp-member-assertion.private.pem`（Step 1 產生的私鑰）
2. `~/private/baiyin-qigong/authgear-client-secret.txt`（僅貼入 Authgear M2M `client_secret` 單行字串，無多餘空白）

```bash
chmod 600 ~/private/baiyin-qigong/wp-member-assertion.private.pem
chmod 600 ~/private/baiyin-qigong/authgear-client-secret.txt
ls -la ~/private/baiyin-qigong/
```

### 3.2 在 `wp-config.php` 設定非機密常數

> **只放非機密設定與私有目錄路徑**，不把 `client_secret` 或私鑰明文寫進 `wp-config.php`。

在 `wp-config.php` 的 `/* That's all, stop editing! */` 之前加入：

```php
// 白雁打卡報表 Website API（非機密設定）
define( 'BAIYIN_QIGONG_API_ORIGIN', 'https://checkin.baiyinqigong.org' );
define( 'BAIYIN_QIGONG_API_AUDIENCE', 'https://checkin.baiyinqigong.org/api/website/v1' );
define( 'BAIYIN_QIGONG_AUTHGEAR_ISSUER', 'https://garden-c63pyd.authgear.cloud' );
define( 'BAIYIN_QIGONG_AUTHGEAR_CLIENT_ID', '12cb67cf40faea81' );
define( 'BAIYIN_QIGONG_MEMBER_ISSUER', 'https://www.baiyinqigong.org' ); // 須與小幫手端一致
define( 'BAIYIN_QIGONG_MEMBER_KEY_ID', 'wp-member-2026-12' );
define( 'BAIYIN_QIGONG_PRIVATE_DIR', dirname( ABSPATH ) . '/private/baiyin-qigong' );
```

### 3.3 BigScoots / Cloudflare 快取排除（必做）

因為所有報表僅限**已登入會員**檢視，且 API 強制回傳 `Cache-Control: private, no-store`，請務必在 BigScoots 快取設定與 Cloudflare Cache Rules 中排除以下路徑，禁止整頁快取（Full-Page Cache）：

1. REST Proxy 路徑：`/wp-json/baiyin-checkin/v1/*`（Bypass Cache）
2. 呈現打卡報表的會員專區頁面路徑（例如 `/member/checkin-stats*`，Bypass Cache）
3. 確認正式站已關閉 `WP_DEBUG_LOG`（`define( 'WP_DEBUG_LOG', false );`），避免任何 HTTP 除錯紀錄寫出 Token。

---

## 4. Step 3：打卡小幫手（`do-droplets`）端對應啟用設定

收到 WordPress 端產生的公鑰 `wp-member-assertion.public.pem` 後，由打卡小幫手維運人員在 `do-droplets` 上執行：

1. 建立 `/etc/qigong-platform/website-member-keys.json`（權限 `0640`，`root:qigong-api`）：
   ```json
   [
     {
       "kid": "wp-member-2026-12",
       "alg": "EdDSA",
       "publicKeyPem": "-----BEGIN PUBLIC KEY-----\n...貼上 wp-member-assertion.public.pem 內容...\n-----END PUBLIC KEY-----\n"
     }
   ]
   ```
   ```bash
   chown root:qigong-api /etc/qigong-platform/website-member-keys.json
   chmod 0640 /etc/qigong-platform/website-member-keys.json
   ```
2. 在 `/etc/qigong-platform/api.env` 新增下列環境變數（確認 `WEBSITE_REPORTING_MEMBER_ISSUER` 與 `wp-config.php` 的 `BAIYIN_QIGONG_MEMBER_ISSUER` 完全一致）：
   ```dotenv
   WEBSITE_REPORTING_ENABLED=true
   WEBSITE_REPORTING_AUTHGEAR_ISSUER=https://garden-c63pyd.authgear.cloud
   WEBSITE_REPORTING_AUDIENCE=https://checkin.baiyinqigong.org/api/website/v1
   WEBSITE_REPORTING_MEMBER_ISSUER=https://www.baiyinqigong.org
   WEBSITE_REPORTING_CLIENT_ID=12cb67cf40faea81
   WEBSITE_REPORTING_ALLOW_ALL_REGIONS=true
   WEBSITE_REPORTING_MIN_LEARNERS=5
   WEBSITE_REPORTING_MEMBER_PUBLIC_KEYS_FILE=/etc/qigong-platform/website-member-keys.json
   ```
3. 重啟服務並確認健康檢查：
   ```bash
   systemctl restart qigong-platform-api
   curl -fsS https://checkin.baiyinqigong.org/health/ready
   ```

---

## 5. Step 4：WordPress 端實作（零相依 PHP 8.3 `mu-plugin`）

以下完整程式碼無需安裝任何 Composer 套件，可直接存成 `wp-content/mu-plugins/baiyin-checkin-reports.php`（或整合進官網自訂外掛）。它包含：

- 向 Authgear 申請並快取 M2M JWT（遇到 `401` 時自動清除快取重取一次）。
- 依小幫手 API 規格嚴格進行 RFC 3986 Query 正規化與 `req_hash` 計算。
- 以 PHP 8.3 原生 `libsodium` 簽發 45 秒短效、含全新 `jti` 的 `X-Baiyin-Member-Assertion`。
- 對登入會員暴露 3 支同源 WP REST API Proxy（`/wp-json/baiyin-checkin/v1/overview`、`/methods`、`/minutes-summary`）。

```php
<?php
/**
 * Plugin Name: Baiyin Check-in Website API Client (Phase A)
 * Description: Server-to-server Authgear M2M + EdDSA member assertion proxy for logged-in members.
 */
declare(strict_types=1);

if ( ! defined( 'ABSPATH' ) ) {
    exit;
}

/** Base64url encode without padding (RFC 7515). */
function baiyin_qigong_b64url( string $bytes ): string {
    return rtrim( strtr( base64_encode( $bytes ), '+/', '-_' ), '=' );
}

/** Generate RFC 4122 UUIDv4 for single-use jti. */
function baiyin_qigong_uuid_v4(): string {
    $data    = random_bytes( 16 );
    $data[6] = chr( ( ord( $data[6] ) & 0x0f ) | 0x40 );
    $data[8] = chr( ( ord( $data[8] ) & 0x3f ) | 0x80 );
    return vsprintf( '%s%s-%s-%s-%s-%s%s%s', str_split( bin2hex( $data ), 4 ) );
}

/** Load 64-byte libsodium Ed25519 secret key from an OpenSSL PKCS#8 PEM file. */
function baiyin_qigong_load_ed25519_secret( string $pemPath ): string {
    $pem = @file_get_contents( $pemPath );
    if ( $pem === false ) {
        throw new RuntimeException( 'Cannot read member assertion signing key' );
    }
    $clean = preg_replace( '/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/', '', $pem );
    $der   = base64_decode( (string) $clean, true );
    // Standard PKCS#8 Ed25519 private key DER prefix (16 bytes) + 32-byte seed = 48 bytes.
    if (
        $der === false
        || strlen( $der ) !== 48
        || ! str_starts_with( bin2hex( $der ), '302e020100300506032b657004220420' )
    ) {
        throw new RuntimeException( 'Invalid PKCS#8 Ed25519 private key format' );
    }
    $seed = substr( $der, 16, 32 );
    return sodium_crypto_sign_secretkey( sodium_crypto_sign_seed_keypair( $seed ) );
}

/**
 * Canonicalize single-valued query parameters:
 * - Sort keys by UTF-8 byte order (SORT_STRING)
 * - Percent-encode with rawurlencode() (RFC 3986; never '+' for spaces)
 */
function baiyin_qigong_canonical_query( array $params ): string {
    $filtered = [];
    foreach ( $params as $key => $val ) {
        if ( $val === null || $val === '' ) {
            continue;
        }
        $filtered[ (string) $key ] = (string) $val;
    }
    ksort( $filtered, SORT_STRING );
    $pairs = [];
    foreach ( $filtered as $key => $val ) {
        $pairs[] = rawurlencode( $key ) . '=' . rawurlencode( $val );
    }
    return implode( '&', $pairs );
}

/** Fetch and cache Authgear M2M access token (service token ONLY; never caches report data). */
function baiyin_qigong_get_m2m_token( bool $forceRefresh = false ): string {
    $cacheKey = 'baiyin_qigong_m2m_token_reports_read';
    if ( ! $forceRefresh ) {
        $cached = get_transient( $cacheKey );
        if ( is_string( $cached ) && $cached !== '' ) {
            return $cached;
        }
    }

    $secretPath   = rtrim( BAIYIN_QIGONG_PRIVATE_DIR, '/' ) . '/authgear-client-secret.txt';
    $clientSecret = @file_get_contents( $secretPath );
    if ( $clientSecret === false || trim( $clientSecret ) === '' ) {
        throw new RuntimeException( 'Missing Authgear client secret file' );
    }

    $resp = wp_remote_post( rtrim( BAIYIN_QIGONG_AUTHGEAR_ISSUER, '/' ) . '/oauth2/token', [
        'timeout' => 8,
        'headers' => [ 'Content-Type' => 'application/x-www-form-urlencoded' ],
        'body'    => [
            'grant_type'    => 'client_credentials',
            'resource'      => BAIYIN_QIGONG_API_AUDIENCE,
            'client_id'     => BAIYIN_QIGONG_AUTHGEAR_CLIENT_ID,
            'client_secret' => trim( $clientSecret ),
            'scope'         => 'reports:read',
        ],
    ] );
    if ( is_wp_error( $resp ) || wp_remote_retrieve_response_code( $resp ) !== 200 ) {
        throw new RuntimeException( 'Authgear M2M token exchange failed' );
    }

    $json  = json_decode( wp_remote_retrieve_body( $resp ), true );
    $token = is_array( $json ) ? ( $json['access_token'] ?? '' ) : '';
    $expIn = is_array( $json ) ? (int) ( $json['expires_in'] ?? 300 ) : 300;
    if ( ! is_string( $token ) || $token === '' ) {
        throw new RuntimeException( 'Invalid Authgear token response' );
    }

    // Cache until 60 seconds before expiry (minimum 30s).
    set_transient( $cacheKey, $token, max( 30, $expIn - 60 ) );
    return $token;
}

/** Build a single-use EdDSA X-Baiyin-Member-Assertion JWS bound to METHOD + PATH + QUERY + BODY. */
function baiyin_qigong_sign_member_assertion(
    string $method,
    string $endpointPath,
    string $canonicalQuery,
    string $rawBody = ''
): string {
    $bodyHash = hash( 'sha256', $rawBody );
    $reqHash  = hash( 'sha256', strtoupper( $method ) . "\n{$endpointPath}\n{$canonicalQuery}\n{$bodyHash}" );

    $now        = time();
    $headerB64  = baiyin_qigong_b64url(
        (string) json_encode(
            [ 'alg' => 'EdDSA', 'kid' => BAIYIN_QIGONG_MEMBER_KEY_ID, 'typ' => 'JWT' ],
            JSON_UNESCAPED_SLASHES
        )
    );
    // Phase A strictly forbids email / sub / privilege claims in the member assertion.
    $payloadB64 = baiyin_qigong_b64url(
        (string) json_encode(
            [
                'iss'      => rtrim( BAIYIN_QIGONG_MEMBER_ISSUER, '/' ),
                'aud'      => BAIYIN_QIGONG_API_AUDIENCE,
                'azp'      => BAIYIN_QIGONG_AUTHGEAR_CLIENT_ID,
                'iat'      => $now,
                'exp'      => $now + 45,
                'jti'      => baiyin_qigong_uuid_v4(),
                'req_hash' => $reqHash,
            ],
            JSON_UNESCAPED_SLASHES
        )
    );

    $pemPath   = rtrim( BAIYIN_QIGONG_PRIVATE_DIR, '/' ) . '/wp-member-assertion.private.pem';
    $secretKey = baiyin_qigong_load_ed25519_secret( $pemPath );
    $signature = sodium_crypto_sign_detached( "{$headerB64}.{$payloadB64}", $secretKey );

    return "{$headerB64}.{$payloadB64}." . baiyin_qigong_b64url( $signature );
}

/**
 * Call a Phase A GET reporting endpoint on qigong-platform.
 * Retries once with a fresh M2M token AND a newly signed member JWS (new jti) if 401 occurs.
 */
function baiyin_qigong_call_get_report( string $endpointPath, array $queryParams = [] ): array {
    $canonicalQuery = baiyin_qigong_canonical_query( $queryParams );
    $url            = rtrim( BAIYIN_QIGONG_API_ORIGIN, '/' )
        . $endpointPath
        . ( $canonicalQuery !== '' ? '?' . $canonicalQuery : '' );

    for ( $attempt = 0; $attempt < 2; $attempt++ ) {
        $m2mToken  = baiyin_qigong_get_m2m_token( $attempt === 1 );
        // IMPORTANT: Always sign a brand-new assertion (fresh jti) on every attempt; never replay.
        $assertion = baiyin_qigong_sign_member_assertion( 'GET', $endpointPath, $canonicalQuery );

        $resp = wp_remote_get( $url, [
            'timeout' => 10,
            'headers' => [
                'Authorization'             => 'Bearer ' . $m2mToken,
                'X-Baiyin-Member-Assertion' => $assertion,
                'Accept'                    => 'application/json',
            ],
        ] );
        if ( is_wp_error( $resp ) ) {
            return [ 'status' => 503, 'body' => [ 'error' => [ 'code' => 'service_unavailable' ] ] ];
        }

        $status = (int) wp_remote_retrieve_response_code( $resp );
        if ( $status === 401 && $attempt === 0 ) {
            delete_transient( 'baiyin_qigong_m2m_token_reports_read' );
            continue;
        }

        $decoded = json_decode( wp_remote_retrieve_body( $resp ), true );
        return [
            'status' => $status,
            'body'   => is_array( $decoded ) ? $decoded : [ 'error' => [ 'code' => 'service_unavailable' ] ],
        ];
    }

    return [ 'status' => 503, 'body' => [ 'error' => [ 'code' => 'service_unavailable' ] ] ];
}

/** Helper to return a non-cacheable WP_REST_Response. */
function baiyin_qigong_rest_response( array $result ): WP_REST_Response {
    $response = new WP_REST_Response( $result['body'], $result['status'] );
    $response->header( 'Cache-Control', 'private, no-store' );
    $response->header( 'Pragma', 'no-cache' );
    $response->header( 'X-Content-Type-Options', 'nosniff' );
    return $response;
}

/** Register protected WordPress REST proxy routes for logged-in members only. */
add_action( 'rest_api_init', static function (): void {
    $memberOnly = static fn (): bool => is_user_logged_in();

    register_rest_route( 'baiyin-checkin/v1', '/overview', [
        'methods'             => 'GET',
        'permission_callback' => $memberOnly,
        'callback'            => static function ( WP_REST_Request $req ): WP_REST_Response {
            try {
                $params = [
                    'from'   => sanitize_text_field( (string) $req->get_param( 'from' ) ),
                    'until'  => sanitize_text_field( (string) $req->get_param( 'until' ) ),
                    'region' => sanitize_text_field( (string) $req->get_param( 'region' ) ),
                ];
                return baiyin_qigong_rest_response(
                    baiyin_qigong_call_get_report( '/api/website/v1/reports/overview', $params )
                );
            } catch ( Throwable ) {
                return baiyin_qigong_rest_response( [
                    'status' => 503,
                    'body'   => [ 'error' => [ 'code' => 'service_unavailable' ] ],
                ] );
            }
        },
    ] );

    register_rest_route( 'baiyin-checkin/v1', '/methods', [
        'methods'             => 'GET',
        'permission_callback' => $memberOnly,
        'callback'            => static function ( WP_REST_Request $req ): WP_REST_Response {
            try {
                $params = [
                    'from'   => sanitize_text_field( (string) $req->get_param( 'from' ) ),
                    'until'  => sanitize_text_field( (string) $req->get_param( 'until' ) ),
                    'region' => sanitize_text_field( (string) $req->get_param( 'region' ) ),
                ];
                return baiyin_qigong_rest_response(
                    baiyin_qigong_call_get_report( '/api/website/v1/reports/methods', $params )
                );
            } catch ( Throwable ) {
                return baiyin_qigong_rest_response( [
                    'status' => 503,
                    'body'   => [ 'error' => [ 'code' => 'service_unavailable' ] ],
                ] );
            }
        },
    ] );

    register_rest_route( 'baiyin-checkin/v1', '/minutes-summary', [
        'methods'             => 'GET',
        'permission_callback' => $memberOnly,
        'callback'            => static function ( WP_REST_Request $req ): WP_REST_Response {
            try {
                $params = [
                    'region' => sanitize_text_field( (string) $req->get_param( 'region' ) ),
                ];
                return baiyin_qigong_rest_response(
                    baiyin_qigong_call_get_report( '/api/website/v1/reports/minutes-summary', $params )
                );
            } catch ( Throwable ) {
                return baiyin_qigong_rest_response( [
                    'status' => 503,
                    'body'   => [ 'error' => [ 'code' => 'service_unavailable' ] ],
                ] );
            }
        },
    ] );
} );
```

### 前端呼叫範例（在已登入的會員專區頁面中）

在 WordPress 頁面透過 `wp_localize_script` 傳入 `wp_create_nonce( 'wp_rest' )` 後，前端呼叫同源 WP REST API：

```javascript
async function loadMinutesSummary() {
  const res = await fetch('/wp-json/baiyin-checkin/v1/minutes-summary', {
    credentials: 'same-origin',
    headers: { 'X-WP-Nonce': window.baiyinCheckinConfig.restNonce }
  });
  if (!res.ok) return;
  const payload = await res.json();
  const week = payload.data.week;
  if (week.totals.status === 'suppressed') {
    // 當該範圍有效學員數為 1–4 人（未達門檻 k = 5）或觸發區域互補抑制時
    console.log('本週統計人數未達顯示門檻');
  } else {
    console.log(week.totals.learnerCount, week.totals.checkinCount, week.totals.minutes);
  }
}
```

---

## 6. Step 5：Phase A 端點規格與回應範例

所有端點皆固定使用 `Asia/Taipei` 日界線，日期格式為 `YYYY-MM-DD`，且 `[from, until)` 為**半開區間**（含 `from`、不含 `until`，跨度 1～366 天）。`region` 為選填 UUID（未帶表示查詢所有授權營運區域）。

### 6.1 `GET /api/website/v1/reports/minutes-summary`

- **WP Proxy**：`GET /wp-json/baiyin-checkin/v1/minutes-summary[?region=<UUID>]`
- **用途**：取得本週（週一～週日）與今年累積（YTD）的練功人數、打卡人次與**標準練功總分鐘數**，以及所有啟用中 leaf 功法的標準分鐘數清單（`sanwo` 為 `null`）。
- **回應範例**：
  ```json
  {
    "schemaVersion": 1,
    "requestId": "20000000-0000-4000-8000-000000000001",
    "asOf": "2026-12-08T00:30:00.000Z",
    "data": {
      "asOfDate": "2026-12-08",
      "timezone": "Asia/Taipei",
      "region": null,
      "week": {
        "start": "2026-12-07",
        "end": "2026-12-13",
        "totals": {
          "status": "available",
          "checkinCount": 86,
          "learnerCount": 52,
          "minutes": 1420
        }
      },
      "year": {
        "year": 2026,
        "totals": {
          "status": "available",
          "checkinCount": 1240,
          "learnerCount": 195,
          "minutes": 21850
        }
      },
      "methods": [
        { "code": "dayan_chu", "title": "大雁初", "standardMinutes": 11 },
        { "code": "sanwo", "title": "三窩功", "standardMinutes": null }
      ]
    },
    "nextCursor": null
  }
  ```

### 6.2 `GET /api/website/v1/reports/overview`

- **WP Proxy**：`GET /wp-json/baiyin-checkin/v1/overview?from=2026-12-01&until=2026-12-08[&region=<UUID>]`
- **用途**：取得指定區間總打卡人次、不重複學員數，以及每日趨勢 `days[]`。
- **回應範例**：
  ```json
  {
    "schemaVersion": 1,
    "requestId": "20000000-0000-4000-8000-000000000002",
    "asOf": "2026-12-08T00:30:00.000Z",
    "data": {
      "window": {
        "from": "2026-12-01",
        "until": "2026-12-08",
        "timezone": "Asia/Taipei",
        "region": null
      },
      "totals": { "status": "available", "checkinCount": 130, "learnerCount": 34 },
      "days": [
        {
          "date": "2026-12-01",
          "totals": { "status": "available", "checkinCount": 20, "learnerCount": 18 }
        },
        { "date": "2026-12-02", "totals": { "status": "suppressed" } }
      ]
    },
    "nextCursor": null
  }
  ```

### 6.3 `GET /api/website/v1/reports/methods`

- **WP Proxy**：`GET /wp-json/baiyin-checkin/v1/methods?from=2026-12-01&until=2026-12-08[&region=<UUID>]`
- **用途**：取得各練功方式於指定區間內的打卡人次與不重複學員數（單次打卡可選多個功法，分項不可相加當總量）。
- **回應範例**：
  ```json
  {
    "schemaVersion": 1,
    "requestId": "20000000-0000-4000-8000-000000000003",
    "asOf": "2026-12-08T00:30:00.000Z",
    "data": {
      "window": {
        "from": "2026-12-01",
        "until": "2026-12-08",
        "timezone": "Asia/Taipei",
        "region": null
      },
      "items": [
        {
          "code": "dayan_chu",
          "title": "大雁初",
          "totals": { "status": "available", "checkinCount": 60, "learnerCount": 28 }
        },
        { "code": "lotus", "title": "蓮花養心法", "totals": { "status": "suppressed" } }
      ]
    },
    "nextCursor": null
  }
  ```

> **小樣本與互補抑制說明（`k = 5`）**：
>
> - 當單日、單功法、週或年有效學員數為 **1～4 人**時，該筆 `totals` 會回傳 `{ "status": "suppressed" }`（不附數字）。
> - 若同維度恰有 1 筆被抑制，系統會同步抑制次小非零項目（互補抑制）；當跨多區域查詢且恰有 1 個營運區域為 1～4 人時，合計也會抑制，防止差集反推個資。0 人則直接回傳 `0`。

---

## 7. Step 6：上線前連線驗收（SSH Smoke Test）與錯誤排查

### 7.1 BigScoots SSH 命令列實測腳本

完成 Step 2～Step 4 後，可在 BigScoots SSH 用 WP-CLI 直接測試兩件事（1. 正常連線 `200`；2. 重送同一顆 JWS 必回 `401`）：

```bash
wp eval '
$res = baiyin_qigong_call_get_report("/api/website/v1/reports/minutes-summary");
echo "Normal call HTTP: " . $res["status"] . "\n";
echo json_encode($res["body"], JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT) . "\n";

// 防重放測試：故意重送同一顆 X-Baiyin-Member-Assertion
$m2m = baiyin_qigong_get_m2m_token();
$jws = baiyin_qigong_sign_member_assertion("GET", "/api/website/v1/reports/minutes-summary", "");
$url = rtrim(BAIYIN_QIGONG_API_ORIGIN, "/") . "/api/website/v1/reports/minutes-summary";
$headers = ["Authorization" => "Bearer " . $m2m, "X-Baiyin-Member-Assertion" => $jws];
$r1 = wp_remote_retrieve_response_code(wp_remote_get($url, ["headers" => $headers]));
$r2 = wp_remote_retrieve_response_code(wp_remote_get($url, ["headers" => $headers]));
echo "Replay test: first={$r1} (expect 200), second={$r2} (expect 401)\n";
'
```

### 7.2 錯誤代碼對照與常見排查

| HTTP  | `error.code`          | 常見原因與排查方式                                                                                                                                                                                                                                       |
| ----- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400` | `invalid_request`     | `from`/`until` 缺失或跨度非 1–366 天、`region` 非 UUID、帶了未知參數、重複 query key（HPP），或 query 使用 `+` 而非 `%20`（請改用 `rawurlencode`）。                                                                                                     |
| `401` | `unauthenticated`     | 缺少任一 Header、Authgear JWT 過期或 `iss`/`aud` 不符、`X-Baiyin-Member-Assertion` 的 `kid`/`alg`/`iss`/`aud`/`azp !== client_id` 不符、`exp - iat > 60`、主機時鐘偏差超過 10 秒、`req_hash` 不符、重送已使用之 `jti`，或在 Phase A JWS 誤夾帶 `email`。 |
| `403` | `forbidden`           | Authgear M2M Token 缺少 `reports:read` scope、`client_id` 不在白名單或已停用，或傳入的 `region` 不在授權營運區域範圍內。                                                                                                                                 |
| `429` | `rate_limited`        | 超過每分鐘 120 次限流，請依回應標頭 `Retry-After` 退避，且重試時**必須簽發全新 `jti`**。                                                                                                                                                                 |
| `503` | `service_unavailable` | 小幫手 API 無法連線 Authgear JWKS 或資料庫暫時異常（fail-closed）；請確認 Droplet `qigong-platform-api` 與 PostgreSQL 狀態。                                                                                                                             |

---

## 8. Step 7：金鑰輪替與緊急停用 SOP

### 8.1 Ed25519 會員簽章金鑰零停機輪替

1. 產生新金鑰對（命名新 `kid`，例如 `wp-member-2027-06`）。
2. 先在 Droplet `/etc/qigong-platform/website-member-keys.json` **同時保留舊 `kid` 與新 `kid`**，重啟 `qigong-platform-api`。
3. 將新私鑰放上 BigScoots `~/private/baiyin-qigong/` 並將 `wp-config.php` 的 `BAIYIN_QIGONG_MEMBER_KEY_ID` 改為 `wp-member-2027-06`。
4. 確認連線皆使用新 `kid` 成功後，從 Droplet 移除舊 `kid` 並重啟服務，同時刪除 BigScoots 舊私鑰檔。

### 8.2 緊急停用整合（任選一項立即生效）

- **Authgear 端**：登入 [Authgear Portal](https://portal.authgear.com/) → 官網專案 → 停用 M2M Client `12cb67cf40faea81` 或移除 `reports:read` scope。
- **打卡小幫手端**：於 `/etc/qigong-platform/api.env` 設 `WEBSITE_REPORTING_ENABLED=false` 並執行 `systemctl restart qigong-platform-api`（所有 `/api/website/v1/*` 立即下線回 `404`）。

---

## 9. 上線前安全檢查清單

- [ ] `~/private/baiyin-qigong/` 位於 `public_html` 之外，權限 `0700`／`0600`，瀏覽器無法直接存取。
- [ ] `wp-config.php` 不含任何 `client_secret` 或私鑰明文；正式環境已關閉 `WP_DEBUG_LOG`。
- [ ] BigScoots 與 Cloudflare 已將 `/wp-json/baiyin-checkin/v1/*` 與會員報表頁面設為 Bypass Cache。
- [ ] 未登入瀏覽器直接呼叫 `/wp-json/baiyin-checkin/v1/minutes-summary` 會被 WordPress 拒絕（`401`/`403`）。
- [ ] 兩位不同登入會員連續開啟同一報表頁無快取串資料，且重送同一 `X-Baiyin-Member-Assertion` 確定回 `401`。
