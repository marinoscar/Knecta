# API Reference

## Base URL

- **Development**: http://localhost:8319/api
- **Production**: https://yourdomain.com/api

## Authentication

All endpoints require a Bearer token unless explicitly marked as **Public**: a web session access token (JWT) or a [personal access token](#personal-access-tokens). A few endpoints accept only the web session. The MCP endpoint accepts only its own OAuth access tokens.

**Authorization Header:**
```
Authorization: Bearer <access_token>
```

Access tokens are short-lived (15 minutes by default). Use the refresh token flow to obtain new access tokens.

For scripts, CLIs and CI, use a **Personal Access Token** (see [Personal Access Tokens](#personal-access-tokens)) in the same header:

```
Authorization: Bearer pat_<64 hex chars>
```

## Response Format

The API reference at `/api/docs` gives the success schema of every operation.

### Success Response

```json
{
  "data": <response_data>,
  "meta": {
    "timestamp": "2024-01-01T00:00:00.000Z"
  }
}
```

Some routes answer `{ "data": ... }` alone, without `meta`. An answer with no result (such as aborting an upload) is `meta` alone, and a `204` has no body. Downloads and the OAuth endpoints have no envelope.

### Error Response

```json
{
  "statusCode": 409,
  "code": "CONFLICT",
  "message": "Human readable error message",
  "timestamp": "2024-01-01T00:00:00.000Z",
  "path": "/api/...",
  "details": {}
}
```

`code` is derived from the status (`BAD_REQUEST`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, ...; `ERROR` for a status without one) unless the route sets its own (see [Error Codes](#error-codes)). `details` is present only when the error has some.

An unexpected error answers 500 `INTERNAL_ERROR` with the fixed message `An unexpected error occurred`, never the text of the error. Outside production `details` holds the stack.

Request limits are counted over all API processes. When they cannot be checked (the database cannot be reached), a route with a limit, sign-in and `private_key_jwt` client authentication answer 503 `LIMITS_UNAVAILABLE` and do nothing ([security](SECURITY-ARCHITECTURE.md#request-limits-unknown-email-locks-and-one-time-proofs)).

A request whose path, query or body fails schema validation answers 400 `BAD_REQUEST` and names each field:

```json
{
  "statusCode": 400,
  "code": "BAD_REQUEST",
  "message": "Validation failed: name: Required; items.0.port: Expected number, received string",
  "details": {
    "fields": [
      { "path": "name", "message": "Required", "code": "invalid_type" },
      { "path": "items.0.port", "message": "Expected number, received string", "code": "invalid_type" }
    ]
  },
  "timestamp": "2024-01-01T00:00:00.000Z",
  "path": "/api/..."
}
```

- `details.fields` holds at most 20 problems; `details.truncated: true` says there are more. `message` names the first three, then `and N more`.
- `path` is the field in the request, an array position as a number; it is empty when the problem is the whole body. `code` is the kind of problem (`invalid_type`, `too_small`, `invalid_enum_value`, `unrecognized_keys`, `invalid_uuid`, `custom`, ...).
- The value received is never repeated in `details` or `message`. Neither is written to a log: the log line says `Validation failed` only.
- An id in the path that is not a UUID is named too: `Validation failed: id: uuid is expected`, with the code `invalid_uuid`.
- A route with its own code for an invalid body (such as `VALIDATION_ERROR` or `INVALID_BENCHMARK`) has its own `details`.

`POST /oauth/token`, `/oauth/revoke` and `/oauth/register` answer errors as `{ "error", "error_description" }`, as the OAuth standards ask. So does the 400 of [`POST /auth/device/token`](#post-authdevicetoken), unless the body does not validate. The MCP endpoint answers in the JSON-RPC format.

## Pagination

Endpoints returning lists support pagination with the following query parameters:

| Parameter | Type | Default | Max | Description |
|-----------|------|---------|-----|-------------|
| `page` | number | 1 | - | Page number (1-indexed) |
| `pageSize` | number | 20 | 100 | Items per page |

A route can have its own default and maximum, given in its section.

**Paginated Response Format:**
```json
{
  "data": {
    "items": [...],
    "total": 150,
    "page": 1,
    "pageSize": 20,
    "totalPages": 8
  },
  "meta": {
    "timestamp": "2024-01-01T00:00:00.000Z"
  }
}
```

Every route with a `page` parameter answers these five fields in `data`. A route can add its own fields next to them. `totalPages` is 0 for an empty list. The storage and device session routes send no `meta` beside `data`.

**Deprecated fields.** Some routes had other names before. They still send them, with the same values, so older clients keep working. New clients read the five fields.

| Route | Deprecated | Use |
|-------|------------|-----|
| `GET /storage/objects` | `meta` (`page`, `pageSize`, `totalItems`, `totalPages`) inside `data` | `page`, `pageSize`, `total`, `totalPages` |
| `GET /auth/device/sessions` | `sessions`, `limit`, and the query parameter `limit` | `items`, `pageSize` |
| `GET /semantic-models/runs` | `runs` | `items` |

---

## Endpoints

### Authentication

#### GET /auth/providers
**Public endpoint** - List the sign-in methods that are switched on. Also reachable during a forced password change.

**Response:**
```json
{
  "data": {
    "providers": [
      {
        "name": "google",
        "enabled": true
      }
    ],
    "password": { "enabled": true }
  }
}
```

- `providers` lists Google and Microsoft only when both their client id and secret are set. The array keeps its shape so an older web client still works.
- `password.enabled` is the effective state: the `auth.password.enabled` setting is on, or no single sign-on provider is configured.
- A provider that is off also answers 404 on `GET /auth/google`, `GET /auth/microsoft` and their callbacks.

---

#### GET /auth/google
**Public endpoint** - Initiate Google OAuth flow. Redirects to Google consent screen.

**Response:** HTTP 302 redirect to Google

---

#### GET /auth/google/callback
**Public endpoint** - OAuth callback handler (called by Google).

**Query Parameters:**
- `code` (string) - Authorization code from Google
- `error` (string) - Sent by Google instead of `code` when the sign-in did not go ahead
- `state` (string, required) - Must match the state cookie set by `GET /auth/google` in the same browser (HttpOnly, 10 minutes, single use). A callback without it is refused (`sign_in_expired` below).

**Response:** HTTP 302 to `<APP_URL>/auth/callback`, signed in or refused
- Signed in: `#token=<accessToken>&expiresIn=<seconds>` in the fragment, no query, and sets the HttpOnly refresh token cookie. A browser never sends a fragment to a server, so the token reaches no access log.

**Refused (302 to `<APP_URL>/auth/callback?error=<code>`, no session, no refresh cookie):**

| `error` | When |
|---|---|
| `sign_in_cancelled` | Google answered `access_denied`: the person cancelled or declined |
| `sign_in_expired` | The state cookie is missing, expired, already used, or not the one of this callback |
| `authentication_failed` | Anything else: another error from Google, the code exchange failed, no email in the profile |

These codes are fixed: text from Google or the query is never copied into the address or the log. Google's `error` is read before the `state`: an answer with an error is reported by that error, whatever its `state`. A refusal after that, when the account is looked up (email not on the allowlist, account disabled), has a sentence in `error` instead of a code.

**404** while Google sign-in is not configured.

---

#### GET /auth/microsoft
**Public endpoint** - Initiate Microsoft Azure AD OAuth flow. Redirects to Microsoft consent screen.

**Response:** HTTP 302 redirect to Microsoft

---

#### GET /auth/microsoft/callback
**Public endpoint** - OAuth callback handler (called by Microsoft Azure AD).

**Query Parameters:**
- `code` (string) - Authorization code from Microsoft
- `error` (string) - Sent by Microsoft instead of `code` when the sign-in did not go ahead
- `state` (string, required) - Must match the state cookie set by `GET /auth/microsoft` in the same browser (HttpOnly, 10 minutes, single use). A callback without it is refused (`sign_in_expired` below). The ID token is also checked (nonce, issuer, object id, and, for a multi-tenant setting, a verified email).

**Response:** HTTP 302 to `<APP_URL>/auth/callback`, signed in or refused
- Signed in: `#token=<accessToken>&expiresIn=<seconds>` in the fragment, no query, and sets the HttpOnly refresh token cookie. A browser never sends a fragment to a server, so the token reaches no access log.

**Refused (302 to `<APP_URL>/auth/callback?error=<code>`, no session, no refresh cookie):**

| `error` | When |
|---|---|
| `sign_in_cancelled` | Microsoft answered `access_denied`: the person cancelled or declined |
| `sign_in_expired` | The state cookie is missing, expired, already used, or not the one of this callback |
| `authentication_failed` | Anything else: another error from Microsoft, the code exchange failed, the ID token or the email was not accepted |

These codes are fixed: text from Microsoft or the query is never copied into the address or the log. Here the `state` is checked first: an answer with an error but without the right `state` is `sign_in_expired`. A refusal after that, when the account is looked up (email not on the allowlist, account disabled), has a sentence in `error` instead of a code.

**404** while Microsoft sign-in is not configured.

---

#### POST /auth/login
**Public endpoint** - Sign in with email and password (epic #381). Answers **404** while password sign-in is off.

**Request:**
```json
{ "email": "maria.gonzalez@example.com", "password": "velvet-orbit-lantern-4471" }
```
The email is trimmed and compared case-insensitively. `password` is 1-1024 characters (a stored password is at most 128).

**Response (200):** the same session as single sign-on. Sets the `refresh_token` HttpOnly cookie (path `/api/auth`, `SameSite=Lax`, `Secure` in production, 14 days) and returns:
```json
{
  "data": {
    "accessToken": "jwt",
    "expiresIn": 900,
    "passwordChangeRequired": false
  }
}
```
When `passwordChangeRequired` is `true` (a temporary password set by an administrator or by `INITIAL_ADMIN_AUTH=password`), the access token carries the claim `pcr: true` and the user must choose a new password before anything else.

**Error Cases:**
- 400 - Body is not valid
- 401 `INVALID_CREDENTIALS` "The email or password is not correct." - the same status and body for an unknown email, a wrong password, a disabled user, an email not on the allowlist and a user without a password
- 423 `ACCOUNT_LOCKED` "Too many attempts. Try again later, or ask an administrator." with `details.retryAfterSeconds` - after `auth.password.lockoutThreshold` failures in a row (default 5), for `lockoutMinutes` (default 15). Unknown emails lock the same way
- 429 `TOO_MANY_REQUESTS` with a `Retry-After` header - more than 10 attempts per minute from one client address
- 404 - Password sign-in is off

Audit: `auth.password_login_succeeded`, `auth.password_login_failed` (`meta.reason`), `auth.password_locked` (ids and codes only). Security details: `docs/SECURITY-ARCHITECTURE.md`, "Password sign-in".

---

#### GET /auth/me
**Requires Authentication** - Get current user profile. Answers during a forced password change.

**Response:**
```json
{
  "id": "uuid",
  "email": "user@example.com",
  "displayName": "John Doe",
  "profileImageUrl": "https://...",
  "isActive": true,
  "timeZone": "America/Mexico_City",
  "roles": [
    {
      "id": "uuid",
      "name": "admin",
      "description": "Administrator with full access"
    }
  ],
  "permissions": ["users:read", "users:write", "system_settings:read", ...],
  "signInMethods": [
    { "provider": "google", "email": "user@example.com", "linkedAt": "2026-11-01T00:00:00.000Z" },
    { "provider": "local", "email": "user@example.com", "linkedAt": "2026-12-21T10:00:00.000Z" }
  ],
  "password": { "set": true, "changedAt": "2026-12-21T10:00:00.000Z", "mustChange": false },
  "activeSessions": 2,
  "passwordChangeRequired": false,
  "isSuperAdmin": false
}
```

- `timeZone`: the time zone saved in the user's settings (an IANA id or `UTC`), or `null` when none is saved or the stored value is not a zone.
- `signInMethods`: the linked identities; `local` is email and password.
- `password`: status only, never the password or a hash. `set: false`, `changedAt: null` for a user without one.
- `activeSessions`: refresh tokens neither revoked nor expired.
- `passwordChangeRequired`: the session's token carries `pcr: true` or the password is marked "must change".

---

#### POST /auth/password/change
**Requires Authentication (web session)** - Change or set your own password. 404 while password sign-in is off.

**Request:**
```json
{ "currentPassword": "the-current-one", "newPassword": "a-new-long-password" }
```

`currentPassword` may be left out only when the user has no password yet (a single sign-on user setting a first one) or the password is marked "must change" (the forced-change page sends `{ newPassword }` only), and in both cases only when the session signed in less than 10 minutes ago (the token's `auth_time`).

**Response:** HTTP 204 No Content
- Stores the new password, clears "must change" and any lock
- Revokes every other session (refresh token) of the user and keeps the one in this request's `refresh_token` cookie
- After a forced change, call `POST /auth/refresh` to get a token without `pcr`

**Error Cases:**
- 400 `PASSWORD_POLICY` with `details.failures` (`too_short`, `too_long`, `common`, `same_as_email`, `same_as_current`) and `details.minLength`
- 401 `INVALID_CURRENT_PASSWORD` - wrong or missing current password; a wrong one counts toward the sign-in lockout
- 401 `REAUTH_REQUIRED` - no current password and the session signed in more than 10 minutes ago: sign in again
- 403 `WEB_SESSION_REQUIRED` - called with a personal access token
- 404 - Password sign-in is off
- 423 `ACCOUNT_LOCKED` with `details.retryAfterSeconds`

Audit: `auth.password_changed` (had a password) or `auth.password_set` (first password), `meta.forced` and `meta.revokedSessions`; `auth.password_change_failed` and `auth.password_locked` on wrong current passwords. Never the password or a hash.

#### Forced password change
While the access token carries `pcr: true` (the password is marked "must change"; set at password and single sign-on sign-in and kept by refresh), the session reaches only `GET /auth/me`, `POST /auth/logout`, `POST /auth/refresh`, `POST /auth/password/change` and `GET /auth/providers`. Every other route answers 403:
```json
{ "code": "PASSWORD_CHANGE_REQUIRED", "message": "Choose a new password before doing anything else." }
```
A personal access token of such a user is refused with the same 403 on every route.

---

#### POST /auth/refresh
**Public endpoint** - Refresh access token using refresh token cookie.

**Request:** No body required (uses HttpOnly cookie)

**Response:**
```json
{
  "accessToken": "new_jwt_access_token",
  "expiresIn": 900
}
```

Sets new refresh token in HttpOnly cookie (token rotation).

**Error Cases:**
- 401 Unauthorized - Missing or invalid refresh token
- 403 Forbidden - User is disabled

---

#### POST /auth/logout
**Requires Authentication** - Logout and revoke refresh token.

**Request:** No body required

**Response:** HTTP 204 No Content
- Clears refresh token cookie
- Revokes refresh token in database

---

#### POST /auth/logout-all
**Requires Authentication** - Logout from all devices and revoke all refresh tokens.

**Request:** No body required

**Response:** HTTP 204 No Content
- Clears refresh token cookie
- Revokes ALL refresh tokens for the current user across all devices

**Use Case:** Security feature to force re-authentication on all sessions (e.g., after password change or suspected compromise).

---

#### POST /auth/logout-others
**Requires Authentication (web session)** - "Sign out everywhere else".

**Request:** No body required (uses the `refresh_token` cookie to know this session)

**Response:** HTTP 204 No Content
- Revokes every refresh token of the current user except this request's
- Audit `auth.sessions_revoked` with `meta.count`

**Error Cases:**
- 401 `NO_REFRESH_TOKEN` - no refresh cookie (nothing is revoked)
- 403 `WEB_SESSION_REQUIRED` - called with a personal access token
- 403 `PASSWORD_CHANGE_REQUIRED` - during a forced password change

---

### Personal Access Tokens

Long-lived bearer tokens for the web API. Any signed-in user manages their own tokens; all four endpoints require authentication and only ever touch the caller's tokens. Managed in the UI at **Settings → Access tokens** (`/settings/tokens`).

- **Format:** `pat_` + 64 hex characters. Shown once, at creation. Only the SHA-256 hash is stored. The list shows a display prefix (`pat_` + 4 hex, e.g. `pat_a1b2`).
- **Permissions:** a PAT carries the full permissions of its owner (the owner's roles, evaluated on every request). There are no scoped or limited tokens.
- **Lifetime:** `durationValue` 1-999 with `durationUnit` `minutes`, `days` or `months`. Expiry is computed in UTC calendar arithmetic; a month that lacks the day clamps to its last day (Jan 31 + 1 month = Feb 28/29).
- **Restrictions:** a PAT works on the web API only. It is never accepted on the MCP endpoint (`/api/data-agent/mcp`, 401), and it cannot approve OAuth consent (`POST /api/oauth/requests/:id/decision` returns 403). Routes that need the web session (accounts, passwords, sessions, consent) refuse it with 403; the introduction of the API reference (`/api/docs`) lists them all.
- **Invalid token:** unknown, revoked, expired, or owned by an inactive user returns 401.

#### POST /pat

Create a token.

**Request body:**
```json
{ "name": "CI deploy", "durationValue": 30, "durationUnit": "days" }
```
`name` is trimmed, 1-100 characters.

**Response:** HTTP 201 (the only time `token` is returned)
```json
{
  "token": "pat_<64 hex chars>",
  "id": "uuid",
  "name": "CI deploy",
  "tokenPrefix": "pat_a1b2",
  "expiresAt": "2026-01-13T10:00:00.000Z",
  "createdAt": "2025-12-14T10:00:00.000Z"
}
```

#### GET /pat

List the caller's tokens, newest first. Each item has `id`, `name`, `tokenPrefix`, `durationValue`, `durationUnit`, `expiresAt`, `lastUsedAt`, `createdAt`, `revokedAt`. Never the token or its hash.

#### DELETE /pat/:id

Revoke a token. **Response:** HTTP 204. 404 if the token is unknown, not yours, or already revoked.

#### DELETE /pat/:id/permanent

Permanently delete a **revoked or expired** token. **Response:** HTTP 204. 404 if unknown or not yours; **409** if the token is still active (revoke it first).

#### Usage example

```bash
curl -H "Authorization: Bearer pat_..." http://localhost:8319/api/auth/me
```

#### Audit and cleanup

- Audit actions: `pat:created`, `pat:revoked`, `pat:deleted` (target type `personal_access_token`; meta holds the token name, and for delete the reason `revoked` or `expired`). The token and its hash are never logged or audited.
- A daily job (03:00) deletes expired tokens and tokens revoked more than 30 days ago.

---

### Device Authorization (RFC 8628)

The Device Authorization Flow enables input-constrained devices (CLI tools, IoT devices, Smart TVs) to obtain user authorization. See [DEVICE-AUTH.md](DEVICE-AUTH.md) for comprehensive guide and integration examples.

#### POST /auth/device/code
**Public endpoint** - Generate device code pair to initiate device authorization flow.

**Request Body:**
```json
{
  "clientInfo": {
    "deviceName": "My CLI Tool",
    "userAgent": "my-cli/1.0.0"
  }
}
```

**Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `clientInfo` | object | No | Optional metadata about client device |
| `clientInfo.deviceName` | string | No | Name of the device or application |
| `clientInfo.userAgent` | string | No | Client user agent |

**Response:**
```json
{
  "data": {
    "deviceCode": "a4f3b8c9d2e1f5a6b7c8d9e0f1a2b3c4",
    "userCode": "ABCD-1234",
    "verificationUri": "http://localhost:8319/activate",
    "verificationUriComplete": "http://localhost:8319/activate?code=ABCD-1234",
    "expiresIn": 900,
    "interval": 5
  }
}
```

**Response Fields:**
| Field | Type | Description |
|-------|------|-------------|
| `deviceCode` | string | Opaque code for device polling (keep secret) |
| `userCode` | string | Human-readable code for user entry (XXXX-XXXX format) |
| `verificationUri` | string | URL where user should authorize |
| `verificationUriComplete` | string | URL with user code pre-filled |
| `expiresIn` | number | Code lifetime in seconds (default: 900) |
| `interval` | number | Minimum polling interval in seconds (default: 5) |

---

#### POST /auth/device/token
**Public endpoint** - Poll for authorization status and obtain tokens when approved.

**Request Body:**
```json
{
  "deviceCode": "a4f3b8c9d2e1f5a6b7c8d9e0f1a2b3c4"
}
```

**Response (200 OK - Authorized):**
```json
{
  "data": {
    "accessToken": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "refreshToken": "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6",
    "tokenType": "Bearer",
    "expiresIn": 900
  }
}
```

**Error Responses (400 Bad Request):**

The body is the one of RFC 8628 section 3.5, `{ "error", "error_description" }`, sent as is and not in the usual error envelope.

While authorization is pending:
```json
{
  "error": "authorization_pending",
  "error_description": "User has not yet authorized this device"
}
```

Device polling too frequently:
```json
{
  "error": "slow_down",
  "error_description": "Polling too frequently. Please slow down."
}
```

Code has expired:
```json
{
  "error": "expired_token",
  "error_description": "The device code has expired"
}
```

User denied authorization (or revoked the session before the exchange):
```json
{
  "error": "access_denied",
  "error_description": "User denied the authorization request"
}
```

Invalid device code:
```json
{
  "error": "invalid_grant",
  "error_description": "Invalid device code"
}
```

A request body without `deviceCode` is also 400, in the usual error envelope.

**Usage:**
1. Device requests code from `/auth/device/code`
2. Device displays `userCode` and `verificationUri` to user
3. Device polls this endpoint every `interval` seconds
4. User visits verification page and approves device
5. Polling returns tokens when approved

---

#### GET /auth/device/activate
**Requires Authentication** - Get activation page information and validate user code.

**Query Parameters:**
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `code` | string | No | User verification code to validate |

**Request (No Code):**
```http
GET /auth/device/activate
Authorization: Bearer <token>
```

**Response (No Code):**
```json
{
  "data": {
    "verificationUri": "http://localhost:8319/activate"
  }
}
```

**Request (With Code):**
```http
GET /auth/device/activate?code=ABCD-1234
Authorization: Bearer <token>
```

**Response (With Valid Code):**
```json
{
  "data": {
    "verificationUri": "http://localhost:8319/activate",
    "userCode": "ABCD-1234",
    "clientInfo": {
      "deviceName": "My CLI Tool",
      "userAgent": "my-cli/1.0.0"
    },
    "expiresAt": "2024-01-01T12:15:00.000Z"
  }
}
```

**Error Cases:**
- 404 Not Found - Invalid user code
- 400 Bad Request - Code has expired or already been processed

---

#### POST /auth/device/authorize
**Requires Authentication** - Approve or deny device authorization request.

**Request Body:**
```json
{
  "userCode": "ABCD-1234",
  "approve": true
}
```

**Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `userCode` | string | Yes | User code from the device |
| `approve` | boolean | Yes | true to approve, false to deny |

**Response:**
```json
{
  "data": {
    "success": true,
    "message": "Device authorized successfully"
  }
}
```

**Error Cases:**
- 404 Not Found - Invalid user code
- 400 Bad Request - Code has expired or already been processed

---

#### GET /auth/device/sessions
**Requires Authentication** - List the current user's device sessions: devices that hold a live refresh token, and codes approved but not yet exchanged for tokens. A signed-in device has status `approved`, and `expiresAt` is that of its refresh token.

**Query Parameters:**
| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `page` | number | No | 1 | Page number |
| `pageSize` | number | No | 10 | Items per page |
| `limit` | number | No | - | Deprecated: older name of `pageSize`, which wins when both are given |

**Response:**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid-1234",
        "userCode": "ABCD-1234",
        "status": "approved",
        "clientInfo": {
          "deviceName": "My CLI Tool",
          "userAgent": "my-cli/1.0.0"
        },
        "createdAt": "2024-01-01T12:00:00.000Z",
        "expiresAt": "2024-01-15T12:00:00.000Z"
      }
    ],
    "total": 5,
    "page": 1,
    "pageSize": 10,
    "totalPages": 1,
    "sessions": [...],
    "limit": 10
  }
}
```

**Deprecated:** `sessions` holds the same list as `items`, and `limit` the same number as `pageSize`. Both are still sent for older clients.

**Use Case:** View all devices that have been authorized to access the account.

---

#### DELETE /auth/device/sessions/:id
**Requires Authentication** - Revoke a specific device session.

**Parameters:**
- `id` (UUID) - Session ID to revoke

**Response:**
```json
{
  "data": {
    "success": true,
    "message": "Device session revoked successfully"
  }
}
```

**Error Cases:**
- 404 Not Found - Session not found or doesn't belong to current user

**Effect:** the code becomes `denied` and every refresh token issued for it is revoked in one transaction (audited `auth.device_session_revoked`, ids and a count). The device's next refresh answers 401; the user's other sessions are not affected. An access token it already holds works until it expires (15 minutes by default). Tokens issued before device sessions were linked to their tokens (migration `20261224170000_refresh_token_device_code`) are not reached.

**Use Case:** Revoke access for lost or compromised devices.

---

### Test Authentication (Development/Test Only)

**Security Notice:** These endpoints are completely disabled in production. They exist solely to enable automated E2E testing without requiring real OAuth credentials.

#### POST /auth/test/login
**Development/Test Only** - Authenticate as a test user without OAuth.

**Availability:** Only when `NODE_ENV !== 'production'`

**Request Body:**
```json
{
  "email": "test@test.local",
  "role": "admin",
  "displayName": "Test Admin"
}
```

**Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `email` | string | Yes | Email address for test user |
| `role` | enum | No | Role to assign: `admin`, `contributor`, `viewer` (default: `viewer`) |
| `displayName` | string | No | Display name for the user |

**Response:** HTTP 302 redirect to `/auth/callback#token=<accessToken>&expiresIn=900` (in the fragment, as single sign-on does)
- Sets HttpOnly refresh token cookie (same as OAuth flow)
- Creates user if not exists, assigns specified role

**Error Cases:**
- 403 Forbidden - Endpoint disabled (production environment)
- 400 Bad Request - Invalid email or role

**Use Case:** Playwright E2E tests use this endpoint to authenticate without Google OAuth.

---

### Users

**All user endpoints require Admin role (`users:read` or `users:write` permissions)**

#### GET /users
List all users with pagination and filtering.

**Query Parameters:**
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `page` | number | 1 | Page number |
| `pageSize` | number | 20 | Items per page (max 100) |
| `search` | string | - | Search by email or display name |
| `isActive` | boolean | - | Filter by active status (leaves invitations out) |
| `status` | enum | - | `active`, `disabled` (users only) or `invited` (pending invitations only) |
| `role` | string | - | Filter by role name (an invitation counts with its invited role; one without counts as the default role) |
| `sortBy` | enum | `createdAt` | Sort field: `email`, `createdAt`, `updatedAt` |
| `sortOrder` | enum | `desc` | Sort order: `asc`, `desc` |

**Rows (AUTH.5).** Each user row also has:

| Field | Values |
|---|---|
| `signInMethods` | Array of `google`, `microsoft`, `local` (from the user's identities; `local` = email and password) |
| `passwordStatus` | `none`, `set`, `must_change` or `locked` (locked wins over must_change) |
| `status` | `active` or `disabled` |
| `lockedUntil` | ISO time while the password sign-in is locked, else `null` |
| `ownedItemCount` | How many connections, semantic models and ontologies the person owns (0 for an invitation). Disabling a person changes no owner: list the items with [`GET /access/review?ownerId=`](#get-accessreview) |

**Pending invitations** (allowlist entries not claimed yet, whether added by `POST /users/invitations` or the allowlist routes) are rows too: `id` = `invite:<allowlistId>`, `status: "invited"`, `roles` = `[invitedRole]` or `[<default role>]`, `signInMethods: []`, `passwordStatus: "none"`, `isActive: false`, `createdAt` = when the entry was added. The list is the users (sorted as asked) followed by the invitations (sorted the same way; `createdAt`/`updatedAt` sort by the date added); `total` counts both, so the pages run through the users first and then the invitations. `search` and `role` apply to invitations; `isActive` or `status=active|disabled` leave them out. To remove an invitation, delete its allowlist entry (`DELETE /allowlist/:allowlistId`). No row ever holds a password or a hash.

**Response:**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "email": "user@example.com",
        "displayName": "John Doe",
        "profileImageUrl": "https://...",
        "providerDisplayName": "John Doe",
        "providerProfileImageUrl": "https://lh3.googleusercontent.com/...",
        "isActive": true,
        "dailyTokenCap": null,
        "createdAt": "2024-01-01T00:00:00.000Z",
        "roles": [
          {
            "id": "uuid",
            "name": "contributor"
          }
        ]
      }
    ],
    "total": 50,
    "page": 1,
    "pageSize": 20,
    "totalPages": 3
  },
  "meta": {
    "timestamp": "2024-01-01T00:00:00.000Z"
  }
}
```

**Note:** `providerDisplayName` and `providerProfileImageUrl` may be null if not available from OAuth provider.

---

#### GET /users/:id
Get user by ID.

**Parameters:**
- `id` (UUID) - User ID

**Response:**
```json
{
  "id": "uuid",
  "email": "user@example.com",
  "displayName": "John Doe",
  "profileImageUrl": "https://...",
  "providerDisplayName": "John Doe",
  "providerProfileImageUrl": "https://lh3.googleusercontent.com/...",
  "isActive": true,
  "dailyTokenCap": null,
  "createdAt": "2024-01-01T00:00:00.000Z",
  "updatedAt": "2024-01-01T00:00:00.000Z",
  "roles": [
    {
      "id": "uuid",
      "name": "contributor",
      "description": "Standard user capabilities"
    }
  ],
  "identities": [
    {
      "provider": "google",
      "providerEmail": "user@example.com"
    }
  ]
}
```

**Note:** `providerDisplayName` and `providerProfileImageUrl` may be null if not available from OAuth provider.

**Error Cases:**
- 404 Not Found - User not found

---

#### PATCH /users/:id
Update user properties (activation status, display name, daily token cap).

**Requires:** `users:write` permission

**Parameters:**
- `id` (UUID) - User ID

**Request Body:**
```json
{
  "isActive": false,
  "displayName": "New Name",
  "dailyTokenCap": 2000000
}
```

**Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `isActive` | boolean | No | Activate or deactivate user |
| `displayName` | string | No | Update user's display name |
| `dailyTokenCap` | integer or null | No | Most AI tokens the user may use in a UTC day, 1,000 to 2,000,000,000; `null` removes the cap, so the default cap (`aiUsage.defaultDailyTokenCap`) applies if there is one. A change takes effect at once. See [AI usage](#ai-usage) |

**Response:**
```json
{
  "id": "uuid",
  "email": "user@example.com",
  "displayName": "New Name",
  "isActive": false,
  "dailyTokenCap": 2000000,
  "roles": [
    {
      "id": "uuid",
      "name": "viewer"
    }
  ]
}
```

**Error Cases:**
- 400 Bad Request - Invalid body, for example a `dailyTokenCap` outside its range or not a whole number
- 404 Not Found - User not found

---

#### PUT /users/:id/roles
Update user roles (replaces all current roles).

**Requires:** `rbac:manage` permission

**Parameters:**
- `id` (UUID) - User ID

**Request Body:**
```json
{
  "roleNames": ["admin", "contributor"]
}
```

**Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `roleNames` | string[] | Yes | Array of role names to assign (min: 1) |

**Response:**
```json
{
  "id": "uuid",
  "email": "user@example.com",
  "displayName": "John Doe",
  "isActive": true,
  "roles": [
    {
      "id": "uuid",
      "name": "admin",
      "description": "Administrator with full access"
    },
    {
      "id": "uuid",
      "name": "contributor",
      "description": "Standard user capabilities"
    }
  ]
}
```

**Validation Rules:**
- Cannot remove own admin role (prevents accidental lockout)
- At least one role must be assigned
- Role names must exist in the system

**Error Cases:**
- 400 Bad Request - Invalid role names, empty array, or attempting to remove own admin role
- 401 Unauthorized - Not authenticated
- 403 Forbidden - Missing `rbac:manage` permission
- 404 Not Found - User not found

---

#### Administrator account and password actions (AUTH.5, epic #381)

Every route below needs the signed-in user's **web session**: a personal access token gets 403 `WEB_SESSION_REQUIRED`. All need `users:write`. The password routes (`POST /users`, `PUT /users/:id/password`, `POST /users/password/generate`, `/unlock`, `/require-password-change`) answer 404 while password sign-in is off; `POST /users/invitations` answers 404 while neither Google nor Microsoft is configured. A password set here must meet the policy (400 `PASSWORD_POLICY` with `details.failures`, see `SECURITY-ARCHITECTURE.md`). No response other than `generate` holds a password; none holds a hash. No email is sent: the administrator hands the password over.

| Route | Body | Result |
|---|---|---|
| `POST /users` | `{ email, role, password, mustChange = true }` | 201 `{ data: <users-list row> }`. Adds the email to the allowlist when missing and marks it claimed, creates the user (role, default settings, `local` identity) and the password. 409 `USER_EXISTS` (case-insensitive), 400 `INVALID_ROLE` |
| `POST /users/invitations` | `{ email, role }` | 201 `{ data: { id: "invite:<allowlistId>", email, role, status: "invited" } }`. Adds (or updates, when not claimed) the allowlist entry with `invited_role`; no user, no password. At the first single sign-on the user gets that role instead of the default; `INITIAL_ADMIN_EMAIL` still becomes Admin. Entries added through `POST /allowlist` keep meaning "default role". 409 `USER_EXISTS`, 400 `INVALID_ROLE` |
| `POST /users/password/generate` | none | 200 `{ data: { password } }`: one generated password that passes the policy. Nothing is stored or logged |
| `PUT /users/:id/password` | `{ password, mustChange = true }` | 204. Sets or replaces the password (also for a single sign-on user who has none, adding the `local` identity), clears the lock and the failure count, revokes all of the user's refresh tokens. Your own account: 400 `USE_CHANGE_PASSWORD` |
| `POST /users/:id/unlock` | none | 204. Clears the lock and the failure count. 409 `NO_PASSWORD` |
| `POST /users/:id/require-password-change` | none | 204. Marks "must change at next sign-in" and revokes all refresh tokens. 409 `NO_PASSWORD` |
| `POST /users/:id/sessions/revoke` | none | 204. Signs the user out of every device (all refresh tokens revoked); any sign-in method, also with the password switch off |

Unknown user: 404. Contributor and Viewer: 403. Audit (`actorUserId` = the administrator, `targetId` = the user, or the allowlist entry for an invitation; never a password or a hash): `user.created_by_admin` (`role`, `signInMethod`, `mustChange`), `user.invited` (`role`), `auth.password_set_by_admin` (`mustChange`), `auth.account_unlocked`, `auth.password_change_required`, `auth.sessions_revoked`.

---

### Groups

Groups of people, to share items with. Made and filled by administrators: reads need `users:read`, writes `users:write`, so a Contributor or a Viewer gets 403 on every `/groups` route. Creating a group, changing its members and deleting it also need the signed-in user's **web session** (a personal access token gets 403 `WEB_SESSION_REQUIRED`); reading and `PATCH` accept a token. Groups cannot hold groups. An item is shared through the [Share API](#sharing). The search for people and groups is [`GET /access/subjects`](#get-accesssubjects).

A **group row** (the list, and the answer of `POST`, `PATCH` and `PUT .../members`):

```json
{
  "id": "uuid",
  "name": "Finance",
  "description": "Month-end reporting",
  "memberCount": 12,
  "grantCount": 3,
  "members": [{ "id": "uuid", "displayName": "Ana Torres" }]
}
```

- `members` holds the first 5 by name, `memberCount` counts all. For a person without a name `displayName` is the email.
- `grantCount` is the number of items shared with the group.

Unknown keys in a body answer 400 `BAD_REQUEST`, as every other body that does not fit.

#### GET /groups
List groups by name, without regard to letter case. Requires `users:read`.

**Query Parameters:**
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `q` | string | - | Text in the group name, without regard to letter case (at most 200 characters; empty is the same as none; redacted in request logs) |
| `page` | number | 1 | Page number |
| `pageSize` | number | 25 | Items per page (max 100) |

**Response:** `{ data: { items: [<group row>], total, page, pageSize, totalPages } }`

#### GET /groups/:id
One group with all its members, by name. Requires `users:read`.

**Response:** `{ data: { id, name, description, memberCount, grantCount, members: [{ id, displayName, email, role, isActive }] } }`. `role` is the person's role with the most rights, or `null` without one. A disabled person stays a member, with `isActive: false`.

**Error Cases:** 404 `GROUP_NOT_FOUND`

#### POST /groups
Create a group. Requires `users:write` and a web session. Answers 201 with the group row.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | 1 to 80 characters after trimming; unique without regard to letter case |
| `description` | string or null | No | At most 300 characters; empty or `null` is none |
| `memberIds` | UUID[] | No | At most 500 entries; a repeated id counts once. Disabled people can be members |

**Error Cases:** 400 invalid body; 409 `GROUP_NAME_TAKEN`; 422 `USERS_NOT_FOUND` (`details.userIds`; nothing is created)

#### PATCH /groups/:id
Change the name or description: `{ name?, description? }`, with the rules of `POST`. A field left out is not changed; `description: null` (or an empty text) removes it. A change that changes nothing writes nothing. Requires `users:write`.

**Error Cases:** 400; 404 `GROUP_NOT_FOUND`; 409 `GROUP_NAME_TAKEN`

#### PUT /groups/:id/members
Replace the whole member list: `{ memberIds }` (required, at most 500 entries). Who is not in it is removed, and `[]` empties the group. The same list writes nothing. Requires `users:write` and a web session. Answers the group row.

**Error Cases:** 400; 404 `GROUP_NOT_FOUND`; 422 `USERS_NOT_FOUND` (`details.userIds`; nothing is changed)

#### DELETE /groups/:id
Delete a group (204). Its memberships and grants go with it; the people stay. Requires `users:write` and a web session.

**Error Cases:** 404 `GROUP_NOT_FOUND`

**Audit** (`targetType` `group`, `targetId` the group, in the same transaction as the change; a request that changes nothing records nothing): `group.created` (`memberIds`), `group.updated` (`changed`: the names of the changed fields, never their values), `group.members_changed` (`added`, `removed`: ids), `group.deleted` (`name`, `memberCount`, `grantCount`).

#### GET /access/subjects
Search the active people and the groups an item can be shared with. Needs **one of** `connections:write`, `semantic_models:write` and `ontologies:write` (403 otherwise, so a Viewer cannot list people). A personal access token is accepted.

**Query Parameters:**
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `q` | string | required | 2 to 200 characters. Part of the name of a person or a group, or of a person's email, without regard to letter case. Redacted in request logs |
| `limit` | number | 20 | 1 to 20 |

**Response:**
```json
{
  "data": [
    { "kind": "group", "id": "uuid", "name": "Finance", "detail": 12 },
    { "kind": "user", "id": "uuid", "name": "Ana Torres", "detail": "ana@example.com" }
  ]
}
```

`detail` is the email (a string) of a user and the member count (a number) of a group. `name` is the email for a person without a name. Names that start with the text come first, then the others, each by name. Disabled users and pending invitations are left out.

**Error Cases:** 400 invalid query; 403; 429 `RATE_LIMITED` over 60 searches per user per minute, counted over all API processes (`details.retryAfterSeconds`)

---

### Access review

Who can see what, for administrators. Both routes need `rbac:manage`, so a Contributor or a Viewer gets 403. Design: [Access control](specs/ACCESS-CONTROL.md#13-access-review-api).

#### GET /access/review
One row per item: ontologies first, then semantic models, then connections, then LLM models, each by name without regard to letter case. LLM models that are off, or whose provider is off, are listed too: the review shows who was given access, not what is on.

**Query Parameters:**
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `q` | string | - | Text in the name of the item, without regard to letter case (at most 200 characters; empty is the same as none; redacted in request logs) |
| `type` | enum | - | `ontology`, `semantic_model`, `connection` or `ai_model` |
| `ownerId` | UUID or `none` | - | The items this person owns; `none`: the items without an owner. LLM models are in neither: nobody owns one |
| `subjectKind`, `subjectId` | `user` or `group`, UUID | - | Always together. A person: the items they reach as owner, by name, through a group or through everyone, the same as their own lists. A disabled or unknown person reaches nothing, an administrator everything. A group: the items shared with it |
| `shared` | enum | - | `private` (no grant), `some` (people or groups) or `everyone`, which also finds the default LLM model |
| `page` | number | 1 | Page number |
| `pageSize` | number | 20 | Items per page (max 100) |

**Response:**
```json
{
  "data": {
    "items": [
      {
        "type": "ontology",
        "id": "uuid",
        "name": "Sales",
        "owner": { "id": "uuid", "displayName": "Ana Torres" },
        "everyone": null,
        "grants": [
          { "id": "uuid", "subject": { "kind": "group", "id": "uuid", "name": "Finance", "detail": 12 }, "level": "use" },
          { "id": "uuid", "subject": { "kind": "user", "id": "uuid", "name": "Luis Vega", "detail": "luis@example.com" }, "level": "edit" }
        ],
        "grantCount": 2,
        "peopleCount": 13
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "totalPages": 1
  }
}
```

- `owner` is `null` for an item without an owner. A `displayName` or a subject `name` is the email for a person without a name; `detail` is as in [`GET /access/subjects`](#get-accesssubjects).
- `owner` is always `null` for an LLM model: administrators manage it.
- `everyone` is `use`, `edit` or `null`. It is not in `grants` or `grantCount`.
- **The default LLM model is open to everyone**, also without a grant: `everyone` is `use` and `peopleCount` counts all active people. Its own grants are listed too.
- `grants` holds the first 5 people and groups, oldest first; `grantCount` counts all. A disabled person with a grant is listed.
- `peopleCount` counts the active people who reach the item, the owner included, each once. **Administrators are left out, also as owner: they reach everything.** An item of an administrator that is not shared has 0.

**Error Cases:** 400 invalid query, also `subjectKind` without `subjectId` or the reverse; 403

#### GET /access/review/export
The same as a file, sent as an attachment while it is read. The filters above without paging, and `format`: `csv` (default) or `xlsx`.

One row for **each way** each active person got to each item, administrators left out, in the order of the list and then by person:

| Column | Values |
|---|---|
| `item_type`, `item_id`, `item` | The item |
| `owner` | Its owner, empty without one |
| `person`, `email` | Who reaches it |
| `access_through` | `owner`, `person` (shared with them by name), `group`, `everyone` (also for the default LLM model), or `administrator` (below) |
| `group` | The name of the group, for `group` |
| `level` | `use`, `edit` or `owner` |

- With `subjectKind` the file holds only the rows of that person, or the rows through that group. For an administrator it has one row per item with `administrator`.
- An item that nobody but administrators reaches has no row.
- At most 100,000 rows. Headers: `X-Access-Count` (rows in the file), `X-Access-Total` (rows that matched), `X-Access-Truncated` (`true` or `false`). The rows are counted before the file is written: access changed in between can make the file differ from the counts by those rows.
- Text is never a formula: in CSV a cell that starts like one gets a `'` in front, in Excel every cell is text.
- Audited `access.review_exported` (`format`, `count`, `total`, `truncated`; no filter, id or name).

**Error Cases:** 400; 403; 429 `TOO_MANY_REQUESTS` over 10 exports per user per minute, counted over all API processes, with `Retry-After` and `details.retryAfterSeconds`

---

### Sharing

Who owns a connection, a semantic model or an ontology, and whom it is shared with; and who can use an LLM model. Design: [Access control](specs/ACCESS-CONTROL.md). **Besides these routes, every route under `/ontologies` checks the access** ([Ontologies](#ontologies)), and so do the routes of connections, the catalog and semantic models, the [Data Agent](#data-agent), MCP, [home](#get-homesummary) and [work in progress](#get-jobsmine). A data import is visible to its creator and administrators only.

The same four routes exist under the first three prefixes, and three of them, without the owner route, for an LLM model:

| Prefix | Read permission | Write permission |
|--------|-----------------|------------------|
| `/connections/:id/access` | `connections:read` | `connections:write` |
| `/semantic-models/:id/access` | `semantic_models:read` | `semantic_models:write` |
| `/ontologies/:id/access` | `ontologies:read` | `ontologies:write` |
| `/llm/models/:id/access` | `llm_providers:write` | `llm_providers:write` |

Your level on an item is `use`, `edit` or `owner`, in that order. `owner` is for its owner and for every administrator; `use` and `edit` come from a grant to you, to a group of yours or to everyone, and the highest wins. A connection and an LLM model are shared with `use` only.

**An LLM model** has no owner: administrators manage it. The default model can be used by everyone, so a grant on it is stored and has no effect while it is the default; choosing another default changes no grant. A model that is off, or whose provider is off, can be shared and is used by nobody.

A route checks, in this order: sign-in (401); the web session, for writes (403 `WEB_SESSION_REQUIRED`); the permission (403); the id (400); your access to the item, where **no access answers 404 with the same body as an unknown id**; your level (403 `ACCESS_LEVEL_REQUIRED` with `details: { required, level }`).

#### GET .../access
Needs the read permission and level `use`. A personal access token is accepted.

**Response** for level `owner`:
```json
{
  "data": {
    "owner": { "id": "uuid", "displayName": "Ana Torres" },
    "myLevel": "owner",
    "canShare": true,
    "everyone": "use",
    "everyoneGrantId": "uuid",
    "grants": [
      {
        "id": "uuid",
        "subject": { "kind": "group", "id": "uuid", "name": "Finance", "detail": 12 },
        "level": "edit",
        "grantedBy": { "id": "uuid", "displayName": "Ana Torres" },
        "createdAt": "2027-01-12T15:04:00.000Z"
      }
    ]
  }
}
```

With level `use` or `edit` the answer holds `owner`, `myLevel` and `canShare: false` only.

- `owner` is null when the owner was deleted, and always for an LLM model: administrators manage the item.
- `isDefault` is there for an LLM model only: true while it is the default model, which everyone may use whatever the grants say. Read it, with `everyone` and `grants`, before choosing another default: the people who are not in them lose this model.
- `canShare` is true for level `owner` with the write permission.
- `everyone` is what everyone who can sign in may do, or null. `everyoneGrantId` is the id to `DELETE` to stop that, or null.
- `grants` holds people and groups, oldest first. `detail` is the email of a person and the member count of a group; `name` is the email for a person without a name. `grantedBy` is who shared it first, or null.

#### PUT .../access
Share with one subject, or change its level. Needs the write permission, level `owner` and a web session. Answers 200 with the body of `GET`.

```json
{ "subject": { "kind": "user", "id": "uuid" }, "level": "use" }
```

`subject.kind` is `everyone` (no `id`), `user` or `group`; `level` is `use` or `edit`. Unknown keys answer 400. The same level again changes nothing.

**Error Cases:** 422 `LEVEL_NOT_ALLOWED` (`edit` on a connection or an LLM model), `SUBJECT_IS_OWNER`, `SUBJECT_NOT_FOUND` (no group, or no active user, has the id); 409 while the semantic model or ontology is being deleted (`SEMANTIC_MODEL_DELETING`, `ONTOLOGY_DELETING`)

#### DELETE .../access/:grantId
Remove one grant, that to everyone included (204). Needs the write permission, level `owner` and a web session.

**Error Cases:** 404 `GRANT_NOT_FOUND`; the same 409 while being deleted

#### PUT .../access/owner
Not for an LLM model. Give the item to another person: `{ "userId": "uuid" }`. **Administrators only** (403 `FORBIDDEN` for anyone else, the owner included), web session only, with the write permission. The new owner must be an active user whose role has the write permission of the item (or is `admin`). A grant the new owner had is removed, the other grants stay, and the previous owner keeps no access of their own. Naming the current owner changes nothing. Answers 200 with the body of `GET`.

**Error Cases:** 422 `OWNER_NOT_ALLOWED`; the same 409 while being deleted

**Audit** (`targetType` `data_connection`, `semantic_model`, `ontology` or `llm_model`, `targetId` the item, ids and levels only, in the same transaction; a request that changes nothing records nothing): `access.granted`, `access.changed`, `access.revoked` (`subjectKind`, `subjectId`, `from`, `to`), `access.owner_changed` (`fromUserId`, `toUserId`, `removedLevel`).

#### `access` in lists and details

The lists and details of connections, semantic models and ontologies, and the answers of the writes that return such an item, carry your access to it:

```json
"access": { "level": "owner", "owner": { "id": "uuid", "displayName": "Ana Torres" }, "shared": "some" }
```

`shared` (`private`, `some` or `everyone`) is there only for level `owner`. A connection, semantic model or ontology you have no access to is not returned: lists leave it out, also from `total`, and its routes answer 404 as for an unknown id. `GET /semantic-models/:id` also answers `access.canReadWarehouse`, and from level `edit` `access.missingSources` ([the connection rule](specs/ACCESS-CONTROL.md#the-connection-rule)).

### Allowlist

**All allowlist endpoints require Admin role (`allowlist:read` or `allowlist:write` permissions)**

The allowlist restricts application access to pre-authorized email addresses. Users must have their email in the allowlist before they can complete OAuth login.

#### GET /allowlist
List allowlisted emails with pagination, filtering, and sorting.

**Query Parameters:**
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `page` | number | 1 | Page number |
| `pageSize` | number | 20 | Items per page (max 100) |
| `search` | string | - | Search by email |
| `status` | enum | `all` | Filter by status: `all`, `pending`, `claimed` |
| `sortBy` | enum | `addedAt` | Sort by: `email`, `addedAt`, `claimedAt` |
| `sortOrder` | enum | `desc` | Sort order: `asc`, `desc` |

**Response:**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "email": "user@example.com",
        "addedBy": {
          "id": "uuid",
          "email": "admin@example.com"
        },
        "addedAt": "2024-01-01T00:00:00.000Z",
        "claimedBy": {
          "id": "uuid",
          "email": "user@example.com",
          "displayName": "John Doe"
        },
        "claimedAt": "2024-01-02T00:00:00.000Z",
        "notes": "New team member"
      },
      {
        "id": "uuid",
        "email": "pending@example.com",
        "addedBy": {
          "id": "uuid",
          "email": "admin@example.com"
        },
        "addedAt": "2024-01-03T00:00:00.000Z",
        "claimedBy": null,
        "claimedAt": null,
        "notes": null
      }
    ],
    "total": 100,
    "page": 1,
    "pageSize": 20,
    "totalPages": 5
  },
  "meta": {
    "timestamp": "2024-01-01T00:00:00.000Z"
  }
}
```

**Note:** `addedBy` object contains only `id` and `email` (no `displayName`). `claimedBy` object contains `id`, `email`, and `displayName` when not null.

**Status Filters:**
- `all` - All allowlist entries
- `pending` - Emails not yet claimed by a user (claimedBy is null)
- `claimed` - Emails claimed by registered users (claimedBy is not null)

---

#### POST /allowlist
Add email to allowlist.

**Requires:** `allowlist:write` permission

**Request Body:**
```json
{
  "email": "newuser@example.com",
  "notes": "Marketing team member - starts next week"
}
```

**Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `email` | string | Yes | Valid email address (case-insensitive) |
| `notes` | string | No | Optional notes about this user |

**Response:**
```json
{
  "id": "uuid",
  "email": "newuser@example.com",
  "addedBy": {
    "id": "uuid",
    "email": "admin@example.com"
  },
  "addedAt": "2024-01-01T00:00:00.000Z",
  "claimedBy": null,
  "claimedAt": null,
  "notes": "Marketing team member - starts next week"
}
```

**Note:** `addedBy` object contains only `id` and `email` (no `displayName`).

**Error Cases:**
- 409 Conflict - Email already exists in allowlist
- 400 Bad Request - Invalid email format

---

#### DELETE /allowlist/:id
Remove email from allowlist.

**Requires:** `allowlist:write` permission

**Parameters:**
- `id` (UUID) - Allowlist entry ID

**Response:** HTTP 204 No Content

**Error Cases:**
- 404 Not Found - Allowlist entry not found
- 400 Bad Request - Cannot remove entry that has been claimed by a user

**Note:** Entries that have been claimed (user has logged in) cannot be removed. This prevents accidentally removing access for existing users.

---

### Settings

#### GET /user-settings
**Requires Authentication** - Get current user's settings.

**Response:**
```json
{
  "theme": "light",
  "profile": {
    "displayName": "John Doe",
    "useProviderImage": true,
    "customImageUrl": null
  },
  "defaultModelId": null,
  "updatedAt": "2024-01-01T00:00:00.000Z",
  "version": 1
}
```

**Fields:**
| Field | Type | Description |
|-------|------|-------------|
| `theme` | enum | UI theme: `light`, `dark`, `system` |
| `profile.displayName` | string \| null | User's display name override |
| `profile.useProviderImage` | boolean | Whether to use OAuth provider's profile image |
| `profile.customImageUrl` | string \| null | Custom profile image URL |
| `defaultModelId` | UUID \| null | The model your questions run on when the chat has none yet (#1393). It can be one you can no longer use: questions then run on the default model, the first of them with a notice, until the model is back |
| `notifications.browser` / `.email` / `.sms` | boolean | Optional. Notification channels |
| `dataAgent.activityLogOpen` | boolean | Optional. The activity log under the Data Agent's activity line is open (DA5.2, #472). Absent means closed; the web app also keeps a browser copy while settings load |
| `timeZone` | string | Optional. The person's time zone: an IANA id such as `America/Mexico_City`, or `UTC`. Absent when not chosen. Accepted values: `docs/specs/TIME-ZONES.md`, "The profile time zone" |
| `updatedAt` | string | ISO 8601 timestamp of last update |
| `version` | number | Version number for optimistic concurrency control |

---

#### PUT /user-settings
**Requires Authentication** - Replace all user settings.

**Request Body:**
```json
{
  "theme": "dark",
  "profile": {
    "displayName": "Jane Doe",
    "useProviderImage": false,
    "customImageUrl": "https://example.com/avatar.jpg"
  }
}
```

**Response:**
```json
{
  "theme": "dark",
  "profile": {
    "displayName": "Jane Doe",
    "useProviderImage": false,
    "customImageUrl": "https://example.com/avatar.jpg"
  },
  "updatedAt": "2024-01-01T12:00:00.000Z",
  "version": 2
}
```

**Note:** This replaces the entire settings object: an optional key left out (`notifications`, `dataAgent`, `timeZone`, `defaultModelId`) is removed. Use PATCH for partial updates. A `defaultModelId` you cannot use is **400** `MODEL_NOT_AVAILABLE`, unless it is the stored one sent back. `defaultProvider`, from before #1393, is accepted for one release and ignored. An unknown `timeZone` (an offset such as `+02:00`, an abbreviation such as `CST`) is **400**.

---

#### PATCH /user-settings
**Requires Authentication** - Partially update user settings.

**Request Body:**
```json
{
  "theme": "dark"
}
```

or, to choose the model your questions run on (one of [`GET /llm/models`](#llm-models), else **400** `MODEL_NOT_AVAILABLE`; `null` removes the choice, leaving it out keeps it; `defaultProvider` is accepted for one release and ignored):
```json
{
  "defaultModelId": "2f6c0f7e-0c3b-4c55-9b0e-6f1d2a7c9e10"
}
```

or, to remember that the Data Agent's activity log is open:
```json
{
  "dataAgent": { "activityLogOpen": true }
}
```

**Request Headers (Optional):**
```
If-Match: 1
```

**Response:**
```json
{
  "theme": "dark",
  "profile": {
    "displayName": "John Doe",
    "useProviderImage": true,
    "customImageUrl": null
  },
  "updatedAt": "2024-01-01T12:00:00.000Z",
  "version": 2
}
```

**Optimistic Concurrency Control:**
- Include `If-Match: <version>` header to ensure settings haven't been modified by another request
- Returns **409 Conflict** if version mismatch detected
- Prevents lost updates in concurrent scenarios

**Note:** Top-level keys replace the stored ones; the nested objects `profile`, `notifications` and `dataAgent` merge key by key, so `{ "dataAgent": { "activityLogOpen": true } }` changes that one key and keeps every other setting. A key absent from the body keeps its stored value. `timeZone: "America/Bogota"` sets the time zone and `timeZone: null` removes it; an unknown zone is **400**.

---

#### GET /system-settings
**Requires:** `system_settings:read` permission (Admin only)

Get system-wide settings.

**Response:** (in the `{ data }` envelope)
```json
{
  "ui": { "allowUserThemeOverride": true },
  "features": {},
  "agentConfigs": {},
  "mcp": {},
  "dataAgent": {},
  "benchmarks": {},
  "auth": {},
  "semanticModel": {},
  "ontologyDoctor": {},
  "llm": { "openaiResponsesApi": { "enabled": true }, "azureOpenaiResponsesApi": { "enabled": false } },
  "updatedAt": "2024-01-01T00:00:00.000Z",
  "updatedBy": {
    "id": "uuid",
    "email": "admin@example.com"
  },
  "version": 1
}
```

**Fields:** (`{}` above is shortened; the keys and defaults of each block are in [`docs/specs/SETTINGS.md`](specs/SETTINGS.md))

| Field | Type | Description |
|-------|------|-------------|
| `ui.allowUserThemeOverride` | boolean | Allow users to override system theme |
| `features` | object | Boolean switches; only `webSearchEnabled` (default off) is read, other keys are accepted and kept |
| `agentConfigs`, `notifications` | object | Optional. Per-agent model settings; notification channels |
| `mcp`, `dataAgent`, `benchmarks`, `auth`, `semanticModel`, `ontologyDoctor` | object | Settings blocks, returned with their defaults filled in |
| `llm.openaiResponsesApi.enabled` | boolean | Default true: chat calls to OpenAI go to the Responses API; off, through Chat Completions ([SETTINGS.md](specs/SETTINGS.md#llm-providers-llm-1562)) |
| `llm.azureOpenaiResponsesApi.enabled` | boolean | Default false: chat calls to Azure OpenAI go to the deployment address with the saved API version; on, to the Responses API at `<endpoint>/openai/v1` ([SETTINGS.md](specs/SETTINGS.md#llm-providers-llm-1562)) |
| `updatedAt` | string | ISO 8601 timestamp of last update |
| `updatedBy` | object | User who last updated settings |
| `version` | number | Version number for optimistic concurrency control |

---

#### PUT /system-settings
**Requires:** `system_settings:write` permission (Admin only)

Replace all system settings. `ui` and `features` are required; the other blocks are optional. A `PUT` without `llm` keeps the stored value. A change of `llm.openaiResponsesApi.enabled` or `llm.azureOpenaiResponsesApi.enabled` (`PUT` or `PATCH`) is in the audit row as `openaiResponsesApi: { from, to }` or `azureOpenaiResponsesApi: { from, to }`.

`auth.password.enabled` cannot be changed here or by `PATCH`: a value that differs from the stored one is refused with 400 `USE_SIGN_IN_METHOD_ROUTE`; an absent or equal value keeps the stored one. Use [`PUT /admin/auth/password-sign-in`](#put-adminauthpassword-sign-in).

`ontologyDoctor.schedule` (`PUT` and `PATCH`) takes `enabled`, `quickTime`, `quickTimeZone`, `fullWeekday`, `fullTime` and `fullTimeZone`; an unknown zone or a bad time is 400. The former `quickTimeUtc` and `fullTimeUtc` are no longer accepted: they are ignored, so a `PUT` that sends only them gives the times their defaults. Zones and the server-written `*ChangedByUserId` and `*ChangedAt`: [SETTINGS.md](specs/SETTINGS.md#ontology-doctor-ontologydoctor-epic-565).

**Request Body:**
```json
{
  "ui": { "allowUserThemeOverride": true },
  "features": {}
}
```

**Response:** the updated settings, as `GET /system-settings`.

---

#### PATCH /system-settings
**Requires:** `system_settings:write` permission (Admin only)

Partially update system settings.

**Request Body:**
```json
{
  "ui": {
    "allowUserThemeOverride": false
  }
}
```

**Request Headers (Optional):**
```
If-Match: 1
```

**Response:** the updated settings, as `GET /system-settings`.

**Optimistic Concurrency Control:**
- Include `If-Match: <version>` header to ensure settings haven't been modified by another request
- Returns **409 Conflict** if version mismatch detected
- Prevents lost updates when multiple admins modify settings concurrently

#### GET /api-docs/status

Whether the API reference is switched on. Any signed-in user. The setting is `apiDocs.enabled` (see "API reference page and OpenAPI document").

**Response:**

```json
{
  "data": { "enabled": true },
  "meta": { "timestamp": "2026-12-25T12:00:00.000Z" }
}
```

---

### Storage Objects

The storage system provides file upload and management capabilities with support for large files (GB scale) through resumable multipart uploads.

#### Upload limits

Both upload routes apply `MAX_FILE_SIZE` (bytes, default 10 GB) and `ALLOWED_MIME_TYPES` (comma-separated types or families such as `image/*`; default JPEG, PNG, GIF, WebP, PDF, CSV, `.xlsx`, `.xls`; video is not included). The type is determined by Knecta and stored; the declared type is not. What the check can and cannot tell is in [SECURITY-ARCHITECTURE.md](SECURITY-ARCHITECTURE.md#upload-validation).

| Code | HTTP | When |
|------|------|------|
| `FILE_TOO_LARGE` | 413 | Over `MAX_FILE_SIZE`, or over 100 MB on the simple upload; `details.maxBytes` |
| `FILE_TYPE_NOT_ALLOWED` | 415 | Unknown content, content or declared type that does not agree with the extension, or a type not allowed; `details.reason`, `details.allowedTypes` |
| `FILE_SIZE_MISMATCH` | 400 | Completion only: the stored file does not have the size declared at init |
| `UPLOAD_NOT_FOUND` | 400 | Completion only: no file was found in storage |

The data import upload (`POST /data-imports/upload`) is a separate path with its own checks; these limits do not apply to it.

#### Initialize Resumable Upload

`POST /api/storage/objects/upload/init`

**Requires Authentication** - Initialize a multipart upload for large files. Returns presigned URLs for direct-to-S3 uploads.

The declared `size` must be within `MAX_FILE_SIZE`. The type is the one the file extension names; `mimeType` must agree with it (or be `application/octet-stream`) and the type must be allowed (see [Upload limits](#upload-limits)). Errors: 413 `FILE_TOO_LARGE`, 415 `FILE_TYPE_NOT_ALLOWED`. Nothing is created on an error.

**Request Body:**
```json
{
  "name": "document.pdf",
  "size": 104857600,
  "mimeType": "application/pdf"
}
```

**Response:**
```json
{
  "data": {
    "objectId": "uuid",
    "uploadId": "s3-upload-id",
    "partSize": 10485760,
    "totalParts": 10,
    "presignedUrls": [
      { "partNumber": 1, "url": "https://..." },
      { "partNumber": 2, "url": "https://..." }
    ]
  }
}
```

---

#### Get Upload Status

`GET /api/storage/objects/:id/upload/status`

**Requires Authentication** - Check progress of an in-progress upload.

**Response:**
```json
{
  "data": {
    "status": "uploading",
    "uploadedParts": 5,
    "totalParts": 10,
    "progress": 50
  }
}
```

---

#### Complete Upload

`POST /api/storage/objects/:id/upload/complete`

**Requires Authentication** - Finalize multipart upload after all parts are uploaded. Answers **201**.

The stored file is then checked: its size against `MAX_FILE_SIZE` and the declared size, and its leading bytes against the type the upload was started with. Errors: 400 `FILE_SIZE_MISMATCH` or `UPLOAD_NOT_FOUND`, 413 `FILE_TOO_LARGE`, 415 `FILE_TYPE_NOT_ALLOWED`. A refused upload is removed from storage, its record deleted (kept as `failed` when storage cannot delete it) and audited `storage:upload:rejected`.

**Request Body:**
```json
{
  "parts": [
    { "partNumber": 1, "eTag": "\"etag1\"" },
    { "partNumber": 2, "eTag": "\"etag2\"" }
  ]
}
```

**Response:**
```json
{
  "data": {
    "id": "uuid",
    "name": "document.pdf",
    "size": 104857600,
    "mimeType": "application/pdf",
    "status": "processing"
  }
}
```

---

#### Abort Upload

`DELETE /api/storage/objects/:id/upload/abort`

**Requires Authentication** - Cancel an in-progress upload and clean up resources.

**Response:** HTTP 200
```json
{
  "meta": {
    "timestamp": "2024-01-01T00:00:00.000Z"
  }
}
```

---

#### Simple Upload

`POST /api/storage/objects`

**Requires Authentication** - Direct upload for files up to 100 MB (and `MAX_FILE_SIZE` when that is lower) using multipart/form-data. The type is determined from the content before anything is stored. Errors: 413 `FILE_TOO_LARGE`, 415 `FILE_TYPE_NOT_ALLOWED` (see [Upload limits](#upload-limits)). A refused file is not stored.

**Request:**
- Content-Type: `multipart/form-data`
- Body: File attached as form data with key `file`

**Response:**
```json
{
  "data": {
    "id": "uuid",
    "name": "document.pdf",
    "size": 1048576,
    "mimeType": "application/pdf",
    "status": "processing"
  }
}
```

---

#### List Objects

`GET /api/storage/objects`

**Requires Authentication** - List storage objects with pagination and filtering.

**Query Parameters:**
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `page` | number | 1 | Page number |
| `pageSize` | number | 20 | Items per page (max 100) |
| `status` | enum | - | Filter by status: `pending`, `uploading`, `processing`, `ready`, `failed` |
| `sortBy` | enum | `createdAt` | Sort field: `createdAt`, `name`, `size` |
| `sortOrder` | enum | `desc` | Sort order: `asc`, `desc` |

**Response:**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "name": "document.pdf",
        "size": "104857600",
        "mimeType": "application/pdf",
        "status": "ready",
        "metadata": null,
        "createdAt": "2024-01-01T00:00:00.000Z",
        "updatedAt": "2024-01-01T00:00:00.000Z"
      }
    ],
    "total": 50,
    "page": 1,
    "pageSize": 20,
    "totalPages": 3,
    "meta": { "page": 1, "pageSize": 20, "totalItems": 50, "totalPages": 3 }
  }
}
```

`size` is a string, because a file can be larger than a JSON number holds exactly.

**Deprecated:** `meta` repeats the paging fields. It is still sent for older clients.

---

#### Get Object

`GET /api/storage/objects/:id`

**Requires Authentication** - Get storage object metadata.

**Response:**
```json
{
  "data": {
    "id": "uuid",
    "name": "document.pdf",
    "size": 104857600,
    "mimeType": "application/pdf",
    "status": "ready",
    "metadata": {
      "customField": "value"
    },
    "createdAt": "2024-01-01T00:00:00.000Z",
    "updatedAt": "2024-01-01T00:00:00.000Z"
  }
}
```

---

#### Get Download URL

`GET /api/storage/objects/:id/download`

**Requires Authentication** - Get a signed download URL for the object.

**Query Parameters:**
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `expiresIn` | number | 3600 | URL expiration in seconds |

**Response:**
```json
{
  "data": {
    "url": "https://s3.amazonaws.com/...",
    "expiresAt": "2024-01-01T01:00:00.000Z"
  }
}
```

---

#### Delete Object

`DELETE /api/storage/objects/:id`

**Requires Authentication** - Delete a storage object and its associated file.

**Response:** HTTP 204 No Content

**Error Cases:**
- 404 Not Found - Object not found
- 403 Forbidden - User does not own object (non-admin)

---

#### Update Metadata

`PATCH /api/storage/objects/:id/metadata`

**Requires Authentication** - Update custom metadata for an object.

**Request Body:**
```json
{
  "metadata": {
    "customField": "value",
    "tags": ["document", "important"]
  }
}
```

**Response:**
```json
{
  "data": {
    "id": "uuid",
    "name": "document.pdf",
    "metadata": {
      "customField": "value",
      "tags": ["document", "important"]
    },
    "updatedAt": "2024-01-01T12:00:00.000Z"
  }
}
```

---

### Database Connections

Lists and details carry your [`access`](#access-in-lists-and-details) to each item; sharing is the [Share API](#sharing).

The database connections API allows users to store and manage connection configurations for external databases. Credentials are encrypted at rest using AES-256-GCM encryption.

**Supported Database Types:**
- PostgreSQL
- MySQL
- SQL Server
- Databricks
- Snowflake
- Amazon S3 (`s3`) and Azure Blob Storage (`azure_blob`) data lakes ([`docs/specs/CLOUD-STORAGE-CONNECTIONS.md`](specs/CLOUD-STORAGE-CONNECTIONS.md))

#### Access to a connection

Each route needs its role permission and a level on the connection: `use`, or owner. A connection has no `edit` level. Administrators are owners of every connection. Rules: [ACCESS-CONTROL](specs/ACCESS-CONTROL.md#6-connections-catalog-discovery-and-data-imports).

| Route | Level |
|---|---|
| `GET /connections` | Lists only those you can use |
| `GET /connections/:id`, the four discovery routes | `use` |
| `GET /connections/:id/query-history`, `GET /catalog/usage` | `use` |
| `PATCH`, `DELETE /connections/:id`, `POST /connections/:id/test`, `PUT /connections/:id/query-history` | `owner` |
| `POST /connections`, `POST /connections/test` | No item yet: administrators, and Contributors while `access.contributorsCreateConnections` is on |

A connection you have no access to is 404, as an unknown id. With `use` on a route that needs `owner`, the answer is 403 `ACCESS_LEVEL_REQUIRED`.

**Fields.** Owners and administrators get every field below (never the password). With `use`, only `id`, `name`, `description`, `dbType`, `databaseName`, `capabilities` and `access`. The connection a data import made signs in to Knecta's own storage: its owner, unless an administrator, gets the `use` fields and `hasCredential`, `lastTestedAt`, `lastTestResult`, `createdAt`, `updatedAt` and `createdByUserId`, never its host, port, user name, options or test message.

**Settings.** Every field but `name` and `description` is a setting. A setting sent with its stored value is no change; a `password` is always one. Administrators create connections, test unsaved settings and change settings. Contributors do too, on their own connections, while [`access.contributorsCreateConnections`](specs/SETTINGS.md#access-switches-access-1382) is on (off by default). Anyone else gets 403 `CONNECTION_CREATION_RESTRICTED`. The settings of a connection made by a data import are for administrators only, with the switch on too. An owner can always change the name and description, test, share and delete.

#### GET /connections

**Requires:** `connections:read` permission - List the database connections you can use.

**Query Parameters:**
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `page` | number | 1 | Page number |
| `pageSize` | number | 20 | Items per page (max 100) |
| `search` | string | - | Search by name or description |
| `dbType` | enum | - | Filter by type: `postgresql`, `mysql`, `sqlserver`, `databricks`, `snowflake`, `s3`, `azure_blob` |
| `sortBy` | enum | `createdAt` | Sort by: `name`, `dbType`, `createdAt`, `lastTestedAt` |
| `sortOrder` | enum | `desc` | Sort order: `asc`, `desc` |

**Response:**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "name": "Production DB",
        "description": "Main production database",
        "dbType": "postgresql",
        "host": "db.example.com",
        "port": 5432,
        "databaseName": "myapp",
        "username": "dbuser",
        "hasCredential": true,
        "useSsl": true,
        "options": {},
        "lastTestedAt": "2024-01-01T12:00:00.000Z",
        "lastTestResult": true,
        "lastTestMessage": "Connection successful",
        "createdAt": "2024-01-01T00:00:00.000Z",
        "updatedAt": "2024-01-01T12:00:00.000Z"
      }
    ],
    "total": 10,
    "page": 1,
    "pageSize": 20,
    "totalPages": 1,
    "canCreate": true
  }
}
```

`canCreate` says whether you can create a connection now: `connections:write`, and an administrator or a Contributor while `access.contributorsCreateConnections` is on.

**Field Descriptions:**
| Field | Type | Description |
|-------|------|-------------|
| `id` | UUID | Unique identifier |
| `name` | string | Connection name |
| `description` | string \| null | Optional description |
| `dbType` | enum | Database type |
| `host` | string | Database hostname or IP |
| `port` | number | Database port |
| `databaseName` | string \| null | Database/catalog name |
| `username` | string \| null | Database username |
| `hasCredential` | boolean | Whether password is stored (never returns actual password) |
| `useSsl` | boolean | Whether to use SSL/TLS connection |
| `options` | object | Database-specific options (see below) |
| `lastTestedAt` | string \| null | Last test timestamp |
| `lastTestResult` | boolean \| null | Last test success status |
| `lastTestMessage` | string \| null | Last test result message |
| `createdAt` | string | Creation timestamp |
| `updatedAt` | string | Last update timestamp |

**Note:** Password field is never returned; `hasCredential` indicates if a password is stored. The example and the table show what an owner sees; [with `use`](#access-to-a-connection) fewer fields are returned. Each item also has `access`.

Each connection, here and in `GET /connections/:id`, also has `capabilities: { "discovery": boolean }`: whether its databases, schemas, tables and columns can be listed. `true` for `postgresql`, `snowflake`, `s3` and `azure_blob`; `false` for `mysql`, `sqlserver` and `databricks` ([discovery is written and switched off](specs/DATABASE-CONNECTIONS.md#databricks-discovery-switched-off), not verified on a workspace).

---

#### GET /connections/:id

**Requires:** `connections:read` permission and level `use` - Get connection by ID. [With `use`](#access-to-a-connection) only some fields are returned.

**Parameters:**
- `id` (UUID) - Connection ID

**Response:**
```json
{
  "data": {
    "id": "uuid",
    "name": "Production DB",
    "description": "Main production database",
    "dbType": "postgresql",
    "host": "db.example.com",
    "port": 5432,
    "databaseName": "myapp",
    "username": "dbuser",
    "hasCredential": true,
    "useSsl": true,
    "options": {},
    "lastTestedAt": "2024-01-01T12:00:00.000Z",
    "lastTestResult": true,
    "lastTestMessage": "Connection successful",
    "createdAt": "2024-01-01T00:00:00.000Z",
    "updatedAt": "2024-01-01T12:00:00.000Z",
    "capabilities": { "discovery": true }
  }
}
```

**Error Cases:**
- 404 Not Found - Connection not found, or you have no access to it

---

#### POST /connections

**Requires:** `connections:write` permission; administrators, and Contributors while `access.contributorsCreateConnections` is on (else 403 `CONNECTION_CREATION_RESTRICTED`) - Create a new database connection. You are its owner, and it is private until you [share](#sharing) it.

**Request Body:**
```json
{
  "name": "Production DB",
  "description": "Main production database",
  "dbType": "postgresql",
  "host": "db.example.com",
  "port": 5432,
  "databaseName": "myapp",
  "username": "dbuser",
  "password": "securepassword",
  "useSsl": true,
  "options": {}
}
```

**Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Connection name (1-200 chars) |
| `description` | string | No | Optional description |
| `dbType` | enum | Yes | Database type: `postgresql`, `mysql`, `sqlserver`, `databricks`, `snowflake`, `s3`, `azure_blob` |
| `host` | string | Yes | Database hostname or IP |
| `port` | number | Yes | Database port |
| `databaseName` | string | No | Database/catalog name |
| `username` | string | No | Database username |
| `password` | string | No | Database password (encrypted at rest with AES-256-GCM) |
| `useSsl` | boolean | No | Use SSL/TLS connection (default: false) |
| `options` | object | No | Database-specific options (JSONB) |

**Database-Specific Options:**

**Databricks:**
```json
{
  "httpPath": "/sql/1.0/warehouses/abc123def456"
}
```

**Snowflake:**
```json
{
  "account": "xy12345.us-east-1",
  "warehouse": "COMPUTE_WH",
  "role": "ANALYST"
}
```

**SQL Server:**
```json
{
  "instanceName": "SQLEXPRESS",
  "encrypt": true,
  "trustServerCertificate": false
}
```

**Response:**
```json
{
  "data": {
    "id": "uuid",
    "name": "Production DB",
    "description": "Main production database",
    "dbType": "postgresql",
    "host": "db.example.com",
    "port": 5432,
    "databaseName": "myapp",
    "username": "dbuser",
    "hasCredential": true,
    "useSsl": true,
    "options": {},
    "lastTestedAt": null,
    "lastTestResult": null,
    "lastTestMessage": null,
    "createdAt": "2024-01-01T00:00:00.000Z",
    "updatedAt": "2024-01-01T00:00:00.000Z"
  }
}
```

**Error Cases:**
- 400 Bad Request - Invalid input (name too long, invalid dbType, missing required fields)
- 403 `CONNECTION_CREATION_RESTRICTED` - You are not an administrator, and Contributors may not create connections now

---

#### PATCH /connections/:id

**Requires:** `connections:write` permission and level `owner` - Update an existing connection. Changing a [setting](#access-to-a-connection) also needs the right to create connections: 403 `CONNECTION_CREATION_RESTRICTED`.

**Parameters:**
- `id` (UUID) - Connection ID

**Request Body:**
```json
{
  "name": "Updated DB Name",
  "description": "Updated description",
  "password": "newpassword"
}
```

**Fields:** All fields are optional. Only provided fields will be updated.

`databaseName`, `description` and `username` also accept `null` (or a blank string), which clears the stored value. An omitted field is left unchanged.

**Note on Password Updates:**
- Omitting `password` field preserves the existing credential
- Setting `password` to an empty string (`""`) clears the stored credential
- Setting `password` to a non-empty string updates the credential (encrypted)

**Settings.** Who may change one: [Access to a connection](#access-to-a-connection). An owner who is not an administrator sends `password` again to change `dbType`, `host`, `port`, `useSsl` or `options` while one is stored: 400 `CONNECTION_PASSWORD_REQUIRED`. The switch is read, and the row checked and written, in one transaction under a lock on the connection, so the rules hold with several API servers. Nothing is changed when one refuses.

**Response:**
```json
{
  "data": {
    "id": "uuid",
    "name": "Updated DB Name",
    "description": "Updated description",
    "dbType": "postgresql",
    "host": "db.example.com",
    "port": 5432,
    "databaseName": "myapp",
    "username": "dbuser",
    "hasCredential": true,
    "useSsl": true,
    "options": {},
    "lastTestedAt": "2024-01-01T12:00:00.000Z",
    "lastTestResult": true,
    "lastTestMessage": "Connection successful",
    "createdAt": "2024-01-01T00:00:00.000Z",
    "updatedAt": "2024-01-01T13:00:00.000Z"
  }
}
```

**Error Cases:**
- 404 Not Found - Connection not found, or you have no access to it
- 403 Forbidden - Insufficient permissions, or `ACCESS_LEVEL_REQUIRED` (you are not its owner)
- 403 `CONNECTION_CREATION_RESTRICTED` - A setting would change and you may not change it (see "Settings" above). Nothing is changed
- 400 Bad Request - Invalid input
- 400 `CONNECTION_PASSWORD_REQUIRED` - A person who is not an administrator changes `dbType`, `host`, `port`, `useSsl` or `options` of a connection with a stored password without sending `password`

---

#### DELETE /connections/:id

**Requires:** `connections:delete` permission and level `owner` - Delete a connection.

**Parameters:**
- `id` (UUID) - Connection ID

**Response:** HTTP 204 No Content

**Error Cases:**
- 404 Not Found - Connection not found, or you have no access to it
- 403 `ACCESS_LEVEL_REQUIRED` - You are not its owner
- 409 Conflict `CONNECTION_IN_USE` - A semantic model uses the connection (through any of its sources, or a run on it), or a generation run without a model is still live and names it in its `selection` (counted in `details.activeRuns`); nothing is deleted:

```json
{
  "code": "CONNECTION_IN_USE",
  "message": "...",
  "details": { "semanticModels": [{ "id": "uuid", "name": "Sales" }], "hidden": 0, "activeRuns": 0 }
}
```

`details.semanticModels` names the models you have access to; `details.hidden` counts the others.

Delete the listed semantic models first, or wait for the live run to end (or cancel it). Ended runs left over without a model are deleted with the connection.

The stored credential is removed with the row.

---

#### POST /connections/test

**Requires:** `connections:test` permission; administrators, and Contributors while `access.contributorsCreateConnections` is on (else 403 `CONNECTION_CREATION_RESTRICTED`) - Test connection parameters without saving. Answers **201**, whether the test succeeds or fails.

**Request Body:**
```json
{
  "dbType": "postgresql",
  "host": "db.example.com",
  "port": 5432,
  "databaseName": "myapp",
  "username": "dbuser",
  "password": "securepassword",
  "useSsl": true,
  "options": {}
}
```

**Fields:** Same as POST /connections, but `name` and `description` are not required.

**Response (Success):**
```json
{
  "data": {
    "success": true,
    "message": "Connection successful",
    "latencyMs": 42
  }
}
```

**Response (Failure):**
```json
{
  "data": {
    "success": false,
    "message": "Connection failed: ECONNREFUSED",
    "latencyMs": 5000
  }
}
```

A successful PostgreSQL test also returns `database`, the database it opened. With no `databaseName`, that is the login's default database, or `postgres` when the default cannot be opened, and `message` names it. The same applies to `POST /connections/:id/test`.

**Use Case:** Test connection parameters before creating or updating a connection.

**Note:** Connection credentials are not persisted. This endpoint performs a real connection attempt to validate parameters.

---

#### POST /connections/:id/test

**Requires:** `connections:test` permission and level `owner` - Test an existing saved connection. Answers **201**, whether the test succeeds or fails.

**Parameters:**
- `id` (UUID) - Connection ID

**Request:** No body required

**Response (Success):**
```json
{
  "data": {
    "success": true,
    "message": "Connection successful",
    "latencyMs": 38
  }
}
```

**Response (Failure):**
```json
{
  "data": {
    "success": false,
    "message": "Connection failed: authentication failed",
    "latencyMs": 1200
  }
}
```

**Side Effects:**
- Updates `lastTestedAt` timestamp
- Updates `lastTestResult` (true/false)
- Updates `lastTestMessage` with result message

**Error Cases:**
- 404 Not Found - Connection not found, or you have no access to it
- 403 Forbidden - Insufficient permissions, or `ACCESS_LEVEL_REQUIRED`

The owner of the connection of a data import who is not an administrator gets, for a failed test, a message that asks them to tell an administrator.

**Use Case:** Verify that stored connection still works or troubleshoot connection issues.

---

#### GET /connections/:id/query-history

**Requires:** `connections:read` and level `use`. Whether a generation run may learn from what people queried on this data source (#1349). No query text is ever in an answer. A run keeps the tables, columns, joins and formulas of these queries, and of a filter the column and the operator: every value typed in a query is replaced.

```json
{
  "data": {
    "supported": true,
    "access": "yes",
    "windowDays": 365,
    "available": true,
    "enabled": true,
    "days": 90,
    "excludeLogins": ["ETL_LOADER"],
    "grantSql": null,
    "summary": { "queries": 18240, "people": 31, "days": 90 }
  }
}
```

- `supported`: Knecta reads the query history of this type of connection. Today Snowflake only.
- `access`: `yes`, `needs_permission`, `not_supported`, or `unknown` when the data source did not answer or was not asked because `available` is false. It never makes the request fail.
- `available`: the setting `semanticModel.evidence.queryHistory.enabled`, off by default. Nothing is read unless it and `enabled` are both on. While it is on, new Snowflake sessions of Knecta get the query tag `knecta`, so that their queries are left out; while it is off they get none.
- `windowDays`: the days the data source keeps, as far as this login can see. `days`: what a run reads.
- `excludeLogins`: `null` unless you may change the switch (level `owner` and `connections:write`). The connection's own login is always left out.
- `grantSql`: with `needs_permission` only, what an administrator of the data source runs. Knecta never runs it. It names the role of the login, so it is `null` unless you may change the switch; `access` says that a permission is missing either way.
- `summary`: only while the history is on and can be read. Kept in memory for 15 minutes.

**Errors:** 404 unknown connection or no access to it.

#### PUT /connections/:id/query-history

**Requires:** `connections:write`, level `owner` and a web session. Body `{ "enabled": true, "days": 90, "excludeLogins": ["ETL_LOADER"] }`, all three required: `days` 7-365, at most 100 logins of at most 256 characters, compared without letter case. Answers as `GET`.

**Errors:** 400 invalid body, 403 `WEB_SESSION_REQUIRED` or `ACCESS_LEVEL_REQUIRED`, 404, 409 `QUERY_HISTORY_DISABLED` (switching on while `available` is false; switching off always works), 422 `QUERY_HISTORY_NOT_SUPPORTED`. Audited `connection.query_history_changed` with the days and the number of logins, never a login.

---

### Catalog

Browse and search the tables of every connection. Read-only: names, types, row estimates, column counts and comments, never a data value.

Common to these routes, except [`GET /catalog/usage`](#get-catalogusage):

- **Requires** `connections:read` (403 without it). Not audited.
- **Access:** only connections you can `use`. `/catalog/connections` lists those; every other route answers 404 for a `connectionId` you cannot use, as for an unknown id. With several ids, one such id refuses the whole request before anything is read, the memory cache included.
- **Rate limit:** 120 requests per user per minute, over all catalog routes. Over it: 429 `TOO_MANY_REQUESTS` with `details.retryAfterSeconds`.
- **Logs** hold ids, counts, reason codes and timings. The `q` of `/catalog/connections`, `/catalog/connections/:id/tree` and `/catalog/tables` is redacted from logged URLs.
- PostgreSQL and Snowflake search and count on their own catalog ([how](specs/DATABASE-CONNECTIONS.md#how-a-search-is-run)). The Snowflake statements are not verified on a real account.
- Listings, search results and counts are kept in memory for 5 minutes ([cache](specs/DATABASE-CONNECTIONS.md#catalog)). Nothing of a catalog is written to Knecta's database.
- A query or body that does not pass validation is a 400. The routes that read a data source answer 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)).

| Status and code | When |
|---|---|
| 404 | A named connection does not exist, or you have no access to it |
| 404 `DATABASE_NOT_FOUND` | Tree, columns, tables or resolve: a named database does not exist, or the login may not read it. Tables and resolve: when none of the connections has it |
| 422 `SOURCE_NOT_DISCOVERABLE` | A named connection's type cannot list tables (`details`: `connectionId`, `reason: "no_discovery"`, or `"unity_catalog_required"` for a Databricks workspace or catalog outside Unity Catalog) |
| 503 `CATALOG_UNAVAILABLE` | Tree or columns: the source could not be read (`details.reason`: `permission_denied`, `discovery_failed`, `timeout` or `no_warehouse`) |

#### GET /catalog/connections

The connections tables can be picked from, by name. Reads no data source.

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `q` | string (max 200) | - | Text in the connection name, ignoring case |
| `kind` | enum | - | `warehouse` or `files` (`files`: `s3` and `azure_blob`) |

**Response:** all matching connections, not paged.

```json
{
  "data": [
    {
      "id": "uuid",
      "name": "Sales warehouse",
      "dbType": "postgresql",
      "kind": "warehouse",
      "databaseName": null,
      "capabilities": { "discovery": true },
      "lastTestedAt": "2026-01-01T12:00:00.000Z",
      "tableCountEstimate": 1240
    }
  ]
}
```

`tableCountEstimate` is present only when all the tables of the connection were counted or listed and that is in memory (with no saved database, the list of databases too). It counts tables, views and file datasets, of the saved database only when the connection has one.

#### After a refresh

A listing is kept for 5 minutes in the memory of the API server that read it, so another server may still hold an older one. An answer to `refresh=true` has `readAt`, the instant it was read again:

```json
{ "data": { "items": [], "readAt": "2026-12-30T10:00:00.000Z" } }
```

Send it as `notBefore` with the next pages, searches and `POST /catalog/tables/resolve` over the same connections. No server then answers from a listing whose reading began before it. Do not send `refresh=true` again for them: that reads the data source each time. An instant in the future counts as now; text that is no instant is 400. The clocks of the servers must agree: a listing can be older than the refresh by the difference between them.

#### GET /catalog/connections/:id/tree

One page of one level of a connection, in name order.

| Parameter | Type | Default | Max | Description |
|-----------|------|---------|-----|-------------|
| `database` | string | - | 500 chars | List the schemas of this database |
| `q` | string | - | 200 chars | Text in the name of the database, or with `database` of the schema, ignoring case |
| `page` | number | 1 | - | 1-indexed |
| `pageSize` | number | 50 | 100 | |
| `refresh` | `true` \| `false` | `false` | - | Read again what is in memory. The answer then has `readAt` |
| `notBefore` | ISO 8601 instant | - | - | The `readAt` of an earlier answer. What was read before it is read again ([after a refresh](#after-a-refresh)) |

Both levels answer `items`, `total`, `page`, `pageSize` and `totalPages`. `total` counts the names that match `q`. The data source gives all names of a level; Knecta filters and pages them.

**Without `database`:** every database the login can read. The database saved on the connection (`databaseName`) is a default, not a limit: it has `default: true` and the others are listed too.

```json
{
  "data": {
    "items": [{ "name": "inventario" }, { "name": "produccion", "default": true }, { "name": "ventas" }],
    "total": 3,
    "page": 1,
    "pageSize": 50,
    "totalPages": 1,
    "listing": { "status": "complete" },
    "databases": [{ "name": "inventario" }, { "name": "produccion", "default": true }, { "name": "ventas" }]
  }
}
```

- `default` is present, and `true`, only on the saved database. A connection with none has no `default`.
- `listing.status` is `complete`, or `saved_only` when the databases could not be listed. `items` then holds the saved one alone, and `listing.reason` is `permission_denied`, `discovery_failed`, `timeout` or `no_warehouse`. A connection with no saved database answers 503 `CATALOG_UNAVAILABLE` instead.
- The saved database is in the answer also when the listing does not hold it.

**With `database`:** any database the login can read, saved on the connection or not. The name matches exactly, or else ignoring case. The response has the stored letter case.

```json
{
  "data": {
    "database": "sales",
    "items": [
      { "name": "public", "tableCount": 42 },
      { "name": "archive", "tableCount": null, "reason": "timeout" }
    ],
    "total": 2,
    "page": 1,
    "pageSize": 50,
    "totalPages": 1,
    "schemas": [
      { "name": "public", "tableCount": 42 },
      { "name": "archive", "tableCount": null, "reason": "timeout" }
    ]
  }
}
```

**Deprecated:** `databases` and `schemas` hold the same page as `items`. Use `items`. A client that read every name from them now gets one page.

`tableCount` is the number of tables and views. It is `null`, with `reason`, when the tables could not be counted: `timeout`, `permission_denied`, `discovery_failed`, or `no_warehouse` (Snowflake: a database too large to count without a running warehouse; Databricks: no SQL warehouse runs). The counts have 15 seconds together. Listing the databases and schemas has 30 seconds.

**Errors:** the common ones. The saved database is read also when the databases cannot be listed. Any other one is then 503 `CATALOG_UNAVAILABLE`, because it cannot be told whether it exists.

#### GET /catalog/tables

One sorted, paged list of the tables of one or more connections.

| Parameter | Type | Default | Max | Description |
|-----------|------|---------|-----|-------------|
| `connectionIds` | UUID, repeated | required | 20 | `?connectionIds=a&connectionIds=b`. Repeats of an id count once |
| `database` | string | - | 500 chars | Only this database (exact, or else ignoring case) |
| `schema` | string | - | 500 chars | Only this schema (same matching) |
| `q` | string | - | 200 chars | Text in the name of the table, its schema or its database, ignoring case. `%` and `_` are plain characters |
| `type` | enum | - | - | `table`, `view` or `files` |
| `sort` | enum | `name` | - | `name`: ascending, ignoring case. `rows`: most first, unknown last, then by name |
| `page` | number | 1 | - | 1-indexed |
| `pageSize` | number | 50 | 100 | |
| `refresh` | `true` \| `false` | `false` | - | Read again what is in memory. The answer then has `readAt` |
| `notBefore` | ISO 8601 instant | - | - | The `readAt` of an earlier answer. What was read before it is read again ([after a refresh](#after-a-refresh)) |

At least one of `q`, `database` and `schema` is required (400). There is no unbounded listing. A schema that a connection does not have gives no tables from it, and is no error.

A name the search is limited to is not searched by `q`: with `database` the database name is not, with `schema` the schema name is not. PostgreSQL, S3 and Azure Blob match the database name only when they search several databases (no saved one).

Which databases are searched (`scope` in the answer says it per connection):

| Request | Snowflake | Other types | `searched` |
|---|---|---|---|
| Without `database`, a saved database | Every database the login can read | The saved one | `account`, or `saved_database` |
| Without `database`, none saved | Every database the login can read | Every database the login can read | `account` |
| With `database`, saved or not | That one | That one | `database` |

A connection that does not have the named database gives no tables. When no connection has it, the answer is 404 `DATABASE_NOT_FOUND`. A connection whose databases could not be listed is in `partial`, and the answer is then 200.

**Response:**

```json
{
  "data": {
    "items": [
      {
        "connectionId": "uuid",
        "connectionName": "Sales warehouse",
        "dbType": "postgresql",
        "database": "sales",
        "schema": "public",
        "name": "orders",
        "type": "table",
        "rowCountEstimate": 120000,
        "columnCount": 14,
        "comment": "One row per order"
      }
    ],
    "total": 1,
    "totalIsExact": true,
    "page": 1,
    "pageSize": 50,
    "totalPages": 1,
    "hasMore": false,
    "partial": [],
    "scope": [{ "connectionId": "uuid", "searched": "saved_database" }]
  }
}
```

- `total` and `totalPages` are `null` while the number of matches is not known. Page with `hasMore`, which says whether there is another page.
- `totalIsExact` is `false` when `total` is `null`, or when `partial` is not empty: `total` then counts only what could be read.
- `rowCountEstimate`, `columnCount` and `comment` are left out when the engine does not give them ([by engine](specs/DATABASE-CONNECTIONS.md#catalog)). A comment is cut at 300 characters.
- `type` is `files` for every table of an `s3` or `azure_blob` connection.
- The search has 15 seconds; the connections are read side by side. One that fails or runs out of time is in `partial`, and `items` holds what was read of it. The request still answers 200.
- `partial` reasons, one per connection, the first that applies: `timeout`, `permission_denied`, `no_warehouse`, `unity_catalog_required`, `discovery_failed`, `too_many_matches`. The two Databricks reasons occur only once its discovery is switched on.
- `too_many_matches`: Snowflake gave only some of the matches (at most 10,000 rows per statement), or `sort=rows` found more than 10,000 matches in one database. Narrow the search.

#### POST /catalog/tables/resolve

Every table a filter matches, for "Select all". Writes nothing and answers 200.

**Request body:** the filter of `GET /catalog/tables`, with no other field. `notBefore` ([after a refresh](#after-a-refresh)) goes in the query string: `?notBefore=2026-12-30T10:00:00.000Z`.

```json
{ "filter": { "connectionIds": ["uuid"], "database": "sales", "schema": "public", "q": "order", "type": "table" } }
```

`connectionIds` is required (1-20), and at least one of `q`, `database` and `schema`. A `schema` without `q` is the whole schema.

**Response:** the matches by name, at most 2,000. The time limit, the matching and `partial` are those of `GET /catalog/tables`, so check `partial` before treating the list as complete.

```json
{
  "data": {
    "items": [
      {
        "connectionId": "uuid",
        "database": "sales",
        "schema": "public",
        "table": "orders",
        "type": "table",
        "rowCountEstimate": 120000,
        "columnCount": 14
      }
    ],
    "total": 1,
    "partial": []
  }
}
```

**Errors:** the common ones, and 422 `SELECTION_TOO_LARGE` when more than 2,000 tables match (`details`: `total` and `max`). `total` is `null` when the number of matches is not known: the search was not read to its end, or some of it could not be read (`too_many_matches`, `timeout` and the other `partial` reasons). The message then says "more than 2000".

#### GET /catalog/tables/columns

The columns of one table. All four parameters are required: `connectionId`, `database`, `schema`, `table`. `database` is any database the login can read, saved on the connection or not, and matches exactly or else ignoring case. `schema` and `table` are passed to the source as given, so use the letter case the listings return.

**Response:** an array, as `GET /connections/:id/databases/:database/schemas/:schema/tables/:table/columns` gives it: `name`, `dataType`, `nativeType`, `isNullable`, `isPrimaryKey`, and where known `defaultValue`, `maxLength`, `numericPrecision`, `numericScale`, `comment`. `isKeyEnforced: false` is only on a primary key column whose engine records the key and does not enforce it (Databricks). Columns are not kept in memory. The request has 30 seconds.

#### GET /catalog/usage

**Requires:** `connections:read` and level `use`. The tables of a connection that people query, from its query history (#1349). `connectionId` is required; `days` (7-365) replaces the days of the connection.

```json
{
  "data": {
    "status": "ok",
    "days": 90,
    "tables": [{ "database": "SALES", "schema": "PUBLIC", "table": "ORDERS", "queries": 412, "people": 9 }],
    "truncated": false
  }
}
```

The step Tables of the model wizard uses it for its filter ["Queried in 90 days"](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#64-usage-and-documents-filters). The names come from past queries, so a table may no longer exist: look it up with `POST /catalog/tables/resolve` before using it.

`tables` is most queried first, at most 5,000. `status` is `off` (the switch of the connection or of the system), `needs_permission`, `not_supported` or `unavailable` (the data source did not answer), each with no tables. At most the newest 20,000 queries are counted, within 28 seconds; `truncated` says that there are more, or more tables. `days` in the answer can be fewer than asked for, when the data source keeps fewer. The answer is kept in memory for 15 minutes and nothing is stored. 10 requests per user per minute; not audited.

**Errors:** 400, 404 unknown connection or no access to it (not counted toward the limit), 429.

#### Schema discovery: table listing

One level at a time (`connections:read`):

| Route | Lists |
|---|---|
| `GET /connections/:id/databases` | Databases |
| `GET /connections/:id/databases/:database/schemas` | Schemas of a database |
| `GET /connections/:id/databases/:database/schemas/:schema/tables` | Tables and views of a schema |
| `GET /connections/:id/databases/:database/schemas/:schema/tables/:table/columns` | Columns of a table |

All four need level `use` on the connection. 400 when the connection type has no discovery; 404 unknown connection or no access to it. On a [storage connection](specs/CLOUD-STORAGE-CONNECTIONS.md#what-a-storage-connection-can-read), a database, schema or table name that leads outside what it reads is also 404. A data source that fails is 503 `CATALOG_UNAVAILABLE`, for every type, with `details.reason` `permission_denied`, `discovery_failed` or `no_warehouse`; the answer holds no text of the data source. Run `POST /connections/:id/test` to see what it says. 422 `SOURCE_NOT_DISCOVERABLE` (`details: { connectionId, reason: unity_catalog_required }`) and the reason `no_warehouse` are Databricks only, whose discovery is [switched off](specs/DATABASE-CONNECTIONS.md#databricks-discovery-switched-off): today it gets the 400.

A column has `isKeyEnforced: false` when it is in a primary key the engine does not enforce.

`GET /connections/:id/databases/:database/schemas/:schema/tables` returns, per table, `name`, `schema`, `database`, `type` (`TABLE` or `VIEW`) and optionally `rowCountEstimate`, `columnCount` (PostgreSQL) and `comment` (PostgreSQL and Snowflake, not cut).

---

### Data Imports

Upload a CSV or Excel file and turn it into queryable tables. Spec: [`docs/specs/DATA_IMPORT.md`](specs/DATA_IMPORT.md).

**Access.** An import and its runs are visible to the person who created it and to administrators, on every route below. For anyone else the import or run is 404, as an unknown id, and the list leaves it out. There is no sharing of imports: others reach the data by a grant on the [connection](#database-connections) the import made, which belongs to the person who ran the first import run and is private.

Fields of an import that depend on the caller:

- `connectionId` and `connection` are `null` before the first run, and for a caller who has no access to the connection any more. `outputTables[].connectionId` is left out likewise.
- `connection.options` (the storage options) is `null` unless the caller is an administrator.

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/data-imports/upload` | `data_imports:write` | `multipart/form-data` with `file` (`.csv`, `.xlsx`, `.xls`, at most 100 MB) and optional `name`. Creates a `draft` import; 400 unsupported type, too large or no file. Once the file is stored the import is kept, also when the client leaves. A file that cannot be read, or not within 40 seconds, is still 201: `parseResult` is then `{ type, error, errorCode }` with `file_read_too_slow`, `file_too_complex`, `file_reader_stopped` or `file_unreadable`, and `POST /data-imports/runs` can run it without a preview |
| GET | `/data-imports` | `data_imports:read` | Your own imports; an administrator gets all. Each item with `liveRun`. `page`, `pageSize` (20, at most 100), `search`, `status` (`draft`, `pending`, `importing`, `ready`, `partial`, `failed`), `sortBy` (`createdAt`, `name`, `status`, `sourceFileType`), `sortOrder` |
| GET | `/data-imports/:id` | `data_imports:read` | With `liveRun`: its live run, as `GET runs/:runId` returns it, or `null`; 404 unknown |
| GET | `/data-imports/:id/preview` | `data_imports:read` | The parse result stored at upload; `null` while the file is still looked into |
| POST | `/data-imports/:id/preview` | `data_imports:read` | Excel sheet or range preview, `{ sheetName, range?, hasHeader?, limit? }` (50, at most 200); stores nothing; 201; 400 for a CSV; 422 `FILE_TOO_COMPLEX`, `FILE_READER_STOPPED`, `FILE_READ_TOO_SLOW` after 40 seconds, `FILE_UNREADABLE` (not a workbook that can be read) or `SHEET_NOT_FOUND` (the file has no such sheet) |
| PATCH | `/data-imports/:id` | `data_imports:write` | `{ name?, config? }`: CSV options and columns, or `sheets[]` |
| DELETE | `/data-imports/:id` | `data_imports:delete` | 204. Its connection goes too when you own it and no semantic model uses it; another person's connection stays |
| GET | `/data-imports/:id/runs` | `data_imports:read` | Runs of an import, paged |
| POST | `/data-imports/runs` | `data_imports:write` | `{ importId }`. 201 with the run, which starts at once in the background. 409 `IMPORT_RUN_IN_PROGRESS` while a run of the import is live (`details.runId`); 404 unknown import |
| GET | `/data-imports/runs/:runId` | `data_imports:read` | The run; poll it to follow it; 404 |
| POST | `/data-imports/runs/:runId/cancel` | `data_imports:write` | 202 with the cancelled run; the work stops at once, also while the file is read. 409 `IMPORT_RUN_NOT_LIVE` when the run has ended |
| DELETE | `/data-imports/runs/:runId` | `data_imports:delete` | 204; failed or cancelled runs only (400) |
| POST | `/data-imports/runs/:runId/stream` | `data_imports:read` | Optional SSE view of the run; starts nothing; 404 |

Every import in a response (upload, list, get, update) has `plannedTables`: `[{ tableName, sheetName? }]`, the tables a run would make with the saved configuration, under their final names; `sheetName` is absent for a CSV file. Without a choice of sheets it lists all of them; a sheet known to have no data is left out. It is `null` when the sheets of an Excel file are not known. Two sheets never share a table: a chosen `tableName` wins over a name taken from a sheet, otherwise the earlier sheet keeps it, and the others get `_2`, `_3` ([rows and table names](specs/DATA_IMPORT.md#rows-and-table-names)). A run reads every row; blank rows at the end of a sheet are left out.

`progress` of a run is the job view (`kind: "import"`; steps `parsing`, `converting`, `uploading`, `connecting`) plus `rowsDone`, `sheetsWithoutData` (sheets that made no table because they have no data; no failure) and `unfitValues` (values the type of their column could not hold; they were left empty, and the run still completes). The columns and their counts are in the import's `outputTables[].columns[]` as `unfitValues`, absent when none; a value is never in a response. Column types are guessed from every row ([column types and values](specs/DATA_IMPORT.md#column-types-and-values)). `liveRun` of an import has the same shape:

```json
{
  "id": "r1r1r1r1-r1r1-r1r1-r1r1-r1r1r1r1r1r1",
  "importId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "status": "converting",
  "currentPhase": "converting",
  "progress": {
    "kind": "import",
    "status": "running",
    "percent": 65,
    "stepIndex": 2,
    "stepCount": 4,
    "steps": [
      { "key": "parsing", "state": "done", "done": 2, "total": 2, "errorCode": null },
      { "key": "converting", "state": "running", "done": 1, "total": 2, "errorCode": null },
      { "key": "uploading", "state": "waiting", "done": null, "total": null, "errorCode": null },
      { "key": "connecting", "state": "waiting", "done": null, "total": null, "errorCode": null }
    ],
    "startedAt": "2026-02-23T10:02:00.000Z",
    "finishedAt": null,
    "updatedAt": "2026-02-23T10:02:09.000Z",
    "startedBy": { "id": "u1u1u1u1-u1u1-u1u1-u1u1-u1u1u1u1u1u1", "name": "Lucía Fernández" },
    "errorCode": null,
    "canCancel": true,
    "canRetry": false,
    "rowsDone": 4821,
    "sheetsWithoutData": 0,
    "unfitValues": 0,
    "phase": "converting",
    "tablesDone": 1,
    "tablesTotal": 2
  },
  "config": {},
  "errorMessage": null,
  "startedAt": "2026-02-23T10:02:00.000Z",
  "completedAt": null,
  "createdByUserId": "u1u1u1u1-u1u1-u1u1-u1u1-u1u1u1u1u1u1",
  "createdAt": "2026-02-23T10:02:00.000Z",
  "updatedAt": "2026-02-23T10:02:09.000Z"
}
```

`progress.phase`, `tablesDone`, `tablesTotal` and `code` are **deprecated**: use `steps` and `errorCode`.

The stream sends `progress` (the run, first and after each change), `phase_start`, `phase_complete`, `table_start`, `table_complete`, `table_error` (only from the process doing the import), and ends with `run_complete` or `run_error`. `run_error` is `{ type, data: { code, message }, timestamp }` with `code` `import_failed`, `no_table_converted`, `file_too_complex`, `file_reader_stopped`, `file_read_too_slow` (reading the file of the run took more than 30 minutes, not counting the wait for its turn or the writes between batches; `message` says to split the file), `cancelled`, `interrupted` or `abandoned` ([details](specs/DATA_IMPORT.md#sse-streaming)).

A run that the API stopped working on (restart or crash) ends `failed` with its import and the code `interrupted`; a `pending` run of an earlier version that never started ends `abandoned` ([details](specs/DATA_IMPORT.md#interrupted-and-abandoned-runs-819)).

---

### LLM Providers

The LLM providers API allows administrators to configure and manage AI model providers backed by the database. Credentials are encrypted at rest using AES-256-GCM encryption. DB-backed providers take precedence over environment variable fallbacks.

**Supported Provider Types:**
- `openai` - OpenAI (GPT models)
- `anthropic` - Anthropic (Claude models)
- `azure_openai` - Azure OpenAI Service
- `snowflake_cortex` - Snowflake Cortex (no env var fallback)
- `databricks` - Databricks Model Serving (no env var fallback)
- `openai_compatible` - Your own server in the OpenAI API format (no env var fallback; [guide](guides/PRIVATE-MODELS.md))

#### GET /llm/providers

**Requires:** `llm_providers:read` permission - List the **enabled** providers, oldest first. Not paginated; no credentials. A caller with `llm_providers:write` also gets `model` (the name at the provider), `lastTestedAt`, `lastTestResult`, `lastTestMessage` and `lastTestChecks` of each provider; others do not. To choose a model, read [`GET /llm/models`](#llm-models).

`?scope=all` (`llm_providers:write`) lists every provider, disabled ones too, as [`GET /llm/providers/:id`](#get-llmprovidersid) returns it, each with its `models` ([shape](#llm-models)). Another value of `scope` is 400.

**Response:**
```json
{
  "data": {
    "providers": [
      {
        "id": "uuid",
        "type": "openai",
        "name": "Production OpenAI",
        "enabled": true,
        "isDefault": false,
        "model": "gpt-4o"
      }
    ]
  }
}
```

---

#### POST /llm/providers

**Requires:** `llm_providers:write` permission (Admin) - Create a new LLM provider configuration. Several providers may have the same `type`; their names are unique (upper and lower case are the same). The provider also gets one [model](#llm-models): the optional `firstModel` `{ model, name, description? }`, else the one its config names, else none. It is on, and the default, only when there was no default yet; otherwise test it and switch it on.

**Request Body (OpenAI):**
```json
{
  "name": "Production OpenAI",
  "type": "openai",
  "enabled": true,
  "isDefault": false,
  "config": {
    "apiKey": "sk-...",
    "model": "gpt-4o"
  }
}
```

**Request Body (Anthropic):**
```json
{
  "name": "Anthropic Claude",
  "type": "anthropic",
  "enabled": true,
  "isDefault": false,
  "config": {
    "apiKey": "sk-ant-...",
    "model": "claude-opus-4-6"
  }
}
```

**Request Body (Azure OpenAI):**
```json
{
  "name": "Azure GPT-4",
  "type": "azure_openai",
  "enabled": true,
  "isDefault": false,
  "config": {
    "apiKey": "your-azure-key",
    "endpoint": "https://your-instance.openai.azure.com",
    "deployment": "gpt-4o",
    "apiVersion": "2024-02-01",
    "model": "gpt-4o"
  }
}
```

**Request Body (Snowflake Cortex):**
```json
{
  "name": "Snowflake Cortex",
  "type": "snowflake_cortex",
  "enabled": true,
  "isDefault": false,
  "config": {
    "account": "your-account.snowflakecomputing.com",
    "pat": "your-programmatic-access-token",
    "model": "llama3.1-70b"
  }
}
```

**Request Body (Databricks):**
```json
{
  "name": "Databricks DBRX",
  "type": "databricks",
  "enabled": true,
  "isDefault": false,
  "config": {
    "host": "https://your-workspace.azuredatabricks.net",
    "token": "dapi...",
    "endpoint": "databricks-dbrx-instruct"
  }
}
```

**Request Body (OpenAI-compatible server):**
```json
{
  "name": "Own model server",
  "type": "openai_compatible",
  "enabled": true,
  "isDefault": false,
  "config": {
    "baseUrl": "https://models.example.internal/v1",
    "apiKey": "your-server-key",
    "headers": { "X-Gateway-Key": "your-gateway-key" },
    "structuredOutput": "json_schema"
  }
}
```

**Config Fields by Provider Type:**
| Provider | Field | Required | Description |
|----------|-------|----------|-------------|
| `openai` | `apiKey` | Yes | OpenAI API key |
| `openai` | `model` | No | Model name (e.g., `gpt-4o`) |
| `anthropic` | `apiKey` | Yes | Anthropic API key |
| `anthropic` | `model` | No | Model name (e.g., `claude-opus-4-6`) |
| `azure_openai` | `apiKey` | Yes | Azure OpenAI API key |
| `azure_openai` | `endpoint` | Yes | Azure endpoint URL |
| `azure_openai` | `deployment` | Yes | Deployment name |
| `azure_openai` | `apiVersion` | No | API version string (at most 20 characters) |
| `azure_openai` | `model` | No | Model name override |
| `snowflake_cortex` | `account` | Yes | Snowflake account identifier |
| `snowflake_cortex` | `pat` | Yes | Programmatic access token |
| `snowflake_cortex` | `model` | No | Cortex model name |
| `databricks` | `host` | Yes | Databricks workspace URL |
| `databricks` | `token` | Yes | Databricks personal access token |
| `databricks` | `endpoint` | Yes | Model serving endpoint name |
| `openai_compatible` | `baseUrl` | Yes | `http` or `https` address without a user name, password, `?` or `#`; a slash at the end is removed; link-local addresses are refused |
| `openai_compatible` | `apiKey` | No | Sent as `Authorization: Bearer` |
| `openai_compatible` | `headers` | No | At most 10 names and values; the values are masked like a key |
| `openai_compatible` | `structuredOutput` | No | `json_schema` (default), `tool` or `json_object` |
| `openai_compatible` | `sendsReasoningEffort` | No | Whether `reasoning_effort` is sent (default `false`) |
| `openai_compatible` | `maxTokensField` | No | `max_tokens` (default) or `max_completion_tokens` |

**Response:** `201 Created` — Returns the created provider object (credentials masked).

**Error Cases:**
- 400 Bad Request - Invalid config for the selected provider type (`details.fields`, such as `config.apiKey`)
- 403 Forbidden - Insufficient permissions
- 409 Conflict `PROVIDER_NAME_TAKEN` - Another provider has this name
- 409 Conflict `MODEL_NOT_TESTED` - `isDefault: true` while another model is the default: create it without, test a model, then use [`PUT /llm/default-model`](#llm-models)

---

#### GET /llm/providers/:id

**Requires:** `llm_providers:write` permission (Admin) - Get details of a specific LLM provider. Credentials are masked.

**Path Parameters:**
| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | UUID | Provider ID |

**Response:**
```json
{
  "id": "uuid",
  "name": "Production OpenAI",
  "type": "openai",
  "enabled": true,
  "isDefault": false,
  "model": "gpt-4o",
  "config": {
    "apiKey": "********",
    "model": "gpt-4o"
  },
  "lastTestedAt": "2026-03-01T10:00:00.000Z",
  "lastTestResult": true,
  "lastTestMessage": "Connection successful",
  "lastTestChecks": {
    "connection": { "status": "passed" },
    "structuredOutput": { "status": "passed" },
    "toolCalling": { "status": "passed" }
  },
  "createdAt": "2026-02-01T00:00:00.000Z",
  "updatedAt": "2026-03-01T10:00:00.000Z"
}
```

**Note:** The response is in the `{ data }` envelope. Sensitive fields of `config` (the API key, token or PAT) are returned as `********`; the object also carries `model`.

**Error Cases:**
- 404 Not Found - Provider not found
- 403 Forbidden - Insufficient permissions

---

#### PATCH /llm/providers/:id

**Requires:** `llm_providers:write` permission (Admin) - Partially update a provider configuration. All fields are optional; only provided fields are updated.

**Path Parameters:**
| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | UUID | Provider ID |

**Request Body:**
```json
{
  "name": "Updated Name",
  "enabled": false,
  "isDefault": true,
  "config": {
    "model": "gpt-4o-mini"
  }
}
```

**Secrets in `config`**, for every type: `config` replaces the stored one, but a secret sent as `********` or left out stays as it is. When the address (`baseUrl`, `endpoint`, `account`, `host`) changes, enter the secrets again, else the answer is 400. For `openai_compatible`, `apiKey: null` removes the key and `headers: {}` the headers.

**Response:** `200 OK` — Returns the updated provider object (credentials masked). After a write the server settles the default, so `isDefault` can differ from what was sent (`docs/specs/LLM-PROVIDERS.md`, "Default provider and default model"). A new `config` makes the models of the provider `needsTest: true`; they go on working. `enabled` does not switch them.

**Error Cases:**
- 400 Bad Request - Invalid update payload, a masked secret with no stored value, or another address without the secrets
- 404 Not Found - Provider not found
- 409 Conflict `PROVIDER_NAME_TAKEN` - Another provider has this name
- 409 Conflict `MODEL_IS_DEFAULT` - `enabled: false` or `isDefault: false` on the provider of the default model
- 409 Conflict `MODEL_NOT_TESTED` - `isDefault: true` without a model that is on and tested
- 403 Forbidden - Insufficient permissions

---

#### DELETE /llm/providers/:id

**Requires:** `llm_providers:delete` permission (Admin) - Delete a provider configuration.

**Path Parameters:**
| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | UUID | Provider ID |

**Response:** `204 No Content`

**Error Cases:**
- 404 Not Found - Provider not found
- 409 Conflict `MODEL_IS_DEFAULT` - The provider holds the default model: choose another default first
- 403 Forbidden - Insufficient permissions

**Note:** The provider's models are deleted with it. A request that names a provider by its type reaches the default provider of that type, else the oldest enabled one, else the environment; one that names a switched-off or deleted provider by its id fails with `PROVIDER_NOT_AVAILABLE` (409).

---

#### POST /llm/providers/:id/test

**Requires:** `llm_providers:write` permission (Admin) - Test a configured LLM provider with three checks: `connection` (a plain question to the provider's model), `structuredOutput` (a structured reply) and `toolCalling` (a function tool call). The last two use the model and effort the Data Agent would use (its `router` and `research_scope` phases). They run in order, each with at most 30 seconds and all together with at most 45, so the test ends before the [50 seconds of a request](#requests-that-take-too-long). A check that had its full 30 seconds and got no reply is `failed`. A check cut short by the shared limit, or not started because of it, is `skipped` with a message. When the connection fails, the other two are `skipped`. Answers **201**, whether the test succeeds or fails.

**Path Parameters:**
| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | UUID | Provider ID |

**Response:** `201`, whatever the outcome
```json
{
  "data": {
    "success": true,
    "message": "Connection successful",
    "checks": {
      "connection": { "status": "passed" },
      "structuredOutput": { "status": "passed" },
      "toolCalling": {
        "status": "failed",
        "message": "400 Function tools with reasoning_effort are not supported in /v1/chat/completions."
      }
    }
  }
}
```

`success` and `message` are the result of `connection` alone. Each check has a `status` (`passed`, `failed` or `skipped`) and, except for a plain pass, a `message` of at most 500 characters that never holds a credential. `toolCalling` also passes when the model takes tools only without reasoning; its `message` then says so.

For `openai_compatible`, `structuredOutputProposal` (`json_schema`, `tool` or `json_object`) is there when the configured way to ask for a structured reply failed and another one works. A provider of this type without a model has only its list of models read; the other two checks are `skipped`.

**Side Effects:**
- Updates `lastTestedAt` timestamp
- Updates `lastTestResult` (true/false) and `lastTestMessage`, the result of the connection
- Updates `lastTestChecks` with the three checks

**Error Cases:**
- 404 Not Found - Provider not found
- 403 Forbidden - Insufficient permissions

**Use Case:** Verify that a stored provider configuration works after creation or after updating credentials, and that its model can do what the agents need. While `toolCalling` fails, Deep research cannot explore the business concepts with that model.

---

#### POST /llm/providers/test

**Requires:** `llm_providers:write` permission (Admin) - Run the same three checks on settings that are not saved. Nothing is stored. Answers **201**, whether the test succeeds or fails.

**Request Body:**
```json
{
  "type": "openai_compatible",
  "config": { "baseUrl": "https://models.example.internal/v1", "apiKey": "********" },
  "model": "my-model",
  "providerId": "uuid"
}
```

| Field | Required | Description |
|-------|----------|-------------|
| `type` | Yes | Provider type |
| `config` | Yes | As in a new provider |
| `model` | No | Exact name of the model to test. Without it: the one of `config`, else the default of the type. For `openai_compatible` without it, only the server's list of models is read (no model is called) and the other two checks are `skipped` |
| `providerId` | No | The stored provider that is being edited. A secret sent as `********` or left out is then the stored one, as long as the address is the stored one |

**Response:** `201`, as `POST /llm/providers/:id/test`:
```json
{
  "data": {
    "success": true,
    "message": "Connection successful",
    "checks": {
      "connection": { "status": "passed" },
      "structuredOutput": {
        "status": "failed",
        "message": "HTTP 400. The server did not accept the request. It works with \"tool\": choose that for structured replies."
      },
      "toolCalling": { "status": "passed" }
    },
    "structuredOutputProposal": "tool"
  }
}
```

**Error Cases:**
- 400 Bad Request - Invalid config, a masked secret with no stored value, another address without the secrets, or another type than the stored provider's
- 403 Forbidden - Insufficient permissions
- 404 Not Found - No provider with this `providerId`

---

#### LLM models

The registered models of the providers and the one default (#1390). Rules: [`docs/specs/LLM-PROVIDERS.md`](specs/LLM-PROVIDERS.md), "Default provider and default model" and "Tested models". Data Agent answers run on them ([DATA_AGENT.md](specs/DATA_AGENT.md)).

| Method | Path | Permission | Answer |
|---|---|---|---|
| GET | `/llm/providers/:id/models` | `llm_providers:write` | 200 `{ models: [model] }`, in order |
| POST | `/llm/providers/:id/models` | `llm_providers:write` | 201, the model. Body `{ model, name, description?, steps?, contextWindow?, prices?, testToken?, test? }` |
| PATCH | `/llm/providers/:id/models/:modelId` | `llm_providers:write` | 200, the model. Body: any of `name`, `description`, `steps`, `position`, `enabled`, `contextWindow`, `prices`, `testToken`, `test`; `null` clears `description`, `steps`, `contextWindow` and `prices` |
| DELETE | `/llm/providers/:id/models/:modelId` | `llm_providers:delete` | 204 |
| POST | `/llm/providers/:id/models/:modelId/test` | `llm_providers:write` | 201 as [the provider test](#post-llmprovidersidtest), whatever the outcome; stored on the model |
| POST | `/llm/providers/:id/models/test` | `llm_providers:write` | The same for `{ model, steps? }` that is not saved; stores nothing; `testToken` when all three checks passed, else for `openai_compatible` possibly `structuredOutputProposal` |
| PUT | `/llm/default-model` | `llm_providers:write` | 200, the model. Body `{ modelId }`. Its provider becomes the default provider. No grant changes: the old default stays with administrators and those it is [shared with](#sharing) |
| GET | `/llm/models` | Any signed-in user | 200 `{ models: [{ id, name, description, provider: { id, name }, isDefault, webSearch }], available, defaultWebSearch }`: the models that are on, of providers that are on, that you may use: the default one and those [shared](#sharing) with you, a group of yours or everyone; every one for an administrator. Read at each call. `available` is `true` when a question of yours finds something to answer with: a model of the list or, when it is empty, the environment variables or a provider without a registered model. It says nothing of which. `webSearch` is whether the provider of the model can [search the web](specs/DATA_AGENT.md#web-search) (`openai`, `anthropic`, `azure_openai`). `defaultWebSearch` is the same for what a question of yours runs on when it names no model; `false` when nothing answers |
| GET, PUT, DELETE | `/llm/models/:id/access` | `llm_providers:write` | Who can use a model: [Sharing](#sharing) |

**A model:**
```json
{
  "data": {
    "id": "uuid",
    "providerId": "uuid",
    "model": "model-large",
    "name": "Large",
    "description": "For hard questions",
    "enabled": false,
    "isDefault": false,
    "sharedWith": "administrators",
    "steps": { "router": { "model": "model-small", "reasoningLevel": "low", "temperature": 0 } },
    "position": 1,
    "contextWindow": 200000,
    "prices": { "inputPerMTok": 1.5, "cachedInputPerMTok": 0.15, "outputPerMTok": 6 },
    "lastTestedAt": null,
    "lastTestResult": null,
    "lastTestMessage": null,
    "lastTestChecks": null,
    "needsTest": true,
    "createdAt": "2026-12-29T10:00:00.000Z",
    "updatedAt": "2026-12-29T10:00:00.000Z"
  }
}
```

- `model` (at most 200 characters) is the exact name at the provider: the deployment for Azure OpenAI, the endpoint for Databricks. It cannot be changed. `name` has at most 100 characters, `description` 200. An unknown field in a body is 400.
- `sharedWith` is whom the [grants](#sharing) of the model reach: `administrators` (no grant), `some` (people or groups) or `everyone`. It says nothing of the default model, which everyone may use: read `isDefault` for that. `GET .../access` has the names.
- `steps` has settings per step of the Data Agent (`router`, `planner`, `sql`, `repair`, `verifier`, `explainer`, `chart`, `research_scope`, `research_reflect`, `research_investigate`): `model`, `reasoningLevel`, `temperature`, and for Azure OpenAI `lookupModel`. Sent, they replace all stored ones.
- `needsTest` is false only while the last test passed all three checks on the model, steps and provider configuration as they are now. `lastTestResult` is the connection alone.
- **The test** runs with the given model and steps, not with the model of the provider: the structured reply with the `router` step, the tool call with `research_scope`.
- **`testToken`** proves a passed test for 15 minutes when the same provider configuration, model and steps are saved. One that does not fit counts as no test. **`test: true`** runs the test in the request, unless a token fits.
- **A new model is off**, unless it passed its test and no model is the default yet: then it is on and the default. With `test: true` a model that fails is stored too, off, with the result.

**Error Cases:**
- 400 Bad Request - Invalid body; `lookupModel` on another type than Azure OpenAI; a test while the configuration of the provider cannot be read
- 404 Not Found - Unknown provider or model
- 409 Conflict `MODEL_EXISTS` - The provider has a model with this name at the provider
- 409 Conflict `MODEL_NOT_TESTED` - Switching on, or making the default, a model with `needsTest: true` (`details.checks` when the test ran in this request; nothing is changed). For the default also when the model or its provider is off
- 409 Conflict `MODEL_IS_DEFAULT` - Switching off or deleting the default model
- 409 Conflict `MODEL_USED_BY_STEPS` - Deleting a model that a step of another model uses (`details.models: [{ id, name }]`)
- 422 Unprocessable Entity `STEP_MODEL_UNKNOWN` - A step names a model that is not registered on this provider (`details.steps: [{ step, model }]`), also in a test, which then calls nothing. A name the model has stored already may stay
- 429 Too Many Requests `RATE_LIMITED` - Over 10 model tests per person per minute, all four routes that run one together (`details.retryAfterSeconds`); `TOKEN_BUDGET_EXCEEDED` at the daily cap
- 504 Gateway Timeout `REQUEST_TIMED_OUT` - Longer than 50 seconds

Audited `llm_model.created`, `updated`, `enabled`, `disabled`, `deleted`, `default_changed` and `tested`: ids, field names and outcomes only.

---

### Semantic Models

Lists and details carry your [`access`](#access-in-lists-and-details) to each item; sharing is the [Share API](#sharing).

Full reference: [`docs/specs/SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md). This section covers the run report and failure behaviour (SMQ.2), the Ossie schema check (SMQ.4), the Ossie 0.3 export (SMQ.17) and import, import, export and validate (SMQ.15) and domains (SMQ.19).

Every stored model is validated against the vendored official Ossie 0.1.1 JSON Schema (tag `osi-0.1.1-rc1`) after normalization: the root `version: "0.1.1"` is added and Knecta-only values (`data_type`, `is_primary_key`, `sample_data`, relationship `column_types`, `source`, `confidence`, `overlap_ratio`, dataset `label`) are stored in `custom_extensions` as `{ "vendor_name": "COMMON", "data": "{\"knecta\":{...}}" }`.

**Access to the model.** Every route below also needs a level on the model: reads and drift `use`; writes and the traces of a run `edit`; deletion `owner` ([rules](specs/ACCESS-CONTROL.md#7-semantic-models)). No access is the 404 of an unknown id, before any rate limit; a level too low is 403 `ACCESS_LEVEL_REQUIRED`. The list is filtered. Whoever makes a model owns it. `SEMANTIC_MODEL_NAME_TAKEN` counts every model of the platform, so it tells that the name exists.

**The connection rule.** Without `use` on a connection the model reads, an editor changes texts, renames, accepts and rejects only. Anything that changes the structure or reads the data source is **403 `CONNECTION_ACCESS_REQUIRED`** with `details: { sourceKeys }` (keys only). A single write is judged on the connections of the datasets concerned; regeneration and drift need all. [What counts as text](specs/ACCESS-CONTROL.md#what-counts-as-text). `GET /semantic-models/:id` answers `access.canReadWarehouse`, and from level `edit` also `access.missingSources: [{ sourceKey, connectionName, ownerName }]` (display name, never an email). Everyone who reads a model sees the names of its connections.

**Runs.** Reading a run needs `use` on its model; traces, cancel, stream and delete need `edit`. A run without a model belongs to the person who started it, and to administrators. An unknown run and a run you cannot reach are the same 404. A run that failed unexpectedly reads `The run ended because of an unexpected error; the log of the server names its kind`. Background jobs keep the rights checked when they started, except a workbook import, which is judged again when it writes.

**Access to a connection you name.** Every way to name a connection needs level `use` on it, also one the model already reads: `selection`, `sourceMap`, `defaultSource`, `connectionId` and `datasetSource` in the routes of this section. Without it the answer is the 404 of an unknown connection, next to the `connections:read` permission (403). A `sourceKey` is not checked this way.

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/semantic-models`, `/semantic-models/:id` | `semantic_models:read` | Each model carries `sources` (see "Sources and runs" below); list filter `?connectionId=` matches any source. Each model carries `specVersion`, `specValid`, `specProblems` (`[{ pointer, message }]`) and `specValidatedAt`; all `null` before the first validation. `GET /semantic-models/:id` also returns `lastRun: { id, outcome, failedTables } \| null` and `failedTables: [{ table, reasonCode, message, runId }]` (outstanding failed tables of all completed runs, SMQ.16). Both carry `hasGenerationContext` (SMS.1), never the context text |
| DELETE | `/semantic-models/:id` | `semantic_models:delete` | **202** with the model in `status: "deleting"` and its [`deletion`](#deleting-a-semantic-model-826); it is deleted in the background, with its runs and their traces. 404 unknown model. Nothing is deleted on 409 `SEMANTIC_MODEL_IN_USE` (an ontology of any status uses the model; `details: { ontologies: [{ id, name }], hidden }`, only ontologies you have access to, `hidden` counting the others; delete those first), `RUN_IN_PROGRESS` (a run is pending or running; `details.runId`) or `SEMANTIC_MODEL_DELETING` |
| POST | `/semantic-models/:id/deletion/continue` | `semantic_models:delete` | Go on with a stopped deletion, at its first step that is not done. No body. **202** as for `DELETE`. 404 unknown model, or one that is not being deleted; 409 `DELETION_RUNNING` |
| GET | `/semantic-models/:id/context` | `semantic_models:read` | 200 `{ semanticModelId, context (joined text, or null), parts: [{ id, kind: text\|file\|sql, title, text, addedBy: { id, name } \| null, addedAt, fileName, mime, bytes, pages, pagesWithoutText, chars, words, readStatus: read\|partial\|unreadable \| null, readCode, sections: { total, general, targeted } }], length, createdBy: { id, name } \| null, updatedBy: { id, name } \| null, updatedAt, modelVersion, limits: { maxPdfMb, maxPages, maxFiles } }`; 404 unknown model. `context` is the whole saved context as one text; an AI step on the model reads all of it, or [a part of a large one](specs/SEMANTIC-MODELS.md#what-a-model-call-gets): the parts separated by a blank line, a file or SQL part preceded by `### File: <title>`, parts without text left out. For typed text the file fields and `words` are null; for a file read in the browser only `words` is set. Files [uploaded and not saved](#context-files) are not listed. `sections` counts the pieces the text of a part is split into, and those that name no table (`general`) or at least one (`targeted`): a typed text is one general section, a file that could not be read has none. No route returns their text. What a model call reads of a large context: [Generation context](specs/SEMANTIC-MODELS.md#what-a-model-call-gets) |
| GET | `/semantic-models/:id/context/sections/:sectionId` | `semantic_models:read` | One section of the context. 200 `{ id, partId, title, fileName, kind, heading: string\|null, pageFrom, pageTo, text }`; 404 `CONTEXT_SECTION_NOT_FOUND` when the text was split again or removed |
| PUT | `/semantic-models/:id/context` | `semantic_models:write` | Body `{ parts: [{ id?, kind?: text\|file\|sql, title? (≤ 500), text? }] }` (the whole list, in order) or `{ context }` (one text part), not both; `[]` or `""` clears. Without `id`, `kind` and `text` are required. `{ id }` without `text` keeps that stored part exactly as it is (other fields ignored), or saves a file you uploaded with `staged=true`; a stored part left out is deleted, an unsaved upload left out is not touched. A part sent with its `id` keeps `addedBy` and `addedAt`; other text for a file part drops its file facts. No length limit (20 MB [transport limit](#generation-context-size)); text is stored as sent and a part with only white space is left out (an unreadable file sent with blank text is kept). `If-Match` model version required: 428 absent, 409 `MODEL_VERSION_STALE`; 400 invalid body or text that cannot be stored; 404 unknown model or `CONTEXT_FILE_NOT_FOUND` (an entry without text names no part and no upload of yours); 409 `CONTEXT_FILE_READING`, `CONTEXT_FILE_LIMIT`, `SEMANTIC_MODEL_DELETING`; 413 `PAYLOAD_TOO_LARGE`. 200 the GET shape plus `changed`; a change raises `modelVersion`, the same context changes nothing. Audited `semantic_model.context_updated` (`semanticModelId`, `source`, `parts`, `length`, `previousLength`, `cleared`, `modelVersion`, `filesAdded` when uploads were saved); the text is never logged or audited. 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)); 503 `BULK_TIMEOUT` when the write takes too long; nothing is changed after either |
| POST | `/semantic-models/:id/context/files` | `semantic_models:write` | [Upload a context file](#context-files). Query `staged=true\|false` (default `false`); `multipart/form-data` field `file`. **202** `{ fileId, jobId, progress }`. 400, 404, 409 `CONTEXT_FILE_LIMIT`, `SEMANTIC_MODEL_DELETING`, 413 `PAYLOAD_TOO_LARGE`, 422 `UNSUPPORTED_TYPE`, 429 `RATE_LIMITED` |
| GET | `/semantic-models/:id/context/files/:fileId` | `semantic_models:read` | [Status of a file](#context-files). 200; 404 `CONTEXT_FILE_NOT_FOUND` |
| DELETE | `/semantic-models/:id/context/files/:fileId` | `semantic_models:write` | Remove it. **204**; 404 unknown model or `CONTEXT_FILE_NOT_FOUND`; 409 `SEMANTIC_MODEL_DELETING`; 503 `BULK_TIMEOUT`; 504 `REQUEST_TIMED_OUT` |
| POST | `/semantic-models/:id/context/impact` | `semantic_models:write` | What a changed context would touch, before it is saved (#1341). Body `{ parts }`, the whole list as the `PUT` takes it. 200 `{ changes: [{ kind, partId, title, everything, datasets, metrics }], everything, datasets, metrics, unchanged }`. `kind` is `note_added`, `note_changed`, `note_removed`, `file_added`, `file_removed` or `file_replaced` (other content or another name, or a removed and an added file of the same name, without case); `partId` is the stored part, null for an added one. Only the sections with a changed line count, old and new: `datasets` are those over the tables they name, `metrics` those whose formula uses one, in the order of the model. `everything: true` for a changed note, or a changed section about no table in particular: the lists then hold every dataset and metric. A section about tables of the schemas that the model does not have touches nothing, nor do white space (the indentation of a YAML file counts), line ends, a page break, the title of a note, or the same file again: the change is listed with empty lists. A section about a table that is in no listing is general. Another order alone gives `changes: []` with `unchanged: false`. `unchanged` is true when the `PUT` would write nothing. Works in code with the names of the model as it is now; writes nothing, calls no model, not audited. 400, 404 (also `CONTEXT_FILE_NOT_FOUND`), 409 `CONTEXT_FILE_READING`, `CONTEXT_FILE_LIMIT`, `SEMANTIC_MODEL_DELETING`, 413, 429 `TOO_MANY_REQUESTS` over 30 per user per minute, 504 `REQUEST_TIMED_OUT`. Save with the `PUT`, then update with a run of scope `context_change` |
| POST | `/semantic-models/context/measure` | `semantic_models:read` | Size of a context. Body `{ parts }` or `{ text }`, `provider?`, `tables?`, `columns?`. 200 `{ characters, tokensEstimate, estimateMethod: "characters_per_4", modelWindowTokens, share, fitsOneCall, mode, limits: { windowTokens, windowKnown, wholeTokens, callTokens }, perRunCalls, perRunTokensEstimate }`; `mode` is `whole`, `selected` or null (no window known); `limits` is for the smallest window, or the assumed 120,000 (`windowKnown: false`). The window fields are null when unknown, the per-run fields without `tables` and `columns`. Stores nothing, calls no model, not audited. 400, 413. See [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#measure) |
| GET | `/semantic-models/:id/evidence/summary` | `semantic_models:read` | What runs read from [views, SQL files and query history](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#55-the-run) (a `query_history` source is one per connection). 200 `{ semanticModelId, claims, sources: [{ sourceKind: view\|sql_file\|query_history, sourceKey, connectionId, partId, title, status: read\|partial\|failed\|skipped, code, statementsRead, statementsParsed, failed, claims, runId, durationMs, readAt }] }` (the last read of each source; `claims` are counts by kind; counts and codes only; empty when no run has read SQL; files removed from the context are left out); 404. Not audited. |
| POST | `/semantic-models/runs` | `semantic_models:generate` and `connections:read` | Create **and start** a generation run, 201 with its `progress` (see "Sources and runs" below and [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#api-endpoints)). Body `{ draftId }` alone starts from a [draft](#drafts-of-new-models). Else the context is at most one of `contextParts: [{ kind: text\|file\|sql, title, text }]`, `context` and `instructions` (older name); no length limit (20 MB transport limit). 400 invalid body, more than one of the three, or text that cannot be stored; 409 `SEMANTIC_MODEL_NAME_TAKEN`, `RUN_IN_PROGRESS` (`details.runId`) or `LLM_NOT_CONFIGURED`; 413 `PAYLOAD_TOO_LARGE`. It becomes the context of the new model |
| GET, POST, PATCH, PUT, DELETE | `/semantic-models/drafts` and below | `semantic_models:generate` | [Drafts of new models](#drafts-of-new-models) |
| PATCH | `/semantic-models/:id` | `semantic_models:write` | A `model` body runs the structural checks first (a broken [`number_format`](specs/NUMBER-FORMATS.md#in-the-semantic-model) is 422 `MODEL_INVALID` with `details.problems`): 422 `{ message: "Semantic model validation failed", details: { fatalIssues, warnings } }`. Then it is normalized and validated: 422 `OSSIE_SCHEMA_INVALID` with `details: { specVersion, problems: [{ pointer, message }], truncated }`. Nothing is saved on either. With a `model`, 503 `BULK_TIMEOUT` when the write takes too long: nothing is changed. A success response adds `validation.normalization` and, only with a `model`, `ontologiesOutOfDate`: `[{ id, name, builtFromVersion }]`, the ontologies of the model whose graph does not match the stored document (told by the stored hash, not the version), by name; `[]` when there are none. Only ontologies you have access to are listed; `ontologiesOutOfDateHidden` counts the others. Both are absent when the list could not be read, which means unknown: the model is saved all the same. A new or changed query dataset in `model` is checked as in an import (422 `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `QUERY_TOO_LONG`, `PRIMARY_KEY_REQUIRED`, `QUERY_DATASETS_DISABLED`, also `SOURCE_REQUIRED`, `SOURCE_NOT_DISCOVERABLE`; `details { problems, truncated }`) |
| POST | `/semantic-models/validate` | `semantic_models:write` | 200 `{ isValid, fatalIssues, fixedIssues, warnings, specVersion, specValid, problems, truncated, normalization }`; saves nothing |
| GET | `/semantic-models/:id/yaml` | `semantic_models:read` | 200 `{ yaml, name, specVersion, specValid, problems }`; the YAML editor's read. Delegates to the export code (stored 0.1.1 shape) and is not refused when the document does not conform. Not audited |
| GET | `/semantic-models/:id/export?format=yaml\|json&spec=0.1.1\|0.3` | `semantic_models:read` | Attachment in the stored 0.1.1 shape or the Ossie 0.3.0.dev0 export shape; audited `semantic_model.exported`; see below |
| GET | `/semantic-models/excel/template` | `semantic_models:read` | A blank Excel workbook as an attachment; see [Excel workbook](#excel-workbook-of-a-semantic-model-1261) |
| POST | `/semantic-models/:id/excel/export` | `semantic_models:read` | 202: write the model as an Excel workbook in the background; see [Excel workbook](#excel-workbook-of-a-semantic-model-1261) |
| POST | `/semantic-models/excel/check`, `/semantic-models/excel/import` | `semantic_models:write`, `connections:read` | 202: check a filled workbook, then create a new model from it; see [Excel workbook](#excel-workbook-of-a-semantic-model-1261) |
| GET | `/semantic-models/excel/jobs/latest`, `.../excel/jobs/:jobId`; POST `.../excel/jobs/:jobId/cancel` | `semantic_models:read` | The caller's own jobs of new models from a workbook |
| POST | `/semantic-models/document/check`, `/semantic-models/document/import`, `/semantic-models/:id/document/check`, `.../:id/document/import` | `semantic_models:write` (a new model also `connections:read`) | 202: check and import a YAML or JSON document in the background; see [Documents in the background](#yaml-and-json-documents-in-the-background-1536) |
| GET | `.../document/jobs/latest`, `.../document/jobs/:jobId`; POST `.../cancel` (also under `/:id`) | `semantic_models:read` | The caller's own document jobs |
| POST | `/semantic-models/:id/excel/check`, `.../excel/import` | `semantic_models:write` | 202: check an edited workbook, then apply it, in the background; see [Excel workbook](#excel-workbook-of-a-semantic-model-1261) |
| GET | `/semantic-models/:id/excel/jobs/latest`, `.../jobs/:jobId`, `.../jobs/:jobId/file`; POST `.../jobs/:jobId/cancel` | `semantic_models:read` | The caller's own Excel jobs and the workbook of an export |
| POST | `/semantic-models/:id/import` | `semantic_models:write` | Import an Ossie 0.1.1 or 0.3.0.dev0 document, `replace` or `merge`, with `dryRun`; `If-Match` required to apply; audited `semantic_model.imported`; see below |
| POST | `/semantic-models/import` | `semantic_models:write` and `connections:read` | A new model from an Ossie document, with `dryRun`; 200 dry run, 201 created; audited `semantic_model.created_from_file`; see below |
| POST | `/semantic-models/:id/validate` | `semantic_models:write` | Validate against Ossie and Knecta's checks; no body checks and stores the stored model's result; see below |

##### GET /semantic-models/:id/ontologies

The ontologies that use a model (OSL.1), and which of their concepts read each table. `semantic_models:read` and level `use`; no access or an unknown id is 404. Read only: no warehouse statement, no model call, not audited, and never a description, expression or query text.

```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "name": "Sales",
        "status": "ready",
        "graph": "current",
        "canEdit": true,
        "dataAgentEnabled": true,
        "concepts": { "total": 4, "withData": 3 }
      }
    ],
    "hidden": 1,
    "tables": [
      { "dataset": "orders", "concepts": [{ "ontologyId": "uuid", "name": "order", "displayName": "Order" }] },
      { "dataset": "regions", "concepts": [] }
    ]
  }
}
```

| Field | Content |
|---|---|
| `items` | The ontologies on the model that you can reach, by name, of any status. `graph` as in [`data-link`](#get-ontologiesiddata-link). `canEdit`: level `edit` on the ontology and `ontologies:write` |
| `items[].concepts` | `total`: entity concepts that are not calculated. `withData`: those of them whose mapping status is `mapped` or `partial` |
| `hidden` | How many other ontologies use the model: a count, never a name |
| `tables` | Every dataset of the stored model, with the concepts of the ontologies in `items` whose stored mapping reads it (`[]` when none does) |

Without `ontologies:read`, `items` and `tables` are empty and `hidden` counts every ontology on the model.

##### Deleting a semantic model (#826)

Every model in the list and detail carries `deletion`: `null` unless its status is `deleting`. The list filter accepts `status=deleting`. Poll `GET /semantic-models/:id` until it answers **404**: the model is gone. It cannot be cancelled. While it is being deleted, every other write, run or AI step on the model, and `POST /ontologies` on it, answers 409 `SEMANTIC_MODEL_DELETING`; reads still answer.

`DELETE /api/semantic-models/{id}` → 202 (other model fields left out):

```json
{
  "data": {
    "id": "uuid",
    "status": "deleting",
    "deletion": {
      "kind": "semantic_model_deletion",
      "status": "running",
      "percent": 2,
      "stepIndex": 2,
      "stepCount": 4,
      "steps": [
        { "key": "take_out_of_use", "state": "done", "done": null, "total": null, "errorCode": null },
        { "key": "delete_review", "state": "waiting", "done": null, "total": null, "errorCode": null },
        { "key": "delete_runs", "state": "waiting", "done": null, "total": null, "errorCode": null },
        { "key": "delete_model", "state": "waiting", "done": null, "total": null, "errorCode": null }
      ],
      "startedAt": "2026-12-25T10:00:00.000Z",
      "finishedAt": null,
      "updatedAt": "2026-12-25T10:00:00.000Z",
      "startedBy": { "id": "uuid", "name": "María López" },
      "errorCode": null,
      "canCancel": false,
      "canRetry": false
    }
  }
}
```

`done` and `total` count rows and are null until a step is counted. A step is tried 3 times for a passing failure; then `status` is `stopped`, `errorCode` `database_error` or `internal`, `finishedAt` when it stopped and `canRetry` true: use `deletion/continue`. A deletion whose API process ended is resumed by the API itself. See [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#4-delete-semantic-model).

- `lastRun.outcome` is `completed`, `completed_with_warnings`, `failed`, `interrupted`, `abandoned` ([runs ended by the API](specs/SEMANTIC-MODELS.md#interrupted-and-abandoned-runs-819)) or `null` (no report); `failedTables` is `[{ table, sourceKey?, database?, reasonCode, message }]` with `reasonCode` one of `discovery_failed`, `llm_error`, `llm_key_refused`, `invalid_response`, `unknown_error`.
- Fatal structural checks: a relationship to a missing dataset, relationship or primary-key columns that name no field, duplicate dataset, field, relationship or metric names, a `primary_key` that is not an array. A column that differs from a field only in letter case is fixed automatically.
- `GET /semantic-models/runs/:runId`, `POST /semantic-models/runs/:runId/cancel` and `GET /semantic-models/:id/runs` return `cachedTokens` (prompt tokens read from the provider's cache, or `null`) and `report` on each run (`null` on runs recorded before SMQ.2): `{ version: 1, outcome, datasets: { selected, generated, failed[] }, relationships, metrics, validation: { fatal, warnings, autoFixes }, review: { ran, skippedReason?, findings }, phases[] }`, and `numberFormats: { fields, metrics, dropped }` (number formats [proposed](specs/NUMBER-FORMATS.md#proposed-at-generation) and kept, and proposals dropped; counts only, absent on older reports). `metrics` has `checks: { passed, inconclusive, failed, notChecked }`, every checked metric whether kept or not, and `ran`, how many of them the warehouse ran or refused; in `evidence.sources[]` a SQL file that was read has `sourceKeys`, the sources whose tables it names (#1350; all absent on older reports).
- `POST /semantic-models/runs/:runId/stream` (SSE, `semantic_models:generate`) only **shows** a run; it starts nothing, any number of clients may attach and none is needed. It sends `run_start`, `run_progress` `{ status, progress }` (now and on every change), the node events while the API process that runs the run is the one asked, and one final event: `run_complete` `{ semanticModelId, tokensUsed, failedTables, report, duration }`, `run_error` `{ message, report, code, details? }` (`code` is `progress.errorCode`) or `run_cancelled` `{ message }`. An ended run gets its final event and the stream closes. A model with a fatal issue, structural or Ossie schema (`validation.fatal` entries `Ossie schema: <pointer> <message>`), ends the run `failed` and **no `ready` model is saved**. A run does not survive a restart of its API process: it ends `failed` with `report.outcome` `interrupted` ([details](specs/SEMANTIC-MODELS.md#background-runs-821)).
- The report of a regeneration names in `regeneration.outOfDateOntologies` only the ontologies you have access to; `regeneration.outOfDateOntologiesHidden` counts the others, and those deleted since. So in every answer with a run and in the last event of the stream.
- A failed run without a code of its own (`progress.errorCode` `internal`) has a fixed `errorMessage`, and the same sentence in `report.validation.fatal`, never the text of the error.
- `POST /semantic-models/runs/:runId/cancel` (`semantic_models:generate`) answers **202** with the run, `cancelled` at once; its work stops shortly after, no model is saved and it has no report. **409 `RUN_ENDED`** for a run that has already ended, which stays as it is; 404 unknown run.

`pointer` is a JSON Pointer into the document; `message` never contains a value from it. Models stored before SMQ.4 are converted once with `node scripts/backfill-semantic-model-extensions.mjs [--dry-run]`.

#### Sources and runs (#638)

Spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#sources-of-a-model-638).

Models carry `sources: [{ key, connectionId, connectionName, dbType, databaseName }]`, first source first (`databaseName` may be null). `connectionId` and `databaseName` on a model or a run are **deprecated**: they hold the first source and are kept for one release. `GET /semantic-models?connectionId=` matches a model with any source on that connection.

**POST /semantic-models/runs** creates a generation run. **Permissions:** `semantic_models:generate` and `connections:read`.

```json
{
  "name": "Sales",
  "description": "Orders and customers",
  "selection": [{ "connectionId": "uuid", "database": "shop", "schema": "public", "table": "orders" }],
  "instructions": "optional, no length limit (or contextParts, or context)",
  "dataImportId": "optional uuid"
}
```

`{ "draftId": "uuid" }`, with no other field, starts from a [draft](#drafts-of-new-models) instead. Otherwise `name` is required (at most 255 characters); `description` is optional (at most 1,000). The older body is deprecated and still accepted: `{ name, connectionId, databaseName, selectedSchemas, selectedTables: ["schema.table"], ... }`. Send `selection` or these four fields, not both.

201 returns the run, already started (`status: executing`), with `progress`, `selection` (`[{ connectionId, database, schema, table }]`) and `description` (null when none was given). The other run routes return these fields too.

**Progress of a run.** `progress` is the [progress view of a background job](specs/SEMANTIC-MODELS.md#progress-of-a-run) (step keys and codes there), plus `errorDetails`, `failedTables`, `tokensUsed` and, with several connections, `relationships`:

```json
{
  "kind": "generate", "status": "running", "percent": 41, "stepIndex": 2, "stepCount": 6,
  "steps": [
    { "key": "profile_tables", "state": "done", "done": 4, "total": 4, "errorCode": null },
    { "key": "describe_datasets", "state": "running", "done": 2, "total": 4, "errorCode": null },
    { "key": "prove_relationships", "state": "waiting", "done": null, "total": null, "errorCode": null },
    { "key": "suggest_domains", "state": "waiting", "done": null, "total": null, "errorCode": null },
    { "key": "check_metrics", "state": "waiting", "done": null, "total": null, "errorCode": null },
    { "key": "verify_and_save", "state": "waiting", "done": null, "total": null, "errorCode": null }
  ],
  "startedAt": "2026-01-15T10:00:00.000Z", "finishedAt": null, "updatedAt": "2026-01-15T10:01:10.000Z",
  "startedBy": { "id": "uuid", "name": "Lucía Herrera" }, "errorCode": null, "canCancel": true, "canRetry": false,
  "errorDetails": null, "failedTables": [], "tokensUsed": { "prompt": 5200, "completion": 900, "total": 6100 }
}
```

Deprecated, kept for one release and derived from the steps: `progress.currentStep`, `currentStepLabel`, `profiledTables`, `completedTables`, `totalTables` and `percentComplete`. `partialModel` is no longer stored.

The name check is made here only, against existing models. There is no database constraint: renames and existing duplicates are not affected, and two runs at the same time can still end with one name.

`GET /semantic-models/runs/:runId` also returns `contextParts` (`[{ id, kind: text|file|sql, title, text, fileName, mime, bytes, pages, pagesWithoutText, chars, readStatus, readCode }]`; `id` is `null` on an older run; a file that could not be read is listed with its `readCode`). After the run saved its model these are the model's parts while its context is still what the run read, else `null`; `null` also when the run stored none. The creation answer and the run lists leave it out.

`GET /semantic-models/runs` (`semantic_models:read`) lists the runs of every model, newest first. Query: `page` (default 1), `pageSize` (default 20, no maximum) and `status` (`pending`, `planning`, `executing`, `completed`, `failed`, `cancelled`); another value is 400. It answers `{ items, total, page, pageSize, totalPages, runs }`; `runs` is deprecated and holds the same list as `items`. Each run also has its `semanticModel` (`id`, `name`, or `null`). `GET /semantic-models/:id/runs` is not paged: `data` is the array of the runs.

`GET /semantic-models/runs/:runId`, `GET /semantic-models/runs` and `GET /semantic-models/:id/runs` (`semantic_models:read`) add to each run:

- `sources: [{ key, connectionId, connectionName, dbType, databaseName }]`, one per connection and database, in the order of the run's tables; derived like `selection` for an older run. `key` is that of the source of the run's model that reads it, `null` when the run has no model or the model has no such source; two databases read through one source share its key. `connectionName` and `dbType` are `null` when the connection was deleted, or when the model of the run does not have it and you may not use it. Names only, as in the `sources` of a model.
- `contextSummary: { parts, files, characters }`: counts, never the text. `files` are the parts that are files; `characters` is the length of the joined text the AI read. All are 0 for a run without a context. `parts` and `files` are `null` when the run recorded its context as one text only (a regeneration, or a run from before #642).

| Status and code | When |
|---|---|
| 400 | Invalid body; `selection` together with the older fields; data import not `ready` or its connection not selected |
| 403 | Missing `semantic_models:generate` or `connections:read` |
| 404 | A connection or the data import does not exist |
| 409 `SEMANTIC_MODEL_NAME_TAKEN` | A semantic model already has the name, compared trimmed and without case. No run is created |
| 409 `RUN_IN_PROGRESS` | You already have a live run with this name (`details: { runId }`); follow it. No run is created |
| 409 `LLM_NOT_CONFIGURED` | There is no AI provider, or a setting of the default one is missing. No run is created and a draft stays. A run whose provider goes away later ends with the code `llm_not_configured` ([codes of a run](specs/SEMANTIC-MODELS.md#progress-of-a-run)) |
| 422 `SELECTION_TOO_LARGE` | Over 2,000 tables or 20 connections (`details: { limit: tables\|connections, max }`) |
| 422 `SOURCE_NOT_DISCOVERABLE` | A connection cannot list tables, or was never tested successfully (`details: { connectionId, reason: no_discovery\|not_tested }`). A data import connection needs no test |

A run over more than one source (connection and database) produces one model. Each table is read on its own connection; a source that cannot be read fails only its own tables (`discovery_failed`). With several sources, `report.sources` is `[{ sourceKey, tables, failedTables, durationMs }]`, failed tables and progress events carry `sourceKey`, and a metric over several sources is kept as `not_checked` with `cross_source_metric`. Relationships between connections are found and proven by their own step, with the stream event `relationship_checked`, `progress.relationships` and `report.relationships.crossSource` ([spec](specs/SEMANTIC-MODELS.md#relationships-between-connections-645)). Questions that need several sources are described in [`DATA_AGENT.md`](specs/DATA_AGENT.md), section 18.

`DELETE /semantic-models/runs/:runId` (`semantic_models:delete`) deletes a `failed` or `cancelled` run: 204; 400 for a run in another status; 404 unknown run. Audited `semantic_models:run:delete`.

A route that needs the connection of a model (rechecks, remap, drafts, drift, regeneration, verified queries and the like) answers 409 `MODEL_SOURCE_MISSING` when the model has none.

#### GET /semantic-models/:id/export

Export a semantic model as an Ossie document, sent as an attachment. **Permission:** `semantic_models:read`.

| Query | Values | Default |
|---|---|---|
| `format` | `yaml`, `json` | `yaml` |
| `spec` | `0.1.1` (the stored shape), `0.3` (Ossie `0.3.0.dev0`, produced by the export adapter) | `0.1.1` |

In the 0.3 shape, a dataset's `source` is an object, `{ "kind": "table", "identifier": ["shop", "public", "orders"] }`, with the names unquoted; a `source` that names no table stays a string. A metric's label is its `display_name`, and is not repeated in Knecta's entry of `nonportable_extensions`. The 0.1.1 export is unchanged: `source` is the string `database.schema.table`, with a part in double quotes only when it needs them.

Response headers: `X-Ossie-Spec-Version`; `X-Ossie-Spec-Status` (`released` or `development`: 0.3 is an unreleased, mutable upstream version); `X-Ossie-Schema-Valid` (`true` or `false` against the pinned JSON Schema of that version; an invalid document is still sent); for `spec=0.3` also `X-Ossie-Lossy-Mappings` (how many mappings could not carry information portably). A model with a dataset whose query reads several connections also sends `X-Ossie-Lossy-Mappings` for 0.1.1, counts each such dataset in it, and sends `X-Ossie-Lossy-Datasets` (their names, URL-encoded, comma-separated). Storage stays 0.1.1. Errors: 400 no model data or invalid `format`/`spec`, 404 unknown model. A dataset from a query keeps its query as the `source` string in both shapes. Each download is audited `semantic_model.exported` with `{ semanticModelId, format, spec, specVersion, schemaValid, problems, datasets, fields, relationships, metrics, lossyMappings }` (counts only, never the document; `crossSourceQueryDatasets` when there is one). See [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#ossie-03-export-smq17).

#### Excel workbook of a semantic model (#1261)

The model as a formatted `.xlsx` with the sheets Datasets, Fields, Relationships, Metrics and Domains, written in the background. Columns and rules: [`EXCEL-WORKBOOKS.md`](specs/EXCEL-WORKBOOKS.md#22-semantic-model-workbook). Edit it and import it again with the two routes below.

| Method | Path | Answer |
|--------|------|--------|
| GET | `/semantic-models/excel/template` | 200 attachment `knecta-semantic-model-template.xlsx`: the same sheets with a small example, no ids and no version. No job |
| POST | `/semantic-models/:id/excel/export` | 202 `{ jobId, progress }`. No body. 404 unknown model; 409 `MODEL_EMPTY` (no document), `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING` (`details.jobId`); 429 `RATE_LIMITED` over 10 exports per user per minute |
| POST | `/semantic-models/:id/excel/check` | `semantic_models:write`. multipart: `file` (`.xlsx`, at most 10 MB), `mode` (`merge` default, `replace`). 202 `{ jobId, progress }`. 400 no file, not `.xlsx` or another `mode`; 404; 409 `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`; 413; 429 `RATE_LIMITED` over 10 per user per minute |
| POST | `/semantic-models/:id/excel/import` | `semantic_models:write`. `{ "checkJobId": "<uuid>", "acceptOutdated": false }`. 202 `{ jobId, progress }`. 404 `EXCEL_JOB_NOT_FOUND`; 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `WORKBOOK_OUTDATED` (`details.fileVersion`, `currentVersion`), `MODEL_VERSION_STALE` (`details.modelVersion`), `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`; 429 over 10 per user per minute |
| GET | `/semantic-models/:id/excel/jobs/latest?kind=export\|check\|import` | The caller's latest job on the model, as by its id; 404 `EXCEL_JOB_NOT_FOUND` |
| GET | `/semantic-models/:id/excel/jobs/:jobId` | 200 `{ jobId, kind, progress, report, file }`; `file` is `{ name, size, version, availableUntil }` of a completed export, else `null`; `report` is `null` for an export. 404 `EXCEL_JOB_NOT_FOUND` |
| POST | `/semantic-models/:id/excel/jobs/:jobId/cancel` | 202 `{ jobId, progress }`; 404; 409 `EXCEL_JOB_NOT_RUNNING` |
| GET | `/semantic-models/:id/excel/jobs/:jobId/file` | 200 the workbook, attachment `<model name>.xlsx`, `Cache-Control: no-store`; 404; 409 `EXCEL_FILE_NOT_READY` |

A person has at most 2 Excel jobs running, over all subjects: a third is 409 `EXCEL_JOB_RUNNING` with `details.jobId` null.

All but the check and the import need `semantic_models:read` (a personal access token is accepted). Only the person who started a job sees it; any other caller gets 404. A job and its file are deleted 24 hours after it ended. `progress` is the view every job has (`JobProgressView`), with `kind` `excel_export` and the steps `read_content`, `write_workbook`, `store_file`. An export changes nothing on the model; a model without review rows gets them first, as the elements route does. A completed export is audited `semantic_model.exported` with `{ semanticModelId, format: "xlsx", datasets, fields, relationships, metrics, domains }` (counts only).

**Check and import.** A check changes nothing on the model (but for the first review rows) and stores a report as the job's `report`: `{ kind: "semantic_model", mode, valid, file, outdated, counts, changes, changesTotal, problems, problemsTotal, sources, impact }`, described in [`EXCEL-WORKBOOKS.md`](specs/EXCEL-WORKBOOKS.md#the-report-of-a-check) (`impact`, the same field as [the import of a file](#post-semantic-modelsidimport), is what the workbook takes from the ontologies on the model; the report of the import repeats it); a check with problems completes with `valid: false`. The steps are `read_file`, `check_rows`, `check_document`, `look_up_tables`, `compare`. An import applies the file of one completed check, on the model version that check read, as one change-history version (`imported`) and only what the file changed; its steps are `read_file`, `check_document`, `look_up_tables`, `save` and its report adds `modelVersion` and `needsReview`. A file of an older version needs `acceptOutdated: true`. Job codes: the `workbook_*` codes, `version_stale`, `subject_deleting`, `import_refused`, `write_too_slow`, `interrupted`, `internal`. Audited `semantic_model.imported` with `format: "xlsx"` and counts.

**A new model from a workbook** (#1263). A filled [blank template](#excel-workbook-of-a-semantic-model-1261) (or an exported workbook) creates a new model. The model's name is in the request, not in the file. All rows are new: Knecta IDs are ignored.

| Method | Path | Answer |
|--------|------|--------|
| POST | `/semantic-models/excel/check` | `semantic_models:write` and `connections:read`. multipart: `name` (1 to 255 characters), either `file` (`.xlsx`, at most 10 MB) or `checkJobId` (your earlier completed check, whose file is used), `sourceMap?` and `defaultSource?` as JSON text, shaped as in [the import from a file](#post-semantic-modelsimport). 202 `{ jobId, progress }`. 400; 404 `EXCEL_JOB_NOT_FOUND` or unknown connection; 409 `SEMANTIC_MODEL_NAME_TAKEN`, `CHECK_NOT_COMPLETED`, `EXCEL_JOB_RUNNING`; 413; 422 `SOURCE_NOT_DISCOVERABLE`; 429 over 10 per user per minute |
| POST | `/semantic-models/excel/import` | Both permissions. `{ "checkJobId": "<uuid>", "name"?, "sourceMap"?, "defaultSource"? }`; what is left out is as the check was asked. 202 `{ jobId, progress }`. 404 `EXCEL_JOB_NOT_FOUND`; 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `SEMANTIC_MODEL_NAME_TAKEN`, `EXCEL_JOB_RUNNING`; 422; 429 over 10 per user per minute |
| GET | `/semantic-models/excel/jobs/latest?kind=check\|import`, `/semantic-models/excel/jobs/:jobId` | `semantic_models:read`. The caller's own jobs of new models; 404 `EXCEL_JOB_NOT_FOUND` |
| POST | `/semantic-models/excel/jobs/:jobId/cancel` | `semantic_models:read`. 202; 404; 409 `EXCEL_JOB_NOT_RUNNING` |

A check writes nothing. A source of the file that has no connection yet is no failure: the check completes with `valid: false` and `unmapped: [{ key, datasets, databases }]`. `key` is the name to put in `sourceMap` (the `Source key` of the rows, or the database their `Source` names); `""` stands for the datasets that name neither, which go to `defaultSource`. A source that covers several databases and is mapped to one is reported the same way, as `severalDatabases: [{ key, databases }]` and the problem `SOURCE_SEVERAL_DATABASES`. The report has the same fields as the check of an existing model (`mode` `merge`, `outdated` null, every change `added`), plus `choices` (`{ name, sourceMap?, defaultSource? }` as asked) and, once the sources are resolved, `modelSources`, `sourceMapping` and `databasesChanged` as in the dry run of an import from a file. The import repeats every check and creates the model, all or nothing, with one change-history version; its job view has `semanticModelId`, and its report adds `modelVersion` and `needsReview`. Steps: `read_file`, `check_rows`, `check_document`, `look_up_tables`, `compare` (check); `read_file`, `check_document`, `look_up_tables`, `save` (import). Job codes add `import_refused` (also a name taken or a connection gone meanwhile). Audited `semantic_model.created_from_file` with `format: "xlsx"`, ids and counts only.

#### YAML and JSON documents in the background (#1536)

What `POST /semantic-models/:id/import` and `POST /semantic-models/import` do, as two steps of background jobs, for files up to 10 MB (and 1,500,000 values). The routes above stay as they are.

| Method | Path | Answer |
|--------|------|--------|
| POST | `/semantic-models/:id/document/check` | `semantic_models:write`, level `edit`. multipart: `file` (`.yaml`, `.yml`, `.json`), `mode` (`merge` default, `replace`), `sourceMap?` (JSON text, as in the import). 202 `{ jobId, progress }`. 400; 404; 409 `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`; 413; 429 over 10 per user per minute |
| POST | `/semantic-models/:id/document/import` | The same access. `{ "checkJobId", "acceptOutdated"? }`. 202. 404 `EXCEL_JOB_NOT_FOUND`; 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `WORKBOOK_OUTDATED`, `MODEL_VERSION_STALE`, `SEMANTIC_MODEL_DELETING`, `EXCEL_JOB_RUNNING`; 429 |
| GET, GET, POST | `/semantic-models/:id/document/jobs/latest?kind=check\|import`, `.../jobs/:jobId`, `.../jobs/:jobId/cancel` | `semantic_models:read`. The caller's own jobs; 404 `EXCEL_JOB_NOT_FOUND`; cancel 202, 409 `EXCEL_JOB_NOT_RUNNING` |
| POST | `/semantic-models/document/check` | `semantic_models:write` and `connections:read`. multipart: `name`, `file` or `checkJobId`, `sourceMap?`, `defaultSource?` (JSON text, as in the import of a new model). 202. As `excel/check` |
| POST | `/semantic-models/document/import` | Both permissions. `{ "checkJobId", "name"?, "sourceMap"?, "defaultSource"? }`. 202. As `excel/import` of a new model; the job view has `semanticModelId` |
| GET, GET, POST | `/semantic-models/document/jobs/latest?kind=`, `.../jobs/:jobId`, `.../jobs/:jobId/cancel` | `semantic_models:read`. The caller's own jobs of new models |

The job view, the report, the steps and the codes are in [`EXCEL-WORKBOOKS.md`](specs/EXCEL-WORKBOOKS.md#yaml-and-json-documents-of-a-semantic-model-osl14-1536). Job codes: `document_unreadable`, `document_too_complex`, `document_process_stopped`, `document_too_slow`, `source_unavailable`, `version_stale`, `subject_deleting`, `import_refused`, `write_too_slow`, `interrupted`, `internal`. An import writes what the route writes: the same stored model, one change-history version, audited `semantic_model.imported` (or `created_from_file`) with `format` `yaml` or `json`.

#### POST /semantic-models/import

Make a new semantic model from an Ossie 0.1.1 or 0.3.0.dev0 document, without a generation run (#958). **Permissions:** `semantic_models:write` and `connections:read`. 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)). Behaviour: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#a-new-model-from-a-file-958).

```json
{
  "name": "Adventure Works",
  "document": "<YAML or JSON text> | { ...object }",
  "format": "yaml | json (optional)",
  "dryRun": false,
  "sourceMap": { "<database or source_key>": { "connectionId": "<uuid>", "database": "<name> | null" } },
  "defaultSource": { "connectionId": "<uuid>", "database": "<name> | null" },
  "fileName": "sales.yaml"
}
```

- `name`: 1 to 255 characters. No semantic model may have it (trimmed, without case).
- `document` and `format`: as in the [import](#post-semantic-modelsidimport) (1,000,000 characters, request body 1 MiB).
- `sourceMap` (at most 100 entries, 20 connections): where each database or `source_key` of the document is. Letter case is ignored; the same name twice is 400. A name the document does not use is ignored. A dataset is looked up by its `source_key` (a query dataset by its `source_keys`), else by the database its `source` names. Nothing is guessed. A table dataset with a `source_key` and a database goes by whichever of the two is mapped, the key first.
- `defaultSource`: for datasets that name neither. Without it they go to the only source, when every name is mapped and they all point to one.
- `database: null` keeps the databases the document names.
- `fileName` (optional, at most 200 characters): the name of the file the document came from. It is kept with the version in the change history, never logged or audited. A dry run ignores it.

Checks, in this order. A failure stops at its step:

1. Body and permissions (400, 403).
2. The name is free (409 `SEMANTIC_MODEL_NAME_TAKEN`, dry runs too).
3. The document can be read (422 `IMPORT_UNREADABLE`, `IMPORT_TOO_LARGE`, `OSSIE_VERSION_UNSUPPORTED`, dry runs too).
4. The structural checks and the Ossie schema of its version.
5. Every source name has a connection (422 `IMPORT_SOURCE_UNMAPPED`), and no name with several databases is given one (422 `SOURCE_SEVERAL_DATABASES`). Both on dry runs too.
6. The connections exist and can list tables, as for a generation run (404; 422 `SOURCE_NOT_DISCOVERABLE`, `details: { connectionId, reason: not_tested|no_discovery }`).
7. The rules of dataset queries.
8. The tables are looked up by listing. A missing table of a table dataset is a warning `SOURCE_NOT_FOUND`; a table that a dataset query reads and is missing blocks (`QUERY_TABLE_NOT_FOUND`).

Problems of steps 4, 7 and 8 answer 200 with `valid: false`, `counts: null` and `problems` on a dry run, and 422 `IMPORT_INVALID` with `details: { specVersion, problems, truncated }` otherwise. Nothing is stored then. Pointers go into the document as given.

When the chosen database is not `null` and differs (without case) from the database a table dataset's `source` names, the `source` is rewritten to the chosen one. A `source` without a database gets none. A dataset query is never rewritten: when it names another database, the table lookup refuses it by name. `databasesChanged` lists what was moved.

422 `IMPORT_SOURCE_UNMAPPED` has `details: { unmapped: [{ dataset, source }], names: [{ name, databases, datasets }], unnamed: [dataset] }`. `names` lists the source names of the document that have no connection, in document order. `source` is empty for a query dataset. No query text is returned.

Response (200 for a dry run, 201 when the model was created):

```json
{
  "dryRun": true, "valid": true,
  "problems": [], "warnings": [], "fixedIssues": [],
  "counts": { "dataset": 14, "field": 127, "relationship": 12, "metric": 12 },
  "sources": { "status": "checked", "checked": 14, "missing": [], "unchecked": [] },
  "modelSources": [{ "key": "adventure-works", "connectionId": "<uuid>", "connectionName": "Adventure Works", "dbType": "postgresql", "databaseName": "adventureworks" }],
  "sourceMapping": [{ "dataset": "product", "sourceKey": "adventure-works" }],
  "databasesChanged": [{ "from": "shop", "to": "shop_test", "datasets": 3 }],
  "normalization": { "versionAdded": false, "knectaValuesMoved": { "elements": 0, "values": 0 } },
  "specVersion": "0.1.1", "lossy": [],
  "suggestedName": "Adventure Works",
  "semanticModel": null
}
```

The numbers and lists are examples. `counts` are numbers per kind, `null` while the document is not valid. `suggestedName` is the name inside the document. `semanticModel` is `{ id, name, modelVersion }` once created, else `null`.

The model is created in one transaction with status `ready` and its element rows (`origin: imported`, `needs_review`, `not_checked`). Its description is the document's. Other errors: 409 `SEMANTIC_MODEL_NAME_TAKEN`; 413 body over 1 MiB; 503 `BULK_TIMEOUT` when the write takes too long, nothing created. Nothing runs on a warehouse, only listings, and no AI model is called. Audited `semantic_model.created_from_file` with `{ semanticModelId, format, specVersion, lossyMappings, perKind, connectionIds, warnings, sourcesMissing, sourceCheck, databasesChanged }` (ids, codes and counts; `databasesChanged` is a count); a dry run is not audited.

#### POST /semantic-models/:id/import

Import an Ossie 0.1.1 or 0.3.0.dev0 document (its root `version` says which) into a semantic model (SMQ.15, #768). **Permission:** `semantic_models:write`. 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)).

```json
{ "document": "<YAML or JSON text> | { ...object }", "format": "yaml | json (optional)", "mode": "replace | merge", "dryRun": false, "sourceMap": { "<database or source_key>": "<source key of the model>" }, "fileName": "sales.yaml" }
```

- `document`: text up to 1,000,000 characters, or an object; the request body limit is 1 MiB (413 above). Text is read as YAML (which also reads JSON) with the core schema, so a date-like value stays a string; `format: "json"` reads it as strict JSON. A parsed document may expand to at most 200,000 values (YAML aliases count each time).
- `mode: replace` makes the document the model. `mode: merge` adds and updates by name and never removes: model-level properties and a dataset's own properties given by the import replace the stored ones (those left out are kept); fields, dataset metrics, relationships and model metrics are replaced whole by name, new names are appended.
- The document is checked like a PATCH: the structural validator (fixes what it can), normalization (root `version`, Knecta values into `custom_extensions`), then the pinned Ossie 0.1.1 schema. In `merge` the imported document must pass the schema and the merged result both checks.
- A 0.3 document is checked against the pinned 0.3 schema and read into the 0.1.1 shape first; only 0.1.1 is stored. `lossy: [{ pointer, code, element: { kind, key } | null, detail? }]` lists what is left out ([codes, blocking problems and round trip](specs/SEMANTIC-MODELS.md#ossie-03-import)); it is empty for 0.1.1. Pointers go into the document as given, except those with `document: "result"` in a merge.
- `sourceMap` (optional, at most 100 entries): which source of the model a database or `source_key` of the document is, where they differ. Each dataset is resolved by its `source_key`, else by the database in its `source`, through the map first; with one source, a database the stored document already names is that source's. A dataset in no source of the model (or in more than one) is 422 `IMPORT_SOURCE_UNMAPPED` with `details.unmapped: [{ dataset, source }]`, also on a dry run. `source_key` is rewritten to the model's key; the text of `source` does not change. See [Dataset source](specs/SEMANTIC-MODELS.md#dataset-source-639).
- `fileName` (optional, at most 200 characters): as in a [new model from a file](#post-semantic-modelsimport).
- A dataset whose `source` is a query is checked, never run: the [read-only rules](specs/SEMANTIC-MODELS.md#query-as-a-dataset-source-668), a `primary_key`, and a catalog listing of the tables it reads. Each failure is a problem that blocks the import, on a dry run too: `QUERY_NOT_READ_ONLY` (with `rule`), `QUERY_TABLE_NOT_FOUND`, `QUERY_TOO_LONG`, `PRIMARY_KEY_REQUIRED`, `QUERY_DATASETS_DISABLED` (switched off; a query dataset the model already holds, unchanged, is still taken), `SOURCE_REQUIRED` or `SOURCE_NOT_DISCOVERABLE`, inside `IMPORT_INVALID`. A query over several connections is checked the same way, each table on its own source. In `sources`, entries of a query dataset have `sourceKind: "query"` and `source` is a table it reads, never the query; `unchecked` can say `query_not_read`. A `source` that is neither a table nor a query and has a space outside quotes is refused with `QUERY_NOT_READ_ONLY`, unless the model already stores that text.
- `dryRun: true` saves nothing and answers 200 even when the document has problems (`valid: false`, `problems`, `diff: null`). Applying needs `If-Match: <modelVersion>`: 428 `IF_MATCH_REQUIRED` absent, 400 `INVALID_IF_MATCH` unreadable, 409 `MODEL_VERSION_STALE` stale (also on a dry run that sends a stale one).
- Every dataset `source` is looked up on the connection of its source, sources in parallel, with one catalog listing per database and schema (at most 20 for each source). `sources.unchecked[].reason` is `unparsed_source`, `source_unknown`, `listing_failed` or `limit`. A missing table is a warning `SOURCE_NOT_FOUND`; a lookup that cannot run leaves `sources.status: "inconclusive"` and a `SOURCE_CHECK_INCONCLUSIVE` warning, never a pass.
- Applied: the document, stats and Ossie columns are stored and the model version goes up by one, with the element rows reconciled in the same transaction. Added and changed elements get `origin: imported`, `reviewStatus: needs_review`, `checkStatus: not_checked` (evidence and decision cleared); removed ones lose their rows (replace only). An import that changes nothing (`documentChanged: false`) writes nothing and keeps the version. Audited `semantic_model.imported` with `{ semanticModelId, mode, format, specVersion, lossyMappings, documentChanged, added, changed, removed, perKind, warnings, sourcesMissing, sourceCheck, modelVersion }`; a dry run is not audited.

Response (200):

```json
{
  "dryRun": true, "mode": "replace", "valid": true,
  "problems": [], "warnings": [{ "source": "knecta", "severity": "warning", "code": "SOURCE_NOT_FOUND", "pointer": "/semantic_model/0/datasets/2/source", "message": "...", "element": { "kind": "dataset", "key": "products" } }],
  "fixedIssues": ["..."],
  "diff": { "dataset": { "added": ["products"], "changed": [], "removed": ["notes"] }, "field": { "added": [], "changed": ["orders.amount"], "removed": [] }, "relationship": { "...": [] }, "metric": { "...": [] } },
  "counts": { "dataset": { "added": 1, "changed": 0, "removed": 1 }, "field": { "...": 0 }, "relationship": { "...": 0 }, "metric": { "...": 0 }, "total": { "added": 4, "changed": 1, "removed": 3 } },
  "modelChanged": false, "documentChanged": true,
  "sources": { "status": "checked", "checked": 3, "missing": [], "unchecked": [] },
  "sourceMapping": [{ "dataset": "products", "sourceKey": "shop-warehouse" }],
  "normalization": { "versionAdded": false, "knectaValuesMoved": { "elements": 0, "values": 0 } },
  "specVersion": "0.1.1", "lossy": [], "modelVersion": 4,
  "impact": {
    "concepts": [{ "ontologyId": "...", "ontologyName": "Sales", "name": "Note", "displayName": "Note", "reason": "table_removed", "table": "notes" }],
    "verifiedQueries": 1,
    "ontologiesToRebuild": [{ "id": "...", "name": "Sales" }],
    "hidden": { "concepts": 0, "verifiedQueries": 0, "ontologies": 0 }
  },
  "elements": { "created": 3, "removed": 3, "renamed": 0, "reinstated": 0, "reset": 4 }
}
```

`impact` (#1512), the same on a dry run and once applied, is what the import takes from the ontologies on the model; no ontology is changed ([rules](specs/SEMANTIC-MODELS.md#impact-on-the-ontologies-osl9)). `concepts` (at most 200) lose their data: `reason` is `table_removed`, `table_renamed`, `field_removed` or `field_renamed`, `table` the dataset's current name, and `renamedTo` the new name of the dataset or field. The rename reasons come only from a [workbook](#excel-workbook-of-a-semantic-model-1261), whose check report has this field too; here a new name is a removal. `verifiedQueries` counts active verified queries that use what goes; `ontologiesToRebuild` are the ontologies whose graph would no longer match. `hidden` counts what is in ontologies you cannot reach. All is empty when the import changes nothing or cannot be applied.

`modelVersion` is the current version on a dry run and the new one once applied; `elements` is present only when applied and the document changed; `sourceMapping` only on a dry run without problems, of a model with a source. A rename reads as a removed key and an added key in `diff` (the element row keeps its id when the source or expression is the same).

**Problems** (`problems`, `warnings`, and `details.problems` of a 422): `{ source: "ossie" | "knecta" | "parse", severity: "error" | "warning", pointer, message, code?, element?: { kind, key } | null, document?: "imported" | "result", line?, column? }`. `pointer` is a JSON Pointer; `element` is the dataset, field, relationship or metric it falls in; `document` (merge only) says whether the pointer is into the imported document or the merged result; `line` and `column` (1-based) locate a parse error. Messages name elements and keys, never document text.

Errors: 400 invalid body; 404 unknown model; 409 `MODEL_VERSION_STALE`; 422 `IMPORT_UNREADABLE` (not YAML or JSON, or not an object), `IMPORT_TOO_LARGE`, `OSSIE_VERSION_UNSUPPORTED` (a `version` other than `0.1.1` or `0.3.0.dev0`), `IMPORT_INVALID` (`details: { specVersion, problems, truncated }`, at most 200 problems), `IMPORT_SOURCE_UNMAPPED` (`details: { unmapped }`); 428 `IF_MATCH_REQUIRED`; 503 `BULK_TIMEOUT` (applying took too long; nothing is changed).

#### POST /semantic-models/:id/validate

Validate a semantic model against Ossie and Knecta's checks (SMQ.15). **Permission:** `semantic_models:write`. 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)).

- No body (or `{}`): checks the stored model and stores the Ossie result (`specVersion`, `specValid`, `specProblems`, `specValidatedAt`); the model version does not change.
- `{ document, format? }` (text or object, as for import): checks that document (for example the YAML tab's unsaved text) and stores nothing.

Response (200):

```json
{
  "stored": true, "modelVersion": 4, "validatedAt": "2026-12-21T16:00:00.000Z",
  "ossie": { "specVersion": "0.1.1", "valid": true, "problems": [], "truncated": false },
  "lossy": [],
  "knecta": { "valid": true, "problems": [], "warnings": [], "fixedIssues": [], "sources": { "status": "checked", "checked": 3, "missing": [], "unchecked": [] } }
}
```

`ossie` is the pinned JSON Schema of the document's version (0.1.1: on the structurally fixed, normalized document; 0.3.0.dev0: on the document as given). For a 0.3 document `knecta` checks the 0.1.1 shape it is read as, and `lossy` is what an import would leave out. `knecta` is the structural and reference checks (names, references, relationship columns) plus the dataset sources on their connections (`SOURCE_NOT_FOUND` warnings, `QUERY_TABLE_NOT_FOUND` for a table a dataset's query reads; skipped when the structure is invalid). Problems have the shape above. Errors: 400 invalid body, 404 unknown model, 422 `MODEL_EMPTY` (no stored document) or a given document that does not parse (`IMPORT_UNREADABLE`, `IMPORT_TOO_LARGE`, `OSSIE_VERSION_UNSUPPORTED`).

#### Create, replace and check an element (SMA.2)

Add one element, replace one (its name included) or check a fragment before it is saved. All need `semantic_models:write`. A `fragment` is the Ossie 0.1.1 object of the element. Create and replace never run a statement on the data source, except a replace that changes a dataset's query (see [query datasets](#add-a-dataset-from-a-query-qds4)); check again after the save (`.../recheck`, relationships and metrics only). Rules on rows, renames and rejected keys: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#create-replace-and-check-sma2). 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)).

**Source of an unsaved dataset.** `POST elements` and `elements/check` take `datasetSource` (the [query test, draft and `from-query`](#add-a-dataset-from-a-query-qds4) take it too): `{ sourceKey }`, or `{ connectionId, database }`, which also needs `connections:read`. A connection or database the model does not have becomes a source of it in the same write as the dataset (`check` stores nothing). On `check` it applies to a new dataset (`fragment`) or to the `datasetFragment` of a relationship, and is 400 anywhere else. It overrides the fragment's `source_key`. Without it, the fragment's `source_key` or database says which source it is (with one source, that one); a `source_key` the model does not have, or a source that cannot be told, is 422 `SOURCE_REQUIRED`.

| Method | Path | Notes |
|--------|------|-------|
| POST | `/semantic-models/:id/elements` | Body `{ kind: dataset\|field\|relationship\|metric, dataset?, fragment, relationships?, datasetSource? (dataset only) }`. `dataset` is required for a field and refused for a metric. `relationships` (dataset only, at most 20; more is 400) each name the new dataset as `from` or `to`; dataset and relationships are stored together or not at all. `If-Match` required. 201 `{ modelVersion, element, fields?, relationships? }` (the lists only for a dataset; each element is its row with `fragment`). New rows: origin `user`, `needs_review`, `not_checked`. No rate limit. Audited `semantic_model.element_created` (ids, kind, key, field and relationship counts, model version; `sourcesAdded: [{ connectionId, databaseName }]` when the write added a source) The `number_format` value of a field's or metric's Knecta extension must follow [its rules](specs/NUMBER-FORMATS.md#in-the-semantic-model), else 422 `MODEL_INVALID` (create, replace and check). A query dataset is taken when the read-only rules pass and it has a `primary_key` (no connection is opened): 422 `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `PRIMARY_KEY_REQUIRED`, `QUERY_TOO_LONG` or a source code; 403 `QUERY_DATASETS_DISABLED`; 409 `ELEMENT_EXISTS` also for the same query on the same source(s). For a query dataset `datasetSource` may be `{ sourceKey }` of a source the model has, which is the one source its query reads (as `source_keys: [key]` in the fragment; 400 `UNKNOWN_SOURCE` for a key the model lacks); a connection, or a fragment that states another source, is 422 `QUERY_DATASET_SOURCE_NOT_ALLOWED`. A `source` that is neither a table name nor a query is 422 `MODEL_INVALID` (also on `PUT`, unless unchanged). |
| PUT | `/semantic-models/:id/elements/:elementId` | Body `{ fragment, dryRun? }`; the row, its id and review status stay. `If-Match` required, also on `dryRun`. 200 `{ modelVersion, element, dependents: [{ kind, key, change: rewritten\|check_reset\|none, needsEdit }] }`. `dryRun: true` returns the current `modelVersion`, the element as stored now and the same `dependents`, and writes nothing. No rate limit, except for a changed query of a query dataset (below). Audited `semantic_model.element_replaced` (ids, kind, old and new key, dependent count, model version); not on `dryRun` A query dataset follows the same rules. A changed query is first run with zero rows, on `dryRun` too: 409 `QUERY_DROPS_FIELDS` (`details.fields`, `details.dependents: [{ kind, key, change: "none", needsEdit: true }]`) when a field of the fragment lost its column; 422 `QUERY_FAILS` or `QUERY_TABLE_NOT_FOUND`; 503 `CONNECTION_UNAVAILABLE`. A field whose column is gone may be left out. That zero-row run, on `dryRun` too, counts toward the 20 query tests per user per minute (429 `RATE_LIMITED`); a replace that keeps the query is not counted. A changed query or `primary_key` sets the dataset's check to `not_checked` (no reason code; evidence `queryEdited` or `primaryKeyEdited`) and proves nothing; a replace that changes neither keeps it. |
| POST | `/semantic-models/:id/elements/check` | Body `{ kind, fragment, dataset? (new field), elementId? (the stored element it replaces), datasetFragment? (relationship only: a dataset not saved yet, used as one side), datasetSource? (only for a new dataset, or for the datasetFragment of a relationship), run? (default true) }`. Nothing is stored; `If-Match` optional, a stale one is 409. 200 `{ valid, problems, documentProblems, warnings: [{ code: plain_aggregate\|rows_without_match, message, count? }], check: { status: passed\|failed\|inconclusive\|not_checked, reasonCode, evidence } \| null }`. An invalid fragment, a taken name included, is 200 with `valid: false` and runs nothing; `check` is null then and with `run: false`. 30 per user per minute (429 `TOO_MANY_REQUESTS`, `details.retryAfterSeconds`; counted over all API processes). Audited `semantic_model.candidate_checked` (ids, kind, `valid`, check status, reason code) A `source` that is neither a table name nor a query is `valid: false`. A relationship between two connections is proven on sampled keys in DuckDB; `rows_without_match` then counts sampled keys ([spec](specs/SEMANTIC-MODELS.md#relationships-between-connections-645)). Each check runs on the connection of the dataset concerned; a stored dataset whose source cannot be told is `inconclusive` with `source_unknown`, an unsaved one is 422 `SOURCE_REQUIRED`. A metric is dry-run on the connection of the datasets its formula uses; over several sources it is not run and is `not_checked` with `cross_source_metric`. It then gets the [checks that count rows](#metric-checks-that-count-rows). A query dataset is checked against its query: a refused query or a missing primary key is 200 `valid: false` (problem code `query` at `/source` or `/primary_key`); reason codes `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `QUERY_FAILS`, `QUERY_COLUMN_MISSING`, `QUERY_TYPE_MISMATCH`, `KEY_HAS_NULLS`, `KEY_NOT_UNIQUE`, `PRIMARY_KEY_REQUIRED`. A field of one is checked against the query result. 403 `QUERY_DATASETS_DISABLED`. For a query dataset (the `fragment` or the `datasetFragment`) `datasetSource` is the one source its query reads: `{ sourceKey }` of a source the model has, or `{ connectionId, database }`, also of a connection the model does not have (needs `connections:read`, else 403; 404; 422 `SOURCE_NOT_DISCOVERABLE`; nothing is stored). A fragment that states another source is 422 `QUERY_DATASET_SOURCE_NOT_ALLOWED`. A relationship with a query dataset at either end is proved over its query, and a metric is dry-run over it, with the same measures and reason codes; a stored query that no longer passes the read-only rules sends nothing (`inconclusive`, `QUERY_NOT_READ_ONLY`). A query over [several connections](specs/SEMANTIC-MODELS.md#several-connections-676) is read in DuckDB: a column type that cannot be carried is `inconclusive` with `input_type_not_supported`, a table over the row cap is `inconclusive` with `input_too_large`, and a metric that mixes such a dataset with a dataset of a connection is `inconclusive` with `QUERY_DATASET_NOT_SUPPORTED_YET`. |

| Status and code | When | `details` |
|-----------------|------|-----------|
| 400 | Invalid body; `INVALID_IF_MATCH` when the header is unreadable | |
| 400 `METRIC_SCOPE_NOT_SUPPORTED` | Create with `kind: metric` and a `dataset` | |
| 400 | Check: `datasetSource` without a new dataset or a relationship's `datasetFragment` | |
| 400 `UNKNOWN_SOURCE` | Create, check: `datasetSource.sourceKey` is not a source of the model | `{ keys }` |
| 403 | `datasetSource` names a `connectionId` without `connections:read` | |
| 404 | Create, check: `datasetSource` names a connection that does not exist | |
| 422 `SOURCE_NOT_DISCOVERABLE` | Create, check: a new connection that was never tested successfully or cannot list its tables | `{ connectionId, reason: no_discovery\|not_tested }` |
| 422 `SOURCE_REQUIRED` | A dataset (check: also a `datasetFragment`) states a `source_key` the model does not have, or its source cannot be told, and there is no `datasetSource` (create, check, replace) | `{ dataset }` |
| 409 `MODEL_SOURCE_MISSING` | Check: the model has no connection | |
| 404 | Unknown model | |
| 404 `DATASET_NOT_FOUND` | The dataset of a new field is not in the model (create, check) | |
| 404 `ELEMENT_NOT_FOUND` | Replace, or check with `elementId`: no such element (check: of that kind) | |
| 409 `MODEL_VERSION_STALE` | `If-Match` is not the current version | `{ modelVersion }` |
| 409 `MODEL_EMPTY` | The model has no document | |
| 409 `ELEMENT_EXISTS` | Create, replace: the name is taken, or another dataset already uses the table, or has the same query on the same source(s) | `{ kind, key, pointer: "/name" \| "/source" }` (`key` is the element that holds it) |
| 409 `ELEMENT_NOT_IN_MODEL` | Replace, or check with `elementId`: the element is rejected or not in the document | |
| 422 `FIELDS_REMOVED` | Replace: a stored field is missing from the dataset fragment (renaming one there counts). Reject a field to remove it; rename one on its own | `{ fields }` |
| 422 `MODEL_INVALID` | Create, replace: Knecta's structural rules fail | `{ problems, documentProblems, fatalIssues }` |
| 422 `OSSIE_SCHEMA_INVALID` | Create, replace: the Ossie 0.1.1 schema check fails | the same (`fatalIssues` empty) |
| 428 `PRECONDITION_REQUIRED` | Create, replace: `If-Match` absent | |
| 503 `BULK_TIMEOUT` | Create, replace: the write took too long; nothing changed | |

Each problem is `{ pointer, message, code?: structural\|schema }`. In `problems` the pointer is a JSON Pointer **into the fragment** (`/fields/2/name`; `/relationships/<i>/...` for a relationship sent with a dataset). Problems elsewhere in the model are in `documentProblems`, with pointers into the document. `check` returns the same two lists.

##### Metric checks that count rows

`elements/check`, `recheck` and generation (#1345; rules and limits: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#metric-checks-that-count-rows-1345)). Check ids in `evidence.checks`: `fan_out` and `filter_values`.

| Reason code | Check status | When |
|---|---|---|
| `fan_out` | `failed` | The join of the formula repeats rows of the dataset it measures |
| `filter_value_unknown` | `inconclusive`; `failed` when the dry run also returned no value | A text the formula filters on is not in its column |
| `fan_out_not_checked` | `inconclusive` | The row count could not be made |
| `filter_values_not_checked` | `inconclusive` | The values could not be looked up |

Evidence (names, counts and timings, never a value):

```json
{
  "checks": { "dry_run": "passed", "fan_out": "failed", "filter_values": "inconclusive" },
  "fanOut": { "outcome": "failed", "dataset": "shipments", "measuredRows": 6000, "joinedRows": 18000, "ms": 40 },
  "filterValues": { "outcome": "inconclusive", "checked": 2, "unknown": 1, "fields": ["shipments.booking_channel"], "ms": 12 }
}
```

`fanOut.reason` and `filterValues.reason` say why a statement could not run; `filterValues.notChecked` counts values that were not looked up.

#### Element review (SMQ.5)

Review state of datasets, fields, relationships and metrics; spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#element-review-state-smq5). Changes need `If-Match: <modelVersion>` (428 `PRECONDITION_REQUIRED` absent, 400 `INVALID_IF_MATCH` unreadable, 409 `MODEL_VERSION_STALE` stale); `PATCH /semantic-models/:id` accepts it optionally. `recheck`, `remap`, `columns`, `suggestions` and `draft`: 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)).

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/semantic-models/:id/elements?kind=&status=&check=&origin=&source=&q=&dataset=&sort=&page=&pageSize=` | `semantic_models:read` | 200 `{ items, total, page, pageSize, totalPages, modelVersion }`; 50 per page, at most 100. Item: `id, kind, key, name, dataset, summary, origin, reviewStatus, checkStatus, reasonCode, evidence, provenance, review, inModel, editedByUser, decidedByUserId, decidedAt, runId, updatedAt`; a dataset item also has `reviewCounts { total, needs_review, accepted, rejected }` for the dataset and its fields (SMQ.12). `check` and `origin` (SMQ.13) take one value or a comma list (`check=inconclusive,failed,not_checked`, `origin=inferred,model_suggested`). `review` (#1350) is `{ rank: high\|medium\|low, reasons, uses }`, computed when the row is read: `reasons` are at most 4 codes, most important first (`check_failed`, `check_inconclusive`, `not_checked`, `fan_out`, `filter_value_unknown`, `model_suggested`, `inferred`, `names_only`, `used_often`, `unused`); `uses` counts the statements and views that show the element, 0 (`unused`) when a run read SQL of its source that shows it nowhere, null when that is not known, as always for a field that nothing shows. `sort=review` orders by: needs review first, then risk, then `uses`, then key, then kind; the order is total, so pages do not overlap while the model does not change. `sort=name` is the default: by kind, then key. `source=names_only` keeps elements with no provenance, or only of the kinds `catalog` and `profile`; never one of origin `user` (a person wrote it) nor a relationship of origin `declared` (a key of the database). `q` matches the key, a metric's question (SMQ.11), a dataset's or field's name, display name, description or synonyms (a matching field also finds its dataset, SMQ.12), and the datasets and columns a relationship joins (SMQ.13). A field's or metric's `summary` carries `numberFormat` (`{ kind, decimals?, currency?, percentScale?, unit?, source: "model" }`) only when a [number format](specs/NUMBER-FORMATS.md#in-the-semantic-model) is stored (NF.4). A relationship's `summary` also carries `cardinality` and `note` (its `ai_context`). `provenance` (#1348): `null`, or 1 to 10 entries [`{ kind, partId?, sectionId?, pageFrom?, pageTo?, viewName?, statements?, fingerprints?, lastSeen? }`](#element-provenance) |
| GET | `/semantic-models/:id/elements/summary` | `semantic_models:read` | 200 `{ modelVersion, total, needs_review, accepted, rejected, checks: { passed, failed, inconclusive, not_checked }, byKind: { dataset, field, relationship, metric } }`, each kind with the same counts |
| PATCH | `/semantic-models/:id/elements/:elementId` | `semantic_models:write` | Body `{ reviewStatus: needs_review\|accepted\|rejected }`; 200 `{ changed, modelVersion, keys, element }`. Reject removes the element from the document and keeps it as a proposal; accept restores it at its old index. 409 `METRIC_DOES_NOT_RUN` (`details.keys`) when accepting, or restoring by accept or `needs_review`, a metric whose check is `dry_run_failed` (#563). 409 `RELATIONSHIP_NOT_PROVEN` (`details.keys`) when accepting a relationship whose check is `failed` (an `inconclusive` one can be accepted). 404 unknown element; 503 `BULK_TIMEOUT` when the write takes too long; 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)); nothing is changed after either |
| POST | `/semantic-models/:id/elements/bulk` | `semantic_models:write` | Body `{ action: accept\|reject\|delete_rejected\|add_synonyms, kind?, ids? (1-1000), filter?: { kind, reviewStatus, status, check, origin, q, dataset }, includeFailedChecks?, dryRun? }`. `kind` (top level or in `filter`, not both) and `filter.reviewStatus` take one value or an array. `filter.dataset` matches the dataset, its fields and metrics and the relationships that touch it; narrow with `kind: [dataset, field]`. 200 `{ dryRun: false, changed, modelVersion, keys, counts, excluded }` (accept, reject) or `{ deleted, modelVersion, keys }` (delete_rejected). All or nothing. **Filtered accept** (no ids, #466): takes rows in `filter.reviewStatus` (default `needs_review`), never a rejected row nor a field or metric that left the model with a rejected dataset; by default only rows with no failed check (relationships and metrics: `passed`; datasets and fields, which have no check: `passed` or `not_checked`); `includeFailedChecks: true` (accept only) also takes `failed`, `inconclusive` and unchecked rows, but never a metric that does not run (`dry_run_failed`, #563) or a relationship whose check is `failed`, which stay in `excluded.failedChecks`; accepting one by `ids` is 409 `METRIC_DOES_NOT_RUN` or `RELATIONSHIP_NOT_PROVEN` (`details.keys`), also on `dryRun`. `counts { dataset, field, relationship, metric, total }` are the rows changed; `excluded { failedChecks, rejected }` the rows in scope left as they are. **`dryRun: true`** (accept, reject): 200 `{ dryRun: true, modelVersion, counts, excluded }`, nothing written or audited; `If-Match` optional, a stale one is 409 `MODEL_VERSION_STALE`; the counts equal those of the applied call on the same version (a dry run does not check references, so the applied call can still answer 409 `ELEMENT_REFERENCED`). Audit meta of a bulk change adds `counts`, `excluded`, `includeFailedChecks`. **`add_synonyms`** (SMS.4): body `{ action: "add_synonyms", items: [{ elementId, synonyms: string[] (1-10, 1-100 characters) }] (1-200) }` and nothing else; `If-Match` required (428, 409 `MODEL_VERSION_STALE`). Appends each synonym to the field in the model document unless it equals (case, spaces, underscores and hyphens ignored) the raw field name, an existing synonym or an earlier one (`duplicates`), keeping at most 10 per field (`overCap`); one transaction, structural and Ossie checks (422), model version raised once; each changed field is marked edited (`editedByUser`), its review status unchanged. 200 `{ action: "add_synonyms", changed, modelVersion, keys, counts, synonyms: { requested, added, duplicates, overCap }, fields: [{ elementId, key, added, synonyms }] }`; nothing new: `changed: 0`, no write. All or nothing: 404 `ELEMENT_NOT_FOUND`, 400 `NOT_A_FIELD`, 409 `ELEMENT_NOT_IN_MODEL` (rejected or not in the document). Audited `semantic_model.element_reviewed` with action `add_synonyms`, ids, keys and counts; never a synonym. 503 `BULK_TIMEOUT` when the write takes too long: nothing is changed (see the limits below). 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)): nothing is changed |
| POST | `/semantic-models/:id/elements/:elementId/recheck` | `semantic_models:write` | SMQ.13: run the relationship proof (SMQ.7) again on the relationship as stored now (in the document, or a rejected proposal's fragment), read-only against the warehouse. 200 `{ element, modelVersion }`: new `checkStatus`, `reasonCode` and `evidence` (counts and ratios, plus `recheckedAt`); the proof's cardinality and check status go into the relationship's Knecta extension. Between two connections the proof compares sampled keys in DuckDB (`evidence.kind: "cross_source"`), also while `semanticModel.crossSource.enabled` is off; it does not read the generation context ([spec](specs/SEMANTIC-MODELS.md#relationships-between-connections-645)). It runs on the connections of the two datasets. Never moves the relationship in or out of the model and never changes a review decision. A statement that cannot run gives `inconclusive` with its reason (`timeout`, `permission_denied`, `query_failed`, ...). A query dataset at either end is proved over its query, and a metric over one is dry-run over its query. A stored query that no longer passes the read-only rules sends nothing (`inconclusive`, `QUERY_NOT_READ_ONLY`). A query over several connections is read in DuckDB: the relationship is proven on sampled keys, a table over the row cap is `inconclusive` with `input_too_large`, and a metric that mixes such a dataset with a dataset of a connection is `inconclusive` with `QUERY_DATASET_NOT_SUPPORTED_YET`. `If-Match` required; 400 `NOT_A_RELATIONSHIP` (a dataset or field); 404 unknown element; 409 `ELEMENT_NOT_FOUND_IN_MODEL`. Audited `semantic_model.relationship_rechecked` (ids, key, outcome, reason code, statement count, ms). **A metric** (#563), dry-run on the connection of the datasets its formula uses (over several sources it is not run: `not_checked`, `cross_source_metric`), gets the portable form (`FILTER (WHERE ...)` to `CASE WHEN`), the checks of generation (for a metric of origin `user`, or one a person edited, a plain single-column aggregate is a warning in `evidence.warnings` and does not fail it), a read-only dry run and the [checks that count rows](#metric-checks-that-count-rows): 200 with the same shape, the portable formula stored when that is what passed; no move in or out of the model and no review decision changes; a recorded `dry_run_failed` is lifted only by a dry run that ran. Audited `semantic_model.metric_rechecked` (ids, key, check status, reason code, dry-run outcome, ms, `formulaChanged`, `documentChanged`, model version) |
| POST | `/semantic-models/:id/elements/:elementId/remap` | `semantic_models:write` | OD.16: point a field at another column of its table. Body `{ toColumn, dryRun? }`; `If-Match` required (428, 409 `MODEL_VERSION_STALE`), optional on `dryRun` but 409 when stale. The columns are read on the connection of the field's dataset. 200 `{ modelVersion, field: { elementId, key, dataset, name }, from, to, typeFrom: string\|null, typeTo, typeChange: compatible\|unknown, dependents }`, with `dependents { relationships[{ elementId, key }], metrics[{ elementId, key, rewritten, needsEdit }], fields[{ elementId, key, needsEdit }], concepts[{ id, ontologyId, name }], conceptCount, verifiedQueries[{ id, ontologyId, question, unread? }], verifiedQueryCount }`; `dryRun: true` answers the same and writes nothing. Metric formulas that name the old column are rewritten in the same write; one that cannot be rewritten with certainty is left and has `needsEdit: true`. The listed relationships and metrics go back to `not_checked`. Computed fields (`fields`) and verified queries are listed, never changed. Rejected elements and regenerated versions waiting for a decision keep the old column. `concepts` and `verifiedQueries` are empty without `ontologies:read`; the counts are always given. 400 `NOT_A_FIELD`, `COMPUTED_FIELD`, `COLUMN_UNCHANGED`; 404 `ELEMENT_NOT_FOUND`; 409 `ELEMENT_NOT_IN_MODEL` (rejected), `COLUMN_NOT_FOUND`, `COLUMN_IN_USE` (`details.fields`); 422 `TYPE_INCOMPATIBLE` (`details.typeFrom`, `typeTo`) or an invalid document; 503 `CATALOG_UNAVAILABLE` (`details.reason`; `source_unknown` when the dataset's source cannot be told), nothing changed. Audited `semantic_model.field_remapped` (ids, dataset, field and column names, model version). For a field of a query dataset, `toColumn` is a column of the query result, read by a zero-row run that is remembered per model version (see [columns of a dataset](#columns-of-a-dataset-qds7)); 503 `CATALOG_UNAVAILABLE` when it cannot be read, 403 `QUERY_DATASETS_DISABLED` when switched off and the run is needed. Spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#point-a-field-at-another-column-od16-584) |
| POST | `/semantic-models/:id/elements/:elementId/suggestions` | `semantic_models:write` | SMS.2: AI suggestions for one dataset, field or metric (`synonyms` or `description`), or one relationship (`description` only, SMA.4); never writes the model or the element and never queries the warehouse. Body `{ target: synonyms\|description, mode? (grounded\|creative, default grounded), context? (any length; used instead of the saved generation context for this request only, `""` for none), count? (1-8) }`. 200 `{ suggestions: [{ text, kind: grounded\|creative, reason, conflict?: { kind: dataset\|field\|metric, name, matchedOn: name\|label\|synonym } }], contextUsed: model\|override\|none, traceId }`. Synonyms at most 8 (default 8); descriptions 3 alternatives. Creative mode adds `creative` suggestions after the grounded ones, never instead of them. Code drops duplicates of the existing synonyms, the raw name and each other, and sets `conflict` when another field (for a dataset: another dataset; for a metric: another metric) already uses the synonym as its name, label or synonym (shown disabled). Input: names, labels, type, description, synonyms, stored profile counts, at most `semanticModel.profiling.maxSampleValues` stored sample values, neighbouring field names and the context; for a relationship or a metric its stored definition and the context, never a sample value. One call on the `suggest` phase of `agentConfigs.semanticModel` (creative: temperature +0.4, capped at 1, when the model takes one), traced in `llm_traces` with `semantic_model_id` (`traceId`). 400 bad body or `SUGGESTIONS_NOT_SUPPORTED` (synonyms of a relationship); 404 unknown model or element; 409 `ELEMENT_NOT_IN_MODEL`, `MODEL_EMPTY`; 429 over 30 per user per minute (`details.retryAfterSeconds`); 413 `PAYLOAD_TOO_LARGE`; 422 `CONTEXT_EXCEEDS_MODEL_WINDOW`; 502 `SUGGESTIONS_FAILED`, `SUGGESTIONS_INVALID_RESPONSE`. Audited `semantic_model.suggestions_requested` (`semanticModelId`, `elementId`, `elementKind`, `target`, `mode`, `contextUsed`, `traceId`, `outcome`, `count`, `conflicts`); never the prompt, context, suggestions or sample values |
| POST | `/semantic-models/:id/suggestions/synonyms` | `semantic_models:write` | SMS.4: synonym suggestions for many fields, in a background job: 202 `{ jobId, progress }`. See [Bulk synonym suggestions](#bulk-synonym-suggestions-a-background-job) |
| POST | `/semantic-models/:id/elements/draft` | `semantic_models:write` | SMA.4: AI draft of a dataset's descriptive content, a relationship or a metric; writes nothing and runs no warehouse statement. Takes no `datasetSource`: the `source_key` and `source` of an unsaved dataset say where it is, and a key the model does not have is treated as a separate connection of unknown engine. Body `{ kind: dataset\|relationship\|metric, fragment?, elementId?, request? (≤ 1,000; required for a new metric), from?, to?, dataset?, datasetFragment?, exclude? (≤ 200), mode? (grounded\|creative, default grounded), context? (any length, this request only) }`. 200 `{ drafts: [{ fragment, reason }], dropped: [{ what, reason }], contextUsed: model\|override\|none, traceId }`; `dropped` lists what was asked for or answered and is in no draft, and `drafts` can be empty. A dataset draft describes at most 400 fields, in batches of `semanticModel.describe.columnsPerCall`, two at a time; `from` and `to` give one relationship, else at most 5; prompts for relationships and metrics hold about 30,000 tokens of datasets, and those left out are in `dropped`. 400 bad body or `ELEMENT_KIND_MISMATCH`; 404 unknown model or element, `DATASET_NOT_FOUND`; 409 `ELEMENT_NOT_IN_MODEL`, `MODEL_EMPTY`, `LLM_NOT_CONFIGURED`; 429 `TOO_MANY_REQUESTS` over 20 per user per minute; 413 `PAYLOAD_TOO_LARGE`; 422 `CONTEXT_EXCEEDS_MODEL_WINDOW`; 502 `DRAFT_FAILED`, `DRAFT_INVALID_RESPONSE`. Traced in `llm_traces`; audited `semantic_model.draft_requested` (ids, kind, mode, outcome and counts). Spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#ai-drafts-sma4) |

<a id="element-provenance"></a>**Provenance of an element** (#1348). `provenance` says where the element comes from: what the model call behind it was given, and what SQL that people wrote says of it. It holds ids, names and counts, never a text, and is in no export. `null` when nothing is known, as for an element a person added. [Rules](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#57-provenance).

| `kind` | Other fields |
|---|---|
| `note`, `document` | `partId` (the part may be deleted since; titles in `GET /semantic-models/:id/context`; absent for a note given to one regeneration only); `sectionId`, `pageFrom`, `pageTo` when the call was given sections |
| `view` | `viewName` (`schema.view` or `database.schema.view`) |
| `sql_file` | `partId`; `statements`, `fingerprints`, `lastSeen?` when SQL of the file matches |
| `query_history` | `statements`, `fingerprints`, `lastSeen?` |
| `catalog`, `profile` | none |

Errors on change: 409 `ELEMENT_REFERENCED` with `details.conflicts` (the referencing keys) when a rejection would leave a dangling reference; 409 `ELEMENT_CONFLICT` (parent missing) when a restore needs an element not in the model; 422 `MODEL_INVALID` or `OSSIE_SCHEMA_INVALID` when the resulting document is not valid; nothing is saved (`MODEL_INVALID` from an element write carries `details.problems`, `{ pointer, message, code: "structural" }` with pointers into the document, and `details.fatalIssues` with the same issues as text). Each change is audited `semantic_model.element_reviewed` (ids, at most 50 keys, counts). A `PATCH /semantic-models/:id` that changes a relationship's datasets, columns or cardinality sets its `checkStatus` to `not_checked` (evidence `{ joinEdited: true }`) until the proof runs again (SMQ.13). A changed metric formula likewise sets `not_checked` (evidence `{ formulaEdited: true }`, #563).

Limits of `elements/bulk`: `ids` takes at most 1,000. A `filter` with no `ids` has no such cap: **Accept all** in the web app sends a filter. A bulk write has 60 s (and 10 s to start). Past that the answer is 503 `{ code: "BULK_TIMEOUT", message }` and nothing is changed; `.../recheck`, `.../remap` and `PUT .../domains` have the same limit and answer. A bulk reject is the slowest action, because each rejected element in the model is written on its own.

#### Bulk synonym suggestions (a background job)

Synonyms for many fields. The request answers at once; the job goes on without the client and never writes the model (save the chosen ones with `elements/bulk` action `add_synonyms`). Rules: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#bulk-synonyms-sms4).

| Method | Path | Permission | Answer |
|--------|------|------------|--------|
| POST | `/semantic-models/:id/suggestions/synonyms` | `semantic_models:write` | 202 `{ jobId, progress }` |
| GET | `/semantic-models/:id/suggestions/synonyms/:jobId` | `semantic_models:read`; own job, or `semantic_models:write` and level `edit` | 200 `{ jobId, mode, progress, result }` |
| GET | `/semantic-models/:id/suggestions/synonyms/latest` | `semantic_models:read` | 200: the caller's latest job on the model, same shape |
| POST | `/semantic-models/:id/suggestions/synonyms/:jobId/cancel` | `semantic_models:read`; own job, or `semantic_models:write` and level `edit` | 202 `{ jobId, progress }`; answered batches are kept |

- **Body:** `{ elementIds?: uuid[] (1-200 field elements, with or without synonyms), datasets?: string[], mode?: grounded|creative (default grounded), context? (any length, this request only), countPerField? (1-8, default 5) }`. Without `elementIds`: every field in the model, not rejected, with no synonym; at most 200 (`truncated` true when more matched).
- **`progress`:** the job progress view; steps `read_fields`, `ask_model` (fields), `check_suggestions`; status `running`, `completed`, `failed` or `cancelled`; `errorCode` `suggestions_failed`, `llm_timeout`, `context_exceeds_model_window`, `TOKEN_BUDGET_EXCEEDED` (the daily AI budget was used up during the job), `interrupted` (the API restarted) or `internal`.
- **`result`:** null while the job runs. `{ items: [{ elementId, dataset, field, suggestions: [{ text, kind, reason, conflict? }] }], skipped: [{ elementId?, dataset, field?, reason: not_found|not_a_field|not_in_model|dataset_not_found|llm_error|llm_timeout|invalid_response }], contextUsed, traceIds, truncated, batches, fieldCount }`. A job that failed, was cancelled or was interrupted holds what was answered until then.
- A job and its suggestions are deleted 24 hours after it ended. One audit entry `semantic_model.suggestions_requested` (`bulk: true`, ids, counts and outcome) when it ends.

| Status and code | When |
|---|---|
| 400 | Invalid body |
| 404 | Unknown model |
| 404 `SUGGESTIONS_NOT_FOUND` | No such job on the model, not yours to read or stop, or (`latest`) you have none |
| 409 `MODEL_EMPTY` | The model has no document |
| 409 `SUGGESTIONS_RUNNING` | A job of yours on this model runs (`details.jobId`) |
| 409 `SUGGESTIONS_NOT_RUNNING` | Cancel of a job that has ended |
| 413 `PAYLOAD_TOO_LARGE` | Body over 20 MB |
| 422 `CONTEXT_EXCEEDS_MODEL_WINDOW` | The context does not fit the configured model; no job starts |
| 429 | Over 5 bulk requests per user per minute (`details.retryAfterSeconds`) |

```http
POST /api/semantic-models/6f1c.../suggestions/synonyms
{ "datasets": ["orders"], "mode": "grounded" }

202
{ "data": { "jobId": "b2a4...", "progress": { "kind": "suggest_synonyms", "status": "running", "percent": 0, "canCancel": true, ... } } }

GET /api/semantic-models/6f1c.../suggestions/synonyms/b2a4...   (once ended)

200
{ "data": {
    "jobId": "b2a4...", "mode": "grounded",
    "progress": { "kind": "suggest_synonyms", "status": "completed", "percent": 100, ... },
    "result": {
      "items": [{ "elementId": "9d0e...", "dataset": "orders", "field": "ord_dt",
                  "suggestions": [{ "text": "order date", "kind": "grounded", "reason": "Expanded abbreviation" }] }],
      "skipped": [], "contextUsed": "model", "traceIds": ["41c7..."], "truncated": false, "batches": 1, "fieldCount": 1 } } }
```

#### Add a dataset from a table (SMA.3)

Catalog reads only: no model call, no row read, nothing written; spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#add-a-dataset-from-a-table-sma3). Neither route is audited; each takes 60 requests per user per minute (429 `TOO_MANY_REQUESTS`, `details.retryAfterSeconds`).

Both read one source: `sourceKey` (a source of the model), or `connectionId` and `database` together (also needs `connections:read` and `use` on the connection; the model need not have them yet); with neither, the first source. Errors of this choice: 400 `UNKNOWN_SOURCE` (`details.keys`), 400 for `sourceKey` with `connectionId` or `database`, or one of those two alone; 403 without `connections:read`; 404 unknown connection; 422 `SOURCE_NOT_DISCOVERABLE` (`details: { connectionId, reason: no_discovery\|not_tested }`); 409 `MODEL_SOURCE_MISSING`.

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/semantic-models/:id/tables/available?sourceKey=&connectionId=&database=&schema=&q=&page=&pageSize=` | `semantic_models:write` | 200 `{ database, databaseFixed, schemas: [{ name, inModel }], schema (string or null), items: [{ schema, table, type: TABLE\|VIEW, rowCountEstimate? }], total, page, pageSize, totalPages }`: the tables of `schema` that are no dataset's source in that source and database (a table read only by a dataset's query is listed). `database` is the database that was read and `databaseFixed` says whether the source names one. `schema` defaults to the first schema the model uses there; `q` matches the table name; 50 per page, at most 100. 400, 404 (model, or `SCHEMA_NOT_FOUND`), 409 `MODEL_EMPTY`, 503 `CATALOG_UNAVAILABLE` |
| POST | `/semantic-models/:id/elements/from-table` | `semantic_models:write` | Body `{ table: "schema.table", sourceKey? \| connectionId? + database? }`; 200 `{ fragment, warnings: [{ code, message }], relationships: [{ fragment, source: "foreign_key" }] }`. Warning codes `table_comment_unreadable`, `unique_keys_unreadable`, `foreign_keys_unreadable`. When the model has, or would get, several sources, the fragment names its `source_key`; send the same source as `datasetSource` when you save it. `relationships` can hold more than the 20 that `POST elements` takes with a dataset. 400, 404 (model, or `TABLE_NOT_FOUND`), 409 `TABLE_IN_MODEL` or `MODEL_EMPTY`, 503 `CATALOG_UNAVAILABLE` |

#### Add a dataset from a query (QDS.4)

Creates one dataset whose `source` is a query, after testing and checking it on the server. Spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#creating-and-checking-a-dataset-from-a-query-670) (flow, check steps, key statements). 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)).

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| POST | `/semantic-models/:id/elements/from-query` | `semantic_models:write` | Body `{ sql (1-100,000 characters), name (1-500), sourceKeys? (at most 20), datasetSource?, primaryKey (result columns, at most 50) }`, no other key. `If-Match` required. 20 per user per minute, shared with the query test. Audited `semantic_model.dataset_query_tested` and `semantic_model.element_created` (`sourceKind: "query"`; `sourcesAdded` when a source was added), never the query |

201:

```json
{ "modelVersion": 5,
  "element": { "...": "the dataset row with its fragment" },
  "fields": [ { "...": "one row per result column" } ],
  "relationships": [],
  "fragment": { "name": "customers", "source": "SELECT ...", "primary_key": ["customer_id"] },
  "warnings": [ { "code": "KEY_NOT_UNIQUE", "message": "The check of the new dataset failed" } ],
  "check": { "status": "failed", "reasonCode": "KEY_NOT_UNIQUE", "evidence": { "primaryKey": ["customer_id"] } } }
```

The new rows have origin `user` and `needs_review`; the dataset row holds the check outcome. A check that fails or is `inconclusive` does not stop the create.

Errors: 400 invalid body; 403 `QUERY_DATASETS_DISABLED`, or the permission is missing; 404 unknown model; 409 `MODEL_VERSION_STALE`, `MODEL_EMPTY`, `ELEMENT_EXISTS` (the name, or the same query on the same source(s), comments and white space aside); 422 `PRIMARY_KEY_REQUIRED` (`details.unknownColumns`), `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `QUERY_FAILS` (`details.problems`), `QUERY_TOO_LONG`, `SOURCE_REQUIRED`, `SOURCE_NOT_FOUND`, `SOURCE_NOT_DISCOVERABLE`, `MODEL_INVALID`, `OSSIE_SCHEMA_INVALID`; 428; 429 `RATE_LIMITED` (`details.retryAfterSeconds`); 503 `CONNECTION_UNAVAILABLE` (`details.reason`; nothing is created). The errors of `datasetSource` (400, 403, 404, 422) are under [Another connection](#add-a-dataset-from-a-query-qds4).

With two or more `sourceKeys` the query is [DuckDB SQL over several connections](specs/SEMANTIC-MODELS.md#several-connections-676). A table over the row cap is 503 with `details.reason: input_too_large`.

**Another connection.** `datasetSource` (test, draft, `from-query`, and `elements/check`) names the one source the query reads: `{ sourceKey }`, or `{ connectionId, database }`, which may be a connection the model does not have ([rules](specs/SEMANTIC-MODELS.md#a-query-on-another-connection-1322)). `from-query` then stores the new source with the dataset, in one write; a failed or inconclusive test stores nothing. Test, draft and check store nothing, and `reads[].sourceKey` is the key the source would get. `POST elements` still refuses a connection for a query dataset.

When the model reads every database of the chosen connection, every table of the query is written `database.schema.table` with the asked database. A table that names no database leaves the test and check `inconclusive` (`database_unknown`); `from-query` is 503 `CONNECTION_UNAVAILABLE`. A table of another database is `unknown_table`; `from-query` is 422 `QUERY_TABLE_NOT_FOUND`. An AI draft that does not name the database is refused.

| Status and code | When | `details` |
|-----------------|------|-----------|
| 400 | `datasetSource` together with a non-empty `sourceKeys` (no own code) | |
| 400 `UNKNOWN_SOURCE` | `datasetSource.sourceKey` is not a source of the model | `{ keys }` |
| 403 | `datasetSource` names a `connectionId` without `connections:read`; checked before anything is read or run | |
| 404 | `datasetSource` names a connection that does not exist (no code) | |
| 422 `SOURCE_NOT_DISCOVERABLE` | A new connection that was never tested successfully or cannot list its tables | `{ connectionId, reason: no_discovery\|not_tested }` |

#### Columns of a dataset (QDS.7)

The columns behind one stored dataset, for adding fields and for the remap of a field. Names and types only, never a value. Spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#reading-a-query-dataset-673).

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/semantic-models/:id/elements/:elementId/columns` | `semantic_models:write` | 200 `{ modelVersion, dataset, sourceKind: table\|query, columns: [{ name, dataType }], cached }`. A table dataset answers the live columns of its table. A query dataset answers the columns of its query's result, by a zero-row run in a read-only session (in DuckDB for several connections), remembered per model version (at most 10 minutes; `cached: true`). Only a read that runs the query counts toward the 20 query tests per user per minute. Not audited |

Errors: 400 `NOT_A_DATASET`; 403 `QUERY_DATASETS_DISABLED` (a query dataset while switched off, a remembered answer included; a table dataset is still read), or the permission is missing; 404 unknown model or `ELEMENT_NOT_FOUND`; 409 `ELEMENT_NOT_IN_MODEL`; 429 `RATE_LIMITED`; 503 `CATALOG_UNAVAILABLE` (`details.reason`).

#### Test a dataset query (QDS.3)

Runs the query of a dataset read-only and returns its columns, first rows and row count. Stores nothing, calls no model. Spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#testing-a-dataset-query-669) (check order, codes, engines). 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)).

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| POST | `/semantic-models/:id/dataset-queries/test` | `semantic_models:write` | Body `{ sql (1-100,000 characters), sourceKeys?, datasetSource? }`, no other key. `datasetSource`: [Another connection](#add-a-dataset-from-a-query-qds4). 20 per user per minute. Audited `semantic_model.dataset_query_tested` (source key, status, counts, duration) |

200, whatever the query does:

```json
{ "status": "passed",
  "checks": [ { "name": "read_only", "outcome": "passed" },
              { "name": "tables_exist", "outcome": "passed" },
              { "name": "runs", "outcome": "passed" },
              { "name": "column_names", "outcome": "passed" } ],
  "problems": [],
  "columns": [ { "name": "customer_id", "dataType": "integer", "fromTable": "shop.public.customers" },
               { "name": "email", "dataType": "character varying", "hidden": true } ],
  "reads": [ { "sourceKey": "shop-warehouse", "database": "shop", "schema": "public", "table": "customers" } ],
  "rows": [ [1042, "[hidden]"] ],
  "rowCount": 1284, "rowCountReason": null, "truncated": true, "durationMs": 412,
  "readOnlyLogin": true, "readOnlySession": "in_place" }
```

| Field | Values |
|-------|--------|
| `status` | `passed`, `failed`, `blocked` (not read-only), `inconclusive` (a check could not run) |
| `checks[]` | `{ name, outcome: passed\|failed\|not_run\|inconclusive, code? }` |
| `problems[]` | `{ code, line?, column?, table?, columnName?, suggestion?, engineCode?, reason? }`; never a database message. `reason` comes with `unknown_table` over several connections: `source_missing`, `source_not_chosen`, `not_a_table` or `table_as_column` |
| `columns[]` | `{ name, dataType, fromTable?, hidden? }` |
| `rows`, `rowCount`, `truncated` | Only when `passed`; otherwise `[]`, `null`, `false`. At most `semanticModel.queryDatasets.testRowLimit` rows |
| `rowCountReason` | `timeout`, `unavailable` or `null` |
| `readOnlyLogin` | `true`, `false`, `"unknown"` |
| `readOnlySession` | `in_place`, `not_offered`, `not_checked` |

A column is sensitive when its name, or any column it derives from, matches `dataAgent.valueIndex.denyPatterns`, whatever its alias. Its values are `"[hidden]"`. When derivation cannot be proven and a deny-pattern name appears in the query, every column is hidden. Problem codes also include `input_type_not_supported` and `permission_denied` (both leave `runs` `inconclusive`; `table`, and `columnName` when known, several connections only). `unknown_table` can carry `reason` `system_catalog` or `not_read_for_certain`.

Errors: 400 invalid body; 403 `QUERY_DATASETS_DISABLED`, or the permission is missing; 404 unknown model; 422 `QUERY_TOO_LONG` (`details: { length, maxQueryLength }`), `SOURCE_REQUIRED` (several sources or none; `details.sourceKeys`), `SOURCE_NOT_FOUND` (`details.sourceKey`), `SOURCE_NOT_DISCOVERABLE` (`details: { connectionId, reason: "no_discovery" }`); 429 `RATE_LIMITED` (`details.retryAfterSeconds`). The route does not answer 503: a connection that is down is a 200 `inconclusive`. The errors of `datasetSource` are under [Another connection](#add-a-dataset-from-a-query-qds4).

**Several connections.** With two or more `sourceKeys` the query is DuckDB SQL and names each table `<source>.<schema>.<table>` ([rules](specs/SEMANTIC-MODELS.md#several-connections-676)). The response adds:

```json
{ "inputs": [ { "sourceKey": "shop-warehouse", "table": "public.orders", "rows": 5120, "durationMs": 230 },
              { "sourceKey": "crm", "table": "public.accounts", "rows": 340, "durationMs": 95 } ],
  "joinMs": 18, "inputRowCap": 10000 }
```

A table with more rows than `inputRowCap` is the problem `input_too_large` (with `table` as `<source>.<schema>.<table>`) and `runs` is `inconclusive`. `inputs` is present only when tables were read.

#### Draft a dataset query with AI (QDS.5)

Drafts the query of a query dataset from a request in plain language. It runs no query and stores nothing but the LLM trace. Spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#drafting-a-dataset-query-with-ai-671) (what the model sees, how tables are chosen, the check). 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)).

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| POST | `/semantic-models/:id/dataset-queries/draft` | `semantic_models:write` | Body `{ request (1-2,000 characters), currentSql? (≤ 100,000), sourceKeys?, datasetSource?, history?: [{ role: user\|assistant, text (≤ 4,000) }] (≤ 10 turns) }`, no other key. 20 per user per minute. Audited `semantic_model.dataset_query_drafted` (ids, source keys, outcome, counts, codes; never the request or a query) |

200:

```json
{ "sql": "SELECT c.customer_id, c.region FROM public.customers AS c",
  "explanation": "One row per customer with its region.",
  "reads": [ { "sourceKey": "shop-warehouse", "database": "shop", "schema": "public", "table": "customers" } ],
  "changed": [],
  "problems": [],
  "traceId": "0b6f3c1e-5a1d-4c55-9d0e-2f4a7b9c1d22" }
```

| Field | Values |
|-------|--------|
| `sql` | The draft, or `null` when no acceptable query was produced |
| `explanation` | Plain sentences; when the catalog was cut, it ends with the tables considered |
| `reads` | The tables the draft reads; `[]` without a draft |
| `changed` | `[{ line }]`: lines of `sql` that are new or changed against `currentSql`; `[]` without one |
| `problems[]` | `{ code, line, column, table?, suggestion? }`: the codes of the read-only rules, plus `write_requested`. `[]` with `sql` or when the model wrote none |
| `traceId` | The LLM trace of the last call; `null` when it could not be stored |

Errors: 400 invalid body; 403 `QUERY_DATASETS_DISABLED`, `QUERY_DRAFT_DISABLED`, or the permission is missing; 404 unknown model; 409 `MODEL_SOURCE_MISSING` (the model has no source), `LLM_NOT_CONFIGURED`; 422 `QUERY_TOO_LONG` (`details.maxQueryLength`), `SOURCE_REQUIRED`, `SOURCE_NOT_FOUND`, `CONTEXT_EXCEEDS_MODEL_WINDOW`; 429 `RATE_LIMITED` (`details.retryAfterSeconds`); 502 `DRAFT_FAILED`, `DRAFT_INVALID_RESPONSE` (`details.traceId`); 503 `CATALOG_UNAVAILABLE` (`details.reason`).

`datasetSource` names one source instead, also of a connection the model does not have; its errors (400, 403, 404, 422) are under [Another connection](#add-a-dataset-from-a-query-qds4).

With two or more `sourceKeys` the model gets the catalog of each chosen source and is asked for DuckDB SQL with [prefixed table names](specs/SEMANTIC-MODELS.md#several-connections-676).

#### Regenerating part of a model and schema drift (SMQ.16)

Regenerate datasets, retry failed tables or add new tables of an existing model without losing review work; spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#regenerating-part-of-a-model-smq16).

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| POST | `/semantic-models/:id/runs` | `semantic_models:generate` | Body `{ scope: datasets\|context_change\|failed_tables\|new_tables, datasets? (1-2,000 names; required for datasets and context_change, refused otherwise), tables? (1-200, each `schema.table` (first source), `{ sourceKey, schema, table }` or `{ connectionId, database, schema, table }`; required for new_tables, optional for failed_tables), instructions? (any length), includeMetrics? (default false; true for context_change), contextMode? (model\|override, default model), context? (any length; required with override, refused otherwise), saveContext? (default false; only with override) }`; optional `If-Match`. `model` reads the saved generation context, `override` reads `context` for this run only, and `saveContext` also saves it to the model (audited `semantic_model.context_updated`, raises the model version). The run's `instructions` holds the context, a blank line, then the one-off instructions; without a context, the instructions unchanged. 201 the run, already started (same shape as `GET /semantic-models/runs/:runId`, `status: executing`, with `progress`, `semanticModelId` set, `plan: { kind: "regeneration", scope, datasets, tables, includeMetrics, baseModelVersion }`). Follow it with `GET /semantic-models/runs/:runId` or the stream. 409 `MODEL_EMPTY`, `MODEL_VERSION_STALE`, `RUN_IN_PROGRESS` (`details.runId`), `NO_FAILED_TABLES`, `TABLES_IN_MODEL` (`details.keys`), `LLM_NOT_CONFIGURED` (no context is saved); 400 `UNKNOWN_DATASETS`, `DATASET_WITHOUT_TABLE`, `UNKNOWN_SOURCE`, `NOT_FAILED_TABLES` (`details.keys`); 403 a table names a `connectionId` without `connections:read`; 404 unknown model or new connection; 422 `SOURCE_NOT_DISCOVERABLE` (a new source; `details: { connectionId, reason }`), `SELECTION_TOO_LARGE`. A new source is stored when the run is merged; 400 text that cannot be stored; 413 `PAYLOAD_TOO_LARGE` (20 MB transport limit). `context_change` (#1341) runs as `datasets`, for the datasets that a changed context is about (`context/impact`); run and change history name it. A dataset whose `source` is a query is in scope of `datasets`, `context_change` and `failed_tables` like any other: its fields are described again from a profile of the query, and `source`, `source_keys` and `primary_key` stay as stored. The run names it `(query).<dataset>` (`plan.tables`, progress, `failedTables`; `plan.queryDatasets` lists the names). `new_tables` takes tables only. `DATASET_WITHOUT_TABLE` is for a `source` that is neither a table nor a query. 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)); with `saveContext`, 503 `BULK_TIMEOUT` when saving the context takes too long. After either, nothing is changed and no run is started |
| GET | `/semantic-models/:id/drift` | `semantic_models:read` | 20 per user per minute (429 `TOO_MANY_REQUESTS`, `details.retryAfterSeconds`). 200 `{ semanticModelId, modelVersion, checkedAt, status: checked\|partial\|inconclusive, schemas, newTables[{ table, type, previouslyFailed }], removedTables[{ dataset, table }], newColumns[{ dataset, table, column, dataType }], removedColumns[{ dataset, table, field, column }], changedTypes[{ dataset, table, field, column, modelType, liveType }], inconclusiveTables[{ dataset, table, column?, reasonCode }], uncheckedFields, counts, failedTables }`. Each source is read on its own connection, in parallel. With several sources the response adds `sources[{ key, status: checked\|partial\|unavailable, reasonCode? }]` (a source with nothing to read, that is no schema of it was to be read, is left out, not reported as `checked`) and every entry of `schemas`, `newTables`, `removedTables`, `newColumns`, `removedColumns`, `changedTypes` and `inconclusiveTables` has `sourceKey` (and `database` where the source has several); with one source neither appears. The datasets of an `unavailable` source are in `inconclusiveTables`, never reported as unchanged or removed. A dataset whose source cannot be told is there with `reasonCode: source_unknown`. A table or column is matched without letter case. On PostgreSQL, a table that exists and the login may not read, or a column of a field without a `SELECT` grant (named in `column`), is in `inconclusiveTables` with `permission_denied`, never in `removedTables` or `removedColumns` (`status` `partial`); a table the login may read that the listing leaves out, or an existence check that fails, is `discovery_failed`. Other engines cannot tell hidden from gone and report it as removed. Read-only catalog reads, no model call, no values; 409 `MODEL_EMPTY` or `MODEL_SOURCE_MISSING`. A query dataset is compared with the result of its query: its entries in `removedTables`, `newColumns`, `removedColumns` and `changedTypes` have `sourceKind: "query"` and, for columns, an empty `table`; one that cannot be read is in `inconclusiveTables` with `sourceKind: "query"` and a reason code ([spec](specs/SEMANTIC-MODELS.md#schema-drift)). A query adds no `newTables` entry. For a query over several connections, columns are compared by name and kind of type, entries carry `sourceKeys`, and a removed or unreadable table carries its `sourceKey`. An `inconclusiveTables` entry of such a query names the table the reason is about (`table`, `sourceKey`) and, for `input_type_not_supported`, its `column` (names only) |
| GET | `/semantic-models/:id/elements/:elementId` | `semantic_models:read` | 200 the element row, [`provenance`](#element-provenance) included, with `fragment` (as in the model, or a rejected element's stored fragment), `review` (as in the list), `regeneratedProposal: { runId, fragment } \| null` and `modelVersion`. List items also carry `regeneratedProposal: { runId, summary } \| null` |
| POST | `/semantic-models/:id/elements/:elementId/proposal` | `semantic_models:write` | `If-Match` required. Body `{ action: apply\|dismiss }`; 200 `{ action, modelVersion, element }`. `apply` puts the regenerated version in the model (row `accepted`, not edited, `provenance` null); `dismiss` keeps the model. A regenerated relationship follows the proof rule: with the same join (datasets and columns) as a relationship whose check is `failed`, `apply` is 409 `RELATIONSHIP_NOT_PROVEN` (`details.keys`); with another join it is accepted and its check goes back to `not_checked`. 409 `NO_PROPOSAL`, `ELEMENT_CONFLICT`, `MODEL_VERSION_STALE`; 422 `MODEL_INVALID`, `OSSIE_SCHEMA_INVALID`; 503 `BULK_TIMEOUT` when the write takes too long; 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)); nothing is changed after either; audited `semantic_model.element_reviewed` (`apply_proposal` / `dismiss_proposal`) |

Merge rules: an accepted or edited element is never overwritten (a different regenerated version becomes its `regeneratedProposal`); an unedited `needs_review` element is replaced; a rejected element stays rejected; new elements arrive `needs_review`; a field not produced again is flagged `no_longer_generated`; a field whose column disappeared is kept and flagged `column_missing`; elements and relationships of datasets outside the scope are never touched. The run report adds a `regeneration` block (scope, merge counts, element ids per outcome, `outOfDateOntologies: [{ id, name }]` whose `source_model_hash` no longer matches, of those you have access to, and `outOfDateOntologiesHidden`, the number of the others). Run creation is audited `semantic_models:run:create` (with `contextMode`, `contextLength`, `contextSaved`), the merge `semantic_models:run:merge` (ids and counts only). Both carry `sourcesAdded: [{ connectionId, databaseName }]` when the run adds a source.

#### Domains (SMQ.19)

Business domains of a model and the domain of each dataset; spec: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#domains-smq19). A domain is Knecta extension data of the document, not part of the model hash or of an element's content: a change here never marks an element edited or an ontology out of date.

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/semantic-models/:id/domains` | `semantic_models:read` | 200 the domains and the model version; 404 unknown model |
| PUT | `/semantic-models/:id/domains` | `semantic_models:write` | Replace the domains and the assignments in one validated write; `If-Match` required; audited `semantic_model.domains_changed` |
| POST | `/semantic-models/:id/domains/suggest` | `semantic_models:generate` | Suggest domains with the `domains` model; writes nothing; 10 per user per minute; audited `semantic_model.domains_suggested` |

`GET /semantic-models/:id/domains` (also the shape of a `PUT` response, with the new `modelVersion`):

```json
{
  "modelVersion": 7,
  "domains": [
    { "name": "Sales", "description": "Orders, customers and sales territories.", "origin": "schema", "status": "accepted", "datasetCount": 2 },
    { "name": "Human resources", "description": "Employees and their departments.", "origin": "ai", "status": "suggested", "datasetCount": 1 }
  ],
  "unassignedCount": 1,
  "datasets": [
    { "name": "sales_order", "label": "Sales order", "schema": "Sales", "description": "One row per customer order.", "domain": "Sales", "reason": "It is in the Sales schema." },
    { "name": "customer", "label": "Customer", "schema": "Sales", "description": "A person or company that buys.", "domain": "Sales", "reason": "It is in the Sales schema." },
    { "name": "employee", "label": "Employee", "schema": "HumanResources", "description": "A person employed by the company.", "domain": "Human resources", "reason": "Employees and departments belong together." },
    { "name": "build_version", "label": null, "schema": "dbo", "description": "", "domain": null, "reason": null }
  ]
}
```

`origin` is `schema`, `ai` or `user`; `status` is `suggested`, `accepted` or `edited`. A dataset's `description` is its first sentence.

`PUT /semantic-models/:id/domains` takes the whole wanted state and `If-Match: <modelVersion>` (428 `PRECONDITION_REQUIRED` absent, 409 `MODEL_VERSION_STALE` stale; 503 `BULK_TIMEOUT` when the write takes too long, 504 `REQUEST_TIMED_OUT` after 50 seconds; nothing is changed on either):

```json
{
  "domains": [
    { "name": "Sales", "status": "accepted" },
    { "name": "People", "previousName": "Human resources", "description": "Employees, departments and pay." },
    { "name": "Purchasing", "description": "Vendors and purchase orders.", "origin": "ai" }
  ],
  "assignments": [
    { "dataset": "build_version", "domain": null },
    { "dataset": "employee", "domain": "People" },
    { "dataset": "vendor", "domain": "Purchasing", "reason": "Vendors are who the company buys from." }
  ]
}
```

- `previousName` renames a domain; its datasets follow. A domain of the model that is not listed is removed, and its datasets become unassigned unless the body assigns them elsewhere (that is a merge). A dataset not listed keeps its domain.
- A new domain gets origin `user` and status `edited`. With `origin: "ai"` (a suggested domain the user applies) it gets origin `ai` and status `accepted`. `origin` takes no other value on a new domain, and on an existing domain it must equal the stored origin (it is then ignored): anything else is a 422 `DOMAINS_INVALID` problem. A domain whose name or description changed becomes `edited` and keeps its origin. `status: "accepted"` accepts an unchanged `suggested` domain; no other status value has an effect.
- Names are unique without regard to letter case, at most 60 characters; descriptions at most 300. An assignment names a dataset of the model and a domain of the list, or `null`.
- An assignment may carry a `reason` (trimmed, at most 200 characters, longer is a 422 problem). When the assignment sets a domain, it is stored as the dataset's reason, also when the dataset stays in its domain. Without one, a dataset that moves keeps no reason and one that stays keeps the reason it had. A reason next to `"domain": null` is ignored.
- A body that changes nothing writes nothing and returns the current version. A change bumps `modelVersion`; no element row changes.

`POST /semantic-models/:id/domains/suggest` takes an optional body `{ "llmProvider": "openai" }` (the default provider when omitted). It runs the suggestion of a generation run on the stored model, with the model's generation context, and saves nothing; apply what you keep with `PUT`:

```json
{
  "modelVersion": 7,
  "domains": [
    { "name": "Purchasing", "description": "Vendors and purchase orders.", "origin": "ai", "status": "suggested", "datasetCount": 2, "existing": false },
    { "name": "Sales", "description": "Orders, customers and sales territories.", "origin": "schema", "status": "accepted", "datasetCount": 2, "existing": true }
  ],
  "unassignedCount": 1,
  "datasets": [
    { "name": "vendor", "label": "Vendor", "schema": "Purchasing", "description": "A company the business buys from.", "domain": "Purchasing", "reason": "Vendors are what purchase orders are placed with.", "currentDomain": null }
  ],
  "assignments": [{ "dataset": "vendor", "domain": "Purchasing", "reason": "Vendors are what purchase orders are placed with." }],
  "report": { "answer": "suggested", "suggested": 1, "fromSchema": 0, "fromAi": 1, "unassignedDatasets": 1, "droppedNames": 0 },
  "usage": { "promptTokens": 1840, "completionTokens": 310 }
}
```

`datasets` lists every dataset of the model, with its suggested `domain` and `reason` and the `currentDomain` it has now. `existing: true` marks a suggestion whose name the model already has (the stored entry is returned). `report.answer` is `suggested`, `schema_only` (the call failed twice and the schema domains were used; `report.fallback` is `llm_error` or `invalid_response`), `failed` or `skipped` (`report.skippedReason` is `domains_disabled` or `fewer_than_two_datasets`; nothing is called and no token is spent).

Errors: 404 unknown model; 409 `MODEL_EMPTY` (no stored document; `PUT` and `suggest`), `LLM_NOT_CONFIGURED` (`suggest`); 400 invalid body; 422 `DOMAINS_INVALID` with `details.problems` (`[{ pointer, message }]`, for example `/domains/1/name` or `/assignments/employee`), or `OSSIE_SCHEMA_INVALID` when the document would no longer match the schema (`PUT`); 429 `RATE_LIMITED` with `details.retryAfterSeconds` (`suggest`); 422 `CONTEXT_EXCEEDS_MODEL_WINDOW` (`suggest`). Audit entries hold ids and counts only.

#### Change history (CH.5)

What changed in a semantic model or in the business layer of an ontology, who did it and when. Design and field meanings: [`CHANGE-HISTORY.md`](specs/CHANGE-HISTORY.md#api). `H` is one of:

- `/semantic-models/:id/history` (`semantic_models:read`; to pin, `semantic_models:write`)
- `/ontologies/:id/business/history` (`ontologies:read`; to pin, `ontologies:write`)

Both have the same routes and answers. A personal access token is accepted. Reading is not audited, and no element text or name of a version is logged. One element of a semantic model can also be [restored](#restoring-one-element), and so can [a whole model](#restoring-a-whole-model), and [the business layer](#restores-of-the-business-layer-ch8) or one element of it.

| Route | Answer |
|---|---|
| `GET H` | The versions, newest first |
| `GET H/authors` | `{ items: [{ id, displayName }] }`, the people who made a version |
| `GET H/:version` | One version with the elements it changed |
| `GET H/compare?from=&to=` | The elements that differ between two versions |
| `GET H/elements/:lineageId` | One element through time |
| `PUT H/:version/pin` | Names a version, so that it is never deleted by age |
| `DELETE H/:version/pin` | Takes the name away |
| `GET /semantic-models/:id/elements/:elementId/history` | The same, by element id |
| `GET /ontologies/:id/business/concepts/:name/history` | The same, by concept name |
| `POST /ontologies/:id/business/history/:version/elements/:lineageId/restore` | [Restore](#restores-of-the-business-layer-ch8) of one element |
| `POST /ontologies/:id/business/history/:version/restore` | [Restore](#restores-of-the-business-layer-ch8) of the whole layer |
| `GET /change-history/stats` | How much is stored, of all of them (`system_settings:read`) |

**`GET H`** takes `page` (1), `pageSize` (25, at most 100), `userId`, `type` (`edit`, `review`, `import`, `generation`, `check`, `restore`, `pinned`), `from` and `to` (ISO 8601 with a time zone, `to` exclusive) and `q` (1-200 characters, part of the name of a changed element; request logs show `q=[redacted]`):

```json
{
  "data": {
    "items": [
      {
        "version": 48, "action": "element_edited", "createdAt": "2026-12-26T15:14:00.000Z",
        "actor": { "id": "8d0c...", "displayName": "Javier Castillo" },
        "counts": { "metric": { "added": 0, "changed": 1, "removed": 0, "affected": 0 } },
        "labels": [{ "kind": "metric", "key": "net_revenue", "fields": ["expression"] }],
        "elementCount": 1, "reason": null, "fileName": null, "restoredFromVersion": null, "semanticModel": null, "renamedDomains": null,
        "current": true, "pin": null, "marks": [], "untrackedBefore": false, "detailOmitted": false
      }
    ],
    "total": 1, "page": 1, "pageSize": 25, "totalPages": 1,
    "currentVersion": 48, "historyStartsAt": "2026-12-26T15:14:00.000Z", "retentionDays": 365
  }
}
```

`actor` is `null` when no person did it. `semanticModel` is `{ id, name }` in a version `data_connected`, which connected that semantic model to the ontology and lists no elements; else `null`. Without `use` on that model it is `{ "hidden": true }`. `renamedDomains` is `{ total, domains: [{ from, to }] }` in a version `imported` of a business layer whose Excel workbook renamed domains, those merged into another one included: at most 3 are listed and `total` counts all. Else it is `null`, also for versions stored before this field. `contextChange` is `{ notesAdded, notesChanged, notesRemoved, filesAdded, filesReplaced, filesRemoved }`, counts only, in a version that changed the generation context, a restore included; a removed and an added file of the same name, without case, are one replaced. `regenerationScope` is the scope of the run that made a version `regenerated`, for example `context_change`. Both are absent otherwise, and in versions stored before #1341. The first read of a model or a layer without history stores its first version (`action: "baseline"`, no person, no elements). `historyStartsAt` is the time of the oldest version after which none is missing: older single versions stay when they are pinned, or needed to go back. `retentionDays` is the setting `changeHistory.retentionDays`; 0 keeps everything.

**`GET H/:version`** gives the same fields, `previousVersion`, `restorableWhole` and a page of elements in `items` (`page`, `pageSize` 50, at most 200), changed ones first:

```json
{
  "lineageId": "5b1e...", "parentLineageId": null, "elementId": "c07a...", "kind": "metric",
  "key": "net_revenue", "previousKey": null, "change": "changed", "fields": ["expression"], "affectedOnly": false,
  "before": { "fragment": { "name": "net_revenue" }, "row": { "reviewStatus": "accepted" } },
  "after": { "fragment": { "name": "net_revenue" }, "row": { "reviewStatus": "accepted" } },
  "usedBy": { "verifiedQueries": 2, "concepts": 1, "metrics": 0 }
}
```

`usedBy` counts what uses the element today; `null` means not known. **`GET H/compare`** answers `{ from, to, counts, contextChange?, items, total, page, pageSize, totalPages }` with the same elements. The three routes for one element answer `{ lineageId, kind, key, currentVersion, exists, omittedVersions, items, … }`, one item per version that changed it.

**`PUT H/:version/pin`** takes `{ "name": "Before the audit" }`: 1 to 120 characters after trimming, without control characters. It replaces an earlier name, also that of another person, and stores a full copy of the version when it has none:

```json
{ "data": { "version": 48, "pin": { "name": "Before the audit", "by": { "id": "8d0c...", "displayName": "Javier Castillo" }, "at": "2026-12-26T15:20:00.000Z" } } }
```

**`DELETE H/:version/pin`** answers 204, also for a version without a name. The version stays until it is deleted by age. Both wait for a write of the model or layer that is going on. Audited `semantic_model.version_pinned` and `semantic_model.version_unpinned`, or `ontology.business_version_pinned` and `ontology.business_version_unpinned`, with the version and never the name; an unpin that changes nothing is not audited. Errors of the two: 422 `PIN_NAME_INVALID`; 409 `SEMANTIC_MODEL_DELETING` or `ONTOLOGY_DELETING`; 503 `BULK_TIMEOUT`, nothing changed.

**`GET /change-history/stats`** has counts only. `bytes` is the size of the history tables with their indexes:

```json
{ "data": { "versions": 1284, "semanticModels": 6, "ontologies": 4, "bytes": 48234496, "pinnedVersions": 9 } }
```

Errors: 404 for an unknown model or ontology, `HISTORY_VERSION_NOT_FOUND` (`details.version`) and `HISTORY_ELEMENT_NOT_FOUND`; 409 `HISTORY_UNREADABLE` when a version cannot be read back exactly; 400 for an invalid parameter; 429 `TOO_MANY_REQUESTS` with `details.retryAfterSeconds` above 120 requests per user per minute (`compare` 60), each kind of route counted on its own; 503 `BULK_TIMEOUT` when the first version took too long to record (nothing is recorded, a later read tries again).

##### Restoring one element

`POST /semantic-models/:id/history/:version/elements/:lineageId/restore` (`semantic_models:write`) brings one element back as it was **after** version `:version`: a dataset, field, relationship or metric. With the lineage of the model, the domains or a context part, it brings back the model's own properties, all domains or the whole context. The restore is one new version; the older ones stay.

- **Body:** `{ "dryRun": false, "reason": "..." }`, both optional; `reason` has at most 500 characters and is kept with the version, never logged or audited.
- **`If-Match`:** the current model version. Required to restore (428 when absent); optional on a dry run. A stale one is 409 `MODEL_VERSION_STALE` in both.
- **Limits:** 30 per user per minute, dry runs included (429 `TOO_MANY_REQUESTS`). Restoring another query of a dataset that is in the model also counts toward the 20 query tests per minute (429 `RATE_LIMITED`).
- **Check:** before the write, the element is checked on the data source, read-only, and the outcome is stored in the same version. A relationship or metric that fails comes back with review status `needs_review`. A check that cannot run is `inconclusive`, with a warning.

A dry run writes nothing and is 200 also when the restore would be refused:

```json
{
  "data": {
    "canRestore": true,
    "refusals": [],
    "fromVersion": 47,
    "nextVersion": 49,
    "changes": [
      {
        "kind": "metric", "lineageId": "uuid", "parentLineageId": null, "key": "net_revenue", "previousKey": null,
        "change": "changed", "fields": ["expression"],
        "before": { "fragment": {}, "row": {} }, "after": { "fragment": {}, "row": {} }
      }
    ],
    "changesTotal": 1,
    "impact": {
      "check": { "type": "metric_dry_run", "status": "passed", "reasonCode": null },
      "dependents": [],
      "verifiedQueries": [{ "ontologyId": "uuid", "id": "uuid", "question": "Net revenue by month" }],
      "concepts": [{ "ontologyId": "uuid", "name": "Net revenue", "effect": "mapping_affected" }],
      "ontologiesOutOfDate": [{ "id": "uuid", "name": "Sales", "builtFromVersion": 43 }],
      "warnings": []
    }
  }
}
```

`changes` has the restored element first, then the fields and metrics that come back with a dataset, or the other parts of the context; at most 200, and `changesTotal` counts all. `change` is `added` (`before` is null), `removed` (`after` is null) or `changed`; only a `changed` one has `fields`. Other elements that change with it are in `impact.dependents`, not in `changes`. A refused dry run still shows what it had worked out.

`check.type` is `relationship_proof`, `metric_dry_run`, `dataset_query` or `catalog`; `check` is null when nothing is checked. `dependents[].effect` is `rewritten`, `check_reset` or `needs_edit`. `warnings[].code` is `CHECK_FAILED`, `CHECK_NOT_RUN`, `DATASET_GONE` or a warning of the check. Verified queries and concepts are listed, never changed.

A restore answers 200 `{ version, element, impact }`. `element` is the element row with its `fragment` and its `lineageId`, `kind` and `key`; it is null for the model, the domains and the context. A refused one answers the first refusal, `{ code, message, details }`, and writes nothing:

| Code | Status | When |
|---|---|---|
| `RESTORE_PARENT_MISSING` | 409 | The dataset of a field, or a dataset of a relationship, is not in the model (`details.missing`) |
| `RESTORE_REFERENCE_MISSING` | 409 | The older formula or join names a field that is not in the model (`details.missing`) |
| `RESTORE_COLUMN_MISSING` | 409 | The data source no longer has the table or column (`details.missing`) |
| `RESTORE_NAME_TAKEN` | 409 | Another element has the older name, table or query (`details.kind`, `details.key`) |
| `RESTORE_ELEMENT_ABSENT` | 409 | The element was not in the model at that version: reject it instead |
| `RESTORE_NOTHING_TO_CHANGE` | 409 | It is as it was |
| `RESTORE_SOURCE_MISSING` | 422 | The model no longer reads the connection of the dataset, or the older version does not say which connection a query read and it cannot be told. A query dataset without `source_keys` comes back on the one source the model had then |
| `RESTORE_INVALID` | 422 | The model would not be valid (`details.problems`) |
| `QUERY_DATASETS_DISABLED` | 403 | A dataset from a query while these are switched off |
| `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `QUERY_TOO_LONG`, `QUERY_FAILS`, `PRIMARY_KEY_REQUIRED` | 422 | The older query no longer passes the rules or no longer runs |

404 for an unknown model, `HISTORY_VERSION_NOT_FOUND` or `HISTORY_ELEMENT_NOT_FOUND`, and 409 `HISTORY_UNREADABLE`, on a dry run too. Audited `semantic_model.restored`: `{ semanticModelId, fromVersion, modelVersion, elementIds, kind, checkStatus }`.

##### Restoring a whole model

`POST /semantic-models/:id/history/:version/restore` (`semantic_models:write`) makes a semantic model what it was **after** version `:version`: its document, its domains and its element rows, with their review state, those of rejected elements too. It undoes, for example, an import in replace mode, a bulk review or a regeneration. The generation context, the name, the description and the sources stay as they are now. The restore is one new version, so it can be undone too.

- **Body:** `{ dryRun?, reason? }`, and **`If-Match`**, both as in [the restore of one element](#restoring-one-element).
- **Limits:** 10 per user per minute, dry runs included (429 `TOO_MANY_REQUESTS`).
- **Nothing is sent to the data source.** The content comes back with the check results it had, and `impact.warnings` says so (`CHECK_NOT_RUN`). The [Ontology Doctor](#ontology-doctor) or a recheck checks it again.

A dry run writes nothing and is 200 also when the restore would be refused:

```json
{
  "data": {
    "canRestore": true,
    "refusals": [],
    "fromVersion": 47,
    "nextVersion": 49,
    "undone": [{ "version": 48, "action": "imported", "type": "import" }],
    "undoneTotal": 1,
    "counts": { "metric": { "removed": 1, "changedBack": 0, "addedBack": 2 } },
    "impact": {
      "check": null,
      "dependents": [],
      "verifiedQueries": [{ "ontologyId": "…", "id": "…", "question": "Net revenue by month" }],
      "concepts": [{ "ontologyId": "…", "name": "Order", "effect": "not_connected" }],
      "ontologiesOutOfDate": [{ "id": "…", "name": "Sales", "builtFromVersion": 48 }],
      "warnings": [{ "code": "CHECK_NOT_RUN", "message": "…", "details": { "fromVersion": 47 } }]
    }
  }
}
```

`undone` has the versions that the restore undoes, newest first, at most 50, with every field that the list of versions gives (shortened here); `undoneTotal` counts all. `counts` has only the kinds that change. `verifiedQueries` are the active ones that read a dataset or field that goes away or reads something else; `concepts` those whose mapping loses its data (warning `MAPPING_TARGET_MISSING`). Both are listed, never changed. `ontologiesOutOfDate` are the ontologies to rebuild after the restore. For a semantic model the three lists hold only ontologies you have access to, and `impact.hidden: { verifiedQueries, concepts, ontologiesOutOfDate }` counts the rest. A restore that changes more than texts, over a connection you may not use, is refused with 403 `CONNECTION_ACCESS_REQUIRED` (a dry run answers `canRestore: false`).

A restore answers 200 `{ version, counts, impact }`, the same counts and impact. A refused one answers the first refusal, `{ code, message, details }`, and writes nothing:

| Code | Status | When |
|---|---|---|
| `RUN_IN_PROGRESS` | 409 | A generation run of the model is live (`details.runId`) |
| `RESTORE_NOTHING_TO_CHANGE` | 409 | The model is as it was |
| `HISTORY_UNREADABLE` | 409 | That version cannot be read back exactly |
| `RESTORE_SOURCE_MISSING` | 422 | The model no longer reads the connection of a dataset, or the older version does not say which connection a query read and it cannot be told; one refusal per dataset. A query dataset without `source_keys` comes back on the one source the model had then |
| `RESTORE_INVALID` | 422 | That version is not valid by the rules of today (`details.problems`) |
| `QUERY_DATASETS_DISABLED` | 403 | It has a dataset from a query that is not in the model now, while these are switched off |
| `QUERY_NOT_READ_ONLY`, `QUERY_TABLE_NOT_FOUND`, `QUERY_TOO_LONG`, `PRIMARY_KEY_REQUIRED` | 422 | Such a query no longer passes the rules (`details.problems`). `QUERY_TABLE_NOT_FOUND` is a table outside the sources of the model; whether a table still exists is not looked up |

These are errors on a dry run too: 404 for an unknown model or `HISTORY_VERSION_NOT_FOUND`, 409 `MODEL_VERSION_STALE` or `SEMANTIC_MODEL_DELETING`, and 429. A write that takes too long is 503 `BULK_TIMEOUT` and changes nothing. Audited `semantic_model.restored`: `{ semanticModelId, fromVersion, modelVersion, counts }`.

#### Context files

A file added to a model's context is read by the API, in a process of its own, and **only its text is kept** (#1337). Behaviour: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#context-files).

**`POST /semantic-models/:id/context/files`** (`semantic_models:write`; `multipart/form-data`, one field `file`).

- `?staged=false` (default): when the file is read it joins the context, at the end, and the model version goes up (audited `semantic_model.context_file_added`: ids, kind, counts and codes, never the name or text). This also happens for a file that cannot be read: it is listed with its reason and adds no text. When the context was filled while the file was read, the job ends `failed` with `context_file_limit`: the text is kept, `staged` stays `true`, and the person who uploaded it saves it with a `PUT` after removing another file, within 24 hours.
- `?staged=true`: it joins only when a `PUT .../context` names its `fileId` (the screen's Save). `DELETE` takes it back. Not saved, it is deleted after 24 hours.

| Accepted | Limit |
|---|---|
| PDF (told by its content, whatever the name) | `semanticModel.context.files.maxPdfMb` (1-50 MB, default 50), `maxPages` (10-5000, default 1,000) |
| `.md`, `.txt`, `.csv`, `.yaml`, `.yml`, `.json` (kind `file`), `.sql` (kind `sql`), told by the name; UTF-8, or UTF-16 with a byte order mark | 20 MB |

**202** `{ fileId, jobId, progress }`. `progress` is the usual job view with the steps `read_file` (`done`/`total` pages for a PDF), `save_text` and `split_sections` (skipped when the text could not be split; the file stays usable and the next read of the context splits it); the job type is `context_file` ([`GET /jobs/mine`](#work-in-progress)).

| Status | Code | When |
|---|---|---|
| 400 | | No multipart body, no file in the field `file`, the file did not arrive whole, or a bad `staged` |
| 404 | | Unknown model |
| 409 | `CONTEXT_FILE_LIMIT` | The model already has 50 files (`details.maxFiles`). The limit counts the saved files and those still read that will join by themselves, of anybody; at an upload also your own files that wait to be saved, never those of others. |
| 409 | `SEMANTIC_MODEL_DELETING` | The model is being deleted |
| 413 | `PAYLOAD_TOO_LARGE` | Over the limit of its type (`details.maxMb`) |
| 422 | `UNSUPPORTED_TYPE` | Not an accepted type, or a `.pdf` file that is no PDF |
| 429 | `RATE_LIMITED` | Over 60 files per user per minute, per API process (`details.retryAfterSeconds`) |

**`GET .../context/files/:fileId`** (`semantic_models:read`): `{ fileId, jobId (null once the job is deleted), staged, kind: file|sql, fileName, mime, bytes, pages, pagesRead, pagesWithoutText, chars, words, readStatus: read|partial|unreadable|null, readCode, progress (null 24 hours after the job ended) }`. `readStatus` is null while the file is read. 404 `CONTEXT_FILE_NOT_FOUND`: unknown, another person's unsaved file, or a part that is no uploaded file.

| `readCode` | Meaning |
|---|---|
| `NO_TEXT` | No text in the file, for example a scanned PDF. Knecta does no OCR |
| `ENCRYPTED` | The PDF is protected |
| `TOO_LARGE` | Over 20,971,520 characters of text |
| `TOO_MANY_PAGES` | Over `maxPages` |
| `READ_TOO_SLOW` | Over 120 seconds |
| `READER_STOPPED` | The reader ended without a result: out of memory, damaged file, or a stopped API |
| `UNSUPPORTED_TYPE`, `NOT_TEXT` | A content that is not the type, for example a text file with a NUL byte or another encoding |

`readStatus: partial` means some pages of a PDF hold no text (`pagesWithoutText`); the rest is used. An `unreadable` PDF keeps its page count in `pages` when the pages were counted before it failed (always for `NO_TEXT` and `TOO_MANY_PAGES`), else null; its `pagesWithoutText` is null.

**`DELETE .../context/files/:fileId`** (`semantic_models:write`): **204**. An unsaved file is deleted and a running read is cancelled. A file of the context is removed with one new model version (audited `semantic_model.context_file_removed`).

#### Drafts of new models

A draft holds what a person prepares before a semantic model is generated (#1340). Behaviour: [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#drafts-of-the-wizard). All routes need `semantic_models:generate`; only the owner sees a draft, and another person's is 404 `DRAFT_NOT_FOUND`. Not audited.

`Draft`: `{ id, name, description, step: name|context|connections|tables|generate, connectionIds, selection: [{ connectionId, database, schema, table, via?, q? }], queryHistory: { "<connection id>": boolean }, createdAt, updatedAt, expiresAt }`. `queryHistory` says for a connection whether the run reads its query history: `false` leaves it out, and a connection that is absent follows its own switch, as does one with `true`. It can be sent in `POST` and `PATCH`; a connection that is not in `connectionIds` is dropped from it. `expiresAt` is 7 days after `updatedAt`.

`via` (`schema`, `search` or `documents`) says how a table was added: with its whole schema, with all tables of a search, or from the tables named in the documents. Without it, the table was picked by itself. `q` is the search text (trimmed, at most 200 characters), kept only with `via: search`. `POST` and `PATCH` accept both and `GET` returns them; a table named twice keeps its first entry. A run takes the tables without them, so a draft copied with `fromRunId` has none. `via` and `q` are never logged.

| Method | Path | Answer and errors |
|---|---|---|
| GET | `/semantic-models/drafts` | 200 `{ items, max: 10 }`, the last changed first; an item is a `Draft` with `tables`, `contextParts` and `files` (counts) in place of `selection` and `queryHistory` |
| POST | `/semantic-models/drafts` | Body: any of `name` (≤ 255), `description` (≤ 1,000), `step`, `connectionIds`, `selection`, `fromRunId`. 201 `Draft`. `fromRunId` copies name, description, tables and context of a failed or cancelled run that was to make a new model (also needs `semantic_models:read`; other fields of the body win): 404 unknown run, 409 `RUN_NOT_RETRYABLE`. 409 `DRAFT_LIMIT` (`details: { maxDrafts: 10, oldest: { id, name, updatedAt } }`), 400 `CONNECTION_NOT_CHOSEN`, 422 `SELECTION_TOO_LARGE`, 503 `BULK_TIMEOUT` |
| GET | `/semantic-models/drafts/:id` | 200 `Draft`; 404 |
| PATCH | `/semantic-models/drafts/:id` | Any of the body fields but `fromRunId`; lists are whole; last write wins. 200 `Draft`; 400 `CONNECTION_NOT_CHOSEN` (a table of a connection not in `connectionIds`, `details.connectionIds`), 404, 422 `SELECTION_TOO_LARGE` (2,000 tables, 20 connections) |
| DELETE | `/semantic-models/drafts/:id` | 204, with its context; a running file read is cancelled. 404, 503 `BULK_TIMEOUT` |
| GET | `/semantic-models/drafts/:id/context` | 200 as a model's context, without `modelVersion`: `{ semanticModelId: null, draftId, context, parts (each also with `progress`; `sections` are all `general`, as there is no model to match), length, createdBy, updatedBy, updatedAt, limits }`. A file being read has `readStatus: null` |
| GET | `/semantic-models/drafts/:id/tables-in-documents` | [Tables named in the documents](#tables-named-in-the-documents) |
| PUT | `/semantic-models/drafts/:id/context` | Body `{ parts }`, the whole list, as for a model; no `If-Match`. A file still being read that the list does not name stays. 200; 400, 404 (`CONTEXT_FILE_NOT_FOUND`), 409 `CONTEXT_FILE_LIMIT`, 413, 503 `BULK_TIMEOUT` |
| POST | `/semantic-models/drafts/:id/context/files` | As the [model's upload](#context-files), but the file joins the context at once and `staged` is refused. 202 `{ fileId, jobId, progress }`; 400, 404, 409 `CONTEXT_FILE_LIMIT`, 413, 422 `UNSUPPORTED_TYPE`, 429 |
| GET, DELETE | `/semantic-models/drafts/:id/context/files/:fileId` | As for a model; 404 `CONTEXT_FILE_NOT_FOUND`. `DELETE` is 204 and stops a running read |

**Connections you cannot use.** A draft answer leaves out the chosen connections that no longer exist or that you have no access to, with their tables and their entries of `queryHistory`, and counts them in `unavailableConnections`. Saving a draft does not refuse such a connection; a run from the draft answers 404 until it is taken out.

**Starting a run** (`POST /semantic-models/runs` `{ draftId }`, sent alone, also needs `connections:read`): the draft's name, description, tables and context become the run's, and the draft is deleted with the start; a refused run leaves it. Besides the errors of a run: 400 `DRAFT_INCOMPLETE` (`details.missing`: `name`, `selection`), 404 `DRAFT_NOT_FOUND`, 409 `CONTEXT_FILE_READING`, 409 `DRAFT_CHANGED` (try again), 503 `BULK_TIMEOUT` (nothing was created).

##### Tables named in the documents

`GET /semantic-models/drafts/:id/tables-in-documents?page=&pageSize=` (#1343) lists the tables of the draft's connections that its notes and files name. A connection you no longer reach is left out. It needs `semantic_models:generate` and `connections:read`, and only the owner reads it. It calls no model, stores nothing and is not audited. 30 requests per user per minute.

| Parameter | Default | Max | |
|---|---|---|---|
| `page` | 1 | - | 1-indexed |
| `pageSize` | 25 | 100 | |

```json
{ "data": { "items": [{ "connectionId": "uuid", "connectionName": "Sales warehouse", "dbType": "postgresql", "database": "sales", "schema": "public", "table": "order_lines", "type": "table", "sections": 3 }],
  "total": 1, "page": 1, "pageSize": 25, "totalPages": 1, "partial": [], "namesRead": 41, "namesCut": false } }
```

`items` are sorted by `sections` (how many sections of the context name the table), most first, then by name.

**How.** Code takes names from the sections of the context (quoted and SQL-like names, names with a dot, table headers and the like), at most 500 different ones, those that look like table names first. Each connection is searched once for all of them, by the exact name without letter case, where [`GET /catalog/tables`](#get-catalogtables) searches without a `database`. A table is listed only when the section matcher counts it ([3.5](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#35-matching-sections-to-tables)).

**Limits.**

- A name shorter than 4 characters or a common word counts only with its schema before it: `sales.order` names the table `order`, `order.status` does not.
- On PostgreSQL only the saved database is searched, when one is saved.
- Snowflake lists all tables and views and compares the names. Where a listing has 10,000 or more of a kind, only the first 50 names are also looked up one by one, and the connection is in `partial` with `too_many_matches` when names are left. These statements are not verified on an account.
- A file that is still being read adds nothing yet.
- `namesCut` is true when the context holds more names that look like table names than were looked up.

`partial` is as in `GET /catalog/tables`: tables may be missing from those connections.

**Errors:** 400 (query); 404 `DRAFT_NOT_FOUND`; 422 `SOURCE_NOT_DISCOVERABLE` (`details.connectionId`, `details.reason`); 429 `TOO_MANY_REQUESTS` (`details.retryAfterSeconds`); the time budget of a request (504 `REQUEST_TIMED_OUT`).

#### Generation context size

The generation context of a semantic model has no length limit. A small one goes whole into every call; of a large one [each call reads a part](specs/SEMANTIC-MODELS.md#what-a-model-call-gets).

**Transport limit.** `POST /semantic-models/runs`, `PUT /semantic-models/:id/context`, `PUT /semantic-models/drafts/:id/context`, `POST /semantic-models/:id/context/impact`, `POST /semantic-models/context/measure`, `POST /semantic-models/:id/runs`, `POST .../:id/elements/draft`, `POST .../:id/elements/:elementId/suggestions` and `POST .../:id/suggestions/synonyms` accept a body of up to 20 MB; other JSON routes keep 1 MB. A larger body is 413 `PAYLOAD_TOO_LARGE`. This limits the request, not the context. The context file upload, `POST /semantic-models/:id/context/files` and its draft twin, accepts up to 52 MB (a 50 MB PDF and its multipart framing) and has its own [limits per type](#context-files).

**Text that cannot be stored.** A context, instructions or part with a NUL character or half of a surrogate pair is 400 (not checked on the `text` field of `measure`).

**`CONTEXT_EXCEEDS_MODEL_WINDOW`** (422; on a run, `progress.errorCode` `context_exceeds_model_window` with `progress.errorDetails`, also in `run_error`). `details` has one of two shapes:

- `{ generalTokens, budgetTokens, window }`: the typed notes and the sections of the files that name no table are over what one call may give to the context. `POST /semantic-models/runs` and `POST /semantic-models/:id/runs` answer it before a run row exists, when the window of the model is known. With `draftId` nothing is written and the draft stays. Files do not cause the refusal at the start while the other tables of the schemas cannot be listed (the run decides).
- `{ phase, model, contextTokens, promptTokens, modelWindowTokens (null when only the provider knows it), refusedByProvider }`: one call does not fit, or the provider refused it.

See [`SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#context-size-and-the-model-window).

**Run step and report.** A run's first step is `read_context` ("Read your context"): `done` of `total` sources read; `skipped` with `nothing_to_do` without a context. The report of a run with a context has `context` ([run report](specs/SEMANTIC-MODELS.md#run-report-smq2)).

### Ontologies

Lists and details carry your [`access`](#access-in-lists-and-details) to each item; sharing is the [Share API](#sharing).

**Access applies to every route under `/ontologies/:id`**, also those described in other sections (business layer, history, Doctor, answers, diagnostics, usage, data gaps), on top of the permission stated for the route:

| Routes | Level |
|---|---|
| Reads and exports | `use` |
| Writes (`ontologies:write`), sharing apart | `edit` |
| `DELETE`, `deletion/*`, changing access or owner | `owner` |
| `data_agent:diagnostics` routes | `use`; dismissing or restoring a suggestion `edit` |
| `GET .../answers/:messageId` | `edit` |

No access answers **404** with the body of an unknown id. A level too low answers **403** `ACCESS_LEVEL_REQUIRED` with `details: { required, level }`. The owner and every administrator are `owner`. `GET /ontologies` lists only what you can reach, in `items` and `total`. A switch that is off answers 404 before this check.

**A semantic model you may not use** is `semanticModel: { "hidden": true }`, and `semanticModelId` is absent; `null` still means there is none. This holds in ontology answers, the deletion preview, the business history and a layer restore. `use` on an ontology still shows dataset sources and field names.

Full reference: [`docs/specs/ONTOLOGY.md`](specs/ONTOLOGY.md) (list, get, create, delete, graph, RDF export). This section covers the build progress, the deletion progress, the graph slices, creation, deletion, the availability switch, the rebuild action, the value index and verified queries.

`status` is `creating`, `ready`, `failed` or `deleting` (`GET /ontologies?status=` takes each).

Every ontology object carries `dataAgentEnabled` ("Available in the Data Agent", default `true`). `GET /ontologies`, `GET /ontologies/:id` and `PATCH /ontologies/:id` also return `benchmarkSuiteKey` (BM.29): the key of the benchmark suite whose gold ontology or generated variant this is, else `null` (read-only). Every ontology object also carries `sourceModelVersion`: the version of the semantic model that the graph was last built from, read when the build started, so an edit during the build does not change it; `null` when it was never built, or before versions were recorded. `GET /ontologies` accepts `?dataAgentEnabled=true|false` (any other value is 400).

#### The `deletion` object (#744)

Every ontology object also carries `deletion`: `null` unless the status is `deleting`.

```json
"deletion": {
  "status": "running",
  "percent": 45,
  "stepIndex": 2,
  "stepCount": 5,
  "steps": [
    { "key": "take_out_of_use", "state": "done", "done": 0, "total": null, "errorCode": null },
    { "key": "delete_graph", "state": "running", "done": 8412, "total": 14380, "errorCode": null },
    { "key": "delete_glossary", "state": "waiting", "done": 0, "total": 706, "errorCode": null },
    { "key": "delete_chats", "state": "waiting", "done": 0, "total": 47, "errorCode": null },
    { "key": "delete_rest", "state": "waiting", "done": 0, "total": 5200, "errorCode": null }
  ],
  "errorCode": null,
  "startedAt": "2026-12-24T10:00:00.000Z",
  "startedBy": { "id": "uuid", "displayName": "María López" },
  "stoppedAt": null,
  "updatedAt": "2026-12-24T10:00:21.000Z",
  "canCancel": false,
  "canRetry": false
}
```

- `status` is `running` or `stopped`. `errorCode` (of the deletion and of a `failed` step) is `graph_unavailable`, `database_error`, `internal` or `null`. `graph_unavailable` also covers a write of an earlier build that is still open in Neo4j; continue the deletion later.
- `percent` is a whole number from 0 to 99: items deleted out of items counted before the first deletion. It never goes down, and it is never 100: when the last step ends the ontology is gone and `GET` answers **404**.
- `done` and `total` count graph nodes, rows or chats. `total` is `null` until counted, and always for `take_out_of_use`. `stepIndex` is the 1-based step that runs or stopped.
- `updatedAt` is the last progress or sign of life of the deletion. `canCancel` is always `false`. `canRetry` is `true` when `status` is `stopped`: [`POST .../deletion/continue`](#post-ontologiesiddeletioncontinue), which still needs `ontologies:delete`. `startedBy` here is `{ id, displayName }`, unlike `build.startedBy`.

#### The `build` object (OB.4)

`GET /ontologies`, `GET /ontologies/:id`, `PATCH /ontologies/:id`, `POST /ontologies` and `POST /ontologies/:id/rebuild` return `build`: the progress and outcome of the latest build. It is `null` for an ontology built before builds were recorded. Each new build replaces it.

```json
"build": {
  "kind": "create",
  "status": "running",
  "percent": 27,
  "stepIndex": 2,
  "stepCount": 5,
  "startedAt": "2026-12-23T10:00:00.000Z",
  "finishedAt": null,
  "steps": [
    { "key": "load_graph", "state": "done", "done": 10501, "total": 10501, "errorCode": null },
    { "key": "embed_graph", "state": "running", "done": 6400, "total": 10500, "errorCode": null },
    { "key": "seed_concepts", "state": "waiting", "done": 0, "total": 0, "errorCode": null },
    { "key": "project_concepts", "state": "waiting", "done": 0, "total": 0, "errorCode": null },
    { "key": "embed_concepts", "state": "waiting", "done": 0, "total": 0, "errorCode": null }
  ],
  "report": null,
  "updatedAt": "2026-12-23T10:01:12.000Z",
  "startedBy": { "id": "uuid", "name": "María López" },
  "canCancel": false,
  "canRetry": false
}
```

| Field | Content |
|---|---|
| `kind` | `create`, `rebuild` or `retry` |
| `status` | `running`, `completed`, `partial` or `failed` |
| `percent` | Whole number. Never goes down within a build. 100 only when `completed`, else at most 99 |
| `stepIndex`, `stepCount` | 1-based: the running step; between two steps the next one; else the first failed step, or the last. `stepCount` is 5 |
| `startedAt`, `finishedAt` | `finishedAt` is `null` while the build runs |
| `steps` | Always five, in this order: `load_graph`, `embed_graph`, `seed_concepts`, `project_concepts`, `embed_concepts` |
| `steps[].state` | `waiting`, `running`, `done`, `failed` or `skipped` |
| `steps[].done`, `.total` | Nodes for `load_graph`, texts for the two `embed_` steps, concepts for the other two. 0 while the total is not known |
| `steps[].errorCode` | For `failed`: `graph_out_of_memory`, `graph_unavailable`, `embedding_failed`, `timeout`, `invalid_model`, `TOKEN_BUDGET_EXCEEDED` (the daily AI budget was used up; retry the build once the count starts again), `interrupted` or `internal`. For `skipped`: `no_embedding_provider` or `no_datasets`. Else `null` |
| `report` | Result of a rebuild, see [POST /ontologies/:id/rebuild](#post-ontologiesidrebuild); `null` when there is none |
| `updatedAt` | Last progress or sign of life of the build |
| `startedBy` | `{ id, name }` of who started it; `null` when nobody is recorded or their name is not known |
| `canCancel` | Always `false`: a build cannot be cancelled |
| `canRetry` | `true` when `status` is `failed` or `partial` and the ontology is not being deleted: [`POST .../build/retry`](#post-ontologiesidbuildretry), which still needs `ontologies:write` |

No step holds a provider or database message.

**Status and outcome.** The ontology stays `creating` until all five steps have ended, or `load_graph` failed. Then:

| Ontology `status` | `build.status` | Meaning |
|---|---|---|
| `failed` | `failed` | `load_graph` failed (or the build was interrupted). `errorMessage` says why |
| `ready` | `completed` | Every step is `done` or `skipped` |
| `ready` | `partial` | The ontology is usable, but a later step failed or did not run |

**Polling.** Poll `GET /ontologies/:id` (or the list) until `status` is `ready` or `failed`, and show `build` meanwhile. Progress is stored at most once per second. Use `status`, not `build.status`, to stop: for a moment a response can show `creating` with an ended build.

#### Graph slices (OB.8)

Small reads of the physical graph, so that a screen does not load all of it. All three need `ontologies:read`, only read, and use the usual `{ data }` envelope. `GET /ontologies/:id/graph` is unchanged: it still returns the whole graph, with every node's `yaml`. Errors of all three: 404 unknown ontology; 400 when the ontology is not `ready`; 403 without the permission.

##### GET /ontologies/:id/graph/overview

Datasets, relationships and metrics, ordered by name. No fields, YAML or descriptions.

```json
{
  "data": {
    "ontologyId": "uuid",
    "datasets": [
      { "name": "customers", "label": "Customers", "fieldCount": 5 },
      { "name": "orders", "label": "Orders", "fieldCount": 8 }
    ],
    "relationships": [{ "name": "fk_orders_customer_id", "from": 1, "to": 0 }],
    "metrics": [{ "name": "total_revenue", "label": "Total revenue", "datasets": [1] }],
    "totals": { "datasets": 2, "fields": 13, "relationships": 1, "metrics": 1 },
    "truncated": false
  }
}
```

`from`, `to` and `metrics[].datasets` are indices into `datasets`. A metric's datasets are in the order of the semantic model. At most 5,000 datasets, 20,000 relationships and 5,000 metrics are returned. `truncated: true` means something is left out (a relationship or metric end whose dataset was cut is left out too); `totals` always holds the real counts. A dataset also has `sourceKey`, the source of the model it is in, and a relationship between two sources has `crossSource: true`; both are absent when a source is unknown or until the ontology is rebuilt.

##### GET /ontologies/:id/graph/datasets/:name

One dataset (`:name` URL-encoded) with its neighbours.

| Key | Content |
|---|---|
| `dataset` | The dataset node, with `yaml` |
| `fields` | Its field nodes, with `yaml`, in model order |
| `relationships` | Its `RELATES_TO` edges, in both directions |
| `related` | The datasets at the other end of `relationships`, **without `yaml`** |
| `metrics`, `metricEdges` | The metrics that use the dataset, and their `USES` edges |
| `truncated` | `true` when something is left out |

Nodes and edges have the shape, ids and properties of `GET /ontologies/:id/graph`, without embeddings. At most 2,000 fields, 500 relationships and 500 metrics. 404 `DATASET_NOT_FOUND`.

##### GET /ontologies/:id/graph/search?q=&limit=

Datasets, metrics and fields whose name or label contains `q`, ignoring case. Datasets come first, then metrics, then fields; within each, exact matches, then prefixes, then the rest. `q` is trimmed, 1 to 200 characters. `limit` is 1 to 50, default 20. An invalid value is 400. `q` is never logged or audited (request URLs carry `q=[redacted]`).

```json
{
  "data": {
    "items": [
      { "type": "dataset", "name": "customers", "label": "Customers", "dataset": "customers" },
      { "type": "metric", "name": "customer_count", "label": "Customer count", "dataset": null, "datasets": ["customers"] },
      { "type": "field", "name": "customer_id", "label": "Customer ID", "dataset": "orders" }
    ],
    "truncated": false
  }
}
```

`dataset` is the dataset itself, or the dataset of a field; it is `null` for a metric, which has `datasets`. `truncated: true` means there are more matches than `limit`.

#### GET /ontologies/:id/data-link

Where the data of an ontology lives (OSL.1): its semantic model, the connections, the tables and whether the graph is the one of the stored model. `ontologies:read` and level `use`. Read only: no warehouse statement, no model call, not audited, and never a description, expression or query text.

```json
{
  "data": {
    "semanticModel": { "id": "uuid", "name": "Sales", "version": 7, "canEdit": true },
    "graph": "out_of_date",
    "sources": [
      { "key": "sales_db", "connectionName": "Sales warehouse", "dbType": "postgresql", "databaseName": "sales" }
    ],
    "tables": [
      { "name": "orders", "kind": "table", "sourceKey": "sales_db", "fieldCount": 8, "inGraph": true },
      { "name": "monthly_orders", "kind": "query", "sourceKey": "sales_db", "fieldCount": 3, "inGraph": false }
    ],
    "notInGraph": 1,
    "truncated": false
  }
}
```

| Field | Content |
|---|---|
| `semanticModel` | `null` for an ontology with business concepts only; `{ "hidden": true }` for a model you may not use. `canEdit`: level `edit` on the model and `semantic_models:write` |
| `graph` | `current`, `out_of_date` or `unknown` (no model, or no hash recorded). Told by the hash of the model the graph was built from, never by a version: a changed description leaves it `current` |
| `sources` | The connections of the model. `connectionName` can be `null` |
| `tables` | The datasets of the stored model, in its order. `kind` is `table` or `query`; `sourceKey` is a key of `sources`, `null` when it cannot be told; `inGraph` says whether the graph has a dataset of that name |
| `notInGraph` | How many datasets of the stored model the graph does not have |
| `truncated` | `true` when there are more than 5,000 tables; the first 5,000 are listed |

With a hidden model, `sources` is empty, `tables` holds the datasets of the graph only (by name, `sourceKey: null`, `inGraph: true`) and `notInGraph` is 0; `graph` is still told. Without a model: `graph: "unknown"`, empty lists. The route answers for an ontology of any status, with what the graph holds now. When the graph database does not answer it fails as the graph routes do, never with an empty list. No access or an unknown id is 404.

#### POST /ontologies
Create an ontology, from a semantic model or [without one](#an-ontology-without-a-semantic-model). With a semantic model, the API checks the request, creates the ontology and answers at once; the build continues in the background, because on a large semantic model it takes longer than a proxy waits for a request.

**Permission:** `ontologies:write`

**Request Body:**
```json
{ "name": "Sales Analytics Ontology", "description": "Optional", "semanticModelId": "uuid" }
```

**Response (201):** the ontology object, with status `creating`:
```json
{
  "data": {
    "id": "uuid",
    "name": "Sales Analytics Ontology",
    "description": "Optional",
    "semanticModelId": "uuid",
    "semanticModel": { "name": "Sales Model", "status": "ready" },
    "status": "creating",
    "dataAgentEnabled": true,
    "nodeCount": 0,
    "relationshipCount": 0,
    "errorMessage": null,
    "build": { "kind": "create", "status": "running", "percent": 0, "stepIndex": 1, "stepCount": 5, "...": "..." },
    "createdByUserId": "uuid",
    "createdAt": "2026-12-22T00:00:00.000Z",
    "updatedAt": "2026-12-22T00:00:00.000Z"
  }
}
```

**The background build**, in order:
1. Runs the five steps of [`build`](#the-build-object-ob4): load the graph, embed it, seed the draft business concepts, project them, embed them. Only a failed `load_graph` fails the ontology.
2. Sets status `ready` with `nodeCount` and `relationshipCount`, or `failed` with `errorMessage`, and ends the build, in one transaction.
3. Writes the audit event `ontology.created` (meta: `name`, `semanticModelId`, `status`, `buildStatus`, `failedStep`, `failedStepCode`, and `businessSeed`, `businessSeedConcepts` when a seed ran). `failedStep` is the key of the first failed step and `failedStepCode` its code; both are `null` when no step failed.
4. Starts the value index refresh (when `ready`). It is not one of the five steps.

Poll as described under [`build`](#the-build-object-ob4). The response has no `businessSeed` field.

**Restart:** a build runs inside the API process, which gives a sign of life every 20 s. Every API process looks, at start-up and every 30 s, for builds without one for 2 minutes, or given back by a shutdown (SIGTERM, SIGINT). It marks an ontology still `creating` as `failed` with `errorMessage` `The build was interrupted by an API restart. Try the build again.` ([retry](#post-ontologiesidbuildretry)). Its `running` build ends `failed`; the `running` build of a `ready` ontology ends `partial` (`completed` when every step had ended well). The cut step has `errorCode: "interrupted"`. So this happens within about 30 s of a clean shutdown when another API process is running (else at the next start-up), and up to about 2.5 minutes after a crash. Several API processes on one database are safe for builds.

**Error Cases:**
- 400 Bad Request - Invalid body, or the semantic model is not `ready` or has no data
- 403 Forbidden - Missing `ontologies:write`
- 404 Not Found - Semantic model not found, or no `use` on it (checked before the token budget)

The creator owns the ontology.

##### An ontology without a semantic model

Leave `semanticModelId` out to start from the business concepts (`null` is a 400):

```json
{ "name": "Sales Analytics Ontology", "description": "Optional" }
```

The answer (201) has `status: "ready"`, `semanticModelId`, `semanticModel` and `build` `null`, counts 0 and `dataAgentEnabled: true`. Nothing is built or seeded, and no model is called. `ontology.created` is audited with `semanticModelId: null`.

- **Works:** the business layer (concepts, domains, import, export, search, change history with pins and restores) and deletion.
- **409 `ONTOLOGY_NO_SEMANTIC_MODEL`:** rebuild, build retry, `values/refresh`, verified query create, update and validate, `doctor/runs`, `business/seed` in every mode, a concept mapping (`PUT .../mapping` with one, or an import that has mappings) and `PUT .../answer-reviews/:messageId`.
- **Empty:** the graph, its slices and the RDF export, the values and the verified queries. `semanticModel` of the deletion preview is `null`.
- **The Data Agent** answers from the definitions only, in both modes and in MCP `ask_question`. A question about a term gets its definition. A question about data is refused in `metadata.cannotAnswer` with `no_data_yet` and the missing items, or `no_matching_data` when the business model defines none of what it asks. The message has `metadata.businessOnly: true`, and no query is run ([DATA_AGENT.md](specs/DATA_AGENT.md#21-business-only-ontologies)). `PATCH` switches it off and on as for any ontology.
- **Skipped** by scheduled and triggered check-ups and by the list of benchmark suites.

To give it data later, connect a model with [`PUT /ontologies/:id/semantic-model`](#put-ontologiesidsemantic-model).

#### DELETE /ontologies/:id
Delete an ontology in the background: its graph, its business concepts, **every user's chats on it**, its verified queries and everything else that hangs from it. The semantic model, its connections and the warehouse data stay. It cannot be stopped or undone. Audited as `ontology.deletion_started`, and `ontology.deleted` when it ends.

**Permission:** `ontologies:delete`

**Response (202):** the ontology object with `status: "deleting"` and its [`deletion`](#the-deletion-object-744). Poll `GET /ontologies/:id` until it answers 404. A step that fails for a passing reason is tried 3 times (waits of 2 s and 8 s); then `deletion.status` is `stopped`. A deletion whose API process ended is taken over at start-up or within 30 s (after 2 minutes without a heartbeat).

**Errors:**
- 403 Forbidden - Missing `ontologies:delete`
- 404 Not Found - Ontology not found
- 409 Conflict - Code `ONTOLOGY_BUILDING`: a create, a rebuild or a [retry](#post-ontologiesidbuildretry) of the ontology is running (during a retry the status can be `ready`). Nothing is deleted. Wait until the build ends, then delete it. An ontology left `creating` by an API restart is marked `failed` once its build counts as abandoned (see **Restart** under [POST /ontologies](#post-ontologies)), so it can be deleted afterwards:
```json
{ "statusCode": 409, "code": "ONTOLOGY_BUILDING", "message": "The ontology is still being built. Wait until the build ends, then delete it.", "timestamp": "...", "path": "/api/ontologies/uuid" }
```
- 409 Conflict - Code `ONTOLOGY_DELETING`: it is being deleted already

#### POST /ontologies/:id/deletion/continue
Go on with a deletion that stopped, at its first step that is not done. Anyone with `ontologies:delete` may do it. Audited as `ontology.deletion_continued`.

**Permission:** `ontologies:delete`

**Request Body:** none

**Response (202):** the ontology object with its `deletion`.

**Errors:** 403; 404 unknown ontology, or one that is not being deleted; 409 `DELETION_RUNNING`.

#### GET /ontologies/:id/deletion/preview
What deleting the ontology would remove, as counts only: never a chat title, a question or the name of a person. Changes nothing and is not audited.

**Permission:** `ontologies:delete`

**Response (200):**
```json
{
  "data": {
    "chats": { "count": 47, "people": 9, "yours": 12, "activeShares": 6 },
    "concepts": { "count": 386, "byPeople": 124 },
    "verifiedQueries": 23,
    "graph": { "datasets": 412, "fields": 13640, "metrics": 10, "relationships": 318 },
    "checkups": 58,
    "semanticModel": { "id": "uuid", "name": "Upstream operations" },
    "blockedBy": null
  }
}
```

- `chats` leaves benchmark chats out (they are deleted too). `people` counts their owners, `yours` the caller's own chats, `activeShares` links that are neither revoked nor expired.
- `concepts.byPeople`: concepts with an `origin` other than `seeded`, or `reviewed`. An edit of a seeded draft changes neither.
- `graph` is `null`, never zeros, when Neo4j does not answer within 3 seconds or the ontology has no graph.
- `semanticModel` is `null` for [an ontology without a semantic model](#an-ontology-without-a-semantic-model), and `{ "hidden": true }` when you may not use it.
- `blockedBy`: `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING` or `null`.

**Errors:** 403; 404 unknown ontology.

#### A `deleting` ontology

These answer 409 `ONTOLOGY_DELETING`: `DELETE`, `PATCH /ontologies/:id`, rebuild, retry, business model writes, verified query create, update, delete and validate, `values/refresh` and starting a Doctor check-up. A live check-up is cancelled. `POST /data-agent/chats`, `.../messages` and `.../stream` answer 409 `ONTOLOGY_NOT_AVAILABLE` whatever the availability switch says, MCP treats the ontology as unknown, and Home does not list or count it. Shared links work until their chat is deleted.

#### PATCH /ontologies/:id
Switch the ontology on or off for the Data Agent. Off keeps it out of new chats, new messages and MCP; existing chats stay readable, share links keep working, and the ontology pages, graph, rebuild, value index and verified queries are unchanged. Audited as `ontology.data_agent_availability_changed` with meta `{ "dataAgentEnabled": <value> }`.

**Permission:** `ontologies:write`

**Request Body** (strict; no other key):
```json
{ "dataAgentEnabled": false }
```

**Response (200):** the ontology object (same shape as the rebuild response below) with the new `dataAgentEnabled`.

**Error Cases:**
- 400 Bad Request - Missing or non-boolean `dataAgentEnabled`, an unknown key, or an id that is not a UUID
- 403 Forbidden - Missing `ontologies:write`
- 404 Not Found - Ontology not found
- 409 Conflict - `ONTOLOGY_DELETING`

**Data Agent on a switched-off ontology:** `POST /data-agent/chats`, `POST /data-agent/chats/:id/messages` and `POST /data-agent/chats/:chatId/messages/:messageId/stream` answer 409 with body code `ONTOLOGY_NOT_AVAILABLE`:
```json
{ "statusCode": 409, "code": "ONTOLOGY_NOT_AVAILABLE", "message": "This ontology is not available in the Data Agent", "timestamp": "...", "path": "/api/data-agent/chats" }
```
`GET /data-agent/chats/:id` keeps working and returns `ontology.dataAgentEnabled`. Without access to the ontology the refusal is not this one but the one of [access to the ontology](#access-to-the-ontology-acc7), which comes first. Behaviour table: [`docs/specs/ONTOLOGY.md`](specs/ONTOLOGY.md), "Availability in the Data Agent".

#### GET /ontologies/:id/graph and GET /ontologies/:id/rdf
The graph's nodes and edges, and the same as RDF Turtle (`ontologies:read`; shapes in [`docs/specs/ONTOLOGY.md`](specs/ONTOLOGY.md)). A dataset built from a query has `sourceKind: "query"`, `sourceTables` and an empty `source`; in RDF, `knecta:sourceKind` and `knecta:readsTable` in place of `knecta:source`. A query over several connections also has `sourceKeys` and no `sourceKey`. The query is never returned. A relationship edge has `heldBack: true` when no answer joins on it until a person accepts it (#1345, [spec](specs/ONTOLOGY.md#held-back-relationships-1345)); the property is absent otherwise. `GET graph/datasets/:name` returns it too.

#### POST /ontologies/:id/rebuild
Rebuild an ontology's Neo4j graph from its linked semantic model. The graph is deleted and loaded again (datasets, fields, relationships, metrics and model context, as graph version 2), its embeddings are regenerated, and the business concepts are checked and projected again. The ontology keeps its id, so its chats and preferences are kept. Audited as `ontology.rebuilt`.

**Changed in #696:** the route answers **202** at once, with the status `creating`; before, it answered 200 when the rebuild had ended. The rebuild runs in the background: poll `GET /ontologies/:id` until the status is `ready` or `failed`. The response fields `verifiedQueries` and `business` are gone. Their result is in `build.report` when the rebuild has ended, without question text, SQL or error messages.

**Permission:** `ontologies:write`

**Request Body:** none

**Response (202):** the ontology, with its `build`:
```json
{
  "data": {
    "id": "uuid",
    "name": "Sales Analytics Ontology",
    "description": null,
    "semanticModelId": "uuid",
    "semanticModel": { "name": "Sales Model", "status": "ready" },
    "status": "creating",
    "nodeCount": 152,
    "relationshipCount": 171,
    "dataAgentEnabled": true,
    "errorMessage": null,
    "createdByUserId": "uuid",
    "createdAt": "2026-02-09T00:00:00.000Z",
    "updatedAt": "2026-12-13T00:00:00.000Z",
    "build": {
      "kind": "rebuild",
      "status": "running",
      "percent": 0,
      "stepIndex": 1,
      "stepCount": 5,
      "startedAt": "2026-12-24T00:00:00.000Z",
      "finishedAt": null,
      "steps": [
        { "key": "load_graph", "state": "waiting", "done": 0, "total": 0, "errorCode": null },
        { "key": "embed_graph", "state": "waiting", "done": 0, "total": 0, "errorCode": null },
        { "key": "seed_concepts", "state": "waiting", "done": 0, "total": 0, "errorCode": null },
        { "key": "project_concepts", "state": "waiting", "done": 0, "total": 0, "errorCode": null },
        { "key": "embed_concepts", "state": "waiting", "done": 0, "total": 0, "errorCode": null }
      ],
      "report": null
    }
  }
}
```

**When it ends**, `build.status` is `completed`, `partial` (the graph works, a later step failed) or `failed` (the graph could not be loaded; the ontology is `failed` with `errorMessage`). `build.report` then holds:

```json
"report": {
  "verifiedQueries": { "checked": 4, "disabled": ["uuid"] },
  "concepts": { "checked": 143, "gaps": ["Inventory"], "descriptionsBehind": 3 },
  "relationships": { "heldBack": 2 }
}
```

- `relationships` (#1345): `heldBack` counts the relationships in the graph that no answer joins on, because their check was inconclusive and no person accepted them. Accepting one releases it with no rebuild. Absent when there are none.
- `verifiedQueries`: every active verified query is dry-run again. `disabled` has the ids of those that no longer ran. The query, with its error, is in `GET /ontologies/:id/verified-queries`. With several connections, each query is checked on the connection of its tables. One that now reads several, or whose stored `sourceKey` is no longer valid, is disabled. `notChecked` (absent when empty) has the ids of those whose connection cannot be told from their SQL: they stay active and are not counted in `checked`.
- `concepts`: the business concepts checked. `gaps` has the names of those whose mapping uses a dataset or a field the semantic model no longer has. They are kept. `descriptionsBehind` (absent when not counted) is the number of seeded draft concepts whose description differs from the text of their dataset or field, including those that `mode: "refresh_descriptions"` of `POST /ontologies/:id/business/seed` would skip as `edited` or `no_seed_record`.
- A part that did not run is absent. `report` is `null` while a build runs, when the graph could not be loaded, and for a creation that held no relationship back (a creation reports only `relationships`).

A rebuild never deletes or changes a concept. Only when the ontology has no business model at all, because its creation failed before that step, does it get the one a creation seeds.

**Error Cases:**
- 400 Bad Request - The linked semantic model no longer exists, is not `ready`, or has no data
- 403 Forbidden - Missing `ontologies:write`
- 404 Not Found - Ontology not found
- 409 Conflict - Code `ONTOLOGY_BUILDING`: a create, a rebuild or a retry of the ontology is running. Or `ONTOLOGY_NO_SEMANTIC_MODEL`

#### PUT /ontologies/:id/semantic-model
Connect a semantic model to [an ontology without one](#an-ontology-without-a-semantic-model) and build its graph, in the background. It can be done once: the model cannot be changed or taken away afterwards.

**Permission:** `ontologies:write` and `semantic_models:read`

**Request Body:**
```json
{ "semanticModelId": "uuid" }
```

**Response (202):** the ontology as [`POST /ontologies/:id/rebuild`](#post-ontologiesidrebuild) returns it: `status` `creating`, `semanticModelId`, `semanticModel` and `build` (`kind` `rebuild`). Poll `GET /ontologies/:id` until the status is `ready` or `failed`.

- **Concepts:** no concept, relationship or mapping changes, and nothing is seeded. An ontology that has no concept at all gets the drafts a creation makes. Next, ask for matches with [`POST .../business/mapping-suggestions`](#connecting-concepts-to-data-bf9).
- **Data Agent:** `dataAgentEnabled` stays as it was. While the status is `creating` or `failed` the ontology answers no question, as with any build.
- **History:** one version `data_connected` in the [change history](#change-history-ch5) of the business layer, with the id and name of the model in `semanticModel` and no elements. It is written in the transaction that sets the model, raises the layer version by one (so an older `If-Match` is 409), and stays when the build fails.
- **A failed build** leaves the model connected. Continue with [`POST .../build/retry`](#post-ontologiesidbuildretry).
- **Audit:** `ontology.semantic_model_connected` (ids only), then the build as `ontology.rebuilt`.

**Error Cases:**
- 400 Bad Request - Invalid body, or the semantic model is not `ready` or has no data
- 403 Forbidden - A permission is missing
- 404 Not Found - Ontology or semantic model not found, or no access: `edit` on the ontology and `use` on the semantic model are needed
- 409 Conflict - `ONTOLOGY_HAS_SEMANTIC_MODEL`: it has one already. Of two requests at the same moment, one connects and the other gets this answer
- 409 Conflict - `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING` or `SEMANTIC_MODEL_DELETING`
- 409 Conflict - `CONFLICT` with `details.reason: "concurrent_write"`: the business model was changed at the same moment. Nothing is stored and no build starts; try again
- 429 Too Many Requests - `TOKEN_BUDGET_EXCEEDED`: the build embeds the graph

#### POST /ontologies/:id/build/retry
Continue the last build from its first failed step, in the background. Audited as `ontology.build_retried` when it ends (meta: `step`, `outcome`).

**Permission:** `ontologies:write`

**Request Body:** none

**Response (202):** the ontology and its `build`, as for a rebuild, with `build.kind` `retry`:

| The ontology is | What runs | Status meanwhile |
|---|---|---|
| `failed` | All five steps, as a rebuild. Also audited as `ontology.rebuilt` | `creating` |
| `ready`, with a failed step (`build.status` `partial`) | The first failed step and the later ones that are not done. `embed_graph` embeds only what has no vector | `ready`: questions, chats and pages keep working |

In the second case `build.percent` starts from the steps that are done (for example 80 when only `embed_graph` failed), and `build.report` keeps what the rebuild reported.

**Error Cases:**
- 400, 403, 404 - As for a rebuild
- 409 Conflict - Code `ONTOLOGY_BUILDING`: a build of the ontology is running. Of several requests at the same moment, one starts and the others get this answer
- 409 Conflict - Code `NOTHING_TO_RETRY`: the ontology is `ready` and no step of its last build failed
- 409 Conflict - Code `ONTOLOGY_NO_SEMANTIC_MODEL`: there is nothing to build

#### GET /ontologies/:id/values
The ontology's value index (DA2.14): whether it is on, the last refresh with its progress and outcome, the last refresh time and, per text field, whether it is indexed (with its distinct count) or why it was skipped. For a time field it says whether the dates it covers are stored. **Never returns the stored values or dates.**

**Permission:** `ontologies:read`

**Response (200):**
```json
{
  "data": {
    "ontologyId": "uuid",
    "enabled": true,
    "state": "running",
    "progress": { "fieldsDone": 14, "fieldsTotal": 52, "startedAt": "2026-12-14T10:00:00.000Z" },
    "refresh": {
      "kind": "value_refresh",
      "status": "running",
      "percent": 26,
      "stepIndex": 1,
      "stepCount": 1,
      "steps": [{ "key": "index_fields", "state": "running", "done": 14, "total": 52, "errorCode": null }],
      "startedAt": "2026-12-14T10:00:00.000Z",
      "finishedAt": null,
      "updatedAt": "2026-12-14T10:00:20.000Z",
      "startedBy": { "id": "uuid", "name": "María García" },
      "errorCode": null,
      "canCancel": false,
      "canRetry": false
    },
    "lastRefreshedAt": "2026-12-13T09:00:00.000Z",
    "fieldsIndexed": 12,
    "fieldsSkipped": 40,
    "valuesStored": 830,
    "fields": [
      { "dataset": "customers", "field": "state", "indexed": true, "distinctCount": 51, "reasonSkipped": null, "refreshedAt": "2026-12-13T09:00:00.000Z", "hasRange": false, "rangeRefreshedAt": null },
      { "dataset": "orders", "field": "order_date", "indexed": false, "distinctCount": null, "reasonSkipped": "time", "refreshedAt": "2026-12-13T09:00:00.000Z", "hasRange": true, "rangeRefreshedAt": "2026-12-13T09:00:00.000Z" }
    ]
  }
}
```

`refresh` is the last refresh, started on demand or after a create or rebuild, whichever API process runs it; `null` when there was none. It is stored, so it survives a restart. `state` and `progress` report only a running one.

| `refresh` field | Content |
|---|---|
| `status` | `running`, `completed`, `failed` or `cancelled` (the ontology is being deleted, or the value index was switched off) |
| `steps` | One, `index_fields`: `done` of `total` fields. `total` is counted once, at the start: text and time fields to be read, each one field. It holds no count of date ranges |
| `errorCode` | For `failed`: `interrupted` (its process stopped, or gave no sign of life for 2 minutes), `model_source_missing` or `internal`. Else `null` |
| `startedBy` | `null` for the refresh after a create or rebuild |
| `canCancel` | Always `false` |
| `canRetry` | `true` when it `failed` or was `cancelled`, the index is on and the ontology is `ready`. Retry with `POST .../values/refresh` |

`refresh` never holds a value, a field name or a database message.

Each entry of `fields` also has:

| Field | Meaning |
|---|---|
| `hasRange` | The earliest and latest date of this time field are stored for the Data Agent |
| `rangeRefreshedAt` | When they were read. `null`: the last build read none (not a time field, over the cap, or the read failed). Set with `hasRange: false`: the column holds no date |

A field of a query over several connections is skipped with `reasonSkipped: "input_too_large"` when a table it reads has more rows than `dataAgent.research.intermediateRowCap`.

**Error Cases:**
- 404 Not Found - Ontology not found

#### POST /ontologies/:id/values/refresh
Start a background refresh of the value index: distinct values of low-cardinality text fields, and the earliest and latest date of each time field, are read from the warehouse (read-only) and stored for the Data Agent. Refreshes also run after ontology create and rebuild. Poll `GET /ontologies/:id/values` for progress.

**Permission:** `ontologies:write`

**Request Body:** none

**Response (202):** the status, with `state: "running"`

**Error Cases:**
- 400 Bad Request - The value index is switched off (`dataAgent.valueIndex.enabled`), or the ontology is not `ready`
- 403 Forbidden - Missing `ontologies:write`
- 404 Not Found - Ontology not found
- 409 Conflict - Code `VALUE_INDEX_REFRESHING`: a refresh of this ontology is already running, in any API process. Or `ONTOLOGY_DELETING` or `ONTOLOGY_NO_SEMANTIC_MODEL`

#### Verified queries (DA2.15)

A verified query is a question and the SQL that answers it, approved for one ontology. The Data Agent retrieves similar ones as examples (see [`docs/specs/DATA_AGENT.md`](specs/DATA_AGENT.md#verified-examples)). They are created and changed only through these endpoints, by a signed-in user; no agent, MCP tool or job writes them. Audit events (`verified_query.created`, `verified_query.updated`, `verified_query.deleted`) hold ids, field names and source keys only. Create, update and validate: 504 `REQUEST_TIMED_OUT` after 50 seconds ([details](#requests-that-take-too-long)).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/ontologies/:id/verified-queries?status=active\|disabled` | `ontologies:read` | `{ data: { items, total } }` |
| POST | `/ontologies/:id/verified-queries` | `ontologies:write` | 201, the stored query. 409 `ANSWER_ALREADY_VERIFIED` when the answer of `sourceMessageId` already has an active one |
| PATCH | `/ontologies/:id/verified-queries/:queryId` | `ontologies:write` | Any of the create fields; at least one |
| DELETE | `/ontologies/:id/verified-queries/:queryId` | `ontologies:write` | 204 |
| POST | `/ontologies/:id/verified-queries/:queryId/validate` | `ontologies:write` | Optional body `{ sourceKey? }`. 200, `{ data: { validation, item } }`; a failing active query is disabled |

**Create body:**
```json
{
  "question": "Net revenue by quarter for 2023",
  "sql": "SELECT ...",
  "notes": "Net = gross - discounts",
  "sourceMessageId": "uuid of an assistant message in a chat on this ontology (optional)",
  "status": "active",
  "sourceKey": "erp (optional, for a model with several connections)"
}
```
**Dry run errors.** The text of a failed dry run (the answer's message and `lastValidationError`) keeps the database's text when the database refused the SQL itself, with addresses replaced by `(address not shown)`. Any other failure (connection, permission, timeout, an unavailable database) gives a fixed sentence: `The database did not judge the statement: ...`.

`question` 3-2000 characters, `sql` 1-20000, `notes` up to 4000 or null, `status` `active` (default) or `disabled`, `sourceKey` 1-200 or null.

**Item:** `id`, `ontologyId`, `question`, `sql`, `notes`, `sourceKey`, `status`, `sourceMessageId`, `lastValidatedAt`, `lastValidationError`, `createdByUserId`, `createdByUser { id, email, displayName }`, `createdAt`, `updatedAt`. The embedding is never returned.

**Several connections.** A verified query runs on one connection, the one its tables are in. `sourceKey` says which when the SQL does not (a table name that two connections have). It is stored only when it was needed, else the item's `sourceKey` is null, and every later check uses the stored one. On `PATCH`, another `sourceKey` runs the validation again, `null` clears it, and changed SQL drops the stored one unless the request sends one that is needed. `POST`, a `PATCH` that validates (changed SQL or `sourceKey`, or enabling) and `validate` answer 422, with `details.sourceKeys`:

| Code | When |
|---|---|
| `VERIFIED_QUERY_CROSS_SOURCE` | The SQL reads tables of more than one connection |
| `VERIFIED_QUERY_SOURCE_AMBIGUOUS` | It does not tell which connection it reads; name the schema or database, or send `sourceKey` |
| `VERIFIED_QUERY_SOURCE_INVALID` | `sourceKey` is not in the model, or does not hold the tables |

`validate` stores the failure and disables an active query before answering 422 when the query itself is at fault: across connections, or a stored `sourceKey` that is no longer valid and none sent. Nothing is stored for any other 422. A successful `validate` keeps a sent `sourceKey` that was needed.

**Query datasets (#674).** The SQL may read a dataset built from a query by the dataset name, with no schema (`FROM customers c`). The dry run adds the dataset's checked query as a CTE; the stored SQL keeps the name. A dataset whose query cannot be read fails the validation, and so does any reference to it other than its accepted name. For a model with query datasets, the SQL must read datasets only: each relation is a table dataset's table on that connection, a query dataset, a CTE of the statement or a derived table. A table that is no dataset, a function after `FROM`, and SQL that cannot be read one way only fail the validation ([DATA_AGENT.md](specs/DATA_AGENT.md#what-a-statement-may-read)). For such a model, a database error in `error` is reduced to a kind, the engine's code, dataset names and, when provable, a place in the SQL as written.

**Validation:** the SQL must pass the read-only validator for the connection's dialect, then a dry run on the connection. `validation` is `{ ok: true, stage: "dry_run", method: "explain", skipped? }` (`skipped` when the driver cannot dry-run) or `{ ok: false, stage: "read_only" | "dry_run" | "connection", error }`.

**Error Cases:**
- 400 Bad Request - Invalid body; an active query that fails validation (`details: { stage, error }`); `sourceMessageId` not an assistant message of this ontology
- 403 Forbidden - Missing `ontologies:write` (writes) or `ontologies:read` (list)
- 404 Not Found - Ontology or verified query not found
- 409 Conflict - `MODEL_SOURCE_MISSING`: the model has no connection (writes). `ONTOLOGY_NO_SEMANTIC_MODEL` (create, update, validate)
- 409 Conflict - `ANSWER_ALREADY_VERIFIED`: an active verified query of this ontology was already saved from the answer of `sourceMessageId` (create, whatever its `status`), or from the answer of the query being enabled (`PATCH` with `status: "active"`). `details: { verifiedQueryId }` is the existing one. Nothing is created or changed. A disabled one does not count: after it is disabled or deleted, the answer can be saved again. A save without `sourceMessageId` is never refused this way
- 422 - The three codes above
- 502 Bad Gateway - The question could not be embedded

#### Answer feedback review queue (DA4.18)

Feedback users left on Data Agent answers over this ontology (see [Answer feedback](#answer-feedback-da418) under Data Agent). A reviewer administers the ontology (`ontologies:write`), so each item shows the question, the final SQL, an evidence summary, the rating, the reason and the comment. Benchmark trial chats are never listed. Nothing here creates a verified query: "Save as verified query" in the web app, offered only where `canSaveVerified.allowed` is true, opens the verified-query dialog prefilled and calls `POST /ontologies/:id/verified-queries` as the signed-in reviewer.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/ontologies/:id/answer-feedback?page=&pageSize=&reviewStatus=&rating=` | `ontologies:write` | `{ data: { items, total, page, pageSize, totalPages } }`, newest change first. `page` 1, `pageSize` 20 (at most 100); `reviewStatus` `none` \| `open` \| `resolved` \| `dismissed` (`review_status` also accepted); `rating` `up` \| `down` |
| PATCH | `/ontologies/:id/answer-feedback/:feedbackId` | `ontologies:write` | Body `{ "reviewStatus": "resolved" }` → 200, the updated item. `resolved` and `dismissed` set `resolvedBy` and `resolvedAt`; `open` and `none` clear them |

**Item:**
```json
{
  "id": "uuid",
  "chatId": "uuid",
  "messageId": "uuid",
  "ontologyId": "uuid",
  "rating": "down",
  "reason": "wrong_number",
  "comment": "The 2024 total looks too high",
  "reviewRequested": true,
  "reviewStatus": "open",
  "question": "Total revenue by region in 2024",
  "sql": "SELECT region, SUM(amount) ...",
  "canSaveVerified": { "allowed": true, "reason": null, "sql": "SELECT region, SUM(amount) ..." },
  "evidenceSummary": {
    "datasets": ["orders"], "concepts": [], "metrics": ["revenue"],
    "queryCount": 1, "rowCount": 4, "timeWindow": "2024", "grain": "region",
    "verification": "passed", "findings": []
  },
  "outcome": "answer",
  "user": { "id": "uuid", "displayName": "Ana" },
  "resolvedBy": null,
  "resolvedAt": null,
  "review": null,
  "tracesPurged": false,
  "messageCreatedAt": "2026-12-21T10:00:05.000Z",
  "createdAt": "2026-12-21T10:02:00.000Z",
  "updatedAt": "2026-12-21T10:02:00.000Z"
}
```

`question` is the last user message of the chat before the answer (null when not found); a reply to a clarification comes with the question it completes, as in the [Answers list](#list). `sql` is the last query of the evidence receipt, else the last executed SQL of the turn summary (null for an answer without SQL); it is there to be shown. `canSaveVerified` says whether the answer has a query that can be saved as a verified query, and which, as in [one answer](#one-answer): `reason` is `already_verified`, `not_finished`, `verification_failed`, `cross_connection` or `no_sql` when not allowed. `already_verified` comes first: an active verified query was saved from the answer. A Deep research report is `no_sql`: it has several queries and no single one gives its result, although `sql` shows the last. `evidenceSummary` is built in code from the evidence receipt (older messages: from the data lineage and turn summary), null when there is none; `verification` is the verification report status and `findings` names the evidence checks that were not ok. `outcome` is `answer`, `clarification`, `cannot_answer` or `error`. `review` is the answer's [review](#answer-reviews-diag23), or null. `tracesPurged` is true when [retention](specs/DATA_AGENT.md#retention) already deleted the answer's traces.

**Audit:** `data_agent.feedback_reviewed` (`targetType: answer_feedback`) with `{ feedbackId, chatId, messageId, ontologyId, from, reviewStatus }`.

**Error Cases:**
- 400 Bad Request - Invalid query or body
- 403 Forbidden - Missing `ontologies:write` (a Viewer cannot open the queue)
- 404 Not Found - Ontology not found; feedback not found on this ontology (or on a benchmark chat)

#### Answer reviews (DIAG2.3)

A reviewer records what the right answer was and why the agent missed it: one review per assistant message, shared by every reviewer (the last write wins; `updatedBy` says who). It is separate from the chat owner's [feedback](#answer-feedback-da418), and it never creates or changes a verified query. A web JWT or a personal access token.

| Method | Path | Permission | Returns |
|---|---|---|---|
| GET | `/ontologies/:id/answer-reviews/:messageId` | `ontologies:write` | 200, the review; 404 when there is none |
| PUT | `/ontologies/:id/answer-reviews/:messageId` | `ontologies:write` | 200, the saved review (created or replaced) |
| DELETE | `/ontologies/:id/answer-reviews/:messageId` | `ontologies:write` | 204; the answer's traces follow retention again |

**Which answers.** `PUT` accepts an answer of this ontology that has feedback (it is in the review queue) or already has a review. Any other message answers 404, so access is no wider than the queue's.

**PUT body** (a full replacement: an absent or null optional field is cleared, and an absent `keepTraces` is `false`; unknown keys are refused):

```json
{
  "rootCause": "wrong_join",
  "expectedOutcome": "answer",
  "expectedDatasets": ["orders", "regions"],
  "expectedConcepts": ["Order"],
  "correctedSql": "SELECT r.name, SUM(o.amount) ...",
  "note": "Region comes from the customer, not the store",
  "keepTraces": true
}
```

| Field | Values |
|---|---|
| `rootCause` | required: `wrong_dataset`, `missing_concept`, `wrong_concept_mapping`, `missing_join`, `wrong_join`, `wrong_metric`, `wrong_filter_or_date`, `wrong_sql`, `wrong_explanation`, `should_have_refused`, `should_have_asked`, `data_problem`, `other` |
| `expectedOutcome` | `answer`, `clarification`, `cannot_answer` or null |
| `expectedDatasets` | at most 20 dataset names of the semantic model (1-500 characters each; duplicates are dropped) |
| `expectedConcepts` | at most 20 concept names of the business ontology, exact match (same limits) |
| `correctedSql` | at most 20,000 characters, or null; trimmed, empty is null |
| `note` | at most 2,000 characters, or null; trimmed, empty is null |
| `keepTraces` | exempt the answer's traces from [retention](specs/DATA_AGENT.md#retention) |

**Response:** `{ messageId, chatId, ontologyId, rootCause, expectedOutcome, expectedDatasets, expectedConcepts, correctedSql, correctedSqlCheckedAt, note, keepTraces, keepTracesSetAt, createdBy, updatedBy, createdAt, updatedAt }`. `createdBy` and `updatedBy` are `{ id, displayName }`, or null when the user was deleted.

**Checks.** Only what differs from the stored review is checked, so a dataset renamed later does not block saving another field.

- Corrected SQL goes through the read-only validator and the warehouse dry run, the same two calls a verified query passes on save. It is never executed in full, no row is read or stored, and no model repairs it. It may read a dataset built from a query by the dataset name; the dry run adds the dataset's query (#674), and a dataset that cannot be read or is referenced in a form other than its accepted name gives `SQL_CHECK_FAILED`. For a model with query datasets, corrected SQL must read datasets only: a table that is no dataset, a function after `FROM`, or SQL that cannot be read one way only also gives `SQL_CHECK_FAILED` ([DATA_AGENT.md](specs/DATA_AGENT.md#what-a-statement-may-read)). For a model with query datasets, the `message` of a database error is reduced to a kind, the engine's code, dataset names and, when provable, a place in the SQL as written.
- `correctedSqlCheckedAt` is when the dry run accepted the SQL. It is null without SQL, when the engine cannot dry-run the statement, and when a model with several connections cannot tell from the SQL which one it reads (it is then saved after the read-only check only).
- With several connections the dry run is on the connection of the SQL's tables. SQL across connections gives `SQL_CROSS_SOURCE` and is not saved.
- An unreachable warehouse gives `SQL_CHECK_FAILED`: the SQL is not saved.
- The `message` of an SQL error keeps the database's text, with addresses replaced by `(address not shown)`. Any other failure (connection, permission, timeout, an unavailable database) gives a fixed sentence: `The database did not judge the statement: ...`.

**422 `REVIEW_INVALID`:** `details.problems` lists every problem; nothing is saved.

| `field` | `code` | Extra |
|---|---|---|
| `expectedDatasets` | `UNKNOWN_DATASET` | `value`: the name |
| `expectedConcepts` | `UNKNOWN_CONCEPT` | `value`: the name |
| `correctedSql` | `SQL_NOT_READ_ONLY`, `SQL_CHECK_FAILED`, `SQL_CROSS_SOURCE` | `message` (at most 1,000 characters) for the reviewer only; it can quote the SQL and is never logged or audited |

**Error Cases:**
- **400** invalid body, an id that is not a UUID, or a user message.
- **403** without `ontologies:write`.
- **404** unknown ontology; a message that is not of this ontology, or has neither feedback nor a review; on `GET` and `DELETE`, no review (benchmark chats included).
- **409** `BENCHMARK_CHAT_NO_REVIEW`; `MESSAGE_NOT_FINISHED` (the answer is still being written).

**Audit** (`targetType: answer_review`; ids, codes, counts and booleans only, never the note, SQL or a name):

| Event | Meta |
|---|---|
| `data_agent.answer_reviewed` | `reviewId`, `chatId`, `messageId`, `ontologyId`, `rootCause`, `expectedOutcome`, `expectedDatasets` and `expectedConcepts` (counts), `hasCorrectedSql`, `hasNote`, `keepTraces` |
| `data_agent.answer_review_removed` | the four ids, `rootCause` |
| `data_agent.traces_kept`, `data_agent.traces_keep_removed` | the four ids; written when `keepTraces` changes, and `traces_keep_removed` also when a review that kept traces is removed |

#### Diagnostics of all users (DIAG.4)

`GET /ontologies/:id/diagnostics`, `.../diagnostics/export` and `.../diagnostics/:messageId` list and export the diagnostics of every user's answers on an ontology. They need `data_agent:diagnostics` (Admin only). See [Administrator diagnostics](#administrator-diagnostics-diag4) under Data Agent.

#### Answers on an ontology (ANS.2)

`GET /ontologies/:id/answers`, `.../answers/summary` and `.../answers/:messageId` list, count and return the answers on an ontology with their questions. `.../answers/export` downloads them as a spreadsheet, and `GET /data-agent/answers/export` those of every ontology. `.../answers/insights` returns counts of their quality, speed and use. See [Answers](#answers-ans2) under Data Agent. `.../answers/usage/*` says what is asked and what the answers used: see [Question usage](#question-usage-qu5). `.../answers/suggestions` lists the questions worth saving as verified queries: see [Suggested verified queries](#suggested-verified-queries-qu6).

#### Business layer (BO.4)

Concepts, their relationships and mappings, in the [Apache Ossie](https://github.com/apache/ossie) ontology and mapping shapes (draft `0.3.0.dev0`; see [`docs/specs/ONTOLOGY.md`](specs/ONTOLOGY.md#business-layer)). All under `/ontologies/:id/business`, with a web JWT or a personal access token. Reads need `ontologies:read`, writes `ontologies:write`. They are changed only through these endpoints, by a signed-in user; no agent, MCP tool or job writes them (`apps/api/test/architecture/business-ontology.spec.ts`).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/ontologies/:id/business` | `ontologies:read` | `{ ontologyId, exists, name, description, aiContext, prefixes, requires, annotations, specVersion, version, counts: { concepts, entityTypes, valueTypes, relationships, mappings, domains }, projectionStale, updatedAt }`. `projectionStale` is true while the Neo4j projection is behind (a refresh failed; this read retries it first). Before the first write: `exists: false`, `version: 0`, counts 0 |
| POST | `/ontologies/:id/business/concepts` | `ontologies:write` | Body: an Ossie concept. 201 `{ concept, warnings, layerVersion }`, `ETag` = concept version; 409 when the name exists |
| GET | `/ontologies/:id/business/concepts/:name` | `ontologies:read` | `{ name, type, version, origin, reviewStatus, displayName, domain, synonyms, calculated, document, attributes, links, flags, rules, kindOf, subtypes, inherited, referencedBy, hasMapping, status, statusReason, statusReasons, sources, updatedAt }`; every entry of `attributes`, `links`, `flags` and `inherited` also has `status` and `statusReason`. `ETag` = version |
| PUT | `/ontologies/:id/business/concepts/:name` | `ontologies:write` | Replace; `If-Match: "<version>"` required (428 without, 409 when stale). A body `name` different from the path renames and rewrites references. 200 `{ concept, warnings, layerVersion, renamedFrom?, rewritten }` |
| DELETE | `/ontologies/:id/business/concepts/:name` | `ontologies:write` | 204; 409 `details: { reason: "referenced", concepts, references }` while referenced; `If-Match` optional |
| POST | `/ontologies/:id/business/concepts/compose` | `ontologies:write` | A concept from a form, with its attributes and relationships, in one write. `If-Match` = the **layer** version. 201; [A concept as a form](#a-concept-as-a-form-bf3) |
| GET | `/ontologies/:id/business/concepts/:name/compose` | `ontologies:read` | The concept as that form, with `notShown` and `layerVersion`; `ETag` = layer version |
| PUT | `/ontologies/:id/business/concepts/:name/compose` | `ontologies:write` | Change the concept from that form; what the form does not show stays. `If-Match` = the layer version |
| GET | `/ontologies/:id/business/concepts/:name/mapping` | `ontologies:read` | `{ concept, version, mapping }` (`mapping` null when none) |
| PUT | `/ontologies/:id/business/concepts/:name/mapping` | `ontologies:write` | Body: an Ossie `ConceptMapping` (`concept` optional, must match). Neither `object_mappings` nor `link_mappings` removes the mapping. `If-Match` optional; increments the concept version. A mapping on [an ontology without a semantic model](#an-ontology-without-a-semantic-model) is 409 `ONTOLOGY_NO_SEMANTIC_MODEL` |
| POST | `/ontologies/:id/business/validate` | `ontologies:write` | `{ ontology?, mapping?, concept?, conceptMapping?, originalName? }` → 200 `{ valid, problems }`; saves nothing. A given `ontology` document needs `version: "0.3.0.dev0"` (`shape` problem) |
| GET | `/ontologies/:id/business/export?part=ontology\|mapping&format=yaml\|json` | `ontologies:read` | The whole document as an attachment: `<ontology>.ontology.yaml`, `<ontology>.mapping.json`, ... The mapping's references have `name` and a relative `iri` (see **Import** below). Without `use` on the semantic model, its reference has the name of the ontology and no `iri` |
| GET | `/ontologies/:id/business/concepts/:name/export?format=yaml\|json` | `ontologies:read` | One concept as an attachment `<concept>.yaml`; `ETag` = version |
| GET | `/ontologies/business/template?format=yaml\|json` | `ontologies:read` | A starter file for a new ontology, attachment `knecta-ontology-starter.yaml` or `.json` (default `yaml`, another value 400): the examples of the Excel template as an Ossie document, with the domain `Sales`. The YAML starts with a comment on how to use it; JSON has that text as the ontology's `description`, which an import stores. A `merge` import keeps the ontology's name; a `replace` gives the business record the file's `name`, `Example`. No job, not audited |
| POST | `/ontologies/:id/business/seed` | `ontologies:write` | `{ mode?: "initial" \| "add_missing" \| "fill_domains" \| "map_unmapped" \| "refresh_descriptions", dryRun?, includeUnrecorded? }` (body optional; 409 `ONTOLOGY_NO_SEMANTIC_MODEL` in every mode without a semantic model) → 201 `{ mode, added, datasets: [{ dataset, concept?, mapped, keySource?, skipped? }], warnings, layerVersion }`. Seeds a draft model from the semantic model (deterministic; concepts `origin: seeded`, `reviewStatus: draft`). `initial`: 409 `details.reason: "exists"` when a business model exists. `add_missing`: adds concepts only for datasets no concept maps to, never changes a stored concept, and adds no second concept for a dataset whose seeded concept exists without a mapping (paired by the name a first seed gives the dataset, so a renamed unmapped concept does not count and its dataset is still seeded). `datasets[].skipped` is `already_mapped` or `unmapped_concept`; an `unmapped_concept` entry is `{ dataset, concept, mapped: false, skipped }` (also for a dataset without fields whose concept exists), and `map_unmapped` is what gives such a concept its mapping (it reports the one without fields as `no_matching_dataset`). A new concept links to an unmapped stored concept by its stored name. When nothing is added nothing is written and `datasets[]` is still returned. The key of a concept is the dataset's `primary_key`, else a `unique_keys` entry (one a relationship points at first), else the `to_columns` most relationships into the dataset name; with none the concept is mapped by row identity (every field, no `identify_by`). `keySource` is `primary_key`, `unique_key`, `relationship`, `row` or `none` (no fields, so no mapping). 400 when the semantic model has no data. `fill_domains` seeds nothing: each entity concept without a domain whose mapping reads exactly one dataset takes that dataset's domain; 201 `{ mode: "fill_domains", dryRun, filled, alreadyAssigned, noDatasetDomain, layerVersion }`; a concept that has a domain is never changed; no `If-Match`. `map_unmapped` seeds nothing: each entity concept with no mapping takes the seed's mapping for the concept of the same name; a concept that has a mapping is never changed, and `identify_by` is set only where there is none; 201 `{ mode: "map_unmapped", mapped: [{ concept, dataset, keySource }], skipped: [{ concept, reason: "no_matching_dataset" \| "relationships_changed" }], layerVersion }`; no write when there is nothing to map; no `If-Match`; audited `ontology.business_seeded` (mode and counts). `refresh_descriptions` seeds nothing and calls no model: each concept of a dataset or field of the current model that is a seeded draft and still has the description the seed wrote takes that element's current description; nothing else of a concept changes, and a concept whose element is gone is left alone and not counted; 201 `{ mode: "refresh_descriptions", dryRun, refreshed, skipped: { not_seeded, reviewed, edited, no_seed_record, unchanged }, layerVersion }` (counts). `not_seeded`: not made by the seed; `reviewed`: no longer a draft; `edited`: the description no longer has the recorded hash, or changed between the read and the write; `no_seed_record`: seeded before the hash was recorded; `unchanged`: has the model's text already. `includeUnrecorded` also refreshes a `no_seed_record` concept at concept version 1 (never written since the seed); one that a domain fill, a mapping repair or a rename has touched stays `no_seed_record`, so an earlier edit is never overwritten, and can only be corrected by hand in the concept editor. `dryRun` writes nothing and answers the same counts. `dryRun` or `includeUnrecorded` with another mode is 400; 409 `ONTOLOGY_DELETING` on a write; no `If-Match`; a write is audited `ontology.business_seeded` (mode and counts, never a description). See [Domains](#business-layer-domains-smq20). See [`ONTOLOGY.md`, Seed](specs/ONTOLOGY.md#seed-bo5) |
| POST | `/ontologies/:id/business/import` | `ontologies:write` | `{ mode: "replace" \| "merge", dryRun?, ontology, mapping?, dataLinks?: "use_fitting" \| "leave_out", fileName?, acceptOutdated? }` (documents as JSON objects or YAML/JSON text, up to 20 MB; the ontology document needs `version: "0.3.0.dev0"`, else a `shape` problem, dry run included) → 200 `{ dryRun, added, changed, removed, domains: { added, changed, removed }, problems, valid, layerVersion, dataLinks, outdated: { exportedVersion, currentVersion } \| null, losingData }` (`domains` holds domain names; `changed` is a new description or spelling); a `merge` merges `knecta:domains` by name and keeps every domain, a `replace` takes the file's; `If-Match` (layer version) optional. 409 `FILE_OUTDATED` for a file of an older version without `acceptOutdated` (a dry run answers `outdated`). Data links that do not fit the semantic model, or all of them without one, are left out and listed in `dataLinks`; a concept with data keeps it (`EXCEL-WORKBOOKS.md`, "Data links") |
| GET | `/ontologies/:id/business/search?q=&types=&limit=&conceptKind=` | `ontologies:read` | Search by meaning over concepts, relationship sentences, KPIs and rules → 200 `{ results, tookMs, mode }`. `q` 2-200 characters, `types` a comma-separated subset of `concept,relationship,kpi,rule` (default all), `limit` 1-50 (default 20), `conceptKind` `entity` or `value` (default both); 60 searches per user per minute (429). See **Search** below |

**Every write validates the whole resulting model**, not only the concept sent: any error answers 422 and nothing is saved; warnings come back with the 200/201.

```json
{
  "statusCode": 422,
  "code": "UNPROCESSABLE_ENTITY",
  "message": "The business model is not valid: 1 error",
  "details": {
    "problems": [
      {
        "severity": "error",
        "code": "unknown_reference",
        "message": "The role of \"Well.belongs_to\" is played by \"Feild\", which is not a declared or built-in concept. Did you mean \"Field\"?",
        "path": "/concepts/1/relationships/0/roles/0/concept",
        "document": "ontology",
        "suggestion": "Field",
        "concept": "Well",
        "conceptPath": "/relationships/0/roles/0/concept"
      }
    ]
  }
}
```

`path` points into the whole ontology (or mapping) document; `concept` and `conceptPath` locate it in the one concept (or concept mapping) an editor shows.

**Concurrency.** Each concept has a `version`, incremented when its document or mapping changes (also when a rename of another concept rewrites it). `PUT` needs `If-Match` with it. The layer version (`GET /business`) increases on every write; two writes at the same moment cannot both pass (409 `concurrent_write`).

**Rename** rewrites, in the same transaction: `extends`, role concepts, `{Concept}` and `{Concept:role}` placeholders, the name as an identifier in `requires` and `derived_by` (concepts, relationships and the ontology; string literals and `X.Name` members untouched), and in the mapping the concept mapping, object mapping concepts and `Concept.relationship` names.

**Import.** `replace` makes the document the layer (without a mapping document, the mappings of concepts that remain are kept); `merge` adds or replaces concepts and concept mappings by name, keeps the rest and the current name, merges `prefixes` and `annotations` key by key and unions `requires`. A dry run returns 200 with the diff and every problem (errors included) and writes nothing. Added concepts get `origin: import`. The export writes `version: 0.3.0.dev0`; the mapping document is named `<ontology>_mapping` (the imported mapping's own name and description are not stored). Its `ontology_ref` and `semantic_model_ref` each have a `name` and a relative `iri`, the file names of the ontology export and of the model's 0.3 export (`GET /semantic-models/:id/export?spec=0.3`) in the requested format; `semantic_model_ref.name` is the name inside that export. An imported `iri` is ignored. Unknown annotation keys survive the round trip.

**Mapping status** (BO.6, derived, never sent by a client): `status` is `none` (No data yet), `partial` (Partly mapped), `conflicting` (Sources disagree), `mapped`, or `null` for value types and calculated concepts and relationships. Reason codes: `no_object_mapping`, `no_link_mapping`, `unmapped_members`, `unknown_dataset`, `unknown_field`, `several_sources`. `sources` is `[{ dataset, via, known }]`: the datasets the mapping reads (`via`: `object` or relationship names; `known: false` when the semantic model lacks the dataset). Rules: [`docs/specs/ONTOLOGY.md`](specs/ONTOLOGY.md#mapping-status-bo6).

**Search** (BO.8). `GET /ontologies/:id/business/search` ranks the business layer against what the user typed, with no chat-model call:

- **Meaning**: one embedding call for `q`, then cosine similarity against the ontology's `Concept` and `ConceptRelationship` embeddings (vector indexes `concept_embedding`, `concept_relationship_embedding`, filtered to the ontology; an exact ontology-scoped scan when the shared index is crowded by other ontologies or missing) and its `Metric` embeddings. Hits below a cosine of 0.2 are dropped.
- **Words**: names and display names, synonyms, relationship verbalizations (with display names substituted) and rule text, with the grounding tokeniser (`grounding/lexical.ts`).
- The two rankings are fused by reciprocal rank fusion (`grounding/fusion.ts`).

```json
{
  "results": [
    { "type": "relationship", "key": "Well.produces", "title": "Well produces Product", "subtitle": "Well · produces", "snippet": null, "score": 0.9918, "matchedBy": "sentence", "concept": "Well" },
    { "type": "concept", "key": "ProductionVolume", "title": "Production volume", "subtitle": "Entity · Operations", "snippet": "Barrels per day.", "score": 0.4959, "matchedBy": "meaning", "concept": "ProductionVolume", "conceptKind": "entity" }
  ],
  "tookMs": 112,
  "mode": "hybrid"
}
```

| Field | Meaning |
|-------|---------|
| `type` | `concept`, `relationship`, `kpi` (a `Metric` of the semantic model) or `rule` (a `requires` entry) |
| `key` | Concept name; relationship `Owner.name`; metric name; rule `Concept#n`, `Concept.relationship#n` or `#n` (ontology rule), n from 1 |
| `title`, `subtitle`, `snippet` | Display name (or name), the first sentence of a relationship, the rule text; subtitle names the kind, domain or owner; snippet is the description (200 characters at most) or `null` |
| `score` | Fused score in (0, 1]; 1 is rank 1 by both meaning and words |
| `matchedBy` | `name`, `synonym` or `sentence` (the best lexical match), `meaning` when only the embedding matched |
| `concept` | The concept to centre the graph on: the concept itself, a relationship's first role (its owner), a rule's owner, a KPI's concept mapped to a dataset the metric uses; `null` when none |
| `conceptKind` | Concept results only: `entity` or `value` (a value type) |
| `ownerConcept` | Value type results only: the entity concept whose attribute it is (the first in layer order when several use it), `null` when no entity uses it |

`conceptKind=entity` or `conceptKind=value` in the query limits the concept results to that kind; the filter runs inside the meaning search, so concepts of the other kind take no place. Relationships, KPIs and rules are not affected.

`mode` is `hybrid` when the meaning search ran, `lexical` when it could not: no embedding provider is configured, the embedding call or the graph read failed, or only `rule` was asked for (rules are matched by words). The response then still holds the word matches; the UI says that search by meaning was unavailable. **The query text is never logged or audited**: logs hold the ontology id, the query length, counts, the mode and timings, and request URLs of this endpoint are logged and traced with `q=[redacted]`. 429 answers `details.retryAfterSeconds`.

**Audit** (`targetType: ontology`): `ontology.concept_created`, `ontology.concept_updated` (with `renamedFrom`, `referencesRewritten`), `ontology.concept_deleted`, `ontology.mapping_updated` (mapping counts), `ontology.business_imported` (`mode`, added/changed/removed counts), `ontology.business_seeded` (`mode`, added/changed/removed counts), and the domain actions of [Domains](#business-layer-domains-smq20). Ids, names and counts only; never descriptions, expressions or documents.

**Error Cases:**
- 400 Bad Request - Invalid envelope (import mode, export query, search `q`, `types` or `limit`), unreadable `If-Match`
- 403 Forbidden - Missing `ontologies:write` (writes) or `ontologies:read` (reads)
- 404 Not Found - Ontology or concept not found
- 429 Too Many Requests - More than 60 searches a minute by one user
- 409 Conflict - Name exists, stale version, referenced concept, or a concurrent write (`details.reason`: `exists`, `stale`, `referenced`, `concurrent_write`)
- 422 Unprocessable Entity - The resulting model has errors (`details.problems`), or a document is not valid YAML/JSON
- 428 Precondition Required - `PUT /concepts/:name` without `If-Match`; a domain write without the layer version

#### Excel workbook of an ontology (#1264)

The business concepts as a formatted `.xlsx` with the sheets Domains, Concepts, Attributes and Relationships, in the words of [the concept form](#a-concept-as-a-form-bf3), written in the background. Columns and rules: [`EXCEL-WORKBOOKS.md`](specs/EXCEL-WORKBOOKS.md#23-ontology-workbook). It works with and without a semantic model. Edit it and import it again with the check and import routes below.

| Method | Path | Answer |
|--------|------|--------|
| GET | `/ontologies/excel/template` | 200 attachment `knecta-ontology-template.xlsx`: the same sheets with a small example, no ids and no version. No job |
| POST | `/ontologies/:id/business/excel/export` | 202 `{ jobId, progress }`. No body. 404 unknown ontology; 409 `BUSINESS_MODEL_EMPTY` (no concept), `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING` (`details.jobId`); 429 `RATE_LIMITED` over 10 exports per user per minute |
| POST | `/ontologies/:id/business/excel/check` | `ontologies:write`. multipart: `file` (`.xlsx`, at most 10 MB), `mode` (`merge` default, `replace`). 202 `{ jobId, progress }`. 400 no file, not `.xlsx` or another `mode`; 404; 409 `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`; 413; 429 `RATE_LIMITED` over 10 per user per minute |
| POST | `/ontologies/:id/business/excel/import` | `ontologies:write`. `{ "checkJobId": "<uuid>", "acceptOutdated": false, "dataLinks": "use_fitting" }` (`dataLinks` optional). 202 `{ jobId, progress }`. 404 `EXCEL_JOB_NOT_FOUND`; 409 `CHECK_NOT_COMPLETED`, `CHECK_HAS_PROBLEMS`, `WORKBOOK_OUTDATED` (`details.fileVersion`, `currentVersion`), `LAYER_VERSION_STALE` (`details.layerVersion`), `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`; 429 over 10 per user per minute |
| GET | `/ontologies/:id/business/excel/jobs/latest?kind=export\|check\|import` | The caller's latest job on the ontology, as by its id; 404 `EXCEL_JOB_NOT_FOUND` |
| GET | `/ontologies/:id/business/excel/jobs/:jobId` | 200 `{ jobId, kind, progress, report, file }`, as for [a semantic model](#excel-workbook-of-a-semantic-model-1261); 404 `EXCEL_JOB_NOT_FOUND` |
| POST | `/ontologies/:id/business/excel/jobs/:jobId/cancel` | 202 `{ jobId, progress }`; 404; 409 `EXCEL_JOB_NOT_RUNNING` |
| GET | `/ontologies/:id/business/excel/jobs/:jobId/file` | 200 the workbook, attachment `<ontology name>.xlsx`, `Cache-Control: no-store`; 404; 409 `EXCEL_FILE_NOT_READY` |

A person has at most 2 Excel jobs running, over all subjects: a third is 409 `EXCEL_JOB_RUNNING` with `details.jobId` null.

All but the check and the import need `ontologies:read` (a personal access token is accepted). Only the person who started a job sees it; any other caller gets 404. A job and its file are deleted 24 hours after it ended. The `kind` of an export job is `excel_export` and its steps `read_content`, `write_workbook`, `store_file`. An export reads the layer as it stood at one moment and changes nothing. A completed export is audited `ontology.business_exported` with `{ ontologyId, format: "xlsx", domains, concepts, attributes, relationships }` (counts of rows; never content).

**Check and import.** A check changes nothing and stores a report as the job's `report`, in the shape of a semantic model's without `sources`: `{ kind: "ontology", mode, valid, file, outdated, counts: { domain, concept, attribute, relationship }, changes, changesTotal, problems, problemsTotal }`; each change also has `concept`, the display name of its concept (empty for a domain), an added concept `domain` (its domain's name or null) and an added domain `description` ([`EXCEL-WORKBOOKS.md`](specs/EXCEL-WORKBOOKS.md#the-report-of-a-check)). The steps are `read_file`, `check_rows`, `check_document`, `compare`. An import applies the file of one completed check, on the layer version that check read, as one change-history version (`imported`); its steps are `read_file`, `check_document`, `save`, `update_graph` (the last two are skipped when the file changes nothing) and its report adds `modelVersion` and `needsReview` (0). Rules, calculated concepts and existing data connections stay. A file of an older version needs `acceptOutdated: true`. Job codes: the `workbook_*` codes, `version_stale`, `subject_deleting`, `import_refused`, `write_too_slow`, `interrupted`, `internal`. Audited `ontology.business_imported` with `{ ontologyId, mode, format: "xlsx", added, changed, removed, warnings }` (counts only).

#### YAML and JSON ontology files as jobs (OSL.8)

For large files, the import above in the background, with a check first. The job and report are those of the workbook routes (`progress.kind` is `document_check` or `document_import`; the report's problems have null `sheet`, `row` and `column`).

| Method | Path | Answer |
|--------|------|--------|
| POST | `/ontologies/:id/business/document/check` | `ontologies:write`. multipart: `file` (`.yaml`, `.yml`, `.json`), `mappingFile?`, `mode` (`merge` default, `replace`); 10 MB in all. 202 `{ jobId, progress }`. 400; 404; 409 `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING`; 413; 429 over 10 per user per minute |
| POST | `/ontologies/:id/business/document/import` | `ontologies:write`. `{ checkJobId, dataLinks?, acceptOutdated? }`. 202. The refusals of the workbook import |
| GET | `/ontologies/:id/business/document/jobs/latest?kind=check\|import` and `.../jobs/:jobId` | `ontologies:read`. The caller's own job; 404 `EXCEL_JOB_NOT_FOUND` |
| POST | `/ontologies/:id/business/document/jobs/:jobId/cancel` | `ontologies:read`. 202; 404; 409 `EXCEL_JOB_NOT_RUNNING` |

Job error codes: `document_unreadable`, `document_too_complex`, `document_process_stopped`, `document_too_slow`, `version_stale`, `subject_deleting`, `import_refused`, `write_too_slow`, `interrupted`, `internal`.

#### Ontology package (OSL.10)

One `.knecta.zip` with the ontology, its data links and its semantic model; the format is in [`ONTOLOGY.md`](specs/ONTOLOGY.md#package-osl10-1513). All routes need `ontologies:read` and `semantic_models:read` and level `use` on the ontology (a personal access token is accepted).

| Method | Path | Answer |
|--------|------|--------|
| POST | `/ontologies/:id/package/export` | 202 `{ jobId, progress }`. No body. 403 `PACKAGE_MODEL_NO_ACCESS` (you cannot use its semantic model); 404; 409 `ONTOLOGY_DELETING`, `EXCEL_JOB_RUNNING` (`details.jobId`); 429 `RATE_LIMITED` over 10 per user per minute |
| GET | `/ontologies/:id/package/jobs/latest` and `.../jobs/:jobId` | `{ jobId, kind: "export", progress, report: null, file }`; `file` `{ name, size, version, availableUntil }` once completed, else null. 404 `EXCEL_JOB_NOT_FOUND` |
| GET | `/ontologies/:id/package/jobs/:jobId/file` | Attachment `<name>.knecta.zip`, `application/zip`. 403 `PACKAGE_MODEL_NO_ACCESS`; 404; 409 `EXCEL_FILE_NOT_READY` |
| POST | `/ontologies/:id/package/jobs/:jobId/cancel` | 202, at any step. 404; 409 `EXCEL_JOB_NOT_RUNNING` |

`progress.kind` is `package_export`; steps `read_content`, `read_model` (skipped `not_needed` without a model), `write_package`, `store_file`. Job codes: `package_too_large`, `package_model_no_access` (access lost while it ran), `subject_deleting`, `interrupted`, `internal`. In [`GET /jobs/mine`](#work-in-progress) the type is `package_export` and `href` is `/ontologies/:id?package=:jobId`. A job and its file are deleted 24 hours after it ended.

**Import (OSL.11).** A package becomes a new semantic model and a new ontology. All routes need `ontologies:write`, `semantic_models:write` and `connections:read`; only the person who uploaded a package sees it (404 `PACKAGE_NOT_FOUND`). Each `POST` answers 202 with the package view; poll `GET` while `status` is `running`.

| Method | Path | Answer and errors |
|---|---|---|
| POST | `/ontologies/packages` | multipart `file` (`.zip`, 20 MB). Starts the read job. 400 `PACKAGE_UNREADABLE`; 409 `PACKAGE_LIMIT` (5 stored, `details.max`); 413; 429 `RATE_LIMITED` over 10 per user per minute |
| GET | `/ontologies/packages/:packageId` | The view |
| POST | `.../:packageId/check` | `{ ontologyName, modelName?, sourceMap? }` (`modelName` required with a semantic model; `sourceMap` as for a new model from a file, keyed by `sourceNames[].name`). 404 for a connection without `use`; 409 `PACKAGE_JOB_RUNNING`, `PACKAGE_NOT_READ`, `PACKAGE_FILE_GONE`, `PACKAGE_IMPORT_STARTED`, `SEMANTIC_MODEL_NAME_TAKEN`, `ONTOLOGY_NAME_TAKEN` |
| POST | `.../:packageId/import` | After a passed check. 409 `PACKAGE_NOT_CHECKED`, `PACKAGE_JOB_RUNNING`, `PACKAGE_FILE_GONE`; 429 `TOKEN_BUDGET_EXCEEDED` |
| POST | `.../:packageId/continue` | A stopped import goes on. 409 `PACKAGE_NOT_STOPPED`, `PACKAGE_JOB_RUNNING`, `PACKAGE_FILE_GONE`; 429 `TOKEN_BUDGET_EXCEEDED` |
| POST | `.../:packageId/cancel` | Read and check stop at once; an import stops after the running step. 409 `PACKAGE_NOT_RUNNING` |
| DELETE | `.../:packageId` | 204; forgets the file, keeps what was made. 409 `PACKAGE_JOB_RUNNING` |

The view: `{ packageId, fileName, hasFile, phase: read|check|import, status: running|completed|failed|cancelled|stopped, errorCode, progress, manifest, sourceNames, problems, links, choices, check, linksLeftOut, semanticModelId, ontologyId, canContinue, createdAt, updatedAt }`. In [`GET /jobs/mine`](#work-in-progress) the type is `ontology_package` and `href` is `/ontologies/import/:packageId`. The codes of a job are in [`ONTOLOGY.md`](specs/ONTOLOGY.md#package-import-osl11-1514).

#### A concept as a form (BF.3)

Three routes read and write a concept the way a person describes it, without the Ossie shape: `POST /ontologies/:id/business/concepts/compose`, and `GET` and `PUT /ontologies/:id/business/concepts/:name/compose`. One request is one write and one version of the [change history](#business-layer-change-history).

```json
{
  "displayName": "Service contract",
  "domain": "Sales",
  "description": "An agreement with a client.",
  "synonyms": ["Agreement"],
  "attributes": [
    { "displayName": "Contract number", "valueKind": "text", "identifier": true },
    { "displayName": "Start date", "valueKind": "date" }
  ],
  "relationships": [{ "verb": "is signed by", "concept": "Client", "createIfMissing": true }]
}
```

- `valueKind` is `text`, `integer`, `decimal`, `boolean`, `date` or `datetime`.
- `name` of an attribute or a relationship is the technical name the `GET` gave. With it, the entry is that attribute or relationship; without it, a new one. A stored one that is left out is removed, with its link to data.
- `concept` is the technical name of the other concept. With `createIfMissing` it can be a name for people: the concept with that name is used, or created by name only and listed in `createdConcepts`.
- There is no `dryRun`: a field the body does not have is 400.

The three routes answer the same data. `createdConcepts` is only in the answer to `POST` and `PUT`:

```json
{
  "data": {
    "name": "ServiceContract",
    "displayName": "Service contract",
    "domain": "Sales",
    "description": "An agreement with a client.",
    "synonyms": ["Agreement"],
    "attributes": [
      { "name": "contract_number", "displayName": "Contract number", "valueKind": "text", "description": null, "identifier": true, "mapped": false },
      { "name": "start_date", "displayName": "Start date", "valueKind": "date", "description": null, "identifier": false, "mapped": false }
    ],
    "relationships": [
      { "name": "is_signed_by_client", "verb": "is signed by", "concept": "Client", "conceptDisplayName": "Client", "description": null }
    ],
    "notShown": [],
    "layerVersion": 8,
    "createdConcepts": ["Client"]
  }
}
```

`mapped` says that the data mapping of the concept gives the attribute a value. `notShown` has a code for each thing the concept has that the form does not show. An edit keeps all of it:

| Code | What the concept has |
|---|---|
| `rules` | Rules, of the concept, an attribute or a relationship |
| `hierarchy` | It is a kind of another concept |
| `derived_concept`, `derived_attributes`, `derived_relationships` | Something calculated |
| `multi_role_relationships` | A relationship of more than two concepts |
| `flags` | A relationship of the concept alone (yes or no) |
| `custom_value_types` | An attribute of a built-in or shared value type, or of one that is none of the six kinds |
| `identifiers` | An identifier that is not an attribute of the form |
| `multiplicity` | A relationship that is not "many to one", or a sole identifier that is not "one to one" |
| `wording` | Other sentences than the one the form writes, or a second description |
| `attribute_synonyms` | Other names of an attribute. Seeded concepts often have them |
| `annotations` | Annotations Knecta does not use here, or an `iri` |

A new `displayName` can give the concept a new technical name; every reference follows it, and the answer has the new name. A `PUT` that changes nothing writes nothing and answers the same `layerVersion`.

| Status | When |
|---|---|
| 404 | Unknown ontology, or unknown concept in the path |
| 409 | The layer changed since it was read (`details: { reason: "stale", currentVersion }`), or `ONTOLOGY_DELETING` |
| 422 | The concept cannot be saved, and nothing was written: `details.problems`, each with `code`, `message`, a `path` into the body such as `attributes[2].displayName` (`""` when it cannot be told) and sometimes a `suggestion`. A name another concept has is `duplicate_name` at `displayName`. A value type in the path is 422 too, also for the `GET` |
| 428 | No `If-Match` on `POST` or `PUT`. Before the first concept, the layer version is `"0"` |

An attribute that the data mapping uses to find the objects of the concept cannot be removed here (`unknown_mapping_target`): change the mapping first. A rule that names a removed attribute is not checked, as in `PUT /concepts/:name`.

Audited as `ontology.concept_created` or `ontology.concept_updated`: names and counts, never a description.

#### Business layer change history

`GET /ontologies/:id/business/history` and the routes under it: see [Change history](#change-history-ch5).

#### Restores of the business layer (CH.8)

A restore writes a new version; history is never rewritten. Rules: [`CHANGE-HISTORY.md`](specs/CHANGE-HISTORY.md#restore-of-one-element).

| Route | Body | Limit |
|---|---|---|
| `POST /ontologies/:id/business/history/:version/elements/:lineageId/restore` | `{ dryRun?, reason?, includeReferences? }` | 30 per user per minute |
| `POST /ontologies/:id/business/history/:version/restore` | `{ dryRun?, reason? }` | 10 per user per minute |

Both need `ontologies:write` and count dry runs too. `If-Match` is the layer version: 428 when absent, 409 when stale. A dry run may leave it out. `reason` has at most 500 characters and is kept with the version, never logged or audited.

The element is a concept (with its relationships and mapping), a relationship, a mapping or the root record, as it was **after** `:version`. `lineageId` comes from the history routes. `includeReferences` (default true) also brings back the relationships of other concepts that named a deleted concept: those removed in the version that deleted it, whatever wrote it, and those that a person's edit or deletion removed in the 10 versions before. One that an import, the seed or a restore removed before the deletion stays out. Each comes back with its link in the mapping of its concept; nothing else of that mapping changes.

The answers have the shape of a [restore of a model element](#restoring-one-element).

**Dry run (200):** `{ canRestore, refusals: [{ code, message, details? }], fromVersion, nextVersion, impact }` with, for one element, `changes` (every element that would change, at most 200) and `changesTotal`; for the layer, `undone` (the versions it undoes, at most 50), `undoneTotal` and `counts: { <kind>: { removed, changedBack, addedBack } }`. It writes nothing.

**Restored (200):** `{ version, element: { lineageId, kind, key }, impact }` or `{ version, counts, impact }`. Audited as `ontology.business_restored` (ids, version numbers, concept names, counts).

`impact.check` is null, and `verifiedQueries` and `ontologiesOutOfDate` are empty. `impact.dependents` lists the concepts whose references are rewritten (`reference_rewritten`) and the relationships that come back (`restored`), `impact.concepts` those whose mapping names data that the semantic model does not have (`not_connected`), and `impact.warnings` what did not come back or does not change: `[{ code, message, details? }]`.

| Warning | When | `details` |
|---|---|---|
| `RELATIONSHIP_NOT_RESTORED` | A relationship of another concept stays out | `{ relationship: "Order.placed_by" }` (only its name when its concept is gone) |
| `LINK_MAPPING_NOT_RESTORED` | It came back, but its link to data did not | `{ relationship: "Order.placed_by" }` |
| `VERSION_NOT_LISTED` | Versions before the deletion list no elements, so something may be missing | `{ versions }`, when they are known |
| `MAPPING_TARGET_MISSING` | A mapping that is written names data that the semantic model does not have | `{ concept }` |
| `CONNECTION_NOT_CHANGED` | The semantic model was connected after the chosen version. It stays connected | |

**Errors:**
- 404 Not Found - Unknown ontology, `HISTORY_VERSION_NOT_FOUND`, `HISTORY_ELEMENT_NOT_FOUND`
- 409 Conflict - A stale layer version (`details.reason: "stale"`), or one of `RESTORE_ELEMENT_ABSENT`, `RESTORE_NOTHING_TO_CHANGE`, `RESTORE_REFERENCE_MISSING` (`details.missing`), `RESTORE_NAME_TAKEN` (`details.name`), `HISTORY_UNREADABLE`, `ONTOLOGY_BUILDING`, `ONTOLOGY_DELETING`. A dry run answers these codes in `refusals`
- 422 Unprocessable Entity - `RESTORE_INVALID` (`details.problems`; in `refusals` of a dry run)
- 428 Precondition Required - No `If-Match`
- 429 Too Many Requests - `details.retryAfterSeconds`

#### Connecting concepts to data (BF.9)

After a semantic model is [connected](#put-ontologiesidsemantic-model), or got new datasets, these two routes give concepts their data. The first suggests and saves nothing; the second writes what a person confirmed. How a match is judged: [`ONTOLOGY.md`, Connecting data](specs/ONTOLOGY.md#connecting-data-bf9). Both need `ontologies:write`.

**`POST /ontologies/:id/business/mapping-suggestions`** (200) takes a JSON object, `{}` for everything:

| Field | Meaning |
|---|---|
| `concepts` | Concept names, at most 100. Left out: every concept that can have data and has none |
| `choices` | `[{ concept, dataset }]`, at most 100, one per concept: the dataset a person picked. The suggestion is then for that dataset, with its fields. A choice for a concept that is not on the page only counts as wanting the dataset |
| `page`, `pageSize` | 1 and 50; at most 100 per page |

A concept that has a mapping, a value type and a calculated concept are left out of the answer, also when they are named.

```json
{ "concepts": ["Supplier", "RiskAssessment"] }
```

```json
{
  "data": {
    "items": [
      {
        "concept": "Supplier",
        "displayName": "Supplier",
        "status": "none",
        "suggestion": {
          "dataset": "vendor_master",
          "strength": "strong",
          "reasons": ["other_name", "fields_fit"],
          "attributes": [
            { "attribute": "supplier_number", "displayName": "Supplier number", "field": "vendor_no", "strength": "strong", "reasons": ["key", "same_name"] },
            { "attribute": "name", "displayName": "Name", "field": "vendor_name", "strength": "strong", "reasons": ["same_name"] },
            { "attribute": "country", "displayName": "Country", "field": "ctry_cd", "strength": "check", "reasons": ["description", "similar_name"] },
            { "attribute": "risk_level", "displayName": "Risk level", "field": null, "strength": "none", "reasons": ["no_field"] }
          ],
          "relationships": [
            { "name": "holds", "verb": "holds", "concept": "Contract", "semanticRelationship": "contracts_to_vendor_master", "strength": "strong", "reasons": ["declared"] },
            { "name": "is_rated_by", "verb": "is rated by", "concept": "RiskAssessment", "semanticRelationship": null, "strength": "none", "reasons": ["target_has_no_table"] }
          ]
        },
        "alternatives": []
      },
      { "concept": "RiskAssessment", "displayName": "Risk assessment", "status": "none", "suggestion": null, "alternatives": [] }
    ],
    "total": 2,
    "page": 1,
    "pageSize": 50,
    "totalPages": 1
  }
}
```

A person who picks another table asks again:

```json
{ "concepts": ["Supplier"], "choices": [{ "concept": "Supplier", "dataset": "sites" }] }
```

`suggestion.dataset` is then `sites`, with strength `none` and reason `no_evidence` when nothing speaks for it, and its best fields. `suggestion` is `null` only when no dataset fits and none was picked. `alternatives` has at most 3 other datasets, `[{ dataset, strength, reasons }]`, best first. `strength` is `strong`, `check` or `none`. The reason codes:

| Of | Codes for | Codes against |
|---|---|---|
| Dataset | `same_name`, `other_name` (a synonym or label), `similar_name` (shares words), `meaning` (stored embeddings), `fields_fit` | `few_fields`, `no_key`, `identifier_not_found` (the concept has no identifying attribute, or they are not the key), `value_kind_differs`, `similar_table` (another table is as close), `wanted_by_another` (another concept fits it too), `already_connected` (a concept has it), `no_evidence` |
| Attribute | `same_name`, `other_name`, `key`, `similar_name`, `description`, `meaning` | `value_kind_differs`, `similar_field` (another field is as close, or is the key), `no_field` |
| Relationship | `declared` | `several_declared`, `shared_declared` (another relationship of the concept gets the same one), `to_itself` (the concept is its own target, so the direction cannot be known), `table_not_sure`, `not_declared`, `target_has_no_table`, `not_between_two_concepts` |

No model call, no statement on a data source and no data value. Audited `ontology.business_mappings_suggested` (counts only). Errors: 400 for an invalid body; 404; 409 `ONTOLOGY_NO_SEMANTIC_MODEL`; 422 `CONCEPTS_NOT_FOUND` (`details.unknown`) and `CHOICES_NOT_FOUND` (`details.concepts`, `details.datasets`); 429 `TOO_MANY_REQUESTS` (`details.retryAfterSeconds`) above 30 per user per minute; 504 `REQUEST_TIMED_OUT` after 50 seconds (ask for fewer concepts per page).

**`POST /ontologies/:id/business/mappings/apply`** (200) writes the mapping of 1 to 500 concepts, all or nothing, as one version `mappings_connected`. `If-Match` is the layer version (`layerVersion` of `GET /business`).

```http
POST /api/ontologies/9b1f.../business/mappings/apply
If-Match: "7"
Content-Type: application/json
```

```json
{
  "items": [
    {
      "concept": "Supplier",
      "dataset": "vendor_master",
      "fields": [
        { "attribute": "supplier_number", "field": "vendor_no" },
        { "attribute": "name", "field": "vendor_name" }
      ],
      "relationships": [{ "name": "holds", "semanticRelationship": "contracts_to_vendor_master" }]
    },
    { "concept": "Contract", "dataset": "contracts", "fields": [{ "attribute": "contract_number", "field": "contract_no" }] }
  ]
}
```

```json
{
  "data": {
    "layerVersion": 8,
    "connected": 2,
    "concepts": [{ "name": "Supplier", "status": "partial" }, { "name": "Contract", "status": "partial" }]
  }
}
```

An attribute or relationship that is not named stays without data. When the foreign key of a relationship is in the table of the other concept, the concept is connected to that table too ([why](specs/ONTOLOGY.md#connecting-data-bf9)). The server checks everything again and builds the mapping itself. A concept without `identify_by` takes the attributes on the key of its dataset. `status` is the mapping status derived after the write. Audited `ontology.business_mappings_connected` (counts only).

| Status | Code | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Not 1 to 500 items, a concept, attribute or relationship named twice, or an unknown key |
| 404 | `NOT_FOUND` | Ontology not found |
| 409 | `CONCEPT_ALREADY_CONNECTED` | Some concepts have a mapping, which is never replaced (`details.concepts`). Change one with `PUT .../concepts/:name/mapping` |
| 409 | `CONFLICT` | `details.reason: "stale"` with `currentVersion`: the layer changed since it was read |
| 409 | `ONTOLOGY_NO_SEMANTIC_MODEL`, `ONTOLOGY_DELETING` | |
| 422 | `MAPPINGS_INVALID` | `details.problems: [{ code, concept, dataset?, attribute?, field?, relationship?, semanticRelationship?, message }]`. Codes: `CONCEPT_NOT_FOUND`, `CONCEPT_HAS_NO_DATA_OF_ITS_OWN` (a value type or a calculated concept), `DATASET_NOT_FOUND`, `ATTRIBUTE_NOT_FOUND`, `FIELD_NOT_FOUND`, `RELATIONSHIP_NOT_FOUND`, `RELATIONSHIP_NOT_DECLARED` (not one between the two datasets), `TARGET_NOT_CONNECTED` (the other concept has no data and is not in the request), `NOTHING_IDENTIFIES` |
| 428 | `PRECONDITION_REQUIRED` | No `If-Match` |

#### Business layer domains (SMQ.20)

A concept names its domain with the annotation `knecta:domain`; the ontology lists in `knecta:domains` the domains that have a description or no concept. These routes list, add, describe, set, rename and remove domains, and suggest them. Behaviour, name rules and audit are in [`docs/specs/ONTOLOGY.md`, Domains](specs/ONTOLOGY.md#domains-smq20). Everything is under `/ontologies/:id/business`. Responses are in the usual `data` envelope.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/domains` | `ontologies:read` | `{ layerVersion, domains: [{ name, concepts, description }], unassigned }`. Listed and named domains, in name order; `concepts` counts entity concepts (0 for an empty domain); `description` is a text or null; `unassigned` counts entity concepts without a domain |
| POST | `/domains` | `ontologies:write` | `{ name, description? }` → 201. Adds a domain, also without concepts. `If-Match` required (`"0"` before the first write) |
| POST | `/domains/describe` | `ontologies:write` | `{ domain, description: string \| null }` → 200. `null` or an empty text removes it; the same text writes nothing. `If-Match` required |
| POST | `/domains/assign` | `ontologies:write` | `{ concepts: string[], domain: string \| null }`. 1 to 500 names. `null` clears the domain. `If-Match` layer version required |
| POST | `/domains/rename` | `ontologies:write` | `{ from, to }`. Renames the listed entry and the concepts. Merges when `to` exists; `to` keeps its description, or takes that of `from`. `If-Match` required |
| POST | `/domains/remove` | `ontologies:write` | `{ domain }`. The listed entry is removed and concepts become unassigned; none is deleted. `If-Match` required |
| POST | `/domains/suggest` | `ontologies:write` | `{ scope?: "unassigned" \| "all", llmProvider? }` (body optional). Writes nothing. 10 per user per minute |

`If-Match` carries the layer version (`layerVersion` of `GET /business` or `GET /business/domains`), quoted or not. A domain name is trimmed, has 1 to 60 characters and cannot be `Unassigned`, in any letter case. A name that differs from an existing domain only by letter case takes the existing spelling. The writes answer `{ layerVersion, changed, domains }` (201 for `POST /domains`, else 200): `changed` counts the concepts whose domain changed, `domains` is the list after the write.

```http
GET /api/ontologies/9b1f.../business/domains
```

```json
{
  "data": {
    "layerVersion": 14,
    "domains": [
      { "name": "Production", "concepts": 9, "description": null },
      { "name": "Purchasing", "concepts": 7, "description": null },
      { "name": "Sales", "concepts": 11, "description": "Orders and customers" }
    ],
    "unassigned": 3
  }
}
```

```http
POST /api/ontologies/9b1f.../business/domains/assign
If-Match: "14"
Content-Type: application/json

{ "concepts": ["SalesOrder", "Customer"], "domain": "Sales" }
```

```json
{
  "data": {
    "layerVersion": 15,
    "changed": 2,
    "domains": [
      { "name": "Production", "concepts": 9, "description": null },
      { "name": "Purchasing", "concepts": 7, "description": null },
      { "name": "Sales", "concepts": 13, "description": "Orders and customers" }
    ]
  }
}
```

Rename, with a merge (the target already exists):

```json
{ "from": "Buying", "to": "Purchasing" }
```

Remove:

```json
{ "domain": "Production" }
```

**Errors of the writes.**

| Status | Code | When |
|---|---|---|
| 400 | `DOMAIN_UNCHANGED` | Rename with `from` equal to `to` |
| 400 | `BAD_REQUEST` | Not 1 to 500 concept names; a body key that is not in the schema (`details.fields`) |
| 404 | `DOMAIN_NOT_FOUND` | Describe, rename or remove of a domain that is neither listed nor named by a concept |
| 409 | `DOMAIN_EXISTS` | `POST /domains` with the name of a domain, letter case ignored; `details.domain` is the existing spelling |
| 422 | `DOMAIN_DESCRIPTION_TOO_LONG` | A description over 1,000 characters |
| 404 | `NOT_FOUND` | Ontology not found |
| 409 | `CONFLICT` | `details.reason: "stale"` with `currentVersion`: the layer changed since it was read; read it again |
| 422 | `CONCEPTS_NOT_FOUND` | Assign names a concept the ontology does not have; `details.unknown` lists them; nothing is changed |
| 422 | `DOMAIN_NAME_INVALID` | Empty, over 60 characters or `Unassigned` |
| 428 | `PRECONDITION_REQUIRED` | No `If-Match` |

**Suggest.** `POST /domains/suggest` returns suggestions and **saves nothing**; apply the ones you keep with `domains/assign`. First, with no model call, an entity concept whose mapping reads exactly one dataset takes that dataset's domain from the semantic model (`source: "semantic_model"`). Then one model call proposes domains for the entity concepts left, at most 400 by name. The model sees concept names, display names, the first sentence of each description, parent concepts and links between concepts; never a dataset, a column or a value.

```json
{ "scope": "unassigned" }
```

```json
{
  "data": {
    "layerVersion": 15,
    "suggestions": [
      { "concept": "Customer", "displayName": "Customer", "currentDomain": null, "domain": "Sales", "reason": null, "source": "semantic_model", "newDomain": false },
      { "concept": "VendorContact", "displayName": "Vendor contact", "currentDomain": null, "domain": "Purchasing", "reason": "A contact person of a vendor, which is bought from.", "source": "ai", "newDomain": false },
      { "concept": "ShiftSchedule", "displayName": "Shift schedule", "currentDomain": null, "domain": "Human resources", "reason": "It plans when employees work.", "source": "ai", "newDomain": true }
    ],
    "unassigned": ["AuditStamp"],
    "domains": [
      { "name": "Human resources", "existing": false, "concepts": 1 },
      { "name": "Purchasing", "existing": true, "concepts": 1 },
      { "name": "Sales", "existing": true, "concepts": 1 }
    ],
    "report": { "fromModel": 1, "fromAi": 2, "dropped": 0 },
    "usage": { "promptTokens": 2140, "completionTokens": 310 }
  }
}
```

| Field | Meaning |
|---|---|
| `scope` | `unassigned` (default): concepts without a domain. `all`: every entity concept; `currentDomain` shows what it has now |
| `suggestions[].source` | `semantic_model` (no reason) or `ai` (with a one-sentence `reason`) |
| `suggestions[].newDomain` | True when no concept is in that domain yet |
| `unassigned` | Concepts in scope that got no suggestion |
| `report.dropped` | Placements in the model's answer that were not kept: unknown names, repeats, bad names, domains over `semanticModel.domains.max` |
| `report.fallback` | `llm_error` or `invalid_response`: the call failed twice, so only `semantic_model` suggestions are returned |
| `report.skippedAi` | `disabled` while `semanticModel.domains.enabled` is off |
| `report.truncated`, `report.remaining` | More than 400 concepts were left for the model; `remaining` were not sent. Apply, then ask again |

Errors: 409 `LLM_NOT_CONFIGURED` (a model call is needed and no provider is set up), 429 `RATE_LIMITED` with `details.retryAfterSeconds`, 400 for a body that does not fit, 404 for an unknown ontology.

**Audit** (`targetType: ontology`): `ontology.business_domain_added` and `ontology.business_domain_described` (`domain`, `described`, `layerVersion`; never the description), `ontology.business_domain_assigned` (`domain`, `requested`, `changed`, `layerVersion`), `ontology.business_domain_renamed` (`from`, `to`, `merged`, `changed`), `ontology.business_domain_removed` (`domain`, `changed`), `ontology.business_domains_filled` (`requested`, `changed`; by the `fill_domains` seed mode) and `ontology.business_domains_suggested` (counts and token numbers only). Never a concept name list, a reason or a prompt.

#### Data gaps (BF.7)

What the business model has and the data does not (tag **Data gaps**; design: [`specs/QUESTION-USAGE.md`](specs/QUESTION-USAGE.md#data-gaps)). Both routes need `ontologies:read`; a web session or a personal access token works. Also for an ontology without a semantic model. No MCP tool reaches them.

| Route | Per user per minute | Audit |
|---|---|---|
| `GET /ontologies/:id/data-gaps?from=&to=&domain=&kind=&sort=&page=&pageSize=` | 30 | not audited |
| `GET /ontologies/:id/data-gaps/export?format=&from=&to=&domain=&kind=&sort=` | 10 | `ontology.data_gaps_exported` |

401, 403, 400 (a value is not valid), 429 `TOO_MANY_REQUESTS` with `Retry-After`, 404 (unknown ontology).

| Parameter | Value |
|---|---|
| `from`, `to` | The period of the counts, ISO 8601 with a time zone; `from` inclusive, `to` exclusive. Default: the last 30 days |
| `domain` | One of `domains`; `Unassigned` for items of a concept without a domain |
| `kind` | `concept`, `attribute` or `relationship` |
| `sort` | `questions` (default), `people`, `lastAsked`, each descending, or `name`. Items nobody asked for come last, except by name |
| `page`, `pageSize` | 25 per page, at most 100 |

```json
{
  "data": {
    "items": [
      {
        "kind": "attribute",
        "name": "Supplier.risk_level",
        "concept": "Supplier",
        "displayName": "Supplier · Risk level",
        "conceptDisplayName": "Supplier",
        "domain": "Buying",
        "questions": 7,
        "people": 3,
        "lastAskedAt": "2026-12-20T16:40:00.000Z"
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 25,
    "totalPages": 1,
    "summary": { "withoutData": 1, "allItems": 24, "questions": 7, "people": 3, "olderAnswersNotCounted": false },
    "domains": ["Buying"],
    "countsRecorded": true,
    "countsReason": null,
    "from": "2026-11-27T00:00:00.000Z",
    "to": "2026-12-27T00:00:00.000Z"
  }
}
```

- An item is listed while its mapping status is `none`. It leaves the list as soon as data is mapped to it.
- `summary` and `domains` are of the whole ontology and period, not cut by `domain` or `kind`. `questions` and `people` there count each question and person once, over the items that still have no data.
- `questions`, `people` and `lastAskedAt` are null when `countsRecorded` is false. `countsReason` is then `usage_off` (`dataAgent.usage.enabled` is off) or `nothing_recorded`. When counts are recorded, an item nobody asked for has 0, 0 and null.
- `summary.olderAnswersNotCounted` is true while the period has answers that were recorded before gaps were. What they missed is in no count until the [usage records are rebuilt](specs/QUESTION-USAGE.md#rebuild).
- Benchmark trial chats are never counted. No question, SQL, value or person is returned.

**Export.** `format` is `csv` (default; UTF-8 with a byte order mark) or `xlsx`; text is never read as a formula. An attachment with `Cache-Control: no-store` and the columns `item`, `kind`, `concept`, `domain`, `questions`, `people`, `last_asked_at` and `name`; a count that is not recorded is an empty cell. At most 10,000 rows. Headers: `X-Data-Gaps-Count`, `X-Data-Gaps-Total`, `X-Data-Gaps-Truncated`.

**Audit.** `ontology.data_gaps_exported`: `ontologyId`, `format`, `filters` (`from`, `to`, `domain`, `kind`; null when not used; `domain` is `unknown` when the business model has no such domain), `sort`, `count`, `truncated`. A failed audit write does not fail the request.

#### Business layer slices (BO.7)

Read slices for screens that must never load the whole layer, served from the Neo4j projection (see [`docs/specs/ONTOLOGY.md`, Slices](specs/ONTOLOGY.md#slices-bo7)). All `GET`, under `/ontologies/:id/business`, `ontologies:read` (a Viewer can read). No response carries an embedding or a full description: concepts carry `summary`, the first 160 characters of the description. `summary`, `overview` and the index `attributes` is cut from are cached per layer version. `status` is `mapped`, `partial`, `conflicting`, `none` or `null` (no status: value types and calculated items); `statusReason` is the reason code or `null`.

**Large layers.** Above the safety limit (100,000 concepts or 250,000 relationships) the slices are cut from part of the layer, entity concepts and links first, and every response also carries `layerTruncated: true` and `layerTotals: { concepts, entityConcepts, relationships }` (both absent otherwise). `/hierarchy` returns a list, so it sends the headers `X-Layer-Truncated: true` and `X-Layer-Totals` (the same object as JSON). The layer counts of `/summary` stay the true ones; other counts, filters and lists cover the loaded part.

**Response size.** Optional fields that say what was left out to stay within 290 KB:

| Field | Response | Meaning |
|---|---|---|
| `linksTruncated`, `linkTotal` | `/overview` | Link pairs were left out (every linked concept keeps some); `linkTotal` is the count before the cut. Names are never cut |
| `attributesTruncated` | neighbourhood | Each concept has only its first attributes; `attributeCount` is the full count |
| `relationshipsTruncated`, `relationshipTotal` | neighbourhood | Links were left out as well, after the attributes; `relationshipTotal` is the count before the cut |

| Path | Query | Response (`data`) |
|---|---|---|
| `/summary` | | `{ concepts, valueTypes, attributes, links, domains: [{ name, concepts, attention: { none, partial, conflicting } }], domainLinks: [{ from, to, count }], status: { mapped, partial, conflicting, none }, notConnected, calculated }`. `concepts`, `domains`, `status` and `notConnected` count entity concepts; `calculated` counts entity and value types. Domains largest first, concepts without one under `"Unassigned"`. `domainLinks`: link relationships between two different domains (`from` < `to`), most first |
| `/overview` | | `{ names, domain, degree, status, domains, links }`: entity concepts in name order as parallel arrays. `domain[i]` indexes `domains` (summary order); `status[i]`: 0 `none`, 1 `partial`, 2 `conflicting`, 3 `mapped`, -1 no status; `links`: flat pairs `[a0, b0, a1, b1, ...]` of indices into `names`, one per linked pair |
| `/concepts` | `page` (1), `pageSize` (50, at most 100), `q` (prefix or contains, case-insensitive, on name, display name and synonyms; prefix matches first), `domain` (`Unassigned` for none), `status` (one or a comma list), `kindOf` (transitive), `calculated`, `connected` (entity concepts with or without a link to another concept), `type` (`entity` \| `value`), `sort` (`name` ascending; `degree`, `attributes` descending, then name) | `{ items: [{ name, type, displayName, domain, kindOf, summary, linkCount, attributeCount, degree, status, statusReason, calculated }], total, page, pageSize, totalPages }`. `kindOf`: supertypes, nearest first |
| `/concepts/:name/neighbourhood` | `depth` (1-3, default 1), `limit` (default 60, at most 150), `expand` (group ids; repeat or comma-separate) | `{ center, concepts, relationships, groups, truncated, total }`, below |
| `/hierarchy` | `parent` (omit for the roots: entity concepts with no declared supertype), `limit` (1000, at most 5000) | `[{ name, displayName, children, descendants, parents }]` in name order. A concept with several parents appears under each (`parents` lists them). Header `X-Total-Count`: rows before the limit |
| `/attributes` | `concept` (a concept name; repeat the parameter, 1 to 100) | `{ items: [{ concept, total, attributes: [{ name, valueType, identifier }] }], layerVersion }`, below |

**Neighbourhood.**

- `concepts`: at most `limit`, the centre first (`depth` 0), then by distance and degree: `{ name, type, displayName, domain, summary, kindOf, status, statusReason, sources, calculated, linkCount, attributeCount, degree, depth, attributes: [{ key, name, valueType, verbalizes, multiplicity, calculated, status, statusReason }], flags: [{ key, name, verbalizes, calculated, status, statusReason }] }`. `sources`: names of the datasets the concept's mapping reads (`MAPS_TO`). Attributes and flags are only here, never in `relationships`.
- `relationships`: links with two of their concepts in the slice, or a loop on one: `{ key, owner, name, kind, verbalizes, multiplicity, roles: [{ concept, roleName, position, valueType }], calculated, status, statusReason, inheritedFrom? }`. `roles` lists every role, the owner at position 0; `valueType` is true when a value type or a built-in value type plays it. A link of a supertype that the centre inherits carries `inheritedFrom` (the supertype; the centre plays its role).
- `groups`: when more than 12 concepts are reached from one concept through relationships of the same name (playing the same role), they come back as one entry `{ id, around, relationshipKey, label, count }` instead (`relationshipKey` is the key, or `*.<name>` when several relationships are pooled). Pass `expand=<id>` to get the members.
- `truncated`: true when a concept was left out to stay within `limit`. `total`: concepts within `depth` of the centre with every group expanded and nothing cut (centre included).

```json
{
  "center": "Well",
  "concepts": [{ "name": "Well", "depth": 0, "summary": "A drilled hole ...", "status": "mapped", "statusReason": null, "sources": ["well_master"], "attributes": [{ "key": "Well.depth", "name": "depth", "valueType": "Depth", "verbalizes": ["{Well} has {Depth}"], "multiplicity": null, "calculated": false, "status": "mapped", "statusReason": null }], "flags": [], "...": "..." }],
  "relationships": [{ "key": "Well.belongs_to", "owner": "Well", "name": "belongs_to", "kind": "link", "verbalizes": ["{Well} belongs to {Field}"], "multiplicity": "ManyToOne", "roles": [{ "concept": "Well", "roleName": null, "position": 0, "valueType": false }, { "concept": "Field", "roleName": null, "position": 1, "valueType": false }], "calculated": false, "status": "mapped", "statusReason": null }],
  "groups": [],
  "truncated": false,
  "total": 3
}
```

**Attributes.** The first attributes of many concepts in one call (the attribute cards of the "every concept" view).

- `concept`: names are trimmed, each at most 200 characters, and duplicates collapse before the limit of 100 is checked. A value is never split on commas (`?concept=A&concept=B`).
- `items`: in the order asked; a name that is not a concept of the ontology is left out. `total` is the number of attributes the concept owns (the list's `attributeCount`).
- `attributes`: at most 8, identifiers first, then the rest, each group by name. `identifier` is true when the concept's own `identify_by` names the attribute (an inherited identifier is not flagged). `valueType` is the value type or built-in type, or `null`.

```json
{
  "items": [
    { "concept": "Well", "total": 2, "attributes": [{ "name": "name", "valueType": "String", "identifier": true }, { "name": "depth", "valueType": "Depth", "identifier": false }] }
  ],
  "layerVersion": 4
}
```

**Error Cases:**
- 400 Bad Request - Invalid query (`pageSize` over 100, `depth` over 3, `limit` over 150, unknown `sort`, `status` or `type`, `calculated`/`connected` not `true` or `false`, `attributes` with no `concept`, more than 100 or a name over 200 characters)
- 401 Unauthorized - No token
- 403 Forbidden - Missing `ontologies:read`
- 404 Not Found - Ontology, concept (neighbourhood) or `parent` (hierarchy) not found; above the safety limit, a concept that was not loaded (the message says so)
- 503 Service Unavailable - The graph could not be read

---

### Ontology Doctor

Check-ups of an ontology against its warehouse, semantic model, business ontology and verified queries. Specification: [`docs/specs/ONTOLOGY-DOCTOR.md`](specs/ONTOLOGY-DOCTOR.md) (finding codes, verdict, run lifecycle). A check-up changes nothing but its own report and makes no model call. A finding can be acknowledged for some days: `counts`, `affectedConcepts` and `openFindings` of the latest completed run leave such findings out in every route below, and its `verdict` no longer counts an acknowledged `breaking` or `degraded` one. It stays `needs_attention` at best while any finding of the run, acknowledged ones included, is `inconclusive`, or a layer has a gap. Older runs are returned as recorded. Findings hold ids, names, codes and counts, never a data value, question text or SQL.

All routes are under `/ontologies/{id}/doctor`. Responses use the usual `{ data }` envelope; dates are ISO strings.

**Run summary** (`latest`, list items and single run):
```json
{
  "id": "uuid", "tier": "quick", "trigger": "manual", "status": "completed",
  "verdict": "needs_treatment",
  "counts": { "breaking": 1, "degraded": 0, "inconclusive": 0, "info": 2 },
  "layers": [{ "layer": "warehouse", "status": "issues", "checked": 4, "openFindings": { "breaking": 1, "degraded": 0, "inconclusive": 0, "info": 2 } }],
  "errorCode": null,
  "startedBy": { "id": "uuid", "name": "Lucia Herrera" },
  "createdAt": "2026-12-22T06:00:00.000Z", "startedAt": "2026-12-22T06:00:00.000Z",
  "finishedAt": "2026-12-22T06:00:04.000Z", "durationMs": 4000,
  "affectedConcepts": 1,
  "progress": null
}
```
`status` is `queued`, `running`, `completed`, `failed` or `cancelled`. `verdict` is `healthy`, `needs_attention`, `needs_treatment`, or `null` for a run without a result. `errorCode` of a failed run is `timeout`, `interrupted`, `model_unreadable` or `internal_error`. A layer may carry `notes` (codes such as `types_not_compared:3`, or `full_results_stale` when the model changed since the last full examination, with a count when that examination had found failures that were not tested again, or `stored_checks_not_run:12` for relationships and metrics that were never checked, which does not change the verdict). `startedBy` is `{ "id": null, "name": "Schedule" }` for a scheduled run, and `null` for another automatic run or when the person was deleted.

#### GET /ontologies/{id}/doctor
**Permission:** `ontologies:read`

**Response (200):** `{ enabled, latest, previousFailure, live, nextRunAt }`. `latest` is the latest completed run or `null`. `previousFailure` is `{ runId, tier, errorCode, finishedAt }` when the newest ended run failed, else `null`. `live` is `{ runId, tier, trigger, status, progress, startedAt }` for the queued or running run, else `null`. `latest` and `live` carry [`progress`](#progress-of-a-check-up). `nextRunAt` is the time of the next scheduled check-up, or `null` when none is scheduled.

#### GET /ontology-doctor/schedule
**Permission:** `system_settings:read`

The schedule of all ontologies. It is changed through [`PUT`/`PATCH /system-settings`](#patch-system-settings).

**Response (200):**
```json
{
  "enabled": true,
  "quick": {
    "time": "06:00", "timeZone": "UTC", "source": "default",
    "changedBy": null, "changedAt": null,
    "nextRunAt": "2026-12-27T06:00:00.000Z", "utcTime": "06:00"
  },
  "full": {
    "time": "02:00", "timeZone": "Europe/Madrid", "source": "set",
    "changedBy": { "id": "uuid", "displayName": "Lucia Herrera" }, "changedAt": "2026-12-20T10:00:00.000Z",
    "nextRunAt": "2026-12-27T01:00:00.000Z", "utcTime": "01:00",
    "weekday": 0, "utcWeekday": 0
  }
}
```
`source` is `default` while nobody has set that schedule. `changedBy` is `null` when no change is recorded or the account is gone. `weekday` is a weekday in `timeZone`; `utcTime` and `utcWeekday` are those of `nextRunAt`. `nextRunAt` is the schedule's next slot; per ontology, the switches and runs still decide (`nextQuickAt`). 403 without the permission.

#### GET /ontology-doctor/schedule/preview
**Permission:** `system_settings:read`

When a schedule would run next. Saves nothing. Query: `time` (`HH:mm`), `timeZone` (IANA id or `UTC`), `weekday` (0-6, 0 is Sunday; absent: every day).

**Response (200):** `{ "nextRunAt": "2027-03-28T01:30:00.000Z", "utcTime": "01:30", "utcWeekday": 0, "adjusted": "skipped" }`. `adjusted` is `none`, `skipped` (the clock time does not exist that day; the run is later by the length of the gap) or `repeated` (it occurs twice; the run is at the first). 400 bad time, zone or weekday; 403 without the permission.

#### GET /ontologies/{id}/doctor/schedule
**Permission:** `ontologies:read`

**Response (200):**
```json
{
  "quickEnabled": true, "fullEnabled": false, "onChangeEnabled": true, "emailEnabled": false,
  "emailAvailable": false,
  "quickTime": "06:00", "quickTimeZone": "UTC",
  "fullWeekday": 0, "fullTime": "02:00", "fullTimeZone": "UTC",
  "nextQuickAt": "2026-12-24T06:00:00.000Z", "nextFullAt": null
}
```
The four switches belong to the ontology. The times are the system settings `ontologyDoctor.schedule`: each is a clock time in its time zone, and `fullWeekday` is a weekday in `fullTimeZone` (0 is Sunday). `nextQuickAt` and `nextFullAt` are `null` when that check-up is not scheduled; for one that is due now they are the next tick of the scheduler (every 15 minutes). `onChangeEnabled` runs a quick check-up after a change of the semantic model or a rebuild. `emailEnabled` emails every active administrator when a scheduled or triggered check-up has a new breaking finding. `emailAvailable` says whether the deployment can send an email; it is `false` while no email channel is enabled, and `emailEnabled` then has no effect. 404 ontology not found.

#### PUT /ontologies/{id}/doctor/schedule
**Permission:** `ontologies:write`. Audited `ontology.doctor_schedule_changed` when a switch changed.

**Request Body:** all four switches: `{ "quickEnabled": true, "fullEnabled": true, "onChangeEnabled": true, "emailEnabled": false }`.

**Response (200):** the schedule, as above. 400 invalid body, 404 ontology not found.

#### POST /ontologies/{id}/doctor/runs
Start a check-up in the background. **Permission:** `ontologies:write`

**Request Body (optional):** `{ "tier": "quick" }` or `{ "tier": "full" }` (default `quick`). The quick check-up runs no query that returns warehouse data; each dataset from a query is run once with zero rows, read-only, with a 30 second limit, up to `ontologyDoctor.quick.maxQueryDatasets`. These runs also end within the check-up's time: one that cannot is `inconclusive` (`time_limit` or `timeout`), and the run completes. The full examination also reads at most 1000 rows of each of those datasets, never kept, proves their primary keys and the relationships, and dry-runs the metrics and active verified queries, with read-only queries that use the warehouse's compute. A verified query that names a dataset from a query is dry-run with the checked query of the dataset in front: `verified_query_dry_run_failed` with reason `query_dataset_fails` and `datasets` when the dataset's query fails, or with `table_not_a_dataset`, `statement_not_read`, `dataset_reference_not_supported` or `dataset_name_redefined` when the statement can no longer be validated as written (nothing is sent); a dataset whose query reads several connections is run in DuckDB, and the verified query stays `inconclusive` (`query_dataset_not_supported_yet`) when it also reads a table of a connection, or when the check-up cannot open the dataset's connections.

**Response (202):** `{ "runId": "uuid", "status": "queued" }`. Poll the run until it is `completed`, `failed` or `cancelled`.

**Error Cases:** 400 unknown tier, 403 `DOCTOR_DISABLED` or missing permission, 404 ontology not found, 409 `DOCTOR_RUNNING`, `ONTOLOGY_BUILDING` or `ONTOLOGY_NO_SEMANTIC_MODEL`.

#### GET /ontologies/{id}/doctor/runs
**Permission:** `ontologies:read`. Query: `page` (default 1), `pageSize` (default 50, at most 100).

**Response (200):** `{ items, total, page, pageSize, totalPages }`, run summaries with [`progress`](#progress-of-a-check-up), newest first. 404 ontology not found.

#### GET /ontologies/{id}/doctor/runs/{runId}
**Permission:** `ontologies:read`. The run summary with [`progress`](#progress-of-a-check-up). 404 run not found.

##### Progress of a check-up

`progress` of the three routes above is the step view of a background job, for a live and for an ended run. It is `null` for a run recorded before runs kept their steps. A full examination that is running (some steps left out here):

```json
"progress": {
  "kind": "check_up_full",
  "status": "running",
  "percent": 45,
  "stepIndex": 7,
  "stepCount": 10,
  "steps": [
    { "key": "verified_queries", "state": "done", "done": null, "total": null, "errorCode": null },
    { "key": "proving_relationships", "state": "running", "done": 86, "total": 200, "errorCode": null },
    { "key": "dry_running_metrics", "state": "waiting", "done": null, "total": null, "errorCode": null }
  ],
  "startedAt": "2026-12-22T06:00:00.000Z",
  "finishedAt": null,
  "updatedAt": "2026-12-22T06:01:12.000Z",
  "startedBy": { "id": "uuid", "name": "Lucia Herrera" },
  "errorCode": null,
  "canCancel": true,
  "canRetry": false
}
```

`kind` is `check_up_quick` (7 steps) or `check_up_full` (10). Only `proving_relationships`, `dry_running_metrics` and `dry_running_verified_queries` count items. A step's `state` is `waiting`, `running`, `done`, `failed` or `skipped`. `startedBy` here is `null` unless a person started the run. `canCancel` is true while the run is live (cancelling needs `ontologies:write`); `canRetry` is always false. Step keys and rules: [specification](specs/ONTOLOGY-DOCTOR.md#progress).

#### POST /ontologies/{id}/doctor/runs/{runId}/cancel
**Permission:** `ontologies:write`

**Response (202):** `{ "runId": "uuid", "status": "cancelling" }`. The run ends `cancelled` and keeps no findings. Any API process can take the request; the one running the check-up reads it within 20 seconds at most.

**Error Cases:** 404 run not found, 409 `DOCTOR_NOT_LIVE`.

#### GET /ontologies/{id}/doctor/runs/{runId}/findings
**Permission:** `ontologies:read`

**Query:**

| Parameter | Values |
|-----------|--------|
| `severity` | `breaking`, `degraded`, `inconclusive`, `info`; repeated or comma-separated |
| `layer` | `warehouse`, `semantic_model`, `business_ontology`, `verified_queries` |
| `concept` | A business concept name, or `~whole` for findings of no concept |
| `acknowledged` | `true`: only the findings acknowledged now; `false`: only the others |
| `page`, `pageSize` | Default 1 and 50, `pageSize` at most 100 |

**Response (200):** `{ items, total, page, pageSize, totalPages, counts, groups }`. `items` are the findings that no other finding explains, ordered by severity, first concept (none last) and subject key, each with `foldedCount`. `counts` is for the whole run, whatever the filters. `acknowledged` is `{ until, byUserId }` while an acknowledgement is in force, else `null` (always `null` in an older run; `byUserId` is `null` once the user was deleted). `isNew` is `true` when the previous completed run does not have the finding; it is `false` without a previous run and for a finding carried from a full examination. `groups` is `[{ concept, domain, count }]` for the concepts that the `items` of this page belong to, not for the whole run (`concept: null` is the whole ontology, present when a finding of the page belongs to no concept). `count` covers all pages under the `severity`, `layer` and `acknowledged` filters, whatever the `concept` filter; a finding of two concepts counts in both. A client that shows several pages merges their groups by `concept`.

```json
{
  "id": "uuid", "fingerprint": "<64 hex>", "code": "column_removed", "severity": "breaking", "layer": "warehouse",
  "subject": { "kind": "column", "key": "customers.region_code", "dataset": "customers", "field": "region_code", "source": "public.customers" },
  "concepts": ["Customer"],
  "affects": { "fields": [{ "kind": "field", "key": "customers.region_code", "name": "region_code" }], "relationships": [], "metrics": [], "concepts": [], "verifiedQueries": [], "valueIndexFields": [] },
  "evidence": { "fields": ["region_code"], "storedType": "text", "renameCandidates": ["region_cd"] },
  "causedBy": null,
  "treatment": {
    "action": "remap_field", "params": { "dataset": "customers", "field": "region_code", "toColumn": "region_cd" },
    "alternatives": [{ "action": "remove_field", "params": { "dataset": "customers", "field": "region_code" } }]
  },
  "firstSeenAt": "2026-12-22T06:00:04.000Z",
  "acknowledged": null,
  "carriedFromRunId": null, "carriedFromCheckedAt": null,
  "foldedCount": 2, "isNew": true
}
```

`carriedFromRunId` and `carriedFromCheckedAt` are set on a finding that a quick check-up kept from the last full examination: that run and its date. `carriedFromRunId` is `null` once that run is deleted; the date stays.

Datasets from a query have their own codes: `query_table_removed`, `query_dry_run_failed`, `query_dry_run_inconclusive`, `query_not_read_only`, `query_unreadable`, `query_column_missing`, `query_column_type_changed`, `query_new_column`, `query_key_not_unique` and `query_key_inconclusive`. Their evidence holds `tables`, `count`, `existenceConfirmed`, `reason`, `engineCode`, `rules`, `fields`, `storedType`, `liveType`, `change`, `renameCandidates`, `columns`, `hasNulls` or `sampleRows`, by code, never the query. `query_dry_run_failed` with the reason `fails_on_rows` comes from a full examination (`layer` `semantic_model`): the query runs with no rows and fails once rows are read; `sampleRows` is the most rows it read. On `query_table_removed`, `query_dry_run_failed`, `query_not_read_only` and `query_key_not_unique`, `subject` also holds `cause`, a string of codes and digests that is part of the `fingerprint`: another cause under the same dataset is a new finding. `table_removed`, `column_removed` and `table_unreadable` may also hold `queryDatasets`. Two treatment actions, `edit_query` and `choose_key`, name the dataset in `params.dataset`. For a query over several connections, evidence also holds `sourceKeys`, `tableSources` (the connection of each entry of `tables`) or `sourceKey`, and `reason` can be `input_too_large`. See the [catalogue](specs/ONTOLOGY-DOCTOR.md#query-datasets).

`treatment` is the recommended action; Knecta does not apply it. The grant statement of `grant_read_access` names the connection's user or role only for a caller with `connections:read` who is owner of that connection (administrators included); others get the placeholder `<role>` ([specification](specs/ONTOLOGY-DOCTOR.md#4-finding-catalogue)).

**Error Cases:** 400 invalid query, 404 run not found.

#### GET /ontologies/{id}/doctor/runs/{runId}/findings/{findingId}
**Permission:** `ontologies:read`

**Response (200):** the finding, plus `folded` (the findings it explains), `domain` (of its first concept) and `resolved`: `{ verifiedQueries: [{ id, question }], concepts: [{ name, domain }] }`, read at request time; what was deleted since is left out. 404 run or finding not found.

#### GET /ontologies/{id}/doctor/runs/{runId}/export
Download a completed check-up. **Permission:** `ontologies:read`. 20 exports per user per minute.

**Query:** `format` = `json` (default) or `md`.

**Response (200):** an attachment, `ontology-doctor-<ontology-slug>-<date>.json` or `.md`, not in the `{ data }` envelope. The JSON is the versioned document `knecta.doctor.report/v1` ([JSON Schema](specs/schemas/doctor-report-v1.schema.json)) with every finding of the run, folded ones included. The Markdown is the same report as text, by business concept.

For the latest completed run, `verdict`, `counts` and `openFindings` are the ones the run routes return at the time of the download: judged with the acknowledgements in force. An acknowledged finding stays in the file with `acknowledged: { "until": "..." }`, never with the person; the Markdown lists it under "Acknowledged findings". An older run is exported as it was recorded, with `acknowledged: null`.

```json
{
  "schema": "knecta.doctor.report/v1",
  "ontology": { "id": "uuid", "name": "Commercial operations" },
  "run": { "id": "uuid", "tier": "quick", "trigger": "manual", "checkedAt": "2026-12-23T06:12:00.000Z", "durationMs": 41000 },
  "verdict": "needs_treatment",
  "counts": { "breaking": 1, "degraded": 0, "inconclusive": 0, "info": 0 },
  "layers": [{ "layer": "warehouse", "status": "issues", "checked": 12, "notes": [], "openFindings": { "breaking": 1, "degraded": 0, "inconclusive": 0, "info": 0 } }],
  "findings": [
    {
      "id": "uuid", "fingerprint": "<64 hex>", "code": "column_removed", "severity": "breaking", "layer": "warehouse",
      "subject": { "kind": "column", "key": "customers.region_code", "dataset": "customers", "field": "region_code", "source": "public.customers" },
      "concepts": ["Customer"], "firstSeenAt": "2026-12-23T06:12:00.000Z",
      "causedBy": null, "carriedFromRunId": null, "carriedFromCheckedAt": null, "acknowledged": null,
      "affects": { "fields": [{ "key": "customers.region", "name": "region" }], "relationships": [], "metrics": [], "concepts": [], "verifiedQueries": [{ "key": "uuid" }], "valueIndexFields": [] },
      "evidence": { "fields": ["region"], "storedType": "text", "renameCandidates": ["sales_region"] },
      "treatment": { "action": "none", "params": {}, "alternatives": [] }
    }
  ]
}
```

It includes the codes of datasets from a query, their reasons (lower case, such as `query_fails`, `fails_on_rows`, `write_refused`, `key_not_unique`), the evidence key `sampleRows` and the treatment actions `edit_query` and `choose_key`, all additions within v1. The `subject` of an exported finding has no `cause`; its `fingerprint` reflects it. It holds ids, names, codes and counts only: a verified query by its id, a grant template with its `<role>` placeholder, never a data value or question text. Within v1 fields and codes may be added; ignore what you do not know. Audited `ontology.doctor_exported` (run id, format, finding count).

**Error Cases:** 400 unknown format, 404 run not found, 409 `DOCTOR_NOT_COMPLETED` (the run is live, failed or was cancelled), 429 `TOO_MANY_REQUESTS` with `Retry-After`.

#### PUT /ontologies/{id}/doctor/acknowledgements/{fingerprint}
Acknowledge a finding for a number of days. **Permission:** `ontologies:write`

**Request Body:** `{ "days": 7 }` (whole number, 1-30).

**Response (200):** `{ "fingerprint": "<64 hex>", "until": "2026-12-29T09:15:00.000Z" }`. Replaces the acknowledgement the finding has. Audited `ontology.doctor_finding_acknowledged` (`fingerprint`, `code`, `days`).

**Error Cases:** 400 invalid `days`, 404 ontology not found or no finding with this fingerprint in its latest completed run.

#### DELETE /ontologies/{id}/doctor/acknowledgements/{fingerprint}
The finding counts again. **Permission:** `ontologies:write`

**Response:** 204, also when the finding has no acknowledgement. 404 ontology not found.

---

### Data Agent

Full behaviour: [`docs/specs/DATA_AGENT.md`](specs/DATA_AGENT.md). All routes are under `/api/data-agent`.

#### Access to the ontology (ACC.7)

Asking needs the permission and `use` on the ontology ([Access control](specs/ACCESS-CONTROL.md#9-data-agent)). The level is read on each request. A personal access token has the rights of its user. The order of refusals is: no access, then 409 `ONTOLOGY_NOT_AVAILABLE`, then 429 `TOKEN_BUDGET_EXCEEDED`.

| Request without access to the ontology | Answer |
|---|---|
| `POST /chats`, `GET /ontologies/:id/starter-questions` | 404, as for an unknown id |
| `POST /chats/:id/messages` | 403 `ONTOLOGY_ACCESS_REMOVED` |
| `POST /chats/:chatId/messages/:messageId/stream` | 403 `ONTOLOGY_ACCESS_REMOVED`; the message ends `failed` with `ontology_access_removed` |
| `POST /preferences` for that ontology, `PATCH /preferences/:id` of one of its preferences | 404 |

The owner of a chat still reads, exports, renames, rates and deletes it. `GET /chats/:id` and each item of `GET /chats` answer `ontologyAccess`: `ok`, `none` (no access) or `off` (switched off for the Data Agent, or being deleted). An answer already being written finishes. A public link to the chat no longer opens, and none can be made, but it can be revoked. The id of the semantic model is not in the metadata of `GET /chats/:id` or of the stream events. In a [diagnostics bundle](#diagnostics-downloads-diag3) of your own chat it is left out without access to that model.

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/chats` | `data_agent:write` | Create a chat for a ready ontology |
| GET | `/chats` | `data_agent:read` | Own chats, paginated |
| GET | `/chats/:id` | `data_agent:read` | Chat with `ontology` (`name`, `status`, `dataAgentEnabled`), `ontologyAccess` (`ok`, `none` or `off`) and `messages`; assistant messages carry `feedback` (not in benchmark chats). `model`, `modelNotice` and `metadata.answerModel`: [the model of a question](#the-model-of-a-question-1393) |
| PATCH | `/chats/:id` | `data_agent:write` | Rename |
| DELETE | `/chats/:id` | `data_agent:delete` | 204 |
| POST | `/chats/:id/messages` | `data_agent:write` | Creates the user message and a pending assistant message. Body `{ content, mode?, modelId? }`: `mode` is `standard` (default) or `deep_research` (DA4.15); `modelId`: [the model of a question](#the-model-of-a-question-1393), 403 `MODEL_NOT_AVAILABLE` |
| POST | `/chats/:chatId/messages/:messageId/stream` | `data_agent:write` | Runs the agent and streams SSE events (below); a `deep_research` message runs the research graph. 409 `ANSWER_IN_PROGRESS` when the message is claimed or has ended |
| POST | `/chats/:chatId/messages/:messageId/stop` | `data_agent:write` | Chat owner: stop an answer that is being written; it ends `cancelled` (below) |
| POST | `/chats/:chatId/messages/:messageId/answer-now` | `data_agent:write` | Chat owner: stop a running Deep research answer and write the report from what it found (below) |
| GET | `/features` | `data_agent:read` | Which Data Agent features are on (below) |
| GET | `/chats/:chatId/messages/:messageId/traces` | `data_agent:read` | LLM traces of one answer, ordered by call index |
| GET | `/chats/:chatId/messages/:messageId/diagnostics` | `data_agent:read` | Chat owner: download the diagnostics of one answer (below) |
| GET | `/chats/:chatId/diagnostics` | `data_agent:read` | Chat owner: download the diagnostics of the whole chat (below) |
| PUT | `/chats/:chatId/messages/:messageId/feedback` | `data_agent:write` | Chat owner: rate an answer (below) |
| DELETE | `/chats/:chatId/messages/:messageId/feedback` | `data_agent:write` | Chat owner: remove the rating (204) |
| POST / GET / DELETE | `/chats/:id/share` | `data_agent:share` / read / write | Public share link (below) |
| GET | `/share/:shareToken` | Public | Shared chat, sanitized |
| GET | `/ontologies/:id/starter-questions` | `data_agent:read` | At most 6 starter questions built in code (below); 409 `ONTOLOGY_NOT_AVAILABLE` when switched off |
| GET, POST | `/preferences` | read / write | List, create or update a preference |
| PATCH, DELETE | `/preferences/:id` | write | Update, delete (204) |
| DELETE | `/preferences` | write | Clear all (204) |
| POST | `/api/data-agent/mcp` | MCP access token | Tools for hosted AI clients, see `docs/specs/MCP.md` |

#### GET /data-agent/chats
The caller's own chats, paginated. Benchmark trial chats (`benchmark_id` set) and other users' chats never appear, in the items or in `total`.

**Query Parameters:** `page` (default 1), `pageSize` (default 20, at most 100), `search` (chat name, case-insensitive contains), `ontologyId`, `sortBy` (`createdAt`, `updatedAt`, `name`; default `updatedAt`), `sortOrder` (`asc`, `desc`; default `desc`), `mode` (`deep_research`: only chats whose last assistant message is a Deep research run, that is whose metadata carries `mode: "deep_research"`, running or ended; HOME.10, the Chats page's "Deep research" filter). **The search text is never logged**: request URLs of this endpoint are logged and traced with `search=[redacted]`.

**Response:** `{ items, total, page, pageSize, totalPages }`. Each item is the chat (`id`, `name`, `ontologyId`, `ownerId`, `llmProvider`, `webSearchEnabled`, `createdAt`, `updatedAt`), its `ontology` (`name`, `status`, `dataAgentEnabled`), `ontologyAccess` (as in `GET /chats/:id`) and `lastAnswer`:

```json
{
  "id": "c0ffee00-0000-4000-8000-000000000001",
  "name": "Revenue by region",
  "ontology": { "name": "Sales", "status": "ready", "dataAgentEnabled": true },
  "ontologyAccess": "ok",
  "updatedAt": "2026-12-21T10:00:00.000Z",
  "lastAnswer": { "status": "answered", "mode": "standard", "verified": true, "caveatCount": 0 }
}
```

`lastAnswer` (HOME.8) is the outcome of the chat's last assistant message, or `null` for a chat with no answer yet. It has the same shape and rules as `recentChats[].lastAnswer` of [`GET /home/summary`](#get-homesummary) (`status`: `running`, `answered`, `cannot_answer`, `clarification`, `failed`, `stopped`; `mode`: `standard` or `deep_research`; `verified`; `caveatCount`). It is derived from the message's status and metadata only; neither the message text nor its metadata is returned. The last answers of the whole page are read in the same query as the chats (no query per chat).

#### The model of a question (#1393)

Rules and order: [`docs/specs/LLM-PROVIDERS.md`](specs/LLM-PROVIDERS.md#which-model-a-question-runs-on-1393).

- **`POST /data-agent/chats/:id/messages`** takes `modelId` (UUID), one of [`GET /llm/models`](#llm-models). Without it the question runs on the model of the chat's last question, else your `defaultModelId`, else the platform's default. **403** `MODEL_NOT_AVAILABLE` when you cannot use the model, or it does not exist (the answer is the same); nothing is stored. The checks run in this order: chat (404), ontology access (403 `ONTOLOGY_ACCESS_REMOVED`), ontology switched off (409), model (403).
- **`GET /data-agent/chats/:id`** has `model` (`{ id, name }`, or `null` when no registered model would answer): what the next question runs on when it names none. With `modelNotice` (`{ "code": "model_unavailable", "from": "...", "to": "..." }`, display names) when the model it would have been is no longer there for you. Reading it changes nothing.
- **Assistant messages** have `metadata.answerModel` (`{ id, name, provider }`, the display names of then; absent on older answers), and `metadata.modelNotice` when that answer ran on another model than the one lost, also one lost between the question and the start of its answer. A lost default of yours is reported by one question; later ones skip it without a notice, and it counts again when the model is back.
- **Assistant messages** have `metadata.webSearch` (`{ "code": "web_search_unsupported" | "web_search_refused" }`) only when web search was on for the chat and the answer had none: the provider of the model has no web search, or refused it. The same is said in `metadata.caveats` ([Web search](specs/DATA_AGENT.md#web-search)).
- The stream route takes no model. `POST /data-agent/chats` and `PATCH /data-agent/chats/:id` accept `llmProvider` for one release and ignore it; chats from before still return it.

#### Activity events and the model call time limit (DA5.1)

Specified in [`docs/specs/DATA_AGENT.md`](specs/DATA_AGENT.md) section 11.

- **Stream.** The stream sends `activity` events: `{ "type": "activity", "phase": "router", "kind": "llm_field", "detail": { "callIndex": 0, "field": "route", "summary": "simple" }, "atMs": 812 }`, with `subQuestionId` inside a Deep research sub-question. Kinds: `context_read`, `datasets_found`, `joins_resolved`, `examples_matched`, `llm_sent`, `llm_first_token`, `llm_thinking`, `llm_field`, `llm_slow`, `llm_retry`, `llm_timeout`, and in Deep research `concept_lookup`, `data_located`, `combine_started`, `corroboration_checked`. `detail` holds names, counts, enum values and timings, never SQL text or a value. Off with `dataAgent.activity.enabled: false`.
- **Time limit.** When a model call's last attempt is stopped, the stream sends `activity` `llm_timeout` with `detail` `{ callIndex, limitMs, kind }`, then `message_error` `{ "code": "llm_timeout", "phase": "router", "message": "The model did not reply within 120 s while understanding the question. No answer was produced. Please try again." }`; the message is stored `failed` with `metadata.error` and `metadata.reason` `llm_timeout`, `failedPhase` and `limitSeconds`. `kind` is `idle` (nothing arrived for `dataAgent.llm.callTimeoutSeconds`), `total` (the attempt took `callMaxSeconds`) or `degenerate` (`degenerateOutputChars` blank characters in a row; `limitMs` is 0 and there is no `limitSeconds`); the message says which.
- **Retries.** `llm_retry` has `reason`: `timeout`, `total_timeout`, `degenerate_output`, `output_limit` (a structured reply cut at the output limit), `error` or `invalid_output` (a reply that did not match its schema).
- **Stored.** `metadata.activity` (at most 200 events) on a finished message, and on one that is still `generating` (written when the phase changes, at most once a second, #817), for the owner only: not on benchmark trials, not in `GET /data-agent/share/:shareToken`, not in the MCP `ask_question` result.

#### Deep research (DA4.15)

Specified in [`docs/specs/DATA_AGENT_RESEARCH.md`](specs/DATA_AGENT_RESEARCH.md) (section 2, "Research graph as built"; events in section 5).

- **Send.** `POST /data-agent/chats/:id/messages` with `{ "content": "...", "mode": "deep_research" }`. The pending message stores `metadata.mode`; the stream route reads it.
- **Stream.** The research run adds the events `research_brief`, `sub_question_start`, `sub_question_complete`, `finding`, `research_stopped` and `report`, and the phases `research_scope`, `research_investigate` (the investigation loop: tool events and `activity` kinds `retrieve_done`, `probe_done`, `submit_checked`), `research_reflect`, `research_combine`, `research_corroborate`, `research_report` (and the trace phase `research_outside_context`). Events of a sub-question's own run carry `subQuestionId`. `llm_call_end.responsePreview` of `research_report` holds slot ids, not answer text. `message_complete.metadata` carries `mode: "deep_research"`, `research` (`brief`, `located`, `report`, `reflections`, `limits`, `corroboration`, `droppedSubQuestions`, `scopeOutcome`, `budget`, when one applies `scope` (`toolsUnavailable`: the concept tools could not run; `clarificationResolved`: `option`, `ordinal`, `proceed` or `repeated`, a clarification settled without asking again, #961), and with `research.investigation.mode` `tools` `subQuestions[]`: `{ subQuestionId, investigation: { mode, toolCalls, retrieves, probes, submits, rejected: [{ code }], fallback?, crossSource? } }`), `evidence` (the primary finding's), `caveats`, `executedQueries`, `turnSummary` and, on a refusal, `cannotAnswer`. A clarification (`status: "clarification_needed"`) lists `clarificationQuestions[].options` (`{ label, interpretation }`). A reply that names one of them (its text, position or label, or a reply such as "Use your assumptions.", which takes the first) starts the run without asking again ([`docs/specs/DATA_AGENT_RESEARCH.md`](specs/DATA_AGENT_RESEARCH.md), section 2, "A reply to a clarification").
- **`POST /data-agent/chats/:chatId/messages/:messageId/answer-now`.** 202 `{ "messageId": "...", "status": "stopping" }` (also while it is already stopping); 404 for a chat of another user; 409 `{ code: "RESEARCH_NOT_RUNNING" }` for a Standard message, one no stream has claimed yet, a finished one, a benchmark trial, or an ontology without a semantic model (no research runs there). It works on any API process: the request is stored; the process that received it stops its own run at once, another one that writes the answer sees it within about 2 seconds. The run goes on to corroborate and write the report (`research_stopped`, `cap: "user"`); a request that comes before the research began is kept, and the run goes to its report at once. When both a stop and "Answer now" were asked, the stop wins. Audited `data_agent.answer_now` (ids and outcome).
- **`GET /data-agent/features`** (`data_agent:read`): `{ "webSearch": { "enabled": false }, "suggestions": { "enabled": true }, "diagnostics": { "enabled": true }, "feedback": { "enabled": true }, "usage": { "enabled": true }, "publicLinks": { "enabled": true } }`. A Contributor needs no `system_settings:read` for it. Deep research has no switch, so it is not listed. `diagnostics.enabled` is `dataAgent.diagnostics.enabled`: whether Answers for administrators and the diagnostics downloads are on. `feedback.enabled` is `dataAgent.feedback.enabled`: whether the chat offers feedback. Both are edited at Administration > Answers > Settings. `usage.enabled` is true when `dataAgent.usage.enabled` and `dataAgent.diagnostics.enabled` are both on: whether [question usage](specs/QUESTION-USAGE.md) is shown. `publicLinks.enabled` is about the caller: whether they can make a public link now, with `data_agent:share` and `access.publicChatLinks.enabled` on.
- **Share view.** A shared research message keeps `mode` and `research.brief` (interpretation, concepts, sub-question texts, `noData`) and `research.report` (answer, findings without ids, unanswered, assumptions, `stoppedBy`), with the evidence stripped as for a Standard message.

#### GET /data-agent/chats/:chatId/messages/:messageId/traces
Returns the stored LLM calls of one assistant message as a JSON array, ordered by `callIndex`. Only the chat's owner can read them (404 otherwise). Each trace has `phase`, `callIndex`, `stepId`, `purpose`, `provider`, `model`, `temperature`, `reasoningEffort` (the effort sent for the call, or null), `structuredOutput`, `promptMessages`, `responseContent`, `toolCalls`, `promptTokens`, `completionTokens`, `totalTokens`, `startedAt`, `completedAt`, `durationMs`, `timeToFirstTokenMs` (set for streamed calls), `error` and `reasoningSummary` (DA5.1: the provider's reasoning summary, only with `dataAgent.activity.reasoningSummary.enabled`, else null). A streaming fallback or a call that took more than one request is noted at the end of `purpose` (`[stream_fallback=not_streamed attempts=2]`). Prompts contain what the model was shown, which includes value-index values and schema text, so treat the response as sensitive.

After `dataAgent.diagnostics.retentionDays` (default 90; `0` keeps everything) the traces of a message are deleted, and this route returns an empty list. The message's metadata then carries `diagnostics.tracesPurgedAt` and `diagnostics.tracesRetentionDays`, and no `activity`. See [`docs/specs/DATA_AGENT.md`](specs/DATA_AGENT.md) section 17, "Retention". An answer whose [review](#answer-reviews-diag23) keeps its traces is exempt.

#### Diagnostics downloads (DIAG.3)
The owner of a chat downloads what a run used and what happened, as one bundle per answer. The bundle is described in [`docs/specs/DATA_AGENT.md`](specs/DATA_AGENT.md) section 17.

A bundle has a `review` section, null when the answer has no [review](#answer-reviews-diag23): `rootCause`, `expectedOutcome`, `expectedDatasets`, `expectedConcepts`, `correctedSql`, `note`, `tracesKept`, `reviewedAt` (the last update). It names no person. At level `shareable` the SQL's literals are replaced and the note is omitted.

At both levels a bundle also says why grounding chose what it did, in `grounding.decisions` (Deep research: `research.subQuestions[].decisions`): the pack datasets with their reasons, the datasets left out, and the matched concepts and metrics, as names, scores and codes only. `header.context.versions` names the semantic model and ontology versions the answer read (`semanticModelId`, `semanticModelVersion`, `ontologySourceModelHash`, `ontologyOutOfDate`, `businessLayerVersion`, `graphVersion`). Of an older message, `decisions` is null and `header.context` has no `versions` key. How to read them: [`docs/specs/DATA_AGENT.md`](specs/DATA_AGENT.md#grounding-decisions-543).

| Route | Returns | `format` |
|---|---|---|
| `GET /data-agent/chats/:chatId/messages/:messageId/diagnostics` | the bundle of one assistant message | `json` (default), `md` |
| `GET /data-agent/chats/:chatId/diagnostics` | the bundles of every assistant message of the chat that is not still `generating`, oldest first | `json` (default), `jsonl`, `md` |

A bundle also describes its errors: `errorInfo` (`category`, `engineCode`, `identifiers`) next to each error (`outcome.errorInfo`, `escalationErrorInfo`, `routingViolationsErrorInfo`, `cannotAnswer.detailErrorInfo`; `steps[].errorInfo`, `steps[].firstErrorInfo`, `steps[].reconcile.errorInfo`; `queries[].errorInfo`; `llmCalls[].errorInfo`) and a top-level `sqlErrors[]`. At level `shareable`, `llmCalls[].structure` describes a removed prompt or reply. Error categories are derived at download time, so older messages have them; `sqlErrors` and `firstErrorInfo` are filled only for answers given after #544 shipped. See [`docs/specs/DATA_AGENT.md`](specs/DATA_AGENT.md#error-categories-and-call-structure-544).

**Permission:** `data_agent:read`, and the chat must be the caller's own. A personal access token works.

**Query Parameters:** `format` (above) and `level`: `shareable` (default) or `full`. `shareable` is redacted: SQL literals and data values are removed, and text written from result rows (the answer among them) is replaced by a marker. Error texts are removed too; `errorInfo` and `structure` (above) stay. It does not prove that no value is left. `full` is the stored record unchanged and can hold data values: treat it as sensitive.

The bundle of a Deep research answer has `research.clarificationResolved` (`option`, `ordinal`, `proceed` or `repeated`; null when no clarification was settled this way, absent on older bundles). It also has `research.periodDropped` (true when code removed a period the model added to a question that names none, #962) and `research.periodSource` (`none` or `data`; null when the question states its period). Both are absent on older bundles.

A bundle never holds the query of a dataset built from a query, at either level: the `source` of such a dataset is null (#674). `dataset_query_refused` is a known reason code.

**Response (200):** the file itself, not the `{ data }` envelope.

| `format` | `Content-Type` | Body |
|---|---|---|
| `json` | `application/json; charset=utf-8` | one bundle; on the chat route an array of bundles |
| `jsonl` | `application/x-ndjson; charset=utf-8` | one bundle per line |
| `md` | `text/markdown; charset=utf-8` | Markdown; on the chat route the bundles are separated by a `---` rule |

Headers: `Content-Disposition: attachment; filename="..."` and `Cache-Control: no-store`. File names hold ids, the level and the extension only: `diagnostics-<messageId>-<level>.<format>` and `diagnostics-chat-<chatId>-<level>.<format>`. A chat with no assistant message to include gives 200 with no bundles.

**Error Cases:**
- **400** unknown `format` or `level` (`jsonl` on the message route included), or an id that is not a UUID.
- **401** not signed in; **403** without `data_agent:read`.
- **404** `dataAgent.diagnostics.enabled` is off; the chat is unknown, not the caller's, or a benchmark trial chat; on the message route, a message that is not an assistant message of the chat.
- **429** `TOO_MANY_REQUESTS` with `Retry-After` (seconds).

**Rate limit:** 20 downloads per user per minute, counted across both routes (counted over all API processes). A request that ends in 404 for a chat or message counts; one refused with 400, or while the switch is off, does not.

**Audit:** each download writes `data_agent.diagnostics_exported` with `chatId`, `messageId` (message route), `level`, `format`, `messageCount` and `scope` (`message` or `chat`). Never a question, SQL, a prompt, a value or a bundle. A failed audit write does not fail the download.

No MCP tool and no share link returns diagnostics.

#### Administrator diagnostics (DIAG.4)
The diagnostics of every user's answers on one ontology, to study and improve the agent. The bundle is the same as in [Diagnostics downloads](#diagnostics-downloads-diag3).

| Route | Returns | `format` |
|---|---|---|
| `GET /ontologies/:id/diagnostics` | a page of answer summaries, newest first, with no free text | JSON envelope |
| `GET /ontologies/:id/diagnostics/export` | the bundles of the matching answers, newest first, streamed | `jsonl` (default), `md` |
| `GET /ontologies/:id/diagnostics/:messageId` | the bundle of one assistant message, whoever owns the chat | `json` (default), `md` |

**Permission:** `data_agent:diagnostics` (Admin only). A web session or a personal access token works. `data_agent:read` is not enough, and this permission does not open the owner-only traces route.

Benchmark trial chats are excluded from all three. The list and the export also leave out answers that are still `generating`.

**Filters** (list and export). All are optional and combine with AND. An empty value (`?outcome=`) counts as not given.

| Parameter | Values |
|---|---|
| `from` | ISO 8601 date and time with a time zone (`Z` or an offset). Answers created at or after it (inclusive) |
| `to` | the same form. Answers created before it (exclusive). Must be after `from` |
| `outcome` | `answer`, `clarification`, `cannot_answer`, `error`, `stopped` |
| `mode` | `standard`, `deep_research` |
| `rating` | `up`, `down`, `none` (no feedback). An answer with any `down` feedback is `down`; else any `up` makes it `up` |
| `signal` | one signal code: `repair_used`, `fallback_taken`, `stream_fallback`, `llm_retry`, `llm_timeout`, `degenerate_output`, `slow_call`, `result_truncated`, `guard_fired`, `check_inconclusive`, `clarification_asked`, `cannot_answer`, `budget_exhausted`, `submit_rejected` |
| `userId` | UUID of the chat's owner |

**Other parameters:**

| Route | Parameter | Default | Rule |
|---|---|---|---|
| list | `page` | 1 | 1 or more |
| list | `pageSize` | 50 | 1 to 100 |
| export | `format` | `jsonl` | `jsonl`, `md` |
| export, one answer | `level` | `shareable` | `shareable`, `full` |
| one answer | `format` | `json` | `json`, `md` |

`level` means what it means for the owner: `shareable` is redacted, `full` is the stored record unchanged and can hold data values. An administrator sees other users' questions and SQL at both levels (SQL literals are removed at `shareable`).

**List response (200):** `{ "data": { "items", "total", "page", "pageSize", "totalPages" }, "meta": { "timestamp" } }`. It holds no question, SQL, prompt, answer or comment. It is not audited.

| Item field | Meaning |
|---|---|
| `messageId`, `chatId`, `userId` | ids; `userId` is the chat's owner |
| `createdAt` | when the answer was created |
| `mode` | `standard` or `deep_research` |
| `outcome` | `answer`, `clarification`, `cannot_answer`, `error`, `stopped` |
| `status` | the stored message status |
| `tier` | routing tier, or null |
| `durationMs` | or null |
| `llmCalls` | the stored count, else the number of trace rows left, else null |
| `costUsd` | only for Deep research answers whose budget recorded a known cost, else null |
| `rating` | `up`, `down` or null |
| `reviewRequested` | true when any feedback asked for a review |
| `signals` | distinct signal codes |

**Export response (200):** the file itself, not the `{ data }` envelope. `jsonl` is `application/x-ndjson; charset=utf-8`, one bundle per line. `md` is `text/markdown; charset=utf-8`, bundles separated by a `---` rule. File name: `diagnostics-ontology-<ontologyId>-<level>.<format>`. No match gives 200 with an empty body.

| Header | Value |
|---|---|
| `Content-Disposition` | `attachment; filename="..."` |
| `Cache-Control` | `no-store` |
| `X-Diagnostics-Count` | answers selected for the file, at most 500 |
| `X-Diagnostics-Total` | answers that match the filters |
| `X-Diagnostics-Truncated` | `true` when more than 500 match (the newest 500 are exported), else `false` |

To get the rest of a truncated export, narrow `from` and `to`.

The bundles are built while the file is sent. An answer deleted in the meantime is left out, so the file can hold fewer bundles than `X-Diagnostics-Count`. If building fails part way, the status and headers are already sent and the download ends short. Compare the number of bundles with `X-Diagnostics-Count` to check the file is complete.

**One answer (200):** the file itself, named `diagnostics-<messageId>-<level>.<format>`, with `Content-Disposition` and `Cache-Control: no-store`.

**Order of answers.** The first check that fails decides:
1. **401** not signed in.
2. **403** without `data_agent:diagnostics`.
3. **404** `dataAgent.diagnostics.enabled` is off.
4. **400** a parameter or id is not valid.
5. **429** `TOO_MANY_REQUESTS` with `Retry-After` (export and one answer).
6. **404** the ontology is unknown; on the one-answer route, also a message that is not an assistant message of a chat of this ontology, or one in a benchmark trial chat.

**Rate limits:** 10 exports per user per minute, and 20 single-answer downloads per user per minute. The export count is shared with the two [Answers downloads](#download); otherwise the two are counted apart from each other and from the owner routes (counted over all API processes). The list has no limit. A request refused with 400, or while the switch is off, does not count.

**Audit:** neither entry holds a question, SQL, a prompt, a value or a bundle. A failed audit write does not fail the download.

| Action | Written for | Meta |
|---|---|---|
| `data_agent.diagnostics_exported` | each export, before the first bundle is built | `scope: "ontology"`, `ontologyId`, `level`, `format`, `count`, `truncated`, `filters` (every filter key; times in ISO form; null when not used) |
| `data_agent.diagnostics_viewed` | each single-answer download | `ontologyId`, `messageId`, `chatId`, `level`, `format` |

#### Answers (ANS.2)
What people asked on one ontology, how it was answered and rated, and which answers are verified (tag **Answers**; design: [`specs/ANSWERS.md`](specs/ANSWERS.md)). Unlike the diagnostics list above, these routes return the question text and names. A web session or a personal access token works. Benchmark trial chats and answers still `generating` are never listed, counted or returned. No model call, no cost in money. No MCP tool, share view or public route reaches them. The two download routes are described in [Download](#download).

| Route | Permission | Per user per minute | Audit |
|---|---|---|---|
| `GET /ontologies/:id/answers` | `data_agent:diagnostics` | 120 | `data_agent.answers_listed` |
| `GET /ontologies/:id/answers/summary?from=&to=` | `data_agent:diagnostics` | 120 (counted apart from the list) | not audited |
| `GET /ontologies/:id/answers/:messageId` | `data_agent:diagnostics`, or `ontologies:write` for an answer with feedback or a review | 20 | `data_agent.answer_viewed` |
| `GET /ontologies/:id/answers/export` | `data_agent:diagnostics` | 10, [shared](#download) | `data_agent.answers_exported` |
| `GET /data-agent/answers/export` | `data_agent:diagnostics` | 10, the same count | `data_agent.answers_exported` |
| `GET /ontologies/:id/answers/insights?from=&to=&allTime=&timeZone=` | `data_agent:diagnostics` | 30 (counted apart) | not audited |

Over a limit: 429 `TOO_MANY_REQUESTS` with `Retry-After` (counted over all API processes). An id that is not a UUID, or a parameter that is not valid, is 400. An unknown ontology is 404. The list and the summary answer 404 while `dataAgent.diagnostics.enabled` is off (401 and 403 come first); for one answer see its access table below.

##### History window

Answers goes back `dataAgent.diagnostics.retentionDays` days (default 90; `0`: no limit). It hides older answers from the routes here (list, summary, one answer, Insights and both spreadsheet downloads) and deletes nothing.

- An answer whose [review](#answer-reviews-diag23) has `keepTraces` is shown however old it is, but only inside the period asked for (`from`, `to`).
- **List:** `historyFrom` is the cutoff when it cuts the period (no `from`, or an earlier one), else null. The **summary** and the **downloads** leave out the same answers.
- **One answer:** an older answer that nobody keeps is 404 `ANSWER_OUTSIDE_HISTORY`, for administrators and reviewers, and is left out of `conversation`.
- **Insights:** `period.from` is moved to the cutoff when it was earlier. A period that ends before the cutoff becomes empty (`period.from` equals `period.to`). Kept older answers in the period asked for are counted. `weekly` lists every week from `period.from` and, before it, only the weeks with kept rated answers. Without `from`, the period asked for is the 30 days before `to`.

The [administrator diagnostics](#administrator-diagnostics-diag4), [answer feedback](#answer-feedback-review-queue-da418) and [answer review](#answer-reviews-diag23) routes have no window, so the review queue can list an answer that these routes no longer open.

##### List

`GET /ontologies/:id/answers` returns `{ items, total, page, pageSize, totalPages, historyFrom }`, newest first. `historyFrom` is an ISO 8601 time or null (see [History window](#history-window)). `page` is 1 or more (default 1); `pageSize` 1 to 100 (default 50).

Filters, all optional and combined with AND: `from`, `to`, `outcome`, `mode`, `rating`, `signal` and `userId` as in [the diagnostics list](#administrator-diagnostics-diag4), plus:

| Parameter | Values |
|---|---|
| `verified` | `yes`: `verified` of the item is not null. `no`: the outcome is `answer` and `verified` is null. An item of another outcome (`clarification`, `cannot_answer`, `error`, `stopped`) with `verified` null matches neither |
| `savable` | `yes`: the answer can be saved as a verified query: its status is `complete`, it is not a Deep research report, its verification did not fail, it read one connection and it ran a query. `no`: the outcome is `answer` and it cannot be saved. It is the rule of `canSaveVerified` of [one answer](#one-answer); an item of another outcome never matches `no` |
| `model` | the `modelName` or the `model` of the answer, matched exactly (not the other models in `models`). At most 200 characters. Audited as `display_name` when it has a space or another character that names at a provider do not have |

There is no free-text search.

| Item field | Meaning |
|---|---|
| `messageId`, `chatId`, `userId` | ids; `userId` is the chat's owner |
| `userName` | the owner's display name, never an email; null when there is none |
| `createdAt` | when the answer was created |
| `question` | the last user message of the chat at or before the answer; null when there is none. When that message replied to a clarification (`metadata.resolvedQuestion.isReply`), the question it completes, then `Clarification: <reply>` per round, as the chat prefills it. A reply that carries its question already is not changed |
| `followUp` | that message is not the first user message of its chat, so it is true for the answer to a clarification reply |
| `mode`, `outcome`, `status`, `tier` | as in the diagnostics list |
| `durationMs`, `llmCalls` | the stored duration and model call count; null when not recorded |
| `tokens` | `{ prompt, completion, total }`; null when none was recorded (absent, or a total of 0) |
| `provider`, `model` | from the run record of the answer; `model` is the name at the provider of the run's default model; null when not recorded |
| `modelName` | the display name, at that time, of the model that answered (#1393); null when not recorded |
| `models` | every model of the run, sorted; `[]` when none was recorded |
| `rating` | `down` when any feedback is down, else `up` when any is up, else null |
| `reason` | the reason code of the newest `down` feedback, or null |
| `reviewRequested`, `reviewOpen` | any feedback asked for a review; any feedback has review status `open` |
| `verified` | `saved`: an **active** verified query was saved from this answer (a disabled one does not count); else `matched`: the answer used a verified query; else null |
| `verifiedQueryId` | the id of that verified query, or null |
| `signals` | distinct signal codes |

Audit meta: `ontologyId`, `filters` (every filter key, times in ISO form, null when not used), `page`, `pageSize`, `count` and `total`.

##### Summary

`GET /ontologies/:id/answers/summary` takes `from` (inclusive) and `to` (exclusive) only. It returns counts of **answers**, not of ratings:

| Field | Counts |
|---|---|
| `answers` | every finished answer of the period |
| `rated` | `helpful` plus `notRight` |
| `helpful` | answers whose rating is `up` |
| `notRight` | answers whose rating is `down` |
| `openReviews` | answers with any feedback whose review status is `open` |
| `cannotAnswer` | answers with outcome `cannot_answer` |
| `toVerify` | outcome `answer`, rating `up`, `verified` null, and savable as a verified query: what the list returns for `outcome=answer&rating=up&verified=no&savable=yes`. A helpful Deep research report is not counted |

##### One answer

`GET /ontologies/:id/answers/:messageId`. It first needs `edit` on the ontology (404 without access, 403 `ACCESS_LEVEL_REQUIRED` with `use`). Then, who gets it:

| Caller | Answers on | Answers off (`dataAgent.diagnostics.enabled`) |
|---|---|---|
| `data_agent:diagnostics` and `ontologies:write` (Admin) | any answer, whole conversation | as a reviewer: an answer with feedback or a review; else 404 |
| `data_agent:diagnostics` only | any answer, whole conversation | 404 |
| `ontologies:write` only (reviewer) | an answer with feedback or a review; else 403. `conversation` holds only such answers | the same |
| neither | 403 | 403 |

404 for an unknown message, a message that is not an assistant message of a chat of this ontology, a benchmark trial chat or an answer still `generating` (these come before the feedback check). Then, for a caller who may read the answer, 404 `ANSWER_OUTSIDE_HISTORY` when it is older than the [history window](#history-window) and not kept. The order is: access to the ontology, permissions, switch, ontology, message, reviewer access, window.

| Field | Meaning |
|---|---|
| `fullAccess` | whether you read it with administrator access: `data_agent:diagnostics`, while Answers is on. False for a reviewer, and for an administrator while Answers is off: `conversation` then holds only answers with feedback or a review |
| `summary` | the item of the list, the same for every caller |
| `question` | the same as `summary.question` |
| `message` | `{ id, chatId, role, content, metadata, status, createdAt }`, as `GET /data-agent/chats/:id` returns a message. Without `fullAccess`, `metadata` has no `diagnostics` and no `activity`, unless the chat is your own |
| `feedback` | newest change first: `{ userId, userName, rating, reason, comment, reviewRequested, reviewStatus, createdAt }` |
| `review` | the [answer review](#answer-reviews-diag23), or null |
| `conversation` | finished answers of the chat, oldest first: `{ messageId, question, outcome, rating, current }`, without those outside the [history window](#history-window) |
| `verifiedQuery` | the verified query saved from this answer, or null: `{ id, status, createdAt, createdByUserId, createdByUserName }`. With several, the newest active one, else the newest. `status` can be `disabled`: the answer then does not count as `saved` |
| `canSaveVerified` | `{ allowed, reason, sql }`. `reason` is `already_verified`, `not_finished`, `verification_failed`, `cross_connection` or `no_sql` when not allowed, else null. `already_verified` comes first: an active verified query was saved from this answer (`verifiedQuery` with status `active`), and a second save is 409 `ANSWER_ALREADY_VERIFIED`. A disabled one does not count, nor does an answer that only used a verified query. It does not say whether you may save one (`ontologies:write`), and `POST /ontologies/:id/verified-queries` checks the SQL again |

`userName` and `createdByUserName` are display names, never an email, or null. The audit meta is `ontologyId`, `chatId` and `messageId`. No route here writes a question, comment, SQL or value to a log or an audit row.

##### Download

The answers as a spreadsheet (ANS.3).

| Route | Holds | Query | File name |
|---|---|---|---|
| `GET /ontologies/:id/answers/export` | the answers on one ontology that match the filters | `format` and the [list](#list) filters; no `page` or `pageSize` | `answers-ontology-<ontologyId>.<format>` |
| `GET /data-agent/answers/export` | the answers of every ontology; an ontology that is being deleted is left out | `format`, `from`, `to` only | `answers-all.<format>` |

**Permission:** `data_agent:diagnostics`. A web session or a personal access token works.

`format` is `xlsx` (default) or `csv`. The file holds one row per answer, newest first, at most 10,000. Benchmark trial chats and answers still `generating` are left out.

**Response (200):** the file itself, not the `{ data }` envelope.

| Header | Value |
|---|---|
| `Content-Type` | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, or `text/csv; charset=utf-8` |
| `Content-Disposition` | `attachment; filename="..."` |
| `Cache-Control` | `no-store` |
| `X-Answers-Count` | answers in the file |
| `X-Answers-Total` | answers that match the filters |
| `X-Answers-Truncated` | `true` when more than 10,000 match (the newest 10,000 are in the file), else `false` |

To get the rest of a truncated file, narrow `from` and `to`. The ids are selected once, so an answer that arrives during the download is not added; one deleted meanwhile is left out, also from `X-Answers-Count`.

**Columns**, in this order:

| Column | Value |
|---|---|
| `asked_at` | when the answer was created, ISO 8601 UTC |
| `asked_by` | the display name of the chat's owner, else the user id; never an email |
| `question`, `follow_up`, `mode`, `outcome` | as in the list; `follow_up` is true or false |
| `rating`, `reason`, `review_requested`, `verified` | as in the list |
| `provider`, `modelName`, `model` | as in the list |
| `tokens_prompt`, `tokens_completion`, `tokens_total` | `tokens` of the list |
| `duration_seconds` | `durationMs` divided by 1000 |
| `model_calls` | `llmCalls` of the list |
| `signals` | signal codes joined with `; ` |
| `chat_id`, `message_id` | ids |

The file of every ontology adds `ontology_id` and `ontology` (its name) at the end. A value that was not recorded is an empty cell, never 0. There is no comment, SQL, answer text, review note or cost.

**The two formats:**
- `csv` is UTF-8 with a byte order mark and CRLF line ends. A text that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`, so a spreadsheet does not run it as a formula. The same `'` goes before `=`, `+`, `-` or `@` that follows `;`, a tab or a line break inside a text, with only spaces or quotes between: a spreadsheet with another separator can start a cell there. Numbers are not changed.
- `xlsx` has one sheet, `Answers`, with a header row. Text is written as string cells, never as a formula. A text longer than an Excel cell holds (32,767 characters) is cut and ends with a note; the CSV file has the whole text.

**Order of checks:** 401, 403, 404 (`dataAgent.diagnostics.enabled` is off), 400 (`format`, a filter, a time or an id is not valid), 429, then 404 (unknown ontology).

**Rate limit:** 10 downloads per user per minute, **one count** for both routes and [`GET /ontologies/:id/diagnostics/export`](#administrator-diagnostics-diag4) (429 `TOO_MANY_REQUESTS` with `Retry-After`; counted over all API processes). A request refused with 400, or while the switch is off, does not count.

**Audit:** `data_agent.answers_exported` with `scope` (`ontology` or `all`), `ontologyId` (null for every ontology), `filters` (every filter key, null when not used), `format`, `count` and `truncated`. Never a question or a name. A failed audit write does not fail the download.

**Known limits:**
- Building the largest `xlsx` file blocks the API process for about 1 second.
- A file with 10,000 answers from one single chat is slow to build (about 25 seconds).

##### Insights

`GET /ontologies/:id/answers/insights?from=&to=&allTime=&timeZone=` returns counts for the answers of a period (ANS.7). It needs `data_agent:diagnostics`, allows 30 requests per user per minute (429 with `Retry-After`), is not audited, and answers 404 while `dataAgent.diagnostics.enabled` is off. Benchmark trial chats and answers still being written are excluded. It returns no question, SQL, comment or value, and no cost.

**Period.** `from` is inclusive and `to` exclusive, on the time the answer was created. Both are ISO 8601 times with a time zone; a time without a zone, or a `to` that is not after `from`, is 400. The default is the last 30 days. With only `to`, the period is the 30 days before it; with only `from`, it runs until now. A `from` in the future gives an empty period. `period` in the response is the period that was used. Only the newest 50,000 answers of the period are read; `truncated` says there were more.

`allTime=true` counts every answer the [history](specs/ANSWERS.md#history-window) shows, kept ones included, as the list does without a period. The period starts at the oldest answer counted (with `truncated`, the oldest of the newest 50,000) and ends at `to`, else now; without answers it is empty (`from` equals `to`). With `from`, or with a value other than `true` and `false`, it is 400.

**Time zone.** `timeZone` is optional: an IANA id such as `America/Mexico_City`, or `UTC` (the default; an empty value counts as absent). An unknown zone, or an offset such as `+02:00`, is 400. It changes only how `weekly` is grouped, not the period, which `from` and `to` give as instants, and no other figure. The response always has `timeZone`: the value sent, else `UTC`.

**Counting.** `rated`, `helpful` and `notRight` count **answers**, not ratings: any `down` wins. The API returns no rates; the web divides. What was not recorded is left out of medians and means, and a token total of 0 counts as not recorded. `tokensPerAnswer` is a mean.

| Field | Content |
|---|---|
| `period`, `timeZone`, `truncated` | see above |
| `totals` | `answers`, `rated`, `helpful`, `notRight`, `openReviews` (answers with an open review), `toVerify` (outcome `answer`, rated helpful, not verified, savable as a verified query; the same count as in the [summary](#summary)), `verifiedQueries` (active verified queries of the ontology; ignores the period), `medianDurationMs`, `tokensPerAnswer` (both null when nothing was recorded), `tokensTotal` |
| `outcomes` | `answer`, `clarification`, `cannot_answer`, `error`, `stopped` |
| `weekly` | `{ weekStart, helpful, notRight }`: ISO weeks, starting on Monday in `timeZone`; `weekStart` is that Monday as a calendar day of the zone (`YYYY-MM-DD`). Oldest first, by the time of the answer, not of the rating. A week with no rating has zeros. With `truncated`, the weeks start at the oldest answer read; before the start of the history only the weeks with kept rated answers are listed; for a period over 1,040 weeks, only the weeks from the first to the last rated answer are listed |
| `reasons` | `{ reason, count }`: all five reason codes, most first. An answer has the reason of its most recently changed `down` |
| `datasets` | `{ dataset, answers, rated, helpful, verifiedQueries }`: an answer counts under **each** dataset in its evidence, so the rows can add up to more than `totals.answers`. `verifiedQueries` is worked out on the server by tokenising the stored SQL of the active verified queries, which is sent nowhere; null when the semantic model lacks the dataset or cannot be read |
| `models` | `{ provider, model, modelName, answers, rated, helpful, medianDurationMs, tokensPerAnswer }`, by provider and default model. `modelName` is the display name of the [registered model](specs/LLM-PROVIDERS.md); null when these answers recorded none, or more than one (the model was renamed, or two registered models have the same name at the provider). Answers with no recorded model form one row with `provider` and `model` null |
| `cannotAnswer` | `{ topic, kind, questions, people }` for answers with outcome `cannot_answer`. `kind: concept`: a missing concept name (matched without case; names over 80 characters are dropped), one row per name. Else `kind: reason`: `no_join_path`, `no_datasets`, `join_check_failed`, another known code, or `other`, never the stored sentence. `people` is the number of distinct chat owners |

#### Question usage (QU.5)
What people ask on an ontology and what the answers used, from the usage record kept for each answer (tag **Answers**; design: [`specs/QUESTION-USAGE.md`](specs/QUESTION-USAGE.md)). A web session or a personal access token works. Benchmark trial chats are never recorded. No model call, no cost in money. No MCP tool, share view or public route reaches these routes.

| Route | Per user per minute | Audit |
|---|---|---|
| `GET /ontologies/:id/answers/usage/summary?from=&to=` | 30 | not audited |
| `GET /ontologies/:id/answers/usage/patterns?from=&to=&status=&sort=&page=&pageSize=` | 30 | `data_agent.question_groups_listed` |
| `GET /ontologies/:id/answers/usage/elements?kind=&used=&from=&to=&page=&pageSize=` | 30 | not audited |
| `GET /ontologies/:id/answers/usage/export?format=&from=&to=` | 10 | `data_agent.usage_exported` |

All need `data_agent:diagnostics` (Admin only). **Order of checks:** 401, 403, 404 (`dataAgent.diagnostics.enabled` or `dataAgent.usage.enabled` is off), 400 (a value is not valid), 429 `TOO_MANY_REQUESTS` with `Retry-After` (each route has its own count; counted over all API processes), then 404 (unknown ontology).

**Period.** `from` is inclusive and `to` exclusive, on the time of the answer, both ISO 8601 with a time zone. A `to` that is not after `from` is 400. Without `to` it ends now; without `from` it starts 30 days before its end. The [history window](#history-window) does not cut it.

**Summary.** Counts, no rate:

| Field | Content |
|---|---|
| `period` | the period that was counted |
| `answers`, `dataAnswers` | all records; those with outcome `answer` that ran at least one statement |
| `patterns` | `complete`, `partial`, `none` (records with outcome `answer`) and `distinct`, the number of groups |
| `repeated` | `patterns` that occur at least twice, and their `answers` |
| `gaps` | `{ code, answers }`: why an answer has no complete pattern, most first ([codes](specs/QUESTION-USAGE.md#gap-codes)) |
| `nearVerified` | data answers by their closest verified query: `matched`, `high` (score of at least 0.9), `medium` (at least `dataAgent.verifiedQueries.threshold`), `low`, `none` |
| `byTier` | `{ tier, answers, tokensTotal, answersWithTokens, llmCalls, medianDurationMs }`, all records; `tier` is null when none was recorded |
| `periodKinds` | `{ kind, answers }`, all records; `kind` is null when the question could not be read |

**Patterns.** One item per group of answers that computed the same, whatever the wording, the dates or the filter values. `pattern` includes `relationships`, the declared relationships joined through; `label` of a complete pattern over several datasets adds "with <dataset>" for a dataset that no metric, key, date or filter names, and ends with "through <relationship>" only when the model has several between those two datasets ([shape and limits](specs/QUESTION-USAGE.md#shape-v1)). `sqlFingerprints` counts the different queries of the group by their [SQL fingerprint](specs/QUESTION-USAGE.md#the-sql-fingerprint). `status` is `complete` or `partial`; `sort` is `answers` (default), `people` or `tokens` (the total of the group), descending. 50 per page, at most 100.

```json
{
  "data": {
    "items": [
      {
        "patternKey": "5f0c...",
        "pattern": {
          "v": 1,
          "metrics": ["revenue"],
          "adaptedMetrics": [],
          "groupBy": ["customers.region"],
          "filters": [{ "field": "orders.status", "op": "=" }],
          "time": { "field": "orders.order_date", "grain": "month" },
          "datasets": ["customers", "order_items", "orders"],
          "relationships": ["order_items_to_orders", "orders_to_customers"]
        },
        "patternStatus": "complete",
        "gaps": [],
        "label": "revenue by customers.region, per month, filtered by orders.status",
        "answers": 12,
        "people": 4,
        "helpful": 3,
        "notRight": 0,
        "verified": 0,
        "tokensPerAnswer": 18400,
        "medianDurationMs": 21500,
        "sqlFingerprints": 2,
        "firstAskedAt": "2026-12-01T09:12:00.000Z",
        "lastAskedAt": "2026-12-20T16:40:00.000Z",
        "example": { "messageId": "b1f0c7e2-...", "question": "Monthly revenue by region for shipped orders" }
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 50,
    "totalPages": 1
  }
}
```

- `helpful` and `notRight` count answers: any `down` wins. Answers of a deleted chat count as not rated. `people` leaves out deleted users.
- `tokensPerAnswer` (mean) and `medianDurationMs` are over the answers that recorded them, else null.
- `example` is the latest answer of the group that still exists and is inside the history window, or kept by a review; null when there is none. Its `question` is null when the chat has no user message before it.

**Elements.** `kind` is required: `dataset`, `field`, `metric`, `concept` or `relationship`.

- `used=true` (default): `{ name, role?, answers, people, lastUsedAt }`, one per name and role, most answers first. A field is `dataset.field`.
- `used=false`: `{ name }` of the elements of the current model that no answer of the period used, in any role. For fields, the first 2,000 by name; `truncated` is then true and `total` counts the cut list.
- `untracked`: fields of the current model whose use cannot be told (calculated, or a second field on a column), 0 for the other kinds. They are in neither count nor the unused list.
- `modelTotal` and `usedInModel`: the other elements of that kind in the current model, and how many an answer of the period used. Both are null, and `used=false` has no items, when the model cannot be read.

**Export.** `format` is `csv` (default; UTF-8 with a byte order mark, CRLF, text never read as a formula) or `jsonl`. An attachment with `Cache-Control: no-store`, one row per answer, newest first, at most 50,000: when more match, `X-Usage-Truncated` is `true`. The columns are those of the [usage record](specs/QUESTION-USAGE.md#the-usage-record) except `id`, in snake case. `pattern` is JSON text; gap codes are joined with `;` in CSV and a list in JSON lines. No question, SQL, value, name of a person or email.

**Audit.** `data_agent.question_groups_listed`: `ontologyId`, `filters` (`from`, `to`, `status`; null when not used), `sort`, `page`, `pageSize`, `count`, `total`. `data_agent.usage_exported`: `ontologyId`, `format`, `filters` (`from`, `to`), `count`, `truncated`. Never a question, a label or a pattern. A failed audit write does not fail the request.

##### Usage rebuild (QU.4)

Records what the stored answers of an ontology used, for answers from before recording was on or after its rules changed. It runs in the background and calls no AI model. Design: [`specs/QUESTION-USAGE.md`](specs/QUESTION-USAGE.md#rebuild).

| Route | Answer |
|---|---|
| `POST /ontologies/:id/answers/usage/rebuild` | 202 `{ jobId, progress }`, also when there is nothing to do. 5 per user per minute (429 `TOO_MANY_REQUESTS` with `Retry-After`). 409 `USAGE_REBUILD_RUNNING` (`details.jobId`) or `ONTOLOGY_DELETING`; 404 unknown ontology. Audited `data_agent.usage_rebuild_started` (ids only) |
| `GET /ontologies/:id/answers/usage/rebuild/latest` | The latest rebuild of the ontology, whoever started it. 404 `USAGE_REBUILD_NOT_FOUND` |
| `GET /ontologies/:id/answers/usage/rebuild/:jobId` | One rebuild. 404 `USAGE_REBUILD_NOT_FOUND` |
| `POST /ontologies/:id/answers/usage/rebuild/:jobId/cancel` | 202; it stops after the page of 200 answers it is at, and what it wrote stays. 404 `USAGE_REBUILD_NOT_FOUND`, 409 `USAGE_REBUILD_NOT_RUNNING` |

All need `data_agent:diagnostics` (401 and 403 come first) and answer 404 while `dataAgent.usage.enabled` or `dataAgent.diagnostics.enabled` is off. A web session or a personal access token works.

```json
{
  "data": {
    "jobId": "c5d6e7f8-0000-4000-8000-000000000001",
    "progress": {
      "kind": "usage_rebuild",
      "status": "running",
      "percent": 64,
      "stepIndex": 1,
      "stepCount": 1,
      "steps": [{ "key": "read_answers", "state": "running", "done": 800, "total": 1240, "errorCode": null }],
      "startedAt": "2026-12-26T10:00:00.000Z",
      "finishedAt": null,
      "updatedAt": "2026-12-26T10:00:18.000Z",
      "startedBy": { "id": "a3b4c5d6-0000-4000-8000-000000000002", "name": "Lucía Herrera" },
      "errorCode": null,
      "canCancel": true,
      "canRetry": false,
      "counts": { "answersRead": 800, "recordsWritten": 512, "skipped": 288 }
    }
  }
}
```

- `answersRead` is `recordsWritten` plus `skipped`. Skipped: the record is up to date, the answer is older than `dataAgent.usage.retentionDays`, or its record could not be written.
- `status` is `running`, `completed`, `failed` or `cancelled` (also when usage was switched off or the ontology is being deleted). `errorCode`: `rebuild_failed` (no record that was due could be written), `interrupted` (its process stopped) or `internal`.
- A rebuild is deleted 30 days after it ended.

#### Suggested verified queries (QU.6)
Questions worth saving as verified queries, from the same usage records (tag **Answers**; design and rules: [`specs/QUESTION-USAGE.md`](specs/QUESTION-USAGE.md#suggestions)). No model ranks them, and no route here creates or changes a verified query: a person opens the answer and saves it with `POST /ontologies/:id/verified-queries`, after which the suggestion is gone. No MCP tool, share view or public route reaches these routes.

| Route | Permissions | Per user per minute | Audit |
|---|---|---|---|
| `GET /ontologies/:id/answers/suggestions?from=&to=&page=&pageSize=` | `data_agent:diagnostics` | 30 | `data_agent.query_suggestions_listed` |
| `GET /ontologies/:id/answers/suggestions/dismissed?page=&pageSize=` | `data_agent:diagnostics` | 30 | not audited |
| `PUT /ontologies/:id/answers/suggestions/:patternKey/dismissal` | `data_agent:diagnostics` and `ontologies:write` | 30 | `data_agent.query_suggestion_dismissed` |
| `DELETE /ontologies/:id/answers/suggestions/:patternKey/dismissal` | `data_agent:diagnostics` and `ontologies:write` | 30 | `data_agent.query_suggestion_restored` |

The order of checks and the period are those of [Question usage](#question-usage-qu5), except that without `from` the period starts 90 days before its end.

**List.** 20 per page, at most 50. Groups with 2 or more answers first, then those with one; inside each part most helpful answers first, then most people, most answers, and the latest.

```json
{
  "data": {
    "items": [
      {
        "patternKey": "5f0c...",
        "label": "revenue by customers.region, per month, filtered by orders.status",
        "pattern": {
          "v": 1,
          "metrics": ["revenue"],
          "adaptedMetrics": [],
          "groupBy": ["customers.region"],
          "filters": [{ "field": "orders.status", "op": "=" }],
          "time": { "field": "orders.order_date", "grain": "month" },
          "datasets": ["customers", "order_items", "orders"],
          "relationships": ["order_items_to_orders", "orders_to_customers"]
        },
        "answers": 12,
        "people": 4,
        "helpful": 3,
        "notRight": 0,
        "sqlAgreement": { "dominant": 11, "total": 12 },
        "lastAskedAt": "2026-12-20T16:40:00.000Z",
        "answer": { "messageId": "b1f0c7e2-...", "question": "Monthly revenue by region for shipped orders" },
        "reasons": ["asked_often", "rated_helpful", "several_people"]
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 20,
    "totalPages": 1
  }
}
```

- `answer` is the answer to open: the latest helpful one with the most common query that can be saved and found data, else the latest that can and did. An answer found no data when its period and the data do not overlap, or its last statement returned no row or one row of only nulls; one with nothing recorded about this counts as having data. A group with no such answer is not listed. Answers to "latest", "recent" or "current" questions with no unit are tried after the others; "last month" or "this year" is not moved back. It exists, is inside the [history window](#history-window) or kept by a review, and passes the same check as `canSaveVerified`. Its `question` is null when the chat has no user message before it.
- `sqlAgreement`: `total` answers whose query is known, `dominant` of them with the most common query by its [SQL fingerprint](specs/QUESTION-USAGE.md#the-sql-fingerprint): the values of conditions and the names the query's author chose (such as table aliases) do not count, the literals of a calculation do.
- `reasons`: any of `asked_often`, `rated_helpful`, `same_query_every_time`, `several_people`, possibly none.

**Dismissed.** `{ patternKey, label, dismissedBy, dismissedAt }`, latest first, 20 per page, at most 50. `label` is null when no usage record has the key any more. `dismissedBy` is a display name, never an email, or null.

**Dismiss and restore.** 204 with no body, for everyone who uses the ontology. Both also answer 204 when there is nothing to change; a repeated dismissal keeps who dismissed it first and when.

| Status | Code | When |
|---|---|---|
| 400 | `BAD_REQUEST` | `patternKey` is not 64 hex characters (lower case) |
| 404 | `SUGGESTION_NOT_FOUND` | `PUT` only: no usage record of the ontology has the key |
| 409 | `ONTOLOGY_DELETING` | The ontology is being deleted |

**Audit.** The list: `ontologyId`, `filters` (`from`, `to`), `page`, `pageSize`, `count`, `total`. Dismiss and restore: `ontologyId` and `patternKey`, and only when something changed. Never a question, a label or a pattern. A failed audit write does not fail the request.

#### GET /data-agent/ontologies/:id/starter-questions
Questions a new chat on the ontology can start with (DA4.22). Built in code, no model call; never a value of a field.

**Permission:** `data_agent:read`

**Response (200):**
```json
{
  "data": {
    "ontologyId": "b1f0c7e2-...",
    "questions": [
      { "text": "Gross sales by region of the store that sold them", "source": "verified_query" },
      { "text": "Gross revenue by product name", "source": "template" }
    ]
  }
}
```

At most 6: first the question text of the ontology's active verified queries, most recently validated first; then, while fewer than 6, one "{Metric} by {dimension}" per metric of the semantic model with business labels (fields a value-index deny pattern matches are never a dimension). A field is named by its display name in the business model, else its label; a generic name ("status") or a field of another dataset than the metric's is preceded by its dataset ("order status", "supplier legal name"). Templates are cached per ontology, `source_model_hash` and version of the business model. [An ontology without a semantic model](#an-ontology-without-a-semantic-model) gets questions about its definitions instead ("What is a Supplier?", `source: "template"`), or `[]` when it defines nothing yet. With `dataAgent.suggestions.enabled` off, `questions` is `[]`.

**Errors:** 404 unknown ontology, or no access to it; 409 `ONTOLOGY_NOT_AVAILABLE` when the ontology is switched off for the Data Agent.

#### Answer feedback (DA4.18)

The chat owner rates a finished assistant message. One feedback per message and user (a second `PUT` replaces it).

**PUT body:**
```json
{ "rating": "down", "reason": "wrong_number", "comment": "The 2024 total looks too high", "reviewRequested": true }
```
`rating` `up` or `down`. `down` needs `reason`: `wrong_number`, `wrong_data`, `misunderstood`, `incomplete` or `other`; `up` takes no `reason` or `comment` (400). `comment` at most 1,000 characters, optional. `reviewRequested` (default false) sets `reviewStatus` to `open`, which puts the item in the ontology's review queue; saving without it clears an open request but keeps a reviewer's `resolved` or `dismissed`.

**PUT response** (200): `{ id, messageId, chatId, ontologyId, rating, reason, comment, reviewRequested, reviewStatus, createdAt, updatedAt }`.

**On `GET /chats/:id`** each assistant message carries `feedback`: your own rating `{ rating, reason, comment, reviewRequested, reviewStatus, updatedAt }`, or `null` when you left none. User messages have no `feedback` field; benchmark trial chats have none at all.

**Audit** (`targetType: answer_feedback`): `data_agent.feedback_recorded` with `{ feedbackId, chatId, messageId, ontologyId, rating, reviewRequested }`, `data_agent.feedback_removed` with the ids. Never the comment, the question or SQL.

**Switch** (`dataAgent.feedback.enabled`, default on). Off, `PUT` answers 403 `FEEDBACK_DISABLED`. `DELETE` still works, `GET /chats/:id` still returns your `feedback`, and the [review queue](#answer-feedback-review-queue-da418) still lists stored feedback.

**Error Cases:**
- 400 Bad Request - Invalid body, or the message is a user message
- 403 Forbidden - Missing `data_agent:write`, or (PUT) `FEEDBACK_DISABLED`
- 404 Not Found - Chat not found or not yours, message not in the chat, or (DELETE) no feedback
- 409 Conflict - `BENCHMARK_CHAT_NO_FEEDBACK` (benchmark trial chat), `MESSAGE_NOT_FINISHED` (the answer is still being written)

#### Answer audit (DA4.18)

Every assistant message that ends, in the web chat or through the MCP `ask_question` tool, writes one audit event `data_agent.answer_completed` (`targetType: data_chat_message`, actor: the chat owner) with `{ chatId, messageId, ontologyId, mode, outcome, tier, llmCalls, durationMs }`. `mode` is `standard` or `deep_research`; `outcome` `answer`, `clarification`, `cannot_answer`, `error` or `stopped`; `tier` the routing tier (or null). Never the question, the answer, SQL or a value. Benchmark trial chats are not audited; a failed audit write never fails the answer. An answer ended as [interrupted or abandoned](specs/DATA_AGENT.md#interrupted-answers-819) writes `data_agent.answer_interrupted` instead (no actor; `{ messageId, chatId, ontologyId, code }`). An accepted [stop](#post-data-agentchatschatidmessagesmessageidstop) also writes `data_agent.answer_stopped` (actor: the person who stopped it; `{ chatId, messageId }`).

#### Data Agent settings
Behaviour of the agent is tuned through `PUT` and `PATCH /api/system-settings` (`system_settings:write`):

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `dataAgent.grounding.maxDatasets` | 12 | 1 to 50 | Retrieved datasets that become candidates in the context pack |
| `dataAgent.grounding.schemaTokenBudget` | 30000 | 1000 to 200000 | Estimated tokens of schema text before the pack is trimmed |
| `dataAgent.fastPath.enabled` | true | boolean | On starts each question at the Router, which answers simple questions with one query. Off starts at the Planner |
| `dataAgent.conversation.contextBudgetTokens` | 6000 | 1000 to 50000 | Budget for the previous turns passed with a new question |
| `dataAgent.conversation.historyMessages` | 10 | 10 to 50 | Messages read as conversation history, the current question included. An answer that did not use all of the conversation says so (`metadata.caveats`, counts in `metadata.conversation`) |
| `dataAgent.llm.callTimeoutSeconds` | 120 | 0, or 10 to 1800 | Longest silence of one Data Agent model call (since the last streamed fragment, or since the start); 0 means none. The last attempt past it fails the step (`llm_timeout`) |
| `dataAgent.llm.callMaxSeconds` | 300 | 0, or 30 to 3600 | Longest time of one attempt of a model call in all, whether or not the reply keeps arriving; 0 means none. Then as above |
| `dataAgent.llm.degenerateOutputChars` | 4000 | 0, or 500 to 100000 | Blank characters in a row in a streamed reply after which the attempt is stopped; 0 turns the check off. Structured replies are streamed only with `dataAgent.activity.enabled` |
| `dataAgent.llm.maxOutputTokens` | 16000 | 0, or 1000 to 128000 | Most output tokens of one Data Agent model call, reasoning tokens included; 0 means none is set and the provider's maximum applies |
| `semanticModel.llm.callTimeoutSeconds` | 120 | 0, or 10 to 1800 | Longest time of one model call of a suggestion or a draft, never of a generation run; 0 means none. A request also ends after 50 seconds |
| `semanticModel.llm.maxOutputTokens` | 16000 | 0, or 1000 to 128000 | The same limit for one model call of semantic model generation, suggestions, drafts and domain suggestions |
| `dataAgent.research.investigation.mode` | `tools` | `pipeline`, `tools` | How a Deep research sub-question is investigated: with the agent searching again and probing before it submits one statement (`tools`, the default since #970), or in one pass (`pipeline`) |
| `dataAgent.research.investigation.maxToolCallsPerSubQuestion` | 24 | 4 to 60 | Tool calls of one sub-question together (mode `tools`) |
| `dataAgent.research.investigation.maxProbesPerSubQuestion` | 10 | 0 to 30 | Probes of one sub-question; each also counts toward `dataAgent.research.maxQueries` |
| `dataAgent.research.investigation.probeRowCap` | 100 | 10 to 500 | Rows one probe returns to the model |
| `dataAgent.valueIndex.enabled` | true | boolean | Off deletes every stored value and statistic |
| `dataAgent.valueIndex.maxValuesPerField` | 1000 | 1 to 10000 | A field with more distinct values is not indexed |
| `dataAgent.valueIndex.maxFieldsPerOntology` | 200 | 1 to 2000 | Cap on indexed fields per ontology, and on the time fields whose date range is read |
| `dataAgent.valueIndex.denyPatterns` | see schema | up to 100 regular expressions | Field names never indexed; a name is tested as written and with spaces, hyphens and dots as `_` |
| `dataAgent.verifiedQueries.threshold` | 0.75 | 0 to 1 | Cosine similarity a verified query needs to be shown |
| `dataAgent.verifiedQueries.maxExamples` | 3 | 0 to 10 | Verified queries added to the prompt |
| `dataAgent.guards.metricConformance.enabled` | true | boolean | Compares each ontology metric with the SQL that ran; a metric computed differently gets the caveat "`<metric>` was not applied as defined" and `metadata.guards.metricConformance` (DA4.4). Detection only |
| `dataAgent.guards.metricConformance.repair` | **false** | boolean | With the guard on, sends a query that computes a metric differently back once through the single repair of `runValidatedQuery`; the original query runs if the repair fails |
| `dataAgent.guards.sourceChanges.enabled` | **false** | boolean | Refuses, with reason `source_changed`, a question that needs an element an open breaking finding of the Ontology Doctor names; outcome in `metadata.guards.sourceChanges` (OD.17). No model call |
| `dataAgent.guards.sourceChanges.maxAgeHours` | 48 | 1 to 720 | Oldest check-up the guard uses; an older one is recorded as not checked |
| `dataAgent.guards.competingMeasures.enabled` | **false** | boolean | Asks which dataset to use when several hold the measure of the question (#853); outcome in `metadata.routing.competingMeasures`. No model call |
| `dataAgent.guards.datasetsOnly.enabled` | true | boolean | Refuses agent SQL that reads anything but the datasets of the semantic model (#736); outcome in `metadata.guards.datasetsOnly`. No model call. Person-written SQL and models with a query dataset are checked whatever it says |
| `dataAgent.guards.periodCoverage.enabled` | true | boolean | Compares the period of a question with the dates the data has (#855): the answer says so when the data has nothing, or only a part, for it; outcome in `metadata.periodCoverage`. No model call, no change to the SQL |
| `dataAgent.guards.partialAnswer.mode` | `observe` | `off`, `observe`, `on` | What happens when an attribute the question needs is in the business model and has no data (BF.6). `observe`: the answer is the same, and `metadata.dataGaps` names it. `on`: an extra is left out and the rest is answered, or the question is refused when code cannot name what is missing or the query has a condition the question does not give; **not measured** by a benchmark. Changing it adds `partialAnswerMode: { from, to }` to the audit row of the settings change |
| `dataAgent.evidence.inPrompt` | **false** | boolean | Adds a "Definitions used" block (the metrics of the evidence receipt) to the Explainer prompt. Off, the prompt is unchanged |
| `dataAgent.suggestions.enabled` | true | boolean | Starter questions (`GET /ontologies/:id/starter-questions`) and up to 3 `metadata.followUps` under a data answer, built in code (DA4.22). Off, the endpoint returns `[]` and no `followUps` is stored. No prompt change |
| `dataAgent.diagnostics.enabled` | true | boolean | Answers for administrators and the diagnostics downloads. Off, those routes answer 404; a reviewer with `ontologies:write` can still open one answer with feedback or a review |
| `dataAgent.diagnostics.retentionDays` | 90 | 0, or 7 to 3650 | Days model traces are kept and [Answers](#history-window) goes back; 0 keeps and shows everything |
| `dataAgent.feedback.enabled` | true | boolean | Off, saving a rating of an answer answers 403 `FEEDBACK_DISABLED`; stored ratings are kept |
| `dataAgent.usage.enabled` | true | boolean | Records which model elements each finished answer used ([QUESTION-USAGE.md](specs/QUESTION-USAGE.md)). Off, nothing is recorded, stored records are kept and answers are the same |
| `dataAgent.usage.retentionDays` | 0 | 0, or 30 to 3650 | Days usage records are kept; 0 keeps everything. A daily job deletes older ones |
| `agentConfigs.dataAgent.<provider>.phases.<phase>` | per phase | `model`, `reasoningLevel`, `temperature` | Model and effort per phase (`router`, `planner`, `sql`, `repair`, `verifier`, `explainer`); see `docs/specs/SETTINGS.md` |

PATCH merges each `dataAgent` sub-block (`grounding`, `conversation`, `valueIndex`, `verifiedQueries`, `diagnostics`, `feedback`, `usage`) field by field, and replaces `phases` as a whole for the provider it is sent for.

#### POST /data-agent/chats/:chatId/messages/:messageId/stream
Run the agent for a pending assistant message and stream its progress as Server-Sent Events (`text/event-stream`, one `data: <json>` line per event). The response carries `X-Accel-Buffering: no`, so Nginx forwards each event as it is written.

**Permission:** `data_agent:write` (chat owner)

**Refused before the stream opens** (a plain JSON response, #817):

| Status | When | The message |
|--------|------|-------------|
| 404 | The chat is unknown or belongs to another user | unchanged |
| 403 `ONTOLOGY_ACCESS_REMOVED` | You no longer have access to the chat's ontology | ends `failed` with `metadata.error` `ontology_access_removed`, unless another request already claimed it |
| 409 `ONTOLOGY_NOT_AVAILABLE` | The chat's ontology is switched off or being deleted | ends `failed` with `metadata.error` `setup_failed`, unless another request already claimed it |
| 409 `ANSWER_IN_PROGRESS` | Another request claimed the message, it has ended, or it is not a message of this chat | unchanged. Read the chat (`GET /data-agent/chats/:id`) to follow it |
| 429 `TOKEN_BUDGET_EXCEEDED` | You reached your daily token cap (`details`, `Retry-After`; [AI usage](#ai-usage)). Checked once: an answer that started always finishes | ends `failed` with `metadata.error` `budget_exceeded` |

**An answer that cannot start (#817).** When the request ends after the claim without an answer, the message is stored `failed`, with a sentence as its content and a code in `metadata.error`: `no_user_message` (the chat holds no question) or `setup_failed` (anything else that stopped the run before it could store its own end, such as an ontology that is not ready), `budget_exceeded` (the daily token cap), `ontology_access_removed` (no access to the ontology any more), or `provider_not_available` (the chat names a provider that is off or has no model that is on). The open stream sends `message_error`.

**Answer events (DA2.10):**

| Event | Payload | Notes |
|-------|---------|-------|
| `step_result` | `{ stepId, columns: string[], rows: (string\|number\|boolean\|null)[][], rowCount, truncated }` | Sent as soon as a SQL step's query returns. `rows` holds at most the first 50 rows; `rowCount` is the full count and `truncated` is true when rows were cut. Values are JSON-safe (big integers and dates as strings). |
| `message_chunk` | `{ content: string }` | A text delta of the answer as the Explainer writes it. Concatenated in order, the deltas equal the following `text`. |
| `text` | `{ content: string }` | The full answer. Always sent, so a client that ignores `message_chunk` still works; a client that shows chunks replaces them with this (after a mid-stream fallback the deltas may be only a partial answer). |
| `message_complete` | `{ content, metadata, status? }` | Final content and metadata, as stored. `status` is `clarification_needed`, or `cancelled` for a stopped answer. A data answer's `metadata.evidence` is the evidence receipt (DA4.4): metrics with fingerprint and `verbatim`/`adapted` usage, datasets, columns, declared joins, filters, time window, grain, queries, the verified query used, checks, caveats, and `source` (`parsed_sql` or `declared`). It is built in code from the SQL that ran and is absent on conversational, clarification and cannot-answer messages. `metadata.guards.metricConformance` is `{ checked, verbatim, adapted }`. Each step of `metadata.stepResults` that ran a query also has (DA4.21) `columns: [{ name, label, type }]` (`label`: the field's label from the dataset YAML of the context pack, else the name; `type`: `number`, `date`, `boolean` or `string`, inferred from the rows) and `sqlResult.rows` (the first 100 rows, JSON-safe); a `chartSpec` has `alternatives`, the chart types the same spec can be drawn as in the browser. All three are absent on older messages. `metadata.executedQueries` (DA4.20) lists every statement that ran, in run order: `{ id, stepId, subQuestionId, findingId, kind (answer, reconcile, probe, corroboration, combine, exploration), origin (model, compiled, repaired, code), engine (warehouse, duckdb), dialect, sql, purpose? (exploration only), runnableOnSource, standaloneSql?, rowCount, truncated, durationMs, executedAt, error? }`, where `sql` is exactly the text sent to the engine after any repair; the evidence receipt's `queries[].queryId` names these ids. Absent on older messages. `metadata.followUps` (DA4.22) holds at most 3 `{ text, kind }` (`drill`, `compare`, `detail`) built in code from the evidence and the context pack; absent when none can be built or `dataAgent.suggestions.enabled` is off. See `docs/specs/DATA_AGENT.md`, sections 8 and 11, and "Frontend". |
| `tool_end` (`name: "query_database"`) | `{ phase, stepId, name, result, warehouse, queryId?, executedQuery? }` | DA4.20: `queryId` and `executedQuery` (the `ExecutedQuery` above) of the statement that answered the step, so a client can list it before `message_complete`. A `tool_error` of a statement that reached the warehouse and failed carries them too. |

**Answers across connections (#649).** A semantic model with several connections is answered in both modes. No new event type: the join step sends `tool_start`/`tool_end`/`tool_error` named `combine_findings`, then `tool_end` (`query_database`) and `step_result` for the joined result; the per-connection part steps send no `step_result`. `metadata` adds `sourcesUsed: [{ sourceKey, label }]` and `crossSource: true` (more than one), `sourceKey` on `stepResults[]` and `executedQueries[]` (a combine entry has `kind: "combine"`, engine `duckdb`, no `sourceKey`), and `partOf`/`combine` on steps. `metadata.cannotAnswer` is `{ reason, detail, sourceKeys? }` with `reason` one of `several_connections`, `connections_not_related`, `connection_link_not_checked`, `connection_unknown`, `cross_source_metric`, `input_truncated` or `combine_failed`. The absence of these fields means one connection. Details: `docs/specs/DATA_AGENT.md`, section 18.

**Period coverage (#855).** When a query filters by time, `metadata.periodCoverage` is `{ overlap (full, partial, none, inconclusive), filters: [{ dataset, field, requested: { from, to }, covered: { min, max }, overlap, reason?, readOn?, subQuestionId?, assumed? }], reason? }`: ISO days, both ends included, null for an open or unknown end. With `none` the answer starts with "There is no data for ...", and the message has no `cannotAnswer`: the query ran. In Deep research, `assumed: true` marks a filter of a period the question did not name (#962): with no data for it there is a caveat, not that first sentence. A period the question states is counted from today and never moved. `metadata.research.scope.periodDropped` is true when code removed a period from the brief. Details: `docs/specs/DATA_AGENT.md`, "Period coverage".

**Attributes without data (BF.6, #1233).** Two optional fields of a Standard answer, absent when empty. An item is `{ kind: "concept" | "attribute" | "relationship", name: "Supplier.risk_level", displayName: "Supplier · Risk level", definition }` (a relationship is a sentence, `"Supplier holds Contract"`); `definition` is `null` or at most 600 characters.

- `metadata.dataGaps`: the business attributes and links the question needed that have no data. It is written just after the answer, so it is not in `message_complete`; read `GET /data-agent/chats/:id`. It never changes the answer. A refusal on an ontology without a semantic model has it from the start, in every mode, with the items of `cannotAnswer.concepts`.
- `metadata.partialGaps`: the same items with `leftOut` (`column` or `filter`), only with `dataAgent.guards.partialAnswer.mode` `on`, when the rest was answered without them. The answer and `caveats` start with one sentence for each: "The risk level is not shown: it has no data yet." or "This list is not filtered by risk level: it has no data yet." An item with `leftOut: "filter"` that the question also asked to see, or may have, has `notShown: true`: "The risk level is not shown, and this list is not filtered by it: it has no data yet."

With the mode `on`, `cannotAnswer.concepts` (reason `no_data_yet`) can also name attributes and links. More: [DATA_AGENT.md](specs/DATA_AGENT.md#partial-answers-and-data-gaps).

**Query datasets (#674).** `metadata.cannotAnswer.reason` can also be `dataset_query_refused`, with `missingDatasets`: a dataset built from a query cannot be read. Usually no query was sent; when the dataset's query fails on the database, a statement was sent. For a model with query datasets, database errors in events and metadata are reduced to a kind, a code and a place. An `executedQueries[]` entry has `queryDatasets: [name]` when its statement names such datasets; `sql` is the statement as written, without their queries. No event or metadata holds a dataset's query. When a query over several connections reads a table over the row cap, the reason is `input_truncated`, with `missingDatasets`, and no partial result is given. Details: `docs/specs/DATA_AGENT.md`, section 19.

**Chat deleted while the answer runs (#744).** When the chat is deleted, on its own or with its ontology, the stream ends with `message_error` `{ "code": "chat_deleted", "message": "This chat was deleted, so the answer was not kept." }` and nothing is written.

**Interrupted answers (#819).** An answer that the API stopped working on (restart or crash) is stored `failed` with `metadata.error` `interrupted`; one whose stream was not requested within 10 minutes, `abandoned`. A stream still open on an ended answer sends `message_error` `{ "code": "interrupted", "message": "Knecta restarted while this was running. Nothing is lost; try again." }`. See [`DATA_AGENT.md`](specs/DATA_AGENT.md#interrupted-answers-819).

**A dropped connection** does not end the answer: the server goes on writing it. There is no resumable stream; read `GET /data-agent/chats/:id` until the message is no longer `generating`. While it is, `metadata.activity` holds the activity so far ([activity events](#activity-events-and-the-model-call-time-limit-da51)).

The full list of progress events (phases, steps, tools, LLM calls) is in `docs/specs/DATA_AGENT.md`, section 11 "Events and message metadata". The stored message, shared chats and a reload show the final content only; chunks and early results are not stored.

---

#### POST /data-agent/chats/:chatId/messages/:messageId/stop
Stop an answer that is being written, Standard or Deep research, on whichever API process writes it (#817). Closing the stream does not stop it.

**Permission:** `data_agent:write` (chat owner). No body.

**Response (202):** `{ "status": "stopping" }`

The message ends with status `cancelled`. It keeps the answer text written so far, its activity, its token counts and the traces of its model calls; it has no evidence, executed queries, step results or research report. A Deep research answer usually has no text yet, unless its report was being written. The model call under way is aborted and no further model call or warehouse statement is started; a statement already running on the warehouse is not cancelled. The process that received the request stops its own run at once; another process sees the stored request within about 2 seconds. An answer that no stream request has claimed ends at once and still writes `data_agent.answer_completed` (`outcome: stopped`, `llmCalls: 0`, no duration). A stop that arrives while the finished answer is being stored can come too late: the message then ends `complete`.

An open stream of the message sends `message_complete` with `status: "cancelled"`. To get a report of what a Deep research answer found, use `answer-now` instead.

**Error Cases:** 404 unknown chat or another user's; 409 `ANSWER_NOT_RUNNING` (the answer has ended, is not an answer of this chat, or is a benchmark trial).

Audited `data_agent.answer_stopped` (ids only).

---

#### POST /data-agent/chats/:id/share
Create a public share link for a chat conversation. Idempotent — returns existing active share if one exists.

**Permission:** `data_agent:share` (Contributor and Admin; owner only), and access to the ontology of the chat

**Request Body:**
```json
{
  "expiresInDays": 30
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `expiresInDays` | number | No | Days until link expires (1-365). Omit for no expiration. |

**Response (201):**
```json
{
  "id": "uuid",
  "shareToken": "k7Dq2mR9xP4bF1nL8wY3vT6hJ0cA5sE2gK9uN4pX7z",
  "shareUrl": "http://localhost:8319/share/k7Dq2mR9xP4bF1nL8wY3vT6hJ0cA5sE2gK9uN4pX7z",
  "expiresAt": "2026-03-24T00:00:00.000Z",
  "isActive": true,
  "viewCount": 0,
  "createdAt": "2026-02-22T12:00:00.000Z"
}
```

**Error Cases**, in the order they are checked:
- 403 Forbidden - Missing `data_agent:share`
- 404 Not Found - Chat not found or not owned by user
- 403 `PUBLIC_LINKS_DISABLED` - `access.publicChatLinks.enabled` is off
- 403 `ONTOLOGY_ACCESS_REMOVED` - You no longer have access to the ontology of the chat

---

#### GET /data-agent/chats/:id/share
Get the current share status for a chat. Works also while public links are off or the ontology is no longer yours, so that you can revoke the link.

**Permission:** `data_agent:read` (owner only)

**Response (200):**
```json
{
  "id": "uuid",
  "shareToken": "k7Dq2mR9xP4bF1nL8wY3vT6hJ0cA5sE2gK9uN4pX7z",
  "shareUrl": "http://localhost:8319/share/k7Dq2mR9xP4bF1nL8wY3vT6hJ0cA5sE2gK9uN4pX7z",
  "expiresAt": "2026-03-24T00:00:00.000Z",
  "isActive": true,
  "viewCount": 42,
  "createdAt": "2026-02-22T12:00:00.000Z"
}
```

**Error Cases:**
- 404 Not Found - Chat not found, not owned by user, or no active share

---

#### DELETE /data-agent/chats/:id/share
Revoke a share link. Sets `isActive` to false (soft revoke). Takes effect immediately on next access.

**Permission:** `data_agent:write` (owner only)

**Response:** 204 No Content

**Error Cases:**
- 404 Not Found - Chat not found, not owned by user, or no active share

---

#### GET /data-agent/share/:shareToken
**Public endpoint** - View a publicly shared chat. No authentication required.

Returns sanitized chat data with messages. Internal IDs, tool calls, token usage, and discovery internals are stripped from the message metadata. `executedQueries` (DA4.20) keeps `sql`, `kind`, `origin` and `rowCount` (plus `purpose`, `runnableOnSource`, `queryDatasets` (names only) and, for a combine, `standaloneSql`); ids, step links, timings and errors are dropped.

**Response (200):**
```json
{
  "chatName": "Sales Analysis Q4 2025",
  "ontologyName": "E-Commerce Ontology",
  "sharedAt": "2026-02-22T12:00:00.000Z",
  "messages": [
    {
      "role": "user",
      "content": "What were total sales last quarter?",
      "status": "complete",
      "createdAt": "2026-02-22T12:00:00.000Z",
      "metadata": null
    },
    {
      "role": "assistant",
      "content": "Based on the analysis...",
      "status": "complete",
      "createdAt": "2026-02-22T12:00:05.000Z",
      "metadata": {
        "plan": { },
        "stepResults": [ ],
        "verificationReport": { },
        "dataLineage": { },
        "executedQueries": [
          { "sql": "SELECT SUM(line_total) AS revenue FROM sales.order_items", "kind": "answer", "origin": "model", "rowCount": 1, "runnableOnSource": true }
        ]
      },
      "traces": [
        { "callIndex": 0, "phase": "planner", "stepId": null, "purpose": "plan", "provider": "openai", "model": "gpt-5", "promptTokens": 1200, "completionTokens": 180, "totalTokens": 1380, "durationMs": 2100, "timeToFirstTokenMs": null }
      ]
    }
  ]
}
```

**Traces:** each entry of a message's `traces` holds only `callIndex`, `phase`, `stepId`, `purpose`, `provider`, `model`, `promptTokens`, `completionTokens`, `totalTokens`, `durationMs`, `timeToFirstTokenMs`, built from an explicit allowlist. Prompts, replies, tool calls, errors, ids and reasoning summaries are not returned. The shared page lists the steps without a detail view.

**Sanitized metadata fields (included):** `plan`, `stepResults`, `verificationReport`, `dataLineage`, `joinPlan` (dataset names and descriptions and `joinPaths`, without YAML or notes), `cannotAnswer`, `businessOnly`, `partialGaps`, `dataGaps` (only of a refusal: an ordinary answer is shared as before), `answerModel` (`{ name }` only: the display name of the model that answered), `caveats`, `durationMs`, `revisionsUsed`, `evidence` (without query ids, execution times and who verified a verified query)

**Stripped metadata fields:** All UUIDs, `toolCalls`, `tokensUsed`, `discovery` internals, `claimed`, `llmProvider`, `modelNotice`. For an answer across connections (#649), the `stepResults` of part steps are removed: only the joined result is shared (the SQL of the part queries stays in `executedQueries`).

**Error Cases:**
- 404 Not Found - Share token does not exist
- 410 Gone - The link no longer opens: it was revoked, has expired, public links are switched off, or the owner of the chat is disabled or lost access to its ontology. The message is the same for all, and the view is not counted ([rules](specs/ACCESS-CONTROL.md#public-links))

---

### OAuth and MCP (hosted AI clients)

Knecta is its own OAuth 2.0 authorization server for AI apps that use its MCP endpoint. Request and response shapes, scopes and token rules: [`docs/specs/MCP.md`](specs/MCP.md); setup: [`docs/MCP-CLIENTS.md`](MCP-CLIENTS.md). The RFC endpoints and discovery documents answer in RFC formats, not in the `{ data }` envelope.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/api/data-agent/mcp` | Public | Protected resource metadata (RFC 9728); Nginx maps `/.well-known/*` to `/api/oauth/.well-known/*`. The older `/oauth/.well-known/protected-resource` and `/oauth/.well-known/authorization-server` are kept |
| GET | `/.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` | Public | Authorization server metadata (RFC 8414) |
| GET | `/oauth/authorize` | Public (browser) | Authorization endpoint, PKCE S256 |
| POST | `/oauth/token` | Client auth | Token endpoint |
| POST | `/oauth/revoke` | Client auth | Revoke a refresh token (RFC 7009) |
| POST | `/oauth/register` | Public | Dynamic registration; 201; 404 when off; 429 over 20 per IP per hour |
| GET | `/oauth/requests/:id` | Web JWT | Consent page data |
| POST | `/oauth/requests/:id/decision` | Web JWT | Approve or deny `{ approve, scopes? }`; a personal access token is refused (403) |
| GET | `/oauth/grants` | Web JWT | Own connected apps |
| DELETE | `/oauth/grants/:id` | Web JWT | Disconnect an app (204) |
| GET | `/oauth/mcp-info` | Web JWT | MCP URL, scopes, switches |
| GET, POST | `/oauth/clients` | `oauth_clients:read`, `oauth_clients:write` | List and create clients |
| PATCH | `/oauth/clients/:id` | `oauth_clients:write` | Edit, disable, enable |
| POST | `/oauth/clients/:id/rotate-secret` | `oauth_clients:write` | New secret (confidential clients) |
| POST | `/data-agent/mcp` | MCP access token | JSON-RPC over Streamable HTTP; a web token or PAT is not accepted |
| GET | `/data-agent/mcp` | MCP access token | 405 (no standalone SSE stream) |
| DELETE | `/data-agent/mcp` | MCP access token | Close a session |

---

### Semantic Model Run Traces

#### GET /semantic-models/runs/:runId/traces
The stored LLM calls of one semantic model generation run (SMQ.3, #311), `semantic_models:read`. Returns `{ "data": [...] }` in call order. Each trace has `phase` (`describe`, `relationships`, `metrics`, `verifier`, `repair` or `default`), `callIndex`, `purpose`, `provider`, `model`, `temperature`, `reasoningEffort`, `structuredOutput`, `promptMessages`, `responseContent`, `promptTokens`, `completionTokens`, `totalTokens`, `startedAt`, `completedAt`, `durationMs` and `error`. Prompts can hold warehouse sample values: treat the response as sensitive; it is never logged. Also needs level `edit` on the run's model. **Error Cases:** 400 not a UUID; 403 missing permission; 404 unknown run. Models per phase are set in `agentConfigs.semanticModel.<provider>.phases` (`docs/specs/SETTINGS.md`).

### Benchmarks

Specification: [`docs/specs/BENCHMARKS.md`](specs/BENCHMARKS.md). Reads need `benchmarks:read`; operations need `benchmarks:run` (Admin by default). Install, reload-data and restore also need `ontologies:write`, because they write the suite's verified examples and rebuild its value index as the signed-in user (403 otherwise).

#### Suites

A suite is installed once per deployment. Its state is one of `not_installed`, `installing`, `reloading`, `restoring`, `uninstalling`, `failed`, `factory` (semantics as shipped) or `modified`.

**`progress`.** Built-in suites (list and detail), the generated variant, public packs and component-check runs, and the 202 answers that start their jobs, carry the steps of the latest job, or `null` when none was recorded: `{ kind, status, percent, stepIndex, stepCount, steps: [{ key, state, done, total, errorCode }], startedAt, finishedAt, updatedAt, startedBy: { id, name } | null, errorCode, canCancel, canRetry }`. A step's `state` is `waiting`, `running`, `done`, `skipped` or `failed`; `errorCode` says why it failed or was skipped. Step keys and codes per job kind: [specs/BENCHMARKS.md](specs/BENCHMARKS.md), §4.8. A job whose process stopped is ended by any API process (`interrupted`).

##### GET /benchmarks/suites?kind=built_in|ontology
Built-in suites with their install and state, then (BM.20) ontology suites. `kind` narrows the list (400 for another value).

**Response (200):**
```json
{
  "data": [
    {
      "key": "knecta-fixture",
      "version": 5,
      "title": "Knecta fixture",
      "description": "...",
      "kind": "built_in",
      "counts": { "questions": 121, "categories": 14, "verifiedQueries": 8, "tables": 13, "rows": 3700, "datasets": 13, "relationships": 18, "metrics": 7, "valuePhrases": 16 },
      "changelog": [{ "version": 5, "date": "2026-12-26", "changes": "..." }],
      "install": null,
      "state": "not_installed"
    },
    {
      "key": "ontology:4f1c…",
      "kind": "ontology",
      "ontologyId": "4f1c…",
      "title": "Sales",
      "description": "",
      "version": "vq:9b2e…",
      "category": "verified",
      "verifiedQueries": 7,
      "minVerifiedQueries": 5,
      "available": true,
      "state": "available",
      "dataAgentEnabled": false
    }
  ]
}
```

**Ontology suites (BM.20).** Listed only for a caller who also has `ontologies:read`: one entry per `ready` ontology that is not a built-in suite's. `verifiedQueries` counts its active verified queries; the ontology is `available` from `minVerifiedQueries` (5) up. `state` is `available`, `too_few_verified_queries` or `ontology_out_of_date` (the build recorded a model hash that differs from the model now). `version` hashes the active queries (a benchmark of a subset records the hash of its selection). Counts and hashes only: never a question or SQL. A switched-off ontology (`dataAgentEnabled: false`) can be benchmarked. The `:key` routes below are for built-in suites only.

##### GET /benchmarks/suites/:key
The suite's layers, counts, install, state and `progress`. `install` (or `null`) holds the status, ids of the connection, semantic model and ontology, `databaseName`, `dataFingerprint`, the factory hashes, `errorMessage`, `adminSql` (set when a PostgreSQL privilege is missing: the exact SQL an administrator runs before Retry), `retryable`, `installedAt`, `restoredAt` and `generated` (`{ status, semanticModelId, ontologyId, generatedAt, errorMessage }`, the generated variant, spec §4.3). `semantics` gives the factory and current model and example hashes and `changeCount`; `ontology` gives `id`, `status`, `dataAgentEnabled` and `outOfDate` (`model_changed`, `build_not_recorded` or `null`); `valueIndex` gives counts only, never values. `versionMismatch` is true when the installed suite version differs from the pack. `sources` (#649) is `[{ key, title, tables, databaseName }]` for a suite whose model reads several connections, with `tables` a count, and `null` otherwise.

**Error Cases:** 400 malformed key (lower-case letters, digits and hyphens); 404 unknown suite.

##### GET /benchmarks/suites/:key/changes
Differences from factory settings, one entry per differing element. Elements are matched by name (verified examples by question) and compared as canonical JSON, so key order and the order of unordered lists never count.

**Response (200):**
```json
{
  "data": {
    "key": "knecta-fixture",
    "state": "modified",
    "ontologyOutOfDate": true,
    "ontologyOutOfDateReason": "model_changed",
    "changes": [
      { "kind": "dataset", "name": "orders", "change": "changed", "factory": { "name": "orders", "description": "..." }, "current": { "name": "orders", "description": "Edited" } },
      { "kind": "metric", "name": "total_revenue", "change": "removed", "factory": { "name": "total_revenue" }, "current": null },
      { "kind": "verified_example", "name": "How many orders were placed?", "change": "changed", "factory": { "status": "active" }, "current": { "status": "disabled" } }
    ]
  }
}
```
`kind` is `model` (model-level name, description or AI context), `dataset` (without its fields), `field` (named `dataset.field`), `relationship`, `metric` or `verified_example`; `change` is `added`, `removed` or `changed`.

**Error Cases:** 404 unknown or not installed suite.

##### GET /benchmarks/suites/:key/questions
Questions, categories and reference SQL of the pack: `{ key, version, categories, total, questions: [{ id, question, category, referenceSql, expect, followUpOf, orderMatters, tolerance }] }`.

##### POST /benchmarks/suites/:key/install
Starts the install in the background and answers **202** with `{ key, status, progress, install }`; poll `GET /benchmarks/suites/:key`. A suite with several connections (`knecta-two-sources`) creates two databases, two logins and two connections, `<BENCHMARK_DB_NAME>_two_sources` and `_two_sources_support`, and proves its crossing relationships (spec §4.7). Steps (spec §4.2): create the database `BENCHMARK_DB_NAME`, run `schema.sql`, load the data and record its fingerprint; create a read-only login and a system connection that uses it; insert the gold semantic model (`ready`); create the ontology through the ontology service and switch it off in the Data Agent; wait for the value index; sync the verified examples; write the factory hashes. Audited as `benchmark.suite_installed` (ids and outcome).

- Idempotent: on a `ready` suite it changes nothing; on a `failed` one it runs again (Retry).
- If the Knecta database user may not create the database or the login, nothing is created and the install ends `failed` with `adminSql`. There is no fallback to a read-write login.
- Without an embedding provider the install ends `failed` with the reason (the ontology and verified examples need embeddings); it never reports `ready` with missing embeddings. A value index that indexes no field also fails it.
- An install whose process stopped is marked `failed` with a Retry.

**Error Cases:** 403 missing `benchmarks:run` or `ontologies:write`; 404 unknown suite; 409 `SUITE_BUSY`.

##### POST /benchmarks/suites/:key/reload-data
**202.** Re-creates schema and data from the pack, re-grants the read-only login, records the data fingerprint and rebuilds the value index. Semantics are not touched.

**Error Cases:** 403; 404 not installed; 409 `BENCHMARK_RUNNING` (a benchmark on the suite is queued or running), `SUITE_BUSY` or `SUITE_INCOMPLETE` (the install or an uninstall did not finish).

##### POST /benchmarks/suites/:key/restore
**202.** Restore factory settings: the gold semantic model and the pack's verified examples replace the current ones, the data is reloaded, the ontology is rebuilt in place (same id; past benchmarks stay linked) and the value index rebuilt. The **Available in the Data Agent** switch is left as set. Nothing outside the suite changes. Audited as `benchmark.suite_restored` (with `generatedRemoved`).

Optional body: `{ "removeGenerated": true }` also deletes the generated variant (its semantic model and ontology). Without it the generated variant is kept.

**Error Cases:** 400 invalid body; 403; 404 not installed; 409 `BENCHMARK_RUNNING`, `SUITE_BUSY` (also while the semantic model is being generated) or `SUITE_INCOMPLETE` (the install never finished: Retry the install); with `removeGenerated`, 409 `SEMANTIC_MODEL_IN_USE` when someone built another ontology on the generated model (nothing is changed). With `removeGenerated`, the restore also answers 409 `RUN_IN_PROGRESS` while a run of the generated model is live, and waits for the model's [deletion](#deleting-a-semantic-model-826).

##### DELETE /benchmarks/suites/:key
Uninstall in the background (**202** `{ key, status: "uninstalling", progress, install }`): deletes the ontology (Neo4j graph included), the semantic model, the generated variant's semantic model and ontology, and the connection, drops the suite database and its read-only login, and removes the install row. Benchmark rows are kept. Poll `GET /benchmarks/suites/:key`: `state` is `uninstalling`, then `not_installed`, or `failed`; the same request goes on with what is left. Audited as `benchmark.suite_uninstalled`.

**Error Cases:** 403 missing `benchmarks:run`; 404 not installed; 409 `BENCHMARK_RUNNING` or `SUITE_BUSY` (also while the semantic model is being generated), or `CONNECTION_IN_USE` because a semantic model of your own uses the suite's connection (delete it first), or `SEMANTIC_MODEL_IN_USE` because you built another ontology on a model of the suite (delete it first), or `RUN_IN_PROGRESS` while a run of one of its models is live; nothing is removed.

#### Public packs

Downloadable public benchmarks (spec §4.6): BIRD Mini-Dev (`bird-minidev`) and LiveSQLBench Base-Lite (`livesqlbench-base-lite`). Knecta ships none of their data; an administrator downloads a pack from its publisher with the install route below, after the page has shown the source, the licence and the size. Nothing is downloaded at build or start time. Once installed, a pack is listed by `GET /benchmarks/suites` with `kind: "public"`, its semantics are generated with `POST /benchmarks/suites/:key/generated`, and benchmarks run on it with `semantics: "generated"` arms. The built-in suite routes `install`, `reload-data`, `restore`, `DELETE /benchmarks/suites/:key` and `POST /benchmarks/checks` answer **409 `PUBLIC_PACK`** for a public pack.

##### GET /benchmarks/public-packs
Every public pack with its source and install state (`benchmarks:read`). `GET /benchmarks/public-packs/:key` returns one (404 for an unknown key).

**Response (200):**
```json
{
  "data": [
    {
      "key": "bird-minidev",
      "version": 1,
      "title": "BIRD Mini-Dev (PostgreSQL)",
      "description": "...",
      "source": {
        "publisher": "BIRD team (HKU and Alibaba DAMO)",
        "homepage": "https://github.com/bird-bench/mini_dev",
        "licence": { "name": "CC-BY-SA-4.0", "url": "https://creativecommons.org/licenses/by-sa/4.0/", "note": "..." },
        "verifiedOn": "2026-12-21"
      },
      "artifacts": [
        {
          "id": "archive", "fileName": "minidev.zip", "description": "...",
          "url": "https://bird-bench.oss-cn-beijing.aliyuncs.com/minidev.zip", "host": "bird-bench.oss-cn-beijing.aliyuncs.com",
          "sizeBytes": 800943648, "sha256": "cc48ba16838204e4e214512030cb572eeb5f7bcdd999bae4b9b6ff12ec13b92f",
          "checksum": { "known": true, "source": "pinned", "envVar": "BENCHMARK_PACK_SHA256_BIRD_MINIDEV_ARCHIVE" },
          "downloaded": false
        }
      ],
      "downloadBytes": 800943648,
      "suppliedFiles": [],
      "folder": "/app/data/benchmark-packs/bird-minidev",
      "gradingRule": { "name": "bird_ex", "title": "BIRD execution accuracy (EX)", "description": "..." },
      "hints": { "available": true, "description": "BIRD's per-question evidence (expert-written external knowledge)." },
      "sampling": { "defaultSize": 150, "strata": "difficulty" },
      "expected": { "questions": 500, "usableQuestions": 498, "databases": 11, "tables": 75 },
      "databaseName": "knecta_benchmark_bird",
      "blockers": [],
      "state": "not_installed",
      "install": null,
      "installed": null
    }
  ]
}
```
`state` is `not_installed`, `installing`, `uninstalling`, `ready` or `failed`. `checksum.source` is `pinned` (the adapter's value), `override` (the `envVar` environment variable) or `null` (unknown: the install is refused). `suppliedFiles` lists files the publisher does not serve publicly (LiveSQLBench's ground truth), each with `howToObtain`, `present` and `path`. `blockers` says, in words, why an install cannot start yet. `install` (or `null`) holds `status`, `suiteVersion`, `databaseName`, `connectionId`, `dataFingerprint`, `errorMessage`, `adminSql`, `installedAt` and `generatedStatus`; `installed` (once ready) holds `questions`, `sourceQuestions`, `sampleSize`, `excluded`, `excludedQuestions` (`[{ sourceId, reason }]`), `tables`, `rows` and `files` (name, SHA-256 and whether the checksum was `pinned`, `override` or `supplied`).

##### POST /benchmarks/public-packs/:key/install
Download, verify and install a pack in the background (`benchmarks:run`; **202**). Body:

```json
{ "acknowledgeSourceAndLicence": true, "sampleSize": 150 }
```
`acknowledgeSourceAndLicence` must be `true`: the administrator saw the source, the licence and the size. `sampleSize` (10-5000) installs a stratified sample (BIRD: by difficulty, default 150); `null` installs every question; omitted uses the pack's default. Each file is downloaded from the publisher to `BENCHMARK_PACKS_DIR/<key>/` and its SHA-256 checked: **a mismatch deletes the file and fails the install** before anything is read. The pack then loads into its own database with a read-only login, and each gold SQL runs once; questions whose gold SQL fails or returns more than 10,000 rows are excluded. A refused download fails the install with the blocked host in `errorMessage`. Audited as `benchmark.public_pack_installed` (`outcome`, and the error class on failure).

**Response (202):** `{ "data": { "key": "bird-minidev", "status": "installing", "started": true, "sampleSize": 150, "progress": { ... } } }` (`started: false` when already ready).

**Error Cases:** 400 `VALIDATION_ERROR` (no acknowledgement, bad `sampleSize`) or `INVALID_SAMPLE` (the pack has no sample option); 403; 404 unknown pack; 409 `CHECKSUM_UNKNOWN` (names the variable that sets it), `SUPPLIED_FILE_MISSING` (names the file and how to obtain it), `SUITE_BUSY`. Nothing is downloaded on any of these.

##### DELETE /benchmarks/public-packs/:key?deleteFiles=true
Uninstall in the background (`benchmarks:run`; **202** `{ key, status: "uninstalling", started: true, deleteFiles, progress }`): drops the pack's database and login, deletes its connection and generated variant; benchmark rows are kept. The downloads stay unless `deleteFiles=true`. Audited as `benchmark.public_pack_uninstalled`. Poll `GET /benchmarks/public-packs/:key`: `uninstalling`, then `not_installed`, or `failed` (the same request goes on). **Error Cases:** 404 not installed; 409 `SUITE_BUSY`, `BENCHMARK_RUNNING`, or `CONNECTION_IN_USE` because a semantic model of your own uses the pack's connection, or `SEMANTIC_MODEL_IN_USE` because you built another ontology on the generated model (delete it first), or `RUN_IN_PROGRESS` while a run of that model is live; nothing is removed.

#### Generated semantics

Knecta's semantic-model agent can generate the suite's semantic model itself; the benchmark then answers on an ontology built from it (arms with `semantics: "generated"`) and scores the model against the gold one (spec §4.3). Generation spends LLM tokens on the default provider; the result is cached per suite version, data fingerprint and generation settings (provider, model, `agentConfigs.semanticModel`).

##### GET /benchmarks/suites/:key/generated
`benchmarks:read`. The generated variant.

**Response (200):**
```json
{
  "data": {
    "key": "knecta-fixture",
    "status": "ready",
    "semanticModelId": "uuid",
    "ontology": { "id": "uuid", "status": "ready", "dataAgentEnabled": false, "builtAt": "2026-12-21T10:00:00Z" },
    "run": { "id": "uuid", "status": "completed", "promptTokens": 48210, "completionTokens": 9120, "totalTokens": 57330, "llmCalls": 15, "llmProvider": "anthropic", "llmModel": "claude-sonnet-5-5", "startedAt": "...", "completedAt": "..." },
    "generatedAt": "2026-12-21T10:00:00Z",
    "errorMessage": null,
    "stale": false,
    "cacheKey": "sha256:...",
    "currentCacheKey": "sha256:...",
    "settings": { "suiteVersion": "3", "dataFingerprint": "sha256:...", "provider": "anthropic", "model": "claude-sonnet-5-5" },
    "usage": { "promptTokens": 48210, "completionTokens": 9120, "totalTokens": 57330, "llmCalls": 15 },
    "cost": { "usd": 0.18762, "known": true, "unpricedModels": [] },
    "score": {
      "relationships": { "gold": 18, "generated": 18, "matched": 17, "precision": 0.9444, "recall": 0.9444, "f1": 0.9444, "missed": ["dim_date.date_key = orders.ship_date"], "extra": ["employees.employee_id = orders.store_id"] },
      "primaryKeys": { "gold": 13, "generated": 12, "matched": 12, "precision": 1, "recall": 0.9231, "f1": 0.96, "missed": ["promotions(promotion_id)"], "extra": [] },
      "metrics": { "status": "scored", "gold": 7, "generated": 3, "matched": 2, "precision": 0.6667, "recall": 0.2857, "f1": 0.4, "missed": ["average_order_value", "..."], "extra": ["average_stock"], "unevaluated": [], "pairs": [{ "gold": "units_sold", "generated": "units" }] }
    }
  }
}
```
`status` is `none`, `generating`, `uninstalling`, `ready` or `failed`. `stale` is true when the variant was generated with other settings, suite version or data: a benchmark will not use it until it is regenerated. `cost.known` is false when a model had no price (the figure is then a lower bound). Relationships match on unordered `table.column` endpoint pairs, primary keys on table and key columns, metrics on the result of their expression on the suite data (never on text); `score` holds names and counts, never a warehouse value. `metrics.status` is `inconclusive` (with `reason`) when a gold metric could not be evaluated.

**Error Cases:** 404 unknown or not installed suite.

##### POST /benchmarks/suites/:key/generated
`benchmarks:run` and `ontologies:write`. **202** with the variant (as above) plus `reused`. Optional body `{ "regenerate": true }`.

- A suite with several connections (`knecta-two-sources`) has no generated variant: 409 `GENERATED_SEMANTICS_NOT_SUPPORTED`.
- When a `ready` variant was generated with the current settings, it is reused: `reused: true`, nothing runs and nothing is spent.
- Otherwise the generation runs in the background (`status: "generating"`): a semantic-model run on the suite's read-only connection (its tokens recorded on the run), an ontology built from the model and switched off in the Data Agent, its value index, and the score against gold. Poll `GET .../generated`. The previous variant is replaced only when the new one is ready; a failed or interrupted regeneration keeps it (`ready`) and shows `errorMessage`.
- Audited as `benchmark.suite_generated` (ids, call and token counts, outcome; never a prompt or SQL). A generation whose process stopped goes back to `ready` when the earlier variant's ontology is there and ready, else `failed`.

**Error Cases:** 400 invalid body; 403 missing `benchmarks:run` or `ontologies:write`; 404 unknown or not installed suite; 409 `SUITE_NOT_READY`, `SUITE_VERSION_MISMATCH`, `SUITE_BUSY`, `BENCHMARK_RUNNING` or `GENERATED_SEMANTICS_NOT_SUPPORTED`.

##### DELETE /benchmarks/suites/:key/generated
`benchmarks:run`. **202** with the variant (as `GET`): deletes the generated semantic model and its ontology (Neo4j graph included) in the background. Poll `GET .../generated`: `uninstalling`, then `none`, or `ready` or `failed` when it did not finish; the same request goes on. With nothing to remove the answer has `status: "none"`. The generation run and its traces go with the [model](#deleting-a-semantic-model-826). Audited as `benchmark.suite_generated_removed`.

**Error Cases:** 404 not installed; 409 `SUITE_BUSY` (generating or being removed), `BENCHMARK_RUNNING`, or `SEMANTIC_MODEL_IN_USE` when someone built another ontology on the generated model, or `RUN_IN_PROGRESS` while a run of the model is live (nothing is removed).

#### Component checks

Checks of the stages that feed the Data Agent, with no chat-model call (spec §7). Grounding embeds each question, so an embedding provider is needed; no LLM provider is. A run is stored in `benchmark_check_runs`.

| Check (`name`) | What it measures | Metrics |
|---|---|---|
| `context_pack_recall` | For each question with reference SQL: are all its tables in the pack `GroundingService.buildContextPack` returns? A question passes at recall 1 | `meanRecall`, `strictRecall` (share of questions fully covered), `meanPackDatasets`, `meanPackTokens` (dataset YAML after trimming) |
| `join_paths` | For each multi-table question: does `JoinPathResolverService.resolve` over the SQL's tables return exactly the joins of the reference SQL, each pointing the way the suite's gold relationships do (many side to one side, the fan-out direction)? An `ambiguous` answer passes when the reference joins are one of its alternatives | `exactMatchRate`, `wrongDirection`, `notDerivable` |
| `value_index_matches` | For each labelled value phrase of the pack: does `ValueIndexService.matchQuestion` return the labelled dataset, field and value? | `recall` (phrases found), `precision` (correct matches / all matches) |
| `semantic_model_vs_gold` | The suite's generated semantic model (see Generated semantics) against the gold model, one entry each for `relationships`, `metrics` and `primary_keys` (passed at F1 1); `skipped` with `no_generated_semantics` when there is no generated variant. Calls no model | `relationshipsPrecision`, `relationshipsRecall`, `relationshipsF1`, and the same for `metrics` and `primaryKeys`; each entry's `data` lists `missed` and `extra` |

Outcomes per check and per question: `passed`, `failed`, `inconclusive` or `skipped`. A check passes only when every graded question passed; any failed question fails it; otherwise any question that could not be checked makes it `inconclusive`. A check that cannot run is `inconclusive` with a `reason`, never `passed`: `suite_not_installed`, `suite_not_ready`, `ontology_not_ready`, `suite_version_mismatch`, `embeddings_unavailable` (context pack only), `value_index_off`, `value_index_building`, `value_index_empty` (value index only). Join questions are `skipped` when they read one table, or when the reference SQL joins through a CTE or subquery or joins a table twice in different roles (its joins cannot be compared with a dataset-level resolution).

Results hold ids, table, dataset and field names, edge keys (`orders(customer_id)>customers(customer_id)`), counts and timings: never a warehouse value (the value check names the expected `dataset.field`, not the value).

##### POST /benchmarks/checks
Body `{ "suite": "knecta-fixture" }`. Creates a run with status `running` and starts it in the background; answers **202** with the run. A suite that is not installed still gets a run, whose checks are all `inconclusive`. A run whose process stopped is marked `failed` by any API process; one that another process is still running is left alone. `progress` has one step per check. Audited as `benchmark.checks_run` when the run ends (ids, status, per-check outcome and counts).

**Response (202):**
```json
{
  "data": {
    "id": "5172a59c-c4f3-4392-9df6-894ca8113aef",
    "suiteKey": "knecta-fixture",
    "suiteVersion": "2",
    "semanticsFingerprint": "sha256:fd3c...",
    "status": "running",
    "commit": null,
    "startedAt": "2026-12-21T08:00:50.202Z",
    "completedAt": null,
    "progress": { "kind": "benchmark_checks", "status": "running", "percent": 0, "stepCount": 4, "...": "see progress above" },
    "results": null
  }
}
```
`semanticsFingerprint` hashes the suite key and version, the current semantic model hash, the verified examples hash and the data fingerprint (the same value a benchmark records, `computeSemanticsFingerprint` in `apps/api/src/benchmarks/suites/semantics-fingerprint.ts`); `commit` is `KNECTA_GIT_SHA` (null when not recorded).

**Error Cases:** 400 missing or malformed `suite`; 403 missing `benchmarks:run`; 404 unknown suite; 409 `CHECKS_RUNNING` (a run of the suite is going).

##### GET /benchmarks/checks/latest?suite=
The most recent run of a suite (`benchmarks:read`). Once `status` is `completed`, `results` holds:

```json
{
  "ontologyId": "…",
  "durationMs": 8174,
  "checks": [
    {
      "name": "join_paths",
      "outcome": "passed",
      "total": 43,
      "passed": 43,
      "metrics": { "questions": 43, "exactMatchRate": 1, "wrongDirection": 0, "notDerivable": 5, "inconclusive": 0 },
      "durationMs": 9,
      "perQuestion": [
        {
          "questionId": "j2_revenue_by_category",
          "outcome": "passed",
          "detail": "2 edge(s) match",
          "data": { "tables": ["categories", "order_items", "products"], "expectedEdges": ["order_items(product_id)>products(product_id)", "products(category_id)>categories(category_id)"], "status": "ok", "expectedFanOut": false, "resolvedFanOut": false }
        }
      ]
    }
  ]
}
```
A `failed` run has `results.error` and no checks.

**Error Cases:** 400 missing `suite`; 404 unknown suite or no run yet.

##### GET /benchmarks/checks/:id
One run, same shape (`benchmarks:read`). **Error Cases:** 400 not a UUID; 404 not found.

#### Answer benchmarks

A benchmark runs every selected question through the product Data Agent once per arm and trial (spec §8), one trial at a time in the background, and grades each trial (`pass`, `fail`, `error`, `skipped`). Shares are fractions between 0 and 1; a Wilson 95% interval is `[low, high]` in the list and `{ low, high }` in the scorecard; money is USD; times are ISO 8601. `costKnown: false` (or `cost.atLeast: true`) means a model had no price: the figure is a lower bound, or `null` when no price at all was known, never 0. No MCP tool reaches any of these routes (`apps/api/test/architecture/mcp-no-benchmarks.spec.ts`).

##### POST /benchmarks/estimate
Trials, spend range and time of a benchmark not yet started (`benchmarks:read`; **200**; no model is called). Body: the start body below; `name` is optional.

- `trials` = questions (follow-up parents included) × arms × `trialsPerQuestion` (default `benchmarks.defaultTrials`).
- **Basis**: the median (low end) and 90th percentile (high end) per trial of prompt tokens, completion tokens, model calls and duration of the last `completed` benchmark on the suite (a schema-only arm uses that benchmark's schema-only trials when it had some). With none, the pack defaults (the fixture's reference run). `basis.source` is `last_benchmark` or `pack_defaults`, with `description` in words.
- **Spend**: per arm, the tokens priced with `benchmarks.prices`, else the prices stated on the provider's registered model of that name, else the price table, for the arm's provider and model (the registered model of `modelId`; else the arm's model, else `agentConfigs.dataAgent.<provider>.model`, else the provider's model), split evenly over the model calls. The whole `spendUsd` object is `null` for an arm without a price (`priced: false`), and for the total when no arm has one; with a price for a part of the arms the total is a lower bound (`costKnown: false`). `mayExceedBudget` is `null` when the known part stays within the budget and another part is unknown.
- **Time**: trials × median (low) and × p90 (high) duration.
- **Generation** (BM.19): `null` unless an arm has `semantics: "generated"`. Then the generated-semantics estimate of the suite (`GET /benchmarks/suites/:key/generated`): `cached: true` and `usd: 0` when a current variant exists; else the cost of the last generation priced the same way (`basis: "last_generation"`), or `usd: null`, `known: false` when the suite was never generated (`basis: "none"`), which is also the case after the variant was removed, since its run is deleted with it, unless another run on the suite's connection recorded its tokens. `arms` lists the refs that use it. It is **not** part of `spendUsd` nor of `mayExceedBudget`: the variant is generated before the start with `POST /benchmarks/suites/:key/generated`.

**Response (200):**
```json
{
  "data": {
    "trials": 498,
    "questions": 83,
    "trialsPerQuestion": 3,
    "spendUsd": { "low": 41.2, "high": 63.9 },
    "costKnown": true,
    "durationSeconds": { "low": 26139, "high": 38112 },
    "budgetUsd": 50,
    "mayExceedBudget": true,
    "perArm": [{ "ref": "arm-1", "label": "openai · gpt-5.5", "provider": "openai", "model": "gpt-5.5", "modelId": null, "modelName": null, "mode": "ontology", "semantics": "gold", "trials": 249, "spendUsd": { "low": 20.6, "high": 31.9 }, "priced": true }],
    "basis": { "source": "pack_defaults", "benchmarkId": null, "benchmarkName": null, "completedAt": null, "description": "...", "profile": { "median": { "promptTokens": 13610, "completionTokens": 4835, "llmCalls": 7, "durationMs": 52488 }, "p90": { "...": 0 }, "sampleTrials": 0 }, "schemaOnlyProfile": null },
    "generation": null
  }
}
```

With a generated arm, `generation` is for example:
```json
{ "cached": false, "needsGeneration": true, "usd": 0.84, "known": true, "basis": "last_generation", "lastCost": { "usd": 0.84, "known": true }, "arms": ["arm-2"] }
```

**Error Cases:** 400 invalid body (including a `schema_only` arm with `semantics: "generated"`), unknown question id or category (`INVALID_BENCHMARK`), `MODEL_NOT_FOUND` or `PROVIDER_NOT_CONFIGURED` for the `modelId` of an arm; 403 (an ontology suite also needs `ontologies:read`); 404 unknown suite or ontology.

##### GET /benchmarks?page=&pageSize=
Benchmarks, newest first (`benchmarks:read`; `pageSize` 1-100, default 20): `{ items, total, page, pageSize, totalPages }`. Each item:

```json
{
  "id": "…", "name": "Nightly", "status": "completed",
  "suiteKey": "knecta-fixture", "suiteVersion": "2", "semanticsState": "factory",
  "arms": [{ "ref": "arm-1", "label": "GPT", "provider": "openai", "model": "gpt-5.5", "modelId": null, "modelName": null, "mode": "ontology", "semantics": "gold" }],
  "progress": { "total": 166, "done": 166, "byVerdict": { "pass": 140, "fail": 20, "error": 2, "skipped": 4 } },
  "budgetUsd": 20, "spentUsd": 12.4, "costKnown": true,
  "topArm": { "ref": "arm-1", "label": "GPT", "accuracy": 0.875, "interval": [0.81, 0.92], "provisional": false },
  "headlineWithheld": false, "headlineWithheldReason": null,
  "ontologyLift": { "points": 23.5 },
  "startedAt": "…", "completedAt": "…", "createdAt": "…"
}
```
`semanticsState` is `factory`, `modified` or `generated` (every ontology arm used the generated variant). `arms[].semantics` is `gold` or `generated` for an ontology arm and `null` for `schema_only`. `arms[].agentMode` is present (`deep_research`) only for a Deep research arm. `arms[].model` is the arm's model, else the provider model of the settings snapshot, else `null`. `arms[].modelId` and `arms[].modelName` are the registered model of the arm and its display name when the benchmark started, `null` for an arm that names a provider; `provider` and `model` are then its provider's type and its name there. `spentUsd` is `null` when nothing of the spend is known. `topArm` is the first arm in ranking order once a trial is judged (live while running); `ontologyLift` is `null` until a schema-only arm and its ontology twin are measured.

##### POST /benchmarks
Start a benchmark (`benchmarks:run`; **201**, status `queued`). Body:

```json
{
  "name": "Release check",
  "suite": "knecta-fixture",
  "categories": ["join_2"],
  "arms": [
    { "provider": "openai", "model": "gpt-5.5", "mode": "ontology", "label": "GPT" },
    { "providerId": "<llm_providers id>", "model": "claude-sonnet-5-6", "mode": "schema_only" },
    { "modelId": "<registered model id>", "mode": "ontology" }
  ],
  "trialsPerQuestion": 3,
  "budgetUsd": 20,
  "trialTimeoutSeconds": 180
}
```
A suite with several connections (`knecta-two-sources`) takes only `mode: "ontology"` arms with gold semantics; a `schema_only` or `generated` arm is 400 `INVALID_BENCHMARK`. `suiteKey` is accepted for `suite`. `suite` is a built-in pack key or **`ontology:<ontologyId>`** (BM.20, spec §4.5): the ontology's active verified queries are the questions (category `verified`, question id = verified query id), the suite version is `vq:` plus a hash of the selected queries, `semanticsState` is `own`. Starting one needs `ontologies:read` as well, at least 5 active verified queries and an ontology built from its current model; `schema_only` arms and `semantics: "generated"` arms are refused (400; there is no frozen schema dump and no generated variant). It works on an ontology switched off for the Data Agent. An arm names either `modelId`, a [registered model](specs/LLM-PROVIDERS.md), or `provider` (type or name) or `providerId`, with an optional `model`; both forms in one arm are 400. The registered model may be off, its provider may not. The benchmark runs on it as it was at the start: settings per step, structured output, prices ([spec §8.1](specs/BENCHMARKS.md#arms-on-a-registered-model-1395)). `label` defaults to the model's display name, or `<provider> · <model>` (plus ` (control)` for `schema_only`); `ref` defaults to `arm-<n>`; `phases` overrides per phase. `semantics` (ontology arms on a built-in suite only): `gold` (the installed model, the default) or `generated` (the suite's generated variant, BM.19; default label gets ` (generated)`); a `schema_only` arm with `generated` is 400. `agentMode` (DA4.15, ontology arms only): `standard` (default) or `deep_research`, which answers each trial in Deep research mode and is graded on the report's primary finding (spec §8.2); a `schema_only` arm with `deep_research` is 400. A research trial takes minutes: raise `trialTimeoutSeconds` for it. `hints` (public packs, spec §4.6): `true` gives every arm, control included, the pack's per-question hint after the question; `false` (default) gives none; recorded in the benchmark config with the pack's `gradingRule`. On a public pack, gold arms and `hints: true` on a pack without hints are 400 `INVALID_BENCHMARK`. Optional `questionIds`, `orderSeed`, `baselineId`. Omitted values take the `benchmarks` settings. The response is the benchmark (as `GET /benchmarks/:id`). Audited as `benchmark.started`.

**Error Cases:** 400 `INVALID_BENCHMARK` (invalid body, unknown question or category, duplicate arm label, more than `benchmarks.maxArms` arms, a `schema_only` or `generated` arm on an ontology suite), `MODEL_NOT_FOUND` (no registered model has the `modelId`) or `PROVIDER_NOT_CONFIGURED` (the provider of an arm is off or not configured); 403 missing `benchmarks:run` (or `ontologies:read` for an ontology suite), or `BENCHMARKS_DISABLED`; 404 unknown suite or ontology; 409 `BENCHMARK_RUNNING` (one is queued or running), `SUITE_NOT_READY`, `SUITE_VERSION_MISMATCH`, `ONTOLOGY_OUT_OF_DATE` (gold arms), `GENERATED_SEMANTICS_NOT_READY` (a generated arm and no ready generated variant: generate it) or `GENERATED_SEMANTICS_STALE` (the variant was made with another suite version, data or settings: regenerate it).

##### GET /benchmarks/:id
The list item plus `trialsPerQuestion`, `questionFilter` (`{ categories }` or `{ questionIds }`; `null` for the whole suite), `errorMessage`, `cancelledAt`, `trialTimeoutSeconds`, `orderSeed`, `hints` (a public pack's hints setting as the config records it, else `null`), `commit`, `semanticsFingerprint`, `baselineId`, `userId`, `settingsSnapshot` and `updatedAt` (`benchmarks:read`). **Error Cases:** 400 not a UUID; 404.

##### GET /benchmarks/:id/trials
Trials in run order (`benchmarks:read`; `pageSize` 1-200, default 50): `{ items, total, page, pageSize, totalPages }`. Filters: `status` (`pending`, `running`, `completed`, `skipped`), `verdict` (`pass`, `fail`, `error`, `skipped`), `arm` (arm ref), `category`, `question` (question id). An item holds ids, arm, trial index, slot, status, verdict, `failureReason`, expected and actual outcome, `durationMs`, `llmCalls`, `costUsd` (`null` when no price was known), `costKnown` and times; no SQL and no result. **Error Cases:** 400 invalid filter; 404.

##### GET /benchmarks/:id/trials/:trialId
One trial (`benchmarks:read`): the list fields plus `checks` (`[{ name, pass, detail }]`), `finalSql` (it can hold warehouse literals), `resultSummary` (`expectedRowCount`, `actualRowCount`, `mismatchKind`: never a result row), `metrics` (spec §8.3), `question` (`text`, `referenceSql`, `expect`, `followUpOf`, `orderMatters`), `siblings` (the same question across arms and attempts: ids and verdicts), `grounding` and `traceAvailable`. `grounding` (BM.27) is `{ datasets: [{ name, needed }], neededKnown, joinPath: [{ from, to, relationship }] | null } | null`: the context pack's datasets with the ones the reference SQL reads marked `needed` (`neededKnown` is `false` when there is no reference SQL, as on an ontology suite), and the join path the resolver returned (`from` the many side; `[]` when every step reads one dataset, `null` when no join plan was recorded). It is read from the trial's stored message metadata only (no LLM call, no warehouse query), holds names only (never a value), and is `null` when nothing was recorded, the trial has no message, or the arm is schema-only (spec §11.5). On an ontology suite `question` is `null` (the text and SQL stay on the ontology's Verified queries tab); a reference SQL that failed is verdict `error`, `failureReason` `reference_error`, with the dry-run or (redacted) execution error in the `reference` check. `trace` (`{ chatId, messageId }`, the full LLM trace) is returned only when the caller also has `data_agent:read`, because prompts can hold value-index values; otherwise it is `null`. **Error Cases:** 404 unknown benchmark, or a trial of another benchmark.

##### GET /benchmarks/:id/trials/:trialId/traces
The full LLM trace of one trial (BM.25, #281). Needs both `benchmarks:read` and `data_agent:read`. Benchmark chats belong to the benchmark system user, so the owner-only `GET /data-agent/chats/:chatId/messages/:messageId/traces` cannot serve them; that route stays owner-only. Returns the same JSON array as that route (ordered by `callIndex`, same fields), for the trial's own chat and message only. Prompts can hold value-index values: treat the response as sensitive; it is never logged. Audited as `benchmark.trace_viewed` (`trialId`, `chatId`, `messageId`, `traceCount`: ids and a count only). Once [trace retention](specs/DATA_AGENT.md#retention) has purged the trial's message, `meta` also carries `purged: true`, `purgedAt` (ISO time) and `retentionDays` (number or null), and `data` is empty (it can still hold the newest rows until a later run). A trial that is not purged has no such keys:

```json
{ "data": [], "meta": { "timestamp": "...", "purged": true, "purgedAt": "...", "retentionDays": 90 } }
```

**Error Cases:** 400 not a UUID; 403 missing either permission; 404 unknown benchmark or trial, a trial with no chat or message (for example a control trial, or one that never ran), or a chat whose `benchmark_id` is not `:id`.

##### GET /benchmarks/:id/scorecard
The scorecard of spec §9 (`benchmarks:read`): computed live while the benchmark is queued or running, cached in `benchmarks.summary` when it ends (recomputed when the cached one is of another format version). `{ format: "benchmark-scorecard", version, computedAt, trialsPerQuestion, progress, health, arms, categories, matrix, notAlwaysPassed, ontologyLift }`; Optional `gradingRule` (`{ name, title, description }`: `knecta`, or a public pack's `bird_ex` or `livesqlbench_soft_ex`) and `hints` (`true`/`false` for a public pack, else `null`) name how the `rows` check graded and whether hints were given. `arms` are in ranking order, each with accuracy, all-trials-pass, reliability score, cost, latency, model calls, recall, guards, failure and error reasons, ranking and per-category figures.

##### GET /benchmarks/:id/export?format=json|csv
Download the scorecard (`benchmarks:read`; default `json`). Sent as an attachment (`Content-Disposition: attachment; filename="benchmark-<id>.<ext>"`), not in the `{ data }` envelope.

- `json`: `{ format: "benchmark-export", version: 1, exportedAt, benchmark, scorecard }`; `scorecard` is exactly `GET /benchmarks/:id/scorecard`, `benchmark` exactly `GET /benchmarks/:id`.
- `csv` (RFC 4180, CRLF): one row per arm (`scope` = `arm`) then one per arm × category (`scope` = `category`). Columns: `scope, arm_ref, arm_label, mode, control, category, rank, tied, provisional, trials, questions, passes, fails, judged, errors, skipped, accuracy, accuracy_low, accuracy_high, all_trials_pass_questions, all_trials_pass_of, all_trials_pass_share, reliability_score, cost_total_usd, cost_median_per_trial_usd, cost_per_correct_usd, cost_at_least, latency_median_ms, latency_p90_ms, time_to_first_text_median_ms, llm_calls_median, retrieval_recall_mean, top_failure_reason, headline_withheld`. Figures are the scorecard's, unchanged; a text cell starting with `=`, `+`, `-` or `@` is prefixed with `'`, as is one of these after `;`, a tab or a line break inside the text.

Rate limited: 20 exports per user per minute (counted over all API processes); over it, **429** `TOO_MANY_REQUESTS` with `Retry-After`. Audited as `benchmark.exported` (`format`, `status`, `arms`, `trials`). **Error Cases:** 400 unknown format; 404; 429.

##### GET /benchmarks/:id/compare?baseline=:otherId
Compare a benchmark with a baseline (`benchmarks:read`; spec §10). Without `baseline`, the benchmark's stored `baselineId` is used.

- Both benchmarks must have the same suite key and version, else **409** `BENCHMARK_SUITE_MISMATCH` (`details` gives both).
- Arms are matched by `ref`, then by label (trimmed, case-insensitive). Arms left over on either side are listed in `unmatchedArms`.
- Each matched arm has deltas overall (`deltas`) and per category (`categories[]`, with `inCurrent` and `inBaseline`). The metrics are `accuracy`, `allTrialsPass`, `reliabilityScore`, `costPerCorrectUsd`, `latencyMedianMs`, `medianLlmCalls` and `contextPackRecall`.
- A delta is `{ kind, higherIsBetter, baseline, current, delta, relativeChange, direction, withinNoise }`:
  - `direction` is `better`, `worse`, `same`, or `not_comparable` when a side has no value.
  - For rates (`kind: "rate"`: accuracy, all trials pass), `withinNoise` means the two Wilson 95% intervals overlap. Both intervals are included.
  - For the other metrics (`kind: "value"`), `withinNoise` means the relative change is under 5%. A change from 0 is never noise.
  - The cost delta also carries `atLeast` for each side.
  - `direction` is the raw sign: show a delta within noise as neutral.
- `flipped.fixed` lists questions that were not all-pass in the baseline and are all-pass now; `flipped.broken` lists the reverse. Each entry is `{ questionId, category, currentTrialId, baselineTrialId }`. Only questions judged on both sides count (`comparedQuestions`).
- `current` and `baseline` each give the id, name, status, suite, `commit`, `semanticsState`, `semanticsFingerprint`, times and `headlineWithheld`.
- `sameCommit` and `sameSemantics` are `null` when a side lacks the value.
- `settingsDifferences` lists the dotted keys of the settings snapshot whose values differ (keys only, never values).

```json
{
  "data": {
    "format": "benchmark-compare", "version": 1,
    "current": { "id": "...", "commit": "def5678", "semanticsState": "modified", "...": "..." },
    "baseline": { "id": "...", "commit": "abc1234", "semanticsState": "factory", "...": "..." },
    "sameCommit": false, "sameSemantics": false,
    "settingsDifferences": ["dataAgent.fastPath.enabled"],
    "arms": [{
      "current": { "ref": "a1", "label": "GPT", "mode": "ontology" },
      "baseline": { "ref": "a1", "label": "GPT", "mode": "ontology" },
      "matchedBy": "ref",
      "deltas": { "accuracy": { "kind": "rate", "baseline": 0.75, "current": 0.9, "delta": 0.15, "direction": "better", "withinNoise": true, "...": "..." }, "...": "..." },
      "categories": [{ "category": "join_2", "inCurrent": true, "inBaseline": true, "deltas": { "...": "..." } }],
      "comparedQuestions": 76,
      "flipped": { "fixed": [{ "questionId": "q12", "category": "join_2", "currentTrialId": "...", "baselineTrialId": "..." }], "broken": [] }
    }],
    "unmatchedArms": { "current": [], "baseline": [] }
  }
}
```

**Error Cases:** 400 not a UUID, `NO_BASELINE` (none given or stored), `INVALID_BASELINE` (the benchmark itself); 404 unknown benchmark or baseline; 409 `BENCHMARK_SUITE_MISMATCH`.

##### PATCH /benchmarks/:id
Remember a baseline: `{ "baselineId": "<uuid>" }`, or `null` to clear it (`benchmarks:run`; **200**, the benchmark as `GET /benchmarks/:id`). The baseline must exist, be another benchmark, and have the same suite key and version. No other field is accepted. Audited as `benchmark.baseline_set` with `baselineId` and `previousBaselineId` only. **Error Cases:** 400 invalid body or `INVALID_BASELINE` (unknown, or the benchmark itself); 404 unknown benchmark; 409 `BENCHMARK_SUITE_MISMATCH`.

##### POST /benchmarks/:id/cancel
Cancel a queued or running benchmark (`benchmarks:run`; **200**, the benchmark). Pending and running trials become `skipped` (`cancelled`), the running trial is stopped and the scorecard cached. Idempotent on a cancelled benchmark. Audited as `benchmark.cancelled`. **Error Cases:** 404; 409 `BENCHMARK_NOT_LIVE` (it completed or failed).

##### DELETE /benchmarks/:id?deleteChats=true
Delete an ended benchmark and its trials (`benchmarks:run`; **204**). With `deleteChats=true` the chats its trials ran in (owned by the benchmark system user) are deleted too; otherwise they stay, unlinked. Audited as `benchmark.deleted` (status, trials, `deleteChats`, `deletedChats`). **Error Cases:** 404; 409 `BENCHMARK_LIVE` (queued or running: cancel it first).

---

### Sample data

The Adventure Works sample that an administrator installs to try Knecta, and removes again. Spec: [SAMPLE-DATA.md](specs/SAMPLE-DATA.md). Both changes run in the background: poll `GET`.

#### GET /sample-data
**Permission:** `system_settings:read`.

| Field | Meaning |
|-------|---------|
| `state` | `not_installed`, `installing`, `ready`, `failed` or `removing` |
| `complete` | Ready, with the ontology ready and all its verified questions |
| `databaseName` | The database on Knecta's own PostgreSQL server |
| `sample` | `key`, `title`, `description`, `tables`, `datasets`, `questions`, `downloadBytes`, `downloadHost`, `sourceUrl`, `licence` |
| `embeddingsAvailable` | Without it, an install leaves out the ontology and the questions |
| `blocker` | `{ code: insufficient_privilege\|database_exists, missing[], adminSql }` or `null`. Read only while not installed or failed; `null` also when it could not be read |
| `progress` | The job view of the latest operation (kind `install` or `remove`), or `null` |
| `errorCode` | Why it failed ([codes](specs/SAMPLE-DATA.md#error-codes)), or `null` |
| `connection`, `semanticModel` | `{ id, name }` or `null` |
| `ontology` | `{ id, name, status }` or `null` |
| `questionsAdded`, `installedAt` | Verified questions on the ontology; time of the first install, or `null` |

#### POST /sample-data/install
**Permissions:** `system_settings:write`, `connections:write`, `semantic_models:write`, `ontologies:write`. No body. Answers **202** with the view above. When the sample is not installed, failed or not complete, it starts and goes on with what is missing. A complete install is returned unchanged.

| Status | Code | When |
|--------|------|------|
| 409 | `SAMPLE_DATA_BUSY` | An install or a removal runs, or its ontology is being built |
| 409 | `DATABASE_EXISTS` | The database or its login exists and the sample did not create it |
| 409 | `INSUFFICIENT_PRIVILEGE` | `details.missing` and `details.adminSql` |
| 409 | `SEMANTIC_MODEL_NAME_TAKEN` | The model must be created and another has its name |
| 429 | `TOKEN_BUDGET_EXCEEDED` | You reached your daily token cap (`details`, `Retry-After`; [AI usage](#ai-usage)). Not when nothing is left to embed, or without an embeddings key |

A refused request creates nothing.

#### DELETE /sample-data
**Permissions:** `system_settings:write`, `connections:delete`, `semantic_models:delete`, `ontologies:delete`. Answers **202** with the view (`removing`); afterwards it is `not_installed`. It deletes the ontology with every person's chats on it and its verified questions, the semantic model, the connection, and the database with its login. It cannot be undone. A failed removal goes on when asked again.

| Status | Code | When |
|--------|------|------|
| 404 | `SAMPLE_DATA_NOT_INSTALLED` | There is nothing to remove |
| 409 | `SAMPLE_DATA_BUSY` | As above |
| 409 | `SAMPLE_DATA_IN_USE` | `details.semanticModels` (others on its connection) and `details.ontologies` (others on its model) |
| 409 | `RUN_IN_PROGRESS` | A semantic model run on it is live |
| 409 | `BENCHMARK_RUNNING` | A benchmark on its ontology is queued or running |

All are checked before anything is removed.

**Audit:** `sample_data.installed`, `sample_data.install_failed` and `sample_data.removed`, with ids, codes and counts only.

---

### Home

#### GET /home/summary
Everything the home page shows, in one request. **Any signed-in user** (JWT or personal access token); no query parameters. Each section is returned only when the caller holds its permission, otherwise it is `null`. A section that fails to compute is `null` too and is named in `sectionErrors`; the request still answers **200**. Connections, semantic models and ontologies are only those you have access to ([Access control](specs/ACCESS-CONTROL.md#10-mcp-home-and-work-in-progress)); `recentChats` is your own chats, those on an ontology you lost included. Sections are computed in parallel with grouped queries, so the number of database queries does not grow with the number of ontologies or chats. A read: no audit entry.

**Response:**
```json
{
  "data": {
    "state": "ready",
    "defaultOntologyId": "7f1c2d9e-0000-4000-8000-000000000001",
    "ontologies": [
      {
        "id": "7f1c2d9e-0000-4000-8000-000000000001",
        "name": "Sales",
        "description": "Orders, customers and revenue",
        "conceptCount": 214,
        "datasetCount": 42,
        "verifiedAnswerCount": 18,
        "valuesRefreshedAt": "2026-01-01T00:00:00.000Z",
        "outOfDate": false
      }
    ],
    "recentChats": [
      {
        "id": "a3b4c5d6-0000-4000-8000-000000000002",
        "name": "Revenue by region",
        "ontologyId": "7f1c2d9e-0000-4000-8000-000000000001",
        "ontologyName": "Sales",
        "ontologyAccess": "ok",
        "updatedAt": "2026-01-01T00:00:00.000Z",
        "lastAnswer": { "status": "answered", "mode": "standard", "verified": true, "caveatCount": 0 }
      }
    ],
    "attention": [
      {
        "kind": "draft_concepts",
        "severity": "info",
        "entityId": "7f1c2d9e-0000-4000-8000-000000000001",
        "entityName": "Sales",
        "at": "2026-01-01T00:00:00.000Z",
        "count": 14
      }
    ],
    "counts": { "connections": 3, "semanticModels": 4, "ontologies": 3, "dataImports": 2 },
    "canCreateConnections": true,
    "setup": null,
    "sectionErrors": []
  },
  "meta": { "timestamp": "2026-01-01T00:00:01.000Z" }
}
```

**Fields:**

| Field | Meaning |
|-------|---------|
| `state` | `ready`: at least one ontology you have access to is ready and available in the Data Agent. `nothing_shared`: you have access to no ontology and lack `ontologies:write`. `new`: you have access to no connection. `setup`: any other case. Not permission gated |
| `defaultOntologyId` | Ontology of the caller's most recently updated chat if it is still in `ontologies`, else the first of `ontologies`, so one without a semantic model only when there is no other or the caller used it; `null` when `ontologies` is empty or `null`. Never an ontology switched off for the Data Agent |
| `ontologies` | Ontologies you have access to, with status `ready` and `dataAgentEnabled`, at most 20, most recently used by the caller first, then those with a semantic model, then by name |
| `ontologies[].conceptCount` | Business concepts; `null` when the ontology has no business model |
| `ontologies[].datasetCount` | `tableCount` of its semantic model (`0` without one) |
| `ontologies[].verifiedAnswerCount` | Verified queries with status `active` |
| `ontologies[].valuesRefreshedAt` | Newest `refreshed_at` of its value-index stats; `null` when it has none or the value index is off (`dataAgent.valueIndex.enabled`) |
| `ontologies[].outOfDate` | `true` only when the ontology recorded a `sourceModelHash` and it differs from the hash of its semantic model now; no recorded hash is never out of date |
| `recentChats` | The caller's own chats, newest first, at most 5; benchmark trial chats (`benchmark_id` set) never appear |
| `recentChats[].lastAnswer` | Outcome of the chat's last assistant message, or `null` for a chat with no answer yet (see below) |
| `recentChats[].ontologyAccess` | `ok`, `none` (you no longer have access to the ontology) or `off` (switched off for the Data Agent, or being deleted) |
| `attention` | At most 5 items, most severe first, then newest (see below) |
| `counts` | `connections`, `semanticModels`, `ontologies` and `dataImports` (your own; every one for an administrator); each `null` without its read permission |
| `canCreateConnections` | Whether you may create a connection, as `canCreate` of `GET /connections` |
| `setup` | Only when `state` is `new` or `setup`, otherwise `null` (see below) |
| `sectionErrors` | Names of sections that failed to compute; each of those is `null` in the response |

**Section permissions:**

| Section | Permission needed | Without it |
|---------|-------------------|------------|
| `state` | none | - |
| `ontologies` | `data_agent:read` and `ontologies:read` | `null` |
| `recentChats` | `data_agent:read` | `null` |
| `attention` | per kind, see below | `[]` when the caller holds none of the permissions |
| `counts.connections` | `connections:read` | `null` |
| `counts.semanticModels` | `semantic_models:read` | `null` |
| `counts.ontologies` | `ontologies:read` | `null` |
| `counts.dataImports` | `data_imports:read` | `null` |
| `setup.connection` | `connections:read` | `null` |
| `setup.run` | `semantic_models:read` | `null` |

##### Attention kinds

Each kind is returned only to a caller holding its permission. That is the permission that can fix it, except for `ontology_needs_treatment`, which everyone who can open the ontology sees; it is the only kind a Viewer gets. The kinds about a semantic model or an ontology with a write or generate permission also need level `edit` on it.

| kind | severity | When | Permission |
|------|----------|------|------------|
| `no_llm_provider` | `error` | Nothing would answer a question: `available` of [`GET /llm/models`](#llm-models) is false | `llm_providers:write` |
| `semantic_model_run_failed` | `error` | The latest run of a semantic model is `failed`, and it started within the last 7 days | `semantic_models:generate` |
| `ontology_failed` | `error` | An ontology has status `failed` | `ontologies:write` |
| `ontology_needs_treatment` | `error` | The latest completed [check-up](#ontology-doctor) of a ready ontology has the verdict `needs_treatment`, acknowledged findings left out. Not while `ontologyDoctor.enabled` is off | `ontologies:read` |
| `ontology_out_of_date` | `warning` | A ready ontology is out of date (as `outOfDate` above). Not returned beside `ontology_needs_treatment` for the same ontology | `ontologies:write` |
| `draft_concepts` | `info` | An ontology has business concepts in review status `draft` | `ontologies:write` |

Item fields: `kind`, `severity`, `entityId` (the semantic model or ontology to fix), `entityName`, `at` (when it happened or last changed) and `count`. `entityId`, `entityName`, `at` and `count` are nullable: `no_llm_provider` has no entity, so all four are `null`; `count` is set for `draft_concepts` (the number of draft concepts) and `ontology_needs_treatment` (the number of open breaking findings; `at` is when that check-up ended), and is `null` for every other kind.

##### lastAnswer

Derived by `deriveLastAnswer` (`apps/api/src/data-agent/utils/derive-last-answer.ts`) from the last assistant message's `status` and `metadata`. It never reads the message text.

| `status` | Message state |
|----------|---------------|
| `running` | The run has not ended (`generating`, `pending`, `streaming`) |
| `stopped` | `cancelled`: the owner stopped the answer (#817) |
| `answered` | `complete` with no `cannotAnswer` and no `error` in the metadata |
| `cannot_answer` | `complete` with `cannotAnswer` in the metadata, or the `no_datasets` end |
| `clarification` | `clarification_needed`: the agent asked questions |
| `failed` | `failed`, `complete` with another `error`, or an unknown status |

`mode` is `standard` unless the metadata marks a research run (`deep_research`). `verified` is `true` only for an `answered` message whose metadata records a verified query used. `caveatCount` is the number of caveats recorded in the metadata.

##### setup

Present only while `state` is `new` or `setup`.

- `step`: `connect` (no connection), `model` (a connection but no ready semantic model) or `ontology` (a ready semantic model but no available ontology).
- `connection`: `{ id, name }` of the newest connection, or `null`.
- `run`: the newest semantic model run still in progress (`pending`, `planning` or `executing`) as `{ id, semanticModelName, status, progress }`, or `null`. `progress` is `{ "done": completedTables, "total": totalTables }` only when the run stored those counts, otherwise `null`; no percentage is ever invented.

##### sectionErrors

Possible values: `state`, `ontologies`, `recentChats`, `attention`, `counts`, `setup`. A failed section is `null` (`setup` too) and listed; the status stays 200. So `ontologies: []` means "none available" and `ontologies: null` with no entry in `sectionErrors` means "not permitted", never a failure shown as a zero. When `state` itself fails, it falls back to `ready` if the `ontologies` section holds an entry, else `setup`.

##### What is never returned or logged

The response never contains a question, an SQL text, a value-index value or a concept description (`description` is the ontology's own description). Logs and span attributes hold ids, kinds, counts, timings and the error class of a failed section, never an error message. One span `home.summary` with a child span per section carries the counts.

**Error Cases:**
- 401 Unauthorized - No valid token

---

### Work in progress

#### GET /jobs/mine
The background jobs the caller started: those that run, and those that ended in the last 24 hours. **Any signed-in user** (JWT or personal access token); no query parameters. The web app polls it. A read: no audit entry. No MCP tool reaches it.

**Response:**
```json
{
  "data": {
    "items": [
      {
        "type": "ontology_build",
        "id": "7f1c2d9e-0000-4000-8000-000000000001",
        "subject": { "kind": "ontology", "id": "7f1c2d9e-0000-4000-8000-000000000001", "name": "Ventas" },
        "progress": {
          "kind": "rebuild",
          "status": "running",
          "percent": 25,
          "stepIndex": 2,
          "stepCount": 5,
          "steps": [{ "key": "load_graph", "state": "done", "done": 42, "total": 42, "errorCode": null }],
          "startedAt": "2026-12-25T10:00:00.000Z",
          "finishedAt": null,
          "updatedAt": "2026-12-25T10:01:30.000Z",
          "startedBy": { "id": "a3b4c5d6-0000-4000-8000-000000000002", "name": "Lucía Herrera" },
          "errorCode": null,
          "canCancel": false,
          "canRetry": false
        },
        "href": "/ontologies/7f1c2d9e-0000-4000-8000-000000000001"
      }
    ],
    "unavailable": []
  },
  "meta": { "timestamp": "2026-12-25T10:01:31.000Z" }
}
```

(`steps` is shortened here.) `items` is newest first by start, at most 20; a job that runs is kept before one that ended. `progress` is the view every job has (`JobProgressView`). `subject.name` is `null` when it is not known any more, or for an ontology or semantic model you no longer have access to. `id` is unique within its `type`: for a build, a deletion and a value index refresh it is the id of the ontology. `href` is the page of the web app that shows the job. A type that cannot be read is named in `unavailable` and its jobs are missing; the request still answers **200**.

| `type` | Job | Listed with | `subject.kind` |
|--------|-----|-------------|----------------|
| `ontology_build` | Creation, rebuild or retry of an ontology | `ontologies:read` | `ontology` |
| `ontology_deletion` | Deletion of an ontology, while it runs or after it stopped | `ontologies:read` | `ontology` |
| `value_refresh` | Refresh of the value index | `ontologies:read` | `ontology` |
| `doctor_check_up` | Check-up a person started | `ontologies:read` | `ontology` |
| `semantic_model_run` | Generation or regeneration of a semantic model | `semantic_models:read` | `semantic_model` |
| `synonym_suggestions` | Synonym suggestions for many fields | `semantic_models:read` | `semantic_model` |
| `semantic_model_deletion` | Deletion of a semantic model, while it runs or after it stopped | `semantic_models:read` | `semantic_model` |
| `data_import_run` | Run of a data import | `data_imports:read` | `data_import` |
| `benchmark_suite` | Install, data reload, restore or uninstall of a built-in suite | `benchmarks:read` | `benchmark_suite` |
| `benchmark_generated` | Generation or removal of a suite's generated semantics | `benchmarks:read` | `benchmark_suite` |
| `benchmark_public_pack` | Install or uninstall of a public pack | `benchmarks:read` | `benchmark_suite` |
| `benchmark_checks` | Component checks of a suite | `benchmarks:read` | `benchmark_suite` |
| `context_file` | Reading a file added to a model's or a draft's [context](#context-files); for a draft `subject.id` is `null` and `href` opens the draft | `semantic_models:read` | `semantic_model` |
| `usage_rebuild` | Rebuild of the [question usage](#usage-rebuild-qu4) of an ontology | `data_agent:diagnostics` | `ontology` |
| `sample_data` | Install or removal of the sample data | `system_settings:read` | `sample_data` |
| `excel_export`, `excel_check`, `excel_import` | Excel workbook job; `href` carries `?excel=<jobId>` | `semantic_models:read` or `ontologies:read`, by subject | `semantic_model` or `ontology` |

- `subject.id` is `null` while the semantic model does not exist yet, and after it was deleted; `name` is then the name given to the run, or `null`.
- For a suite, `subject.id` is its key and `name` its title.
- For the sample data, `subject.id` is the id of its row, which is deleted by a removal: a finished removal is not listed.
- A finished deletion is not listed: its row went with the ontology or the semantic model. The same holds for a finished uninstall of a suite.
- Work on a suite is one job. The generation run, ontology build and deletions it does on the way are listed for nobody, and those rows name no starter: `startedBy` is `null` in the build and the deletion, `createdByUserId` in the run. Their audit entries name the person.
- A benchmark is not listed: it is not a background job of this kind, and its page has its own progress.
- An administrator sees only their own jobs. Scheduled and triggered check-ups, and the value refresh after a build, are listed for nobody. Answers of the Data Agent are not listed.
- Never returned: a question, SQL, a value, a description, a suggestion or the name of a table.

---

### AI usage

Tokens people used and their daily caps. Tokens only, never an amount of money. Spec: [`docs/specs/AI-USAGE.md`](specs/AI-USAGE.md). No MCP tool reaches these routes. Only the export is audited.

**At the daily cap** these routes answer 429 `TOKEN_BUDGET_EXCEEDED` with `details: { limit, used, resetsAt }` and `Retry-After`. No model is called and nothing is created:

- `POST /semantic-models/runs`, `POST /semantic-models/:id/runs`, `POST /semantic-models/:id/suggestions/synonyms`
- `POST /semantic-models/:id/elements/:elementId/suggestions`, `POST /semantic-models/:id/elements/draft`, `POST /semantic-models/:id/dataset-queries/draft`, `POST /semantic-models/:id/domains/suggest`
- `POST /ontologies`, `POST /ontologies/:id/rebuild`, `POST /ontologies/:id/build/retry`, `PUT /ontologies/:id/semantic-model`, `POST /ontologies/:id/business/domains/suggest`
- `POST /sample-data/install`, when it has something to embed
- `POST /llm/providers/:id/test`, `POST /llm/providers/test` when it calls a model, `POST /llm/providers/:id/models/:modelId/test`, `POST /llm/providers/:id/models/test`, and `POST` or `PATCH` of a model with `test: true`
- `POST /data-agent/chats/:chatId/messages/:messageId/stream` (the message ends `failed`)

The MCP tool `ask_question` fails with `budget_exceeded` ([MCP.md](specs/MCP.md)).

A generation run, a synonym job, an ontology build or an install of the sample data that reaches the cap while it runs stops before its next model call with the code `TOKEN_BUDGET_EXCEEDED`. `GET /ontologies/:id/business/search` answers with `mode: "lexical"`. The other business concept routes and every benchmark route are never refused.

#### GET /ai-usage/me/budget
The caller's own daily budget. **Any signed-in user** (JWT or personal access token).

**Response:**
```json
{
  "data": {
    "limit": 2000000,
    "source": "user",
    "used": 1640000,
    "remaining": 360000,
    "resetsAt": "2026-12-26T00:00:00.000Z",
    "warnAtPercent": 80,
    "state": "warning"
  },
  "meta": { "timestamp": "2026-12-25T18:00:00.000Z" }
}
```

| Field | Description |
|-------|-------------|
| `limit` | The cap that applies: the user's own (`dailyTokenCap`), else the default (`aiUsage.defaultDailyTokenCap`), else `null` (no limit) |
| `source` | Where it comes from: `user`, `default` or `none` |
| `used` | Tokens counted toward the cap today, a UTC day. Benchmarks do not count |
| `remaining` | `limit` minus `used`, never below 0; `null` without a limit |
| `resetsAt` | The next 12:00 AM UTC, when the count starts again |
| `warnAtPercent` | The warning level (`aiUsage.warnAtPercent`) |
| `state` | `none` without a limit; `ok`; `warning` from `warnAtPercent` of the limit; `reached` at the limit |

#### GET /ai-usage/users/:userId/budget
The budget of one user, in the same shape. **Permission:** `ai_usage:read` (Admin only). A personal access token works.

**Error Cases:**
- 400 Bad Request - `userId` is not a UUID
- 403 Forbidden - Without `ai_usage:read`
- 404 Not Found - Unknown user

#### GET /ai-usage/summary
The usage of everyone, or of one person with `userId`. **Permission:** `ai_usage:read` (Admin only). A personal access token works.

**Query Parameters** (also of `me`, `users` and `export`, where they say so):

| Parameter | Type | Description |
|-----------|------|-------------|
| `from`, `to` | `YYYY-MM-DD` | UTC days, both included. Default: `to` is today and `from` 29 days before `to`. At most 366 days, none before 2000-01-01 |
| `userId` | uuid | One person. `summary` and `export` only |
| `feature` | string | A code of [Features](specs/AI-USAGE.md#features) |
| `model` | string | The exact name of a model, at most 100 characters |

**Response** (`byDay` cut to its last item):
```json
{
  "data": {
    "from": "2026-12-24",
    "to": "2026-12-25",
    "historyStartsOn": null,
    "totals": { "calls": 3, "inputTokens": 68000, "cachedInputTokens": 17000, "outputTokens": 7500, "reasoningTokens": 2700, "embeddingTokens": 40, "totalTokens": 95240 },
    "previousTotalTokens": 0,
    "byDay": [
      { "date": "2026-12-25", "calls": 2, "inputTokens": 30000, "cachedInputTokens": 8000, "outputTokens": 3500, "reasoningTokens": 1200, "embeddingTokens": 40, "totalTokens": 42740 }
    ],
    "byFeature": [
      { "feature": "deep_research", "calls": 1, "totalTokens": 52500, "countsTowardCap": true },
      { "feature": "data_agent", "calls": 2, "totalTokens": 42740, "countsTowardCap": true }
    ],
    "byModel": [
      { "provider": "anthropic", "model": "claude-sonnet-5-6", "displayName": "Careful", "providerName": "Anthropic", "kind": "chat", "calls": 1, "totalTokens": 52500 },
      { "provider": "openai", "model": "gpt-5-mini", "displayName": null, "providerName": null, "kind": "chat", "calls": 1, "totalTokens": 42700 },
      { "provider": "openai", "model": "text-embedding-3-small", "displayName": null, "providerName": null, "kind": "embedding", "calls": 1, "totalTokens": 40 }
    ],
    "activeUsers": 1,
    "totalUsers": 2,
    "capsToday": { "reached": 0, "warning": 1 },
    "person": {
      "userId": "00000000-0000-4000-8000-000000000001",
      "email": "lucia.fernandez@example.com",
      "displayName": "Lucía Fernández",
      "budget": { "limit": 50000, "source": "user", "used": 42740, "remaining": 7260, "resetsAt": "2026-12-26T00:00:00.000Z", "warnAtPercent": 80, "state": "warning" },
      "daysAtCap": 1
    }
  },
  "meta": { "timestamp": "2026-12-25T18:00:00.000Z" }
}
```

| Field | Description |
|-------|-------------|
| `historyStartsOn` | The day of the oldest recorded usage, when `from` is before it; else `null` |
| `totals` | Calls and tokens. The five token types never overlap, and their sum is `totalTokens`, here and in every item |
| `previousTotalTokens` | The period of the same length right before `from`, with the same filters |
| `byDay` | Every day of the period, days without usage included |
| `byFeature`, `byModel` | Most tokens first. `countsTowardCap` is false for benchmarks and for calls of no known feature |
| `byModel[].displayName`, `providerName` | The registered model of today with this provider type and name, and its provider's name. `null` when none, or more than one, matches, and for embeddings |
| `activeUsers` | People with at least one call that matches the filters |
| `totalUsers` | Active accounts |
| `capsToday` | People at their cap, and past the warning level, today. No filter narrows it |
| `person` | Only with `userId`, else `null`. `daysAtCap`: the days of the period on which the tokens counted toward the cap reached the cap of today; 0 without a cap |

**Error Cases:**
- 400 Bad Request - A day that does not exist, `from` after `to`, more than 366 days, an unknown `feature`, a `userId` that is not a UUID
- 403 Forbidden - Without `ai_usage:read`
- 404 Not Found - Unknown `userId`

#### GET /ai-usage/users
The usage by person, most tokens first. **Permission:** `ai_usage:read` (Admin only). A personal access token works. Takes `from`, `to`, `feature` and `model` as above, `page` (default 1) and `pageSize` (default 25, at most 100). People without usage in the period are not listed. The calls without a person (a deleted user, or a call nobody started) are one last item with `userId`, `email` and `displayName` `null`.

**Response:**
```json
{
  "data": {
    "items": [
      {
        "userId": "00000000-0000-4000-8000-000000000001",
        "email": "lucia.fernandez@example.com",
        "displayName": "Lucía Fernández",
        "calls": 3,
        "inputTokens": 68000,
        "cachedInputTokens": 17000,
        "outputTokens": 7500,
        "reasoningTokens": 2700,
        "embeddingTokens": 40,
        "totalTokens": 95240,
        "today": { "used": 42740, "limit": 50000, "state": "warning" }
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 25,
    "totalPages": 1
  },
  "meta": { "timestamp": "2026-12-25T18:00:00.000Z" }
}
```

`today` has the `used`, `limit` and `state` of the person's budget. No filter narrows it.

**Error Cases:** 400 as `summary`, or a bad `page` or `pageSize`; 403 without `ai_usage:read`.

#### GET /ai-usage/export
Downloads the usage as a file. **Permission:** `ai_usage:read` (Admin only). A personal access token works. Takes `from`, `to`, `userId`, `feature` and `model` as `summary`, and:

| Parameter | Values | Default |
|-----------|--------|---------|
| `detail` | `daily` (one row per person and day), `daily_feature_model` (also per feature, provider and model), `calls` (one row per model call, newest first, at most 100,000) | `daily` |
| `format` | `csv`, `json` | `csv` |

The columns are in [The export file](specs/AI-USAGE.md#the-export-file). The file holds token counts only: no prompt, answer or question.

**Response:** an attachment named `knecta-ai-usage-<detail>-<from>-to-<to>.<csv|json>`, not in the `{ data }` envelope, streamed, with `Cache-Control: no-store` and:

| Header | Description |
|--------|-------------|
| `X-AI-Usage-Count` | Rows in the file |
| `X-AI-Usage-Total` | Rows that matched |
| `X-AI-Usage-Truncated` | `true` when more rows matched than the file holds (`calls` only), else `false` |

```csv
date,user_email,calls,input_tokens,cached_input_tokens,output_tokens,reasoning_tokens,embedding_tokens,total_tokens
2026-12-25,lucia.fernandez@example.com,2,30000,8000,3500,1200,40,42740
```

```json
{
  "from": "2026-12-25",
  "to": "2026-12-25",
  "detail": "daily",
  "generatedAt": "2026-12-25T18:00:00.000Z",
  "filters": { "userId": null, "feature": null, "model": null },
  "truncated": false,
  "rows": [
    { "date": "2026-12-25", "userEmail": "lucia.fernandez@example.com", "calls": 2, "inputTokens": 30000, "cachedInputTokens": 8000, "outputTokens": 3500, "reasoningTokens": 1200, "embeddingTokens": 40, "totalTokens": 42740 }
  ]
}
```

Audited as `ai_usage.exported` with the detail, the format, the filters and the number of rows.

**Error Cases:**
- 400 Bad Request - As `summary`, or an unknown `detail` or `format`
- 403 Forbidden - Without `ai_usage:read`
- 404 Not Found - Unknown `userId`
- 429 Too Many Requests - `TOO_MANY_REQUESTS`: more than 20 exports by one person in a minute; `Retry-After` says when to try again

#### GET /ai-usage/me
The caller's own usage. **Any signed-in user** (JWT or personal access token). Takes `from`, `to`, `feature` and `model` as above and ignores `userId`. The response is the one of `summary` for the caller only, without `activeUsers`, `totalUsers`, `capsToday` and `person`, and with `budget` as in `GET /ai-usage/me/budget`.

**Error Cases:** 400 as `summary`.

---

### Health

**Public endpoints** - Used for Kubernetes liveness/readiness probes.

#### GET /health
Full health check of the database and Neo4j. Equivalent to GET /health/ready.

**Response:**
```json
{
  "data": {
    "status": "ok",
    "info": { "database": { "status": "up" }, "neo4j": { "status": "up" } },
    "error": {},
    "details": { "database": { "status": "up" }, "neo4j": { "status": "up" } },
    "timestamp": "2024-01-01T00:00:00.000Z"
  },
  "meta": { "timestamp": "2024-01-01T00:00:00.000Z" }
}
```

**Error Cases:**
- 503 Service Unavailable - A dependency check failed. The body is the [error response](#error-response), with the dependencies in `details`:

```json
{
  "statusCode": 503,
  "code": "ERROR",
  "message": "An unexpected error occurred",
  "timestamp": "2024-01-01T00:00:00.000Z",
  "path": "/api/health/ready",
  "details": { "database": { "status": "up" }, "neo4j": { "status": "down" } }
}
```

---

#### GET /health/live
Liveness check - always returns 200 if service is running.

**Response:**
```json
{
  "data": {
    "status": "ok",
    "timestamp": "2024-01-01T00:00:00.000Z"
  },
  "meta": { "timestamp": "2024-01-01T00:00:00.000Z" }
}
```

---

#### GET /health/ready
Readiness check of the database and Neo4j.

**Response:** as `GET /health`.

**Error Cases:**
- 503 Service Unavailable - As for `GET /health`. The health routes are public: a dependency that is down has a fixed `message` (`The database did not answer`, `The graph database did not answer`), never the text of the error
- 503 Service Unavailable - The process was told to stop and is finishing its answers (`SHUTDOWN_DRAIN_SECONDS` above 0, #1405): `message` `The server is stopping`, `details` `{ "shutdown": { "status": "down" } }`. `GET /health/live` stays 200 and requests are still served

---

### About

#### GET /admin/about
Deployed version information. The git commit is the version; there is no product version.

**Requires:** `system_settings:read` permission (Admin)

**Response:**
```json
{
  "data": {
    "api": {
      "commit": "3f2c9a1e8b7d6c5f4a3b2c1d0e9f8a7b6c5d4e3f",
      "commitShort": "3f2c9a1",
      "ref": "main",
      "builtAt": "2026-01-01T00:00:00.000Z",
      "startedAt": "2026-01-01T00:05:00.000Z",
      "uptimeSeconds": 3600,
      "nodeVersion": "v20.11.0",
      "environment": "production"
    },
    "database": {
      "status": "up",
      "latestMigration": "20260101000000_add_table",
      "appliedMigrations": 42
    },
    "repository": {
      "url": "https://github.com/marinoscar/Knecta",
      "commitUrl": "https://github.com/marinoscar/Knecta/commit/3f2c9a1e8b7d6c5f4a3b2c1d0e9f8a7b6c5d4e3f"
    }
  },
  "meta": { "timestamp": "2026-01-01T01:05:00.000Z" }
}
```

`commit`, `commitShort`, `ref`, `builtAt`, `latestMigration`, `appliedMigrations` and `commitUrl` are `null` when unknown (for example an image built without the build args). `database.status` is `up` or `down`. No secrets, host names or connection strings are returned.

**Build args:** the values come from the Docker build args `GIT_SHA`, `GIT_REF` and `BUILD_TIME` (API environment `KNECTA_GIT_SHA`, `KNECTA_GIT_REF`, `KNECTA_BUILD_TIME`), set by `infra/deploy/update.sh` and CI.

**Error Cases:**
- 401 Unauthorized - No valid token
- 403 Forbidden - Missing `system_settings:read`

#### GET /admin/auth-status
The deployment's sign-in configuration (this route only reads) (epic #381, AUTH.10). Shown on the Authentication admin page (`/admin/settings/authentication`).

**Requires:** `system_settings:read` permission (Admin)

**Response:**
```json
{
  "data": {
    "methods": {
      "password": { "enabled": true, "setting": true, "forced": false, "canSwitch": false },
      "google": { "enabled": true, "variable": "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET" },
      "microsoft": { "enabled": false, "variable": "MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET" }
    },
    "users": { "total": 12, "withPassword": 5, "withSso": 8, "locked": 1, "mustChange": 2, "passwordOnly": 3 },
    "initialAdmin": { "email": "admin@example.com", "method": "password", "state": "set_up" }
  },
  "meta": { "timestamp": "2026-12-21T12:00:00.000Z" }
}
```

- `methods.password`: `enabled` is the effective state; `setting` is the stored `auth.password.enabled`; `forced` is true when no single sign-on provider is configured; `canSwitch` is true only when the caller is the super administrator.
- `methods.google`, `methods.microsoft`: on when both their client id and secret are set; `variable` names them.
- `users`: `total` users; `withPassword` users with a password; `passwordOnly` users with a password and no single sign-on identity; `withSso` users with a Google or Microsoft identity (a user can count in both); `locked` passwords locked now (`locked_until` in the future); `mustChange` passwords that must be changed at next sign-in.
- `initialAdmin`: `email` is `INITIAL_ADMIN_EMAIL` (lower case) or `null`; `method` is `INITIAL_ADMIN_AUTH` (`sso` or `password`); `state` is `not_created` (no user with that email yet), `temporary_password` (the user's password must still be changed) or `set_up`.

Never returns a password, a hash or any credential row; counts come from the credential service.

**Error Cases:**
- 401 Unauthorized - No valid token
- 403 Forbidden - Missing `system_settings:read`

#### PUT /admin/auth/password-sign-in
Switch email and password sign-in on or off.

**Requires:** `system_settings:write`, the signed-in user's web session, and the caller must be the super administrator (the active user with the Admin role whose email equals `INITIAL_ADMIN_EMAIL`, case-insensitive).

**Request:**
```json
{ "enabled": true }
```

**Response (200):**
```json
{ "data": { "enabled": true, "effective": true, "forced": false } }
```
`enabled` is the stored setting, `effective` the setting or forced on, `forced` true when no single sign-on provider is configured. Existing sessions are not revoked; once off, the password routes answer 404.

**Error Cases:**
- 400 - Body is not `{ enabled: boolean }`
- 403 `WEB_SESSION_REQUIRED` - Called with a personal access token
- 403 `SUPER_ADMIN_REQUIRED` - The caller is not the super administrator
- 403 - Missing `system_settings:write`
- 409 `NO_OTHER_SIGN_IN_METHOD` - Turning off while no single sign-on provider is configured
- 409 `WOULD_LOCK_OUT_SUPER_ADMIN` - Turning off while the caller has no single sign-on identity

Audit: `auth.password_sign_in_switched` (`enabled`, `previous`), when the value changes.

---

## HTTP Status Codes

| Code | Description |
|------|-------------|
| 200 | OK - Request successful |
| 201 | Created - Resource created successfully |
| 204 | No Content - Request successful, no response body |
| 400 | Bad Request - Invalid request format or validation error |
| 401 | Unauthorized - Missing or invalid authentication token |
| 403 | Forbidden - Insufficient permissions or user disabled |
| 404 | Not Found - Resource not found |
| 409 | Conflict - Resource already exists or version mismatch (optimistic concurrency) |
| 410 | Gone - Resource no longer available (e.g., revoked or expired share link) |
| 413 | Payload Too Large - The request body or the uploaded file is over the route's limit |
| 415 | Unsupported Media Type - An uploaded file type is not allowed |
| 423 | Locked - Password sign-in is locked |
| 429 | Too Many Requests - A rate limit was reached |
| 502 | Bad Gateway - A model or embedding call failed |
| 422 | Unprocessable Entity - The request is well formed but the resulting document is invalid (for example `details.problems`) |
| 428 | Precondition Required - `If-Match` is required |
| 500 | Internal Server Error - Server error occurred |
| 503 | Service Unavailable - Service temporarily unavailable |
| 504 | Gateway Timeout - The request took too long and was stopped (`REQUEST_TIMED_OUT`) |

---

## Error Codes

The common codes; routes with their own codes list them in their sections.

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `UNAUTHORIZED` | 401 | No valid token (missing, invalid or expired) |
| `FORBIDDEN` | 403 | Missing permission, or the user is disabled |
| `NOT_FOUND` | 404 | Requested resource not found |
| `BAD_REQUEST` | 400 | Invalid request, schema validation included (`details.fields`, see [Error Response](#error-response)) |
| `VALIDATION_ERROR` | 400 | Invalid body on some benchmark suite and public pack routes |
| `ONTOLOGY_NOT_AVAILABLE` | 409 | The ontology is switched off for the Data Agent, or being deleted |
| `ONTOLOGY_ACCESS_REMOVED` | 403 | You no longer have access to the ontology of your chat |
| `PAYLOAD_TOO_LARGE` | 413 | Request body over the route's transport limit |
| `FILE_TOO_LARGE` | 413 | A storage upload over the size limit |
| `FILE_TYPE_NOT_ALLOWED` | 415 | A storage upload of an unknown or not allowed type |
| `FILE_SIZE_MISMATCH` | 400 | A completed resumable upload does not have the declared size |
| `CONTEXT_EXCEEDS_MODEL_WINDOW` | 422 | What a call reads of a semantic model's generation context does not fit the model |
| `CONTEXT_FILE_NOT_FOUND` | 404 | No such [context file](#context-files), or another person's unsaved one |
| `CONTEXT_FILE_LIMIT` | 409 | A model takes at most 50 context files; a `PUT` counts again when it saves |
| `CONTEXT_SECTION_NOT_FOUND` | 404 | The section of a context was split again or removed |
| `QUERY_HISTORY_DISABLED` | 409 | An administrator has query history off for all connections |
| `QUERY_HISTORY_NOT_SUPPORTED` | 422 | The connection type has no query history |
| `CONTEXT_FILE_READING` | 409 | `PUT .../context` or `POST .../context/impact` of a model names a file that is still being read, or a run is started from a draft with such a file |
| `DRAFT_NOT_FOUND` | 404 | No such [draft](#drafts-of-new-models), or another person's |
| `DRAFT_LIMIT` | 409 | A person keeps at most 10 drafts |
| `DRAFT_INCOMPLETE` | 400 | A run from a draft without a name or a table |
| `DRAFT_CHANGED` | 409 | The draft changed while its run was checked |
| `CONNECTION_NOT_CHOSEN` | 400 | A draft has a table of a connection that is not in its `connectionIds` |
| `RUN_NOT_RETRYABLE` | 409 | `fromRunId` names a run that did not fail or get cancelled, or one of an existing model |
| `UNSUPPORTED_TYPE` | 422 | A file type Knecta does not read as context |
| `REQUEST_TIMED_OUT` | 504 | The request waited more than 50 seconds for a data source or a model and was stopped; see [Requests that take too long](#requests-that-take-too-long) |
| `CONFLICT` | 409 | Resource already exists or version mismatch (also a failed `If-Match` on settings) |
| `BENCHMARK_RUNNING` | 409 | A benchmark on the suite is queued or running |
| `SUITE_BUSY` | 409 | The benchmark suite is being installed, reloaded or restored |
| `BENCHMARK_LIVE` | 409 | The benchmark is queued or running (delete) |
| `BENCHMARK_NOT_LIVE` | 409 | The benchmark already completed or failed (cancel) |
| `SUITE_NOT_READY` | 409 | The suite is not installed and ready (start) |
| `SUITE_VERSION_MISMATCH` | 409 | The installed suite version differs from the pack: restore it (start) |
| `ONTOLOGY_OUT_OF_DATE` | 409 | The suite's ontology was not built from its current semantic model: rebuild it (start) |
| `GENERATED_SEMANTICS_NOT_READY` | 409 | An arm uses generated semantics and the suite has no ready generated variant (start) |
| `GENERATED_SEMANTICS_NOT_SUPPORTED` | 409 | The suite reads several connections: it is measured with its gold semantics only (generate) |
| `GENERATED_SEMANTICS_STALE` | 409 | The generated variant was made with another suite version, data or settings: regenerate it (start) |
| `INVALID_BENCHMARK` | 400 | Invalid benchmark body, unknown question or category, duplicate arm label, too many arms |
| `PROVIDER_NOT_CONFIGURED` | 400 | An arm's LLM provider is not configured or not enabled |
| `BENCHMARKS_DISABLED` | 403 | `benchmarks.enabled` is off in the system settings |
| `FEEDBACK_DISABLED` | 403 | `dataAgent.feedback.enabled` is off: no rating can be saved |
| `HISTORY_VERSION_NOT_FOUND` | 404 | The change history does not have this version: never recorded, or removed by retention |
| `HISTORY_ELEMENT_NOT_FOUND` | 404 | The change history does not have this element |
| `HISTORY_UNREADABLE` | 409 | A version of the change history cannot be read back exactly, so it is not shown or restored |
| `RESTORE_ELEMENT_ABSENT` | 409 | The element did not exist at that version |
| `RESTORE_NOTHING_TO_CHANGE` | 409 | It is already as it was at that version |
| `RESTORE_REFERENCE_MISSING` | 409 | The old element names something that does not exist now; `details.missing` has the names |
| `RESTORE_NAME_TAKEN` | 409 | Another element now has the old name |
| `RESTORE_INVALID` | 422 | The result of the restore would not be valid; see `details.problems` |
| `PIN_NAME_INVALID` | 422 | The name of a version is not 1 to 120 characters, or has a control character |
| `ANSWER_OUTSIDE_HISTORY` | 404 | The answer is older than the history that Answers shows and no review keeps it |
| `ANSWER_ALREADY_VERIFIED` | 409 | An active verified query was already saved from this answer; `details.verifiedQueryId` is that one (create a verified query, or enable one) |
| `TOO_MANY_REQUESTS` | 429 | Rate limit reached (benchmark export, Ontology Doctor export, password sign-in, diagnostics download, the Answers routes); see `Retry-After` |
| `TOKEN_BUDGET_EXCEEDED` | 429 | The person reached their daily token cap; `details` has `limit`, `used` and `resetsAt`, and `Retry-After` the seconds until then. See [AI usage](#ai-usage) |
| `INVALID_CREDENTIALS` | 401 | Password sign-in failed (unknown email, wrong password, disabled user, not on the allowlist, no password set; one answer for all) |
| `INVALID_CURRENT_PASSWORD` | 401 | The current password in `POST /auth/password/change` is wrong |
| `REAUTH_REQUIRED` | 401 | A password change without the current password, from a session that signed in more than 10 minutes ago |
| `NO_REFRESH_TOKEN` | 401 | `POST /auth/logout-others` without the refresh cookie |
| `ACCOUNT_LOCKED` | 423 | Password sign-in is locked; `details.retryAfterSeconds` |
| `PASSWORD_POLICY` | 400 | The password fails the policy; `details.failures` (`too_short`, `too_long`, `common`, `same_as_email`, `same_as_current`) and `details.minLength` |
| `USE_CHANGE_PASSWORD` | 400 | An administrator used the set-password route on their own account |
| `SUPER_ADMIN_REQUIRED` | 403 | Only the super administrator may switch password sign-in |
| `NO_OTHER_SIGN_IN_METHOD` | 409 | Password sign-in cannot be turned off: no single sign-on provider |
| `WOULD_LOCK_OUT_SUPER_ADMIN` | 409 | Password sign-in cannot be turned off: the super administrator has no single sign-on identity |
| `USE_SIGN_IN_METHOD_ROUTE` | 400 | A system-settings write tried to change `auth.password.enabled` |
| `CONNECTION_CREATION_RESTRICTED` | 403 | You may not create a connection, test unsaved settings or change a setting ([access](#access-to-a-connection)) |
| `PUBLIC_LINKS_DISABLED` | 403 | `access.publicChatLinks.enabled` is off: no public link can be made |
| `CONNECTION_PASSWORD_REQUIRED` | 400 | The destination of a connection changes and its stored password is not sent again; not reachable until others than administrators may create connections |
| `ACCESS_LEVEL_REQUIRED` | 403 | You can see the item, but the route needs a higher level; `details.required`, `details.level` (see [Sharing](#sharing)). Without any access the answer is 404, as for an unknown id |
| `LEVEL_NOT_ALLOWED` | 422 | A connection cannot be shared with `edit` |
| `SUBJECT_NOT_FOUND` | 422 | No group, or no active user, has the id to share with |
| `SUBJECT_IS_OWNER` | 422 | The person to share with owns the item |
| `OWNER_NOT_ALLOWED` | 422 | The new owner is not an active user whose role has the write permission of the item |
| `GRANT_NOT_FOUND` | 404 | The item is not shared by a grant with this id |
| `GROUP_NOT_FOUND` | 404 | No group with this id |
| `GROUP_NAME_TAKEN` | 409 | Another group has the name, without regard to letter case |
| `USERS_NOT_FOUND` | 422 | A member list of a group names users that do not exist; `details.userIds` |
| `INVALID_ROLE` | 400 | Unknown role in `POST /users` or `POST /users/invitations` |
| `USER_EXISTS` | 409 | A user (or invitation) with this email exists |
| `NO_PASSWORD` | 409 | Unlock or require-password-change on a user without a password |
| `PASSWORD_CHANGE_REQUIRED` | 403 | The session must choose a new password first (`pcr`); only the routes in "Forced password change" answer |
| `WEB_SESSION_REQUIRED` | 403 | The route needs the signed-in user's web session; a personal access token is refused |
| `OSSIE_SCHEMA_INVALID` | 422 | A semantic model does not conform to the Ossie 0.1.1 JSON Schema; `details.problems` lists `{ pointer, message }` |
| `RELATIONSHIP_NOT_PROVEN` | 409 | A relationship whose check failed would be accepted; `details.keys` |
| `UNPROCESSABLE_ENTITY` | 422 | The resulting document is invalid; see `details.problems` |
| `PRECONDITION_REQUIRED` | 428 | `If-Match` header required |
| `DOMAIN_NAME_INVALID` | 422 | A domain name is empty, over 60 characters or `Unassigned` |
| `CONCEPTS_NOT_FOUND` | 422 | `domains/assign` names concepts the ontology lacks; `details.unknown` |
| `DOMAIN_NOT_FOUND` | 404 | `domains/describe`, `domains/rename` or `domains/remove` names a domain that is neither listed nor named |
| `DOMAIN_EXISTS` | 409 | `POST domains` with the name of a domain; `details.domain` |
| `DOMAIN_DESCRIPTION_TOO_LONG` | 422 | A domain description is over 1,000 characters |
| `DOMAIN_UNCHANGED` | 400 | `domains/rename` with the same name twice |
| `PROVIDER_NAME_TAKEN` | 409 | Another LLM provider has this name (create, update) |
| `PROVIDER_NOT_AVAILABLE` | 409 | The LLM provider named by its id is switched off or was deleted |
| `MODEL_NOT_AVAILABLE` | 403, 400 | A question names a model you cannot use, or that does not exist (403); the same for `defaultModelId` of your settings (400) |
| `LLM_NOT_CONFIGURED` | 409 | `domains/suggest` needs a model call and no LLM provider is configured |
| `RATE_LIMITED` | 429 | More than 10 domain suggestions, 20 dataset query tests (`from-query`, and a replace that changes a dataset's query, count as tests) or 20 dataset query drafts a minute by one user, or more than 60 searches of `GET /access/subjects`; `details.retryAfterSeconds` |
| `DOCTOR_DISABLED` | 403 | `ontologyDoctor.enabled` is off in the system settings |
| `ONTOLOGY_BUILDING` | 409 | The ontology is being built (check-up start, ontology delete) |
| `ONTOLOGY_DELETING` | 409 | The ontology is being deleted: a second delete, or a write, build or check-up of it (see [A `deleting` ontology](#a-deleting-ontology)) |
| `ONTOLOGY_NO_SEMANTIC_MODEL` | 409 | The ontology has business concepts only, and the request needs a semantic model (see [an ontology without a semantic model](#an-ontology-without-a-semantic-model)) |
| `ONTOLOGY_HAS_SEMANTIC_MODEL` | 409 | `PUT /ontologies/:id/semantic-model` on an ontology that has one |
| `CONCEPT_ALREADY_CONNECTED` | 409 | `mappings/apply` names concepts that have a mapping; `details.concepts` |
| `MAPPINGS_INVALID` | 422 | `mappings/apply` names something that does not exist or does not fit; `details.problems` |
| `CHOICES_NOT_FOUND` | 422 | `mapping-suggestions` has a choice for an unknown concept or dataset; `details` |
| `DELETION_RUNNING` | 409 | `deletion/continue` (ontology or semantic model) while the deletion runs |
| `SEMANTIC_MODEL_DELETING` | 409 | The semantic model is being deleted: a second delete, or a write, run or AI step on it, or an ontology created from it |
| `RUN_IN_PROGRESS` | 409 | A run of the semantic model is pending or running (delete, regeneration, removal of a benchmark suite, its generated variant or a pack); `details.runId` |
| `SEMANTIC_MODEL_IN_USE` | 409 | A semantic model with ontologies is not deleted; `details.ontologies` lists `{ id, name }` |
| `DOCTOR_RUNNING` | 409 | A check-up of the ontology is already queued or running |
| `DOCTOR_NOT_LIVE` | 409 | The check-up has already ended (cancel) |
| `DOCTOR_NOT_COMPLETED` | 409 | The check-up is live, failed or was cancelled, so it cannot be exported |

### Requests that take too long

A route that waits for a data source or a model has 50 seconds. After that it answers 504 `REQUEST_TIMED_OUT`, its statements and model calls are cancelled where the provider supports it, and **nothing was changed**. Try again, with less at once if you can.

- **A write is never cut off unseen.** Once the route has started to save, it answers with the result of the write, not with this code.
- **Routes:** connection tests, schema discovery and the catalog; the LLM provider test; on a semantic model, `PATCH`, reading or reviewing one element, `elements/bulk`, applying or dismissing a regenerated version, saving the generation context, its `impact`, starting a regeneration, `import` (into a model, or a new one from a file), `validate`, `drift`, `tables/available`, `elements/from-table`, adding, replacing, checking, rechecking and remapping an element, `columns`, the dataset query test and draft, and every AI suggestion or draft; verified queries (create, update, validate); answer reviews (`PUT`); and the business layer routes that write, search, suggest domains or read a slice.
- The API reference (`/api/docs`) lists the 504 on each of them.
- Work that takes longer (a build, a generation run, a check-up) answers at once and goes on in the background.

---

## Rate Limits

> **Note:** There is no global rate limiter in the application; only the routes below (and those whose sections state a limit) are limited. Consider adding `@nestjs/throttler` or Nginx rate limiting before production deployment.

Limits are counted over all API processes. Limited routes include `POST /api/auth/login` (10 per client address per minute), `POST /api/oauth/register` (20 per IP per hour), `GET /api/benchmarks/:id/export` (20 per user per minute) the two owner diagnostics downloads (20 per user per minute, shared), the administrator diagnostics export and the two Answers downloads (10 per user per minute, one shared count), the administrator single-answer download (20 per user per minute), the Answers list and summary (120 per user per minute each) and one answer on the Answers routes (20 per user per minute); these answer 429 with `Retry-After`. The catalog and the [change history](#change-history-ch5) routes (120 per user per minute, a comparison 60, a restore of one element 30, of a whole model or layer 10), the Ontology Doctor export (20), business search (60), the search for people and groups (`GET /api/access/subjects`, 60 per user per minute), the access review export (10 per user per minute) and several semantic model AI, test, check, drift and catalog routes are limited too; see their sections. Password sign-in is also locked per email after repeated failures (423 `ACCOUNT_LOCKED`).

**Recommended limits:**

| Endpoint Pattern | Recommended Limit | Window |
|------------------|-------------------|--------|
| `/api/auth/*` | 10 requests | 1 minute |
| `/api/allowlist` (POST) | 30 requests | 1 minute |
| `/api/system-settings` (PUT/PATCH) | 30 requests | 1 minute |
| All other endpoints | 100 requests | 1 minute |

---

## API reference page and OpenAPI document

- **API reference:** http://localhost:8319/api/docs
- **Machine-readable document:** http://localhost:8319/api/openapi.json

The page lets you browse the endpoints, see request schemas and try calls. Knecta serves the page and its files itself. It uses no outside service, proxy, telemetry or AI feature, so the browser talks to Knecta only.

To try a call:

1. Under **Authentication**, enter your token without `Bearer`. `personal-access-token` is preselected.
2. Open an operation, click **Test**, then **Send**.

The token stays in the page's memory only. It is gone after a reload.

There are two bearer schemes:

- `personal-access-token` (recommended): a `pat_...` token from **Settings → Access tokens**.
- `web-session`: the short-lived access token (JWT) of a signed-in session. Only the operations that refuse a personal access token need it.

In both, enter the value without `Bearer`; the scheme adds it.

Each operation lists the schemes it accepts. An operation that needs permissions lists them in its text (**Required permissions**) and in `x-required-permissions`. Both come from `@Auth`. Public operations have no scheme. The introduction shows how to create and use a token and lists the web-session-only operations. `apps/api/test/openapi/openapi-credentials.spec.ts` compares all of this with the real guards.

The document's title is "Knecta API". Its version is the deployed git commit, or `not-recorded` when the build did not record one.

Request bodies, query parameters and path parameters typed with a `createZodDto` class are described from the same Zod schema that validates the request, so a new DTO of this kind needs no hand-written schema. Anything else must be described by hand.

The operations are listed in nine groups, in this order: Access, Data sources, Semantic models, Ontologies, Data Agent, Benchmarks, AI clients, Administration, Account and platform. The groups and their tags come from the table in `apps/api/src/openapi/api-tags.ts`, through the document's `tags` and `x-tagGroups`.

The document leaves out the three Server-Sent Events stream routes (data import runs, semantic model runs and Data Agent answers), the MCP endpoint and the test sign-in route.

DTO class names must be unique across the API: two classes with the same name share one schema component, and one overwrites the other. `apps/api/test/openapi/openapi-document.spec.ts` guards these rules.

Response schemas are still incomplete ([#810](https://github.com/marinoscar/knecta/issues/810)).

The system setting `apiDocs.enabled` (default on) switches this: while it is off, the page, its files and the document answer 404.

---

## CORS Policy

The API uses a **same-origin architecture**. Both the frontend and API are served from the same host (via Nginx reverse proxy):

- Frontend: `http://localhost:8319/`
- API: `http://localhost:8319/api`

This eliminates CORS complexity and improves security. No cross-origin requests are required by the web app. The exception is for browser-based AI clients: OAuth discovery, `/oauth/token`, `/oauth/revoke`, `/oauth/register` and `/data-agent/mcp` accept any origin, without credentials.

Every other route allows a browser to call it with credentials only from the origin of `APP_URL`, or from the origins in `CORS_ORIGIN` when it is set (one origin, or several separated by commas, each `scheme://host[:port]`). The caller's origin is never reflected. `*` and unreadable entries are ignored with a start-up warning, and an unreadable `APP_URL` with no usable `CORS_ORIGIN` allows no cross-origin request.

Set `CORS_ORIGIN` only when the web app is served from another origin than `APP_URL`, for example a developer's web build with an absolute `VITE_API_BASE_URL` that calls the API directly. It replaces the `APP_URL` origin, it does not add to it.

---

## Security Headers

The shipped Nginx (`infra/nginx/nginx.conf`) adds:

```
X-Content-Type-Options: nosniff
X-Frame-Options: SAMEORIGIN
X-XSS-Protection: 1; mode=block
Referrer-Policy: strict-origin-when-cross-origin
```

It adds no `Strict-Transport-Security`; set it where TLS ends.

---

## Versioning

The API currently does not use versioning (v1, v2, etc.). Breaking changes will be avoided when possible. When breaking changes are necessary, they will be:

1. Announced in advance
2. Documented in migration guides
3. Implemented with a transition period when feasible

For future versions, the API may adopt URL-based versioning: `/api/v2/...`
