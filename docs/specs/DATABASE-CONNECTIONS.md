# Database Connections Feature Specification

## Table of Contents

1. [Feature Overview](#feature-overview)
2. [Architecture](#architecture)
3. [Database Schema](#database-schema)
4. [API Endpoints](#api-endpoints)
5. [Security](#security)
6. [RBAC Permissions](#rbac-permissions)
7. [Database Drivers](#database-drivers)
8. [Catalog](#catalog)
9. [Frontend Components](#frontend-components)
10. [Key Patterns for Reuse](#key-patterns-for-reuse)
11. [File Inventory](#file-inventory)
12. [Testing](#testing)
12. [Configuration](#configuration)

---

## Feature Overview

The Database Connections feature enables users to configure, store, manage, and test connections to external databases across seven supported connection types:

- **PostgreSQL** (default port: 5432)
- **MySQL** (default port: 3306)
- **SQL Server** (default port: 1433)
- **Databricks** (default port: 443)
- **Snowflake** (default port: 443)
- **Amazon S3** and **Azure Blob Storage** (file connections, see [CLOUD-STORAGE-CONNECTIONS.md](CLOUD-STORAGE-CONNECTIONS.md))

PostgreSQL, Snowflake, S3 and Azure Blob can list their schemas and tables; MySQL, SQL Server and Databricks can only be tested. Discovery for Databricks is written and [switched off](#databricks-discovery-switched-off).

### Core Capabilities

- **Create** connections with encrypted credential storage
- **Read** connections with pagination, search, and filtering
- **Update** connections (partial updates supported)
- **Delete** connections
- **Test** connections (both saved and unsaved configurations)
- **Access per connection** - each connection has an owner and is private until shared; the RBAC permission is needed too ([Access per Connection](#access-per-connection))
- **Type-specific configuration** - JSONB `options` field stores database-specific parameters
- **Audit trail** - all CRUD operations logged to `audit_events` table

### Use Cases

1. **Data Engineers**: Configure connections to data warehouses (Databricks, Snowflake) for ETL jobs
2. **Developers**: Store development and staging database credentials securely
3. **Analysts**: Test database connectivity before running queries
4. **Admins**: Validate credentials and connection parameters

---

## Architecture

The feature follows a clean layered architecture with complete separation of concerns:

```
┌─────────────────────────────────────────────────────────────┐
│                       Frontend Layer                        │
│  React + Material UI + TypeScript                           │
│                                                               │
│  ConnectionsPage → useConnections hook → API client         │
│  NewConnectionPage (create), ConnectionDialog (edit)        │
│         └── both render ConnectionForm                      │
└────────────────────────────┬────────────────────────────────┘
                             │ HTTPS (Nginx)
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                       Backend Layer                         │
│  NestJS + Fastify + TypeScript                              │
│                                                               │
│  ConnectionsController (REST endpoints)                     │
│         ↓                                                    │
│  ConnectionsService (business logic + encryption)           │
│         ↓                                                    │
│  Database Drivers (PostgreSQL, MySQL, etc.)                 │
└────────────────────────────┬────────────────────────────────┘
                             │ Prisma ORM
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                      Database Layer                         │
│  PostgreSQL                                                  │
│                                                               │
│  data_connections table (encrypted credentials)             │
│  audit_events table (audit trail)                           │
└─────────────────────────────────────────────────────────────┘
```

### Layer Responsibilities

#### Frontend
- **Page**: `ConnectionsPage.tsx` - UI layout, table, search, filters, pagination
- **Page**: `NewConnectionPage.tsx` (`/connections/new`) - The only way to create a connection
- **Form**: `ConnectionForm.tsx` - Fields, checks and test, with type-specific fields
- **Dialog**: `ConnectionDialog.tsx` - `ConnectionForm` in a dialog, to edit a connection
- **Hook**: `useConnections.ts` - State management and API integration
- **Types**: `types/index.ts` - TypeScript interfaces for type safety
- **API Client**: `services/api.ts` - HTTP request functions

#### Backend
- **Controller**: `connections.controller.ts` - HTTP endpoint definitions, OpenAPI docs
- **Service**: `connections.service.ts` - Business logic, encryption/decryption, audit logging
- **DTOs**: `dto/*.dto.ts` - Request validation using Zod schemas
- **Drivers**: `drivers/*.driver.ts` - Database-specific connection testing
- **Module**: `connections.module.ts` - NestJS dependency injection container

#### Database
- **Schema**: `schema.prisma` - Prisma model definition
- **Migrations**: Auto-generated migration files
- **Seed**: RBAC permissions seeded via `prisma/seed.ts`

### Access per Connection

A connection has an owner and is private when it is made. The owner shares it with a person, a group or everyone at level `use`; there is no `edit` level. Administrators are owners of every connection. The role permission (`connections:read`, `connections:write` and so on) is needed as well. Rules: [ACCESS-CONTROL section 6](ACCESS-CONTROL.md#6-connections-catalog-discovery-and-data-imports).

- **`use`:** read it, list its databases, schemas, tables and columns, search it in the catalog and build semantic models on it. Only its name, type, database, description and capabilities are shown.
- **Owner:** also change, delete, test and share it, and see all its fields but the password.
- **No access:** 404, as an unknown id. A level too low is 403 `ACCESS_LEVEL_REQUIRED`.
- **New connections and settings:** only administrators create a connection, test unsaved settings or change settings, and Contributors while `access.contributorsCreateConnections` is on (else 403 `CONNECTION_CREATION_RESTRICTED`; [who](ACCESS-CONTROL.md#who-may-create-connections-and-change-settings)).
- **Connections of data imports:** their host, account, options and test message are shown to administrators only, and only administrators change their settings.

Access is read from PostgreSQL on each request, so a change applies at once on every API server. This is not row-level security: whoever may use a connection reaches what its login can read.

---

## Database Schema

### DataConnection Model (Prisma)

Located in `apps/api/prisma/schema.prisma`:

```prisma
enum DatabaseType {
  postgresql
  mysql
  sqlserver
  databricks
  snowflake
  s3
  azure_blob
}

model DataConnection {
  id                  String       @id @default(uuid()) @db.Uuid
  name                String
  description         String?
  dbType              DatabaseType @map("db_type")
  host                String
  port                Int
  databaseName        String?      @map("database_name")
  username            String?
  encryptedCredential String?      @map("encrypted_credential")
  useSsl              Boolean      @default(false) @map("use_ssl")
  options             Json?        // JSONB for type-specific config
  createdByUserId     String?      @map("created_by_user_id") @db.Uuid
  lastTestedAt        DateTime?    @map("last_tested_at") @db.Timestamptz
  lastTestResult      Boolean?     @map("last_test_result")
  lastTestMessage     String?      @map("last_test_message")
  createdAt           DateTime     @default(now()) @map("created_at") @db.Timestamptz
  updatedAt           DateTime     @updatedAt @map("updated_at") @db.Timestamptz

  // Relations
  createdByUser User? @relation("UserDataConnections", fields: [createdByUserId], references: [id], onDelete: SetNull)
  // ...plus back-relations: semantic models, their runs and sources, data imports, benchmark suite installs

  @@index([createdByUserId])
  @@index([dbType])
  @@map("data_connections")
}
```

### Field Definitions

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | UUID | Yes | Primary key |
| `name` | String | Yes | User-defined name (max 100 chars) |
| `description` | String | No | Optional description (max 500 chars) |
| `dbType` | Enum | Yes | Database type (postgresql, mysql, sqlserver, databricks, snowflake, s3, azure_blob) |
| `host` | String | Yes | Hostname or IP address (max 255 chars) |
| `port` | Integer | Yes | Port number (1-65535) |
| `databaseName` | String | No | Database/catalog name (max 255 chars). Optional, and a default, not a limit (see "Schema discovery without a database") |
| `username` | String | No | Authentication username (max 255 chars) |
| `encryptedCredential` | String | No | AES-256-GCM encrypted password/token |
| `useSsl` | Boolean | Yes | Enable SSL/TLS (default: false) |
| `options` | JSONB | No | Type-specific configuration (see below) |
| `createdByUserId` | UUID | No | Foreign key to users.id (nullable, for audit tracking only) |
| `ownerUserId` | UUID | No | Owner of the connection, a foreign key to users.id (null when unknown or deleted: administrators manage it) |
| `lastTestedAt` | Timestamp | No | Last test execution time |
| `lastTestResult` | Boolean | No | Last test success/failure |
| `lastTestMessage` | String | No | Last test result message |
| `createdAt` | Timestamp | Yes | Record creation time |
| `updatedAt` | Timestamp | Yes | Last update time |

### Options Field (JSONB)

The `options` field stores database-specific configuration:

#### Databricks
```json
{
  "httpPath": "/sql/1.0/warehouses/abc123"
}
```

#### Snowflake
```json
{
  "account": "xy12345.us-east-1",
  "warehouse": "COMPUTE_WH",
  "role": "ANALYST",
  "schema": "PUBLIC"
}
```

#### SQL Server
```json
{
  "instanceName": "SQLEXPRESS",
  "encrypt": true,
  "trustServerCertificate": false
}
```

#### PostgreSQL / MySQL
```json
{
  "schema": "public"
}
```

### Indexes

- `createdByUserId` - Fast lookup for audit queries (who created which connections)
- `dbType` - Filtering by database type

---

## API Endpoints

All endpoints require authentication. Base path: `/api/connections`

### 1. List Connections

```http
GET /api/connections
```

**Query Parameters:**
- `page` (number, default: 1) - Page number
- `pageSize` (number, default: 20, max 100) - Items per page
- `search` (string, optional) - Search in name/description
- `dbType` (enum, optional) - Filter by database type
- `sortBy` (enum, default: 'createdAt') - Sort field (name, dbType, createdAt, lastTestedAt)
- `sortOrder` (enum, default: 'desc') - Sort direction (asc, desc)

**Permission:** `connections:read`. Only the connections you have access to are listed; with `use`, [fewer fields](#access-per-connection) than below.

**Response (200):**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "name": "Production PostgreSQL",
        "description": "Main application database",
        "dbType": "postgresql",
        "host": "db.example.com",
        "port": 5432,
        "databaseName": "app_prod",
        "username": "app_user",
        "hasCredential": true,
        "useSsl": true,
        "options": { "schema": "public" },
        "lastTestedAt": "2024-01-15T10:30:00Z",
        "lastTestResult": true,
        "lastTestMessage": "Connection successful",
        "createdAt": "2024-01-01T00:00:00Z",
        "updatedAt": "2024-01-15T10:30:00Z",
        "createdByUserId": "user-uuid"
      }
    ],
    "total": 25,
    "page": 1,
    "pageSize": 20,
    "totalPages": 2
  }
}
```

**Note:** Passwords are never returned. The `hasCredential` boolean indicates if a password is stored.

**Capabilities.** Every connection returned by the list and get endpoints also carries `capabilities`, taken from the driver registry:

```json
"capabilities": { "discovery": true }
```

`discovery` says whether the driver can list databases, schemas, tables and columns: `true` for `postgresql`, `snowflake`, `s3` and `azure_blob`; `false` for `mysql`, `sqlserver` and `databricks`, whose discovery routes answer 400 (`databricks` has a driver that is [switched off](#databricks-discovery-switched-off)). The New semantic model wizard lists every connection and opens only those that can be discovered.

---

### 2. Get Connection by ID

```http
GET /api/connections/:id
```

**Parameters:**
- `id` (UUID, path) - Connection ID

**Permission:** `connections:read` and level `use`

**Response (200):** Single connection object (same structure as list items)

**Response (404):** Connection not found, or you have no access to it

---

### 3. Create Connection

```http
POST /api/connections
```

**Permission:** `connections:write`; administrators, and Contributors while `access.contributorsCreateConnections` is on (else 403 `CONNECTION_CREATION_RESTRICTED`). The caller is the owner.

**Request Body:**
```json
{
  "name": "Development MySQL",
  "description": "Local development database",
  "dbType": "mysql",
  "host": "localhost",
  "port": 3306,
  "databaseName": "dev_db",
  "username": "root",
  "password": "secret123",
  "useSsl": false,
  "options": {
    "schema": "app"
  }
}
```

**Validation Rules:**
- `name`: Required, 1-100 characters
- `description`: Optional, max 500 characters
- `dbType`: Required, one of: postgresql, mysql, sqlserver, databricks, snowflake, s3, azure_blob
- `host`: Required, 1-255 characters
- `port`: Required, integer 1-65535
- `databaseName`: Optional, max 255 characters
- `username`: Optional, max 255 characters
- `password`: Optional, max 5000 characters (encrypted before storage)
- `useSsl`: Boolean, default false
- `options`: Optional, record of key-value pairs

**Response (201):** Created connection object

**Response (400):** Validation error

**Audit Event:** `connections:create` logged with connection name and dbType

---

### 4. Update Connection

```http
PATCH /api/connections/:id
```

**Permission:** `connections:write` and level `owner`. Who may change what: [Changing settings](#changing-settings).

**Request Body:** Partial update (all fields optional)
```json
{
  "name": "Updated Name",
  "port": 5433,
  "password": "new-password"
}
```

**Clearing a field:** send `null` (or a blank string) for `databaseName`, `description` or `username` to remove the stored value. An omitted field is left unchanged. On create, a blank string is stored as no value. The edit dialog sends `null` for a field the user empties.

```json
{ "databaseName": null }
```

#### Changing settings

Every field but `name` and `description` is a setting. A setting sent with its stored value is no change.

Two rules, in this order. Nothing is changed when one refuses.

1. **Who.** An administrator, and the owner while `access.contributorsCreateConnections` is on and they may [create connections](ACCESS-CONTROL.md#who-may-create-connections-and-change-settings). The settings of a connection that a data import made are for administrators only, with the switch on too. Else 403 `CONNECTION_CREATION_RESTRICTED`. The owner always changes the name and the description.
2. **With which password.** Whoever is no administrator and changes `dbType`, `host`, `port`, `useSsl` or `options` while a password is stored sends `password` again: else 400 `CONNECTION_PASSWORD_REQUIRED`. An empty string clears the stored password.

Both are checked and the row is written under one row lock, so they hold with several API servers. The switch is read from PostgreSQL in that same transaction, after the lock. When it cannot be read, the request fails and nothing is changed (`connections/connection-settings.ts`, `connection-creation.guard.ts`).

The query history of a connection is not one of its settings: its owner [switches it](#query-history-1349) with this switch on or off.

**Password Handling:**
- `password` not provided: Existing credential preserved
- `password: ""` (empty string): Credential removed
- `password: "newvalue"`: Credential updated

**Response (200):** Updated connection object

**Response (404):** Connection not found

**Audit Event:** `connections:update` logged

---

### 5. Delete Connection

```http
DELETE /api/connections/:id
```

**Permission:** `connections:delete` and level `owner`

**Response (204):** No content (success)

**Response (404):** Connection not found

**Response (409) `CONNECTION_IN_USE`:** a semantic model uses the connection (one of its sources is on it, or it has a run on it, or a live run of it names the connection in its `selection`), or a generation run without a model is still live (`pending`, `planning` or `executing`) and names it anywhere in its `selection`. Nothing is deleted; `details` names the models and counts those live runs:

```json
{
  "code": "CONNECTION_IN_USE",
  "message": "...",
  "details": { "semanticModels": [{ "id": "uuid", "name": "Sales" }], "hidden": 0, "activeRuns": 0 }
}
```

`semanticModels` names the models you have access to; `hidden` counts the others.

Delete those semantic models first, or wait for the live run to end (or cancel it). The web app lists the models in a "Connection not deleted" dialog. Ended runs left over without a model (deleting a model keeps its runs) are deleted with the connection, in the same transaction. The database enforces the same rule: the foreign keys from `semantic_models` and `semantic_model_runs` to `data_connections` are `ON DELETE RESTRICT`.

**Audit Event:** `connections:delete` logged

---

### 6. Test New Connection

```http
POST /api/connections/test
```

**Permission:** `connections:test`; administrators, and Contributors while `access.contributorsCreateConnections` is on (else 403 `CONNECTION_CREATION_RESTRICTED`)

**Request Body:** Same as create, but not saved
```json
{
  "dbType": "postgresql",
  "host": "test.example.com",
  "port": 5432,
  "username": "testuser",
  "password": "testpass",
  "useSsl": true
}
```

**Response (201):**
```json
{
  "data": {
    "success": true,
    "message": "Connection successful",
    "latencyMs": 145
  }
}
```

A successful PostgreSQL test (this route and `POST /api/connections/:id/test`) also returns `database`, the database it opened, and names it in `message` when the connection has none set.

**Note:** This endpoint does NOT save the connection. Use it to validate credentials before creating.

---

### 7. Test Existing Connection

```http
POST /api/connections/:id/test
```

**Permission:** `connections:test` and level `owner`

**Response (201):** Same test result format as above

**Side Effects:**
- Updates `lastTestedAt`, `lastTestResult`, `lastTestMessage` fields
- Creates audit event `connections:test`

**Response (404):** Connection not found

---

## Security

### Encryption at Rest

Passwords and access tokens are encrypted using **AES-256-GCM** before storage.

#### Encryption Implementation

File: `apps/api/src/common/utils/encryption.util.ts`

```typescript
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // 96 bits for GCM
const AUTH_TAG_LENGTH = 16; // 128 bits

export function encrypt(plaintext: string, key: Buffer): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);

  const authTag = cipher.getAuthTag();

  // Format: base64(iv):base64(authTag):base64(ciphertext)
  return `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decrypt(encrypted: string, key: Buffer): string {
  const [ivB64, authTagB64, ciphertextB64] = encrypted.split(':');
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');

  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);

  return decrypted.toString('utf8');
}
```

**Security Features:**
- **AES-256-GCM**: Authenticated encryption prevents tampering
- **Random IV**: Each encryption produces different ciphertext (prevents pattern analysis)
- **Auth Tag**: Detects any modification to ciphertext
- **Key Validation**: Enforces 32-byte (256-bit) key length

#### Key Management

The encryption key is stored in the `ENCRYPTION_KEY` environment variable:

```typescript
export function getEncryptionKey(): Buffer {
  const keyStr = process.env.ENCRYPTION_KEY;
  if (!keyStr) {
    throw new Error('ENCRYPTION_KEY environment variable is not set');
  }

  // Accept base64-encoded or raw UTF-8 32-byte key
  const base64Decoded = Buffer.from(keyStr, 'base64');
  if (base64Decoded.length === 32) return base64Decoded;

  const rawKey = Buffer.from(keyStr, 'utf8');
  if (rawKey.length === 32) return rawKey;

  throw new Error('ENCRYPTION_KEY must be exactly 32 bytes');
}
```

**Key Requirements:**
- Exactly 32 bytes (256 bits)
- Can be base64-encoded or raw UTF-8
- **MUST** be set in production

**Example Key Generation:**
```bash
# Generate random 32-byte key (base64-encoded)
openssl rand -base64 32
```

### API Response Security

Passwords are **never** returned in API responses:

```typescript
private mapConnection(connection: any) {
  return {
    id: connection.id,
    name: connection.name,
    // ... other fields ...
    hasCredential: connection.encryptedCredential !== null, // ← Boolean flag only
    // encryptedCredential field is NOT included
    // password field is NOT included
  };
}
```

Frontend receives `hasCredential: true/false` to show UI indicators without exposing secrets.

Which of the other fields a caller receives depends on their access: `connection-view.ts` lists them ([Access per Connection](#access-per-connection)).

### Transport Security

- All API traffic over HTTPS (enforced by Nginx)
- Credentials never logged
- Connection test timeouts prevent DoS (10s default)

### Read-only by construction (agent SQL)

The Data Agent and the semantic model agent send SQL written by an LLM. The LLM reads user questions and, with web search on, web content, so its SQL is untrusted. Every driver that runs agent SQL (`executeReadOnlyQuery`) enforces read-only access in two layers.

**Layer 1: the shared validator.** `validateReadOnly` in `apps/api/src/connections/drivers/read-only-sql.ts` runs before a connection is opened. It tokenizes the SQL (string literals, quoted identifiers, dollar-quoted strings, line and block comments) and accepts a statement only when:

- it is exactly one statement (a trailing `;` is ignored; `;` inside literals and comments does not count);
- it starts with `SELECT` or `WITH` (optionally inside parentheses), or with a read-only discovery statement where the dialect supports it: `EXPLAIN`/`SHOW` on PostgreSQL; `EXPLAIN`/`SHOW`/`DESCRIBE` on Snowflake; `FROM`-first, `DESCRIBE`, `SHOW`, `SUMMARIZE` on DuckDB;
- no write keyword appears outside literals and comments (`INSERT`, `UPDATE`, `DELETE`, `MERGE`, `UPSERT`, `REPLACE`, `DROP`, `CREATE`, `ALTER`, `TRUNCATE`, `RENAME`, `UNDROP`, `GRANT`, `REVOKE`, `COPY`, `CALL`, `EXEC`, `EXECUTE`, `PUT`, `UNLOAD`, `INSTALL`, `ATTACH`, `DETACH`, `PRAGMA`, `VACUUM`, `REINDEX`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`, `INTO`). A word followed by `(` is a function call (`REPLACE(name, 'a', 'b')` is allowed) and a word after `.` is a qualified column (`t.update` is allowed). `'DELETE'` in a literal and `updated_at` as a column are allowed;
- it has no locking read (`FOR UPDATE`, `FOR SHARE`, `FOR NO KEY UPDATE`, `FOR KEY SHARE`) and calls none of a short list of functions with side effects outside the data (`pg_terminate_backend`, `pg_read_file`, `lo_import`, `dblink`, `set_config`, every Snowflake `SYSTEM$` function, `LOAD_FILE`, `SLEEP`, `BENCHMARK`, and similar);
- a `WITH` statement's main statement is a `SELECT` (data-modifying CTEs are rejected).

Lexical rules that differ between engines (backslash escapes in strings, `#` and `//` comments, dollar quoting, `[bracket]` and backtick identifiers) are fixed by the driver's dialect where they are certain. Where they are not (for example backslash escapes on PostgreSQL depend on `standard_conforming_strings`), the statement is checked under every interpretation and must pass all of them. A nested block comment opener and MySQL executable comments (`/*! ... */`) are always rejected.

Known false rejections: a bare column named like a write keyword (`update`, `into`) must be quoted or qualified; DuckDB `UNPIVOT ... INTO NAME` and PostgreSQL recursive CTEs with `SEARCH`/`CYCLE` clauses are rejected.

**Errors.** A rejected statement throws `ReadOnlyViolationError` with the message `read-only: statement type not allowed (<reason>)`, where the reason is a keyword or a category (`multiple statements`, `locking read`, `nested comment`). The message never contains the SQL. `DiscoveryService.executeQuery` logs the reason at warn level, without the SQL.

**Layer 2: the engine, per driver.**

| Driver | Engine layer | Statement timeout |
|---|---|---|
| PostgreSQL | The session sets `default_transaction_read_only = on`, and each query also runs in `BEGIN TRANSACTION READ ONLY`; the statement is sent over the extended query protocol (as a `DECLARE ... CURSOR FOR <sql>`), which accepts one statement only | `SET statement_timeout = 30000` (30 s), set when the session opens, or the caller's `statementTimeoutMs` (1 s to 1 h). The client gives up 5 seconds later |
| Snowflake | No read-only session or transaction mode exists. The statement is sent with `MULTI_STATEMENT_COUNT = 1`, so Snowflake refuses a second statement. The connection's role is the boundary: use a read-only role | `ALTER SESSION SET STATEMENT_TIMEOUT_IN_SECONDS = 30`, or the caller's `statementTimeoutMs` rounded up to seconds (1 s to 1 h) |
| S3 / Azure Blob (DuckDB) | In-memory session (no database file to open read-only). Before agent SQL runs: `disabled_filesystems = 'LocalFileSystem'` (no server files can be read or written), extension auto-install and auto-load off, `lock_configuration = true` (no statement can undo it). The lock is applied once when the session opens and lasts for the session's life, so a pooled session stays locked. A second statement is refused by the validator | 120 s (`LAKE_STATEMENT_TIMEOUT_MS`), or the caller's `statementTimeoutMs`. DuckDB has no statement timeout setting, so the session's process is killed at the limit ("DuckDB time limit" below). The row cap bounds what is read |
| MySQL, SQL Server | No agent SQL path: these drivers implement only the connection test, and schema discovery (`getDiscoveryDriver`) refuses them. When discovery is added, the driver must call `validateReadOnly` and add: MySQL `START TRANSACTION READ ONLY` and `max_execution_time`; SQL Server no session-level read-only mode (use a read-only login, `db_datareader`), a request timeout | n/a |
| Databricks ([switched off](#databricks-discovery-switched-off): no agent SQL path while it is) | No read-only session or transaction mode exists. One statement per call. The validator also refuses [a list of functions, file reads and ambiguous text](#databricks-discovery-switched-off). The grants of the token's owner or service principal are the boundary | `SET STATEMENT_TIMEOUT = 30`, or the caller's `statementTimeoutMs` rounded up to seconds (1 s to 1 h) |

**When a request runs out of time (#828).** At the end of the 50 s of a request ([ARCHITECTURE.md](../ARCHITECTURE.md#request-flow)) the driver stops the statement that is running:

| Driver | What stops the statement |
|---|---|
| PostgreSQL | A cancel request on a connection of its own; the session is closed |
| Snowflake | `statement.cancel()`; the connection is closed |
| S3 / Azure Blob (DuckDB) | The process of the session is killed ("DuckDB time limit" below) |
| SQL Server (connection test only) | `request.cancel()`. The connection and the statement also have 10 s each |
| Databricks | `operation.cancel()`, once the server has given the handle of the statement; a session that opens too late sends none |
| MySQL (connection test only) | Not cancelled: that takes `KILL QUERY` from a second login. The statement carries `MAX_EXECUTION_TIME(10000)`, so the server stops it after 10 s (MariaDB ignores the hint), and the connection is closed |

The validator runs before every pooled execution and every dry run as well: `DiscoveryService` calls it before it takes a session from the pool, and each session method calls it again before sending the statement.

`apps/api/src/connections/drivers/__tests__/read-only-drivers.spec.ts` checks that every driver returned by `getDiscoveryDriver` rejects a write before connecting, and that MySQL, SQL Server and Databricks have no agent SQL path.

**Use a read-only role.** The validator and the engine layers are defense in depth, not a replacement for warehouse privileges. Connect with a role or user that can only read the data the agent needs:

- PostgreSQL: a role with `CONNECT`, `USAGE` on the schemas and `SELECT` on the tables (for example a member of `pg_read_all_data` on PostgreSQL 14+), never a superuser (superusers can call server file and admin functions).
- Snowflake: a role with `USAGE` on the warehouse, database and schemas and `SELECT` on the tables and views; no `OWNERSHIP`, no write privileges, not `ACCOUNTADMIN`/`SYSADMIN`.
- S3 / Azure Blob: credentials with read and list permissions on the bucket or container only (for example `s3:GetObject` and `s3:ListBucket`; an Azure SAS with read and list).
- MySQL, SQL Server, Databricks: a login with `SELECT` only (`db_datareader` on SQL Server).

Why: Snowflake and Databricks offer no read-only session mode, and functions with side effects outside the data (cancelling other sessions, reading server files) are not all on the validator's list. Only the role makes them impossible.

### Agent queries: dry run, row cap and connection pool (DA2.11)

Every driver with an agent SQL path (`getDiscoveryDriver`: PostgreSQL, Snowflake, S3, Azure Blob) implements, besides `executeReadOnlyQuery`:

- `validateQuery(params, sql): Promise<{ ok: true; skipped?: boolean } | { ok: false; error: string }>`: a **dry run**. The warehouse parses, binds and plans the statement without running it. `error` is the warehouse's message (a bad column, a syntax error). A statement that is not read-only throws `ReadOnlyViolationError` before any connection is opened.
- `openSession(params, options?): Promise<WarehouseSession>`: a reusable session (`query(sql, maxRows, options?)`, `validate(sql)`, `isAlive()`, `close()`), set up read-only where the engine allows it and with its statement timeout.
- `executeReadOnlyQuery(params, sql, maxRows?, options?)` opens a session with those options, runs one statement and closes it. Only the relationship proof and its key reads pass options, `statementTimeoutMs` of 60 s ([SEMANTIC-MODELS.md](SEMANTIC-MODELS.md#proof-statements-and-time-limit-759)); every other caller has the driver's default.
- `query` and `executeReadOnlyQuery` take `timeoutMs` (#847): less time for this one statement than its session gives, never more. Deep research passes the time its run has left. PostgreSQL sets it with `SET LOCAL statement_timeout` in the statement's transaction, Snowflake as the statement's own `STATEMENT_TIMEOUT_IN_SECONDS` (whole seconds, at least 1), S3 and Azure Blob end the process of the session. A dry run keeps the limit of its session. No driver takes an abort signal: the caller stops waiting, and the statement ends on its limit.
- `executeReadOnlyQuery` returns `{ columns, rows, rowCount, truncated }`. `rowCount` is the number of rows returned (at most `maxRows`); `truncated` is true when more rows existed.

| Driver | Dry run | Row cap at the warehouse |
|---|---|---|
| PostgreSQL | `EXPLAIN <sql>` (no `ANALYZE`: planned, never run) | The statement is declared as a server-side cursor (`DECLARE ... NO SCROLL CURSOR FOR <sql>`) and only `FETCH FORWARD maxRows + 1` rows are read. `EXPLAIN` and `SHOW` statements cannot be a cursor; they run directly (their output is small) |
| Snowflake | `EXPLAIN USING TEXT <sql>` (compiles the statement, uses no warehouse), with `MULTI_STATEMENT_COUNT = 1` | The result is consumed as a stream (`streamResult: true`) and only rows `0..maxRows` are read (`streamRows({ start: 0, end: maxRows })`) |
| S3 / Azure Blob (DuckDB) | `EXPLAIN <sql>` after the referenced views are registered | The result stream is read row by row and reading stops after `maxRows + 1` rows |

The statement is never rewritten for the cap, so a query's own `ORDER BY` and `LIMIT` keep their meaning. Statements that cannot be dry-run (`EXPLAIN`, `SHOW`, `DESCRIBE`; `EXPLAIN SHOW` is invalid) return `{ ok: true, skipped: true }`. MySQL, SQL Server and Databricks have no agent SQL path (see above), so they have no dry run either; when one is added it uses `EXPLAIN` (MySQL, Databricks), `sp_describe_first_result_set` or `SET SHOWPLAN_XML ON` (SQL Server), or the fallback `SELECT * FROM (<sql>) AS q WHERE 1 = 0`.

**Connection pool.** `WarehouseConnectionPool` (`apps/api/src/connections/pool/`) keeps sessions open between agent queries. `DiscoveryService.executeQuery` and `DiscoveryService.validateQuery` run on pooled sessions, and so does table profiling, in a lane of its own (below), and schema discovery and the catalog search, in the [`catalog` lane](#catalog-sessions); relationship proofs still open and close their own connection.

- Key: connection id plus a SHA-256 hash of the database type and the resolved parameters, database included. A changed credential gives a new key.
- At most `WAREHOUSE_POOL_MAX_PER_KEY` sessions per key (default 4); a query waits up to `WAREHOUSE_POOL_ACQUIRE_TIMEOUT_MS` (default 60 s) for a free one.
- An idle session is closed after `WAREHOUSE_POOL_IDLE_MS` (default 5 minutes).
- Before reuse, a session idle longer than `WAREHOUSE_POOL_VALIDATE_AFTER_MS` (default 10 s), or whose last statement failed, is pinged (`SELECT 1`; Snowflake `isValidAsync`) and replaced when dead. A PostgreSQL session also marks itself dead on the client's `error` and `end` events.
- Updating or deleting a connection evicts its sessions (`ConnectionsService`); sessions in use are closed when released. Module shutdown closes everything.
- Data lake sessions keep the DuckDB instance (cloud extension loaded, credentials set, locked down) and the views they registered; a view is re-created only when its URI changes.
- Pooled sessions hold decrypted credentials in memory only, as a live connection always did. Credentials and SQL are never logged; pool logs carry the connection id and counts.

**Lanes** (#756). A caller may name a lane (`PoolTarget.lane`): sessions of its own on the same connection, with their own maximum, idle time, wait and session options. Lane name and session options are part of the key, so work in a lane never takes a session of the Data Agent, and the reverse. Eviction and shutdown close lane sessions too. Without a lane, nothing changes.

The one lane is `profile`: the statistics, sample values and unique key counts that semantic model generation reads (`profileColumnStats`, `getTopValuesOfColumns`, `getTopColumnValues`, `countUniqueColumns`).

| | Agent SQL (no lane) | `profile` |
|---|---|---|
| Sessions per connection and database | `WAREHOUSE_POOL_MAX_PER_KEY` (4) | `SEMANTIC_MODEL_CONCURRENCY` (5): the tables one run profiles at a time |
| Idle session closed after | `WAREHOUSE_POOL_IDLE_MS` (5 min) | 60 s, or `WAREHOUSE_POOL_IDLE_MS` when shorter |
| Wait for a free session | `WAREHOUSE_POOL_ACQUIRE_TIMEOUT_MS` (60 s) | 30 min, so that a second run on the connection waits for the first and loses no evidence |
| Time limit of a statement | The driver's default | 60 s on PostgreSQL and Snowflake; the driver's 120 s on a data lake |

So a connection can have up to 9 pooled sessions per database with the defaults while a model is generated.

Settings are environment variables (see `infra/compose/.env.example`), read when the API starts.

### Optional driver capabilities for a dataset query (#669)

Added for the test of a dataset query ([SEMANTIC-MODELS.md](SEMANTIC-MODELS.md#testing-a-dataset-query-669)). All are in `apps/api/src/connections/drivers/driver.interface.ts`. A caller treats an absent one as "cannot tell", never as a pass.

| Capability | What it does | PostgreSQL | Snowflake | S3 / Azure Blob |
|---|---|---|---|---|
| `openSession(params, { statementTimeoutMs })` | Time limit of each statement of the session. Absent: the default above | Server and client limit | Session parameter | The session has a process of its own, which is killed |
| `WarehouseSession.describe(sql)` | `[{ name, dataType, fromTable? }]` from the result metadata. The caller passes a statement that returns no row. Validated read-only first | `format_type` names without modifiers; `fromTable` for a plain column of one table | Statement metadata, `unknown` if none | `DESCRIBE` |
| `WarehouseSession.readOnlySession` | True when the engine itself refuses a write in the session | True | Absent | Absent |
| `DiscoveryDriver.canWriteTables(params, database, tables)` | Whether the login may insert, update, delete or truncate any of the tables (catalog query, table-level privileges) | Yes | Absent | Absent |

`DiscoveryService.openReadOnlySession(connectionId, database, options)` opens a session of its own, outside the pool; the caller closes it. `DiscoveryService.canWriteTables` returns null when the driver cannot answer.

**DuckDB time limit** ([#686](https://github.com/marinoscar/knecta/issues/686)). DuckDB has no statement timeout, and inside the API process nothing stops a running statement. So every session of a file connection runs DuckDB in a process of its own (`duckdb-process.ts`, `duckdb-child.js`), pooled ones and the reads of columns, sample rows, statistics and value overlap included, and so do the sessions that join rows of several connections: a query over several connections, the combine step of the Data Agent, the comparison of a relationship proof across sources and the reference SQL of a benchmark. When the limit fires, the call rejects with `statement timeout`, the process is killed (SIGKILL) and its threads and memory are free within milliseconds. The session takes no further statement and `isAlive()` is false.

Measured on `duckdb` 1.4.4 and Node 22, 4 cores, with a statement that runs for about 13 seconds, stopped after 1 second:

| Way to stop it | Processor use after the stop |
|---|---|
| `Database.interrupt()`, `Database.close()` | About 12 s: until the statement's natural end. `Connection.interrupt` does not exist |
| Worker thread, `worker.terminate()` | About 12 s: the statement runs on native threads that the worker does not own |
| Child process, SIGKILL | Gone in 7 ms (median of 10, at most 9 ms) |

| Cost | In the API process | In its own process |
|---|---|---|
| Open an in-memory session | 9 ms | 67 ms |
| `SELECT 1` | 0.4 ms | 1.5 ms |
| Load 50,000 rows of 10 columns | 2.4 s | 2.6 s |
| Read 50,000 rows of 10 columns | 155 ms | 235 ms |
| Memory of an idle session | - | 80 MB resident, 14 MB of it written by the process |

- **Same behaviour.** Setup, lock-down and statements have one home, `DuckDBSession`; the process only runs what it is sent. Values arrive with their types, and an error with DuckDB's message and code. At most cap + 1 rows leave the process.
- **What it can read.** Statements and credentials travel over the IPC channel, never in an argument or a variable. The process gets a fixed list of variables (`CHILD_ENVIRONMENT`: home folder, locale, time zone, TLS roots, proxy, DuckDB's own S3 defaults), so no secret of the API. It has no output stream.
- **Life.** It ends when the session is closed, and by itself when the API process ends, however that ends. Rows DuckDB moved to disk are in a folder of the session and are removed with it. If it dies (a crash, or the system is out of memory), waiting calls fail as a lost connection (`connection closed`), and the API keeps running.
- **The limits.** File connections: 120 s (`LAKE_STATEMENT_TIMEOUT_MS`) unless the caller gives one, for all DuckDB does in one call (views, then `query`, `validate`, `describe` or `isAlive`). `validate` throws the timeout. The reads of columns, sample rows, column statistics and value overlap have 120 s per view and per statement. Rows held in memory: 60 s per statement, table loads included (`COMBINE_STATEMENT_TIMEOUT_MS`, `TABLE_STATEMENT_TIMEOUT_MS` in `duckdb-tables.ts`).
- **What has no limit.** Opening a session and listing the store.
- **How many.** No limit of its own bounds the number of processes. The callers do: request rate limits, the parallelism of the Doctor and of generation, and `WAREHOUSE_POOL_MAX_PER_KEY` for pooled sessions (`SEMANTIC_MODEL_CONCURRENCY` for those of the `profile` lane), which keep their process while idle. Each may use `DUCKDB_MEMORY_LIMIT`, inside the memory limit of the API container.

Not verified on a real engine: Snowflake's column types, time limit and error positions; DuckDB's `describe`.

---

## RBAC Permissions

Defined in `apps/api/src/common/constants/roles.constants.ts`:

```typescript
export const PERMISSIONS = {
  CONNECTIONS_READ: 'connections:read',
  CONNECTIONS_WRITE: 'connections:write',
  CONNECTIONS_DELETE: 'connections:delete',
  CONNECTIONS_TEST: 'connections:test',
} as const;
```

### Permission Matrix

| Role | connections:read | connections:write | connections:delete | connections:test |
|------|-----------------|-------------------|-------------------|------------------|
| **Admin** | ✅ | ✅ | ✅ | ✅ |
| **Contributor** | ✅ | ✅ | ✅ | ✅ |
| **Viewer** | ✅ | ❌ | ❌ | ❌ |

**Note:** Viewers can list and read connections shared with them (credentials are never returned) but not change, delete or test them (`apps/api/prisma/seed.ts`). A permission is not enough by itself: each route also needs [access to the connection](#access-per-connection).

### Controller Usage

Permissions are enforced via `@Auth` decorator:

```typescript
@Get()
@Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
@ApiOperation({ summary: 'List data connections' })
async list(
  @Query() query: ConnectionQueryDto,
  @CurrentUser('id') userId: string,
) {
  return this.connectionsService.list(query, userId);
}
```

The decorator:
1. Validates JWT token
2. Checks user has required permission(s)
3. Returns 401 if not authenticated
4. Returns 403 if missing permission
5. Injects `userId` from token claims

---

## Database Drivers

The driver pattern abstracts database-specific connection logic.

### Driver Interface

File: `apps/api/src/connections/drivers/driver.interface.ts`

```typescript
export interface ConnectionParams {
  host: string;
  port: number;
  databaseName?: string;
  username?: string;
  password?: string;
  useSsl: boolean;
  options?: Record<string, unknown>;
}

export interface ConnectionTestResult {
  success: boolean;
  message: string;
  latencyMs: number;
}

export interface DatabaseDriver {
  testConnection(params: ConnectionParams): Promise<ConnectionTestResult>;
}
```

### Driver Factory

File: `apps/api/src/connections/drivers/index.ts`

```typescript
export function getDriver(dbType: string): DatabaseDriver {
  switch (dbType) {
    case 'postgresql':
      return new PostgreSQLDriver();
    case 'mysql':
      return new MySQLDriver();
    case 'sqlserver':
      return new SQLServerDriver();
    case 'databricks':
      return new DatabricksDriver();
    case 'snowflake':
      return new SnowflakeDriver();
    case 's3':
      return new S3Driver();
    case 'azure_blob':
      return new AzureBlobDriver();
    default:
      throw new BadRequestException(`Unsupported database type: ${dbType}`);
  }
}
```

### Example Driver: PostgreSQL

File: `apps/api/src/connections/drivers/postgresql.driver.ts`

```typescript
import { Client } from 'pg';
import { DatabaseDriver, ConnectionParams, ConnectionTestResult } from './driver.interface';

export class PostgreSQLDriver implements DatabaseDriver {
  async testConnection(params: ConnectionParams): Promise<ConnectionTestResult> {
    const start = Date.now();
    const client = new Client({
      host: params.host,
      port: params.port,
      database: params.databaseName || undefined,
      user: params.username || undefined,
      password: params.password || undefined,
      ssl: params.useSsl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 10000, // 10s timeout
      query_timeout: 10000,
    });

    try {
      await client.connect();
      await client.query('SELECT 1'); // Validate connection works
      const latencyMs = Date.now() - start;
      return { success: true, message: 'Connection successful', latencyMs };
    } catch (error) {
      const latencyMs = Date.now() - start;
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, message, latencyMs };
    } finally {
      try {
        await client.end();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
```

### Driver Implementations

All drivers follow the same pattern:

1. **Create client** with connection parameters
2. **Set timeout** (10s default prevents hangs)
3. **Connect** and run simple query (`SELECT 1`)
4. **Return result** with success status, message, latency
5. **Clean up** connection in finally block

**Packages:**
- PostgreSQL: `pg`
- MySQL: `mysql2`
- SQL Server: `mssql`
- Databricks: `@databricks/sql`
- Snowflake: `snowflake-sdk`
- S3 / Azure Blob: DuckDB (`duckdb`)

### Names in the SQL a driver builds

A driver builds SQL itself for sample data, column statistics, value overlap and some listings. It never changes a name in it (#740): a name that lost a character could be the name of another table, whose rows would then be read (`sec-ret` read as `secret`).

- **One helper.** `quoteIdentifier` and `quoteAddress` in `apps/api/src/connections/drivers/query-helpers.ts` write the name in double quotes, with each `"` inside doubled. PostgreSQL, Snowflake and the data lake drivers (DuckDB) use it. Hyphens, spaces, dots, quotes, letter case and accents all reach the engine as they are. A new driver uses the helper too, or one with its engine's quote character.
- **Discovery SQL too.** `DiscoveryService.getDistinctColumnValues` (the value index), profiling, the relationship proofs and the key reads quote through the same helper (`quoteIdent` and `profileTableRef` in `apps/api/src/discovery/table-profile-sql.ts`). `quoteIdent` does not know the engine: the 63-byte limit is checked for the table of each statement, and for the columns of a key read and of `getDistinctColumnValues`, but not for the columns of a profile or a relationship proof.
- **One name per argument.** A caller passes the schema, the table and the column apart. `public.orders` passed as a table is the table with that dot in its name.
- **Refused, not read.** A name that would not reach the engine unchanged is an error that names the table (`Cannot read table "s1"."...": the name ... is empty`), before the driver connects: an empty name, one with a NUL character, one that is not valid Unicode text, and on PostgreSQL one longer than 63 bytes in UTF-8, which the server would cut without an error.
- **Where a name is a value** (`information_schema`, `pg_class`), it is a bound parameter and is not quoted.
- Databricks reads a text in double quotes as a value, so its driver quotes names in backticks (`quoteBacktickIdentifier`, `quoteBacktickAddress`).
- MySQL and SQL Server build no SQL with names: they have only the connection test.

`apps/api/test/driver-names.pg.integration.spec.ts` checks it on a real PostgreSQL, with decoy tables beside each odd name (`docs/TESTING.md`).

### Snowflake schema discovery

`SnowflakeDriver` (`apps/api/src/connections/drivers/snowflake.driver.ts`) lists what the connection's role can see.

| Step | Statement | Needs a running warehouse |
|---|---|---|
| Databases | `SHOW DATABASES` (the `SNOWFLAKE` database is left out) | No |
| Schemas | `SHOW SCHEMAS IN DATABASE "<db>"` (`INFORMATION_SCHEMA` is left out) | No |
| Tables and views | `SHOW TABLES IN SCHEMA "<db>"."<schema>"` and `SHOW VIEWS IN SCHEMA "<db>"."<schema>"`, on one connection | No |
| Columns | A query on `"<db>".INFORMATION_SCHEMA.COLUMNS`, then `SHOW PRIMARY KEYS` | Yes |
| Search and table counts | [How a search is run](#how-a-search-is-run) | No, but for counting a very large database |

- `SHOW` does not depend on the session's current database, because the schema name is fully qualified.
- The list holds every kind of table and view, including external tables and materialized views.
- Every statement quotes names exactly as given ([Names in the SQL a driver builds](#names-in-the-sql-a-driver-builds)).
- Row counts come from the `rows` column of `SHOW TABLES`. Views have none.

**Known limit.** Snowflake returns at most 10,000 rows per `SHOW` statement. A table listing of a schema with more than 10,000 tables, or more than 10,000 views, is in part, without a sign. The catalog search reports it (`too_many_matches`).

### Schema discovery without a database

`databaseName` is optional. With or without it, the database list holds the databases the login can read (PostgreSQL: those it has the `CONNECT` privilege on), and the caller picks one.

**The saved database is a default, not a limit.** Tables of every database the login can read can be browsed and used in a semantic model. To limit what a connection may read, limit its login in the warehouse: for example revoke `CONNECT` on a PostgreSQL database, or `USAGE` on a Snowflake one. A bucket or container set in the options of an S3 or Azure Blob connection is a limit: the connection lists that one only.

A semantic model keeps, per source, the database its tables were picked from. Everything that reads the source afterwards opens that database, not the saved one:

| Type | What decides the database | Saved database used for |
|---|---|---|
| PostgreSQL | A session of its own per database | The connection test, and a call that names no database |
| Snowflake | The session's current database, and three-part names in the SQL a driver builds | The same |
| S3, Azure Blob | The bucket or container in every file address and view | The same |

This holds for discovery, profiling, relationship proofs, metric dry runs, the value index, the Ontology Doctor and the queries of the Data Agent.

- **PostgreSQL** must open a session on some database. Without `databaseName`, the connection test and the database list connect to the login's default database; if that one does not exist or the login may not connect to it, they try `postgres` before failing. The test reports the database it used. Agent SQL never uses this fallback.
- **Listing tables (PostgreSQL)** is one query for the names, types and row estimates of a schema, whatever the number of tables. A partitioned table's estimate is the sum of its leaf partitions. A view, or a table that has never been analysed, has no estimate: `rowCountEstimate` is left out, never negative.

### Troubleshooting: the table step is empty for a Snowflake database

Step **Tables** of the new semantic model wizard says what is missing, under **browse**:

| Message (start) | Cause |
|---|---|
| No databases are visible | The connection's role can read no database |
| No schemas are visible, or There is nothing to choose in this schema | The role lacks `USAGE` on the schemas or `SELECT` on the tables and views, or there are none |

A database or schema that cannot be read says why and offers **Try again**.

Grant the connection's role read access. Replace the names in angle brackets. Run only the lines for the object types you use.

```sql
GRANT USAGE ON WAREHOUSE <warehouse> TO ROLE <read_only_role>;
GRANT USAGE ON DATABASE <database> TO ROLE <read_only_role>;
GRANT USAGE ON ALL SCHEMAS IN DATABASE <database> TO ROLE <read_only_role>;
GRANT USAGE ON FUTURE SCHEMAS IN DATABASE <database> TO ROLE <read_only_role>;

-- Existing objects
GRANT SELECT ON ALL TABLES IN DATABASE <database> TO ROLE <read_only_role>;
GRANT SELECT ON ALL VIEWS IN DATABASE <database> TO ROLE <read_only_role>;
GRANT SELECT ON ALL MATERIALIZED VIEWS IN DATABASE <database> TO ROLE <read_only_role>;
GRANT SELECT ON ALL EXTERNAL TABLES IN DATABASE <database> TO ROLE <read_only_role>;

-- Objects created later
GRANT SELECT ON FUTURE TABLES IN DATABASE <database> TO ROLE <read_only_role>;
GRANT SELECT ON FUTURE VIEWS IN DATABASE <database> TO ROLE <read_only_role>;
GRANT SELECT ON FUTURE MATERIALIZED VIEWS IN DATABASE <database> TO ROLE <read_only_role>;
GRANT SELECT ON FUTURE EXTERNAL TABLES IN DATABASE <database> TO ROLE <read_only_role>;
```

- The connection must use this role: set `role` in the connection's options, or make it the user's default role.
- If a schema has its own future grants for an object type, Snowflake ignores the database-level ones for that type in that schema. Repeat those grants with `IN SCHEMA <database>.<schema>`.

---

### Databricks discovery (switched off)

`DatabricksDriver` (`apps/api/src/connections/drivers/databricks.driver.ts`) has every method of a discovery driver, the catalog search and agent SQL included. **It is not offered and was never run on a real workspace.** `databricks` is in `NOT_OFFERED` (`apps/api/src/connections/drivers/index.ts`), so for Knecta a Databricks connection has a connection test only: `capabilities.discovery` is `false`, the discovery routes answer 400, and no statement of a model or an agent is sent to it.

What it does once offered:

- **Unity Catalog only.** A catalog is the database, a schema the schema. All catalogs are read from `system.information_schema`, one catalog from its own `information_schema`. `system`, `__databricks_internal`, `hive_metastore` and `spark_catalog` are never listed. A workspace or catalog outside Unity Catalog is `unity_catalog_required`.
- **Search and counts.** One statement with `ILIKE`, paged by name, over all catalogs or one; one grouped statement for the table counts.
- **A SQL warehouse must run** for every statement, `information_schema` included. One that cannot start or is stopping is `no_warehouse`.
- **Keys** are informational in Databricks: a primary key column carries `isKeyEnforced: false`, no unique constraint is reported, and foreign keys (same catalog only) are candidates to prove.

**Known limits:**

- No read-only session: the validator and the role's grants are the boundary. Grant `USE CATALOG`, `USE SCHEMA` and `SELECT` only.
- On top of its rules for every dialect, the validator (`read-only-sql.ts`) refuses:
  - calls, quoted or not, of `reflect`, `try_reflect`, `java_method`, `secret`, `try_secret`, `list_secrets`, `ai_*`, `try_ai_*`, `cloud_files_state`, `vector_search`, `http_request`, `remote_query`, `identifier` and `read_files`, `read_kafka`, `read_kinesis`, `read_pubsub`, `read_pulsar`, `read_statestore`, `read_state_metadata`;
  - files read by their path, such as ``csv.`/x` `` (also `avro`, `binaryFile`, `delta`, `excel`, `image`, `json`, `libsvm`, `orc`, `parquet`, `text`, `xml`), also after `LATERAL`, `STREAM` and `DESCRIBE`;
  - a non-ASCII space in code; a raw text (`r'...'`) in a statement that has a backslash before a quote; a `--` comment that ends in a backslash with text after it; a hint (`/*+ ... */`) that holds a text or a comment.
- Text between `$$` is read both as a literal and as code, and must pass both.
- The scan is a deny list. A user-defined function in Unity Catalog passes it, whatever it does, so the login's grants matter: grant no `EXECUTE` it does not need.
- The refused spellings are inferred from the Databricks grammar and are not verified on a workspace.
- A `DECIMAL` value is read as a JavaScript number and loses digits beyond about 15.
- Result columns with the same name collapse into one value.
- A key Databricks does not enforce is never proof that a column is unique.
- Catalogs the login cannot see, and those named above, are absent without a sign.
- A session that does not open in 15 seconds reads as `no_warehouse`, also when a stopped warehouse is only slow to start.

**To switch it on**, someone with a workspace verifies, with a login that has `SELECT` only:

- [ ] Every statement of the driver runs on the engine: each listing, the search with a second page, the counts, columns and keys, the sample, profile, proof and metric dry-run SQL (also over names with spaces or backticks), and the queries of the Data Agent. A model is generated end to end.
- [ ] A stopped SQL warehouse gives `no_warehouse`. Its error texts are not documented and are matched by pattern (`isWarehouseStopped`).
- [ ] A workspace or catalog without Unity Catalog gives `unity_catalog_required` (also matched by text).
- [ ] `EXPLAIN` of a statement that cannot be planned returns the error as the plan text (`Error occurred during query planning:`) and does not fail, or fails.
- [ ] A metric view is listed as a view.
- [ ] Discovery works with `oauth_m2m` as well as with a token.

Then, in one change:

- Take `databricks` out of `NOT_OFFERED`. It is the only switch: the web and dataset queries follow it.
- Update the tests that expect no Databricks discovery: the `databricks` case of `apps/api/src/ontologies/doctor/__tests__/query-datasets.adversarial.spec.ts` (and `NO_AGENT_SQL_DRIVERS` in `read-only-drivers.spec.ts`, if it still lists it).
- Update this section and the other documents that say it is off.

---

## Catalog

`/api/catalog` (`apps/api/src/catalog/`) lists and searches the tables of the connections the caller can use. One `connectionId` they cannot use answers 404 before anything is read, the memory cache included. Routes, shapes and codes: [API.md](../API.md#catalog). It reads through the discovery drivers and the listing functions of `semantic-models/catalog/catalog-listing.ts`. It reads catalog metadata only, never a data value, and writes nothing of a catalog to Knecta's database.

![The table step of the New semantic model wizard: search, results, databases, schemas and the selection](../ux/mocks/semantic-model-context-and-evidence/04-tables.png)
*The catalog as the New semantic model wizard shows it (design mock).*

**What a table listing or search gives**

| Type | Row estimate | Column count | Comment |
|---|---|---|---|
| PostgreSQL | Yes, where known | Yes: columns the login has a privilege on | Yes |
| Snowflake | Tables only | No | Tables. Views: in a schema listing, not in search results |
| S3, Azure Blob | No | No | No |

### How a search is run

PostgreSQL and Snowflake run the search and the counts on their own catalog (#1342), through two optional driver methods, `searchTables` and `countTables`. S3 and Azure Blob have neither: Knecta lists their databases schema by schema and filters the names.

`q` matches the name of a table, its schema or its database as "contains", ignoring case. A name the search is already limited to is not searched.

**PostgreSQL**

- One statement per database, whatever the number of schemas. It reads `pg_class` and `pg_namespace`, with the privilege rules of `information_schema.tables` written out. Joining that view back to `pg_class` took 1,252 ms over 20,000 tables; the statement as built takes 33 ms.
- `%`, `_` and `\` in `q` are escaped in the `ILIKE` pattern.
- Order: `lower(name)`, then name, then schema, in the C collation, the same on every server. The cursor is the last name and schema, so no page skips or repeats a table. The text is compared in the database's collation, so that letters outside ASCII match in either case.
- The statement also counts all matches.
- Table counts are one grouped statement with the same privilege rules.

**Snowflake**

The statements are written from Snowflake's documentation and checked only against the text the driver generates. **They are not verified on a Snowflake account:** their results, case rules and behaviour at 10,000 rows are not confirmed.

- `SHOW TABLES` and `SHOW TERSE VIEWS`, with `LIKE '%q%'`, `IN ACCOUNT` or `IN DATABASE "<db>"`, `LIMIT 10000`. They need no running warehouse. Views are read in the short form, which leaves out their SQL and their comment.
- `LIKE` compares the object's own name. So the databases and schemas whose name holds `q` are looked up first (`SHOW TERSE DATABASES`, `SHOW TERSE SCHEMAS`) and listed whole; more than 10 of them are found in one listing of everything.
- `SHOW` takes no bound value and no `ESCAPE`, so `\`, `'`, `%` and control characters in the pattern become `_` (any one character). The names are compared again in Knecta.
- All matches are read at once. There is no paging with `LIMIT ... FROM '<name>'`: a table name repeats across schemas, so a page could skip rows without a sign.
- A statement that gives 10,000 rows has left some out. The connection is then in `partial` with `too_many_matches`.
- Table counts: `SHOW TERSE TABLES` and `SHOW TERSE VIEWS IN DATABASE`. A database with 10,000 or more of either is counted in `"<db>".INFORMATION_SCHEMA.TABLES`, which needs a running warehouse; without one, `tableCount` is null with `no_warehouse`.

**Fallback.** When the engine refuses the first search statement of a database (for Snowflake, of the account), for any reason but a lost connection or the time limit, Knecta lists that connection schema by schema as before and logs a warning. The same holds for a refused count. A timeout or a lost connection is reported (`partial`, or `tableCount: null`), not retried this way. A statement that fails after the first leaves what was read, with the reason.

**Pages.** The route pages by number, the driver by cursor. Knecta reads 500 matches per statement, then twice as many each time (at most 4,000), until it has the page asked for; several databases and connections are merged by name. `sort=rows` is not an order the engine gives: up to 10,000 matches of a database are read and sorted, and more is `too_many_matches`.

### View definitions (#1347)

A generation run reads the queries of the views in the schemas of its tables, through the optional driver method `listViewDefinitions(params, database, schemas, limit)`, and `DiscoveryService.listViewDefinitions`, which answers `data: null` for a type without it. The text is parsed in memory: never stored, logged or audited. Only the number of definitions is logged. What the run makes of them: [SEMANTIC-CONTEXT-AND-EVIDENCE.md](SEMANTIC-CONTEXT-AND-EVIDENCE.md#55-the-run).

| Type | Read | Privilege |
|---|---|---|
| PostgreSQL | Views and materialized views from `pg_class`, with `pg_get_viewdef`, in a `READ ONLY` transaction with `search_path` set to `pg_catalog`, so that names keep their schema. Temporary views are left out | A definition is read only for a view the login may select from (`USAGE` on the schema, `SELECT` on the view). The others are counted as `permission_denied` |
| Snowflake | `"<db>".INFORMATION_SCHEMA.VIEWS`; needs a running warehouse (`no_warehouse` without one). **Not verified on a Snowflake account** | Snowflake leaves the definition out for a role that does not own the view; those are counted as `permission_denied` |
| S3, Azure Blob, Databricks, others | No method: `not_supported` | |

### Catalog sessions

Discovery calls (the catalog, the [schema discovery routes](../API.md#schema-discovery-table-listing) and everything else that lists a catalog) run on pooled sessions of the `catalog` lane, not on a new connection each. S3 and Azure Blob open their own, as before.

| Point | Value |
|---|---|
| Sessions | 4 per connection (PostgreSQL: per database), apart from those of the Data Agent and of profiling |
| Closed after | 60 s idle |
| Wait for a free session | 5 minutes |
| Statement time limit | 30 s |
| Lost session | Replaced once: the calls only read |
| Dropped login (PostgreSQL) | Checked before each reuse (`SELECT session_user`), and the session replaced. A session outlives its login: after a login is dropped and created again under the same name, the old session lists nothing, without an error. Changed grants need no new session: PostgreSQL applies them at once |

A PostgreSQL listing of the databases of a connection with no saved database uses a session on the login's default database, or `postgres`. Agent SQL never does.

**Which databases are read**

| Question | Databases |
|---|---|
| The tree route, and any route with a `database` | Every one the login can read. The saved one is marked `default` |
| Search with no `database`, Snowflake | Every one the login can read: one `SHOW` reaches the whole account |
| Search with no `database`, other types | The saved one, or every one when none is saved. A search over up to 20 connections must not read every database of each |
| `tableCountEstimate` | The saved one, or every one when none is saved |

A search says in `scope` which of these it did.

- A named database is matched in the listing: exactly, or else ignoring case. PostgreSQL, S3 and Azure Blob can hold two that differ only in letter case.
- The saved database, written as it is saved, is read without the listing. It works when the databases cannot be listed. Snowflake is the exception: its listing is always asked, to get the stored letter case.
- When the databases cannot be listed, the tree answers the saved one alone with `listing: { status: "saved_only", reason }`, or 503 when none is saved.
- A search over several connections for a named database is 404 `DATABASE_NOT_FOUND` only when every connection was listed and none has it.

A catalog listing holds one table per name. In a data lake, `orders.parquet` next to a folder `orders` is one `orders`. MySQL, SQL Server and Databricks ([switched off](#databricks-discovery-switched-off)) cannot list tables (422 `SOURCE_NOT_DISCOVERABLE`).

**Time limits**

| Request | Limit |
|---|---|
| Search and resolve | 15 s, the connections side by side |
| Tree, table counts of the schemas | 15 s for all schemas together |
| Tree, databases and schemas | 30 s |
| Columns | 30 s |
| One catalog statement in the warehouse (PostgreSQL, Snowflake) | 30 s |

A read that does not finish in time has the reason `timeout`. A read that fails has `no_warehouse` or `unity_catalog_required` when the driver says so (Databricks), else `permission_denied` when its message says so, else `discovery_failed`. The driver's text is not returned. In a search, a connection with a reason is listed in `partial` and the tables read of it are kept. In a tree, a schema that could not be counted has `tableCount: null` and the reason. The routes also keep the 50 s [request budget](../API.md#requests-that-take-too-long).

**Cache** (`CatalogListingCache`, `apps/api/src/connections/catalog-cache/`)

- Database, schema and table listings, search results and table counts are kept in memory for 5 minutes, per API process. Columns and failures are not kept.
- An entry is keyed by the connection, its `updatedAt` and what was asked: the database and schema, or the search (its text included, never logged). Updating or deleting a connection drops its entries. A connection test changes `updatedAt`, so older entries are no longer served.
- Bound: 200,000, counting each name held plus 10 per entry. The least recently used entries go first. An entry larger than the bound is not kept.
- Callers asking for the same thing share one read.
- A connection has at most 4 reads running, over all requests. Others wait in a queue.
- A running driver call cannot be cancelled. When a caller's time runs out, the read goes on and fills the cache for the next request. A queued read that nobody waits for is dropped.
- A read that has not ended after 60 s gives its slot back, and its result is ignored.
- `refresh=true` (tree and search) does not use an entry in memory, and answers `readAt`.
- `notBefore` (tree, search and resolve; the `readAt` of a refresh) does not use an entry whose read began before it, nor joins such a read while it runs. So a refresh on one server holds on every other one ([API.md](../API.md#after-a-refresh)). Without it, another server can answer from a listing up to 5 minutes old.
- `/api/catalog` reads through the cache, and so does the matching of context sections to table names (`semantic-models/context/schema-tables.service.ts`). Nothing else does.

**Known limits**

- S3 and Azure Blob table listings have no time limit of their own. After 60 s the slot is free, but the driver call may still be running.
- Tables added after a connection was read (for example by a data import or a benchmark data load) show after up to 5 minutes, or at once with `refresh=true` and then `notBefore`.
- The nginx access log leaves out query strings. The nginx error log, whose format is fixed, prints the full URL (search text included) when the API cannot be reached.
- The Snowflake limit of 10,000 rows per `SHOW` statement applies ([above](#how-a-search-is-run)).
- Snowflake search and counts are not verified on an account ([above](#how-a-search-is-run)).

---

## Query history (#1349)

A generation run can learn from what people queried on a connection: how tables are joined, filtered, grouped and calculated. What a run does with it: [SEMANTIC-CONTEXT-AND-EVIDENCE.md](SEMANTIC-CONTEXT-AND-EVIDENCE.md#51-sources). Routes: [API.md](../API.md#get-connectionsidquery-history) (`apps/api/src/connections/query-history/`). **Snowflake only. Off by default. Not verified on a Snowflake account.**

`GET /catalog/usage` counts the tables of those queries for the step Tables of the model wizard: the filter "Queried in 90 days" and the use on a row ([how](SEMANTIC-CONTEXT-AND-EVIDENCE.md#64-usage-and-documents-filters)).

### Switches

| Switch | Where | Default |
|---|---|---|
| `semanticModel.evidence.queryHistory.enabled` | System setting | off |
| The connection's `enabled` (with `days`, 7-365, and `excludeLogins`, at most 100) | `connection_query_history`; the edit dialog of a connection, or a card of the model wizard; for its owner ([access](ACCESS-CONTROL.md#6-connections-catalog-discovery-and-data-imports)) | off (no row) |

With the system setting off no data source is asked, no history is read and no connection can be switched on. A run reads both switches from the database before and after each connection, on whichever server it runs; a change during a read throws that read away ([details](SEMANTIC-CONTEXT-AND-EVIDENCE.md#51-sources)). A new connection has no history settings; they are in the edit dialog.

### Sources in Snowflake

| Source | Read | Window | Delay allowed for |
|---|---|---|---|
| `account` | View `SNOWFLAKE.ACCOUNT_USAGE.QUERY_HISTORY`, when the login may read it | 365 days | A read ends 2 hours before now |
| `recent` | Table function `INFORMATION_SCHEMA.QUERY_HISTORY` of the connection's saved database, else | 7 days | A read ends 60 seconds before now |

A statement that appears in the source only after the read has passed its end time is never read.

The function gives at most 10,000 rows per call, own and failed statements included. A run calls it again for older rows; the count on a card covers only the newest 10,000. It needs a saved database on the connection. A role sees other people's statements there only on warehouses it may monitor: a login that sees none counts as `needs_permission`.

The grant for the view, shown by Knecta and never run by it:

```sql
USE ROLE ACCOUNTADMIN;
GRANT DATABASE ROLE SNOWFLAKE.GOVERNANCE_VIEWER TO ROLE <role of the connection>;
```

### What is read

Only statements that succeeded, of query type `SELECT`, ending in the window. Left out:

- statements with the query tag `knecta`;
- statements of the login of the connection (`CURRENT_USER()` and the saved user name);
- statements of an excluded login, which is the Snowflake **user name**, without letter case;
- for a run, statements whose session database (`DATABASE_NAME`) is not a database of the run's tables. A statement that reads such a database from a session in another one is missed. The count on a card and the usage route do not filter by database.

A text over the length limit of the reader (50,000 characters) stays in Snowflake; it counts as `too_long`.

| Limit | Run | Card count | `GET /catalog/usage` |
|---|---|---|---|
| Statements | `maxStatements` (50,000), newest first | A count statement | 20,000 |
| Characters | 256,000,000 | | 100,000,000 |
| Time | 10 minutes per connection | 25 s | 28 s |
| Kept | Claims ([storage](SEMANTIC-CONTEXT-AND-EVIDENCE.md#54-storage)) | Memory 15 minutes | Memory 15 minutes |

Statements over the limit of a run are counted as left out and are **not read later**. Memory is per API process. An answer in it belongs to the stored version of the connection and its history settings, so a change of either counts at once on every server; a change in the data source, such as a permission taken back, within 15 minutes.

### Limits to know

- **Delay.** The account view is read up to 2 hours before now, so a statement just run is learned by a later run.
- **The excluded login is the Snowflake user name** (`USER_NAME`), not a display name or an email, unless the two are the same.
- **A usage answer can be up to 15 minutes old**, and so can the counts on a card: they are kept in the memory of the API process.

### The query tag

Only while the system setting is on, each new Snowflake session of Knecta is tagged `knecta` (`session-tag.ts`): `SHOW PARAMETERS LIKE 'QUERY_TAG' IN SESSION`, then `ALTER SESSION SET QUERY_TAG`. A tag already set stays. A failure, or no answer within 5 seconds, changes nothing. A change of the setting applies at once in the process that made it and within 30 seconds in another. Sessions opened before stay untagged; the connection's login is left out anyway.

### Not verified

All of it was written from the engine's documentation and tested against stubs:

- the columns and values filtered on (`EXECUTION_STATUS`, `QUERY_TYPE`, `QUERY_TAG`, `USER_NAME`, `DATABASE_NAME`, `SCHEMA_NAME`, `END_TIME`);
- the arguments of the table function, its row limit, whether the end of its range is included, and what a role sees there;
- the grant, the error class of a missing one, and the delay of the view;
- the two session statements of the tag;
- streaming a large result of the view.

## Frontend Components

### 1. ConnectionsPage

File: `apps/web/src/pages/ConnectionsPage.tsx`

**Purpose:** Main page for viewing and managing connections

![The Database Connections page with three connections and their test status](../ux/screenshots/web-connections-linked-desktop-dark.png)
*The Connections page; the marked first row is the one a link with `?connection=<id>` points at.*

**Key Features:**
- Table with columns: Name, Type, Host, Database, Status, Last Tested, Actions
- Search by name/description
- Filter by database type
- Pagination (10, 20, 50 rows per page)
- Database type chips with color coding
- Status chips: Untested (gray), Connected (green), Failed (red)
- Action buttons: Test, Edit, Delete
- **New connection** (in the header and the empty state, with `connections:write`) opens `/connections/new`
- **Edit** opens `ConnectionDialog`
- Permission-aware UI (buttons hidden if no permission)

**State Management:**
```typescript
const {
  connections,
  total,
  page,
  pageSize,
  isLoading,
  error,
  fetchConnections,
  createConnection,
  updateConnection,
  deleteConnection,
  testConnection,
  testNewConnection,
} = useConnections();
```

**Database Type Colors:**
```typescript
const DB_TYPE_CONFIG: Record<DatabaseType, { label: string; color: ... }> = {
  postgresql: { label: 'PostgreSQL', color: 'primary' },    // Blue
  mysql: { label: 'MySQL', color: 'warning' },              // Orange
  sqlserver: { label: 'SQL Server', color: 'error' },       // Red
  databricks: { label: 'Databricks', color: 'secondary' },  // Purple
  snowflake: { label: 'Snowflake', color: 'info' },         // Cyan
  s3: { label: 'Amazon S3', color: 'warning' },
  azure_blob: { label: 'Azure Blob', color: 'info' },
};
```

---

### 2. New connection page

File: `apps/web/src/pages/NewConnectionPage.tsx`, route `/connections/new`

The only way to create a connection. It needs `connections:write`. Without it the page says so.

1. Press **New connection** on the Connections page. In the New semantic model wizard it is under the cards of step **Connections**.
2. Fill the form. The fields depend on **Database Type**.
3. Press **Test connection** (with `connections:test`). Nothing is stored.
4. Press **Save**.

After **Save**, where you land depends on where you came from:

| Came from | Back link and **Cancel** go to | Primary button | After saving |
|---|---|---|---|
| The Connections page, or the address | Connections | **Save** | `/connections?connection=<id>`, with the new connection marked |
| The New semantic model wizard | The draft of the wizard | **Save and go back** | Step **Connections** of the draft, with the new connection picked |

From the wizard, the page says that the selection is kept, with its number of tables and sources; it is in the [draft](SEMANTIC-MODELS.md#drafts-of-the-wizard) on the server. A saved connection is tested before the wizard returns.

### 3. ConnectionForm

File: `apps/web/src/components/connections/ConnectionForm.tsx`

The fields, checks and test of a connection. `NewConnectionPage` and `ConnectionDialog` render it.

| Database type | Fields, after **Connection Name**, **Description** and **Database Type** |
|---|---|
| PostgreSQL, MySQL | Host, Port, Database Name, Username, Password, Use SSL, Schema |
| SQL Server | Host, Port, Database Name, Username, Password, Use SSL, Instance Name, Encrypt Connection, Trust Server Certificate |
| Databricks | Host, Port, Database Name, Username (not with OAuth M2M), Access Token or Client Secret, Use SSL, Authentication Method, OAuth Client ID (OAuth M2M), HTTP Path |
| Snowflake | Account Identifier, Authentication Method, Database Name, Warehouse, Role, Schema, Username, Password or Private Key (PEM) with its passphrase |
| Amazon S3, Azure Blob | See [CLOUD-STORAGE-CONNECTIONS.md](CLOUD-STORAGE-CONNECTIONS.md#frontend-components) |

**Database Name** is optional. For PostgreSQL and Snowflake it is the database that opens by default; every database the login can read is offered either way. A note above the fields asks for a read-only role.

**Port auto-fill:** when the type changes, the port follows it unless you have edited the port (PostgreSQL 5432, MySQL 3306, SQL Server 1433, Databricks, Snowflake and cloud storage 443).

**Test result:** shown under the fields, with the latency on success.

### 4. ConnectionDialog

File: `apps/web/src/components/connections/ConnectionDialog.tsx`

Edits an existing connection; it never creates one. The fields are pre-filled. **Password** shows "Leave blank to keep existing", and an empty field keeps the stored credential. An emptied description, database name or user name is cleared. The buttons are **Test Connection**, **Cancel** and **Save Changes**.

---

### 5. useConnections Hook

File: `apps/web/src/hooks/useConnections.ts`

**Purpose:** Encapsulate connections state and API calls

**Pattern:** Follows same structure as `useAllowlist` hook

**State:**
```typescript
const [connections, setConnections] = useState<DataConnection[]>([]);
const [total, setTotal] = useState(0);
const [page, setPage] = useState(1);
const [pageSize, setPageSize] = useState(20);
const [totalPages, setTotalPages] = useState(0);
const [isLoading, setIsLoading] = useState(false);
const [error, setError] = useState<string | null>(null);
```

**Methods:**
```typescript
fetchConnections({ page?, pageSize?, search?, dbType?, sortBy?, sortOrder? })
createConnection(data: CreateConnectionPayload)
updateConnection(id: string, data: UpdateConnectionPayload)
deleteConnection(id: string)
testConnection(id: string) → ConnectionTestResult
testNewConnection(data: TestConnectionPayload) → ConnectionTestResult
```

**Auto-Refresh:**

CRUD operations automatically refresh the list:

```typescript
const createConnection = useCallback(async (data: CreateConnectionPayload) => {
  setError(null);
  try {
    await createConnectionApi(data);
    await fetchConnections({ page, pageSize }); // ← Refresh list
  } catch (err) {
    setError(err.message);
    throw err;
  }
}, [fetchConnections, page, pageSize]);
```

---

### 4. API Service Functions

File: `apps/web/src/services/api.ts`

```typescript
export async function getConnections(params?: {
  page?: number;
  pageSize?: number;
  search?: string;
  dbType?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}): Promise<ConnectionsResponse> {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
  if (params?.search) searchParams.set('search', params.search);
  if (params?.dbType) searchParams.set('dbType', params.dbType);
  if (params?.sortBy) searchParams.set('sortBy', params.sortBy);
  if (params?.sortOrder) searchParams.set('sortOrder', params.sortOrder);

  const query = searchParams.toString();
  return api.get<ConnectionsResponse>(`/connections${query ? `?${query}` : ''}`);
}

export async function createConnection(data: CreateConnectionPayload): Promise<DataConnection> {
  return api.post<DataConnection>('/connections', data);
}

export async function updateConnection(id: string, data: UpdateConnectionPayload): Promise<DataConnection> {
  return api.patch<DataConnection>(`/connections/${id}`, data);
}

export async function deleteConnection(id: string): Promise<void> {
  await api.delete<void>(`/connections/${id}`);
}

export async function testNewConnection(data: TestConnectionPayload): Promise<ConnectionTestResult> {
  return api.post<ConnectionTestResult>('/connections/test', data);
}

export async function testExistingConnection(id: string): Promise<ConnectionTestResult> {
  return api.post<ConnectionTestResult>(`/connections/${id}/test`);
}
```

---

### 5. TypeScript Types

File: `apps/web/src/types/index.ts`

```typescript
export type DatabaseType = 'postgresql' | 'mysql' | 'sqlserver' | 'databricks' | 'snowflake' | 's3' | 'azure_blob';

export interface DataConnection {
  id: string;
  name: string;
  description: string | null;
  dbType: DatabaseType;
  host: string;
  port: number;
  databaseName: string | null;
  username: string | null;
  hasCredential: boolean;
  useSsl: boolean;
  options: Record<string, unknown> | null;
  lastTestedAt: string | null;
  lastTestResult: boolean | null;
  lastTestMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateConnectionPayload {
  name: string;
  description?: string;
  dbType: DatabaseType;
  host: string;
  port: number;
  databaseName?: string;
  username?: string;
  password?: string;
  useSsl?: boolean;
  options?: Record<string, unknown>;
}

export interface UpdateConnectionPayload {
  name?: string;
  description?: string;
  dbType?: DatabaseType;
  host?: string;
  port?: number;
  databaseName?: string;
  username?: string;
  password?: string;
  useSsl?: boolean;
  options?: Record<string, unknown>;
}

export interface TestConnectionPayload {
  dbType: DatabaseType;
  host: string;
  port: number;
  databaseName?: string;
  username?: string;
  password?: string;
  useSsl?: boolean;
  options?: Record<string, unknown>;
}

export interface ConnectionsResponse {
  items: DataConnection[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ConnectionTestResult {
  success: boolean;
  message: string;
  latencyMs: number;
}
```

---

### 6. Routing and Navigation

**Route Definition:**

File: `apps/web/src/App.tsx`

```tsx
<Route path="/connections" element={<ConnectionsPage />} />
```

**Navigation Entry:**

The destination is declared in the `NAVIGATION` table of `apps/web/src/components/shell/navigation.ts` (key `connections`, group **Build**).

---

## Key Patterns for Reuse

This section explains how to use the Database Connections implementation as a blueprint for similar features.

### 1. Adding a NestJS CRUD Module

**Steps:**

1. **Create module folder:** `apps/api/src/<feature>/`

2. **Define DTOs with Zod validation:**

```typescript
// dto/create-<feature>.dto.ts
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const createFeatureSchema = z.object({
  name: z.string().min(1).max(100),
  // ... other fields
});

export class CreateFeatureDto extends createZodDto(createFeatureSchema) {}
```

3. **Create controller:**

```typescript
// <feature>.controller.ts
import { Controller, Get, Post, Patch, Delete, Param, Query, Body } from '@nestjs/common';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';

@ApiTags('Feature')
@Controller('feature')
export class FeatureController {
  constructor(private readonly featureService: FeatureService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.FEATURE_READ] })
  async list(@Query() query: FeatureQueryDto, @CurrentUser('id') userId: string) {
    return this.featureService.list(query, userId);
  }

  @Post()
  @Auth({ permissions: [PERMISSIONS.FEATURE_WRITE] })
  async create(@Body() dto: CreateFeatureDto, @CurrentUser('id') userId: string) {
    return this.featureService.create(dto, userId);
  }

  // ... other endpoints
}
```

4. **Create service:**

```typescript
// <feature>.service.ts
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class FeatureService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: FeatureQueryDto, userId: string) {
    const { page, pageSize } = query;
    const skip = (page - 1) * pageSize;

    const where = {}; // System-level access - no ownership filtering

    const [items, total] = await Promise.all([
      this.prisma.feature.findMany({ where, skip, take: pageSize }),
      this.prisma.feature.count({ where }),
    ]);

    return { items, total, page, pageSize, totalPages: totalPagesOf(total, pageSize) }; // common/utils/paging.ts
  }

  // ... other methods
}
```

5. **Create module:**

```typescript
// <feature>.module.ts
import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { FeatureController } from './<feature>.controller';
import { FeatureService } from './<feature>.service';

@Module({
  imports: [PrismaModule],
  controllers: [FeatureController],
  providers: [FeatureService],
  exports: [FeatureService],
})
export class FeatureModule {}
```

6. **Register in AppModule:**

```typescript
// app.module.ts
import { FeatureModule } from './<feature>/<feature>.module';

@Module({
  imports: [
    // ... other modules
    FeatureModule,
  ],
})
export class AppModule {}
```

---

### 2. Implementing System-Level Resource Access

**Pattern:** Allow all authorized users to access resources, use `createdByUserId` for audit tracking only (not access control). Connections, semantic models and ontologies do **not** follow it: they have an owner and grants ([ACCESS-CONTROL](ACCESS-CONTROL.md)).

**Create:**
```typescript
async create(dto: CreateDto, userId: string) {
  const entity = await this.prisma.entity.create({
    data: {
      ...dto,
      createdByUserId: userId, // ← Track creator (for audit only)
    },
  });
  return entity;
}
```

**Read (List):**
```typescript
async list(query: QueryDto, userId: string) {
  // No ownership filtering - all authorized users see all resources
  const where = {}; // ← No createdByUserId filter
  const items = await this.prisma.entity.findMany({ where });
  return items;
}
```

**Read (Single):**
```typescript
async getById(id: string, userId: string) {
  // Use findUnique since we're not filtering by ownership
  const entity = await this.prisma.entity.findUnique({
    where: { id }, // ← No createdByUserId check
  });

  if (!entity) {
    throw new NotFoundException(`Entity ${id} not found`);
  }

  return entity;
}
```

**Update/Delete:**
```typescript
async update(id: string, dto: UpdateDto, userId: string) {
  // Verify entity exists (no ownership check)
  const existing = await this.prisma.entity.findUnique({
    where: { id }, // ← No createdByUserId check
  });

  if (!existing) {
    throw new NotFoundException(`Entity ${id} not found`);
  }

  // Update (any authorized user can update)
  const updated = await this.prisma.entity.update({
    where: { id },
    data: dto,
  });

  return updated;
}
```

**Database Schema:**
```prisma
model Entity {
  id              String  @id @default(uuid()) @db.Uuid
  // ... other fields
  createdByUserId String? @map("created_by_user_id") @db.Uuid

  createdByUser User? @relation("UserEntities", fields: [createdByUserId], references: [id], onDelete: SetNull)

  @@index([createdByUserId]) // ← For audit queries only
  @@map("entities")
}
```

**Access Control:** For a resource of this pattern, enforce via RBAC permissions (`@Auth({ permissions: [...] })` decorator) on controller endpoints, not via ownership filtering in the service layer.

---

### 3. Adding RBAC Permissions

**Step 1: Define permission constants**

File: `apps/api/src/common/constants/roles.constants.ts`

```typescript
export const PERMISSIONS = {
  // ... existing permissions
  FEATURE_READ: 'feature:read',
  FEATURE_WRITE: 'feature:write',
  FEATURE_DELETE: 'feature:delete',
} as const;
```

**Step 2: Seed permissions and role assignments**

File: `apps/api/prisma/seed.ts`

```typescript
// Create permissions
const featureRead = await prisma.permission.upsert({
  where: { name: 'feature:read' },
  update: {},
  create: { name: 'feature:read', description: 'Read features' },
});

const featureWrite = await prisma.permission.upsert({
  where: { name: 'feature:write' },
  update: {},
  create: { name: 'feature:write', description: 'Create/update features' },
});

const featureDelete = await prisma.permission.upsert({
  where: { name: 'feature:delete' },
  update: {},
  create: { name: 'feature:delete', description: 'Delete features' },
});

// Assign to roles
await prisma.rolePermission.upsert({
  where: { roleId_permissionId: { roleId: adminRole.id, permissionId: featureRead.id } },
  update: {},
  create: { roleId: adminRole.id, permissionId: featureRead.id },
});

await prisma.rolePermission.upsert({
  where: { roleId_permissionId: { roleId: contributorRole.id, permissionId: featureRead.id } },
  update: {},
  create: { roleId: contributorRole.id, permissionId: featureRead.id },
});

// Repeat for other permissions and roles
```

**Step 3: Apply to endpoints**

```typescript
@Get()
@Auth({ permissions: [PERMISSIONS.FEATURE_READ] })
async list() { /* ... */ }

@Post()
@Auth({ permissions: [PERMISSIONS.FEATURE_WRITE] })
async create() { /* ... */ }

@Delete(':id')
@Auth({ permissions: [PERMISSIONS.FEATURE_DELETE] })
async delete() { /* ... */ }
```

---

### 4. Encrypting Sensitive Fields

**Use Case:** Store API keys, passwords, tokens securely

**Pattern:**

```typescript
import { encrypt, decrypt, getEncryptionKey } from '../common/utils/encryption.util';

@Injectable()
export class FeatureService {
  private encryptionKey: Buffer;

  constructor(private readonly prisma: PrismaService) {
    this.encryptionKey = getEncryptionKey(); // Load from env
  }

  async create(dto: CreateDto, userId: string) {
    // Encrypt sensitive field
    let encryptedSecret: string | null = null;
    if (dto.secret) {
      encryptedSecret = encrypt(dto.secret, this.encryptionKey);
    }

    const entity = await this.prisma.entity.create({
      data: {
        ...dto,
        encryptedSecret, // Store encrypted
        createdByUserId: userId, // Track creator (for audit only)
      },
    });

    return this.mapEntity(entity); // Map to response (excludes encryptedSecret)
  }

  async useSecret(id: string, userId: string) {
    const entity = await this.getById(id, userId);

    // Decrypt when needed
    let secret: string | undefined;
    if (entity.encryptedSecret) {
      secret = decrypt(entity.encryptedSecret, this.encryptionKey);
    }

    // Use secret for API call, etc.
  }

  private mapEntity(entity: any) {
    return {
      id: entity.id,
      // ... other fields
      hasSecret: entity.encryptedSecret !== null, // Boolean flag
      // DO NOT include encryptedSecret or plaintext secret
    };
  }
}
```

**Database Schema:**
```prisma
model Entity {
  // ... other fields
  encryptedSecret String? @map("encrypted_secret")
}
```

**Environment:**
```bash
ENCRYPTION_KEY=<base64-encoded-32-byte-key>
```

---

### 5. Building a React Page with CRUD Hook

**Pattern: Page → Hook → API Service**

**Step 1: Create API service functions**

File: `apps/web/src/services/api.ts`

```typescript
export async function getEntities(params?: {
  page?: number;
  pageSize?: number;
}): Promise<EntitiesResponse> {
  const searchParams = new URLSearchParams();
  if (params?.page) searchParams.set('page', String(params.page));
  if (params?.pageSize) searchParams.set('pageSize', String(params.pageSize));
  const query = searchParams.toString();
  return api.get<EntitiesResponse>(`/entities${query ? `?${query}` : ''}`);
}

export async function createEntity(data: CreateEntityPayload): Promise<Entity> {
  return api.post<Entity>('/entities', data);
}

export async function updateEntity(id: string, data: UpdateEntityPayload): Promise<Entity> {
  return api.patch<Entity>(`/entities/${id}`, data);
}

export async function deleteEntity(id: string): Promise<void> {
  await api.delete<void>(`/entities/${id}`);
}
```

**Step 2: Create hook**

File: `apps/web/src/hooks/useEntities.ts`

```typescript
import { useState, useCallback } from 'react';
import type { Entity, EntitiesResponse } from '../types';
import { getEntities, createEntity, updateEntity, deleteEntity } from '../services/api';

export function useEntities() {
  const [entities, setEntities] = useState<Entity[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchEntities = useCallback(async (params?: { page?: number; pageSize?: number }) => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await getEntities(params);
      setEntities(response.items);
      setTotal(response.total);
      setPage(response.page);
      setPageSize(response.pageSize);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch');
      setEntities([]);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const create = useCallback(async (data: CreateEntityPayload) => {
    try {
      await createEntity(data);
      await fetchEntities({ page, pageSize }); // Refresh
    } catch (err) {
      setError(err.message);
      throw err;
    }
  }, [fetchEntities, page, pageSize]);

  // Similar for update and delete...

  return {
    entities,
    total,
    page,
    pageSize,
    isLoading,
    error,
    fetchEntities,
    createEntity: create,
    updateEntity: update,
    deleteEntity: remove,
  };
}
```

**Step 3: Create page**

File: `apps/web/src/pages/EntitiesPage.tsx`

```typescript
import { useState, useEffect } from 'react';
import { Container, Box, Table, TablePagination, Button } from '@mui/material';
import { Add as AddIcon } from '@mui/icons-material';
import { useEntities } from '../hooks/useEntities';
import { usePermissions } from '../hooks/usePermissions';

export default function EntitiesPage() {
  const { entities, total, page, pageSize, isLoading, fetchEntities } = useEntities();
  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('entities:write');

  useEffect(() => {
    fetchEntities({ page, pageSize });
  }, [page, pageSize, fetchEntities]);

  return (
    <Container>
      <Box>
        {canWrite && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => /* open dialog */}>
            Add Entity
          </Button>
        )}
      </Box>

      <Table>
        {/* Table content */}
      </Table>

      <TablePagination
        count={total}
        page={page - 1}
        onPageChange={(_, newPage) => fetchEntities({ page: newPage + 1, pageSize })}
        rowsPerPage={pageSize}
        onRowsPerPageChange={(e) => fetchEntities({ page: 1, pageSize: parseInt(e.target.value) })}
      />
    </Container>
  );
}
```

---

### 6. Implementing a Driver/Adapter Pattern

**Use Case:** Support multiple external services with a unified interface

**Pattern:**

1. **Define interface:**

```typescript
// drivers/driver.interface.ts
export interface ServiceDriver {
  execute(params: ServiceParams): Promise<ServiceResult>;
}

export interface ServiceParams {
  // Common parameters
}

export interface ServiceResult {
  success: boolean;
  data?: unknown;
  error?: string;
}
```

2. **Create factory:**

```typescript
// drivers/index.ts
import { ServiceDriver } from './driver.interface';
import { ProviderADriver } from './provider-a.driver';
import { ProviderBDriver } from './provider-b.driver';

export function getDriver(provider: string): ServiceDriver {
  switch (provider) {
    case 'provider-a':
      return new ProviderADriver();
    case 'provider-b':
      return new ProviderBDriver();
    default:
      throw new Error(`Unsupported provider: ${provider}`);
  }
}
```

3. **Implement drivers:**

```typescript
// drivers/provider-a.driver.ts
import { ServiceDriver, ServiceParams, ServiceResult } from './driver.interface';

export class ProviderADriver implements ServiceDriver {
  async execute(params: ServiceParams): Promise<ServiceResult> {
    try {
      // Provider-specific logic
      const result = await providerAApi.call(params);
      return { success: true, data: result };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }
}
```

4. **Use in service:**

```typescript
@Injectable()
export class MyService {
  async executeWithProvider(provider: string, params: ServiceParams) {
    const driver = getDriver(provider);
    const result = await driver.execute(params);
    return result;
  }
}
```

---

### 7. Adding a Route and Sidebar Entry

**Step 1: Add route**

File: `apps/web/src/App.tsx`

```tsx
import FeaturePage from './pages/FeaturePage';

function App() {
  return (
    <Routes>
      {/* ... other routes */}
      <Route path="/feature" element={<FeaturePage />} />
    </Routes>
  );
}
```

**Step 2: Add the navigation entry**

Add the destination to the `NAVIGATION` table in `apps/web/src/components/shell/navigation.ts`, with the `permission` the API enforces. The shell draws it on every screen size.

**Step 3: Update types**

File: `apps/web/src/types/index.ts`

```typescript
export interface Feature {
  id: string;
  name: string;
  // ... other fields
}

export interface FeaturesResponse {
  items: Feature[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}
```

---

## File Inventory

### Backend Files (Created)

```
apps/api/
├── prisma/
│   ├── schema.prisma                          # DataConnection model + DatabaseType enum
│   └── migrations/
│       └── YYYYMMDDHHMMSS_add_data_connections/
│           └── migration.sql                  # SQL migration
├── src/
│   ├── common/
│   │   ├── constants/
│   │   │   └── roles.constants.ts             # PERMISSIONS.CONNECTIONS_* added
│   │   └── utils/
│   │       └── encryption.util.ts             # Encryption functions
│   │       └── encryption.util.spec.ts        # Encryption tests
│   └── connections/
│       ├── connections.module.ts              # NestJS module
│       ├── connections.controller.ts          # REST endpoints
│       ├── connections.service.ts             # Business logic + encryption
│       ├── dto/
│       │   ├── create-connection.dto.ts       # Create validation (Zod)
│       │   ├── update-connection.dto.ts       # Update validation (Zod)
│       │   ├── connection-query.dto.ts        # List query validation (Zod)
│       │   └── test-connection.dto.ts         # Test validation (Zod)
│       └── drivers/
│           ├── driver.interface.ts            # DatabaseDriver interface
│           ├── index.ts                       # getDriver factory
│           ├── postgresql.driver.ts           # PostgreSQL implementation
│           ├── mysql.driver.ts                # MySQL implementation
│           ├── sqlserver.driver.ts            # SQL Server implementation
│           ├── databricks.driver.ts           # Databricks implementation
│           ├── snowflake.driver.ts            # Snowflake implementation
│           ├── s3.driver.ts                   # Amazon S3 (DuckDB)
│           └── azure-blob.driver.ts           # Azure Blob Storage (DuckDB)
└── test/
    ├── connections.integration.spec.ts        # Integration tests
    └── fixtures/
        └── test-data.factory.ts               # createMockConnection helper (modified)
```

### Frontend Files (Created)

```
apps/web/
└── src/
    ├── components/
    │   └── connections/
    │       ├── ConnectionForm.tsx             # Fields, checks and test
    │       └── ConnectionDialog.tsx           # Edit dialog
    ├── hooks/
    │   └── useConnections.ts                  # State + API integration hook
    ├── pages/
    │   ├── ConnectionsPage.tsx                # Main page
    │   └── NewConnectionPage.tsx              # /connections/new
    ├── services/
    │   └── api.ts                             # API functions (modified)
    ├── types/
    │   └── index.ts                           # TypeScript types (modified)
    └── __tests__/
        ├── components/connections/
        │   ├── ConnectionForm.test.tsx        # Fields per type
        │   └── ConnectionDialog.test.tsx      # Editing
        └── pages/
            ├── ConnectionsPage.test.tsx       # List page
            └── NewConnectionPage.test.tsx     # Creating a connection
```

### Configuration Files (Modified)

```
apps/api/
├── package.json                               # Added: pg, mysql2, mssql, @databricks/sql, snowflake-sdk
└── src/
    └── app.module.ts                          # Imported ConnectionsModule

apps/web/
└── src/
    ├── App.tsx                                # Added route: /connections
    └── components/
        └── shell/
            └── navigation.ts                  # Navigation entry
```

---

## Testing

### Backend Tests

#### Unit Tests: Encryption Utility

File: `apps/api/src/common/utils/encryption.util.spec.ts`

**Coverage:**
- Encrypt/decrypt round-trip
- Random IV (different ciphertexts for same plaintext)
- Special characters and Unicode support
- Tamper detection (auth tag validation)
- Wrong key rejection
- Invalid format handling
- Environment variable validation

**Run:**
```bash
cd apps/api && npm test -- encryption.util
```

---

#### Integration Tests: Connections API

File: `apps/api/test/connections.integration.spec.ts`

**Coverage:**

**GET /api/connections**
- ✅ 401 if not authenticated
- ✅ 403 for viewer (no permission)
- ✅ Empty list when no connections
- ✅ Paginated results
- ✅ Returns the connections the caller has access to
- ✅ hasCredential in response, no password

**GET /api/connections/:id**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ 200 with connection data
- ✅ 404 for non-existent

**POST /api/connections**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ 201 with created connection
- ✅ Validation errors (400)
- ✅ Password not returned

**PATCH /api/connections/:id**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ 200 with updated connection
- ✅ Preserve credential when password omitted
- ✅ 404 for non-existent

**DELETE /api/connections/:id**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ 204 on success
- ✅ 404 for non-existent

**POST /api/connections/test**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ Test result returned

**POST /api/connections/:id/test**
- ✅ 401 if not authenticated
- ✅ 403 for viewer
- ✅ Test result returned
- ✅ Test results saved to DB
- ✅ 400 for invalid UUID
- ✅ 404 for non-existent

**Run:**
```bash
cd apps/api && npm test -- connections.integration
```

---

### Frontend Tests

File: `apps/web/src/__tests__/pages/ConnectionsPage.test.tsx`

**Coverage:**

**Page Layout**
- ✅ Renders page title
- ✅ Renders page description
- ✅ Shows loading state

**Connections Table**
- ✅ Renders table after loading
- ✅ Displays connection data correctly
- ✅ Shows database type chip with color
- ✅ Displays "Untested" status

**Empty State**
- ✅ Shows empty state when no connections
- ✅ Shows filtered empty state message

**Permissions**
- ✅ Shows "New connection" button with write permission

**Search and Filters**
- ✅ Renders search input
- ✅ Renders database type filter
- ✅ Allows typing in search box

**Actions**
- ✅ Shows test, edit, delete buttons
- ✅ "New connection" opens the page, with no dialog
- ✅ Edits a connection in the dialog

**Error Handling**
- ✅ Displays error message when fetch fails

**Pagination**
- ✅ Renders pagination controls
- ✅ Shows correct rows per page options

**Connection Status**
- ✅ Displays "Connected" for successful test
- ✅ Displays "Failed" for failed test

**Uses MSW (Mock Service Worker)** to mock API responses.

**Run:**
```bash
cd apps/web && npm test -- ConnectionsPage
```

---

## Configuration

### Environment Variables

Required in `infra/compose/.env`:

```bash
# Encryption key for database credentials (REQUIRED)
# Generate with: openssl rand -base64 32
ENCRYPTION_KEY=<base64-encoded-32-byte-key>
```

**Example:**
```bash
ENCRYPTION_KEY=dGVzdC1lbmNyeXB0aW9uLWtleS0zMi1ieXRlcw==
```

**Key Requirements:**
- Exactly 32 bytes (256 bits)
- Base64-encoded or raw UTF-8
- Must be set before starting API server
- Same key required for all API instances (for decryption)

---

### NPM Packages

Added to `apps/api/package.json`:

```json
{
  "dependencies": {
    "@databricks/sql": "^1.12.0",
    "mssql": "^12.2.0",
    "mysql2": "^3.16.3",
    "pg": "^8.18.0",
    "snowflake-sdk": "^2.3.3"
  },
  "devDependencies": {
    "@types/mssql": "^9.1.9",
    "@types/pg": "^8.15.6"
  }
}
```

**Install:**
```bash
cd apps/api && npm install
```

---

### Database Migration

Run migration to create `data_connections` table:

```bash
cd apps/api && npm run prisma:migrate:dev
```

Or in production:

```bash
cd apps/api && npm run prisma:migrate
```

---

### Seed Permissions

The permissions are automatically seeded when running:

```bash
cd apps/api && npm run prisma:seed
```

This creates:
- `connections:read` → Admin, Contributor, Viewer
- `connections:write` → Admin, Contributor
- `connections:delete` → Admin, Contributor
- `connections:test` → Admin, Contributor

---

## Summary

The Database Connections feature provides a production-ready, secure, and user-friendly way to manage database credentials. It demonstrates:

- **Clean architecture** with proper separation of concerns
- **Security best practices** with AES-256-GCM encryption
- **RBAC enforcement** at API and UI levels
- **Type safety** with TypeScript and Zod validation
- **Testability** with comprehensive unit and integration tests
- **Reusable patterns** that can be applied to other features

This specification serves as both documentation and a blueprint for building similar features in the codebase.
