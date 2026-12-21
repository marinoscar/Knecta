# API Reference

## Base URL

- **Development**: http://localhost:8319/api
- **Production**: https://yourdomain.com/api

## Authentication

All endpoints require JWT Bearer token authentication unless explicitly marked as **Public**.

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

### Success Response

```json
{
  "data": <response_data>,
  "meta": {
    "timestamp": "2024-01-01T00:00:00.000Z"
  }
}
```

### Error Response

```json
{
  "statusCode": 400,
  "message": "Human readable error message",
  "error": "BadRequest"
}
```

For validation errors:
```json
{
  "statusCode": 400,
  "message": ["Field validation error 1", "Field validation error 2"],
  "error": "BadRequest"
}
```

## Pagination

Endpoints returning lists support pagination with the following query parameters:

| Parameter | Type | Default | Max | Description |
|-----------|------|---------|-----|-------------|
| `page` | number | 1 | - | Page number (1-indexed) |
| `pageSize` | number | 20 | 100 | Items per page |

**Paginated Response Format:**
```json
{
  "data": [...],
  "meta": {
    "total": 150,
    "page": 1,
    "pageSize": 20,
    "totalPages": 8
  }
}
```

---

## Endpoints

### Authentication

#### GET /auth/providers
**Public endpoint** - List enabled OAuth providers.

**Response:**
```json
{
  "data": {
    "providers": [
      {
        "name": "google",
        "enabled": true
      }
    ]
  }
}
```

---

#### GET /auth/google
**Public endpoint** - Initiate Google OAuth flow. Redirects to Google consent screen.

**Response:** HTTP 302 redirect to Google

---

#### GET /auth/google/callback
**Public endpoint** - OAuth callback handler (called by Google).

**Query Parameters:**
- `code` (string) - Authorization code from Google
- `state` (string, optional) - CSRF protection state

**Response:** HTTP 302 redirect to frontend with access token in query parameter
- Sets HttpOnly refresh token cookie
- Redirects to `/auth/callback?accessToken=<token>`

**Error Cases:**
- Email not in allowlist → Redirects to `/auth/error?error=not_authorized`
- OAuth failure → Redirects to `/auth/error?error=oauth_failed`

---

#### GET /auth/microsoft
**Public endpoint** - Initiate Microsoft Azure AD OAuth flow. Redirects to Microsoft consent screen.

**Response:** HTTP 302 redirect to Microsoft

---

#### GET /auth/microsoft/callback
**Public endpoint** - OAuth callback handler (called by Microsoft Azure AD).

**Query Parameters:**
- `code` (string) - Authorization code from Microsoft
- `state` (string, optional) - CSRF protection state

**Response:** HTTP 302 redirect to frontend with access token in query parameter
- Sets HttpOnly refresh token cookie
- Redirects to `/auth/callback?accessToken=<token>`

**Error Cases:**
- Email not in allowlist → Redirects to `/auth/error?error=not_authorized`
- OAuth failure → Redirects to `/auth/error?error=oauth_failed`

---

#### GET /auth/me
**Requires Authentication** - Get current user profile.

**Response:**
```json
{
  "id": "uuid",
  "email": "user@example.com",
  "displayName": "John Doe",
  "profileImageUrl": "https://...",
  "isActive": true,
  "roles": [
    {
      "id": "uuid",
      "name": "admin",
      "description": "Administrator with full access"
    }
  ],
  "permissions": ["users:read", "users:write", "system_settings:read", ...]
}
```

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

### Personal Access Tokens

Long-lived bearer tokens for the web API. Any signed-in user manages their own tokens; all four endpoints require authentication and only ever touch the caller's tokens. Managed in the UI at **Settings → Access tokens** (`/settings/tokens`).

- **Format:** `pat_` + 64 hex characters. Shown once, at creation. Only the SHA-256 hash is stored. The list shows a display prefix (`pat_` + 4 hex, e.g. `pat_a1b2`).
- **Permissions:** a PAT carries the full permissions of its owner (the owner's roles, evaluated on every request). There are no scoped or limited tokens.
- **Lifetime:** `durationValue` 1-999 with `durationUnit` `minutes`, `days` or `months`. Expiry is computed in UTC calendar arithmetic; a month that lacks the day clamps to its last day (Jan 31 + 1 month = Feb 28/29).
- **Restrictions:** a PAT works on the web API only. It is never accepted on the MCP endpoint (`/api/data-agent/mcp`, 401), and it cannot approve OAuth consent (`POST /api/oauth/requests/:id/decision` returns 403).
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
    "name": "My CLI Tool",
    "version": "1.0.0",
    "platform": "linux"
  }
}
```

**Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `clientInfo` | object | No | Optional metadata about client device |
| `clientInfo.name` | string | No | Application name |
| `clientInfo.version` | string | No | Application version |
| `clientInfo.platform` | string | No | Platform identifier |

**Response:**
```json
{
  "data": {
    "deviceCode": "a4f3b8c9d2e1f5a6b7c8d9e0f1a2b3c4",
    "userCode": "ABCD-1234",
    "verificationUri": "http://localhost:8319/device",
    "verificationUriComplete": "http://localhost:8319/device?code=ABCD-1234",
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

User denied authorization:
```json
{
  "error": "access_denied",
  "error_description": "User denied the authorization request"
}
```

**Error Response (401 Unauthorized):**

Invalid device code:
```json
{
  "error": "invalid_grant",
  "error_description": "Invalid device code"
}
```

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
    "verificationUri": "http://localhost:8319/device"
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
    "verificationUri": "http://localhost:8319/device",
    "userCode": "ABCD-1234",
    "clientInfo": {
      "name": "My CLI Tool",
      "version": "1.0.0",
      "platform": "linux"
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
**Requires Authentication** - List current user's approved device sessions.

**Query Parameters:**
| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `page` | number | No | 1 | Page number |
| `limit` | number | No | 10 | Items per page |

**Response:**
```json
{
  "data": {
    "sessions": [
      {
        "id": "uuid-1234",
        "userCode": "ABCD-1234",
        "status": "approved",
        "clientInfo": {
          "name": "My CLI Tool",
          "version": "1.0.0",
          "platform": "linux"
        },
        "createdAt": "2024-01-01T12:00:00.000Z",
        "expiresAt": "2024-01-01T12:15:00.000Z"
      }
    ],
    "total": 5,
    "page": 1,
    "limit": 10
  }
}
```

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

**Response:** HTTP 302 redirect to `/auth/callback?token=<accessToken>&expiresIn=900`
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
| `isActive` | boolean | - | Filter by active status |
| `role` | string | - | Filter by role name |
| `sortBy` | enum | `createdAt` | Sort field: `email`, `createdAt`, `updatedAt` |
| `sortOrder` | enum | `desc` | Sort order: `asc`, `desc` |

**Response:**
```json
{
  "data": [
    {
      "id": "uuid",
      "email": "user@example.com",
      "displayName": "John Doe",
      "profileImageUrl": "https://...",
      "providerDisplayName": "John Doe",
      "providerProfileImageUrl": "https://lh3.googleusercontent.com/...",
      "isActive": true,
      "createdAt": "2024-01-01T00:00:00.000Z",
      "roles": [
        {
          "id": "uuid",
          "name": "contributor"
        }
      ]
    }
  ],
  "meta": {
    "total": 50,
    "page": 1,
    "pageSize": 20,
    "totalPages": 3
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
Update user properties (activation status, display name).

**Requires:** `users:write` permission

**Parameters:**
- `id` (UUID) - User ID

**Request Body:**
```json
{
  "isActive": false,
  "displayName": "New Name"
}
```

**Fields:**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `isActive` | boolean | No | Activate or deactivate user |
| `displayName` | string | No | Update user's display name |

**Response:**
```json
{
  "id": "uuid",
  "email": "user@example.com",
  "displayName": "New Name",
  "isActive": false,
  "roles": [
    {
      "id": "uuid",
      "name": "viewer"
    }
  ]
}
```

**Error Cases:**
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
  "data": [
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
  "meta": {
    "total": 100,
    "page": 1,
    "pageSize": 20,
    "totalPages": 5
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

**Note:** This replaces the entire settings object. Use PATCH for partial updates.

---

#### PATCH /user-settings
**Requires Authentication** - Partially update user settings.

**Request Body:**
```json
{
  "theme": "dark"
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

**Note:** This performs a shallow merge with existing settings.

---

#### GET /system-settings
**Requires:** `system_settings:read` permission (Admin only)

Get system-wide settings.

**Response:**
```json
{
  "ui": {
    "allowUserThemeOverride": true
  },
  "security": {
    "jwtAccessTtlMinutes": 15,
    "refreshTtlDays": 14
  },
  "features": {},
  "updatedAt": "2024-01-01T00:00:00.000Z",
  "updatedBy": {
    "id": "uuid",
    "email": "admin@example.com"
  },
  "version": 1
}
```

**Fields:**
| Field | Type | Description |
|-------|------|-------------|
| `ui.allowUserThemeOverride` | boolean | Allow users to override system theme |
| `security.jwtAccessTtlMinutes` | number | JWT access token TTL in minutes |
| `security.refreshTtlDays` | number | Refresh token TTL in days |
| `features` | object | Feature flags (extensible) |
| `updatedAt` | string | ISO 8601 timestamp of last update |
| `updatedBy` | object | User who last updated settings |
| `version` | number | Version number for optimistic concurrency control |

---

#### PUT /system-settings
**Requires:** `system_settings:write` permission (Admin only)

Replace all system settings.

**Request Body:**
```json
{
  "ui": {
    "allowUserThemeOverride": true
  },
  "security": {
    "jwtAccessTtlMinutes": 15,
    "refreshTtlDays": 14
  },
  "features": {}
}
```

**Response:**
```json
{
  "ui": {
    "allowUserThemeOverride": true
  },
  "security": {
    "jwtAccessTtlMinutes": 15,
    "refreshTtlDays": 14
  },
  "features": {},
  "updatedAt": "2024-01-01T12:00:00.000Z",
  "updatedBy": {
    "id": "uuid",
    "email": "admin@example.com"
  },
  "version": 2
}
```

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

**Response:**
```json
{
  "ui": {
    "allowUserThemeOverride": false
  },
  "security": {
    "jwtAccessTtlMinutes": 15,
    "refreshTtlDays": 14
  },
  "features": {},
  "updatedAt": "2024-01-01T12:00:00.000Z",
  "updatedBy": {
    "id": "uuid",
    "email": "admin@example.com"
  },
  "version": 2
}
```

**Optimistic Concurrency Control:**
- Include `If-Match: <version>` header to ensure settings haven't been modified by another request
- Returns **409 Conflict** if version mismatch detected
- Prevents lost updates when multiple admins modify settings concurrently

---

### Storage Objects

The storage system provides file upload and management capabilities with support for large files (GB scale) through resumable multipart uploads.

#### Initialize Resumable Upload

`POST /api/storage/objects/upload/init`

**Requires Authentication** - Initialize a multipart upload for large files. Returns presigned URLs for direct-to-S3 uploads.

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

**Requires Authentication** - Finalize multipart upload after all parts are uploaded.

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

**Response:** HTTP 204 No Content

---

#### Simple Upload

`POST /api/storage/objects`

**Requires Authentication** - Direct upload for small files (< 100MB) using multipart/form-data.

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
    "status": "uploading"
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
  "data": [
    {
      "id": "uuid",
      "name": "document.pdf",
      "size": 104857600,
      "mimeType": "application/pdf",
      "status": "ready",
      "createdAt": "2024-01-01T00:00:00.000Z"
    }
  ],
  "meta": {
    "total": 50,
    "page": 1,
    "pageSize": 20,
    "totalPages": 3
  }
}
```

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

The database connections API allows users to store and manage connection configurations for external databases. Credentials are encrypted at rest using AES-256-GCM encryption.

**Supported Database Types:**
- PostgreSQL
- MySQL
- SQL Server
- Databricks
- Snowflake

#### GET /connections

**Requires:** `connections:read` permission - List database connections.

**Query Parameters:**
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `page` | number | 1 | Page number |
| `pageSize` | number | 20 | Items per page (max 100) |
| `search` | string | - | Search by name or description |
| `dbType` | enum | - | Filter by type: `postgresql`, `mysql`, `sqlserver`, `databricks`, `snowflake` |
| `sortBy` | enum | `createdAt` | Sort by: `name`, `dbType`, `createdAt`, `lastTestedAt` |
| `sortOrder` | enum | `desc` | Sort order: `asc`, `desc` |

**Response:**
```json
{
  "data": [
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
  "meta": {
    "total": 10,
    "page": 1,
    "pageSize": 20,
    "totalPages": 1
  }
}
```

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

**Note:** Password field is never returned; `hasCredential` indicates if a password is stored. Access control is enforced through RBAC permissions.

---

#### GET /connections/:id

**Requires:** `connections:read` permission - Get connection by ID.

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
    "updatedAt": "2024-01-01T12:00:00.000Z"
  }
}
```

**Error Cases:**
- 404 Not Found - Connection not found or belongs to another user

---

#### POST /connections

**Requires:** `connections:write` permission - Create a new database connection.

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
| `dbType` | enum | Yes | Database type: `postgresql`, `mysql`, `sqlserver`, `databricks`, `snowflake` |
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

---

#### PATCH /connections/:id

**Requires:** `connections:write` permission - Update an existing connection.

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

**Note on Password Updates:**
- Omitting `password` field preserves the existing credential
- Setting `password` to an empty string (`""`) clears the stored credential
- Setting `password` to a non-empty string updates the credential (encrypted)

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
- 404 Not Found - Connection not found
- 403 Forbidden - Insufficient permissions
- 400 Bad Request - Invalid input

---

#### DELETE /connections/:id

**Requires:** `connections:delete` permission - Delete a connection.

**Parameters:**
- `id` (UUID) - Connection ID

**Response:** HTTP 204 No Content

**Error Cases:**
- 404 Not Found - Connection not found or belongs to another user

**Note:** Cannot delete connections owned by other users. Credentials are securely wiped from database.

---

#### POST /connections/test

**Requires:** `connections:test` permission - Test connection parameters without saving.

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

**Use Case:** Test connection parameters before creating or updating a connection.

**Note:** Connection credentials are not persisted. This endpoint performs a real connection attempt to validate parameters.

---

#### POST /connections/:id/test

**Requires:** `connections:test` permission - Test an existing saved connection.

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
- 404 Not Found - Connection not found
- 403 Forbidden - Insufficient permissions

**Use Case:** Verify that stored connection still works or troubleshoot connection issues.

---

### LLM Providers

The LLM providers API allows administrators to configure and manage AI model providers backed by the database. Credentials are encrypted at rest using AES-256-GCM encryption. DB-backed providers take precedence over environment variable fallbacks.

**Supported Provider Types:**
- `openai` - OpenAI (GPT models)
- `anthropic` - Anthropic (Claude models)
- `azure_openai` - Azure OpenAI Service
- `snowflake_cortex` - Snowflake Cortex (no env var fallback)
- `databricks` - Databricks Model Serving (no env var fallback)

#### GET /llm/providers

**Requires:** `llm_providers:read` permission - List all configured LLM providers. Credentials are masked in all responses.

**Query Parameters:**
| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `page` | number | 1 | Page number |
| `pageSize` | number | 20 | Items per page (max 100) |

**Response:**
```json
{
  "data": [
    {
      "id": "uuid",
      "name": "Production OpenAI",
      "providerType": "openai",
      "isEnabled": true,
      "isDefault": false,
      "lastTestedAt": "2026-03-01T10:00:00.000Z",
      "lastTestResult": true,
      "lastTestMessage": "Connection successful",
      "createdAt": "2026-02-01T00:00:00.000Z",
      "updatedAt": "2026-03-01T10:00:00.000Z"
    }
  ],
  "meta": {
    "total": 3,
    "page": 1,
    "pageSize": 20,
    "totalPages": 1
  }
}
```

**Note:** Credential fields (`apiKey`, `token`, `pat`) are never returned. The response includes only non-sensitive configuration fields.

---

#### POST /llm/providers

**Requires:** `llm_providers:write` permission (Admin) - Create a new LLM provider configuration.

**Request Body (OpenAI):**
```json
{
  "name": "Production OpenAI",
  "providerType": "openai",
  "isEnabled": true,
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
  "providerType": "anthropic",
  "isEnabled": true,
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
  "providerType": "azure_openai",
  "isEnabled": true,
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
  "providerType": "snowflake_cortex",
  "isEnabled": true,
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
  "providerType": "databricks",
  "isEnabled": true,
  "isDefault": false,
  "config": {
    "host": "https://your-workspace.azuredatabricks.net",
    "token": "dapi...",
    "endpoint": "databricks-dbrx-instruct"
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
| `azure_openai` | `apiVersion` | Yes | API version string |
| `azure_openai` | `model` | No | Model name override |
| `snowflake_cortex` | `account` | Yes | Snowflake account identifier |
| `snowflake_cortex` | `pat` | Yes | Programmatic access token |
| `snowflake_cortex` | `model` | Yes | Cortex model name |
| `databricks` | `host` | Yes | Databricks workspace URL |
| `databricks` | `token` | Yes | Databricks personal access token |
| `databricks` | `endpoint` | Yes | Model serving endpoint name |

**Response:** `201 Created` — Returns the created provider object (credentials masked).

**Error Cases:**
- 400 Bad Request - Invalid config for the selected provider type
- 403 Forbidden - Insufficient permissions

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
  "providerType": "openai",
  "isEnabled": true,
  "isDefault": false,
  "config": {
    "model": "gpt-4o"
  },
  "lastTestedAt": "2026-03-01T10:00:00.000Z",
  "lastTestResult": true,
  "lastTestMessage": "Connection successful",
  "createdAt": "2026-02-01T00:00:00.000Z",
  "updatedAt": "2026-03-01T10:00:00.000Z"
}
```

**Note:** Sensitive credential fields are omitted from the response. The `config` object includes only non-sensitive fields (e.g., `model`, `endpoint`, `deployment`, `apiVersion`, `account`).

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
  "isEnabled": false,
  "isDefault": true,
  "config": {
    "model": "gpt-4o-mini"
  }
}
```

**Response:** `200 OK` — Returns the updated provider object (credentials masked).

**Error Cases:**
- 400 Bad Request - Invalid update payload
- 404 Not Found - Provider not found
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
- 403 Forbidden - Insufficient permissions

**Note:** Deleting the default provider does not affect active chat sessions that already selected it; new sessions will fall back to the next available provider or environment variable defaults.

---

#### POST /llm/providers/:id/test

**Requires:** `llm_providers:write` permission (Admin) - Test connectivity to a configured LLM provider by sending a minimal request.

**Path Parameters:**
| Parameter | Type | Description |
|-----------|------|-------------|
| `id` | UUID | Provider ID |

**Response:**
```json
{
  "success": true,
  "message": "Connection successful",
  "latencyMs": 342
}
```

**Failure Response:**
```json
{
  "success": false,
  "message": "Authentication failed: invalid API key",
  "latencyMs": 1100
}
```

**Side Effects:**
- Updates `lastTestedAt` timestamp
- Updates `lastTestResult` (true/false)
- Updates `lastTestMessage` with result message

**Error Cases:**
- 404 Not Found - Provider not found
- 403 Forbidden - Insufficient permissions

**Use Case:** Verify that a stored provider configuration is working correctly after creation or after updating credentials.

---

### Ontologies

Full reference: [`docs/specs/ONTOLOGY.md`](specs/ONTOLOGY.md) (list, get, create, delete, graph, RDF export). This section covers the rebuild action, the value index and verified queries.

#### POST /ontologies/:id/rebuild
Rebuild an ontology's Neo4j graph from its linked semantic model. The graph is deleted and loaded again (datasets, fields, relationships, metrics and model context, as graph version 2), then dataset embeddings are regenerated. The ontology keeps its id, so its chats and preferences are kept. Synchronous: the response carries the final status. Audited as `ontology.rebuilt`.

**Permission:** `ontologies:write`

**Request Body:** none

**Response (200):**
```json
{
  "data": {
    "id": "uuid",
    "name": "Sales Analytics Ontology",
    "description": null,
    "semanticModelId": "uuid",
    "semanticModel": { "name": "Sales Model", "status": "ready" },
    "status": "ready",
    "nodeCount": 152,
    "relationshipCount": 171,
    "errorMessage": null,
    "createdByUserId": "uuid",
    "createdAt": "2026-02-09T00:00:00.000Z",
    "updatedAt": "2026-12-13T00:00:00.000Z"
  }
}
```

A rebuild whose graph load failed still answers 200, with `status: "failed"` and `errorMessage`.

After a successful rebuild every active verified query of the ontology is dry-run again; failures are disabled and listed in an extra field (absent when there is nothing to check):

```json
"verifiedQueries": { "checked": 4, "disabled": [ { "id": "uuid", "question": "Net revenue by quarter", "error": "column \"net\" does not exist" } ] }
```

The business layer (BO.5) is never deleted or changed by a rebuild. Its mappings are checked against the new semantic model; concepts whose mapping references a dataset or field the model no longer has are listed (and kept), and the projection is refreshed:

```json
"business": { "checked": true, "concepts": 143, "mappings": 13, "gaps": [ { "concept": "Inventory", "missingDatasets": ["inventory"], "missingFields": [] } ] }
```

`checked: false` (with `reason`) when the check could not run; the rebuild still succeeds. `POST /ontologies` likewise answers `businessSeed: { status: "seeded" | "skipped" | "failed", conceptCount, reason? }`: a draft business model is seeded once the graph is built, and a failed seed never fails the ontology.

**Error Cases:**
- 400 Bad Request - The linked semantic model no longer exists, is not `ready`, or has no data
- 403 Forbidden - Missing `ontologies:write`
- 404 Not Found - Ontology not found
- 409 Conflict - The ontology's graph is already being built (create or another rebuild)

#### GET /ontologies/:id/values
The ontology's value index (DA2.14): whether it is on, the running build's progress, the last refresh time and, per text field, whether it is indexed (with its distinct count) or why it was skipped. **Never returns the stored values.**

**Permission:** `ontologies:read`

**Response (200):**
```json
{
  "data": {
    "ontologyId": "uuid",
    "enabled": true,
    "state": "running",
    "progress": { "fieldsDone": 14, "fieldsTotal": 52, "startedAt": "2026-12-14T10:00:00.000Z" },
    "lastRefreshedAt": "2026-12-13T09:00:00.000Z",
    "fieldsIndexed": 12,
    "fieldsSkipped": 40,
    "valuesStored": 830,
    "fields": [
      { "dataset": "customers", "field": "state", "indexed": true, "distinctCount": 51, "reasonSkipped": null, "refreshedAt": "2026-12-13T09:00:00.000Z" }
    ]
  }
}
```

**Error Cases:**
- 404 Not Found - Ontology not found

#### POST /ontologies/:id/values/refresh
Start a background build of the value index: distinct values of low-cardinality text fields are read from the warehouse (read-only) and stored for filter-literal matching. Builds also run after ontology create and rebuild. Poll `GET /ontologies/:id/values` for progress.

**Permission:** `ontologies:write`

**Request Body:** none

**Response (202):** the status, with `state: "running"`

**Error Cases:**
- 400 Bad Request - The value index is switched off (`dataAgent.valueIndex.enabled`), or the ontology is not `ready`
- 403 Forbidden - Missing `ontologies:write`
- 404 Not Found - Ontology not found
- 409 Conflict - A build already runs for this ontology

#### Verified queries (DA2.15)

A verified query is a question and the SQL that answers it, approved for one ontology. The Data Agent retrieves similar ones as examples (see [`docs/specs/DATA_AGENT.md`](specs/DATA_AGENT.md#verified-examples)). They are created and changed only through these endpoints, by a signed-in user; no agent, MCP tool or job writes them. Audit events (`verified_query.created`, `verified_query.updated`, `verified_query.deleted`) hold ids and field names only.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/ontologies/:id/verified-queries?status=active\|disabled` | `ontologies:read` | `{ data: { items, total } }` |
| POST | `/ontologies/:id/verified-queries` | `ontologies:write` | 201, the stored query |
| PATCH | `/ontologies/:id/verified-queries/:queryId` | `ontologies:write` | Any of the create fields; at least one |
| DELETE | `/ontologies/:id/verified-queries/:queryId` | `ontologies:write` | 204 |
| POST | `/ontologies/:id/verified-queries/:queryId/validate` | `ontologies:write` | 200, `{ data: { validation, item } }`; a failing active query is disabled |

**Create body:**
```json
{
  "question": "Net revenue by quarter for 2023",
  "sql": "SELECT ...",
  "notes": "Net = gross - discounts",
  "sourceMessageId": "uuid of an assistant message in a chat on this ontology (optional)",
  "status": "active"
}
```
`question` 3-2000 characters, `sql` 1-20000, `notes` up to 4000 or null, `status` `active` (default) or `disabled`.

**Item:** `id`, `ontologyId`, `question`, `sql`, `notes`, `status`, `sourceMessageId`, `lastValidatedAt`, `lastValidationError`, `createdByUserId`, `createdByUser { id, email, displayName }`, `createdAt`, `updatedAt`. The embedding is never returned.

**Validation:** the SQL must pass the read-only validator for the connection's dialect, then a dry run on the connection. `validation` is `{ ok: true, stage: "dry_run", method: "explain", skipped? }` (`skipped` when the driver cannot dry-run) or `{ ok: false, stage: "read_only" | "dry_run" | "connection", error }`.

**Error Cases:**
- 400 Bad Request - Invalid body; an active query that fails validation (`details: { stage, error }`); `sourceMessageId` not an assistant message of this ontology
- 403 Forbidden - Missing `ontologies:write` (writes) or `ontologies:read` (list)
- 404 Not Found - Ontology or verified query not found
- 502 Bad Gateway - The question could not be embedded

#### Business layer (BO.4)

Concepts, their relationships and mappings, in the [Apache Ossie](https://github.com/apache/ossie) ontology and mapping shapes (draft `0.3.0.dev0`; see [`docs/specs/ONTOLOGY.md`](specs/ONTOLOGY.md#business-layer)). All under `/ontologies/:id/business`, with a web JWT or a personal access token. Reads need `ontologies:read`, writes `ontologies:write`. They are changed only through these endpoints, by a signed-in user; no agent, MCP tool or job writes them (`apps/api/test/architecture/business-ontology.spec.ts`).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/ontologies/:id/business` | `ontologies:read` | `{ ontologyId, exists, name, description, aiContext, prefixes, requires, annotations, specVersion, version, counts: { concepts, entityTypes, valueTypes, relationships, mappings }, projectionStale, updatedAt }`. `projectionStale` is true while the Neo4j projection is behind (a refresh failed; this read retries it first). Before the first write: `exists: false`, `version: 0`, counts 0 |
| POST | `/ontologies/:id/business/concepts` | `ontologies:write` | Body: an Ossie concept. 201 `{ concept, warnings, layerVersion }`, `ETag` = concept version; 409 when the name exists |
| GET | `/ontologies/:id/business/concepts/:name` | `ontologies:read` | `{ name, type, version, origin, reviewStatus, displayName, domain, synonyms, calculated, document, attributes, links, flags, rules, kindOf, subtypes, inherited, referencedBy, hasMapping, status, statusReason, statusReasons, sources, updatedAt }`; every entry of `attributes`, `links`, `flags` and `inherited` also has `status` and `statusReason`. `ETag` = version |
| PUT | `/ontologies/:id/business/concepts/:name` | `ontologies:write` | Replace; `If-Match: "<version>"` required (428 without, 409 when stale). A body `name` different from the path renames and rewrites references. 200 `{ concept, warnings, layerVersion, renamedFrom?, rewritten }` |
| DELETE | `/ontologies/:id/business/concepts/:name` | `ontologies:write` | 204; 409 `details: { reason: "referenced", concepts, references }` while referenced; `If-Match` optional |
| GET | `/ontologies/:id/business/concepts/:name/mapping` | `ontologies:read` | `{ concept, version, mapping }` (`mapping` null when none) |
| PUT | `/ontologies/:id/business/concepts/:name/mapping` | `ontologies:write` | Body: an Ossie `ConceptMapping` (`concept` optional, must match). Neither `object_mappings` nor `link_mappings` removes the mapping. `If-Match` optional; increments the concept version |
| POST | `/ontologies/:id/business/validate` | `ontologies:write` | `{ ontology?, mapping?, concept?, conceptMapping?, originalName? }` → 200 `{ valid, problems }`; saves nothing |
| GET | `/ontologies/:id/business/export?part=ontology\|mapping&format=yaml\|json` | `ontologies:read` | The whole document as an attachment: `<ontology>.ontology.yaml`, `<ontology>.mapping.json`, ... |
| GET | `/ontologies/:id/business/concepts/:name/export?format=yaml\|json` | `ontologies:read` | One concept as an attachment `<concept>.yaml`; `ETag` = version |
| POST | `/ontologies/:id/business/seed` | `ontologies:write` | `{ mode?: "initial" \| "add_missing" }` (body optional) → 201 `{ mode, added, datasets: [{ dataset, concept?, mapped, skipped? }], warnings, layerVersion }`. Seeds a draft model from the semantic model (deterministic; concepts `origin: seeded`, `reviewStatus: draft`). `initial`: 409 `details.reason: "exists"` when a business model exists. `add_missing`: adds concepts only for datasets no concept maps to, never changes a stored concept. 400 when the semantic model has no data. See [`ONTOLOGY.md`, Seed](specs/ONTOLOGY.md#seed-bo5) |
| POST | `/ontologies/:id/business/import` | `ontologies:write` | `{ mode: "replace" \| "merge", dryRun?, ontology, mapping? }` (documents as JSON objects or YAML/JSON text) → 200 `{ dryRun, added, changed, removed, problems, valid, layerVersion }`; `If-Match` (layer version) optional |
| GET | `/ontologies/:id/business/search?q=&types=&limit=` | `ontologies:read` | Search by meaning over concepts, relationship sentences, KPIs and rules → 200 `{ results, tookMs, mode }`. `q` 2-200 characters, `types` a comma-separated subset of `concept,relationship,kpi,rule` (default all), `limit` 1-50 (default 20); 60 searches per user per minute (429). See **Search** below |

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

**Import.** `replace` makes the document the layer (without a mapping document, the mappings of concepts that remain are kept); `merge` adds or replaces concepts and concept mappings by name, keeps the rest and the current name, merges `prefixes` and `annotations` key by key and unions `requires`. A dry run returns 200 with the diff and every problem (errors included) and writes nothing. Added concepts get `origin: import`. The export writes `version: 0.3.0.dev0`; the mapping document is named `<ontology>_mapping` with `semantic_model_ref` the Knecta semantic model's name (the imported mapping's own name and description are not stored). Unknown annotation keys survive the round trip.

**Mapping status** (BO.6, derived, never sent by a client): `status` is `none` (No data yet), `partial` (Partly mapped), `conflicting` (Sources disagree), `mapped`, or `null` for value types and calculated concepts and relationships. Reason codes: `no_object_mapping`, `no_link_mapping`, `unmapped_members`, `unknown_dataset`, `unknown_field`, `several_sources`. `sources` is `[{ dataset, via, known }]`: the datasets the mapping reads (`via`: `object` or relationship names; `known: false` when the semantic model lacks the dataset). Rules: [`docs/specs/ONTOLOGY.md`](specs/ONTOLOGY.md#mapping-status-bo6).

**Search** (BO.8). `GET /ontologies/:id/business/search` ranks the business layer against what the user typed, with no chat-model call:

- **Meaning**: one embedding call for `q`, then cosine similarity against the ontology's `Concept` and `ConceptRelationship` embeddings (vector indexes `concept_embedding`, `concept_relationship_embedding`, filtered to the ontology; an exact ontology-scoped scan when the shared index is crowded by other ontologies or missing) and its `Metric` embeddings. Hits below a cosine of 0.2 are dropped.
- **Words**: names and display names, synonyms, relationship verbalizations (with display names substituted) and rule text, with the grounding tokeniser (`grounding/lexical.ts`).
- The two rankings are fused by reciprocal rank fusion (`grounding/fusion.ts`).

```json
{
  "results": [
    { "type": "relationship", "key": "Well.produces", "title": "Well produces Product", "subtitle": "Well · produces", "snippet": null, "score": 0.9918, "matchedBy": "sentence", "concept": "Well" },
    { "type": "concept", "key": "ProductionVolume", "title": "Production volume", "subtitle": "Entity · Operations", "snippet": "Barrels per day.", "score": 0.4959, "matchedBy": "meaning", "concept": "ProductionVolume" }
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

`mode` is `hybrid` when the meaning search ran, `lexical` when it could not: no embedding provider is configured, the embedding call or the graph read failed, or only `rule` was asked for (rules are matched by words). The response then still holds the word matches; the UI says that search by meaning was unavailable. **The query text is never logged or audited**: logs hold the ontology id, the query length, counts, the mode and timings, and request URLs of this endpoint are logged and traced with `q=[redacted]`. 429 answers `details.retryAfterSeconds`.

**Audit** (`targetType: ontology`): `ontology.concept_created`, `ontology.concept_updated` (with `renamedFrom`, `referencesRewritten`), `ontology.concept_deleted`, `ontology.mapping_updated` (mapping counts), `ontology.business_imported` (`mode`, added/changed/removed counts), `ontology.business_seeded` (`mode`, added/changed/removed counts). Ids, names and counts only; never descriptions, expressions or documents.

**Error Cases:**
- 400 Bad Request - Invalid envelope (import mode, export query, search `q`, `types` or `limit`), unreadable `If-Match`
- 403 Forbidden - Missing `ontologies:write` (writes) or `ontologies:read` (reads)
- 404 Not Found - Ontology or concept not found
- 429 Too Many Requests - More than 60 searches a minute by one user
- 409 Conflict - Name exists, stale version, referenced concept, or a concurrent write (`details.reason`: `exists`, `stale`, `referenced`, `concurrent_write`)
- 422 Unprocessable Entity - The resulting model has errors (`details.problems`), or a document is not valid YAML/JSON
- 428 Precondition Required - `PUT /concepts/:name` without `If-Match`

#### Business layer slices (BO.7)

Read slices for screens that must never load the whole layer, served from the Neo4j projection (see [`docs/specs/ONTOLOGY.md`, Slices](specs/ONTOLOGY.md#slices-bo7)). All `GET`, under `/ontologies/:id/business`, `ontologies:read` (a Viewer can read). No response carries an embedding or a full description: concepts carry `summary`, the first 160 characters of the description. `summary` and `overview` are cached per layer version. `status` is `mapped`, `partial`, `conflicting`, `none` or `null` (no status: value types and calculated items); `statusReason` is the reason code or `null`.

| Path | Query | Response (`data`) |
|---|---|---|
| `/summary` | | `{ concepts, valueTypes, attributes, links, domains: [{ name, concepts, attention: { none, partial, conflicting } }], domainLinks: [{ from, to, count }], status: { mapped, partial, conflicting, none }, notConnected, calculated }`. `concepts`, `domains`, `status` and `notConnected` count entity concepts; `calculated` counts entity and value types. Domains largest first, concepts without one under `"Unassigned"`. `domainLinks`: link relationships between two different domains (`from` < `to`), most first |
| `/overview` | | `{ names, domain, degree, status, domains, links }`: entity concepts in name order as parallel arrays. `domain[i]` indexes `domains` (summary order); `status[i]`: 0 `none`, 1 `partial`, 2 `conflicting`, 3 `mapped`, -1 no status; `links`: flat pairs `[a0, b0, a1, b1, ...]` of indices into `names`, one per linked pair |
| `/concepts` | `page` (1), `pageSize` (50, at most 100), `q` (prefix or contains, case-insensitive, on name, display name and synonyms; prefix matches first), `domain` (`Unassigned` for none), `status` (one or a comma list), `kindOf` (transitive), `calculated`, `connected` (entity concepts with or without a link to another concept), `type` (`entity` \| `value`), `sort` (`name` ascending; `degree`, `attributes` descending, then name) | `{ items: [{ name, type, displayName, domain, kindOf, summary, linkCount, attributeCount, degree, status, statusReason, calculated }], total, page, pageSize, totalPages }`. `kindOf`: supertypes, nearest first |
| `/concepts/:name/neighbourhood` | `depth` (1-3, default 1), `limit` (default 60, at most 150), `expand` (group ids; repeat or comma-separate) | `{ center, concepts, relationships, groups, truncated, total }`, below |
| `/hierarchy` | `parent` (omit for the roots: entity concepts with no declared supertype), `limit` (1000, at most 5000) | `[{ name, displayName, children, descendants, parents }]` in name order. A concept with several parents appears under each (`parents` lists them). Header `X-Total-Count`: rows before the limit |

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

**Error Cases:**
- 400 Bad Request - Invalid query (`pageSize` over 100, `depth` over 3, `limit` over 150, unknown `sort`, `status` or `type`, `calculated`/`connected` not `true` or `false`)
- 401 Unauthorized - No token
- 403 Forbidden - Missing `ontologies:read`
- 404 Not Found - Ontology, concept (neighbourhood) or `parent` (hierarchy) not found
- 503 Service Unavailable - The graph could not be read

---

### Data Agent

Full behaviour: [`docs/specs/DATA_AGENT.md`](specs/DATA_AGENT.md). All routes are under `/api/data-agent`.

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/chats` | `data_agent:write` | Create a chat for a ready ontology |
| GET | `/chats` | `data_agent:read` | Own chats, paginated |
| GET | `/chats/:id` | `data_agent:read` | Chat with messages |
| PATCH | `/chats/:id` | `data_agent:write` | Rename |
| DELETE | `/chats/:id` | `data_agent:delete` | 204 |
| POST | `/chats/:id/messages` | `data_agent:write` | Creates the user message and a pending assistant message |
| POST | `/chats/:chatId/messages/:messageId/stream` | `data_agent:write` | Runs the agent and streams SSE events (below) |
| GET | `/chats/:chatId/messages/:messageId/traces` | `data_agent:read` | LLM traces of one answer, ordered by call index |
| POST / GET / DELETE | `/chats/:id/share` | write / read / write | Public share link (below) |
| GET | `/share/:shareToken` | Public | Shared chat, sanitized |
| GET, POST | `/preferences` | read / write | List, create or update a preference |
| PATCH, DELETE | `/preferences/:id` | write | Update, delete (204) |
| DELETE | `/preferences` | write | Clear all (204) |
| POST | `/api/data-agent/mcp` | MCP access token | Tools for hosted AI clients, see `docs/specs/MCP.md` |

#### GET /data-agent/chats/:chatId/messages/:messageId/traces
Returns the stored LLM calls of one assistant message as a JSON array, ordered by `callIndex`. Only the chat's owner can read them (404 otherwise). Each trace has `phase`, `callIndex`, `stepId`, `purpose`, `provider`, `model`, `temperature`, `reasoningEffort` (the effort sent for the call, or null), `structuredOutput`, `promptMessages`, `responseContent`, `toolCalls`, `promptTokens`, `completionTokens`, `totalTokens`, `startedAt`, `completedAt`, `durationMs`, `timeToFirstTokenMs` (set for streamed calls) and `error`. Prompts contain what the model was shown, which includes value-index values and schema text, so treat the response as sensitive.

#### Data Agent settings
Behaviour of the agent is tuned through `PUT` and `PATCH /api/system-settings` (`system_settings:write`):

| Setting | Default | Range | Meaning |
|---|---|---|---|
| `dataAgent.grounding.maxDatasets` | 12 | 1 to 50 | Retrieved datasets that become candidates in the context pack |
| `dataAgent.grounding.schemaTokenBudget` | 30000 | 1000 to 200000 | Estimated tokens of schema text before the pack is trimmed |
| `dataAgent.fastPath.enabled` | true | boolean | On starts each question at the Router, which answers simple questions with one query. Off starts at the Planner |
| `dataAgent.conversation.contextBudgetTokens` | 6000 | 1000 to 50000 | Budget for the previous turns passed with a new question |
| `dataAgent.valueIndex.enabled` | true | boolean | Off deletes every stored value and statistic |
| `dataAgent.valueIndex.maxValuesPerField` | 1000 | 1 to 10000 | A field with more distinct values is not indexed |
| `dataAgent.valueIndex.maxFieldsPerOntology` | 200 | 1 to 2000 | Cap on indexed fields per ontology |
| `dataAgent.valueIndex.denyPatterns` | see schema | up to 100 regular expressions | Field names never indexed |
| `dataAgent.verifiedQueries.threshold` | 0.75 | 0 to 1 | Cosine similarity a verified query needs to be shown |
| `dataAgent.verifiedQueries.maxExamples` | 3 | 0 to 10 | Verified queries added to the prompt |
| `dataAgent.businessOntology.enabled` | **false** | boolean | Business concepts in grounding, a "Business terms" prompt block, `no_data_yet` refusals and concept definitions on the information route (BO.13). Off, the pack and every prompt are unchanged. Stays off until the benchmark has run with it |
| `agentConfigs.dataAgent.<provider>.phases.<phase>` | per phase | `model`, `reasoningLevel`, `temperature` | Model and effort per phase (`router`, `planner`, `sql`, `repair`, `verifier`, `explainer`); see `docs/specs/SETTINGS.md` |

PATCH merges each `dataAgent` sub-block (`grounding`, `conversation`, `valueIndex`, `verifiedQueries`) field by field, and replaces `phases` as a whole for the provider it is sent for.

#### POST /data-agent/chats/:chatId/messages/:messageId/stream
Run the agent for a pending assistant message and stream its progress as Server-Sent Events (`text/event-stream`, one `data: <json>` line per event). The response carries `X-Accel-Buffering: no`, so Nginx forwards each event as it is written.

**Permission:** `data_agent:write` (chat owner)

**Answer events (DA2.10):**

| Event | Payload | Notes |
|-------|---------|-------|
| `step_result` | `{ stepId, columns: string[], rows: (string\|number\|boolean\|null)[][], rowCount, truncated }` | Sent as soon as a SQL step's query returns. `rows` holds at most the first 50 rows; `rowCount` is the full count and `truncated` is true when rows were cut. Values are JSON-safe (big integers and dates as strings). |
| `message_chunk` | `{ content: string }` | A text delta of the answer as the Explainer writes it. Concatenated in order, the deltas equal the following `text`. |
| `text` | `{ content: string }` | The full answer. Always sent, so a client that ignores `message_chunk` still works; a client that shows chunks replaces them with this (after a mid-stream fallback the deltas may be only a partial answer). |
| `message_complete` | `{ content, metadata, status? }` | Final content and metadata, as stored. |

The full list of progress events (phases, steps, tools, LLM calls) is in `docs/specs/DATA_AGENT.md`, section 11 "Events and message metadata". The stored message, shared chats and a reload show the final content only; chunks and early results are not stored.

---

#### POST /data-agent/chats/:id/share
Create a public share link for a chat conversation. Idempotent — returns existing active share if one exists.

**Permission:** `data_agent:write` (owner only)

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

**Error Cases:**
- 404 Not Found - Chat not found or not owned by user

---

#### GET /data-agent/chats/:id/share
Get the current share status for a chat.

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

Returns sanitized chat data with messages. Internal IDs, tool calls, token usage, and discovery internals are stripped from the response.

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
        "dataLineage": { }
      }
    }
  ]
}
```

**Sanitized metadata fields (included):** `plan`, `stepResults`, `verificationReport`, `dataLineage`, `joinPlan` (dataset names and descriptions and `joinPaths`, without YAML or notes), `cannotAnswer`, `caveats`, `durationMs`, `revisionsUsed`

**Stripped fields:** All UUIDs, `toolCalls`, `tokensUsed`, `discovery` internals, `claimed`, `llmProvider`

**Error Cases:**
- 404 Not Found - Share token does not exist
- 410 Gone - Share link has been revoked or has expired

---

### Health

**Public endpoints** - Used for Kubernetes liveness/readiness probes.

#### GET /health
Full health check - includes database connectivity test. Equivalent to GET /health/ready.

**Response:**
```json
{
  "status": "ok",
  "timestamp": "2024-01-01T00:00:00.000Z",
  "checks": {
    "database": "ok"
  }
}
```

**Error Cases:**
- 503 Service Unavailable - Database connection failed

---

#### GET /health/live
Liveness check - always returns 200 if service is running.

**Response:**
```json
{
  "status": "ok",
  "timestamp": "2024-01-01T00:00:00.000Z"
}
```

---

#### GET /health/ready
Readiness check - includes database connectivity test.

**Response:**
```json
{
  "status": "ok",
  "timestamp": "2024-01-01T00:00:00.000Z",
  "checks": {
    "database": "ok"
  }
}
```

**Error Cases:**
- 503 Service Unavailable - Database connection failed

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
| 422 | Unprocessable Entity - The request is well formed but the resulting document is invalid (business layer `details.problems`) |
| 428 | Precondition Required - `If-Match` is required (business concept `PUT`) |
| 500 | Internal Server Error - Server error occurred |
| 503 | Service Unavailable - Service temporarily unavailable |

---

## Error Codes

| Code | HTTP Status | Description |
|------|-------------|-------------|
| `AUTH_REQUIRED` | 401 | No valid authentication token provided |
| `INVALID_TOKEN` | 401 | JWT token is invalid or expired |
| `FORBIDDEN` | 403 | User does not have required permissions |
| `USER_DISABLED` | 403 | User account is disabled |
| `NOT_FOUND` | 404 | Requested resource not found |
| `VALIDATION_ERROR` | 400 | Request validation failed |
| `CONFLICT` | 409 | Resource already exists or version mismatch |
| `NOT_AUTHORIZED` | 403 | Email not in allowlist |
| `VERSION_MISMATCH` | 409 | Optimistic concurrency conflict (If-Match header) |
| `UNPROCESSABLE_ENTITY` | 422 | The resulting document is invalid; see `details.problems` |
| `PRECONDITION_REQUIRED` | 428 | `If-Match` header required |

---

## Rate Limits

> **Note:** Rate limiting is recommended for production deployments but is not currently implemented in the application. Consider adding `@nestjs/throttler` or Nginx rate limiting before production deployment.

**Recommended limits:**

| Endpoint Pattern | Recommended Limit | Window |
|------------------|-------------------|--------|
| `/api/auth/*` | 10 requests | 1 minute |
| `/api/allowlist` (POST) | 30 requests | 1 minute |
| `/api/system-settings` (PUT/PATCH) | 30 requests | 1 minute |
| All other endpoints | 100 requests | 1 minute |

---

## Swagger/OpenAPI Documentation

Interactive API documentation with request/response examples is available at:

**Development:** http://localhost:8319/api/docs

The Swagger UI allows you to:
- Explore all endpoints
- View request/response schemas
- Test API calls directly from the browser
- Authenticate with JWT tokens

---

## CORS Policy

The API uses a **same-origin architecture**. Both the frontend and API are served from the same host (via Nginx reverse proxy):

- Frontend: `http://localhost:8319/`
- API: `http://localhost:8319/api`

This eliminates CORS complexity and improves security. No cross-origin requests are required.

---

## Security Headers

All API responses include security headers:

```
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
X-XSS-Protection: 1; mode=block
Strict-Transport-Security: max-age=31536000; includeSubDomains
```

---

## Versioning

The API currently does not use versioning (v1, v2, etc.). Breaking changes will be avoided when possible. When breaking changes are necessary, they will be:

1. Announced in advance
2. Documented in migration guides
3. Implemented with a transition period when feasible

For future versions, the API may adopt URL-based versioning: `/api/v2/...`
