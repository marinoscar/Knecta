# Service Access Guide

This document is the single reference for accessing all service UIs in this project — both in local development and production deployments.

---

## Table of Contents

1. [Quick Reference](#quick-reference)
2. [Starting the Services](#starting-the-services)
3. [Application (Main UI)](#application-main-ui)
4. [API Reference](#api-reference)
5. [PgAdmin (PostgreSQL Browser)](#pgadmin-postgresql-browser)
6. [Neo4j Browser (Graph Database)](#neo4j-browser-graph-database)
7. [Uptrace (Observability)](#uptrace-observability)
8. [Production Access](#production-access)
9. [Port Reference](#port-reference)

---

## Quick Reference

| Service | Dev URL | Credentials | Availability |
|---------|---------|-------------|--------------|
| Application | http://localhost:8319 | Google, Microsoft or email and password | Always |
| API reference | http://localhost:8319/api/docs | Personal access token (or web session) for calls | Always |
| PgAdmin | http://localhost:5050 | No login (desktop mode) | Dev only |
| Neo4j Browser | http://localhost:7474 | `neo4j` / `changeme123` | Dev only |
| Uptrace | http://localhost:14318 | `admin@localhost` / `admin` | Dev + OTEL only |

---

## Starting the Services

All commands are run from the `infra/compose` directory.

**Development (core services only):**
```bash
cd infra/compose && docker compose -f base.compose.yml -f dev.compose.yml up
```
Starts: Application, API, Neo4j, PgAdmin, Nginx, Python Sandbox.

PostgreSQL is not part of the stack. Set `POSTGRES_HOST` (and the related variables) in `infra/compose/.env` to an external server, and create the external Docker network once with `docker network create devnet`.

**Development with observability:**
```bash
cd infra/compose && docker compose -f base.compose.yml -f dev.compose.yml -f otel.compose.yml up
```
Starts everything above plus: OTEL Collector, Uptrace, ClickHouse.

**Production:**
```bash
cd infra/compose && docker compose -f base.compose.yml -f prod.compose.yml up
```
Starts core services only with resource limits and restart policies. No development UIs exposed.

---

## Application (Main UI)

| Environment | URL |
|-------------|-----|
| Development | http://localhost:8319 |
| Production | https://myserver.com |

The application is served through the Nginx reverse proxy. The UI is at `/` and the API is at `/api`.

**Authentication:** Sign-in is required. Google and Microsoft are each optional and on only when their `GOOGLE_*` or `MICROSOFT_*` client id and secret are set. Email and password sign-in is switched in Administration > Authentication and is always on when neither provider is configured; see the [password sign-in guide](guides/PASSWORD-SIGN-IN.md). Access is limited to allowlisted emails.

The first user to sign in with the email matching `INITIAL_ADMIN_EMAIL` (from `.env`) is granted the Admin role; with `INITIAL_ADMIN_AUTH=password` that user is created at start. Other users receive the Contributor role by default, unless an administrator invited them or added them with another role.

![Sign-in page in the dark theme with the email and password form and the Continue with Google and Continue with Microsoft buttons](ux/screenshots/web-login-password-desktop-dark.png)

*The sign-in page with all three methods on.*

---

## API Reference

| Environment | URL |
|-------------|-----|
| Development | http://localhost:8319/api/docs |
| OpenAPI JSON | http://localhost:8319/api/openapi.json |
| Production | https://myserver.com/api/docs |

The page is open to read, unless an administrator has switched it off. Calling a protected operation needs a credential. Enter it under **Authentication**. There are two schemes:

| Scheme | Value | Use it for |
|--------|-------|------------|
| `personal-access-token` (recommended) | a `pat_...` token | scripts, CI and this page |
| `web-session` | the access token (JWT) of a signed-in session | the operations that refuse a personal access token |

Enter the value **without** `Bearer`. The scheme adds it. Each operation lists the schemes it accepts and the permissions it needs.

To try a call, open an operation, click **Test**, then **Send**. What you enter stays in the page's memory only and is gone after a reload. The page uses no outside service, proxy, telemetry or AI feature.

### Personal access token (recommended)

1. Sign in to the web application and open **Settings** > **Access tokens** (`/settings/tokens`).
2. Create a token and copy it. It is shown only once.
3. On the API reference, paste it under **Authentication**. `personal-access-token` is preselected.

In a `curl` call, you write the `Bearer` yourself:

```bash
curl -H "Authorization: Bearer pat_..." http://localhost:8319/api/auth/me
```

The introduction on the page lists the operations a token cannot call. See [API.md](API.md#personal-access-tokens).

### Web session: device authorization flow

Use this when you need the `web-session` scheme, or cannot create a token. A web session access token expires after 15 minutes (configurable via `JWT_ACCESS_TTL_MINUTES`).

1. Call `POST /api/auth/device/code` in the API reference (this endpoint is public). Note the `deviceCode`, `userCode` and `verificationUri` from the response.
2. Open the `verificationUri` in your browser and sign in. Enter the `userCode` to approve the device.
3. Poll `POST /api/auth/device/token` with the `deviceCode` until you receive an `accessToken`.
4. Under **Authentication**, select `web-session` and paste the `accessToken`, without `Bearer`.

### Web session: copy from the browser

If you are already signed in to the web application:

1. Open DevTools (F12) and go to the **Network** tab.
2. Find any request to `/api/...` and inspect its request headers.
3. Copy the value of the `Authorization` header **after** `Bearer `.
4. Under **Authentication**, select `web-session` and paste it.

This gives you only the remaining lifetime of that token.

---

## PgAdmin (PostgreSQL Browser)

| Environment | URL |
|-------------|-----|
| Development | http://localhost:5050 |

PgAdmin runs as a Docker service in the dev compose stack (`dev.compose.yml`). It is configured in desktop mode — no browser login is required, it opens directly to the dashboard.

**Pre-configured server:** `infra/pgadmin/servers.json` adds a "Knecta App DB (dev)" entry with host `db`. The compose stack no longer has a database container, so that entry does not connect. Register your external server in PgAdmin with the values of `POSTGRES_HOST`, `POSTGRES_PORT`, `POSTGRES_USER` and `POSTGRES_PASSWORD`. PgAdmin is not attached to the `devnet` network, so it cannot resolve a host name that exists only there.

**Navigating the database:** Servers → your server → Databases → `POSTGRES_DB` (default `appdb`)

**Environment variables** (in `infra/compose/.env`):
- `PGADMIN_DEFAULT_EMAIL` — default: `admin@local.dev`
- `PGADMIN_DEFAULT_PASSWORD` — default: `admin`

PgAdmin is **dev only** — it is not included in the production compose stack.

---

## Neo4j Browser (Graph Database)

| Environment | URL |
|-------------|-----|
| Development | http://localhost:7474 |

Neo4j Browser is the built-in web UI for querying and visualising the graph database. The ports `7474` (HTTP) and `7687` (Bolt) are only exposed to the host in development via `dev.compose.yml`.

**Credentials:**
- Username: `neo4j`
- Password: `changeme123` (default from `NEO4J_PASSWORD` in `.env`)

**Connect URL:** `neo4j://localhost:7687` or `bolt://localhost:7687`

Neo4j stores the ontology graphs: the data graph generated from a semantic model and the graph of business concepts. An ontology without a semantic model has the second only. You can inspect Dataset nodes, Field nodes, and `HAS_FIELD` / `RELATES_TO` relationships here. All nodes carry an `ontologyId` property for namespace isolation between ontologies.

**Example Cypher queries:**
```cypher
-- List all ontology namespaces
MATCH (d:Dataset) RETURN DISTINCT d.ontologyId, count(d) AS datasets

-- Inspect a specific ontology
MATCH (d:Dataset {ontologyId: '<your-ontology-id>'})
OPTIONAL MATCH (d)-[:HAS_FIELD]->(f:Field)
RETURN d, f

-- Show all relationships between datasets
MATCH (a:Dataset)-[r:RELATES_TO]->(b:Dataset)
RETURN a.name, type(r), b.name
```

Environment variables: `NEO4J_USER` and `NEO4J_PASSWORD` in `infra/compose/.env`.

---

## Uptrace (Observability)

| Environment | URL |
|-------------|-----|
| Dev + OTEL only | http://localhost:14318 |

Uptrace is the observability platform that displays distributed traces, metrics, and logs from the API. It is only available when the OTEL stack is running.

**Credentials:**
- Email: `admin@localhost`
- Password: `admin`

**Starting with OTEL:**
```bash
cd infra/compose && docker compose -f base.compose.yml -f dev.compose.yml -f otel.compose.yml up
```

**How it works:**

The API sends telemetry to the OTEL Collector via HTTP on port `4318` (internal Docker network). The collector forwards this data to Uptrace. The Uptrace UI is exposed on host port `14318`.

```
API → otel-collector:4318 → Uptrace:14317 → ClickHouse (traces/metrics)
                                           → uptrace-pg (metadata)
```

**Uptrace DSN** (for direct SDK connections): `http://project1_secret_token@localhost:14317/1`

Set `OTEL_ENABLED=true` in `.env` to enable telemetry from the API. When using the OTEL compose profile, `otel.compose.yml` sets this automatically.

---

## Production Access

In production (`base.compose.yml` with `prod.compose.yml`), only the **Application** and the **API reference** are published. Those two files publish no other service port. Adding `otel.compose.yml` publishes the Uptrace and collector ports on the host, so protect them with a firewall.

| Service | Production URL |
|---------|---------------|
| Application | https://myserver.com |
| API reference | https://myserver.com/api/docs |
| PgAdmin | Not in production stack |
| Neo4j Browser | Not published (see below) |
| Uptrace | Port 14318, only with `otel.compose.yml` |

### Accessing Admin UIs in Production via SSH Tunnel

Use SSH port forwarding to reach Neo4j Browser, Uptrace, and PostgreSQL from your local machine without opening these ports to the internet.

**PostgreSQL (for local PgAdmin or psql):**
```bash
ssh -L 5432:localhost:5432 user@myserver.com
# Then connect PgAdmin or psql to localhost:5432
```

**Neo4j Browser** (`prod.compose.yml` publishes no Neo4j port, so publish `7474` and `7687` on the server's loopback address first, for example `127.0.0.1:7474:7474` and `127.0.0.1:7687:7687` in a compose override):
```bash
ssh -L 7474:localhost:7474 -L 7687:localhost:7687 user@myserver.com
# Then open http://localhost:7474
```

**Uptrace (requires OTEL stack running on server):**
```bash
ssh -L 14318:localhost:14318 user@myserver.com
# Then open http://localhost:14318
```

Alternatively, if your infrastructure uses a VPN or private network, you can access these services directly on their internal addresses without SSH tunnels.

---

## Port Reference

| Port | Service | Exposed In | Protocol |
|------|---------|------------|----------|
| 8319 | Nginx (Application + API) | All modes | HTTP |
| 5432 | PostgreSQL (external server, not started by compose) | Outside the stack | TCP |
| 5050 | PgAdmin | Dev only | HTTP |
| 7474 | Neo4j Browser | Dev only | HTTP |
| 7687 | Neo4j Bolt | Dev only | TCP |
| 14317 | Uptrace OTLP gRPC | Dev + OTEL | gRPC |
| 14318 | Uptrace UI | Dev + OTEL | HTTP |
| 4327 | OTEL Collector gRPC | Dev + OTEL | gRPC |
| 4328 | OTEL Collector HTTP | Dev + OTEL | HTTP |
