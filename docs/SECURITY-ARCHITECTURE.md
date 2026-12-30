# Security Architecture

## Executive Summary

This document provides a comprehensive overview of the security architecture for the Enterprise Application Foundation. The system implements defense-in-depth security through multiple layers: OAuth 2.0 authentication with Google and Microsoft Azure AD, optional email and password sign-in, JWT-based session management with token rotation, email allowlist access control, Role-Based Access Control (RBAC), and comprehensive audit logging.

**Key Security Technologies:**
- **Authentication**: OAuth 2.0 / OpenID Connect (Google, Microsoft Azure AD); optional email and password (Argon2id)
- **Access Control**: Email allowlist restricts access to pre-authorized users
- **Session Management**: JWT access tokens + HttpOnly refresh tokens with rotation
- **Authorization**: Role-Based Access Control (RBAC) with three roles (Admin, Contributor, Viewer)
- **Token Storage**: SHA256 hashed refresh tokens in PostgreSQL
- **Infrastructure**: Nginx reverse proxy with security headers
- **Audit**: Comprehensive event logging for all security-relevant actions

**Security Posture**: Production-grade security suitable for enterprise applications handling sensitive user data.

---

## 1. Authentication Architecture

### OAuth 2.0 Flow with Google and Microsoft Azure AD

The application uses OAuth 2.0 with OpenID Connect for authentication. Users may authenticate via Google or Microsoft Azure AD (each on only when its client id and secret are set). Email and password is a third, optional method ([Password sign-in](#1a-password-sign-in-epic-381)).

```mermaid
sequenceDiagram
    participant User
    participant Frontend
    participant Nginx
    participant API
    participant Google

    User->>Frontend: Click "Login with Google"
    Frontend->>Nginx: GET /api/auth/google
    Nginx->>API: Forward request
    API->>Google: Redirect to OAuth consent screen
    Google->>User: Show consent screen
    User->>Google: Grant permission
    Google->>API: Redirect to callback with auth code
    API->>Google: Exchange code for tokens
    Google->>API: Return user profile
    API->>API: Provision or update user
    API->>API: Assign default role (Contributor)
    API->>API: Check admin bootstrap (INITIAL_ADMIN_EMAIL)
    API->>API: Generate JWT access token + refresh token
    API->>API: Store hashed refresh token in DB
    API->>Frontend: Redirect with access token (URL fragment)<br/>Set refresh token (HttpOnly cookie)
    Frontend->>Frontend: Store access token in memory
    Frontend->>User: Authenticated and redirected to dashboard
```

**OAuth Endpoints:**
- `GET /api/auth/google` - Initiates OAuth flow, redirects to Google
- `GET /api/auth/google/callback` - Handles OAuth callback, provisions user, returns tokens
- `GET /api/auth/microsoft` - Initiates OAuth flow, redirects to Microsoft Azure AD
- `GET /api/auth/microsoft/callback` - Handles Microsoft OAuth callback, provisions user, returns tokens

**User Provisioning Logic:**
1. **Allowlist check**: Verify email is in `allowed_emails` table (or matches `INITIAL_ADMIN_EMAIL`)
2. If not in allowlist, reject login with "Email not authorized" error
3. Check if user identity exists (provider + subject)
4. If not, check if user exists by email (identity linking)
5. If neither, create new user with:
   - Default role: `contributor`, or the role of the invitation (`allowed_emails.invited_role`)
   - Default user settings (theme, locale)
   - Linked OAuth identity
   - Mark allowlist entry as claimed (`claimedById`, `claimedAt`)
6. Check if user email matches `INITIAL_ADMIN_EMAIL`
7. If match and no other active admin exists, grant the admin role (steps 6 and 7 apply when the account is created)
8. Update provider profile information (display name, profile image)
9. Generate JWT tokens

**Allowlist Security:**
- Only admins can add/remove emails from the allowlist
- The `INITIAL_ADMIN_EMAIL` bypasses allowlist check (bootstrap access)
- Allowlist entries that have been claimed cannot be removed (prevents accidentally removing existing user access)
- All allowlist operations are audit logged

### Single sign-on callbacks

The API has no server session, so each sign-in keeps its `state` in a cookie of the browser that started it (`apps/api/src/auth/strategies/`, set up by the OAuth guards). The cookie is HttpOnly, `SameSite=Lax`, `Secure` in production, scoped to the provider's own routes (`/api/auth/google` or `/api/auth/microsoft`), lives 10 minutes and is used once. A callback without it is refused, so a callback started in one browser cannot sign another one in.

**Google.** The `state` is a random value that names the cookie.

**Microsoft.** The library keeps `state` and `nonce` in an encrypted cookie, with keys derived from `JWT_SECRET`. No new variable is needed. After the library has checked the ID token, the strategy checks more:

- The `nonce` must be the one in the cookie.
- The account must have an object id (`oid`), which is the stored subject.
- Issuer and tenant: with a specific `MICROSOFT_TENANT_ID`, the issuer is checked against that tenant's metadata, and when the value is a tenant GUID the token's `tid` must equal it. With `common`, `organizations` or `consumers`, the issuer must be the Microsoft v2.0 issuer of the token's own tenant, and `organizations` and `consumers` also refuse the other kind of account.
- Email, which links accounts and is checked against the allowlist: a specific tenant's `email`, `preferred_username` or UPN is trusted. With `common`, `organizations` or `consumers`, only the `email` claim is used, and only when the token carries `xms_edov` true. The app registration needs the optional claims `email` and `xms_edov` ([`specs/AZURE-AD-AUTH.md`](specs/AZURE-AD-AUTH.md#step-6-add-optional-claims-multi-tenant-only)); otherwise set `MICROSOFT_TENANT_ID` to your own tenant.

**A completed callback** answers 302 to `<APP_URL>/auth/callback#token=<accessToken>&expiresIn=<seconds>` and sets the refresh cookie (`apps/api/src/auth/sign-in-redirect.ts`, also used by the test sign-in).

- The access token is in the fragment, never in the query. A browser does not send a fragment to any server. A query would be in the request line of the next page load, and many proxies log whole request lines. The token works until it expires (15 minutes by default).
- The web page reads the fragment and removes it from the address at once.
- The API log says only that a sign-in completed, and with which provider. It never holds the address.
- `apps/api/test/auth/sso-state.integration.spec.ts` checks for both providers and the test sign-in that no access token, refresh token, authorization code or `state` is in the log.

**A later failure of the callback** (allowlist, disabled account, a server error) redirects with the message of Knecta's own HTTP error, and for any other error with `authentication_failed`, never its text.

**A refused callback** creates no session, token or refresh cookie. It answers 302 to `<APP_URL>/auth/callback?error=<code>` (`apps/api/src/auth/oauth-callback-refusal.ts`), with one of three fixed codes:

| Code | When |
|---|---|
| `sign_in_cancelled` | The provider answered `access_denied` |
| `sign_in_expired` | The state cookie is missing, expired, already used, or not the one of this callback |
| `authentication_failed` | Anything else: another provider error, a failed code exchange, a token or email check |

- The code comes from what the strategy did (did it accept the state cookie, did the provider answer with an error), not from a message.
- The two libraries read a callback in a different order. Microsoft's checks the `state` first, so an error answer without the right `state` is `sign_in_expired`. Google's reads the error first and does not look at the `state` then, so such an answer keeps its own code even in a browser that started no sign-in: a planted link can show "cancelled", and nothing more.
- Text from the provider or the query never reaches the address or the log. The API logs one warning with the provider and the code, plus the class of the error and, for a refused Microsoft account, Knecta's own reason (such as `email_not_verified`). Request logs and traces show the callback URL with `code`, `state` and the error parameters redacted (`redact-url.ts`; `redact-url-span-processor.ts` does it for every trace span, whichever library made it).
- Only the two callback routes do this (`@OAuthCallback()`). The start routes are unchanged, and a provider that is not configured answers 404.
- Refusals after the strategy (allowlist, disabled account) redirect with a sentence; see "Error Handling in OAuth Callbacks".

These flows have been checked with stubbed providers, not against a real Google or Microsoft tenant.

### Email and password sign-in

Password sign-in is a third method next to Google and Microsoft, off by default and switched by the super administrator in Administration → Authentication (on when no provider is configured). It is described in [Password sign-in](#1a-password-sign-in-epic-381) below. Setup: [guides/PASSWORD-SIGN-IN.md](guides/PASSWORD-SIGN-IN.md).

### JWT Token Structure

**Access Token Payload:**
```json
{
  "sub": "user-uuid",
  "email": "user@example.com",
  "roles": ["viewer"],
  "iat": 1706123456,
  "exp": 1706124356
}
```

A session can also carry `auth_time` and `pcr` (see [Session freshness](#session-freshness) and [Forced change and `pcr`](#forced-change-and-pcr)).

**Token Signing:**
- Algorithm: HS256 (HMAC with SHA-256)
- Secret: `JWT_SECRET` environment variable (minimum 32 characters)
- Signature validates token integrity and authenticity

**Token Validation Process:**
```mermaid
flowchart TD
    A[Incoming Request] --> B{Has Authorization Header?}
    B -->|No| C[401 Unauthorized]
    B -->|Yes| D[Extract Bearer Token]
    D --> E{Valid JWT Signature?}
    E -->|No| C
    E -->|Yes| F{Token Expired?}
    F -->|Yes| C
    F -->|No| G[Extract user ID from 'sub' claim]
    G --> H[Query database for user + roles + permissions]
    H --> I{User exists and active?}
    I -->|No| C
    I -->|Yes| J[Attach user object to request]
    J --> K[Proceed to RBAC guards]
```

**Access Token Validation (JWT Strategy):**
- Verify signature using `JWT_SECRET`
- Check expiration (`exp` claim)
- Extract user ID from `sub` claim
- Load user from database with roles and permissions
- Validate user is active (`isActive = true`)
- Attach full user object to request for downstream guards

---

## 1a. Password sign-in (epic #381)

Email and password is one more way into the same Knecta account, next to Google and Microsoft. This section is the one place that describes it. Setup steps are in [guides/PASSWORD-SIGN-IN.md](guides/PASSWORD-SIGN-IN.md); routes are in [API.md](API.md); settings are in [specs/SETTINGS.md](specs/SETTINGS.md), "Password settings".

### Summary

- **Off by default, switched in the panel.** The system setting `auth.password.enabled` (default `false`) switches it. Password sign-in is effectively on when the setting is on, or when no single sign-on provider is configured (`PasswordSignInService`, cached in process for a few seconds, cleared on change). While it is off, every password route answers 404 (`PasswordEnabledGuard`, `apps/api/src/auth/password/password-enabled.guard.ts`).
- **Any mix of methods.** Password, Google and Microsoft can be on in any combination. Google and Microsoft are environment variables because they need secrets. There is always a way in: without a provider, passwords are forced on.
- **One person switches it.** See [The password switch](#the-password-switch).
- **Same session.** A password sign-in issues the same 15-minute access token and the same `refresh_token` HttpOnly cookie as single sign-on. MCP tokens, `McpAuthGuard` and the consent API do not change. The allowlist and `is_active` apply to every method.
- **The email is the user name.** One person has one account however they sign in. A password is one more `user_identities` row (`provider = 'local'`, `provider_subject` = the user id).
- **No email, ever.** Knecta sends no password, link, token or notice. There is no sign-up and no reset link. An administrator sets passwords and hands them over.
- **No second factor.** A deployment that can use single sign-on should prefer it for administrators. Multi-factor authentication does not exist in Knecta (epic #434 was closed as not planned).

### The password switch

![Authentication administration page with the sign-in methods, password rules and how passwords are protected](ux/screenshots/web-admin-authentication-desktop-dark.png)

*Administration → Authentication (sample data).*

- **Who.** The super administrator: the active user with the Admin role whose email equals `INITIAL_ADMIN_EMAIL`, case-insensitive (`apps/api/src/auth/super-admin.ts`; `GET /api/auth/me` returns `isSuperAdmin`). With the variable unset, nobody can switch it.
- **How.** `PUT /api/admin/auth/password-sign-in` `{ enabled }`: `system_settings:write` and a web session (a personal access token is refused), else 403 `SUPER_ADMIN_REQUIRED`. `PUT`/`PATCH /api/system-settings` refuse a differing value with 400 `USE_SIGN_IN_METHOD_ROUTE`. The one other writer is the first-administrator bootstrap.
- **Safeguards when turning it off.** 409 `NO_OTHER_SIGN_IN_METHOD` without a single sign-on provider; 409 `WOULD_LOCK_OUT_SUPER_ADMIN` when the super administrator has no single sign-on identity.
- **Effect.** Existing sessions are not revoked. Password sign-in and the password routes answer 404 from then on; stored hashes are kept.
- **Audit.** `auth.password_sign_in_switched` `{ enabled, previous }`, with the administrator as actor (no actor for the bootstrap).
- **Limits.** The identity check proves that the super administrator has a single sign-on identity, not that the provider still works; recovery is to remove the provider variables, which forces passwords on. While passwords are off, the "must change" mark is ignored (no `pcr` is issued, refresh drops it, `JwtAuthGuard` does not block, `/me` reports `passwordChangeRequired: false`), so a single sign-on user is never stuck on a change route that answers 404; the mark applies again when passwords are turned back on.

### Three ways to set a password

A password is set in three ways only. There is no open sign-up, so nobody can attach a password to an email they do not own.

| Path | Who | Route or code | Rules |
|---|---|---|---|
| Administrator | A signed-in user with `users:write`, web session only | `POST /api/users`, `PUT /api/users/:id/password` | Policy applies; marked "must change" unless the administrator turns it off; every refresh token of the user is revoked; not on the administrator's own account (400 `USE_CHANGE_PASSWORD`) |
| The user | The signed-in user | `POST /api/auth/password/change` | Needs the current password, unless the user has none or it is marked "must change" and the session signed in less than 10 minutes ago; web session only |
| First administrator | The API at start | `InitialAdminPasswordBootstrap` | Reads `INITIAL_ADMIN_PASSWORD`; runs only while that user has no password; marked "must change" |

Every write goes through `CredentialService` (`apps/api/src/auth/password/credential.service.ts`).

### Storage

The hash lives in `user_credentials` (one row per user), never on `users`, so no user query returns it. Only `CredentialService` reads or writes the table. No route, DTO, log line, audit row or export holds a password or a hash. `apps/api/test/architecture/password-credentials.spec.ts` checks the source tree:

- only files under `src/auth/password/` mention `user_credentials` or the Prisma delegate;
- only `credential.service.ts` calls the delegate;
- the hash-carrying read (`getForVerification`) is used only inside `src/auth/password/`;
- only that folder mentions `passwordHash`, and no DTO or controller does.

### Hashing

`password-hasher.ts` (constant `ARGON2_PARAMS`):

| Setting | Value |
|---|---|
| Algorithm | Argon2id (`argon2` package) |
| Memory | 64 MiB (`memoryCost` 65536 KiB; OWASP minimum 19 MiB) |
| Iterations | 2 (OWASP minimum 2) |
| Lanes | 1 |
| Salt | 16 random bytes per hash, generated by the library, stored in the encoded hash |
| Time | about 140 ms per hash on a 4-core development container |

- **Own salt.** Two users with the same password have different hashes, and a precomputed table is useless.
- **Upgradable.** The parameters are stored in each hash. A hash made with other parameters is recomputed at the user's next successful sign-in (`needsRehash`).
- **Constant time, and a dummy verify.** Verification is constant-time. When an email has no credential (unknown email, user without a password) a dummy hash is verified, so every failure costs one Argon2 computation and the timing does not reveal whether an account exists.
- **Memory cap.** Argon2 runs on the libuv thread pool (4 threads by default), which also caps the memory that concurrent sign-ins can take.
- **No pepper.** A server-side pepper is one more secret to deploy and never lose, so none is used.

### Password policy

`password-policy.ts`, settings `auth.password.*`: at least `minLength` characters (default 12, bounds 8-128), at most 128, not on the bundled common-password list (about 13,900 entries of 8 characters or more, from SecLists, compared case-insensitively) when `blockCommon` is on, and not equal to the email. No composition rules and no expiry (NIST SP 800-63B). It applies to every password that is set: by an administrator, by the user and by the bootstrap. A failure is 400 `PASSWORD_POLICY` with `details.failures` (`too_short`, `too_long`, `common`, `same_as_email`, and `same_as_current` on a change) and `details.minLength`.

**Generated passwords** (`password-generator.ts`): four words of the EFF large wordlist and a four-digit number from `crypto.randomInt` (about 65 bits), for example `velvet-orbit-lantern-quarry-4471`. `POST /api/users/password/generate` returns one and stores nothing; it is the only response that holds a password.

### Sign-in checks

`POST /api/auth/login` runs these checks in order:

1. **Rate limit per client address**: 10 attempts per minute (fixed window counted over all API processes, `LoginRateLimitGuard`; [Request limits](#request-limits-unknown-email-locks-and-one-time-proofs)), then 429 `TOO_MANY_REQUESTS` with `Retry-After`. The address is the socket peer or, behind our nginx, the right-most public `X-Forwarded-For` entry.
2. **Lock**: after `auth.password.lockoutThreshold` failures in a row (default 5) the email is locked for `lockoutMinutes` (default 15): 423 `ACCOUNT_LOCKED` with `details.retryAfterSeconds`, even with the right password. A locked email is refused before its password is checked, so further guesses never extend the lock. The lock is on password sign-in only: single sign-on still works, and an administrator can unlock.
3. **Allowlist** (`INITIAL_ADMIN_EMAIL` passes, as for single sign-on).
4. **User active.**
5. **Credential exists.**
6. **Password verifies.**

**Unknown emails lock too.** Failures for an email without a credential (unknown, not allowlisted, no password) are counted in `unknown_login_attempts`, keyed by a keyed hash of the email (`login-attempts.ts`), with the same threshold, duration and streak rules, so an unknown email locks exactly like a real one, on whichever API process the attempts arrive and after a restart. A run of failures is forgotten after the lock ends or after 24 hours without a failure (`lockout.ts`). Both a real and an unknown email are counted under a row lock, so attempts that arrive together lock both after the same number. Every sign-in reads the credential, the unknown-email row and the allowlist, whatever the email, and a failure writes once in both cases. At most 10,000 unknown emails are kept, the last that failed.

**One answer.** Every failure of steps 3 to 6 is the same 401 `INVALID_CREDENTIALS` ("The email or password is not correct.") and costs one Argon2 verification. A success resets the counter.

**Audit.** `auth.password_login_succeeded`, `auth.password_login_failed` (`meta.reason`: `unknown_email`, `not_allowlisted`, `disabled`, `no_password`, `wrong_password`) and `auth.password_locked`. Rows hold the user id (or `unknown`, with no email) and codes, never the email, the password or a hash.

### Forced change and `pcr`

When the credential is marked "must change at next sign-in", the sign-in response has `passwordChangeRequired: true` and the access token carries the claim `pcr: true` (also after `POST /api/auth/refresh` while the mark is set). A single sign-on session of a user whose password is marked gets `pcr: true` too.

- `JwtAuthGuard` lets such a session reach only the routes marked `@AllowDuringPasswordChange()` (`GET /api/auth/me`, `POST /api/auth/logout`, `POST /api/auth/password/change`) and the public `POST /api/auth/refresh` and `GET /api/auth/providers`. Everything else is 403 `PASSWORD_CHANGE_REQUIRED`.
- A personal access token never carries `pcr`, so the guard looks up the owner's credential on every PAT request and refuses the token with the same 403 while the mark is set.
- After the change, the client calls `POST /api/auth/refresh` to get a token without `pcr`.
- **Known gap.** A mark set by an administrator ("require a new password") during a live session takes effect at that session's next refresh, at most one access-token lifetime (15 minutes). The same action revokes the user's refresh tokens, so no session outlives it by more than that.

### Changing a password

![Sign-in and security settings page with the password, linked Google account and active sessions](ux/screenshots/web-settings-security-desktop-dark.png)

*Settings → Sign-in and security (sample data).*

`POST /api/auth/password/change` (`PasswordChangeService`):

- **Web session only.** A personal access token is refused with 403 `WEB_SESSION_REQUIRED` (`WebSessionOnlyGuard`), as the OAuth consent decision does. A PAT can never set, change or reset a password.
- **Current password.** A wrong `currentPassword` is 401 `INVALID_CURRENT_PASSWORD` and counts toward the same lockout as sign-in (423), so a stolen session cannot guess the password. The new password passes the policy and must differ from the current one.
- **Effect.** The write clears "must change" and the lock, then every other refresh token of the user is revoked and the caller's (from the `refresh_token` cookie, hashed as at sign-in) is kept.
- **Audit.** `auth.password_changed` or `auth.password_set`, ids and counts only.
- **`POST /api/auth/logout-others`** revokes every refresh token of the user except the caller's (web session only; 401 without the refresh cookie, so it never signs out the caller by accident). Audit `auth.sessions_revoked` with the count.

### Session freshness

`currentPassword` may be left out only when the user has no password yet or the password must change, and only when the session signed in less than 10 minutes ago; otherwise 401 `REAUTH_REQUIRED`. The sign-in time is the access token's `auth_time` claim (seconds). It is set when a session starts (single sign-on, password, device code) and stored as the session's refresh-token `created_at`; a refresh copies that time to the rotated row and into the new token, so refreshing never makes a session fresh again. A token without `auth_time` (issued before the epic) is never fresh.

### Administrator actions

![Users administration page listing each user's role, sign-in methods and status](ux/screenshots/web-admin-users-desktop-dark.png)

*Administration → Users (sample data).*

There is no email and no reset link; see [API.md](API.md), Users, "Administrator account and password actions".

- **Who.** `users:write` and the signed-in user's web session: every route refuses a personal access token with 403 `WEB_SESSION_REQUIRED` (`WebSessionOnlyGuard`, applied with `@Auth({ webSessionOnly: true })` right after `JwtAuthGuard`). The password routes answer 404 while password sign-in is off; invitations answer 404 while no single sign-on provider is configured.
- **Add a user** (`POST /api/users`): the allowlist entry (added when missing, marked claimed), the user with the chosen role and default settings through the same code as the first single sign-on (`AuthService.createUserWithRole`), the `local` identity and the credential, in one transaction. `mustChange` defaults to true.
- **Set a new password** (`PUT /api/users/:id/password`): the credential records `set_by_id`; the lock and the failure count are cleared and every refresh token of the user is revoked, so a session that may be in the wrong hands ends.
- **Unlock**, **require a change** (also revokes refresh tokens) and **sign out everywhere** (`POST /api/users/:id/sessions/revoke`).
- **Invitations** (`POST /api/users/invitations`): an allowlist entry with `invited_role`; at the first single sign-on the user gets that role instead of the default. `INITIAL_ADMIN_EMAIL` still becomes Admin. An entry added through the allowlist routes has no invited role and keeps the default role. An invited role that no longer exists falls back to the default role with a warning.
- **The users list** shows each user's sign-in methods, password status (`none`, `set`, `must_change`, `locked`) and lock end, read through `CredentialService.getStatuses` (one query, no hash), and pending invitations as rows with `status: invited`.
- **Audit**: `user.created_by_admin`, `user.invited`, `auth.password_set_by_admin`, `auth.account_unlocked`, `auth.password_change_required`, `auth.sessions_revoked`, with the administrator as actor and the user (or allowlist entry) as target, and `mustChange` where it applies.

### First administrator (`INITIAL_ADMIN_AUTH`)

| `INITIAL_ADMIN_AUTH` | At start |
|---|---|
| `sso` (default) | Nothing is created; the first person who signs in with Google or Microsoft as `INITIAL_ADMIN_EMAIL` becomes Admin, as before. `INITIAL_ADMIN_PASSWORD`, if set, is ignored with a warning that does not print it |
| `password` | If `INITIAL_ADMIN_EMAIL` has no password yet: the user is created if missing (default role and Admin, user settings, allowlist entry claimed, `local` identity) and gets `INITIAL_ADMIN_PASSWORD`, marked "must change at next sign-in". A user that exists without a password (a deployment moving from single sign-on) only gets the credential. In both cases the `auth.password.enabled` setting is switched on |

`InitialAdminPasswordBootstrap` (`apps/api/src/auth/password/initial-admin-bootstrap.service.ts`) runs at application bootstrap in every environment. It never overwrites an existing password, so a restart or a later change of the file cannot reset the administrator. The start stops with a message naming the variable when:

- `INITIAL_ADMIN_AUTH` is neither `sso` nor `password`;
- `password` without `INITIAL_ADMIN_EMAIL`;
- `password` without `INITIAL_ADMIN_PASSWORD` while the administrator has no password yet;
- `INITIAL_ADMIN_PASSWORD` fails the password policy;
- `sso` with no single sign-on provider switched on while `INITIAL_ADMIN_EMAIL` is set and that user does not exist yet.

The password is read from the environment only and never logged. The audit row `auth.initial_admin_created` holds the user id and the method. **Remove `INITIAL_ADMIN_PASSWORD` from the environment after the first sign-in** (keep `INITIAL_ADMIN_AUTH=password`): the password must be changed at that sign-in, after which the variable is ignored.

### What is never logged, audited or returned

- No password or hash appears in a response, a log line, an audit row, a trace or an export. Audit meta holds ids, the method and the outcome. Log lines hold ids only.
- The one response that holds a password is `POST /api/users/password/generate`, once, and nothing is stored. An administrator-set password is never returned: the dialog shows what the administrator typed or the generated value.
- `INITIAL_ADMIN_PASSWORD` is read from the environment and is never logged; the warnings about it do not print it.
- Checked by `apps/api/test/architecture/password-credentials.spec.ts` (source), `apps/api/test/users-admin.integration.spec.ts` (responses, audit rows and log lines of the administrator routes) and `apps/api/test/auth/password-login.integration.spec.ts` and `password-change.integration.spec.ts`.

### Threat table

| Risk | Mitigation | Where it is implemented and tested |
|---|---|---|
| Account takeover by attaching a password to someone's email | A password is set only through the three paths above; no sign-up, no link, no email; a personal access token cannot set one | `credential.service.ts` is the only writer (`password-credentials.spec.ts`); `WebSessionOnlyGuard` and `users:write` on the administrator routes ("who may call" in `users-admin.integration.spec.ts`); `password-change.integration.spec.ts`; the AUTH.11 end-to-end run |
| An administrator knows a user's password | "Must change at next sign-in" is on by default; every set is audited; a user's own password is never visible to anyone | `mustChange = true` default in `POST /api/users` and `PUT /api/users/:id/password`; `auth.password_set_by_admin` and `user.created_by_admin` audit rows (`users-admin.integration.spec.ts`) |
| A password handed over by hand leaks | It is temporary when "must change" is on, and the administrator can set another at any time (this signs the user out everywhere) | `pcr` claim and `JwtAuthGuard` (`jwt-auth.guard.spec.ts`); `PUT /api/users/:id/password` revokes refresh tokens |
| A stolen database | Argon2id with a unique salt per password; no plaintext, no reversible form | `password-hasher.ts` (`password-hasher.spec.ts`); `user_credentials` apart from `users` |
| Password guessing | Lockout per email and rate limit per address, both over all API processes, slow hash, common-password list, audit of failures | `lockout.ts` and `login-attempts.ts` (`lockout.spec.ts`, `test/long-running/shared-limits.pg.integration.spec.ts`); `login-rate-limit.guard.ts`; `password-policy.ts` (`password-policy.spec.ts`); lockout and rate-limit cases in `password-login.integration.spec.ts` |
| An attacker learns which emails have accounts | One 401 for every failure; a dummy Argon2 verification for emails without a password; unknown emails lock like real ones | `password-login.service.ts`, `password-hasher.ts`; "failures: one answer for all" and "an unknown email locks exactly like a known one" in `password-login.integration.spec.ts` |
| Lockout used to deny service to a user | The lock is on password sign-in only and expires; single sign-on and an administrator's unlock still work | `lockout.ts`; `POST /api/users/:id/unlock` |
| A deployment with no way in | Without a single sign-on provider password sign-in is forced on; the bootstrap turns the switch on with the first password and checks that `INITIAL_ADMIN_AUTH` can work | `password-sign-in.service.ts` (its spec); `initial-admin-bootstrap.service.ts` (its spec) |
| Another administrator turns passwords on or off | Only the super administrator can, through one web-session route; the generic settings routes refuse the value; every change is audited | `super-admin.ts`; `password-sign-in-switch.service.ts` (its spec); `system-settings.service.ts` (its spec) |
| The switch turned off locks everyone out | Refused without a single sign-on provider, and while the super administrator has no single sign-on identity; removing the provider variables forces passwords back on. Users who have only a password do lose access, and the confirmation names how many | `password-sign-in-switch.service.ts` (its spec); `AuthenticationPage.tsx` |
| The first password stays in the env file | It must be changed at first sign-in, after which the variable is ignored and never overwrites; the guide says to remove it | `initial-admin-bootstrap.service.ts` (`already_has_password`); [guides/PASSWORD-SIGN-IN.md](guides/PASSWORD-SIGN-IN.md) |
| A stolen session changes the password or guesses it | Changing needs the current password (counted toward lockout), or a session younger than 10 minutes when none is needed; web session only | `password-change.service.ts`; `auth_time` freshness (`password-change.integration.spec.ts`) |
| An upgrade breaks a running deployment | Migrations only add; a single sign-on deployment is unchanged and a password-only one is forced on. A deployment that used both has passwords off until the super administrator turns them on (stated in the guide) | `password-enabled.guard.ts`; the upgrade test of AUTH.11; [guides/PASSWORD-SIGN-IN.md](guides/PASSWORD-SIGN-IN.md) |
| No second factor on password sign-in | Stated here and in the guide; prefer single sign-on for administrators where possible | No second factor is planned (epic #434 closed) |

---

## 2. Token Management

### Access Tokens vs Refresh Tokens

| Aspect | Access Token | Refresh Token |
|--------|--------------|---------------|
| **Type** | JWT (signed JSON) | Random 32-byte hex string |
| **Storage (Client)** | Memory only (never localStorage) | HttpOnly cookie |
| **Storage (Server)** | None (stateless) | SHA256 hash in `refresh_tokens` table |
| **Lifetime** | 15 minutes (default) | 14 days (default) |
| **Purpose** | Authorize API requests | Obtain new access tokens |
| **Exposed to JS** | Yes (needed for Authorization header) | No (HttpOnly prevents access) |
| **Revocable** | No (stateless, valid until expiry) | Yes (database record can be revoked) |
| **Rotation** | New token on each refresh | New token on each refresh (old one revoked) |
| **Attack Surface** | XSS (if stored in localStorage) | CSRF (mitigated by SameSite) |

**Why This Design:**
- **Short-lived access tokens** minimize damage from token theft (15 min window)
- **HttpOnly cookies** protect refresh tokens from XSS attacks
- **Token rotation** limits refresh token reuse and enables reuse detection
- **Database storage** allows server-side revocation (logout, security breach)

### Personal Access Tokens

Personal access tokens (PATs) are long-lived bearer tokens for scripts, CLIs and CI against the web API. Users manage them at Settings → Access tokens (`/settings/tokens`); the endpoints are in [API.md](API.md#personal-access-tokens).

| Aspect | Personal Access Token |
|--------|-----------------------|
| **Format** | `pat_` + 64 hex characters (32 random bytes) |
| **Shown** | Once, at creation |
| **Storage (Server)** | SHA-256 hash in `personal_access_tokens` (unique); display prefix `pat_` + 4 hex |
| **Lifetime** | Chosen at creation: 1-999 minutes, days or months (UTC calendar months, clamped to the month's last day) |
| **Permissions** | The full permissions of the owner; RBAC is unchanged, no scoped tokens |
| **Authentication** | `JwtAuthGuard` resolves `Authorization: Bearer pat_...` by hash; unknown, revoked, expired or inactive-owner tokens get 401. `lastUsedAt` is updated without blocking the request |

Rules:
- **Revoke vs delete.** Revoke (`DELETE /api/pat/:id`) is the kill switch. Delete (`DELETE /api/pat/:id/permanent`) works only on revoked or expired tokens and returns 409 on an active one, so a live token never disappears without a `pat:revoked` record.
- **Web API only.** A PAT is never accepted on the MCP endpoint, and it cannot approve OAuth consent (403 on `POST /api/oauth/requests/:id/decision`): consent stays with the signed-in user's web session.
- **Audit.** `pat:created`, `pat:revoked`, `pat:deleted`, with the token name only. The token and its hash are never logged or audited.
- **Cleanup.** A daily job removes expired tokens and tokens revoked more than 30 days ago.
- Deleting a user cascades to their tokens; deactivating a user stops their tokens working.
- **In the API reference** (`/api/docs`), each operation shows the credentials it accepts and its required permissions, taken from the auth decorators (`apps/api/src/openapi/api-credentials.ts`). This documents routes only; the guards decide. `apps/api/test/openapi/openapi-credentials.spec.ts` compares the two.

### Token Rotation Mechanism

Refresh tokens are rotated on every use to detect token theft and limit the impact of compromised tokens.

```mermaid
sequenceDiagram
    participant Frontend
    participant API
    participant Database

    Note over Frontend: Access token expired
    Frontend->>API: POST /api/auth/refresh<br/>(refresh token in cookie)
    API->>API: Extract refresh token from cookie
    API->>API: Hash token with SHA256
    API->>Database: Query refresh_tokens WHERE tokenHash = ?
    Database->>API: Return token record + user + roles

    alt Token not found
        API->>Frontend: 401 Invalid refresh token
    else Token of a revoked device session
        API->>Frontend: 401 Token has been revoked
    else Token revoked
        Note over API: SECURITY: Potential reuse attack
        API->>Database: Revoke ALL user's refresh tokens
        API->>Frontend: 401 Token has been revoked
    else Token expired
        API->>Frontend: 401 Token has expired
    else User inactive
        API->>Frontend: 401 User account deactivated
    else Valid token
        API->>Database: Set revokedAt = NOW() for old token
        API->>API: Generate new refresh token (random 32 bytes)
        API->>API: Hash new token with SHA256
        API->>Database: INSERT new refresh token record
        API->>API: Generate new access token (JWT)
        API->>Frontend: 200 OK<br/>Return: accessToken + expiresIn<br/>Set-Cookie: new refresh token
        Note over Frontend: Store new access token<br/>Browser stores new refresh cookie
    end
```

**Rotation Benefits:**
1. **Reuse Detection**: If a revoked token is used, all tokens are invalidated (indicates theft)
2. **Limit Exposure**: Each token is single-use, limiting replay attack window
3. **Audit Trail**: Each refresh creates a database record for security monitoring

### What the web app does with a refresh

The web app (`apps/web/src/services/api.ts`) tells a refused refresh from one it got no answer to:

- **Refused** (for example 401 or 403): the access token is dropped and the person is signed out.
- **No answer** (no connection, a time limit, a 5xx or 429): the access token is kept, nothing is signed out, and the request that needed the refresh fails as `network`, `timeout` or `unavailable`.
- **At app start** with no answer, the page does not send the person to sign-in: it says the session could not be checked and offers **Retry**. After a password change it says the password was changed and offers **Retry** the same way.

### Token Reuse Detection

The system implements refresh token reuse detection to identify potential token theft:

**Attack Scenario:**
1. Attacker steals refresh token from victim
2. Victim uses token normally (rotates to new token)
3. Attacker attempts to use old (revoked) token

**Detection & Response:**
```typescript
// Check if token is revoked
if (storedToken.revokedAt) {
  // SECURITY ALERT: Revoked token used - likely token theft
  await this.revokeAllUserTokens(storedToken.userId);
  logger.warn(`Refresh token reuse detected for user: ${userId}`);
  throw new UnauthorizedException('Refresh token has been revoked');
}
```

When a revoked token is used, the system:
1. **Revokes all refresh tokens** for that user across all devices
2. **Logs a security warning** for monitoring and alerting
3. **Forces re-authentication** on all sessions

This aggressive response ensures that if a token is stolen, the attacker's window is minimized and legitimate users are forced to re-authenticate.

**Exception: a revoked device.** A token of a device session that its owner revoked is refused with 401 and nothing else is revoked: it is the cut-off device asking again, not a sign of theft.

### Device Sessions

A refresh token issued by the device flow carries the device code it was issued for (`refresh_tokens.device_code_id`), and a rotation copies it to the next token. `DELETE /api/auth/device/sessions/{id}` marks the code `denied` and revokes its refresh tokens in one transaction, audited `auth.device_session_revoked` (ids and a count). See [DEVICE-AUTH.md](DEVICE-AUTH.md#device-session-management).

Limits:

- An access token the device already holds works until it expires (15 minutes by default).
- Tokens issued before the migration `20261224170000_refresh_token_device_code` have no link to their device, so revoking a session does not reach them. Sign out every other session to end those.

### Cookie Security Settings

Refresh tokens are stored in HttpOnly cookies with strict security settings:

```typescript
const COOKIE_OPTIONS = {
  httpOnly: true,                          // Prevents JavaScript access
  secure: process.env.NODE_ENV === 'production', // HTTPS only in production
  sameSite: 'lax' as const,               // CSRF protection
  path: '/api/auth',                      // Limit scope to auth endpoints
  maxAge: 14 * 24 * 60 * 60,             // 14 days in seconds
};
```

| Setting | Value | Purpose |
|---------|-------|---------|
| `httpOnly` | `true` | Prevents XSS attacks - JavaScript cannot read cookie |
| `secure` | `true` (prod) | Requires HTTPS - prevents MITM attacks |
| `sameSite` | `lax` | CSRF protection - blocks cross-site POST requests |
| `path` | `/api/auth` | Minimizes cookie scope - only sent to auth endpoints |
| `maxAge` | 14 days | Auto-expires after 14 days |

**SameSite Policy Explanation:**
- `lax`: Cookie sent on same-site requests and top-level navigation (safe GET)
- Blocks cookie on cross-site POST/PUT/DELETE (prevents CSRF on token refresh)
- Allows OAuth redirect callbacks (same-site navigation)

### Token Cleanup Task

Expired and revoked refresh tokens are automatically cleaned up to reduce database size:

```typescript
@Cron(CronExpression.EVERY_DAY_AT_3AM)
async handleCron() {
  const count = await this.authService.cleanupExpiredTokens();
  logger.log(`Token cleanup: ${count} tokens removed`);
}
```

**Cleanup Logic:**
- Runs daily at 3:00 AM
- Deletes tokens where:
  - `expiresAt < NOW()` (expired)
  - `revokedAt IS NOT NULL` (revoked)
- Removes sensitive data from database
- Improves query performance

---

## 3. Authorization & RBAC

### Roles and Permissions Model

The system implements a flexible Role-Based Access Control (RBAC) model with three predefined roles:

```mermaid
erDiagram
    User ||--o{ UserRole : has
    UserRole }o--|| Role : references
    Role ||--o{ RolePermission : has
    RolePermission }o--|| Permission : references

    User {
        uuid id PK
        string email UK
        boolean isActive
    }

    Role {
        uuid id PK
        string name UK
        string description
    }

    Permission {
        uuid id PK
        string name UK
        string description
    }

    UserRole {
        uuid userId FK
        uuid roleId FK
    }

    RolePermission {
        uuid roleId FK
        uuid permissionId FK
    }
```

### Permissions Matrix

| Permission | Description | Admin | Contributor | Viewer |
|------------|-------------|-------|-------------|--------|
| `system_settings:read` | View system-wide settings | ✅ | ❌ | ❌ |
| `system_settings:write` | Modify system-wide settings | ✅ | ❌ | ❌ |
| `users:read` | View user list and details | ✅ | ❌ | ❌ |
| `users:write` | Modify user accounts (activate/deactivate, assign roles, set a daily token cap) | ✅ | ❌ | ❌ |
| `rbac:manage` | Assign roles to users | ✅ | ❌ | ❌ |
| `data_agent:diagnostics` | Read and export Data Agent diagnostics of all users, and read every user's answers and questions (see "Diagnostics downloads" and "Answers") | ✅ | ❌ | ❌ |
| `ai_usage:read` | Read the AI usage and the daily token budget of all users ([`AI-USAGE.md`](specs/AI-USAGE.md)). Everyone reads their own without it | ✅ | ❌ | ❌ |
| `allowlist:read` | View allowlisted email addresses | ✅ | ❌ | ❌ |
| `allowlist:write` | Add/remove emails from allowlist | ✅ | ❌ | ❌ |
| `user_settings:read` | View own user settings | ✅ | ✅ | ✅ |
| `user_settings:write` | Modify own user settings | ✅ | ✅ | ✅ |
| `storage:read` | Read own objects, get download URLs | ✅ | ✅ | ✅ |
| `storage:write` | Upload, update metadata | ✅ | ✅ | ❌ |
| `storage:delete_any` | Delete any object | ✅ | ❌ | ❌ |
| `connections:read`, `semantic_models:read`, `ontologies:read`, `data_agent:read`, `data_imports:read`, `llm_providers:read` | View these resources | ✅ | ✅ | ✅ |
| `connections:write/delete/test`, `semantic_models:write/delete/generate`, `ontologies:write/delete`, `data_imports:write/delete` | Change these resources | ✅ | ✅ | ❌ |
| `data_agent:write/delete` | Ask questions; delete own chats (with access to the ontology) | ✅ | ✅ | ✅ |
| `data_agent:share` | Make public links to own chats, while they are switched on | ✅ | ✅ | ❌ |
| `llm_providers:write/delete` | Manage LLM providers | ✅ | ❌ | ❌ |
| `oauth_clients:read/write` | OAuth clients for AI apps (MCP) | ✅ | ❌ | ❌ |
| `benchmarks:read/run` | View and run benchmarks | ✅ | ❌ | ❌ |

The source of truth is `apps/api/prisma/seed.ts` (names in `apps/api/src/common/constants/roles.constants.ts`).

**Role Descriptions:**
- **Admin**: Full system access - manage users, roles, and all settings
- **Contributor**: Standard user capabilities - own settings and the data features (connections, semantic models, ontologies, Data Agent, imports); default role for new users
- **Viewer**: Reads the data features, asks questions on the ontologies shared with them and manages own chats and settings; changes no shared item

**Default Role Assignment:**
- New users are assigned the `contributor` role automatically
- First user matching `INITIAL_ADMIN_EMAIL` receives `admin` role (bootstrap)
- Additional roles can be assigned by admins via `/api/users/{id}` endpoint

### Shared resources

Connections, semantic models and ontologies need the role permission and [access to the item](#access-per-item). A data import belongs to the person who created it: only they and administrators see it and its runs. Storage objects belong to their uploader ([File Storage Security](#7-file-storage-security)).

### Access per item

The design of access to single connections, semantic models and ontologies is in [ACCESS-CONTROL](specs/ACCESS-CONTROL.md) (for administrators: [the guide](guides/ACCESS-CONTROL.md)): two locks, both needed. The role permission says what a person may do. The level on the item (`use`, `edit` or `owner`, from ownership, a grant or the role Admin) says on which items. No access answers 404, like an unknown id. A level that is too low answers 403 `ACCESS_LEVEL_REQUIRED`. Access is given to a person, a group or everyone. There is no row-level security.

- **What checks it:** the Share API (`/api/{connections,semantic-models,ontologies}/:id/access`, [API.md](API.md#sharing)), every route under `/api/ontologies` (reads `use`, writes `edit`, deletion and sharing `owner`; [rules](specs/ACCESS-CONTROL.md#8-ontologies)), and every way to ask: the Data Agent and MCP need `use` on the ontology, and home and work in progress show only what the person reaches ([rules](specs/ACCESS-CONTROL.md#9-data-agent)).
- **LLM models** ([rules](specs/ACCESS-CONTROL.md#llm-models)): who can use a model is checked by the Share API (`/api/llm/models/:id/access`, administrators only), by `GET /api/llm/models` and by every Data Agent question, when it is stored and again when its answer starts.
- **Connections, the catalog, schema discovery and data imports** ([rules](specs/ACCESS-CONTROL.md#6-connections-catalog-discovery-and-data-imports)): reading a connection, its tables and naming it in a semantic model need `use`; changing, testing, deleting and sharing it need `owner`. With `use` only the name, type, database, description and capabilities are shown. Only administrators create a connection, test unsaved settings or change settings, and Contributors on their own connections while `access.contributorsCreateConnections` is on (default off). **With it on, Knecta's server connects to addresses that Contributors choose, internal ones included:** limit what the server can reach with network rules. The switch is read from the database when it decides, for a change of settings in the transaction that writes it, and one that cannot be read refuses. An owner who is not an administrator sends the password again to change where a connection points. A data import is visible to its creator and administrators only, and the storage settings of its connection to administrators only.
- **Storage connections:** with a `pathPrefix` the connection reads that folder only. Without one it reads what its login may, other buckets included ([rules](specs/CLOUD-STORAGE-CONNECTIONS.md#what-a-storage-connection-can-read)).
- **A failing data source:** its text reaches a person only through "Test connection", or as an SQL error about their own statement, with addresses replaced. Schema discovery answers a reason code, and the logs of these failures hold ids, reasons and codes ([rules](specs/ACCESS-CONTROL.md#what-a-failing-data-source-says)).
- **How:** one service decides (`AccessService`), with no cache between requests. A route declares what it needs in `@Auth({ access })`, and `AccessGuard` checks it after the permissions and the feature switches.
- **Semantic models** ([rules](specs/ACCESS-CONTROL.md#7-semantic-models)): reads need `use`, writes `edit`, deletion `owner`. "Can edit" never opens a connection: without `use` on a connection the model reads, a person changes texts and review decisions only (403 `CONNECTION_ACCESS_REQUIRED`), judged inside the write's transaction.
- **Public chat links** need `data_agent:share`, the switch `access.publicChatLinks.enabled` and the owner's access to the ontology ([Public share view](#public-share-view)).
- **Work without a person** (scheduled and triggered check-ups, retention, projections) passes no access check.
- **Reviewing access** needs `rbac:manage`: who reaches which item, and an export with names and emails of people, 10 per person per minute, audited `access.review_exported` with counts only ([API.md](API.md#access-review)).
- **Changing access** needs level `owner`, the write permission and a web session (never a personal access token or MCP). Each change is audited with ids and levels only; the right to share is read again under a lock on the item.

### Request limits, unknown-email locks and one-time proofs

Knecta runs as several identical API processes, so these are counted in PostgreSQL, not in the memory of a process (`apps/api/src/common/shared-limits/`, issue #1406). A limit of N allows N requests in all, whichever processes receive them.

| What | Table | How it is decided |
|---|---|---|
| Request limits (sign-in, client registration, exports, AI routes and every other per-user or per-address limit) | `rate_limit_windows` | One upsert per request returns the count of the fixed window of that limiter and key. Limits, windows, status codes and `Retry-After` are those of each route |
| Failed sign-ins of emails without a credential | `unknown_login_attempts` | Counted under a row lock with the rules of a real account ([Sign-in checks](#sign-in-checks)) |
| The `jti` of a `private_key_jwt` client assertion | `client_assertion_proofs` | One upsert inserts the proof; a second use before it ends changes no row and is refused |

- **No personal data in a row.** Every key (user id, network address, email, client and `jti`) is stored only as HMAC-SHA256 with a key derived (HKDF) from `JWT_SECRET`. Rows hold a limiter name, a hash, a count and times. Without the server secret a row cannot be matched to an email or an address. Changing `JWT_SECRET` starts every window and unknown-email lock again.
- **Fail closed.** When the store cannot be reached the request is refused with 503 `LIMITS_UNAVAILABLE`; nothing is let through uncounted. The log line holds an error code only.
- **Clean-up.** Every 15 minutes each process deletes ended windows, ended proofs and unknown-email rows whose lock and streak are over, and trims the unknown emails to 10,000. Running it twice at once is harmless.
- **Per process still.** Limits that protect one server's memory (the workbook and import file readers) stay in that process.
- **The store is one class.** Only `postgres-shared-limit-store.ts` reads or writes these tables, and a test fails when a caller does not await a limiter (`apps/api/test/architecture/shared-limits.spec.ts`).

### Stopping and dead servers

**Drain before a stop** (#1405, `apps/api/src/common/shutdown.ts`). `SHUTDOWN_DRAIN_SECONDS` is an environment variable, default 0, which keeps the previous behaviour: answers being written end as `interrupted` and the process exits within 3 seconds. Above 0, on SIGTERM or SIGINT:

- `GET /api/health/ready`, which is public, answers 503 and says only that the server is stopping (`shutdown: down`). `/api/health/live` stays 200.
- Requests that still arrive are served as before, with the same guards, permissions and limits.
- Background jobs are given back at once; the process waits for the answers being written, at least 10 seconds and at most the limit. Those still running then end as `interrupted`.

The platform's time before it kills the process must be longer than the limit.

**A server that dies without a signal.** The process that writes a Data Agent answer records a sign of life every 5 seconds. After 20 seconds without one, any process ends the answer as `failed` with the code `interrupted`, by a conditional write so that only one does, and audits `data_agent.answer_interrupted` with the message, chat and ontology ids only (benchmark trials are not audited). Times are written and compared in the database's time. Background jobs keep a limit of 2 minutes ([ARCHITECTURE.md](ARCHITECTURE.md#57-background-jobs)).

Several servers are not supported for real users yet ([what is missing](ARCHITECTURE.md#510-before-several-servers-serve-real-users)).

### Guard Execution Flow

The authorization system uses three guards that execute in sequence:

```mermaid
flowchart TD
    A[Request Received] --> B{Endpoint has @Public?}
    B -->|Yes| Z[Skip Guards - Allow Access]
    B -->|No| C[1. JwtAuthGuard]

    C --> D{Valid JWT Token?}
    D -->|No| E[401 Unauthorized]
    D -->|Yes| F{User Active?}
    F -->|No| E
    F -->|Yes| G[Attach user to request]

    G --> H[2. RolesGuard]
    H --> I{Endpoint requires roles?}
    I -->|No| M[Skip to next guard]
    I -->|Yes| J{User has ANY required role?}
    J -->|No| K[403 Forbidden]
    J -->|Yes| M

    M --> N[3. PermissionsGuard]
    N --> O{Endpoint requires permissions?}
    O -->|No| S[All Guards Passed]
    O -->|Yes| P{User has ALL required permissions?}
    P -->|No| Q[403 Forbidden - List Missing]
    P -->|Yes| S

    S --> T[Execute Controller Method]
```

**Guard Logic:**

1. **JwtAuthGuard** (Global, Required by default)
   - Checks for `@Public()` decorator - if present, skip all auth
   - Validates JWT token from `Authorization: Bearer <token>` header
   - Loads user with roles and permissions from database
   - Verifies user is active
   - Attaches `AuthenticatedUser` object to `request.user`

2. **RolesGuard** (OR Logic)
   - Checks for `@Roles()` decorator - if absent, allow access
   - Extracts required roles from decorator metadata
   - Checks if user has **ANY** of the required roles
   - Returns 403 if user lacks all required roles
   - Example: `@Roles('admin', 'contributor')` - user needs admin OR contributor

3. **PermissionsGuard** (AND Logic)
   - Checks for `@Permissions()` decorator - if absent, allow access
   - Extracts required permissions from decorator metadata
   - Checks if user has **ALL** required permissions
   - Returns 403 with list of missing permissions if check fails
   - Example: `@Permissions('users:read', 'users:write')` - user needs BOTH

4. **AccessGuard** (level on the item)
   - Runs on routes of a connection, semantic model or ontology that declare `@Auth({ access })`, after the permissions ([Access per item](#access-per-item))
   - 404 without access, 403 `ACCESS_LEVEL_REQUIRED` when the level is too low

**Why OR for Roles but AND for Permissions?**
- **Roles** are broad categories - "any admin or contributor can access"
- **Permissions** are specific capabilities - "needs both read AND write"
- This provides flexibility: `@Auth({ roles: ['admin'], permissions: ['system_settings:write'] })`

### Using Authorization Decorators

**Combined `@Auth()` Decorator (Recommended):**
```typescript
import { Auth } from './auth/decorators';
import { ROLES, PERMISSIONS } from './common/constants/roles.constants';

// Just authentication, no role/permission requirements
@Auth()
@Get('profile')
async getProfile(@CurrentUser() user: RequestUser) { }

// Require admin role
@Auth({ roles: [ROLES.ADMIN] })
@Get('users')
async listUsers() { }

// Require specific permissions
@Auth({ permissions: [PERMISSIONS.SYSTEM_SETTINGS_WRITE] })
@Patch('system-settings')
async updateSystemSettings() { }

// Combine roles and permissions
@Auth({
  roles: [ROLES.ADMIN],
  permissions: [PERMISSIONS.USERS_WRITE]
})
@Patch('users/:id')
async updateUser() { }
```

`@Auth` also documents the route in the API reference. `webSessionOnly: true` refuses a personal access token.

**Individual Decorators:**

Prefer `@Auth`. A route guarded this way must also document its credentials with `ApiSignedIn()` or `ApiWebSession()`.
```typescript
import { UseGuards } from '@nestjs/common';
import { JwtAuthGuard, RolesGuard } from './auth/guards';
import { Roles } from './auth/decorators';
import { ApiSignedIn } from './openapi/api-credentials';

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'contributor')
@ApiSignedIn()
@Get('dashboard')
async getDashboard() { }
```

**Public Endpoints:**
```typescript
import { Public } from './auth/decorators';

@Public()
@Get('auth/providers')
async getProviders() {
  // No authentication required
}
```

---

## 4. Email Allowlist Access Control

### Overview

The application implements an **email allowlist** as an additional security layer to restrict access to pre-authorized users only. This feature prevents unauthorized users from gaining access even if they successfully authenticate via OAuth.

**Security Benefits:**
- Prevents open registration - only invited users can access the application
- Provides administrative control over who can login
- Tracks when allowlist entries are claimed (first login)
- Prevents accidental removal of access for existing users

### Allowlist Enforcement Flow

```mermaid
flowchart TD
    A[OAuth Callback] --> B{Email == INITIAL_ADMIN_EMAIL?}
    B -->|Yes| J[Bypass Allowlist Check]
    B -->|No| C{Email in allowed_emails?}
    C -->|No| D[Reject Login]
    D --> E[Redirect to /auth/callback?error=message]
    C -->|Yes| F{User Already Exists?}
    F -->|Yes| K[Load Existing User]
    F -->|No| G[Create New User]
    G --> H[Mark Allowlist Entry as Claimed]
    H --> I[Set claimedById + claimedAt]
    I --> K
    J --> K
    K --> L[Generate JWT Tokens]
    L --> M[Successful Login]
```

### Allowlist Table Schema

```typescript
model AllowedEmail {
  id          String    @id @default(uuid())
  email       String    @unique              // Pre-authorized email
  addedById   String?                        // Admin who added this
  addedAt     DateTime  @default(now())      // When it was allowlisted
  claimedById String?   @unique              // User who claimed it
  claimedAt   DateTime?                      // When user first logged in
  notes       String?                        // Optional admin notes
  invitedRole String?                        // Role an invited user gets at first sign-in
}
```

**Key Fields:**
- `email` - Unique constraint ensures no duplicates
- `claimedById` - Unique constraint (one user per allowlist entry)
- `claimedAt` - Null = pending, populated = claimed

### Status Types

| Status | Description | claimedById | claimedAt |
|--------|-------------|-------------|-----------|
| **Pending** | Email added but user hasn't logged in yet | `null` | `null` |
| **Claimed** | User has successfully logged in | User ID | Timestamp |

### Admin Operations

#### Add Email to Allowlist

**Endpoint:** `POST /api/allowlist`

**Permission Required:** `allowlist:write` (Admin only)

**Request:**
```json
{
  "email": "newuser@example.com",
  "notes": "New team member starting next week"
}
```

**Business Logic:**
1. Validate email format
2. Check for duplicates (return 409 if exists)
3. Create allowlist entry with `addedById` = current admin
4. Audit log the addition

**Use Case:** Admins pre-authorize users before they attempt their first login.

---

#### Remove Email from Allowlist

**Endpoint:** `DELETE /api/allowlist/:id`

**Permission Required:** `allowlist:write` (Admin only)

**Validation:**
- ✅ Can remove if `claimedById` is `null` (pending entry)
- ❌ Cannot remove if `claimedById` is populated (claimed entry)

**Rationale:** Prevents admins from accidentally removing access for existing users. To revoke access for existing users, use the user deactivation feature instead (`PATCH /api/users/:id` with `isActive: false`).

**Business Logic:**
1. Check if entry is claimed
2. If claimed, return 400 Bad Request with error message
3. If pending, delete entry
4. Audit log the removal

---

#### List Allowlist Entries

**Endpoint:** `GET /api/allowlist`

**Permission Required:** `allowlist:read` (Admin only)

**Query Parameters:**
- `status` - Filter by: `all`, `pending`, `claimed`
- `search` - Search by email
- `sortBy` - Sort by: `email`, `addedAt`, `claimedAt`
- `sortOrder` - Order: `asc`, `desc`

**Response Includes:**
- Email address
- Status (pending/claimed)
- Admin who added it
- When it was added
- User who claimed it (if claimed)
- When it was claimed (if claimed)
- Optional notes

### Bootstrap Admin Bypass

The `INITIAL_ADMIN_EMAIL` environment variable provides a special bypass to enable the first admin to login without being pre-added to the allowlist.

**Bootstrap Logic** (simplified from `AuthService.handleOAuthLogin`, `apps/api/src/auth/auth.service.ts`):
```typescript
const email = profile.email.toLowerCase();
const isAllowed = await this.allowlistService.isEmailAllowed(email);
const isInitialAdmin = this.isInitialAdminEmail(email);

if (!isAllowed && !isInitialAdmin) {
  throw new ForbiddenException('Your email is not authorized to access this application. Please contact an administrator.');
}
```

**Why This is Secure:**
- The admin must have access to the `.env` file (server access)
- Only one email bypasses the check
- After initial admin logs in, they can add other users to the allowlist
- The initial admin email is automatically added to the allowlist during database seeding

### Integration with User Provisioning

When a user with a allowlisted email successfully authenticates:

1. **Check allowlist** before user provisioning
2. **Create user** if they don't exist
3. **Mark entry as claimed** by setting:
   - `claimedById` = new user's ID
   - `claimedAt` = current timestamp
4. **Update is idempotent** - if user logs in again, allowlist entry remains claimed

### Audit Trail

All allowlist operations are logged to the `audit_events` table:

| Action | Actor | Target | Description |
|--------|-------|--------|-------------|
| `allowlist:add` | Admin User ID | Allowlist Entry ID | Admin added email to allowlist |
| `allowlist:remove` | Admin User ID | Allowlist Entry ID | Admin removed pending entry |

Claiming an entry at first sign-in sets `claimedById` and `claimedAt`; it writes no audit row of its own.

### Security Considerations

**Protection Against:**
- ✅ Unauthorized access - Only allowlisted emails can login
- ✅ Open registration - No public signup, invitation-only
- ✅ Accidental removal - Cannot delete claimed entries

**Edge Cases Handled:**
- Email case-insensitivity (normalized to lowercase)
- Duplicate email prevention (unique constraint)
- Race condition on claim (unique constraint on claimedById)
- Orphaned allowlist entries (admin can clean up pending entries)

**Best Practices:**
- Add users to allowlist before sharing OAuth link
- Use notes field to track why user was allowlisted
- Regularly audit claimed vs pending entries
- Use user deactivation (`isActive: false`) instead of allowlist removal for revoking access

---

## 5. Request Lifecycle

### End-to-End Protected Request Flow

This diagram shows the complete security lifecycle of a protected API request:

```mermaid
sequenceDiagram
    participant Client
    participant Nginx
    participant API
    participant JwtAuthGuard
    participant JwtStrategy
    participant RolesGuard
    participant PermissionsGuard
    participant Controller
    participant Database

    Client->>Nginx: GET /api/users<br/>Authorization: Bearer <jwt>
    Nginx->>Nginx: Add security headers<br/>(X-Frame-Options, X-XSS-Protection, etc.)
    Nginx->>API: Forward request with headers

    API->>JwtAuthGuard: canActivate(context)
    JwtAuthGuard->>JwtAuthGuard: Check @Public() decorator

    alt Endpoint is @Public()
        JwtAuthGuard->>Controller: Allow access (skip auth)
    else Protected endpoint
        JwtAuthGuard->>JwtStrategy: validate(payload)
        JwtStrategy->>JwtStrategy: Extract JWT from Authorization header
        JwtStrategy->>JwtStrategy: Verify signature with JWT_SECRET

        alt Invalid signature or expired
            JwtStrategy->>Client: 401 Unauthorized
        else Valid JWT
            JwtStrategy->>Database: Query user + roles + permissions<br/>WHERE id = payload.sub
            Database->>JwtStrategy: Return user data

            alt User not found or inactive
                JwtStrategy->>Client: 401 Unauthorized
            else User found and active
                JwtStrategy->>JwtAuthGuard: Return AuthenticatedUser
                JwtAuthGuard->>API: Attach user to request

                API->>RolesGuard: canActivate(context)
                RolesGuard->>RolesGuard: Check @Roles() decorator

                alt No roles required
                    RolesGuard->>API: Allow (skip check)
                else Roles required
                    RolesGuard->>RolesGuard: Check user.roles vs required roles

                    alt User lacks required role
                        RolesGuard->>Client: 403 Forbidden<br/>"Required roles: admin"
                    else User has required role
                        RolesGuard->>API: Allow
                    end
                end

                API->>PermissionsGuard: canActivate(context)
                PermissionsGuard->>PermissionsGuard: Check @Permissions() decorator

                alt No permissions required
                    PermissionsGuard->>Controller: Allow (skip check)
                else Permissions required
                    PermissionsGuard->>PermissionsGuard: Check user.permissions vs required

                    alt User lacks permissions
                        PermissionsGuard->>Client: 403 Forbidden<br/>"Missing permissions: users:write"
                    else User has all permissions
                        PermissionsGuard->>Controller: Allow
                        Controller->>Database: Execute business logic
                        Database->>Controller: Return data
                        Controller->>Client: 200 OK + Response data
                    end
                end
            end
        end
    end
```

**Security Checkpoints:**
1. **Nginx Layer**: Security headers, rate limiting (if configured)
2. **JWT Validation**: Signature, expiration, user exists and active
3. **Role Check**: User has required role (if specified)
4. **Permission Check**: User has all required permissions (if specified)
5. **Business Logic**: Controller executes with verified user context

**Request Object After Guards:**
```typescript
interface FastifyRequest {
  user: AuthenticatedUser;  // Full user object with relations
  requestUser: RequestUser; // Simplified user object
}

interface AuthenticatedUser {
  id: string;
  email: string;
  isActive: boolean;
  userRoles: Array<{
    role: {
      name: string;
      rolePermissions: Array<{
        permission: { name: string; }
      }>;
    };
  }>;
}

interface RequestUser {
  id: string;
  email: string;
  roles: string[];        // ['admin', 'viewer']
  permissions: string[];  // ['users:read', 'users:write', ...]
}
```

---

## 6. Database Security Model

### Security Tables ERD

```mermaid
erDiagram
    User ||--o{ UserIdentity : "has"
    User ||--o{ UserRole : "has"
    User ||--o{ RefreshToken : "has"
    User ||--o{ AuditEvent : "performs"
    User ||--o{ AllowedEmail : "added by"
    User ||--o| AllowedEmail : "claimed by"
    Role ||--o{ UserRole : "assigned to"
    Role ||--o{ RolePermission : "has"
    Permission ||--o{ RolePermission : "granted to"

    User {
        uuid id PK
        string email UK "Unique identifier"
        string displayName "User override"
        string providerDisplayName "From OAuth"
        string profileImageUrl "User override"
        string providerProfileImageUrl "From OAuth"
        boolean isActive "Account status"
        timestamptz createdAt
        timestamptz updatedAt
    }

    UserIdentity {
        uuid id PK
        uuid userId FK
        string provider "google, microsoft, etc"
        string providerSubject "OAuth sub claim"
        string providerEmail "Email from provider"
        timestamptz createdAt
    }

    Role {
        uuid id PK
        string name UK "admin, contributor, viewer"
        string description
    }

    Permission {
        uuid id PK
        string name UK "users:read, system_settings:write"
        string description
    }

    RolePermission {
        uuid roleId FK,PK
        uuid permissionId FK,PK
    }

    UserRole {
        uuid userId FK,PK
        uuid roleId FK,PK
    }

    RefreshToken {
        uuid id PK
        uuid userId FK
        string tokenHash UK "SHA256 hash of token"
        timestamptz expiresAt "Token expiration"
        timestamptz createdAt
        timestamptz revokedAt "NULL if active"
    }

    AuditEvent {
        uuid id PK
        uuid actorUserId FK "Who performed action"
        string action "user.created, settings.updated"
        string targetType "user, system_settings"
        string targetId "ID of affected resource"
        json meta "Additional context"
        timestamptz createdAt
    }

    AllowedEmail {
        uuid id PK
        string email UK "Pre-authorized email address"
        uuid addedById FK "Admin who added this email"
        timestamptz addedAt "When email was allowlisted"
        uuid claimedById FK,UK "User who claimed this entry"
        timestamptz claimedAt "When user first logged in"
        string notes "Optional admin notes"
    }
```

**Table Descriptions:**

| Table | Purpose | Security Features |
|-------|---------|-------------------|
| `users` | Core user accounts | `isActive` flag for soft deletion, prevents auth |
| `user_identities` | OAuth provider links | `provider + providerSubject` unique constraint |
| `user_credentials` | Password hash and lockout state | Argon2id encoded string; one row per user; cascade delete; never returned or logged |
| `roles` | Role definitions | Seeded at deployment, rarely modified |
| `permissions` | Permission definitions | Seeded at deployment, rarely modified |
| `role_permissions` | Role-to-permission mapping | Defines RBAC matrix |
| `user_roles` | User role assignments | Modified by admins via API, cascade delete |
| `refresh_tokens` | Active refresh tokens | SHA256 hashed, includes revocation timestamp; `device_code_id` links a token to its device session |
| `allowed_emails` | Email allowlist | Restricts access, tracks claim status, prevents removal if claimed; optional `invited_role` |
| `audit_events` | Security audit log | Immutable log of all security events |

### Audit Logging

The `audit_events` table provides a comprehensive audit trail for compliance and security monitoring.

**Audited Events:**
- User account creation
- User role assignments/changes
- User activation/deactivation
- System settings modifications
- User settings modifications
- Allowlist email additions/removals
- Allowlist entry claims (when user first logs in)
- Authentication events (login, logout, token refresh)
- A semantic model made from a file (`semantic_model.created_from_file`), with ids, codes and counts only; never a table name, description, query or the document
- Ontology deletion (`ontology.deletion_started`, `.deletion_stopped` with step and code, `.deletion_continued` with step, and `ontology.deleted` with the name and the items deleted per step; never a chat title, question, description, person's name or value)
- Data Agent answers (`data_agent.answer_completed`, and `data_agent.answer_stopped` when the owner stops one) and answer feedback (`data_agent.feedback_recorded`, `.feedback_removed`, `.feedback_reviewed`), with ids, outcomes and ratings only (see "Answer feedback and the review queue")
- Answer reviews (`data_agent.answer_reviewed`, `.answer_review_removed`) and keeping traces (`data_agent.traces_kept`, `.traces_keep_removed`), with ids, codes, counts and booleans only (see "Answer reviews")
- Answers reads and downloads (`data_agent.answers_listed`, `data_agent.answer_viewed`, `data_agent.answers_exported`), with ids, filters, page numbers, format and counts only (see "Answers")
- Question usage reads and downloads (`data_agent.question_groups_listed`, `data_agent.usage_exported`), with ids, filters, page numbers, format and counts only (see "Question usage")
- Data gaps downloads (`ontology.data_gaps_exported`), with the ontology id, filters, format and counts only (see "Question usage")
- Suggested verified queries read, dismissed and restored (`data_agent.query_suggestions_listed`, `data_agent.query_suggestion_dismissed`, `data_agent.query_suggestion_restored`), with ids, period, page numbers, pattern key and counts only (see "Question usage")
- Data Agent diagnostics downloads (`data_agent.diagnostics_exported`, and `data_agent.diagnostics_viewed` when an administrator downloads one answer), with ids, enumerated filter values, times, level, format, counts and scope only (see "Diagnostics downloads")
- AI usage downloads (`ai_usage.exported`), with the detail, the format, the period, the filters (ids and codes) and the number of rows only
- Trace retention (`data_agent.traces_purged`): system actor (no user), with counts, the cut-off, the period, the batch count and whether the run was complete (see "Trace retention"). The same for the traces of AI suggestions and drafts on a semantic model (`semantic_model.traces_purged`)
- Question usage rebuild started (`data_agent.usage_rebuild_started`), with ids only
- Question usage retention (`data_agent.usage_purged`): system actor (no user), with the cut-off and the number of records deleted
- AI usage retention (`ai_usage.purged`): system actor (no user), with the cut-off day and the number of rows deleted
- Change history retention (`change_history.retention_purged`): system actor (no user), with the period, the cut-off day and the numbers of versions, semantic models and ontologies

**Audit Event Structure:**
```typescript
interface AuditEvent {
  id: string;
  actorUserId: string | null;  // null for system actions
  action: string;               // e.g., 'user.role_assigned'
  targetType: string;           // e.g., 'user', 'system_settings'
  targetId: string;             // ID of affected resource
  meta: Record<string, any>;    // Additional context (changes, IP, etc.)
  createdAt: Date;
}
```

**Example Audit Entries:**
```json
[
  {
    "action": "user.created",
    "actorUserId": null,
    "targetType": "user",
    "targetId": "uuid-123",
    "meta": {
      "email": "user@example.com",
      "provider": "google",
      "initialRole": "viewer"
    }
  },
  {
    "action": "user.role_assigned",
    "actorUserId": "admin-uuid",
    "targetType": "user",
    "targetId": "user-uuid",
    "meta": {
      "role": "admin",
      "previousRoles": ["viewer"]
    }
  }
]
```

**Indexed Fields** (for query performance):
- `actorUserId` - Find all actions by a user
- `targetType + targetId` - Find all events for a resource
- `createdAt` - Time-based queries and retention policies

---

### Connection settings, storage folders and error texts

- **Settings.** Changing where or how a connection signs in needs its password again, except for an administrator. Only an administrator changes the settings of a connection that a data import made ([rules](specs/DATABASE-CONNECTIONS.md#changing-settings)).
- **Storage connections.** With a `pathPrefix` the connection reads that folder only. Without one it reads what its login may, other buckets included ([rules](specs/CLOUD-STORAGE-CONNECTIONS.md#what-a-storage-connection-can-read)).
- **A failing data source.** Its text reaches a person only through "Test connection", or as an SQL error about their own statement, with addresses replaced. Schema discovery answers a reason code, and the logs of these failures hold ids, reasons and codes.
- **Other errors.** An unexpected error answers 500 with a fixed message. The public health routes, the sign-in callbacks, a failed data import and a generation run without an error code give fixed texts.

## 7. File Storage Security

The storage system implements multiple layers of security to protect uploaded files and prevent unauthorized access.

### Upload Validation

Both upload routes of the storage objects, the simple upload and the resumable upload, apply `MAX_FILE_SIZE` and `ALLOWED_MIME_TYPES` (`apps/api/src/storage/objects/`: `upload-policy.ts`, `file-type.ts`, `objects.service.ts`).

| Rule | Behaviour |
|------|-----------|
| Size | `MAX_FILE_SIZE` bytes, 10 GB by default. The simple upload also stops at 100 MB (the multipart limit in `main.ts`): a file cut there is refused, not stored in part |
| Type | The type is determined by Knecta, and that type is stored, not the one the client declared. It must be on `ALLOWED_MIME_TYPES`: exact types or families such as `image/*` |
| Default allowed types | JPEG, PNG, GIF, WebP, PDF, CSV, Excel (`.xlsx`, `.xls`). Video is not on the list |
| Refusals | 413 `FILE_TOO_LARGE`; 415 `FILE_TYPE_NOT_ALLOWED`; 400 `FILE_SIZE_MISMATCH` (a resumable upload whose stored size is not the declared one) |
| Nothing kept | A refused simple upload leaves no object and no record. A resumable upload is checked at init (declared size and type) and again at completion (stored size and leading bytes); a refusal there deletes the object and the record and is audited `storage:upload:rejected`. If the object cannot be deleted, the record stays as `failed` |

**What the check can tell.** It reads the first 8 KB and the file name, not the whole file:

- Images, PDF and video are recognized by their leading bytes.
- Zip-based files (`.xlsx`, `.docx`, `.pptx`, `.zip`) and older Office files (`.xls`, `.doc`, `.ppt`) are recognized as their container; the extension says which format is inside, and that is not verified.
- Text formats (CSV, TSV, plain text, JSON) have no signature. The first 8 KB must hold no NUL byte (UTF-16 with a byte order mark passes), the extension names the format and the declared type must agree. The rest of the file is not looked at.

This is not a malware scan. Treat uploaded objects as untrusted.

**Data imports are not covered.** `POST /api/data-imports/upload` has its own upload path: it checks the extension (`.csv`, `.xlsx`, `.xls`) and a 100 MB limit, and only logs an unexpected MIME type ([`specs/DATA_IMPORT.md`](specs/DATA_IMPORT.md#file-upload-validation)). The two variables do not apply to it.

**Context files of a semantic model are not covered either.** `POST /api/semantic-models/:id/context/files` (`semantic_models:write`, 60 per user per minute, 50 files per model) has its own path: a PDF is told by its leading bytes, text types (`.md .txt .csv .yaml .yml .json .sql`) by name and a UTF-8 or UTF-16 check; limits are 50 MB and 1,000 pages for a PDF (settings), 20 MB for text, 20 MB of characters and 120 seconds. The body limit is 52 MB, in the API and in one nginx location. The upload is streamed to a temporary file (mode 0600) and **the bytes are not kept**: only the text is. The document is parsed only in a forked process (`common/documents/`) with a heap limit and a memory kill, a minimal environment, no network, no writes, child processes or native code. PDFs are read by `pdfjs-dist`, text layer only (no fonts from the system, no WebAssembly, no XFA). File names and text are never logged or audited; audit rows hold ids, counts and codes. The text goes into AI prompts, so treat it as untrusted input and LLM traces as sensitive. See [`specs/SEMANTIC-MODELS.md`](specs/SEMANTIC-MODELS.md#context-files).

### Access Control

The storage system enforces strict ownership and permission-based access:

**Owner-Only Access (Default):**
- Users can only access their own uploaded files
- Object queries filtered by `uploaded_by_id = current_user.id`
- Download URLs only generated for owned objects
- Delete operations restricted to owner

**No read or write override:** an administrator cannot read or change another user's object through these routes. Every object route checks `uploadedById` against the caller.

**Permission Model:**
| Permission | Description | Granted To |
|------------|-------------|------------|
| `storage:read` | Read own objects, get download URLs | Admin, Contributor, Viewer |
| `storage:write` | Upload and update own objects | Admin, Contributor |
| `storage:delete_any` | Delete any object | Admin (seeded; the delete route still checks ownership) |

**Ownership Validation** (`ObjectsService.getObjectWithAuthCheck`):
```typescript
if (object.uploadedById !== userId) {
  throw new ForbiddenException('You do not have access to this object');
}
```

### Signed URLs

The storage system uses time-limited presigned URLs for secure file access:

**Download URLs:**
- Generated via S3 presigned GET URLs
- Default expiration: 1 hour (3600 seconds)
- Configurable per-request via `expiresIn` parameter
- URLs cannot be reused after expiration
- No AWS credentials exposed to client

**Upload URLs (Multipart):**
- Generated via S3 presigned PUT URLs for each part
- Expiration: 1 hour per part URL (the provider default); a URL stays usable until it expires
- Direct-to-S3 upload (bypasses application server for performance)

**Security Properties:**
- URLs cryptographically signed by AWS credentials
- Tampering detected via signature validation
- Time-based expiration prevents long-lived access
- Scoped to specific S3 operation (GET or PUT)

**Example Presigned URL Generation:**
```typescript
async generateDownloadUrl(objectId: string, expiresIn = 3600): Promise<string> {
  const object = await this.findById(objectId);

  return this.storageProvider.getSignedDownloadUrl(
    object.storageKey,
    expiresIn,
  );
}
```

### S3 Security Configuration

**Recommended S3 Bucket Security Settings:**

**IAM Roles (Production):**
- Use EC2/ECS IAM roles instead of static credentials
- Principle of least privilege: grant only required S3 permissions
- Rotate credentials if using access keys

**Server-Side Encryption** (Knecta sets no encryption header; turn on default encryption on the bucket):
```typescript
// Enable SSE-S3 (AWS-managed keys)
ServerSideEncryption: 'AES256'

// Or SSE-KMS (customer-managed keys)
ServerSideEncryption: 'aws:kms'
KMSKeyId: 'arn:aws:kms:region:account:key/key-id'
```

**Block Public Access:**
```json
{
  "BlockPublicAcls": true,
  "IgnorePublicAcls": true,
  "BlockPublicPolicy": true,
  "RestrictPublicBuckets": true
}
```

**Access Logging:**
- Enable S3 access logs for audit trail
- Log bucket: separate from application bucket
- Review logs for suspicious access patterns

**Versioning:**
- Enable versioning for accidental deletion protection
- Configure lifecycle policy to archive old versions

**CORS Configuration:**
```json
{
  "CORSRules": [
    {
      "AllowedOrigins": ["https://yourdomain.com"],
      "AllowedMethods": ["PUT"],
      "AllowedHeaders": ["*"],
      "MaxAgeSeconds": 3000
    }
  ]
}
```

**Bucket Policy Example:**
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": "arn:aws:s3:::bucket-name/*",
      "Condition": {
        "Bool": { "aws:SecureTransport": "false" }
      }
    }
  ]
}
```

### Audit Logging

Storage changes are logged to the `audit_events` table (starting an upload and generating a download URL are not):

**Logged Events:**

| Event | Action | Description |
|-------|--------|-------------|
| Upload Completed | `storage:upload:complete` | File upload finalized successfully |
| Upload Aborted | `storage:upload:abort` | Upload cancelled by user or system |
| Upload Rejected | `storage:upload:rejected` | A resumable upload refused at completion (size or type) |
| Object Deleted | `storage:object:delete` | Object and file removed |
| Metadata Updated | `storage:object:metadata:update` | Custom metadata modified |

**Audit Event Structure:**
```typescript
{
  actorUserId: 'user-uuid',
  action: 'storage:upload:complete',
  targetType: 'storage_object',
  targetId: 'object-uuid',
  meta: {
    objectName: 'document.pdf',
    size: 1048576,
    mimeType: 'application/pdf',
    partsCount: 3
  },
  createdAt: '2024-01-01T12:00:00Z'
}
```

**Monitoring Queries:**
```sql
-- Large file uploads
SELECT * FROM audit_events
WHERE action = 'storage:upload:complete'
  AND (meta->>'size')::bigint > 1073741824  -- 1GB
ORDER BY created_at DESC;

-- Suspicious deletion patterns
SELECT actor_user_id, COUNT(*) as delete_count
FROM audit_events
WHERE action = 'storage:object:delete'
  AND created_at > NOW() - INTERVAL '1 hour'
GROUP BY actor_user_id
HAVING COUNT(*) > 10;
```

### Security Best Practices

**Do's:**
- ✅ Use IAM roles instead of access keys in production
- ✅ Enable S3 server-side encryption
- ✅ Set short expiration times on presigned URLs
- ✅ Validate file types server-side (never trust client)
- ✅ Enforce file size limits to prevent abuse
- ✅ Monitor audit logs for suspicious patterns
- ✅ Block public access on S3 buckets
- ✅ Use HTTPS for all S3 operations
- ✅ Implement virus scanning for user uploads (recommended)

**Don'ts:**
- ❌ Never commit AWS credentials to source control
- ❌ Never allow unrestricted file uploads
- ❌ Never rely on client-side MIME type validation
- ❌ Never use long-lived presigned URLs (> 1 hour)
- ❌ Never skip ownership validation on operations
- ❌ Never expose S3 bucket names in error messages
- ❌ Never allow executable file uploads (.exe, .sh, .bat)

---

## 8. Infrastructure Security

### Nginx Security Headers

The Nginx reverse proxy applies security headers to all responses:

```nginx
# Security headers
add_header X-Frame-Options "SAMEORIGIN" always;
add_header X-Content-Type-Options "nosniff" always;
add_header X-XSS-Protection "1; mode=block" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
```

| Header | Value | Purpose |
|--------|-------|---------|
| `X-Frame-Options` | `SAMEORIGIN` | Prevents clickjacking - only allow framing from same origin |
| `X-Content-Type-Options` | `nosniff` | Prevents MIME sniffing - force declared content type |
| `X-XSS-Protection` | `1; mode=block` | Legacy XSS protection for older browsers |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Limit referrer info sent to external sites |

**Additional Headers (Recommended for Production):**
```nginx
# Add these for enhanced security
add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;  # HTTPS only
add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';" always;
add_header Permissions-Policy "geolocation=(), microphone=(), camera=()" always;
```

### CORS Configuration

The application is served same-origin through Nginx:

- Frontend: `http://localhost:8319/`
- API: `http://localhost:8319/api`
- API reference: `http://localhost:8319/api/docs`

CORS is still enabled in the API (`apps/api/src/oauth/oauth-cors.ts`):

- OAuth discovery, token, revocation and registration routes and the MCP endpoint accept any origin, without credentials.
- Every other route allows, with credentials, only the origin of `APP_URL`, or the origins listed in `CORS_ORIGIN` when it is set (one origin, or several separated by commas). A caller's origin is never reflected.
- `*` and entries that are not an http(s) origin are ignored, with a warning at start-up. When `CORS_ORIGIN` has no usable entry, the origin of `APP_URL` applies. When `APP_URL` cannot be read either, no cross-origin request is allowed.

`CORS_ORIGIN` is needed only when the web app is served from another origin than `APP_URL`. It replaces the `APP_URL` origin, it does not add to it.

### API reference switch (#808)

The system setting `apiDocs.enabled` (default on) switches the API reference.

- While it is on, anyone who can reach the server can read the page (`/api/docs`) and the OpenAPI document (`/api/openapi.json`, `/api/docs-yaml`) without signing in.
- While it is off, these addresses and the page's files (`/api/docs/assets/...`) answer 404, the same as an unknown address. A setting that cannot be read also means off.
- The switch hides documentation only. No route or permission changes.

### API reference page (#809)

The page at `/api/docs` is Scalar API Reference. The API serves the page and its files; the browser file is vendored (see [DEVELOPMENT.md](DEVELOPMENT.md#the-api-reference-page)).

- It uses no CDN, outside service, proxy, telemetry or AI feature. The browser talks to Knecta only.
- A token entered on the page stays in the page's memory only. It is not written to browser storage and is gone after a reload.

The API sends this content security policy with the page:

```
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:;
connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none';
frame-ancestors 'none'
```

Scripts come from the page's own origin only. No inline script and no `eval` is allowed. The one exception is inline styles (`style-src 'unsafe-inline'`): the vendored browser file needs them, because it adds style elements, one of them without a nonce, and style attributes.

### Environment Secrets

**Critical Secrets (Must Protect):**

| Variable | Purpose | Security Requirement |
|----------|---------|---------------------|
| `JWT_SECRET` | Signs JWT tokens | Min 32 chars, random, never commit |
| `COOKIE_SECRET` | Cookie signing secret (falls back to `JWT_SECRET`) | Min 32 chars, random, never commit |
| `GOOGLE_CLIENT_SECRET` | OAuth with Google | From Google Console, never commit |
| `MICROSOFT_CLIENT_SECRET` | OAuth with Microsoft | From the Azure portal, never commit |
| `ENCRYPTION_KEY` | Encrypts stored connection and provider credentials | 32 bytes, random, never commit |
| `POSTGRES_PASSWORD` | Database password | Strong password, never commit |

**Generate Secrets:**
```bash
# Generate strong secrets (32+ characters)
openssl rand -base64 32

# Or use Node.js
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

**Environment File Security:**
```bash
# Never commit .env files
echo ".env" >> .gitignore
echo ".env.local" >> .gitignore
echo ".env.*.local" >> .gitignore

# Use .env.example for template (no real values)
cp .env.example .env
# Then fill in real values
```

**Production Secret Management:**
- Use secret management services (AWS Secrets Manager, Azure Key Vault, HashiCorp Vault)
- Inject secrets as environment variables at runtime
- Rotate secrets regularly (JWT_SECRET, GOOGLE_CLIENT_SECRET)
- Use different secrets per environment (dev, staging, prod)

---

### Model servers in your own network (#1389)

An administrator can give Knecta the address of a model server (`openai_compatible`, `apps/api/src/llm/own-server/`). The API then calls an address a person typed in, so:

- **Who:** only `llm_providers:write` (Admin) sets or tests an address.
- **Private addresses are allowed**, because they are the purpose. An administrator can therefore learn from the test whether a host and port in the network of the API answer. The test tells a status and a sentence of our own, never what the host wrote.
- **Link-local addresses are refused**: `169.254.0.0/16`, `fe80::/10`, the IPv6 forms that carry such an IPv4 address (mapped, compatible, NAT64, 6to4) and `fd00:ec2::254`. Clouds serve credentials there. The check is part of each connection, chat calls included: the lookup that is checked is the one that is connected to, so a name that changes its address between two lookups gets nowhere. Numeric forms such as `0xa9fea9fe` are normalised first.
- **Redirects are not followed**, and no other host is contacted: `OPENAI_BASE_URL`, proxy variables and library defaults have no effect.
- **Certificates are always checked.** `NODE_EXTRA_CA_CERTS` adds an authority; no switch turns the check off.
- **The API key and header values** are encrypted at rest and masked in responses. The client object of the library does not hold them: they are added to the request itself. They are in no log, audit row, trace or test message.
- **A stored secret is bound to its address**, for every provider type. A masked or left-out secret is taken from the store only while the address is the stored one. Otherwise someone who may edit a provider, but does not know its key, could read the key on a server of their own.

### Warehouse access from the agents

The Data Agent and the semantic model agent send LLM-written SQL to customer warehouses. The LLM reads user questions and, with web search on, web content, so that SQL is untrusted input. Warehouse access is read-only by construction, not by a keyword list alone:

1. **Application layer.** Every driver that runs agent SQL calls `validateReadOnly` (`apps/api/src/connections/drivers/read-only-sql.ts`) before it opens a connection: exactly one statement, starting with `SELECT` or `WITH` (or a dialect's discovery statement), write keywords checked on tokens outside literals and comments, data-modifying CTEs rejected, ambiguous lexical rules checked every way. [What the validator also refuses](#what-the-validator-also-refuses-676) lists more.
2. **Engine layer, where the engine offers one.** PostgreSQL runs the statement in a `READ ONLY` transaction over the single-statement extended protocol; Snowflake receives it with `MULTI_STATEMENT_COUNT = 1` (it has no read-only session mode); DuckDB sessions for S3 and Azure Blob disable the local file system and lock their configuration. Statement timeouts are 30 seconds on PostgreSQL and Snowflake.
3. **Warehouse privileges.** Admins connect with a read-only role. This is the only layer that stops every side effect, and the connection form and `docs/specs/DATABASE-CONNECTIONS.md` say so.

Rejections return `read-only: statement type not allowed (<reason>)` to the agent and are logged at warn level with the reason only, never the SQL.

#### What the validator also refuses (#676)

These rules hold for every statement `read-only-sql.ts` checks, not only dataset queries. Databricks has further rules, a deny list that does not stop a user-defined function: see [Databricks discovery (switched off)](specs/DATABASE-CONNECTIONS.md#databricks-discovery-switched-off).

- **Uncertain quoting.** Where a quoting rule is uncertain, the statement is read both ways. A disagreement is refused.
- **Backslash in a double-quoted name.** On Snowflake, DuckDB and SQL Server a backslash never ends or escapes a `"…"` name. PostgreSQL is deliberately read both ways, because the names Knecta builds there are also read by other engines' rules. MySQL, Databricks and unknown dialects are read both ways too.
- **Snowflake `SYSTEM$` functions** are refused.
- **`seq.NEXTVAL` and `seq.CURRVAL`** after a dot are refused in every dialect except PostgreSQL and DuckDB. There `t.nextval` is a column, and a sequence moves only by a call (`nextval()`, `setval()`), which is refused.
- **DuckDB settings, secrets, variables and environment.** No DuckDB statement may use `current_setting`, `getenv`, `getvariable`, `which_secret`, `duckdb_settings`, `duckdb_secrets`, `pg_settings` or any `pragma_*`, as a call or as a relation, quoted or not. A column with one of these names is allowed.
- **PostgreSQL administration, file and run-SQL-as-text functions.** A function is matched by its name, quoted or not, in any schema. The families are:
  - backends, configuration, WAL, backup, recovery and promotion (`pg_terminate_backend`, `pg_cancel_backend`, `pg_reload_conf`, `pg_rotate_logfile*`, `pg_switch_wal`, `pg_promote`, `pg_wal_replay_pause`, backup start and stop, and the like);
  - replication slots and origins (`pg_replication_origin_*`, slot create, copy, drop, advance and changes);
  - statistics and catalog changes (`pg_stat_reset*`, `pg_stat_statements_reset`, `pg_import_system_collations`, `pg_export_snapshot`);
  - session effects (`set_config`, `pg_sleep*`, `pg_advisory_*`, `pg_try_advisory_*`, `pg_notify`, `pg_logical_emit_message`, `nextval`, `setval`);
  - files and large objects (`pg_read_*`, `pg_ls_*`, `pg_stat_file`, `pg_file_*`, `lo_*`);
  - SQL given as text or other connections (`query_to_xml*`, `table_to_xml*`, `cursor_to_xml*`, `database_to_xml*`, `schema_to_xml*`, `ts_stat`, `ts_rewrite`, `dblink*`, `http`, `http_*`).
- **Data lake relations.** A table written with its folder must be in the folder's listing. Otherwise the statement is refused before anything is registered or sent, so a name such as `data.csv` is never read as a file. A bare name that is not found and may be a CTE is left to DuckDB, whose local file system is disabled.

**S3 credentials of a data lake session.** They are a DuckDB secret, not session settings ([#741](https://github.com/marinoscar/knecta/issues/741)). DuckDB shows settings in clear, and redacts the secret access key of a secret. When DuckDB loads `httpfs`, it copies `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` of the API's environment (Knecta's own storage keys) into its settings, so the session resets these three settings right after the load, and does not open when a reset fails. The refusal of the functions above stays as the first layer. When DuckDB does not accept the credentials, its message can quote the statement with the key, so only the kind of the error is kept. Details: [CLOUD-STORAGE-CONNECTIONS.md](specs/CLOUD-STORAGE-CONNECTIONS.md#s3-credentials).

### The sample data database

The sample data install ([SAMPLE-DATA.md](specs/SAMPLE-DATA.md)) creates a database on Knecta's own PostgreSQL server, as the Knecta database user.

- **Ownership.** It writes to or drops that database only when the install row says it created it and the database carries the comment with the row's id. A database or login of the same name that is not ours is refused and never changed.
- **Read-only login.** The connection uses a login of its own: no superuser, database or role rights, read-only transactions by default, `SELECT` on the sample's tables only, and a random password stored only in the encrypted connection. The install checks that it cannot write. There is no fallback to a read-write login.
- **Downloads.** Only on an administrator's request, from one pinned GitHub commit, each file checked by SHA-256 before anything is created.

### Validation before execution (Data Agent v2)

The Data Agent adds two checks in front of the read-only layers above. Neither replaces them.

1. **Join check.** Before any SQL leaves the SQL Builder, `checkAllQueryJoins` (`apps/api/src/data-agent/agent/utils/join-check.ts`) compares the joins the query uses against the relationships the join path resolver returned for that step. A join that is not a declared relationship triggers one regeneration (SSE event `join_check_failed`); a second violation ends the step as "cannot answer" with the reason. This limits what a prompt-injected or hallucinated query can reach through joins, but it is not an access control: it does not stop a query from reading a dataset that is already in the context pack.
2. **Dry run.** `runValidatedQuery` runs `validateReadOnly` and then a warehouse dry run (`EXPLAIN`, never `EXPLAIN ANALYZE`; Snowflake `EXPLAIN USING TEXT`) before the statement is executed. If the dry run fails, one repair is attempted and validated the same way. A statement that fails validation twice is never run.

The row cap (500 rows) is applied at the warehouse by each driver (cursor or streamed result), so a large result is not transferred. The statement is not rewritten for the cap.

**Several API processes** (#1404, [ARCHITECTURE](ARCHITECTURE.md#58-copies-in-memory-and-several-servers)). A change to who may use what reaches another process at these times: a changed or deleted connection at once (the row is read on every request, and pooled sessions and table listings are keyed by it); a disabled LLM provider chosen by name, or a replaced key, within 60 seconds; the password sign-in and API reference switches within 5 seconds. The joins and names an answer may use follow `ontologies.graph_version` at once. Request limits and login attempt counts are shared in PostgreSQL (#1406).

**Pooled sessions.** `WarehouseConnectionPool` keeps sessions open between agent queries. A pooled session holds decrypted credentials in memory only, as any live connection does. Credentials and SQL are never logged. Updating or deleting a connection evicts its sessions. Details: `docs/specs/DATABASE-CONNECTIONS.md`, "Agent queries: dry run, row cap and connection pool".

### Datasets from a query

A dataset's `source` can be a query (epic #666): SQL that a person wrote, or an AI drafted and a person accepted, and that Knecta runs on a customer warehouse. Spec: [SEMANTIC-MODELS.md](specs/SEMANTIC-MODELS.md#query-as-a-dataset-source-668).

#### Who can test a query, and what they see

**Any holder of `semantic_models:write` can run a query they write against a source of a model, and sees the first rows.** The rules limit the query to reading, and to the database of a source of the model. They do not limit it to the tables, schemas or columns of the model. So the person sees whatever the connection's login can read in that database. Admin and Contributor hold this permission by default, and Contributor is the default role of a new user.

Treat this when you grant the permission and when you choose the warehouse login:

- Give each connection a login that can only read, and only what these people may see.
- Do not rely on column hiding (below) to keep data from them.

#### Read-only layers

1. **Rules before any connection.** `checkDatasetQuery` (`apps/api/src/semantic-models/sources/dataset-query.ts`): one `SELECT` or `WITH ... SELECT` that parses, no write or lock, only schema-qualified tables of the model's sources, no file, no system catalog (`pg_catalog`, `information_schema` and the like) and no function in `FROM` other than `generate_series` and `unnest`. The tables are read twice, by the SQL parser and by a token scan, and the two must agree (`not_read_for_certain`). A refused query opens no connection. Each statement also passes `validateReadOnly`, including [what the validator also refuses](#what-the-validator-also-refuses-676).
2. **Read-only session where the engine offers one.** PostgreSQL only. `write_refused` reports a write that the session or the validator stopped after the rules passed it.
3. **The login's privileges.** The only layer that stops every side effect.

| Engine | Dataset queries | Read-only session | What protects besides the rules and the login |
|---|---|---|---|
| PostgreSQL | Yes | Yes (`READ ONLY` transaction) | Single-statement protocol, server statement timeout |
| Snowflake | Yes | No | `MULTI_STATEMENT_COUNT = 1`, session statement timeout |
| S3, Azure Blob (DuckDB) | Yes | No | Local file system disabled, configuration locked. At the time limit the DuckDB process of the session is killed |
| MySQL, SQL Server, Databricks | No (`sources/dataset-relation.ts`) | - | No dataset query runs on them |

The response of a test says what is true (`readOnlySession: in_place | not_offered | not_checked`), never "in place" where there is none. On PostgreSQL Knecta also reports whether the login may insert, update, delete or truncate the tables read (`readOnlyLogin`). It is reported, not enforced, and speaks only of table privileges on those tables. Elsewhere it is `unknown`.

Each statement of a test has a time limit and returns at most `testRowLimit` rows.

**Checked again on every read.** A stored query is not trusted because it was checked once: imports and hand edits of the model also put text there. `PATCH /api/semantic-models/:id` with a `model` body applies the import's checks of a new or changed query and the feature switch. Proofs, metric dry runs, drift, the value index, profiles, the Ontology Doctor and the Data Agent check the stored query against the rules again before anything connects, and run the read-only validator on the final statement.

A database's error message is read for an unknown column's name only when its error code means undefined column (PostgreSQL `42703`, Snowflake `000904`), or, on an engine without codes, when the message starts in the engine's own form; only a name the query itself holds is returned. Any other failure is `query_failed` with the engine's code.

#### A query over several connections

No connection runs it. Code builds one read-only `SELECT` per table, checks it, and runs it on that table's own connection, up to `dataAgent.research.intermediateRowCap` rows (over it: nothing runs). The connections are closed. The rows are loaded into an in-memory DuckDB session, which is then locked down: no file system, no extension loading, configuration locked. The person's query runs there, after the read-only validator. It runs in a process of its own, which gets none of the API's secrets and is killed at the time limit ([#686](https://github.com/marinoscar/knecta/issues/686)). That session holds no credentials and nothing is attached, so no connection sees another's tables. Nothing is cached.

- **Faithful or refused.** A value is never changed to make it load. A PostgreSQL column whose type or value cannot be carried exactly refuses the table (`input_type_not_supported`), naming source, table and column. The remedy is to leave the column out of the query, or to create a view in that database that casts it. These exact-value rules apply to PostgreSQL inputs; other engines are read as before.
- **A lost permission is not a missing table.** A login that lost the right to read a table is reported as `permission_denied`, and the check is `inconclusive` (could not be checked). The Ontology Doctor gives a remedy for each reason.

#### What happens to rows and values

- Test rows go into the response only: never stored, logged, audited, traced or sent to a model.
- A column is hidden when its name, or any column it derives from, matches `dataAgent.valueIndex.denyPatterns`, whatever its alias (`email AS contact` is hidden). Derivation is proven only for one `SELECT` over tables (also `WITH x AS (...) SELECT * FROM x`). Otherwise, when a deny-pattern name appears in the query, every result column is hidden. A hidden value is hidden at any depth of a nested value. The value index and the profile samples use the same function (`sensitiveColumnsOfQuery`). Deny patterns are a safeguard on screen, not access control. A name is tested as written and with each run of spaces, hyphens and dots as one `_`, so `E-Mail` and `Full Name` match as `e_mail` and `full_name` do ([#738](https://github.com/marinoscar/knecta/issues/738)). An ontology indexed before this change keeps such values until its value index is refreshed.
- Stored query datasets are data like any table: the value index stores distinct values of their low-cardinality text columns, a regeneration sends a profile (with sample values, as `semanticModel.profiling` allows) to the model, and answers use their result rows.

#### What is never logged, audited or sent to a model

- **Never logged or audited:** the query text, a row or value, a database's error message. Logs and audit rows (`semantic_model.dataset_query_tested`, `dataset_query_drafted`, `element_created`) hold ids, codes, counts and durations.
- **Never sent to a model:** the query text, by any generation, description, suggestion or Data Agent prompt. The one exception is the AI draft of a query, which sends the query in the editor. Test rows are never sent.
- **The Data Agent** names the dataset only. No prompt, SSE event, message metadata, diagnostics bundle or MCP result holds the query. Database errors of such a model are reduced to a kind, code and place.
- **The query is stored** in the semantic model document, so whoever can read or export the model reads it. Do not put a secret or a real value in it.

#### AI draft of a query

`POST /api/semantic-models/:id/dataset-queries/draft` (`semantic_models:write`, 20 per user per minute; off with `semanticModel.queryDatasets.ai.enabled`) sends a model provider and returns a proposed query. It never runs a query and creates no element.

- **Names only.** From the warehouse catalog the prompt takes schema, table and column names, data types, keys and comments. Never a value, sample, row, statistic, column default or test result. The request, the current query, the history, the generation context and catalog comments are free text and are sent as written: a value typed into one of them reaches the provider.
- **Output checked in code.** The answer must pass the read-only rules above and read only tables the catalog holds; a refused one is retried once, then not returned. Column names are not checked. The person still decides: a draft runs only if they test it, under the layers above.
- **Traces.** Each call is stored in `llm_traces` with the prompt and answer, so the request, history and query are in it. No route reads it. It is deleted after `semanticModel.traces.retentionDays` (default 90 days; see "Trace retention").
- **Never logged or audited:** the request, the history, a query or the prompt. The audit event `semantic_model.dataset_query_drafted` holds ids, source keys, the outcome, codes and counts. Schema names are logged by the catalog reads.
- No MCP tool and no Data Agent code reaches the draft (`apps/api/test/architecture/dataset-query-draft.spec.ts`).

#### Rate limits and switches

Limits are per user per minute, held in the API process, and answer 429 `RATE_LIMITED`.

| Action | Limit |
|---|---|
| Query test; `from-query`; a replace that changes the query; a column read that runs the query (shared) | 20 |
| AI draft | 20 |
| Element check | 30 |
| Schema changes (`GET .../drift`), which runs stored queries; 429 `TOO_MANY_REQUESTS` | 20 |

| Setting (system settings) | Off means |
|---|---|
| `semanticModel.queryDatasets.enabled` (on by default) | No route creates, changes, checks, tests or drafts a query dataset (403 `QUERY_DATASETS_DISABLED`). Stored datasets keep working and are still read by the other readers |
| `semanticModel.queryDatasets.ai.enabled` (on by default) | No AI draft (403 `QUERY_DRAFT_DISABLED`) |

#### Known limits

- **Exact-value rules** across connections apply to PostgreSQL inputs; other engines are read as before.
- **Error positions** on a PostgreSQL database with `SQL_ASCII` encoding can be off after non-ASCII text.
- **CI coverage.** CI runs the opt-in PostgreSQL specs named `test/dataset-query*.pg*`: `dataset-query-e2e.pg` in the job **Benchmarks End to End (fake model)**, the others in the job **Dataset Query Integration** (`dataset-query-integration` in `.github/workflows/ci.yml`; [TESTING.md](TESTING.md#datasets-from-a-query-end-to-end-677)).
- Snowflake and real file connections have not been exercised.

### Verified queries

A verified query is a saved question and SQL pair that the Data Agent shows to the model as an example for later questions on the same ontology. It changes answers for everyone who uses the ontology, so it is a trusted input and is controlled accordingly:

- **Only a person creates one.** Creating, updating, deleting and re-validating a verified query is possible only through `VerifiedQueriesController` (`/api/ontologies/:id/verified-queries`), which requires a signed-in user with `ontologies:write` (Admin and Contributor by default; Viewer has `ontologies:read` and can list them). No Data Agent tool, MCP tool or model output creates one. The architecture test `apps/api/test/architecture/verified-queries.spec.ts` checks which files may call the service's write methods.
- **Validated on the way in.** An active verified query must pass `validateReadOnly` and a warehouse dry run, or the request fails with 400. A query that stops passing after an ontology rebuild is disabled automatically (`revalidateForOntology`).
- **Audited with ids only.** `verified_query.created`, `.updated` and `.deleted` record ids and field names, not the question or SQL text.
- **Not executed as written.** A verified query is an example in a prompt. The model's generated SQL still goes through the join check, the read-only validator and the dry run.
- **Stored text.** The question and SQL are stored in `data_agent_verified_queries` in Knecta's database, with an embedding of the question. Do not put secrets or personal data in them.

### Answer feedback and the review queue

Users can rate a Data Agent answer (DA4.18, `apps/api/src/data-agent/feedback/`). The rating, reason and optional comment (at most 1,000 characters) are stored in `data_agent_answer_feedback`, one row per message and user, deleted with the message, chat, ontology or user.

- **Who writes it.** Only the chat's owner, with `data_agent:write`, through `PUT` and `DELETE /api/data-agent/chats/:chatId/messages/:messageId/feedback`. Another user's chat answers 404. Benchmark trial chats take no feedback (409).
- **Who reads it.** The owner sees their own feedback on their messages. The review queue (`GET /api/ontologies/:id/answer-feedback`) and the review status (`PATCH .../:feedbackId`) need `ontologies:write`. **A reviewer sees the question, the final SQL, an evidence summary, the rating, the reason and the comment of answers other people received on that ontology**, and the display name of who left the feedback. They see this because they administer the ontology: they can already read and change its verified queries and business layer, which shape every answer on it. A Viewer cannot open the queue. Benchmark trial chats are never listed. An administrator with `data_agent:diagnostics` also reads feedback, with its comment, through the [Answers](#answers) routes.
- **No automatic change.** Feedback is a signal. Nothing creates a verified query from it: "Save as verified query" opens the existing verified-query dialog prefilled, and the reviewer saves it through `POST /api/ontologies/:id/verified-queries` with the same validation as any other. `apps/api/test/architecture/verified-queries.spec.ts` is unchanged, and `apps/api/test/architecture/answer-feedback.spec.ts` checks that only the feedback service writes the table, that the feedback code never touches verified queries, and that no MCP, OAuth or job code reaches it. No MCP tool reads or writes feedback.
- **Audited with ids only.** `data_agent.feedback_recorded` (ids, the rating, whether a review was asked), `data_agent.feedback_removed` (ids) and `data_agent.feedback_reviewed` (ids, old and new review status). Never the comment, the question, SQL or a value.

### Answer reviews

A reviewer can record the cause of a failed answer and what was right (DIAG2.3, `apps/api/src/data-agent/feedback/answer-review.*`), one row per message in `data_agent_answer_reviews`, deleted with the message, chat or ontology.

- **Who writes and reads it.** A signed-in user with `ontologies:write` (web session or personal access token), through `GET`, `PUT` and `DELETE /api/ontologies/:id/answer-reviews/:messageId`. No agent node or tool, MCP tool, OAuth code or job writes one (`apps/api/test/architecture/answer-review.spec.ts`). It never creates or changes a verified query.
- **Access is not widened.** Only an answer that has feedback (it is already in the review queue) or a review can be reviewed; any other answer is 404. Benchmark trial chats take none (409). The review routes return no chat content, and the review is not in the share view, `GET /chats/:id` or any MCP result.
- **Corrected SQL** is checked read-only and dry-run on the warehouse and never executed in full; no row is stored. A check message can quote the SQL: it goes to the reviewer only.
- **Retention exemption.** `keepTraces` keeps the answer's traces, which can hold data values, past `retentionDays`. It is off by default, set per answer, audited when it changes, and reversible (turn it off or remove the review). Deleting the chat still removes everything.
- **In diagnostics.** A bundle has a `review` section with no person. `full` holds the SQL and note as written, so the owner of the chat can read them in their own download. `shareable` keeps the cause, the outcome, dataset and concept names, `tracesKept` and `reviewedAt`, replaces the SQL's literals and omits the note.
- **Never logged or audited:** the note, the SQL, a name, the question or a check message. Audit meta holds ids, the cause and outcome codes, counts and booleans.

### Answers

`GET /api/ontologies/:id/answers`, `.../answers/summary` and `.../answers/:messageId` (ANS.2, `apps/api/src/data-agent/answers/`; design: [`specs/ANSWERS.md`](specs/ANSWERS.md)). A web session or a personal access token may use them.

- **What an administrator sees.** With `data_agent:diagnostics`: every user's question text, display name (never an email), outcome, rating, model, tokens and duration, and for one answer its content and metadata (which hold SQL and result rows as stored), the feedback comments, the answer review and the conversation's other questions.
- **Downloads.** `.../answers/export` and `GET /api/data-agent/answers/export` (ANS.3) need `data_agent:diagnostics`; a reviewer has no download. The Excel or CSV file holds questions and display names (never an email) of up to 10,000 answers, but no comment, SQL, answer text, review note or cost. Text is never read as a formula. Sent with `Cache-Control: no-store`; file names hold ids only. 404 while the switch is off.
- **What a reviewer sees.** With `ontologies:write` only: one answer, when it has feedback or a review (else 403), with the same content, metadata, comments and review as an administrator. This is more than the review queue shows. Of its chat they see only the answers that have feedback or a review. The other questions of that chat are not returned. No list and no summary.
- **The switch.** `dataAgent.diagnostics.enabled` off closes the administrator's path: the list, the summary and one answer answer 404. A reviewer keeps the access above, so the ontology's Review tab keeps working. A caller with both permissions is then treated as a reviewer, and gets 404 for an answer without feedback or a review.
- **Never returned.** Benchmark trial chats and answers still being written.
- **Limits.** 120 lists, 120 summaries and 20 opened answers per user per minute, and 10 downloads, one count shared with the diagnostics export (429, counted over all API processes).
- **Audited with ids only.** `data_agent.answers_listed`: `ontologyId`, `filters` (codes, ids, times and a model name without spaces), `page`, `pageSize`, `count`, `total`. `data_agent.answer_viewed`: `ontologyId`, `chatId`, `messageId`. The summary is not audited. `data_agent.answers_exported`: `scope` (`ontology` or `all`), `ontologyId`, `filters`, `format`, `count`, `truncated`. No question, comment, SQL, answer or value is ever logged or audited. A failed audit write never fails the request.
- **No MCP, no share view.** `apps/api/test/architecture/diagnostics-not-mcp.spec.ts` forbids `src/mcp` importing the Answers code.
- **Writes nothing** but its audit rows. A verified query is still created only through the verified-query endpoints.

### Question usage

`GET /api/ontologies/:id/answers/usage/summary`, `.../patterns`, `.../elements` and `.../export` (QU.5), and the suggested verified queries at `GET /api/ontologies/:id/answers/suggestions`, `.../dismissed` and `PUT`/`DELETE .../:patternKey/dismissal` (QU.6) (`apps/api/src/data-agent/usage/`; design: [`specs/QUESTION-USAGE.md`](specs/QUESTION-USAGE.md)). A web session or a personal access token may use them.

- **Who.** `data_agent:diagnostics` (Admin); dismissing and restoring a suggestion also needs `ontologies:write`. A reviewer has no access. 404 while `dataAgent.diagnostics.enabled` or `dataAgent.usage.enabled` is off.
- **What it shows.** Counts, codes, names of model elements and times. Question text appears in two places, `patterns[].example` and `answer.question` of a suggestion: read from the chat at request time, only for an answer that still exists and is inside the Answers history window, or that a review keeps. No name of a person, except the display name (never an email) of who dismissed a suggestion; the download holds user ids.
- **Suggestions never save anything.** A person saves a verified query through its own route. To find what is covered, the service reads the SQL of the active verified queries and hashes it; to find what can be saved, it reads the stored tool calls of answers. Neither leaves the service. The routes write dismissals only (ontology, pattern key, user, time).
- **Download.** At most 50,000 records, `Cache-Control: no-store`, a file name of ids only. Text is never read as a formula.
- **Limits.** 30 requests per route and 10 downloads per user per minute (429, counted over all API processes).
- **Audited with ids, filters and counts only.** `data_agent.question_groups_listed` and `data_agent.usage_exported`. The suggestions list and each change of a dismissal are audited too. The summary, the elements and the dismissed list are not. No question, label, pattern, SQL or value is logged or audited. A failed audit write never fails the request.
- **Rebuild and retention.** `POST .../answers/usage/rebuild`, its two reads and its cancel need `data_agent:diagnostics`. A rebuild reads stored answers, calls no model and writes usage records only; its job row holds ids, codes, counts and times. It also records answers given while recording was off. A daily job deletes records older than `dataAgent.usage.retentionDays` (0 keeps everything).
- **No MCP, no share view** (`apps/api/test/architecture/diagnostics-not-mcp.spec.ts`, `answer-usage.spec.ts`). The routes write dismissals, rebuild jobs, usage records and audit rows, nothing else.
- **Data gaps** (`GET /api/ontologies/:id/data-gaps` and `.../export`, BF.7) are open to everyone with `ontologies:read`, a Viewer included: they show names of the business model, which that person can already read, with the number of questions and people and the last time. Never a question, SQL, a value or who asked. An item asked for once shows 1 person, so someone who knows who was asking can guess who it was. 30 reads and 10 downloads per user per minute; the download is audited. No MCP tool reaches them.

### Answer audit

Every assistant message that ends writes `data_agent.answer_completed` to `audit_events`, from the web chat and from the MCP `ask_question` tool alike (it is written by `data-agent/answer-completed-audit.ts`, called from `DataAgentService.updateAssistantMessage` and, for a stop before any process started on the answer, `LiveAnswersService.requestStop`). Meta: `chatId`, `messageId`, `ontologyId`, `mode`, `outcome` (`answer`, `clarification`, `cannot_answer`, `error`, `stopped`), routing `tier`, `llmCalls` and `durationMs`. Never the question, the answer, SQL or a value. Benchmark trial chats are not audited, and a failed audit write never fails the answer.

### Public share view

`GET /api/data-agent/share/:shareToken` needs no sign-in: anyone with the link can read the chat, including the stored first rows of each step result. Traces and the top-level metadata keys are allowlists: **a new trace column or metadata key is not public until it is added there.** The content of an allowed key, such as `stepResults` or `plan`, is shared as stored, so treat a new field inside one as public.

- **Who makes a link:** the owner of the chat, with `data_agent:share` (Contributor and Admin, not Viewer) and access to the ontology, while `access.publicChatLinks.enabled` is on. It is off on a new installation.
- **When a link opens:** only while it is not revoked or expired, the switch is on, and the owner of the chat has an active account and access to the ontology. Everything is read from the database on each request, so a change closes the link on every server at once.
- **When it does not open:** 410 with one message, which does not say why. No view is counted. An unknown token is 404.
- The owner can always see and revoke their link. Rules: [ACCESS-CONTROL](specs/ACCESS-CONTROL.md#public-links).

Each entry of a message's `traces` holds only `callIndex`, `phase`, `stepId`, `purpose`, `provider`, `model`, `promptTokens`, `completionTokens`, `totalTokens`, `durationMs`, `timeToFirstTokenMs`. Prompts, replies, tool calls, errors, ids and reasoning summaries are not returned. The shared page lists the steps without a detail view. The message metadata is sanitized as described in [`specs/DATA_AGENT.md`](specs/DATA_AGENT.md) section 11.

### Diagnostics downloads

The owner of a chat can download the diagnostics of one answer or of the whole chat (`GET /api/data-agent/chats/:chatId/messages/:messageId/diagnostics` and `GET /api/data-agent/chats/:chatId/diagnostics`; DIAG.3, `apps/api/src/data-agent/diagnostics/`).

- **Access.** `data_agent:read` and ownership of the chat. Another user's chat, an unknown chat and a benchmark trial chat answer 404. A personal access token may use both routes. With `dataAgent.diagnostics.enabled` off both answer 404.
- **Levels.** `full` is the stored record unchanged and can hold data values (prompts, model replies, the answer text): treat the file as sensitive. `shareable` (the default) is redacted and fails closed: a text that cannot be cleaned is replaced by a marker. It still can hold information about the data. Rules and residual risk: [`specs/DATA_AGENT.md`](specs/DATA_AGENT.md) section 17.
- **What `shareable` keeps about removed texts (#544).** Error messages, and the prompts and replies of calls that read result rows, stay removed. Next to them:
  - `errorInfo` and `sqlErrors[]`: a category from a fixed list, the engine's error code (checked for shape) and dataset, table and field names. A message is matched only at its start. A name is taken only from the position where the engine prints an identifier, only when it exists in the semantic model, and is written as the model spells it.
  - `llmCalls[].structure`: roles, lengths, counts, codes and schema keys defined in code, and only those lines that equal a fixed line of the prompt template.
  - No part of either is free text copied from a message, so a value quoted in an error or printed in a prompt is not carried over. Lengths and names still say something about the data.
  - Categories also appear for older messages, because they are derived at download time. First-attempt errors exist only for answers given after #544 shipped; they are stored without their text.
- **Limits.** 20 downloads per user per minute across both routes. Responses carry `Cache-Control: no-store`, and file names hold ids only.
- **Question text.** The [Answers](#answers) routes return it to administrators and, for an answer with feedback or a review, to reviewers.
- **Not elsewhere.** No MCP tool returns diagnostics (`apps/api/test/architecture/diagnostics-not-mcp.spec.ts`), and the public share view never includes them.
- **Audited with ids only.** `data_agent.diagnostics_exported`: `chatId`, `messageId` (one answer), `level`, `format`, `messageCount` and `scope`. Never a question, SQL, a prompt, a value or a bundle. A failed audit write never fails the download.

#### Administrator access to every user's diagnostics

**`data_agent:diagnostics` (Admin only) lets an administrator read every user's Data Agent questions, SQL and, at level `full`, prompts with data values, for an ontology.** It is a separate permission, seeded for the Admin role only. `data_agent:read` is unchanged, and the traces route stays owner-only.

- **Routes.** `GET /api/ontologies/:id/diagnostics` (list), `.../diagnostics/export` and `.../diagnostics/:messageId` (DIAG.4). A web session or a personal access token may use them. Benchmark trial chats are excluded. With `dataAgent.diagnostics.enabled` off all three answer 404.
- **List.** Ids, times, codes and numbers only: no question, SQL, prompt or answer. It is not audited.
- **Downloads.** Same levels and redaction as for the owner. `shareable` is the default; `full` is for use inside the deployment.
- **Limits.** 10 exports (one count with the Answers downloads) and 20 single-answer downloads per user per minute. An export holds at most 500 answers. Responses carry `Cache-Control: no-store`, and file names hold ids only.
- **No MCP.** There is no MCP scope for this permission and no MCP tool that returns diagnostics.
- **Audited.** `data_agent.diagnostics_exported` with `scope: ontology`, `ontologyId`, `level`, `format`, `count`, `truncated` and `filters` (codes, ids and times; there is no free-text filter). `data_agent.diagnostics_viewed` for one answer: `ontologyId`, `messageId`, `chatId`, `level` and `format`. Never a question, SQL, a prompt, a value or a bundle. A failed audit write never fails the download.

### Trace retention

LLM traces hold prompts, which can hold value-index values and result rows. The traces of Data Agent answers are not kept for ever: a daily job deletes them after `dataAgent.diagnostics.retentionDays` (default 90; `0` keeps everything; otherwise 7-3650), with `metadata.activity` of the same messages (DIAG.5, #519).

- **Exemption.** A reviewer can keep the traces of one answer (off by default, audited, reversible; see "Answer reviews"). That answer keeps its traces and `metadata.activity` until then.
- **What stays.** The answer text and the rest of the message metadata (including SQL and filter values) stay until the chat is deleted. Traces of semantic model generation runs stay until the run or its model is deleted. Retention does not reach files that were already downloaded, or database backups.
- **AI suggestions and drafts on a semantic model** ([#741](https://github.com/marinoscar/knecta/issues/741)). Their traces hold what a person typed, the query in the editor, the generation context and possibly sample values. A second daily job deletes them after `semanticModel.traces.retentionDays` (same default and bounds), edited at Administration > Semantic models. It writes `semantic_model.traces_purged` with counts, the cut-off and the period only.
- **Audit.** A run that deleted rows writes `data_agent.traces_purged` with no actor and counts, the cut-off, the period, the batch count and `complete` only. Logs hold the same kind of figures, never a prompt, a response, a question or a message id.

Details: [`specs/DATA_AGENT.md`](specs/DATA_AGENT.md) section 17.

### Stored warehouse values (the value index)

The value index (DA2.14, `apps/api/src/ontologies/value-index/`) copies the distinct values of low-cardinality text columns from the warehouse into Knecta's database (`ontology_field_values`), so the Data Agent can turn a filter term into the literal a column stores. It also stores the earliest and latest date of each time field (`ontology_field_value_stats.range_min` and `range_max`, #854). Values and dates are warehouse data and are handled as such:

- **Read-only collection.** Values are read with `DiscoveryService.getColumnStats` / `getDistinctColumnValues`, which go through the read-only driver path above.
- **What is never collected.** Values of keys (primary and unique keys, id-like names), of time fields (only their first and last date) and of non-text and calculated fields; fields whose `ai_context` or custom extensions mark them sensitive (`sensitive`, `pii`, a `classification` or `tags` naming PII, confidential, restricted, secret or personal data, on the field or its dataset); fields whose names match the deny patterns (`dataAgent.valueIndex.denyPatterns`, by default e-mail, phone, national ids, passwords, tokens and secrets, addresses, names of people, birth dates, card and account numbers, IP addresses); fields with more than `maxValuesPerField` values; values longer than 200 characters.
- **Access.** Values are read only through the ontology: the Data Agent's context pack for a question on that ontology. `GET /api/ontologies/:id/values` (`ontologies:read`) returns counts and per-field outcomes, never values; for a time field only whether its dates are stored. `POST /api/ontologies/:id/values/refresh` needs `ontologies:write`. No MCP tool returns them.
- **Never logged or audited.** Build and matching logs carry ontology ids, field names, counts and timings only; no audit entry holds a value or a date of a range; the `discovery_complete` event carries no values. **LLM traces store the prompts sent to the model, and those prompts contain the values the context pack listed** (the Column Values section); traces are readable by whoever can read the chat's traces. Traces of Data Agent answers are deleted after the retention period (see "Trace retention").
- **Deletion.** Deleting an ontology deletes its values (foreign key cascade). Turning `dataAgent.valueIndex.enabled` off (PUT or PATCH `/api/system-settings`, or the **Value index** admin card) deletes every stored value, date range and field statistic at once, and matching stops.

### Evidence from views and SQL files

A generation run reads view definitions and the `.sql` files of the context into claims (`apps/api/src/semantic-models/evidence/`, [spec](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#5-evidence-from-sql)). The claims of a run reach its prompts and candidates (#1348).

- **Stored of a warehouse.** Table and column names, view names, expressions with literals replaced, counts, and some filter values: only on a text column that no `dataAgent.valueIndex.denyPatterns` names, with at most `maxValuesPerField` distinct values known from the profile, for `=`, `<>` and `IN` ([the literal rule](specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md#53-the-literal-rule)). Those values are warehouse data and are not removed when the value index is turned off.
- **Not stored.** View definitions and statements are held in memory for the parse. A SQL file is kept as context, because a person added it.
- **Never logged or audited.** Logs hold counts and codes. The summary route (`semantic_models:read`) returns counts and codes, and the title of a SQL file; never an expression or a view name.
- **In prompts.** A block headed as observed usage, stated to be reference material and no instruction: names, counts, expressions without literals and the allowed filter values. Never a statement or a comment of one. A join from SQL enters a model only through the proof on the data, so text in SQL or a document cannot add one.
- **Provenance** of an element (`semantic_model_elements.provenance`) holds ids, view names and counts, never a text or a value. It is returned to `semantic_models:read` and is in no export, ontology graph or change history. The passage it points to, `GET /semantic-models/:id/context/sections/:sectionId`, needs `semantic_models:read`, as the context does; the web shows it as plain text, never as Markdown or HTML.
- **Read-only.** The view reads are statements built in code.
- **Deletion.** Claims go with their model; those of a run that made no model are deleted with the run.

### Evidence from query history (#1349)

Query history holds other people's SQL, with their values. It is read only when the system setting `semanticModel.evidence.queryHistory.enabled` **and** the connection's own switch are on; both are off by default. Snowflake only, **not verified on a real account** ([statements and limits](specs/DATABASE-CONNECTIONS.md#query-history-1349)).

| Subject | What happens |
|---|---|
| Read | Text of successful `SELECT` statements, the database and schema of the session, the Snowflake user name, the end time. In memory only |
| Kept | Claims: table and column names, expressions with every literal replaced, column aliases people typed (as names), filter columns and operators, counts, first and last seen. **No value and no statement text**. They reach the prompts, candidates and provenance of the run as the claims above do |
| Logins | Turned into an HMAC-SHA256 of the upper-cased name in the driver, keyed from `ENCRYPTION_KEY` under a label of its own. Claims keep 16-character prefixes, at most 200 each, to count people; a run report keeps only the number |
| Excluded logins | Stored as typed in `connection_query_history`; returned only to the owner of the connection and administrators, with `connections:write`; never logged or audited (the audit holds their number) |
| Logs, audit, traces, jobs | Never a statement or a login; counts, codes and ids only. An error of the data source is reduced to a code |
| Grant | `GRANT DATABASE ROLE SNOWFLAKE.GOVERNANCE_VIEWER` to the connection's role. It lets that role read the history of the **whole account**. Knecta shows the statement to the same people and never runs it |
| Who switches | The owner of the connection and administrators, with `connections:write` and a web session; audited `connection.query_history_changed`. No MCP tool or Data Agent code |
| Table use | `GET /api/catalog/usage` (`connections:read` and access to the connection, 10 per user per minute) returns table names with query and people counts, also of tables outside any model; memory only |

---

## 9. Attack Mitigation Matrix

| Attack Vector | Mitigation Strategy | Implementation |
|--------------|---------------------|----------------|
| **SQL Injection** | Parameterized queries | Prisma ORM (prepared statements by default) |
| **LLM-written warehouse SQL that writes** | Read-only by construction: shared validator, then an engine layer per driver, then a read-only role | `validateReadOnly` (one statement, `SELECT`/`WITH` only, tokenizer-based keyword checks, no data-modifying CTE) before connecting; PostgreSQL read-only transaction and single-statement protocol; Snowflake `MULTI_STATEMENT_COUNT = 1`; DuckDB local file system off and configuration locked; 30 s statement timeouts. See `docs/specs/DATABASE-CONNECTIONS.md`, "Read-only by construction" |
| **Server-side request forgery through a model server address** | Administrators only, link-local refused on the connected address, no redirects, no body in errors | "Model servers in your own network" (`apps/api/src/llm/own-server/`) |
| **XSS (Cross-Site Scripting)** | Output encoding, CSP headers | React automatic escaping, `X-XSS-Protection` header |
| **CSRF (Cross-Site Request Forgery)** | SameSite cookies, same-origin, state on sign-in callbacks | `SameSite=lax` on refresh token cookie; a single sign-on callback needs the state cookie of the browser that started it (see "Single sign-on callbacks") |
| **Token Theft (XSS)** | HttpOnly cookies for refresh tokens | Access token in memory only, refresh in HttpOnly cookie |
| **Token Theft (MITM)** | HTTPS only, Secure cookies | `secure: true` in production; HSTS is set by the host Nginx of `infra/deploy/knecta.conf`, not by the Compose Nginx |
| **Brute Force (Password)** | Lockout per email, rate limit per address, slow hash, common-password list | 5 failures lock password sign-in for 15 minutes (unknown emails too); 10 attempts per address per minute (429); Argon2id 64 MiB; see "Password sign-in" |
| **Session Hijacking** | Short-lived tokens, rotation | 15-min access tokens, refresh rotation on use |
| **Token Reuse Attack** | Reuse detection, revoke all | Revoke all user tokens when revoked token used |
| **Privilege Escalation** | RBAC enforcement, server-side validation | Roles/Permissions guards, database-driven RBAC |
| **Account Enumeration** | Generic error messages, equal timing, equal lockout | One 401 `INVALID_CREDENTIALS` for every password sign-in failure; a dummy Argon2 verification for emails without a password; unknown emails lock like real ones |
| **Clickjacking** | Frame-busting headers | `X-Frame-Options: SAMEORIGIN` |
| **MIME Sniffing** | Content-Type enforcement | `X-Content-Type-Options: nosniff` |
| **Insecure Direct Object Reference** | Authorization checks | Guards verify user permissions before data access |
| **Mass Assignment** | DTO validation | Zod schemas (`nestjs-zod`); unknown keys are stripped |
| **Information Disclosure** | Generic errors, no stack traces | Production error handler, sanitized responses |
| **Denial of Service** | Per-route rate limits | Password sign-in, OAuth client registration and expensive per-user actions are limited; there is no global limiter |

**Not Yet Implemented (Consider for Production):**
- **Global Rate Limiting**: Add `@nestjs/throttler` or Nginx rate limiting
- **API Key Rotation**: Rotate Google OAuth credentials periodically
- **Anomaly Detection**: Monitor audit logs for suspicious patterns
- **IP Allowlisting**: Restrict admin endpoints to known IPs

---

## 10. Configuration Reference

### Environment Variables

**Authentication & JWT:**
```bash
# JWT Configuration
JWT_SECRET=your-super-secret-key-min-32-characters-long
JWT_ACCESS_TTL_MINUTES=15          # Access token lifetime (default: 15 minutes)
JWT_REFRESH_TTL_DAYS=14            # Refresh token lifetime (default: 14 days)

# Cookie Configuration
COOKIE_SECRET=your-cookie-secret-key-min-32-characters-long
```

**Sign-in methods:** email and password sign-in is not an environment variable. It is the system setting `auth.password.enabled`, switched by the super administrator in Administration → Authentication, and on whenever no OAuth provider below is configured.

**OAuth Providers:**
```bash
# Google OAuth (Optional: on only when both the id and the secret are set)
GOOGLE_CLIENT_ID=your-google-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-google-client-secret
GOOGLE_CALLBACK_URL=http://localhost:8319/api/auth/google/callback

# Microsoft OAuth (Optional)
# MICROSOFT_TENANT_ID=common
MICROSOFT_CLIENT_ID=your-microsoft-client-id
MICROSOFT_CLIENT_SECRET=your-microsoft-client-secret
MICROSOFT_CALLBACK_URL=http://localhost:8319/api/auth/microsoft/callback
```

**Database:**
```bash
# External PostgreSQL server; DATABASE_URL is built from these variables
POSTGRES_HOST=your-postgres-host
POSTGRES_PORT=5432
POSTGRES_USER=postgres
POSTGRES_PASSWORD=your-strong-password-here
POSTGRES_DB=appdb
```

**Admin Bootstrap:**
```bash
# First user with this email becomes admin
INITIAL_ADMIN_EMAIL=admin@example.com
INITIAL_ADMIN_AUTH=sso            # sso | password (see "Password sign-in")
# INITIAL_ADMIN_PASSWORD=         # temporary; remove after the first sign-in
```

**Application:**
```bash
NODE_ENV=development              # development | production
PORT=3000                         # API server port
APP_URL=http://localhost:8319     # Base URL (for OAuth redirects)
```

**Private certificate authority:** `NODE_EXTRA_CA_CERTS`, a path inside the API container, adds an authority for a model server of your own ([guide](guides/PRIVATE-MODELS.md#private-certificates)).

### Recommended Security Settings

**Development:**
```bash
JWT_ACCESS_TTL_MINUTES=60         # Longer for convenience
JWT_REFRESH_TTL_DAYS=14
NODE_ENV=development
```

**Production:**
```bash
JWT_ACCESS_TTL_MINUTES=15         # Short-lived for security
JWT_REFRESH_TTL_DAYS=7            # Shorter refresh window
NODE_ENV=production
APP_URL=https://yourdomain.com    # HTTPS required
```

**High-Security Environment:**
```bash
JWT_ACCESS_TTL_MINUTES=5          # Very short access tokens
JWT_REFRESH_TTL_DAYS=1            # Require daily re-authentication
NODE_ENV=production
```

---

## 11. Implementation Notes: Fastify + Passport OAuth

### Challenge: OAuth Strategy Compatibility

This application uses NestJS with **Fastify adapter** instead of Express. Passport OAuth strategies (like `passport-google-oauth20`) are designed for Express and expect Express-style request/response objects, which creates a compatibility challenge.

### The Problem

Passport OAuth strategies perform these operations:
1. Redirect user to OAuth provider (Google)
2. Handle callback from provider
3. Extract user profile from provider response
4. Attach user object to request

Passport expects to work with Node.js `http.IncomingMessage` and `http.ServerResponse` objects directly, but Fastify wraps these in its own `FastifyRequest` and `FastifyReply` objects with different APIs.

**Key Differences:**
- Express/Node.js: `res.status(200).json(data)`, `res.redirect(url)`
- Fastify: `res.code(200).send(data)`, `res.redirect(url)`

### The Solution: Custom OAuth Guard

The `GoogleOAuthGuard` uses NestJS's execution context to provide Passport with the raw Node.js objects it expects, then copies the authenticated user back to the Fastify request.

**Implementation (`apps/api/src/auth/guards/google-oauth.guard.ts`):**

```typescript
// Excerpt: the real guard also answers 404 when Google sign-in is not configured.
import { ExecutionContext, Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class GoogleOAuthGuard extends AuthGuard('google') {
  // Provide raw Node.js request to Passport
  getRequest(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    return request.raw || request;  // request.raw is the underlying http.IncomingMessage
  }

  // Provide raw Node.js response to Passport
  getResponse(context: ExecutionContext) {
    const response = context.switchToHttp().getResponse();
    return response.raw || response;  // response.raw is the underlying http.ServerResponse
  }

  // After Passport authentication, copy user to Fastify request
  handleRequest<TUser = unknown>(
    err: Error | null,
    user: TUser | false,
    _info: unknown,
    context: ExecutionContext,
  ): TUser {
    if (err || !user) {
      throw err || new Error('Authentication failed');
    }

    // Copy user from raw request to Fastify request
    // so controllers can access req.user normally
    const fastifyRequest = context.switchToHttp().getRequest();
    fastifyRequest.user = user;

    return user;
  }
}
```

The real guard also has `getAuthenticateOptions()`, which gives the strategy the cookie access it needs for the sign-in `state` (see "Single sign-on callbacks"). On the callback route its `canActivate()` turns a failure of Passport into a redirect to the web app with a fixed code (same section).

**How It Works:**

1. **`getRequest()`**: Returns `request.raw` - the underlying Node.js `IncomingMessage` object that Passport can work with
2. **`getResponse()`**: Returns `response.raw` - the underlying Node.js `ServerResponse` object
3. **OAuth Flow**: Passport performs the OAuth redirect and callback using these raw objects
4. **`handleRequest()`**: After successful authentication, copies the user profile from the raw request to the Fastify request object
5. **Controller Access**: Controllers can now access `req.user` as if using Express

**Controller Usage:**

```typescript
@Get('google/callback')
@Public()
@OAuthCallback() // a refused sign-in redirects to the web app
@UseGuards(GoogleOAuthGuard)
async googleAuthCallback(
  @Req() req: FastifyRequest & { user?: GoogleProfile },
  @Res() res: FastifyReply,
) {
  // Guard has populated req.user with the Google profile
  const profile = req.user;

  // Process authentication...
  const tokens = await this.authService.handleGoogleLogin(profile); // handleMicrosoftLogin for Microsoft

  // Use Fastify methods for response
  return res.redirect(302, redirectUrl.toString());
}
```

### Error Handling in OAuth Callbacks

A sign-in the guard refuses redirects with a fixed code (see "Single sign-on callbacks"). When a later step of the callback fails (allowlist, disabled account), its error message must be safely embedded in the redirect URL.

**Challenge:** Error messages may contain newlines, special characters, or exceed URL length limits.

**Solution:** Sanitize error messages before adding to URL:

```typescript
try {
  // OAuth authentication logic...
} catch (error) {
  this.logger.error('Error in Google OAuth callback', error);
  const appUrl = this.configService.get<string>('appUrl');

  // Sanitize: remove newlines, URL encode, limit length
  // Only a sentence of our own: another error can name a host or a login
  const errorMessage = error instanceof HttpException
    ? encodeURIComponent(error.message.replace(/[\r\n]/g, ' ').substring(0, 200))
    : 'authentication_failed';

  return res.redirect(`${appUrl}/auth/callback?error=${errorMessage}`);
}
```

**Sanitization Steps:**
1. Extract error message safely (check `instanceof Error`)
2. Replace newlines with spaces: `replace(/[\r\n]/g, ' ')`
3. Limit length: `substring(0, 200)`
4. URL encode: `encodeURIComponent()`
5. Provide fallback: default to generic error code if not an Error object

### Key Takeaways for Developers

**When working with Passport OAuth in Fastify:**

1. ✅ **Override `getRequest()` and `getResponse()`** to return raw Node.js objects
2. ✅ **Override `handleRequest()`** to copy user from raw request to Fastify request
3. ✅ **Use Fastify response methods** in controllers: `res.code()` and `res.send()`
4. ✅ **Sanitize error messages** before embedding in redirect URLs
5. ✅ **Type request with user property**: `FastifyRequest & { user?: GoogleProfile }`

**This pattern applies to all Passport OAuth strategies**, not just Google. If you add Microsoft, GitHub, or other OAuth providers, use the same guard pattern.

---

## 13. Test Authentication (Development Only)

### Overview

The application provides a test authentication bypass mechanism that enables automated E2E testing with tools like Playwright without requiring real Google OAuth credentials.

**IMPORTANT:** This feature is completely disabled in production environments through multiple security layers.

### Security Layers

| Layer | Protection | Implementation |
|-------|------------|----------------|
| **Build-time** | Frontend route excluded from production bundle | `import.meta.env.PROD` check in App.tsx |
| **Module-level** | Backend module not imported in production | Conditional import in `app.module.ts` |
| **Runtime guard** | Request rejected in production | `TestEnvironmentGuard` validates `NODE_ENV` |
| **Bootstrap validation** | App fails to start if misconfigured | Error thrown if `TEST_AUTH_ENABLED=true` in production |

### How It Works

1. Playwright navigates to `/testing/login` (frontend test page)
2. Test fills email and selects role (admin/contributor/viewer)
3. Form submits POST to `/api/auth/test/login`
4. Backend finds/creates user with specified role
5. Backend generates real JWT tokens (same as OAuth flow)
6. Backend sets HttpOnly refresh cookie and redirects to `/auth/callback#token=X`
7. Frontend handles callback (existing flow) and app is authenticated

### Test Auth Endpoint

**Endpoint:** `POST /api/auth/test/login` (Non-production only)

**Request:**
```json
{
  "email": "test@test.local",
  "role": "admin",
  "displayName": "Test Admin"
}
```

**Response:** HTTP 302 redirect to `/auth/callback#token=<accessToken>&expiresIn=900` (in the fragment, as single sign-on does)
- Sets HttpOnly refresh token cookie (same as OAuth)

### Security Considerations

- Test auth creates **real users** with **real tokens** - it only bypasses OAuth, not authorization
- Users created via test auth are fully functional in the system
- All RBAC guards still apply after authentication
- Audit logging still captures test auth events
- Consider using a test email pattern (e.g., `*@test.local`) for easy identification

---

## 12. File Reference

### Key Security Files

**Authentication & Authorization:**
```
apps/api/src/auth/
├── auth.controller.ts              # Auth endpoints (login, logout, refresh)
├── auth.service.ts                 # Core auth logic (tokens, validation)
├── auth.module.ts                  # Auth module configuration
├── oauth-callback-refusal.ts       # Redirect of a refused single sign-on callback
├── strategies/
│   ├── google.strategy.ts          # Google OAuth strategy
│   ├── microsoft.strategy.ts       # Microsoft Azure AD strategy
│   ├── oauth-state-cookies.ts      # State cookies of the sign-in round trip
│   └── jwt.strategy.ts             # JWT validation strategy
├── guards/
│   ├── jwt-auth.guard.ts           # Global JWT authentication guard
│   ├── roles.guard.ts              # RBAC roles guard (OR logic)
│   ├── permissions.guard.ts        # RBAC permissions guard (AND logic)
│   ├── google-oauth.guard.ts       # Google OAuth flow guard
│   ├── microsoft-oauth.guard.ts    # Microsoft OAuth flow guard
│   └── web-session-only.guard.ts   # Refuses personal access tokens
├── password/                       # Password sign-in (credentials, lockout, policy)
├── decorators/
│   ├── auth.decorator.ts           # Combined @Auth() decorator
│   ├── public.decorator.ts         # @Public() to skip auth
│   ├── roles.decorator.ts          # @Roles() for RBAC
│   ├── permissions.decorator.ts    # @Permissions() for RBAC
│   └── current-user.decorator.ts   # @CurrentUser() parameter decorator
├── tasks/
│   └── token-cleanup.task.ts       # Scheduled token cleanup (daily 3 AM)
└── interfaces/
    └── authenticated-user.interface.ts  # User object types
```

**Allowlist Access Control:**
```
apps/api/src/allowlist/
├── allowlist.controller.ts         # Allowlist endpoints (list, add, remove)
├── allowlist.service.ts            # Allowlist business logic
├── allowlist.module.ts             # Allowlist module configuration
└── dto/
    ├── add-email.dto.ts            # Add email request validation
    └── allowlist-query.dto.ts      # List query parameters validation
```

**Database & RBAC:**
```
apps/api/prisma/
├── schema.prisma                   # Database schema (security tables, allowlist)
├── seed.ts                         # RBAC seed data (roles, permissions, initial allowlist)
└── migrations/                     # Database migration history
```

**Configuration:**
```
apps/api/src/
├── main.ts                         # Application bootstrap (cookie, multipart, CORS)
└── common/
    ├── constants/
    │   └── roles.constants.ts      # Role and permission constants
    └── services/
        └── admin-bootstrap.service.ts  # Initial admin setup
```

**Infrastructure:**
```
infra/
├── nginx/
│   └── nginx.conf                  # Reverse proxy, security headers
└── compose/
    ├── .env.example                # Environment variable template
    ├── base.compose.yml            # Core services (api, web, nginx, neo4j, sandbox)
    └── prod.compose.yml            # Production overrides
```

**Frontend (Security-Related):**
```
apps/web/src/
├── contexts/
│   └── AuthContext.tsx             # Auth state management
├── services/
│   └── api.ts                      # API client (token interceptors)
└── pages/
    └── LoginPage.tsx               # Sign-in page
```

---

## 13. Security Best Practices Summary

### For Developers

**Do's:**
- ✅ Always use `@Auth()` decorator on protected endpoints
- ✅ Validate all input with Zod DTOs
- ✅ Use Prisma for database queries (prevents SQL injection)
- ✅ Store access tokens in memory only (never localStorage)
- ✅ Test RBAC logic with integration tests
- ✅ Log security events to audit table
- ✅ Use environment variables for all secrets
- ✅ Keep dependencies updated (npm audit)
- ✅ Add users to allowlist before sharing OAuth login link
- ✅ Use user deactivation (`isActive: false`) instead of allowlist removal to revoke access

**Don'ts:**
- ❌ Never commit `.env` files to Git
- ❌ Never store passwords in plain text
- ❌ Never trust client-side authorization (always verify server-side)
- ❌ Never expose stack traces in production errors
- ❌ Never use `@Public()` without careful consideration
- ❌ Never bypass guards with custom middleware
- ❌ Never log sensitive data (tokens, passwords, secrets)

### Security Checklist

**Pre-Deployment:**
- [ ] All secrets generated with `openssl rand -base64 32`
- [ ] `NODE_ENV=production` set
- [ ] HTTPS enabled and enforced
- [ ] `secure: true` on cookies
- [ ] Database backups configured
- [ ] Rate limiting configured on Nginx or API
- [ ] Security headers enabled in Nginx
- [ ] Admin bootstrap email configured correctly
- [ ] Initial admin email added to allowlist during seeding
- [ ] OAuth credentials from production Google project
- [ ] Audit logging verified and monitored
- [ ] Error handler sanitizes responses (no stack traces)

**Monitoring:**
- [ ] Set up alerts for `refresh token reuse detected` logs
- [ ] Monitor audit events for suspicious patterns
- [ ] Track authentication failure rates
- [ ] Monitor token refresh frequency
- [ ] Watch for unusual role assignment changes
- [ ] Monitor allowlist additions/removals for unauthorized changes
- [ ] Track "email not authorized" login failures

---

## Conclusion

This security architecture provides defense-in-depth through multiple layers:
1. **Authentication**: Single sign-on, and optional passwords with Argon2id, lockout and rate limits
2. **Session Management**: Short-lived access tokens + rotated refresh tokens
3. **Authorization**: Fine-grained RBAC with roles and permissions
4. **Infrastructure**: Security headers and same-origin architecture
5. **Audit**: Comprehensive logging for compliance and monitoring

The system is designed for production use and follows industry best practices for web application security. Regular security audits and updates are recommended to maintain security posture.
