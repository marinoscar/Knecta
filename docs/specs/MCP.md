# MCP Server Feature Specification

Knecta is a remote MCP server for hosted AI apps (ChatGPT, Claude, Microsoft Copilot) and for any other MCP client that speaks Streamable HTTP and OAuth 2.1. This is the technical spec. The owner's setup guide is [../MCP-CLIENTS.md](../MCP-CLIENTS.md).

Epic: marinoscar/knecta#92.

## Table of Contents

1. [Overview](#1-overview)
2. [Architecture](#2-architecture)
3. [Endpoints](#3-endpoints)
4. [Discovery](#4-discovery)
5. [OAuth flow](#5-oauth-flow)
6. [Tokens and refresh](#6-tokens-and-refresh)
7. [Scopes and step-up](#7-scopes-and-step-up)
8. [Client registration](#8-client-registration)
9. [Client authentication](#9-client-authentication)
10. [MCP transport and sessions](#10-mcp-transport-and-sessions)
11. [Tools](#11-tools)
12. [Resources](#12-resources)
13. [Settings and environment](#13-settings-and-environment)
14. [Audit events](#14-audit-events)
15. [Metrics](#15-metrics)
16. [Data model](#16-data-model)
17. [Security properties](#17-security-properties)
18. [Testing](#18-testing)
19. [Files](#19-files)

This spec describes the code in `apps/api/src/oauth/` and `apps/api/src/mcp/`.

---

## 1. Overview

- A user connects an AI app by giving it one address: `${APP_URL}/api/data-agent/mcp`.
- The app discovers the OAuth server, signs the user in, and shows a **consent page** in Knecta. The user approves a set of scopes.
- The app gets an access token for the MCP endpoint only, plus a rotating refresh token.
- Six tools let the app list ontologies, inspect datasets and business concepts, and ask the Data Agent a question.

### Supported clients

Knecta does not hard-code a client list. A client works if it follows the MCP authorization spec. Vendor behaviour was read on 2026-12-13.

| Client | How it gets a client ID | Return address | Notes |
|---|---|---|---|
| ChatGPT | Client ID metadata document `https://chatgpt.com/oauth/client.json`, or dynamic registration | `https://chatgpt.com/connector_platform_oauth_redirect` | Uses this stable address because Knecta returns `iss` (RFC 9207). Prefers `private_key_jwt` when advertised. Reads `securitySchemes` and the tool-level step-up. |
| Claude (web, desktop, phone) | Metadata document `https://claude.ai/oauth/mcp-oauth-client-metadata`, falls back to dynamic registration | `https://claude.ai/api/mcp/auth_callback` | Uses the metadata document only when Knecta advertises `client_id_metadata_document_supported` and `none`. Registers a new client on every fresh dynamic connection. |
| Claude Code | Metadata document `https://claude.ai/oauth/claude-code-client-metadata`, or dynamic registration | `http://localhost:<port>/callback` and `http://127.0.0.1:<port>/callback` | Loopback, any port. |
| Microsoft Copilot Studio | Dynamic discovery (registration), or a client created by an admin | `https://global.consent.azure-apim.net/redirect/<id>` (per connector) | Manual OAuth needs a confidential client. |
| Microsoft 365 Copilot agents | Dynamic registration that issues a secret, or an admin-created client | `https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect` | Registration must return a `client_secret`. |

These addresses are for documentation and tests. They are never a hard-coded allowlist: a redirect is accepted only when it matches a registered client exactly (loopback ignores the port).

---

## 2. Architecture

```
AI app (ChatGPT / Claude / Copilot)
   |  1. POST /api/data-agent/mcp          -> 401 + WWW-Authenticate
   |  2. GET  /.well-known/...              (discovery)
   |  3. POST /api/oauth/register           (optional)
   |  4. GET  /api/oauth/authorize          -> 302 /oauth/consent?request=<id>
   v
Browser: Knecta web  /oauth/consent   (user signs in, approves scopes)
   |  GET  /api/oauth/requests/:id
   |  POST /api/oauth/requests/:id/decision -> { redirectTo }
   v
AI app: POST /api/oauth/token  -> access token (JWT) + refresh token
   |  POST /api/data-agent/mcp  (Authorization: Bearer ...)
   v
McpAuthGuard -> McpController -> McpServerService / McpToolsService
```

Components:

| Component | Location | Job |
|---|---|---|
| `WellKnownController` | `apps/api/src/oauth/well-known.controller.ts` | Discovery documents |
| `OAuthController`, `OAuthService` | `apps/api/src/oauth/` | Authorize, consent API, token, revoke, grants, MCP info |
| `OAuthTokensService` | `oauth-tokens.service.ts` | Mints access JWTs and rotating refresh tokens |
| `OAuthGrantsService` | `oauth-grants.service.ts` | Grants per user and client, revocation |
| `OAuthClientsService` | `oauth-clients.service.ts` | Clients, redirect matching |
| `McpAuthGuard` | `apps/api/src/mcp/mcp-auth.guard.ts` | Verifies MCP tokens, scopes, grant, client, user |
| `McpController` | `mcp.controller.ts` | Streamable HTTP, sessions |
| `McpSessionsService` | `mcp-sessions.service.ts` | `mcp_sessions` table, idle sweep |
| `McpServerService`, `McpToolsService` | `mcp-server.service.ts`, `mcp-tools.service.ts` | Resources and tools |
| Web | `apps/web/src/pages/oauth/`, `pages/settings/ConnectedAppsPage.tsx`, `pages/admin/AiClientsPage.tsx` | Consent, error, connected apps, admin |

Nginx maps `/.well-known/*` to `/api/oauth/.well-known/*` and passes `/api/data-agent/mcp` through with buffering off and a 300 second read timeout.

---

## 3. Endpoints

All paths are under the API prefix `/api` unless they start with `/.well-known`. Public means no Knecta sign-in. "Web JWT" means the normal Knecta access token in the `Authorization: Bearer` header. Cookies are never used, so CSRF is not possible.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/.well-known/oauth-protected-resource` | Public | Protected resource metadata (root) |
| GET | `/.well-known/oauth-protected-resource/api/data-agent/mcp` | Public | Protected resource metadata (path-suffixed) |
| GET | `/.well-known/oauth-authorization-server` | Public | Authorization server metadata (RFC 8414) |
| GET | `/.well-known/openid-configuration` | Public | Same document at the OIDC address |
| GET | `/api/oauth/.well-known/protected-resource`, `/authorization-server` | Public | Legacy paths, kept |
| GET | `/api/oauth/authorize` | Public (browser) | Authorization endpoint |
| POST | `/api/oauth/token` | Client auth | Token endpoint |
| POST | `/api/oauth/revoke` | Client auth | Revocation (RFC 7009) |
| POST | `/api/oauth/register` | Public | Dynamic registration (RFC 7591) |
| GET | `/api/oauth/requests/:id` | Web JWT | Consent page data |
| POST | `/api/oauth/requests/:id/decision` | Web JWT | Approve or deny |
| GET | `/api/oauth/grants` | Web JWT | Own connected apps |
| DELETE | `/api/oauth/grants/:id` | Web JWT | Disconnect an app (204) |
| GET | `/api/oauth/mcp-info` | Web JWT | MCP URL, scopes, registration switches |
| GET | `/api/oauth/clients` | Web JWT + `oauth_clients:read` | List clients |
| POST | `/api/oauth/clients` | Web JWT + `oauth_clients:write` | Create a client |
| PATCH | `/api/oauth/clients/:id` | Web JWT + `oauth_clients:write` | Edit, disable, enable |
| POST | `/api/oauth/clients/:id/rotate-secret` | Web JWT + `oauth_clients:write` | New secret (confidential only) |
| POST | `/api/data-agent/mcp` | MCP token | JSON-RPC over Streamable HTTP |
| GET | `/api/data-agent/mcp` | MCP token | Always 405 (no standalone SSE stream) |
| DELETE | `/api/data-agent/mcp` | MCP token | Close a session |

The RFC endpoints (`authorize`, `token`, `revoke`, `.well-known`) answer in RFC formats, not in the `{ data }` envelope. The web endpoints use the usual envelope.

---

## 4. Discovery

`issuer` is `APP_URL` (no trailing slash). `MCP_RESOURCE` is `${APP_URL}/api/data-agent/mcp`. Responses are cacheable for 5 minutes.

### Protected resource metadata

```json
{
  "resource": "https://knecta.example.com/api/data-agent/mcp",
  "authorization_servers": ["https://knecta.example.com"],
  "scopes_supported": ["ontologies:read", "data_agent:read", "data_agent:write"],
  "bearer_methods_supported": ["header"],
  "resource_name": "Knecta"
}
```

Exactly one authorization server is listed, because Claude uses only the first.

### Authorization server metadata

```json
{
  "issuer": "https://knecta.example.com",
  "authorization_endpoint": "https://knecta.example.com/api/oauth/authorize",
  "token_endpoint": "https://knecta.example.com/api/oauth/token",
  "revocation_endpoint": "https://knecta.example.com/api/oauth/revoke",
  "registration_endpoint": "https://knecta.example.com/api/oauth/register",
  "response_types_supported": ["code"],
  "grant_types_supported": ["authorization_code", "refresh_token"],
  "code_challenge_methods_supported": ["S256"],
  "scopes_supported": ["ontologies:read", "data_agent:read", "data_agent:write"],
  "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic", "private_key_jwt"],
  "token_endpoint_auth_signing_alg_values_supported": ["RS256", "ES256"],
  "revocation_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic", "private_key_jwt"],
  "authorization_response_iss_parameter_supported": true,
  "client_id_metadata_document_supported": true
}
```

- `registration_endpoint` appears only when MCP is enabled and **Allow dynamic registration** is on.
- `client_id_metadata_document_supported` is `true` only when **Accept client metadata documents** is on, and `false` otherwise.
- `private_key_jwt` and `token_endpoint_auth_signing_alg_values_supported` (`RS256`, `ES256`) are advertised only while **Accept client metadata documents** is on. With it off, the methods are `none`, `client_secret_post` and `client_secret_basic`, and the signing algorithm list is absent. The same methods list is repeated as `revocation_endpoint_auth_methods_supported`.
- OIDC scopes (`openid`, `profile`, `email`) are never advertised: ChatGPT requests every scope it finds.
- `offline_access` is not advertised. A request that includes it is accepted and the scope is ignored. Refresh tokens are always issued.

### 401 challenge

A request to the MCP endpoint without a valid token gets HTTP 401 and:

```
WWW-Authenticate: Bearer resource_metadata="https://knecta.example.com/.well-known/oauth-protected-resource/api/data-agent/mcp", scope="ontologies:read data_agent:read data_agent:write"
```

Clients that find no header try the path-suffixed address, then the root address.

---

## 5. OAuth flow

```mermaid
sequenceDiagram
    participant App as AI app
    participant API as Knecta API
    participant Web as Knecta web
    actor User
    App->>API: POST /api/data-agent/mcp (no token)
    API-->>App: 401 + WWW-Authenticate (resource_metadata)
    App->>API: GET /.well-known/... (discovery)
    App->>API: POST /api/oauth/register (optional)
    App->>User: Open /api/oauth/authorize?...&code_challenge=...&resource=...
    API-->>User: 302 /oauth/consent?request=ID
    User->>Web: Sign in if needed, see consent page
    Web->>API: GET /api/oauth/requests/ID
    User->>Web: Allow
    Web->>API: POST /api/oauth/requests/ID/decision
    API-->>Web: { redirectTo: redirect_uri?code=...&state=...&iss=... }
    Web-->>App: Browser goes to redirect_uri
    App->>API: POST /api/oauth/token (code + code_verifier)
    API-->>App: access_token, refresh_token
    App->>API: POST /api/data-agent/mcp (Bearer)
```

### Authorize: `GET /api/oauth/authorize`

Parameters: `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method=S256`, optional `scope`, `state`, `resource`.

Order of checks:

1. **Errors that never redirect.** MCP is off, the client is unknown or disabled, or `redirect_uri` is not an exact registered match. The browser goes to `${APP_URL}/oauth/error?code=<code>`, with `code` one of `mcp_disabled`, `invalid_client`, `invalid_redirect_uri` (`server_error` for an unexpected failure).
   - Loopback rule (RFC 8252): `http://127.0.0.1:<any port>` and `http://localhost:<any port>` match a registered loopback URI with the same scheme, host and path.
   - An `https` `client_id` with a path that is not registered is resolved as a client metadata document when that setting is on. With the setting off, such a client is `invalid_client`, including one cached from an earlier document.
2. **Errors that redirect.** The redirect is valid but the request is bad: `response_type` is not `code`, PKCE is missing or not `S256`, a scope is unknown, `state` is over 1024 characters, or `resource` is present and is not `MCP_RESOURCE`. The browser goes to `redirect_uri` with `error` (`invalid_request`, `invalid_scope`, `invalid_target`), `error_description`, `state` and `iss`.
3. **Otherwise** a row is stored in `oauth_pending_authorizations` (10 minute life) and the browser goes to `${APP_URL}/oauth/consent?request=<id>`.

If `scope` is empty, all three scopes are requested. `offline_access` is dropped. `resource` defaults to `MCP_RESOURCE`. A `resource` is compared with the scheme and host in lowercase and a trailing slash ignored.

### Issuer identification

Every redirect back to a client carries `iss=<APP_URL>` (RFC 9207), on success and on error. With it, ChatGPT uses its stable redirect address.

### Consent API

`GET /api/oauth/requests/:id` returns:

```json
{
  "id": "…",
  "expiresAt": "2026-12-13T10:10:00.000Z",
  "client": { "name": "Claude", "clientId": "https://claude.ai/oauth/mcp-oauth-client-metadata", "source": "metadata_document", "redirectHost": "claude.ai" },
  "account": { "email": "ana@example.com", "displayName": "Ana" },
  "scopes": [{ "scope": "ontologies:read", "label": "See your ontologies and their datasets", "previouslyGranted": false }],
  "coveredByExistingGrant": false
}
```

It answers 404 for an unknown, expired or used request.

`POST /api/oauth/requests/:id/decision` takes `{ "approve": boolean, "scopes"?: string[] }`.

- **Approve.** `scopes` must be a non-empty subset of the requested scopes (default: all requested). The grant for this user and client is created or widened to the union of old and new scopes. A code is issued (60 seconds, single use, bound to the grant, approved scopes, PKCE challenge, redirect and resource). The request is marked used. Answer: `{ "redirectTo": "<redirect_uri>?code=…&state=…&iss=…" }`.
- **Deny.** Answer: `{ "redirectTo": "<redirect_uri>?error=access_denied&state=…&iss=…" }`.

The web page auto-approves with no scopes when `coveredByExistingGrant` is true ("Reconnecting…").

### Token: `POST /api/oauth/token`

Accepts `application/x-www-form-urlencoded` and JSON. Always `Cache-Control: no-store`. Errors are RFC 6749 JSON: `invalid_request` and `invalid_grant` 400, `invalid_client` 401, `unsupported_grant_type` 400, `invalid_scope`, `invalid_target`.

`authorization_code`: the code must be unused and unexpired, from the same client, with an exact `redirect_uri`, a valid PKCE `code_verifier`, and `resource` (if sent) equal to `MCP_RESOURCE`. Reuse of a code revokes the grant. Answer:

```json
{ "access_token": "<jwt>", "token_type": "Bearer", "expires_in": 900, "refresh_token": "<opaque>", "scope": "ontologies:read data_agent:write" }
```

`refresh_token`: see [section 6](#6-tokens-and-refresh).

### Revoke: `POST /api/oauth/revoke`

Revokes a refresh token. With `token_type_hint=grant` it revokes the whole grant and writes `oauth.grant_revoked`. It authenticates the client like the token endpoint (a failure answers 401 `invalid_client`), then answers 200 `{}`, also for an unknown token or one that belongs to another client (nothing is revoked then).

### Grants

`GET /api/oauth/grants` returns the caller's active grants `[{ id, client: { name, clientId, redirectHost, source }, scopes, createdAt, lastUsedAt }]`. `DELETE /api/oauth/grants/:id` revokes one of the caller's own grants, its refresh tokens and its MCP sessions, and answers 204. Another user's grant answers 404. Grants of disabled clients are not listed.

`GET /api/oauth/mcp-info` returns `{ enabled, mcpUrl, scopes: [{ scope, label }], allowDynamicRegistration, acceptClientMetadataDocuments }`.

---

## 6. Tokens and refresh

### Access token

A JWT signed with HS256 and `jwt.secret`.

| Claim | Value |
|---|---|
| `sub` | User id |
| `token_use` | `"mcp"` |
| `aud` | `MCP_RESOURCE` |
| `iss` | `APP_URL` |
| `scope` | Approved scopes, space separated |
| `client_id` | `oauth_clients.clientId` |
| `gid` | Grant id |
| `exp` | 15 minutes (`JWT_ACCESS_TTL_MINUTES`) |

Separation from web tokens: the web `JwtStrategy` rejects any payload with `token_use === "mcp"` or with an `aud`. `McpAuthGuard` accepts only `token_use === "mcp"` and `aud === MCP_RESOURCE`. A token for one cannot be used on the other. A personal access token (`pat_…`, web API only) is a third kind: it is not an MCP token, and `McpAuthGuard` rejects it.

### McpAuthGuard

Runs on every MCP request:

1. MCP must be enabled, else 503 `{ "error": "mcp_disabled", "message": "..." }`.
2. The token must be present and verify (signature, `aud`, `iss`, expiry). A missing token gives 401 `{ "error": "unauthorized" }` with the challenge above. A bad or expired token gives 401 `{ "error": "invalid_token" }` with the same challenge plus `error="invalid_token"`.
3. The grant must exist, not be revoked, belong to `sub`, match `client_id`, and its client must not be disabled. The user must be active. Else 401 `invalid_token`.
4. Effective permissions are the token scopes intersected with the user's current RBAC permissions.
5. For `tools/call` and `resources/*` requests, the needed scopes are checked (see [section 7](#7-scopes-and-step-up)).
6. It sets `request.mcpAuth` (`McpAuthContext`, in `mcp-auth.types.ts`) and `request.mcpUser`:

```ts
{
  user, userId, clientId, oauthClientId, clientName, grantId,
  scopes,       // from the token
  permissions,  // effective: scopes ∩ RBAC
}
```

`lastUsedAt` on the grant is touched at most every 5 minutes.

### Refresh token

Opaque: 32 random bytes, base64url. Only its SHA-256 hex is stored in `oauth_refresh_tokens`. Life: `OAUTH_REFRESH_TTL_DAYS` (default 30).

- **Rotation.** Every use issues a new refresh token with the new access token and marks the old one rotated.
- **Reuse detection.** Presenting a rotated or revoked token revokes the whole grant and its sessions, and writes `oauth.refresh_reuse_detected`.
- The client must match the grant's client. An optional `scope` must be a subset of the grant.
- Answers `invalid_grant` for a dead, expired or reused token.

---

## 7. Scopes and step-up

### Scopes

Scope names equal the RBAC permission names. A scope is one lock. The other is the person's access to the ontology ([section 11](#access-to-an-ontology-acc7)). Viewers hold `data_agent:write`, so their apps may ask.

| Scope | Label shown to the user | Used by |
|---|---|---|
| `ontologies:read` | See your ontologies and their datasets | `list_ontologies`, `get_ontology`, `get_dataset_schema`, `list_concepts`, `get_concept`, resources |
| `data_agent:read` | Read your Data Agent chats | Reserved. No tool needs it yet. |
| `data_agent:write` | Ask the Data Agent questions (creates chats) | `ask_question` |

### Step-up

A token without a needed scope is not enough. The server tells the client which scopes to ask for. The value always lists **every scope the request needs, the ones already granted and the missing ones** (Claude requires this).

| Client | Form |
|---|---|
| Default (Claude, Copilot, others) | HTTP 403 with `WWW-Authenticate: Bearer error="insufficient_scope", scope="<all needed>", resource_metadata="…", error_description="…"` |
| ChatGPT (client ID or return address on `chatgpt.com` or `openai.com`) | The call reaches the tool, which returns a result with `isError: true`, text `insufficient_scope: needs <scope>`, and `_meta["mcp/www_authenticate"]` holding an array with the challenge value |

ChatGPT is detected by the host of the client ID or redirect addresses, never by `clientInfo`.

Claude Code cannot re-consent on its own: the user runs `/mcp` and authenticates again.

A scope that is in the token but that the user's role does not allow is a final 403 `{ "error": "forbidden", "message": "Your role no longer allows this action" }`, for every client, with no `WWW-Authenticate` challenge and no step-up: approving again cannot help. Inside a tool call the same case returns `isError: true` with `forbidden: your Knecta role does not allow <scope>` and outcome `forbidden`. Role is checked only for the scopes the request needs.

Tools a token cannot use are still listed, so clients can step up.

---

## 8. Client registration

A client is a row in `oauth_clients`. Its `source` is how it got there.

| Source | How | Type |
|---|---|---|
| `admin` | An admin creates it on the AI clients page | public or confidential |
| `dynamic` | `POST /api/oauth/register` | public, or confidential when a secret method is requested |
| `metadata_document` | Knecta fetches the `client_id` URL | public (`none`) or confidential (`private_key_jwt`, no secret) |

Clients from `OAUTH_PRECONFIGURED_CLIENTS` are stored with source `admin` and `metadata.preconfigured: true`.

Redirect addresses must be `https`, or `http` on a loopback address for native apps, with no fragment and no credentials. They are matched exactly against the stored values (loopback ignores the port). Known vendor addresses are listed in [section 1](#supported-clients) and are not an allowlist.

**Redirect host allowlist (`mcp.redirectHostAllowlist`).** It applies only to dynamic registration and to client metadata documents. It does not apply to clients an admin creates or edits, or to `OAUTH_PRECONFIGURED_CLIENTS`. When the list is empty, any `https` host is allowed. When it is not empty, a return address host must be on it, and a loopback address is allowed only if `localhost` or `127.0.0.1` is on the list.

### Dynamic registration (RFC 7591)

`POST /api/oauth/register`, JSON. Off (setting) answers 404.

- `redirect_uris` (1 to 20) must be `https` or loopback, and must pass **Redirect host allowlist** when it is set. Errors answer 400 `invalid_redirect_uri` or `invalid_client_metadata`.
- `jwks` and `jwks_uri` are refused: `private_key_jwt` needs a client metadata document.
- `token_endpoint_auth_method`: `none` or absent gives a public client. `client_secret_post` or `client_secret_basic` gives a confidential client, and the response includes `client_secret` (shown once, stored hashed) and `client_secret_expires_at: 0`. Microsoft 365 Copilot needs this.
- Rate limit: 20 registrations per IP per hour, counted over all API processes, then 429 with `Retry-After`. The address is the socket peer when it is public. When the peer is private (the bundled nginx), it is the right-most public address in `X-Forwarded-For`, because entries to its left can be forged by the client. Then `X-Real-IP`, then the peer.
- Answer 201: `client_id`, `client_id_issued_at`, `client_name`, `redirect_uris`, `grant_types`, `response_types`, `token_endpoint_auth_method`.
- A daily cleanup job (04:00) removes `dynamic` clients unused for 30 days, with their grants, and expired pending requests, codes and refresh tokens.
- Turning registration off stops new registrations only. Clients already registered keep working.
- DCR is deprecated in the MCP spec of 2026-07-28 but still used by Copilot and by Claude's fallback, so it is on by default.

### Client ID metadata documents

When `client_id` is an `https` URL that is not registered and **Accept client metadata documents** is on, Knecta fetches it. A `client_id` counts as a document address when it is an `https` URL with a path, no fragment and no credentials.

- `https` only, 5 second timeout, 64 KB cap, at most 3 redirects. Private, loopback and link-local addresses are refused on every hop.
- The document's `client_id` must equal the URL exactly. `client_name` and `redirect_uris` are taken from it.
- The document must contain no `client_secret`, `token_endpoint_auth_method` must be `none` (default) or `private_key_jwt` (which needs `jwks_uri` over `https` or inline `jwks`), and `redirect_uris` (1 to 20) must pass the redirect rules and the **Redirect host allowlist**.
- The result is cached in the `oauth_clients` row in `metadataExpiresAt`, for the lifetime the HTTP cache headers give (`s-maxage`, `max-age`, then `Expires`), at least 5 minutes and at most 24 hours. With no cache headers, or `no-store` or `no-cache`, the document is kept for the 5-minute minimum. After that it is fetched again on next use.
- A refresh that fails (host unreachable, timeout, bad status) keeps the last good document. A refresh that returns an invalid document refuses the client.
- With **Accept client metadata documents** off, every metadata-document client is refused, including ones already cached.
- An admin can disable a metadata-document client but cannot edit its name or return addresses (400): they come from its document. Its secret cannot be rotated.
- The consent page shows the host of the `client_id` and the note "This app named itself".

### Confidential clients created by an admin

`POST /api/oauth/clients` with `{ name, redirectUris, type }` answers 201 `{ client, clientSecret? }`. The `clientId` is `kn_` plus 24 base62 characters. The secret is shown once and stored hashed. `PATCH` edits `name`, `redirectUris` or `disabled`. `rotate-secret` returns `{ clientSecret }` for a confidential client with a stored secret (400 otherwise). Disabling a client revokes all its active grants (each writes `oauth.grant_revoked`) and closes their MCP sessions, so its tokens stop at the next request. Enabling it does not restore grants.

`GET /api/oauth/clients?source=&includeDisabled=` returns `{ id, clientId, name, type, source, redirectUris, createdAt, lastUsedAt, disabledAt, activeGrantCount }` for each client. Disabled clients are left out unless `includeDisabled` is true.

---

## 9. Client authentication

At the token and revoke endpoints.

| Method | For |
|---|---|
| `none` | Public clients. `client_id` only, with PKCE. A public client must not send a secret. |
| `client_secret_basic` | Confidential clients. `Authorization: Basic`. |
| `client_secret_post` | Confidential clients. `client_secret` in the body. |
| `private_key_jwt` | `metadata_document` clients only. |

`private_key_jwt`: the client sends `client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer` and a signed `client_assertion`. Knecta verifies it with RS256 or ES256 against the document's `jwks_uri` (or inline `jwks`). The JWKS fetch follows the same safety rules as the document fetch and is cached. Checks: `iss` and `sub` equal the `client_id`, `aud` includes the token endpoint URL or the issuer, `exp` is within 5 minutes, and `jti` is used once: the client and the `jti` are stored as a keyed hash in `client_assertion_proofs` by one statement, until the assertion can no longer be accepted, so a second use is refused by every API process, also when both get it at the same moment. A metadata-document client must authenticate with exactly the method its document declares: a `private_key_jwt` client that sends `none` or a secret is refused, and a `none` client that sends an assertion or a secret is refused. Any other client that presents `private_key_jwt` is refused. The JOSE library is `jose`, pinned to v5 (CommonJS).

Secrets are compared against the stored hash. A wrong method or secret, an unknown or disabled client, or MCP being off answers 401 `invalid_client`.

---

## 10. MCP transport and sessions

### Transport

Streamable HTTP at `POST /api/data-agent/mcp`. The server is **stateless per request**: each POST builds a fresh MCP server and transport for the caller. No per-session memory is kept in the process, so sessions survive a restart and work behind several API replicas.

- `GET` answers **405** (`Allow: POST, DELETE`). There is no standalone server-to-client stream. Progress for a tool call streams on that call's own response.
- `DELETE` closes the session (needs `Mcp-Session-Id`) and answers 200 `{ "ok": true }`. A missing header gives 400, an unknown session 404.
- The token goes in the `Authorization` header on every request. A token in the address is never accepted.

### Sessions (`mcp_sessions`)

A session row is the "session layer" on top of the stateless transport.

- `initialize` creates a row and returns the `Mcp-Session-Id` header. The row stores the user, client, grant, scopes, protocol version and the client's name and version.
- Every later request must send `Mcp-Session-Id`. Missing gives 400.
- An unknown, expired, closed id, or an id used with another user's or client's token, gives **404**. The client then starts a new session.
- Each request moves `expiresAt` forward by `mcp.sessionIdleMinutes` (default 30).
- A sweep runs every 5 minutes. It expires idle sessions and deletes sessions closed more than 7 days ago.
- Revoking a grant closes its sessions (`McpSessionsService`, through the `oauth.grant.revoked` event).

---

## 11. Tools

Registered with `server.registerTool`. Every tool sets `title`, a zod input schema, a zod output schema, all three hints, and `_meta.securitySchemes: [{ "type": "oauth2", "scopes": ["<its scope>"] }]`. Results carry `structuredContent` plus a text summary. Text is capped at 100,000 characters, with a note when cut (the structured value sets `truncated: true`). Errors are `isError: true` with a short code and message, never a stack trace.

| Tool | Scope | `readOnlyHint` | `destructiveHint` | `openWorldHint` | `idempotentHint` |
|---|---|---|---|---|---|
| `list_ontologies` | `ontologies:read` | true | false | false | true |
| `get_ontology` | `ontologies:read` | true | false | false | true |
| `get_dataset_schema` | `ontologies:read` | true | false | false | true |
| `list_concepts` | `ontologies:read` | true | false | false | true |
| `get_concept` | `ontologies:read` | true | false | false | true |
| `ask_question` | `data_agent:write` | false | false | false | false |

### Access to an ontology (ACC.7)

Every tool and resource acts with the access of the person ([ACCESS-CONTROL](ACCESS-CONTROL.md#10-mcp-home-and-work-in-progress)):

- `list_ontologies`, `includeAll` or not, and the `knecta://ontologies` resource hold only the ontologies the person may use.
- `get_ontology`, `get_dataset_schema`, `list_concepts`, `get_concept` and `ask_question` answer `not_found` for any other, with the same text as for an unknown id. The ontology and dataset resources fail the same way.
- The access is read on each call, so a connected app loses it at once. A token or grant holds no list of ontologies.
- No tool shares an ontology or lists who has access.

### `list_ontologies`

Input: `{ includeAll?: boolean }` (default false: only ready ontologies). An ontology switched off for the Data Agent (`ontologies.data_agent_enabled = false`, see "Ontologies switched off for the Data Agent" below) is never listed, also with `includeAll`.
Output: `{ ontologies: [{ id, name, description, status, datasetCount, relationshipCount }], truncated? }`. Both counts are `0` for an [ontology without a semantic model](ONTOLOGY.md#ontology-without-a-semantic-model).

### `get_ontology`

Input: `{ ontologyId: uuid }`.
Output: `{ id, name, description, status, datasets: [{ name, description, columnCount }], relationships: [{ from, to, name }], conceptCount, domains: string[], truncated? }`. The ontology must be ready and available in the Data Agent. `conceptCount` and `domains` (the distinct `knecta:domain` values, sorted) describe the business layer (BO.14) and are counted in the database (`BusinessOntologyReadService.getConceptOverview`), without reading the concepts; both are `0` and `[]` before the layer has concepts.

### Ontologies switched off for the Data Agent

An owner with `ontologies:write` can switch an ontology off for the Data Agent (`PATCH /api/ontologies/:id` with `{ "dataAgentEnabled": false }`; `docs/specs/ONTOLOGY.md`, "Availability in the Data Agent"). MCP then treats it as if it did not exist: `list_ontologies` and the `knecta://ontologies` resource leave it out; `get_ontology`, `get_dataset_schema`, `list_concepts`, `get_concept` and `ask_question` answer `not_found` with the same text as for an unknown id (audit outcome `not_found`); the `knecta://ontologies/{id}` and dataset resources fail with the same error as for an unknown id. No tool or scope was added. The check is `isOntologyAvailableForAgent` (`apps/api/src/data-agent/ontology-availability.ts`), the same rule the web Data Agent applies. An ontology that is being deleted (status `deleting`, #744) is treated the same way, whatever the switch says. An ontology without a semantic model is available like any other (BF.5): it is listed, `get_ontology` answers it with no datasets or relationships, and `ask_question` explains its definitions and answers a data question with `cannot_answer`.

### `get_dataset_schema`

Input: `{ ontologyId: uuid, dataset: string (1 to 512) }`.
Output: `{ ontologyId, dataset, description, sourceKind: 'table' | 'query', sourceTables?: string[], columns: [{ name, type, description, nullable }], truncated? }`. Metadata only: no sample values and no rows. `sourceKind` is `query` when the dataset is built from a query (#674); `sourceTables` then lists the tables it reads. The query is never returned.

### Concept tools (BO.14): `list_concepts` and `get_concept`

Read-only views of the business layer (epic #202), read through `BusinessOntologyReadService` only. **There is no concept write tool**: concepts, relationships and mappings change only through the business endpoints in Knecta. `apps/api/test/architecture/business-ontology.spec.ts` fails if anything under `mcp/` imports the write service or if any MCP tool name starts with `create_`, `update_` or `delete_`. The ontology must exist and be ready (`not_found`, `ontology_not_ready`). Shaping lives in `apps/api/src/mcp/mcp-concept-tools.ts`.

`list_concepts`

Input: `{ ontologyId: uuid, domain?: string, query?: string, limit?: 1..100 (default 50), cursor?: string }`. `domain` matches `knecta:domain` exactly, case-insensitive; `query` matches the name or display name (contains, case-insensitive).
Output: `{ ontologyId, concepts: [{ name, displayName, domain, summary, status, linkCount, attributeCount }], total, nextCursor, truncated? }`.

- Concepts come in layer order (position, then name). `summary` is the first sentence of the description, at most 200 characters. `linkCount` and `attributeCount` count the concept's own relationships (not inherited ones). `status` is the derived mapping status (`none`, `partial`, `conflicting`, `mapped`; null for value types and calculated concepts).
- The server filters and pages first and describes only the concepts of the page (`BusinessOntologyReadService.listConcepts`, #713), so the cost of a call does not grow with the descriptions, relationships and mappings of the ontology.
- `total` counts every concept matching the filters. `nextCursor` is an opaque string, or `null` on the last page; pass it back with the same filters to read the next page. A cursor the server did not issue returns `invalid_cursor`.

`get_concept`

Input: `{ ontologyId: uuid, name: string }` (the concept name, case-sensitive).
Output:

```ts
{
  ontologyId: string,
  name: string,
  displayName: string | null,           // knecta:display_name
  description: string,                  // at most 2,000 characters; truncated: true when cut
  domain: string | null,                // knecta:domain
  kindOf: string[],                     // supertypes, nearest first
  identifiedBy: string[],               // identify_by
  synonyms: string[],                   // knecta:synonyms
  attributes: { name: string, sentence: string, valueType: string | null }[],
  relationships: { key: string, sentences: string[], concepts: string[], multiplicity: 'ManyToOne' | 'OneToOne' | null, calculated: boolean }[],
  rules: string[],                      // the concept's requires
  status: 'none' | 'partial' | 'conflicting' | 'mapped' | null, // mapping status (BO.6, deriveStatus); null for value types and calculated concepts
  statusReason: string | null,          // why not mapped (e.g. 'no_object_mapping'); null when mapped
  truncated?: boolean
}
```

- `attributes` are the concept's relationships to value types; `relationships` are its links to entity types and its flags (no roles). `key` is `Concept.relationship`. Sentences are the verbalization patterns with placeholders replaced by the concept name (`{Customer:buyer} places {Order}` → `Customer places Order`). `calculated` is true when the relationship has `derived_by`.
- An unknown name returns `not_found`.

Both tools audit `mcp.tool_called` with `{ tool, clientId, outcome }` only: never a concept name, description or filter.

### `ask_question`

Input: `{ ontologyId: uuid, question: string (1 to 2000), mode?: 'standard' | 'deep_research' }`. `mode` (DA4.15) defaults to `standard`; `deep_research` runs the Deep research mode ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md)). It is always available. A run takes minutes and can spend up to `dataAgent.research.budgetUsd`.

Output:

```ts
{
  chatId: string,
  answer: string,
  status: 'complete' | 'partial' | 'clarification_needed' | 'cannot_answer',
  charts?: ChartSpec[],
  lineage?: object,
  evidence?: object,                                    // the evidence receipt of a data answer (DA4.4): metrics with fingerprint and usage, datasets, columns, joins, filters, queries, checks; absent on clarification and cannot_answer
  followUps?: { text: string, kind: 'drill' | 'compare' | 'detail' }[], // at most 3 next questions built in code from the evidence and the context pack (DA4.22); absent when none or dataAgent.suggestions.enabled is off
  caveats?: string[],                                   // the message's caveats: SQL repair, verification failed/skipped/inconclusive, truncation, assumptions (older messages: failed checks)
  verifiedQueryUsed?: { id: string, question: string }, // set when the answer's SQL matches a verified query of the ontology (DA2.15); the text adds "Based on a verified query."
  clarificationQuestions?: { question: string, assumption: string, options?: { label: string, interpretation: string }[] }[], // options: the readings a Deep research clarification offers
  mode?: 'deep_research',                               // DA4.15: set when the answer came from Deep research; absent for standard
  report?: {                                            // DA4.15: the Deep research report
    answer: string,
    findings: { id: string, statement: string, status: 'confirmed' | 'inconclusive' | 'not_answerable', reason?: string, primary: boolean, columns: string[], rowCount: number | null, evidence?: object }[],
    unanswered: { what: string, reason: string }[],
    assumptions: string[],
    stoppedBy: string | null                            // the cap that stopped the run, `user` for "Answer now", null when it ended on its own
  },
  model?: string,                                       // #1393: the display name of the model that answers
  modelNotice?: { from: string, to: string },           // #1393: the user's default model is no longer available to them, and the one that answered instead
  missingConcepts?: string[],                           // with cannot_answer: the question's words the ontology has no data for (can be empty)
  reason?: string,                                      // with cannot_answer: the reason code, e.g. no_matching_data, no_data_yet (BO.13), source_changed (OD.17), read_only (#856), no_data_for_period (#855) or a connection reason (#649, below)
  details?: {                                           // #855: only with reason no_data_for_period from the data check; ISO days, null for an open or unknown end
    requested: { from: string | null, to: string | null },
    covered: { dataset: string, min: string | null, max: string | null }
  },
  truncated?: boolean
}
```

| Status | Meaning |
|---|---|
| `complete` | The Data Agent finished. `answer`, and when present `charts`, `lineage`, `evidence`, `followUps`, `caveats`. |
| `partial` | The run is still going when the tool stops waiting: `mcp.askQuestionTimeoutSeconds` in Standard mode, longer in Deep research (below). `chatId` names the chat where the answer will appear. |
| `clarification_needed` | The agent needs more detail. `clarificationQuestions` lists questions and default assumptions. Ask again with the answers. |
| `cannot_answer` | The ontology cannot answer the question. Every data question to an ontology without a semantic model ends here, with `no_data_yet` or `no_matching_data`. `answer` states the reason and the related data that exists; `missingConcepts` lists the words the data has nothing for, when known. No query was run for a missing concept. Used for every cannot-answer outcome, whatever its reason; `reason` carries it. `no_data_yet` (BO.13): the business model defines the concept, but no data is mapped to it yet; `answer` quotes its definition. `missingConcepts` is unchanged. `source_changed` (OD.17, only with `dataAgent.guards.sourceChanges.enabled` on): the question needs an element that changed in the source or no longer works; `answer` names it. No MCP tool reads the Ontology Doctor's diagnosis itself. `no_data_for_period` (#855): the query ran, and the data has nothing for the period; relative periods are counted from today in the time zone saved by the token's user, else UTC ([TIME-ZONES.md](TIME-ZONES.md#the-data-agents-today)). `answer` starts with it, `details` has the period and the dates the data covers, and `evidence`, `lineage` and `followUps` are kept. A period the data covers in part is `complete` with a caveat. In Deep research, a period the question did not name never gives this reason (#962): it is a caveat, and the status is what it would be otherwise. `read_only` (#856): the question asks to change, add or delete data; `answer` is one fixed sentence that says Knecta only reads. `dataset_query_refused` (#674): a dataset the question needs is built from a query that cannot be read, so no query was sent ([DATA_AGENT.md](DATA_AGENT.md#19-query-datasets)). On a model with several connections (#649) `reason` can also be `several_connections`, `connections_not_related`, `connection_link_not_checked`, `connection_unknown`, `cross_source_metric`, `input_truncated` or `combine_failed` ([DATA_AGENT.md](DATA_AGENT.md#18-answers-across-connections)). |

A question about the data itself (what a term means, which datasets exist, how they relate) is answered from the ontology's definitions and returns `complete` with no rows or charts, `lineage` with a null `rowCount`, and the caveat "Answered from the ontology's definitions; no data was queried." There is no separate status. The audit entry is unchanged.

Behaviour:

- On a model with several connections the answer is the Standard one of the chat: one query per connection, then a join in code. Its `caveats` state the join, `evidence.queries[].sourceKey` names each connection, and a refusal's `answer` says why it cannot be joined. The result has no `sourcesUsed` field.
- A relative period ("yesterday", "last month") is counted from today in the time zone saved by the token's user, else UTC (#1160). The tool description says so; the tool takes no time zone argument.
- **Model (#1393).** Optional input `model`: one of the models the user may use, by its id, its display name, or `name (provider)`; letter case does not matter unless it tells two apart. Without it the user's default model answers, else the platform's ([LLM-PROVIDERS.md](LLM-PROVIDERS.md#which-model-a-question-runs-on-1393)); if their default is no longer available to them, `modelNotice` says what took its place, once: later questions, here or on the web, skip it without one. The result has `model`, and the text ends with "Model: ...". Every status has it.
  - `model_not_available`: no such model, or not for this user; both read the same. The text lists the names this user may use (at most 50).
  - `model_ambiguous`: several models have the name, also when one of them is the default. The text lists them as `name (provider)`. The tool never picks one.
  - Both are refused before the chat exists: no message, no model call, no trace. The text sent as `model` is not repeated, logged or audited. No tool lists or changes models.
- Creates a chat in the caller's account. The name is `[<clientName>] <question>` (up to 255 characters). The chat can be opened in Knecta.
- While it runs, it sends `notifications/progress` when the request has a progress token, with a heartbeat.
- The timeout default is 120 seconds and the maximum is 220, under Claude's 240 second limit. The agent keeps running after a timeout and finishes the chat.
- `evidence` is the message's `metadata.evidence` as stored (shape in [DATA_AGENT.md](DATA_AGENT.md), section 8, "Evidence receipt"); it is built in code from the SQL that ran, never by a model. `lineage` stays for older clients. A metric the query computed differently from its definition appears in `evidence.metrics` with `usage: "adapted"` and in `caveats` as "`<metric>` was not applied as defined: ...". No tool, scope or audit field was added.
- `followUps` (DA4.22) is the message's `metadata.followUps`: at most 3 next questions (`drill`: the same measure by another dimension; `compare`: the previous period; `detail`: the top row on its own), built in code, never by a model ([DATA_AGENT.md](DATA_AGENT.md), section 8, "Suggested questions"). The text content lists them after the evidence as `Follow-up questions: a | b`. Not on `clarification_needed`, nor on `cannot_answer` except `no_data_for_period`, where one asks the same for the latest full period the data has. A client asks one with another `ask_question` call. No tool, scope or audit field was added.
- **Investigation of a Deep research call (#970).** Each sub-question is investigated as `dataAgent.research.investigation.mode` says: with the agent searching again and probing (`tools`, the default), unless `pipeline` is stored ([DATA_AGENT_RESEARCH.md](DATA_AGENT_RESEARCH.md#the-default-mode)). Standard mode, the default of `ask_question`, never uses these tools.
- **Deep research (DA4.15).** With `mode: "deep_research"` the tool sends `mode` to `createMessagePair` and `executeAgent`; the result adds `mode` and `report`: the report's answer, each finding's statement, status (decided in code), reason, primary flag, columns, row count and evidence receipt, the parts that could not be answered and the assumptions. Every figure in it was placed by code from the result rows. **Wait (DRD.2, #448).** A Deep research call waits `max(askQuestionTimeoutSeconds, min(dataAgent.research.maxDurationSeconds + 60, 230))` seconds (`askQuestionWaitSeconds`, constants `MCP_RESEARCH_REPORT_GRACE_SECONDS` = 60 for the report after the wall-time cap, and `MCP_RESEARCH_WAIT_CAP_SECONDS` = 230, under both the 240 s a hosted client may give each tool call (`docs/MCP-CLIENTS.md`) and the 300 s read timeout of `/api/data-agent/mcp` in `infra/deploy/knecta.conf` and `infra/nginx/nginx.conf`, so the client receives `partial` with the chat id rather than its own timeout). With the defaults (300 s research cap) that is 230 s. The progress heartbeat runs the whole time. A Standard call keeps `askQuestionTimeoutSeconds`. A run that outlives the wait returns `partial` with the chat id; the report then appears in that chat. A client with a per-call limit below 230 s may stop waiting first; the answer still appears in the chat. A clarification lists the readings of the question in `options`; ask again naming one. The concept tools of Deep research are used inside the run only: no MCP tool lists or navigates concepts for a model, and the client gets none of them. No tool, scope, annotation or audit field was added.
- A large answer drops `charts`, then each report finding's `evidence`, then `evidence`, then `lineage`, then trims `answer`, and sets `truncated`.
- Failures: `model_not_available` and `model_ambiguous` (above), `provider_not_available` (the model went off just before the answer started; the chat's message ends `failed`, and no other model is asked), `budget_exceeded` (#991: the person reached their daily token cap; no chat is created and the text gives the time the count starts again, [AI-USAGE.md](AI-USAGE.md#daily-caps)), `agent_error`, `planning_failed` (the Planner returned no plan after a retry; no data was queried), `no_answer`, `busy`, `not_found`, `ontology_not_ready`, `stopped` (#817: the chat's owner stopped the answer in Knecta before it was finished; the text names the chat. No MCP tool stops an answer). `list_concepts` can also return `invalid_cursor`. Every tool can also return `insufficient_scope`, `forbidden` or `internal_error`.

### Scope errors

A call whose token lacks the tool's scope returns `isError: true`, text `insufficient_scope: needs <scope>`, and `_meta["mcp/www_authenticate"]` set to an array with the 403 header value (see [section 7](#7-scopes-and-step-up)). A call whose token has the scope but whose role does not returns `forbidden` instead.

### Chart data format

`charts` holds the agent's chart specifications:

```ts
interface ChartSpec {
  type: 'bar' | 'line' | 'pie' | 'scatter';
  title: string;
  xAxisLabel?: string;
  yAxisLabel?: string;
  categories?: string[];                 // bar, line
  series?: { label: string; data: number[] }[];   // bar, line
  slices?: { label: string; value: number }[];    // pie
  points?: { x: number; y: number; label?: string }[]; // scatter
  layout?: 'vertical' | 'horizontal';    // bar
}
```

### Server instructions

The server `instructions` start with a self-contained summary (first 512 characters): call `list_ontologies`, then `get_ontology` and `get_dataset_schema`, `list_concepts` and `get_concept` (read-only), then `ask_question`.

---

## 12. Resources

Scope `ontologies:read`. Three resources:

| URI | Content |
|---|---|
| `knecta://ontologies` | Ready ontologies available in the Data Agent: `id`, `name`, `description`, `datasetCount`, `fieldCount` |
| `knecta://ontologies/{id}` | One ontology and its datasets (a query dataset has an empty `source`, `sourceKind` and `sourceTables`) |
| `knecta://ontologies/{ontologyId}/datasets/{datasetName}` | Dataset schema as YAML, with `sample_data` removed (and no `source` for a query dataset) |

---

## 13. Settings and environment

### System settings (`mcp` block)

Stored in `system_settings`. Optional, with defaults, so older rows still parse. Changed through `PATCH /api/system-settings` (`system_settings:write`) or the **AI clients (MCP)** page.

| Key | Default | Meaning |
|---|---|---|
| `mcp.enabled` | `true` | MCP and OAuth sign-in on or off. Off: authorize shows `mcp_disabled`, the endpoint answers 503. |
| `mcp.allowDynamicRegistration` | `true` | Serve `POST /api/oauth/register` and advertise it |
| `mcp.acceptClientMetadataDocuments` | `true` | Resolve `https` client IDs |
| `mcp.redirectHostAllowlist` | `[]` | Hostnames (lowercase, at most 200) allowed for return addresses of dynamically registered clients and client metadata documents. Empty means any `https` host. Not applied to admin-created clients. Loopback needs `localhost` or `127.0.0.1` on the list. |
| `mcp.sessionIdleMinutes` | `30` | Idle time before a session expires (whole minutes, 5 to 1440) |
| `mcp.askQuestionTimeoutSeconds` | `120` | Wait for `ask_question` (whole seconds, 10 to 220). A Deep research call waits longer when its research budget allows, up to 230 s (see `ask_question`, "Wait") |

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `APP_URL` | `http://localhost:8319` | Public address. It is the OAuth issuer and the base of `MCP_RESOURCE`. Must be the exact address users and apps use. |
| `JWT_SECRET` | none | Signs MCP access tokens too (min 32 characters) |
| `JWT_ACCESS_TTL_MINUTES` | `15` | Access token life |
| `OAUTH_REFRESH_TTL_DAYS` | `30` | Refresh token life |
| `OAUTH_PRECONFIGURED_CLIENTS` | empty | Public clients created or updated at startup. See below. |

`OAUTH_PRECONFIGURED_CLIENTS` is a JSON array on one line, read at startup by `OAuthPreconfiguredClientsService`:

```json
[{"clientId":"claude-code","name":"Claude Code","redirectUris":["http://localhost/callback","http://127.0.0.1/callback"],"type":"public"}]
```

- `clientId` (3 to 200 characters of `A-Za-z0-9._~-`), `name` and `redirectUris` (1 to 20, `https` or loopback `http`) are required. `type` defaults to `public`.
- Public clients only. A `confidential` entry is skipped with a startup warning, because its secret would have to live in the environment. There is no `clientSecret` field. Create confidential clients in **AI clients (MCP)**.
- Entries are stored with source `admin`. On each start the name and return addresses follow the environment. An admin's disable is kept. An entry whose `clientId` already exists as a non-public or non-admin client is skipped.
- Invalid JSON, an invalid entry, a bad return address or a repeated `clientId` is skipped with a warning. Startup never fails.
- The redirect host allowlist is not applied to these entries.

`OAUTH_REFRESH_TTL_DAYS` and `OAUTH_PRECONFIGURED_CLIENTS` are passed to the API container by `infra/compose/base.compose.yml`.

---

## 14. Audit events

Stored in `audit_events`. They never hold a token, code, secret or question text.

| Action | When |
|---|---|
| `oauth.grant_created` | First approval by a user for a client |
| `oauth.grant_step_up` | Approval that widens an existing grant |
| `oauth.consent_denied` | The user chose Deny |
| `oauth.grant_revoked` | The user disconnected, a refresh token was revoked with `token_type_hint=grant`, or an admin disabled the client (one event per grant) |
| `oauth.refresh_reuse_detected` | A rotated or revoked refresh token was presented |
| `oauth.client_registered` | A client registered itself |
| `oauth.client_created` | An admin created a client |
| `oauth.client_updated` | An admin changed a client's name or return addresses, or enabled it |
| `oauth.client_disabled` | An admin disabled a client |
| `oauth.client_secret_rotated` | An admin rotated a secret |
| `mcp.tool_called` | Every tool call. Meta: `{ tool, clientId, outcome }` |

`outcome` is one of `success`, `partial`, `error`, `insufficient_scope`, `forbidden`, `not_found`.

---

## 15. Metrics

OpenTelemetry meter `knecta.mcp`:

| Instrument | Type | Meaning |
|---|---|---|
| `mcp.sessions.active` | up-down counter | Live sessions |
| `mcp.sessions.created` | counter | Sessions created |
| `mcp.sessions.expired` | counter | Sessions ended by the idle timeout |
| `mcp.tool.calls` | counter | Tool calls. Attributes: `tool`, `outcome` |

---

## 16. Data model

Snake-case tables, uuid ids, `timestamptz`. Migration `mcp_hosted_clients`.

| Table | Key columns |
|---|---|
| `oauth_clients` | `id`, `client_id` (unique, up to 1024 characters: may be a URL), `name`, `redirect_uris[]`, `type` (`public` or `confidential`), `secret_hash?`, `source` (`admin`, `dynamic`, `metadata_document`), `metadata` (JSON, no secrets), `created_by_id?`, `last_used_at?`, `disabled_at?`, `metadata_expires_at?` |
| `oauth_pending_authorizations` | `id`, `oauth_client_id`, `redirect_uri`, `scopes[]`, `state?`, `code_challenge`, `code_challenge_method`, `resource`, `expires_at` (10 minutes), `consumed_at?` |
| `oauth_grants` | `id`, `user_id`, `oauth_client_id`, `scopes[]`, `last_used_at?`, `revoked_at?`. Unique on (`user_id`, `oauth_client_id`). |
| `oauth_refresh_tokens` | `id`, `grant_id`, `token_hash` (unique, SHA-256 hex), `expires_at`, `rotated_at?`, `revoked_at?` |
| `oauth_authorization_codes` | Existing table. Adds `grant_id`. `scope` holds the approved scopes. 60 second life. |
| `mcp_sessions` | `id` (the MCP session id), `user_id`, `oauth_client_id?`, `grant_id?`, `scopes[]`, `protocol_version?`, `client_info?`, `created_at`, `last_seen_at`, `expires_at`, `closed_at?` |

Permissions: `oauth_clients:read` and `oauth_clients:write`, Admin only.

---

## 17. Security properties

- **Exact return addresses.** Never an open redirect. Unknown client or address never redirects.
- **PKCE S256 required** for every authorization request.
- **User consent** for every grant. Approved scopes only appear in tokens.
- **Tokens bound to the MCP endpoint** by `aud`, and separate from web tokens by `token_use`.
- **Personal access tokens stay on the web API.** A `pat_` token is never accepted on the MCP endpoint (`McpAuthGuard` accepts only MCP access tokens) and is refused with 403 on the consent decision, so it cannot create or widen a grant.
- **RBAC intersection** on every request: removing a role permission takes effect at once.
- **Rotation and reuse detection** for refresh tokens. Codes are single use. Code reuse revokes the grant.
- **Consent API uses a header token**, never a cookie, so a cross-site request cannot approve.
- **Secrets hashed.** Client secrets and refresh tokens are stored as hashes. Client secrets show once.
- **SSRF controls** on document and key fetches.
- **No data values in schema tools.** Sample data is removed.
- **Logging.** Tokens, codes, secrets and question text never reach logs or audit events.
- **Speed.** Every OAuth endpoint answers well under 10 seconds (Claude's limit); fetches time out at 5 seconds.
- **Consent page and popups.** Pages in the sign-in chain must not set `Cross-Origin-Opener-Policy: same-origin` (Microsoft 365 Copilot's sign-in window needs `window.opener`).

---

## 18. Testing

| Suite | Path |
|---|---|
| OAuth unit and integration | `apps/api/src/oauth/*.spec.ts`, `apps/api/test/oauth.integration.spec.ts` |
| MCP unit and integration | `apps/api/src/mcp/*.spec.ts`, `apps/api/test/mcp.integration.spec.ts`, `apps/api/test/mcp-concepts.integration.spec.ts` (concept tools; `MCP_TRANSCRIPT_OUT=<file>` writes a JSON-RPC transcript) |
| Hosted-client conformance | `apps/api/test/mcp-hosted-clients.integration.spec.ts` with `apps/api/test/helpers/hosted-mcp-client.ts` |
| Web | `apps/web/src/pages/oauth/`, `ConnectedAppsPage`, `AiClientsPage` tests |

```bash
cd apps/api && npx jest oauth mcp                                        # unit
cd apps/api && npx jest --config ./test/jest.config.js oauth mcp         # integration
cd apps/web && npx vitest run oauth connected ai-clients
```

The conformance suite replays scripted clients that behave as the vendors document. Its profiles are `claude`, `claude-code`, `chatgpt`, `copilot-studio` and `m365-copilot`. You can also test by hand with the MCP Inspector:

```bash
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP. URL: https://<APP_URL>/api/data-agent/mcp. Choose OAuth and connect.
```

---

## 19. Files

- `apps/api/src/oauth/`: discovery, authorize, consent, token, grants, clients, audit, redirect matching.
- `apps/api/src/mcp/`: guard, controller, sessions, server, tools, metrics, settings.
- `apps/api/src/auth/strategies/jwt.strategy.ts`: rejects MCP tokens.
- `apps/api/src/common/schemas/settings.schema.ts`: the `mcp` settings block.
- `apps/web/src/pages/oauth/OAuthConsentPage.tsx`, `OAuthErrorPage.tsx`; `pages/settings/ConnectedAppsPage.tsx`; `pages/admin/AiClientsPage.tsx`; `components/oauth/`.
- `infra/nginx/nginx.conf`: `/.well-known/` and MCP proxy rules.
- `infra/compose/.env.example`: environment variables.
