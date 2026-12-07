# 白雁官網 WordPress（BigScoots / PHP 8.3）串接打卡報表 API Phase A 指南

本文件對應 [website-reporting-access-design.md](../architecture/website-reporting-access-design.md)（方案一：獨立 Authgear M2M ＋ 會員單次 JWS）與 Phase A 端點：

- `GET /api/website/v1/reports/overview`
- `GET /api/website/v1/reports/methods`
- `GET /api/website/v1/reports/minutes-summary`

---

## 1. 金鑰產生與擺放位置（公私分離）

請為**測試環境**與**正式環境**分別產生獨立的 Ed25519 金鑰對（不要共用）：

```bash
umask 077
openssl genpkey -algorithm ED25519 -out wp-member-assertion.private.pem
openssl pkey -in wp-member-assertion.private.pem -pubout -out wp-member-assertion.public.pem
```

### A. BigScoots（WordPress 主機端）

- **私鑰**與 **Authgear `client_secret`** 必須放在 **`public_html` 之外的私有目錄**（例如 `~/private/baiyin-qigong/`），權限設 `0700`（目錄）與 `0600`（檔案），禁止放入 `wp-content/`、Git、或 WordPress 資料庫 `wp_options`：
  - `~/private/baiyin-qigong/wp-member-assertion.private.pem`
  - `~/private/baiyin-qigong/authgear-client-secret.txt`
- **不要**把私鑰或 `client_secret` 寫入 `WP_DEBUG_LOG`，並確認 BigScoots / Cloudflare 頁面快取規則已排除所有會員報表頁面與 WP REST/AJAX 端點（回應標頭須帶 `Cache-Control: private, no-store`）。

### B. `qigong-platform`（Droplet 端 `/etc/qigong-platform/`）

1. 建立公鑰註冊檔 `/etc/qigong-platform/website-member-keys.json`（權限 `0640`，`root:qigong-api`）：
   ```json
   [
     {
       "kid": "wp-member-2026-12",
       "alg": "EdDSA",
       "publicKeyPem": "-----BEGIN PUBLIC KEY-----\n...貼上 wp-member-assertion.public.pem 內容...\n-----END PUBLIC KEY-----\n"
     }
   ]
   ```
2. 在 `/etc/qigong-platform/api.env` 加入（依實際環境調整）：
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

---

## 2. WordPress PHP 8.3 零相依串接範例（EdDSA / libsodium）

PHP 8.3 原生內建 `libsodium`，不需安裝 Composer 套件即可產出符合 `website-reporting-auth.ts` 規格的單次 `X-Baiyin-Member-Assertion` JWS：

```php
<?php
declare(strict_types=1);

function baiyin_b64url(string $bytes): string {
    return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
}

function baiyin_uuid_v4(): string {
    $data = random_bytes(16);
    $data[6] = chr((ord($data[6]) & 0x0f) | 0x40);
    $data[8] = chr((ord($data[8]) & 0x3f) | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
}

function baiyin_load_ed25519_secret_from_pem(string $pemPath): string {
    $pem = file_get_contents($pemPath);
    if ($pem === false) {
        throw new RuntimeException('Cannot read member signing key');
    }
    $clean = preg_replace('/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/', '', $pem);
    $der = base64_decode((string) $clean, true);
    // Standard PKCS#8 Ed25519 private key DER prefix (16 bytes) + 32-byte seed = 48 bytes.
    if ($der === false || strlen($der) !== 48 || !str_starts_with(bin2hex($der), '302e020100300506032b657004220420')) {
        throw new RuntimeException('Invalid PKCS#8 Ed25519 private key');
    }
    $seed = substr($der, 16, 32);
    return sodium_crypto_sign_secretkey(sodium_crypto_sign_seed_keypair($seed));
}

function baiyin_canonical_query(array $params): string {
    ksort($params, SORT_STRING);
    $pairs = [];
    foreach ($params as $key => $val) {
        $pairs[] = rawurlencode((string) $key) . '=' . rawurlencode((string) $val);
    }
    return implode('&', $pairs);
}

function baiyin_get_authgear_m2m_token(string $issuer, string $audience, string $clientId, string $secretPath): string {
    $cacheKey = 'baiyin_qigong_m2m_reports_read';
    $cached = get_transient($cacheKey);
    if (is_string($cached) && $cached !== '') {
        return $cached;
    }
    $clientSecret = trim((string) file_get_contents($secretPath));
    $resp = wp_remote_post(rtrim($issuer, '/') . '/oauth2/token', [
        'timeout' => 8,
        'headers' => ['Content-Type' => 'application/x-www-form-urlencoded'],
        'body' => [
            'grant_type'    => 'client_credentials',
            'resource'      => $audience,
            'client_id'     => $clientId,
            'client_secret' => $clientSecret,
            'scope'         => 'reports:read',
        ],
    ]);
    if (is_wp_error($resp) || wp_remote_retrieve_response_code($resp) !== 200) {
        throw new RuntimeException('Authgear M2M token request failed');
    }
    $json = json_decode(wp_remote_retrieve_body($resp), true);
    $token = $json['access_token'] ?? '';
    $ttl = max(30, ((int) ($json['expires_in'] ?? 300)) - 60);
    if (!is_string($token) || $token === '') {
        throw new RuntimeException('Missing access_token from Authgear');
    }
    set_transient($cacheKey, $token, $ttl);
    return $token;
}

/**
 * 僅供已登入的白雁官網會員後端端點呼叫（呼叫前必先驗證 is_user_logged_in() 與 WP Nonce）。
 * 注意：禁止將會員報表回應寫入跨請求持久快取或 CDN 快取。
 */
function baiyin_fetch_checkin_report(string $endpointPath, array $queryParams): array {
    if (!is_user_logged_in()) {
        throw new RuntimeException('Member authentication required');
    }

    $apiOrigin   = 'https://checkin.baiyinqigong.org';
    $audience    = 'https://checkin.baiyinqigong.org/api/website/v1';
    $issuer      = 'https://garden-c63pyd.authgear.cloud';
    $memberIss   = 'https://www.baiyinqigong.org';
    $clientId    = '12cb67cf40faea81';
    $kid         = 'wp-member-2026-12';
    $privateDir  = dirname(ABSPATH) . '/private/baiyin-qigong';

    $m2mToken = baiyin_get_authgear_m2m_token(
        $issuer,
        $audience,
        $clientId,
        $privateDir . '/authgear-client-secret.txt'
    );

    $canonicalQuery = baiyin_canonical_query($queryParams);
    $emptyBodyHash  = hash('sha256', '');
    $reqHash        = hash('sha256', "GET\n{$endpointPath}\n{$canonicalQuery}\n{$emptyBodyHash}");

    $now = time();
    $headerB64  = baiyin_b64url(json_encode(['alg' => 'EdDSA', 'kid' => $kid, 'typ' => 'JWT'], JSON_UNESCAPED_SLASHES));
    $payloadB64 = baiyin_b64url(json_encode([
        'iss'      => $memberIss,
        'aud'      => $audience,
        'azp'      => $clientId,
        'iat'      => $now,
        'exp'      => $now + 45,
        'jti'      => baiyin_uuid_v4(),
        'req_hash' => $reqHash,
    ], JSON_UNESCAPED_SLASHES));

    $secretKey = baiyin_load_ed25519_secret_from_pem($privateDir . '/wp-member-assertion.private.pem');
    $signature = sodium_crypto_sign_detached("{$headerB64}.{$payloadB64}", $secretKey);
    $memberJws = "{$headerB64}.{$payloadB64}." . baiyin_b64url($signature);

    $url = $apiOrigin . $endpointPath . ($canonicalQuery !== '' ? '?' . $canonicalQuery : '');
    $resp = wp_remote_get($url, [
        'timeout' => 10,
        'headers' => [
            'Authorization'             => 'Bearer ' . $m2mToken,
            'X-Baiyin-Member-Assertion' => $memberJws,
            'Accept'                    => 'application/json',
        ],
    ]);
    if (is_wp_error($resp)) {
        throw new RuntimeException('Reporting API unreachable');
    }
    return [
        'status' => wp_remote_retrieve_response_code($resp),
        'body'   => json_decode(wp_remote_retrieve_body($resp), true),
    ];
}
```

---

## 3. 安全檢查清單

- [ ] 私鑰與 `authgear-client-secret.txt` 位於 `public_html` 之外，瀏覽器直接存取回 404/403。
- [ ] WP 端點在呼叫 `baiyin_fetch_checkin_report()` 前強制檢查 `is_user_logged_in()` 與 Nonce，回應瀏覽器時送出 `nocache_headers()`（`Cache-Control: private, no-store`）。
- [ ] 重試 API 請求時一律重新呼叫簽章流程（產生新 `jti`），絕不重送舊的 `X-Baiyin-Member-Assertion`。
- [ ] 關閉線上 `WP_DEBUG_LOG`，確認所有代理／錯誤日誌皆不記錄 `Authorization` 與 `X-Baiyin-Member-Assertion`。
