# External Check-in Write API — Client & Agent Integration Guide

> Target audience: 3rd-party iOS / Android / Web guided-music app backend engineers and coding agents.
> Base URL (production): `https://checkin.baiyinqigong.org`
> API prefix: `/api/website/v1`
> Schema version: `1`

This document is self-contained and describes how to authenticate, fetch active practice methods, and submit idempotent, silent check-ins on behalf of a verified learner.

**Important architecture rule:** Never embed the M2M client secret or Ed25519 member-assertion private key in an iOS, Android, or browser client. All calls to this API MUST be sent from your **backend server**.

---

## 1. Onboarding Requirements (Before First Call)

Your client MUST use a **dedicated M2M application** (existing WordPress read-only clients do NOT have `learner:self:write`).

Send the following **non-secret** metadata to the Check-in Buddy operator:

1. **Authgear M2M Client ID** (issued after your M2M app is created; keep `client_secret` only in your backend secrets manager).
2. **Member Issuer (`iss`)**: exact HTTPS URL representing your app backend (e.g. `https://music-app.baiyinqigong.org`).
3. **Key ID (`kid`)**: unique identifier for your Ed25519 signing key (e.g. `music-app-2026-12`).
4. **Ed25519 Public Key** (PEM `-----BEGIN PUBLIC KEY----- ... -----END PUBLIC KEY-----`, algorithm `EdDSA`).

The operator will enable your client with scopes:

- `reports:read` (required for `GET /api/website/v1/catalog/methods`)
- `learner:self:write` (required for `POST /api/website/v1/learners/me/checkins`)

And assign your allowed operational regions (or all operational regions).

---

## 2. Authentication (Two Tokens on Every Request)

Every request MUST include **both**:

1. `Authorization: Bearer <M2M_ACCESS_TOKEN>` (Authgear RS256 JWT)
2. `x-baiyin-member-assertion: <MEMBER_ASSERTION_JWT>` (your backend's short-lived EdDSA/Ed25519 JWT bound to the exact HTTP request)

### 2.1 M2M Access Token (`Authorization`)

Obtained from Authgear OAuth2 client-credentials flow (cache until near `exp` to avoid HTTP `429` rate limiting).

Required claims:

- `iss`: `https://garden-c63pyd.authgear.cloud` (or operator-configured issuer)
- `aud`: `https://checkin.baiyinqigong.org`
- `client_id`: your registered Client ID
- `scope`: space-delimited scopes containing the endpoint's required scope

### 2.2 Member Assertion JWT (`x-baiyin-member-assertion`)

Short-lived JWT signed by your backend with **Ed25519 (`alg: "EdDSA"`)**.

**Header:**

```json
{
  "alg": "EdDSA",
  "kid": "<YOUR_REGISTERED_KID>",
  "typ": "JWT"
}
```

**Claims for `GET /api/website/v1/catalog/methods`:**

```json
{
  "iss": "<YOUR_MEMBER_ISSUER>",
  "aud": "https://checkin.baiyinqigong.org",
  "azp": "<YOUR_CLIENT_ID>",
  "iat": 1796600000,
  "exp": 1796600045,
  "jti": "<UNIQUE_UUID_V4>",
  "req_hash": "<HEX_SHA256_REQUEST_HASH>"
}
```

**Claims for `POST /api/website/v1/learners/me/checkins` (includes learner email):**

```json
{
  "iss": "<YOUR_MEMBER_ISSUER>",
  "aud": "https://checkin.baiyinqigong.org",
  "azp": "<YOUR_CLIENT_ID>",
  "iat": 1796600000,
  "exp": 1796600045,
  "jti": "<UNIQUE_UUID_V4>",
  "req_hash": "<HEX_SHA256_REQUEST_HASH>",
  "email": "learner@example.com",
  "email_verified": true
}
```

Rules:

- `exp - iat` must be short-lived (recommended: **45 seconds**; max enforced server-side).
- `jti` MUST be globally unique per request (server rejects replays).
- `email_verified` MUST be boolean `true` for `POST /learners/me/checkins`.
- Learner matching is **exact email match (case-insensitive, trimmed)** against approved onboarding applications (`status = 'approved'`).

### 2.3 Exact `req_hash` Computation

Compute lowercase hex SHA-256 over the exact bytes you send on the wire:

```text
body_hash = sha256_hex(raw_body_bytes)          # for GET, raw_body_bytes = empty bytes (b"")
canonical = METHOD_UPPER + "\n" + PATH + "\n" + CANONICAL_QUERY + "\n" + body_hash
req_hash  = sha256_hex(utf8(canonical))
```

Notes:

- Both endpoints below reject query parameters, so `CANONICAL_QUERY` is `""` (empty string).
- Serialize the JSON body **once** into `raw_body_bytes`, compute `req_hash` from those exact bytes, and send those exact bytes as the HTTP request body. Do NOT re-serialize after hashing.

Reference Node.js snippet:

```ts
import { createHash, randomUUID, sign, type KeyObject } from 'node:crypto';

const b64url = (v: Buffer | string) =>
  (typeof v === 'string' ? Buffer.from(v, 'utf8') : v).toString('base64url');

export function computeRequestHash(
  method: string,
  path: string,
  canonicalQuery: string,
  rawBodyBytes: Uint8Array = Buffer.alloc(0)
): string {
  const bodyHash = createHash('sha256').update(rawBodyBytes).digest('hex');
  const canonical = `${method.toUpperCase()}\n${path}\n${canonicalQuery}\n${bodyHash}`;
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function signMemberAssertion(params: {
  privateKey: KeyObject;
  kid: string;
  memberIssuer: string;
  clientId: string;
  audience: string;
  method: 'GET' | 'POST';
  path: string;
  rawBodyBytes?: Uint8Array;
  email?: string;
}): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'EdDSA', kid: params.kid, typ: 'JWT' };
  const claims: Record<string, unknown> = {
    iss: params.memberIssuer,
    aud: params.audience,
    azp: params.clientId,
    iat: nowSec,
    exp: nowSec + 45,
    jti: randomUUID(),
    req_hash: computeRequestHash(params.method, params.path, '', params.rawBodyBytes)
  };
  if (params.email) {
    claims.email = params.email;
    claims.email_verified = true;
  }
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = sign(null, Buffer.from(input, 'ascii'), params.privateKey);
  return `${input}.${b64url(sig)}`;
}
```

---

## 3. Endpoints

### 3.1 List Active Practice Methods

Use this endpoint to populate and cache valid `methodCodes` (recommended cache TTL: 1–24 hours).

- **Method & Path:** `GET /api/website/v1/catalog/methods`
- **Required scope:** `reports:read`
- **Query params:** None allowed (any query param returns `400`).
- **Headers:**
  - `Authorization: Bearer <M2M_ACCESS_TOKEN>`
  - `x-baiyin-member-assertion: <MEMBER_ASSERTION_JWT>` (no `email` claim needed)

**Success Response (`200 OK`):**

```json
{
  "schemaVersion": 1,
  "requestId": "9a1c3f1e-1234-4abc-9def-0123456789ab",
  "asOf": "2026-12-25T14:00:00.000Z",
  "data": {
    "methods": [
      {
        "code": "dayan_chu",
        "nameZhTw": "大雁初級",
        "nameEn": "Dayan Beginning",
        "standardMinutes": 11
      }
    ]
  },
  "nextCursor": null
}
```

`data.methods` contains only active leaf practice methods that are accepted by `POST /api/website/v1/learners/me/checkins`. `standardMinutes` may be `null`.

---

### 3.2 Record External Check-in (Today-Only, Idempotent, Silent)

- **Method & Path:** `POST /api/website/v1/learners/me/checkins`
- **Required scope:** `learner:self:write`
- **Query params:** None allowed (any query param returns `400`).
- **Max request body size:** `16 KiB`
- **Headers:**
  - `Content-Type: application/json`
  - `Authorization: Bearer <M2M_ACCESS_TOKEN>`
  - `x-baiyin-member-assertion: <MEMBER_ASSERTION_JWT>` (MUST include `email` and `email_verified: true`)
  - `Idempotency-Key: <KEY>` — **REQUIRED**. Must match `^[A-Za-z0-9._:-]{8,128}$`. Must be single-valued (no duplicate headers).

**Request Body Schema (strict — unknown keys return `400`):**

```json
{
  "practiceDate": "2026-12-25",
  "methodCodes": ["dayan_chu"],
  "completedAt": "2026-12-25T21:30:00+08:00",
  "durationSeconds": 660,
  "sourceApp": "baiyin-ios"
}
```

| Field             | Type                          | Required | Constraints / Behavior                                                                                                                              |
| ----------------- | ----------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `methodCodes`     | `string[]`                    | Yes      | 1–20 items, each active leaf code from `/catalog/methods` matching `^[a-z0-9][a-z0-9_-]*$`. Deduplicated server-side.                               |
| `practiceDate`    | `string` (`YYYY-MM-DD`)       | No       | Defaults to learner's local `practice_timezone` today. If provided, MUST equal learner's `practice_timezone` today; past/future dates return `400`. |
| `completedAt`     | `string` (ISO-8601 w/ offset) | No       | Optional metadata recorded on the event log.                                                                                                        |
| `durationSeconds` | `integer`                     | No       | Optional metadata, `1..14400`. Server trusts the client's completion decision (no minimum duration ratio check).                                    |
| `sourceApp`       | `string`                      | No       | Optional identifier matching `^[a-z0-9][a-z0-9._-]{0,63}$` (e.g. `baiyin-ios`, `baiyin-android`, `baiyin-web`).                                     |

**Behavior guarantees:**

- **Today-only:** Always records `entryKind = "regular"` for the learner's local today (`practice_timezone`, fallback `Asia/Taipei`).
- **Merge, never overwrite:** If the learner already checked in today via LINE / Telegram / WhatsApp / another session, new methods are merged into today's check-in (`ON CONFLICT DO NOTHING`). Existing methods are untouched. `checkin.methodsAdded` lists only methods newly added by this call; `checkin.methods` lists all methods recorded for today.
- **Silent write:** Does **NOT** send LINE / Telegram / WhatsApp receipt messages. Your app should display the result directly using `checkin`, `streaks`, and `unlockedBadges`.
- **Per-learner idempotency:** Uniqueness is scoped to `(client_id, person_id, idempotency_key)`.
  - Replaying the **same** `Idempotency-Key` with the **same** payload hash returns `200` with `data.replayed: true` and the original snapshot (no duplicate writes or duplicate badge unlocks).
  - Reusing the **same** `Idempotency-Key` with a **different** payload returns `409`.
  - Generate a fresh unique `Idempotency-Key` per completed guided-music playback session, and reuse that exact key on network retries.

**Success Response (`200 OK`, `data.recorded === true`):**

```json
{
  "schemaVersion": 1,
  "requestId": "9a1c3f1e-1234-4abc-9def-0123456789ab",
  "asOf": "2026-12-25T14:00:00.000Z",
  "data": {
    "recorded": true,
    "matchStatus": "matched",
    "replayed": false,
    "checkin": {
      "id": "11111111-1111-4111-8111-111111111111",
      "practiceDate": "2026-12-25",
      "entryKind": "regular",
      "timezone": "Asia/Taipei",
      "methodsAdded": ["dayan_chu"],
      "methods": [{ "code": "dayan_chu", "title": "大雁初級" }]
    },
    "streaks": {
      "currentDays": 3,
      "totalDays": 12
    },
    "unlockedBadges": [{ "code": "streak_3", "title": "連打 3 天" }]
  },
  "nextCursor": null
}
```

**Non-recorded Domain Responses (`data.recorded === false`):**

| HTTP  | `data.matchStatus` | Meaning                                                                     | Recommended Client Action                                                        |
| ----- | ------------------ | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `404` | `unmatched`        | No active approved learner with that email (or no active platform identity) | Prompt user to register/verify email in Check-in Buddy first. Do NOT auto-retry. |
| `409` | `ambiguous`        | Multiple approved learner records matched that email                        | Show support message. Do NOT auto-retry.                                         |
| `403` | `out_of_region`    | Learner's primary region is outside this client's allowed regions           | Do NOT auto-retry; contact operator if region should be enabled.                 |

---

## 4. Error Status & Retry Matrix

| HTTP Status | Typical Cause                                                                                                                                   | Should Retry?                                              |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `400`       | Missing/invalid `Idempotency-Key`, invalid JSON, unknown field, invalid `methodCodes`, `practiceDate` not learner's today, query params present | **No** (fix request)                                       |
| `401`       | Missing/expired/invalid M2M token or member assertion, bad `req_hash`, replayed `jti`, `email_verified !== true`                                | **Only once** after refreshing token / minting fresh `jti` |
| `403`       | Missing `learner:self:write` / `reports:read` scope, or `out_of_region`                                                                         | **No**                                                     |
| `404`       | `unmatched` learner email                                                                                                                       | **No**                                                     |
| `409`       | `ambiguous` learner email, or same `Idempotency-Key` reused with a different request body                                                       | **No** (use new key only for a new session)                |
| `429`       | Rate limit exceeded (check `Retry-After` header)                                                                                                | **Yes**, exponential backoff, **same** `Idempotency-Key`   |
| `503`       | Temporary DB/service unavailability                                                                                                             | **Yes**, exponential backoff, **same** `Idempotency-Key`   |

---

## 5. Agent Implementation Checklist

1. Store `client_id`, `client_secret`, and Ed25519 private key in backend secrets only (never in mobile/web bundles or logs).
2. Cache the Authgear M2M access token in memory/Redis and refresh ~60s before `exp`.
3. On startup (and periodically), call `GET /api/website/v1/catalog/methods` and map your guided-music tracks to exact `code` values.
4. When a playback session completes, generate one persistent `Idempotency-Key` (e.g. `music-<session_uuid>`).
5. Serialize the JSON payload **once** into bytes, compute `req_hash` from those exact bytes, mint a fresh 45-second member assertion JWT with a fresh `jti`, and POST the exact same bytes.
6. On `429` / `503` / network timeout, retry with the **same** `Idempotency-Key` and **same** JSON payload, while minting a **new** member assertion `jti` and `iat`/`exp` for each HTTP attempt.
7. Handle `data.recorded === true` (including `replayed: true`) as success; show `streaks` and `unlockedBadges` in your app UI.
8. Never log `Authorization`, `x-baiyin-member-assertion`, or raw learner emails in plaintext application logs.
