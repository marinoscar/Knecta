# Data Import Feature Specification

## Table of Contents

1. [Feature Overview](#feature-overview)
2. [Architecture](#architecture)
3. [Supported File Formats](#supported-file-formats)
4. [Processing Pipeline](#processing-pipeline)
5. [CSV Processing](#csv-processing)
6. [Excel Processing](#excel-processing)
7. [SSE Streaming](#sse-streaming)
8. [Database Schema](#database-schema)
9. [API Endpoints](#api-endpoints)
10. [RBAC Permissions](#rbac-permissions)
11. [Status Lifecycle](#status-lifecycle)
12. [Frontend Components](#frontend-components)
13. [Security](#security)
14. [Configuration](#configuration)
15. [File Inventory](#file-inventory)

---

## Feature Overview

The Data Import feature provides a user-driven, deterministic pipeline for importing CSV and Excel files into the platform as queryable Parquet datasets. It uses **no LLM** — the user directly configures parsing options (delimiter, header row, sheet selection, cell ranges) and sees a live preview before executing the run. The pipeline reads the configured source file, converts it to Parquet (written with DuckDB), uploads the Parquet files to S3, and creates one S3 Data Connection for the import so its tables can be used in semantic models.

### Core Capabilities

- **User-Configured Parsing**: No AI guessing — the user selects delimiter, header row, sheet, and range
- **Live Preview**: Debounced API calls show a live table preview as the user adjusts configuration
- **Multi-Sheet Excel Support**: Per-sheet checkboxes and range controls; each selected sheet produces a separate Parquet file under the import's one connection
- **Auto-Detection Defaults**: Delimiter, encoding, and header row are auto-detected on upload so the user only adjusts exceptions
- **DuckDB Parquet writing**: Column types are detected in the API's own parser; DuckDB writes the Parquet files to a temporary directory
- **S3 Output**: Parquet files stored in the application's storage bucket; the path includes the import ID
- **Auto Connection Creation**: One Data Connection (type `s3`, named `Import: <name>`) is created per import, over the folder that holds its tables
- **Run Tracking**: Each execution produces a run record with phase-by-phase progress, an SSE event stream and cancel. The import goes on when the browser leaves

### Use Cases

1. **Routine Data Loading**: Upload a monthly export CSV from an ERP system and query it immediately in the Data Agent
2. **Multi-Sheet Excel Workbooks**: Import a workbook with separate sheets for each region, each becoming its own queryable table
3. **Predictable Pipelines**: Scheduled or repeated imports where the schema is known and consistent
4. **Self-Service Analyst Ingestion**: Business users upload their own data without needing AI interpretation

### Current Limitations

- **Formats**: CSV (`.csv`) and Excel (`.xlsx`, `.xls`) only; JSON, Parquet, ORC not supported in this feature
- **100 MB Per File**: Maximum single file size (the web upload area states 500 MB, but the API rejects more than 100 MB)
- **No Formula Evaluation**: Excel formulas are read as their cached values, not re-evaluated
- **S3 Only**: Azure Blob Storage not supported in the initial version
- **No Incremental Updates**: A new run deletes the previous run record, the previous Parquet output and the import's connection (kept while a semantic model uses it)

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│                          Frontend Layer                              │
│  React + Material UI + SSE Streaming                                 │
│                                                                       │
│  DataImportsPage (/data-imports)                                     │
│    └─ Paginated list with search and status filter                   │
│                                                                       │
│  NewDataImportPage (/data-imports/new) — 4-step wizard               │
│    Step 1: Upload file                                               │
│    Step 2: Configure (CSV options or Excel sheet selector)           │
│    Step 3: Review & name                                             │
│    Step 4: Importing (polled progress and event log)                 │
│                                                                       │
│  DataImportDetailPage (/data-imports/:id)                            │
│    ├─ Header: name, status, source file info                         │
│    ├─ Progress, Cancel and outcome of the followed run               │
│    ├─ Tab: Tables (output Parquet tables)                            │
│    └─ Tab: Config                                                    │
└────────────────────────────┬─────────────────────────────────────────┘
                             │ HTTPS (Nginx)
                             │ REST API + SSE
                             ▼
┌──────────────────────────────────────────────────────────────────────┐
│                          Backend Layer                               │
│  NestJS + Fastify + TypeScript                                       │
│                                                                       │
│  DataImportsController (imports, runs)                         │
│           ↓                                                           │
│  DataImportsService (logic, pipeline, CRUD)                  │
│           ↓                                                           │
│  DataImportsStreamController (SSE endpoint)                        │
│           ↓                                                           │
│  DataImportsService.executeImport (4 phases)                        │
│           ↓                                                           │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │ 4-Phase Deterministic Pipeline                               │   │
│  │                                                               │   │
│  │  Phase 1: Parsing  →  Phase 2: Converting                   │   │
│  │         ↓                      ↓                             │   │
│  │  Phase 3: Uploading  →  Phase 4: Connecting                 │   │
│  └──────────────────────────────────────────────────────────────┘   │
│                                                                       │
│  DataImportsParser (CSV + Excel parsing, type inference)            │
│  StorageProvider (S3 upload via AWS SDK)                            │
│  Prisma (writes the import's data connection)                       │
└─────────────┬────────────────┬────────────────────────────────────-─┘
              │                │
              ▼                ▼
┌──────────────────┐  ┌─────────────────┐
│   PostgreSQL     │  │   S3 Storage    │
│                  │  │                 │
│ - data_imports   │  │ - Source files  │
│ - data_import_   │  │   (original     │
│   runs           │  │   upload)       │
│                  │  │ - Parquet       │
│                  │  │   output files  │
└──────────────────┘  └─────────────────┘
```

### System Components

#### Backend Modules

- **DataImportsModule** (`apps/api/src/data-imports/`)
- **DataImportsController**: upload, list, get, preview, update, delete and runs
- **DataImportsStreamController**: SSE endpoint using Fastify `reply.hijack()`
- **DataImportsService**: database access, run lifecycle and the 4-phase pipeline
- **DataImportsParser**: CSV and Excel parsing (SheetJS `xlsx`) and type detection

#### Frontend Components

See [Frontend Components](#frontend-components).

---

## Supported File Formats

| Format | Extensions | Parser | Notes |
|--------|-----------|--------|-------|
| CSV | .csv | SheetJS (`xlsx`) | Delimiter auto-detected |
| Excel | .xlsx, .xls | SheetJS (`xlsx`) | Multi-sheet; reports sheets with merged cells |

### File Type Detection

The extension decides: anything other than `.csv`, `.xlsx` or `.xls` is rejected with HTTP 400. An unexpected MIME type is only logged. The stored `sourceFileType` is `csv` or `excel`.

---

## Processing Pipeline

The import pipeline is a linear, deterministic 4-phase sequence. Each phase emits SSE events and is written to the run's `progress`. If any phase fails, the run transitions to `failed` and the remaining phases are skipped. Between phases and between tables the pipeline checks that the run is still live, and stops when it was cancelled or ended otherwise.

### Phase Diagram

```
[parsing]     Read the source file (local cache, else S3); apply delimiter, header row, sheets and ranges
    ▼
[converting]  Detect or apply column types; write one Parquet file per table with DuckDB
    ▼
[uploading]   Upload to data-imports/{importId}/tables/{tableName}.parquet
    ▼
[connecting]  Create one s3 connection for the import (secret access key encrypted with AES-256-GCM)
    ▼
run completed; import status ready, or partial when some tables failed to convert
```

### Run Progress

`progress` of a run is written when a phase starts and, inside a phase, after a table, at most once per second:

```json
{ "phase": "converting", "tablesDone": 3, "tablesTotal": 8, "rowsDone": 12000 }
```

`tablesDone` and `tablesTotal` count the current phase; `rowsDone` is the rows converted so far. A completed run has the uploaded and total tables of the import in them. A failed run also has `code`. A run from before #818 has none of these fields.

### Phase Error Handling

- **Converting** is isolated per table: a failure emits `table_error` and the other tables continue.
- When no table at all could be converted, the run and the import fail with `no_table_converted`.
- A failure in any other step fails the run and the import (`import_failed`, `run_error`).

---

## CSV Processing

### Auto-Detection on Upload

On upload the backend parses the file and detects:

| Property | Detection Method | Override |
|----------|-----------------|---------|
| Delimiter | `,` `;` tab or pipe, by how consistent the column count is over the first 20 lines | `config.delimiter` |
| Encoding | Byte order mark only; default UTF-8 (the text is decoded as UTF-8) | `config.encoding` |
| Header row | Not detected: assumed present | `config.hasHeader` |
| Skip rows | Not detected | `config.skipRows` |

The result (columns with detected types, up to 100 sample rows, row count) is stored in `parseResult`.

### CSV Config Schema

```typescript
// PATCH body `config` for a CSV import (dto/update-import.dto.ts)
interface CsvConfig {
  delimiter?: string;
  hasHeader?: boolean;
  encoding?: string;
  skipRows?: number;
  columns?: Array<{ sourceName: string; outputName: string; outputType: string; include: boolean }>;
}
```

### CSV Type Inference

The parser (`data-imports.parser.ts`) looks at the sampled values of each column. A column is, in this order:

- `BOOLEAN`: every value is `true`/`false`, `yes`/`no` or `1`/`0`
- `BIGINT`: whole numbers
- `DOUBLE`: whole or decimal numbers
- `TIMESTAMP`: ISO datetimes
- `DATE`: ISO dates or `d/m/yyyy`-style dates
- `VARCHAR`: everything else

`INTEGER` can be chosen as an override but is not detected.

---

## Excel Processing

### Sheet Inventory on Upload

On upload the backend lists the sheets. The list is stored in `parseResult.sheets` and drives `ExcelSheetSelector`.

```typescript
interface ExcelSheetInfo {
  name: string;
  rowCount: number;
  colCount: number;
  hasMergedCells: boolean;
}
```

### Per-Sheet Configuration

```typescript
interface SheetConfig {
  sheetName: string;
  tableName?: string;   // ^[a-z][a-z0-9_]*$, max 63; default: from the sheet name
  range?: { startRow: number; endRow?: number; startCol: number; endCol?: number }; // 0-based
  hasHeader: boolean;   // default: true
  columns?: Array<{ sourceName: string; outputName: string; outputType: string; include: boolean }>;
}
```

A run without any sheet configuration imports every sheet.

### Live Preview

`ExcelSheetSelector` calls `POST /api/data-imports/:id/preview` with the sheet, range and header choice; nothing is stored.

### Excel Output

Each selected sheet produces one Parquet file, `data-imports/{importId}/tables/{tableName}.parquet`, a table of the import's connection.

---

## SSE Streaming

The `POST /api/data-imports/runs/:runId/stream` endpoint uses Fastify's `reply.hijack()` pattern to take control of the raw TCP socket and write Server-Sent Events directly. The frontend uses `fetch()` with a `ReadableStream` reader (not `EventSource`) because the request requires JWT authorization headers.

### Event Types

| Event | `data` fields | Description |
|-------|---------------|-------------|
| `run_start` | `runId`, `importId`, `name` | Pipeline begins |
| `phase_start` | `phase`, `tableCount?` | `parsing`, `converting`, `uploading` or `connecting` begins |
| `phase_complete` | `phase` and a count | The phase ended |
| `table_start` | `tableName`, `index`, `total` | Conversion of a table starts |
| `table_complete` | `tableName`, `rowCount`, `index`, `total`, `percentComplete` | Table converted |
| `table_error` | `tableName`, `error` | Table failed; others continue |
| `run_complete` | `importId`, `runId`, `status`, `totalTables`, `totalRows`, `totalBytes` | Pipeline finished |
| `run_error` | `code`, `message` | Pipeline failed or was stopped |

`progress` is declared in the event types but the pipeline does not emit it as an event: read the run for it.

`run_error` is `{ type: "run_error", data: { code, message }, timestamp }`. The codes:

| `code` | Meaning |
|--------|---------|
| `import_failed` | A step of the pipeline failed; `message` says why |
| `no_table_converted` | None of the tables could be converted |
| `cancelled` | The run was cancelled |
| `interrupted` | The run was ended because its process stopped working on it |

### Event Format

```
event: phase_start
data: {"type":"phase_start","data":{"phase":"parsing"},"timestamp":"2026-02-23T10:02:05.000Z"}
```

### Heartbeat

A comment line (`: keep-alive`) is sent every 30 seconds.

### Disconnects and Cancel

The stream request starts the work, but the work does not depend on it. Closing the connection (a reload, a sleeping phone, a network loss) only stops the writing of events: the import runs to its end. Follow it with `GET /api/data-imports/runs/:runId`. A second stream request for the run answers 409 `IMPORT_RUN_ALREADY_EXECUTING`; events already sent are not replayed.

Only `POST /api/data-imports/runs/:runId/cancel` stops a run. It ends the run as `cancelled` and its waiting import as `failed` ("Cancelled") at once. The pipeline notices before its next table or phase (a table already being processed is finished first) and saves no connection. Parquet files uploaded before the cancel are removed by the next run or by deleting the import.

The proxy needs a long-timeout, unbuffered location for the stream: `infra/nginx/nginx.conf` and, for the VPS deployment, `infra/deploy/knecta.conf` ([DEPLOY.md](../../infra/deploy/DEPLOY.md#data-import-streaming-location-818)).

---

## Database Schema

The tables `data_imports` and `data_import_runs`, as declared in `apps/api/prisma/schema.prisma`:

### Prisma Schema

```prisma
model DataImport {
  id                  String           @id @default(uuid()) @db.Uuid
  name                String           @db.VarChar(255)
  sourceFileName      String           @map("source_file_name") @db.VarChar(255)
  sourceFileType      String           @map("source_file_type") @db.VarChar(10)
  sourceFileSizeBytes BigInt           @map("source_file_size_bytes")
  sourceStoragePath   String           @map("source_storage_path") @db.VarChar(1000)
  status              DataImportStatus @default(draft)
  config              Json?
  parseResult         Json?            @map("parse_result")
  outputTables        Json?            @map("output_tables")
  totalRowCount       BigInt?          @map("total_row_count")
  totalSizeBytes      BigInt?          @map("total_size_bytes")
  errorMessage        String?          @map("error_message") @db.Text
  createdByUserId     String?          @map("created_by_user_id") @db.Uuid
  connectionId        String?          @map("connection_id") @db.Uuid
  createdAt           DateTime         @default(now()) @map("created_at") @db.Timestamptz
  updatedAt           DateTime         @updatedAt @map("updated_at") @db.Timestamptz

  // Relations
  createdByUser User?           @relation("UserDataImports", fields: [createdByUserId], references: [id], onDelete: SetNull)
  connection    DataConnection? @relation("ImportConnection", fields: [connectionId], references: [id], onDelete: SetNull)
  runs          DataImportRun[]

  @@index([createdByUserId])
  @@index([connectionId])
  @@index([status])
  @@index([createdAt])
  @@map("data_imports")
}

model DataImportRun {
  id              String              @id @default(uuid()) @db.Uuid
  importId        String              @map("import_id") @db.Uuid
  status          DataImportRunStatus @default(pending)
  currentPhase    String?             @map("current_phase") @db.VarChar(50)
  progress        Json?
  config          Json?
  errorMessage    String?             @map("error_message") @db.Text
  startedAt       DateTime?           @map("started_at") @db.Timestamptz
  completedAt     DateTime?           @map("completed_at") @db.Timestamptz
  createdByUserId String?             @map("created_by_user_id") @db.Uuid
  createdAt       DateTime            @default(now()) @map("created_at") @db.Timestamptz
  updatedAt       DateTime            @updatedAt @map("updated_at") @db.Timestamptz
  heartbeatAt     DateTime?           @map("heartbeat_at") @db.Timestamptz
  claimToken      String?             @map("claim_token") @db.Uuid

  // Relations
  import        DataImport @relation(fields: [importId], references: [id], onDelete: Cascade)
  createdByUser User?      @relation("UserDataImportRuns", fields: [createdByUserId], references: [id], onDelete: SetNull)

  @@index([importId])
  @@index([status])
  @@map("data_import_runs")
}
```

### Enums

```prisma
enum DataImportStatus {
  draft
  pending
  importing
  ready
  partial
  failed
}

enum DataImportRunStatus {
  pending
  parsing
  converting
  uploading
  connecting
  completed
  failed
  cancelled
}
```

A new run deletes the import's earlier run records, so an import keeps at most one run. The pipeline does not set the `importing` status on the import; it stays `pending` while a run executes.

At most one run of an import is live (`pending` or in a phase). `POST /runs` locks the import row while it checks this and creates the run, so of two requests at once one gets 409.

---

## API Endpoints

All endpoints require a valid JWT Bearer token. RBAC is enforced per endpoint. Responses are wrapped as `{ "data": ... }`; the examples below show the content of `data`.

### Base URL

```
/api/data-imports
```

---

### POST /api/data-imports/upload

Upload a CSV or Excel file to create a new import record. The file is stored in S3 and the backend auto-detects CSV properties or enumerates Excel sheets to populate the initial `config` and `parseResult`.

**Permission required**: `data_imports:write`

**Request**: `multipart/form-data`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `file` | File | Yes | CSV or Excel file (max 100 MB) |

The name is taken from the file name; change it with `PATCH`.

**Response**: `201 Created`

```json
{
  "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "name": "sales q1 2026",
  "sourceFileName": "sales_q1_2026.xlsx",
  "sourceFileType": "excel",
  "sourceFileSizeBytes": 1048576,
  "status": "draft",
  "config": null,
  "parseResult": {
    "type": "excel",
    "sheets": [
      { "name": "Q1 Sales", "rowCount": 4823, "colCount": 12, "hasMergedCells": false }
    ]
  },
  "outputTables": null,
  "totalRowCount": null,
  "totalSizeBytes": null,
  "connectionId": null,
  "createdByUserId": "u1u1u1u1-u1u1-u1u1-u1u1-u1u1u1u1u1u1",
  "createdAt": "2026-02-23T10:00:00.000Z",
  "updatedAt": "2026-02-23T10:00:00.000Z"
}
```

---

### GET /api/data-imports

List imports. The list is not filtered by user: everyone with `data_imports:read` sees all imports.

**Permission required**: `data_imports:read`

**Query Parameters**:

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `page` | number | 1 | Page number |
| `pageSize` | number | 20 | Items per page (max 100) |
| `status` | string | — | Filter by status |
| `search` | string | — | Case-insensitive substring of name or file name |
| `sortBy` | string | `createdAt` | `name`, `createdAt`, `status` or `sourceFileType` |
| `sortOrder` | string | `desc` | `asc` or `desc` |

**Response**: `200 OK`

The content of `data` is `{ items, total, page, pageSize, totalPages }`.

---

### GET /api/data-imports/:id

Get a single import by ID including full config, parseResult, outputTables and `liveRun`: its `pending` or running run, or `null`. The list does not carry `liveRun`.

**Permission required**: `data_imports:read`

**Response**: `200 OK` — same shape as the upload response, fully populated, plus `liveRun`.

---

### GET /api/data-imports/:id/preview

Return the `parseResult` stored at upload (CSV: columns and sample rows; Excel: the sheet list). No query parameters.

**Permission required**: `data_imports:read`

**Response**: `200 OK`

---

### POST /api/data-imports/:id/preview

Parse one sheet and range of an Excel import and return a preview (400 for a CSV import). Used by the `ExcelSheetSelector` for live range previews without persisting the config change.

**Permission required**: `data_imports:read`

**Request Body**:

```json
{
  "sheetName": "Q1 Sales",
  "range": { "startRow": 2, "startCol": 0, "endCol": 7 },
  "hasHeader": true,
  "limit": 50
}
```

`limit` is 1-200 (default 50).

**Response**: `201 Created` with `columns` (`name`, `detectedType`), `rows`, `totalRows` and `detectedTypes`.

---

### PATCH /api/data-imports/:id

Update the import name or parsing configuration. Any `config` sets the import status to `pending`.

**Permission required**: `data_imports:write`

**Request Body**:

```json
{
  "name": "Sales Q1 2026 - Updated",
  "config": {
    "sheets": [
      {
        "sheetName": "Q1 Sales",
        "tableName": "q1_sales",
        "hasHeader": true
      }
    ]
  }
}
```

**Response**: `200 OK` — updated import record.

---

### DELETE /api/data-imports/:id

Delete an import, its runs and its S3 files. Its connection is deleted too, unless a semantic model uses it.

**Permission required**: `data_imports:delete`

**Response**: `204 No Content`

---

### POST /api/data-imports/runs

Create a run (`pending`); the stream endpoint executes it. 409 `IMPORT_RUN_IN_PROGRESS` while a run of the import is `pending` or in a phase (`details.runId`), or while the import is `importing`; the live run is not touched. 404 for an unknown import. It deletes the previous runs, Parquet output and connection (kept while a semantic model uses it).

**Permission required**: `data_imports:write`

**Request Body**:

```json
{
  "importId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
}
```

**Response**: `201 Created`

```json
{
  "id": "r1r1r1r1-r1r1-r1r1-r1r1-r1r1r1r1r1r1",
  "importId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "createdByUserId": "u1u1u1u1-u1u1-u1u1-u1u1-u1u1u1u1u1u1",
  "status": "pending",
  "currentPhase": null,
  "progress": null,
  "config": { "sheets": [ { "sheetName": "Q1 Sales", "hasHeader": true } ] },
  "createdAt": "2026-02-23T10:02:00.000Z",
  "updatedAt": "2026-02-23T10:02:00.000Z"
}
```

---

### GET /api/data-imports/:id/runs

List all runs for a specific import, ordered by creation date descending.

**Permission required**: `data_imports:read`

**Query Parameters**: `page`, `pageSize` (same defaults as list endpoint)

**Response**: `200 OK` — paginated list of run records.

---

### GET /api/data-imports/runs/:runId

Get a single run by ID including full progress detail. Poll it to follow a run ([Run Progress](#run-progress)).

**Permission required**: `data_imports:read`

**Response**: `200 OK`

```json
{
  "id": "r1r1r1r1-r1r1-r1r1-r1r1-r1r1r1r1r1r1",
  "importId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  "status": "completed",
  "currentPhase": null,
  "progress": { "phase": "connecting", "tablesDone": 1, "tablesTotal": 1, "rowsDone": 4821 },
  "startedAt": "2026-02-23T10:02:05.000Z",
  "completedAt": "2026-02-23T10:02:13.000Z"
}
```

---

### POST /api/data-imports/runs/:runId/cancel

Cancel a pending or running run. The run and its waiting import end at once; the pipeline stops before its next table or phase and saves no connection ([Disconnects and Cancel](#disconnects-and-cancel)). 404 for an unknown run, 409 `IMPORT_RUN_NOT_LIVE` for one that has ended.

**Permission required**: `data_imports:write`

**Response**: `202 Accepted` with the run

```json
{
  "id": "r1r1r1r1-r1r1-r1r1-r1r1-r1r1r1r1r1r1",
  "status": "cancelled"
}
```

---

### DELETE /api/data-imports/runs/:runId

Delete a run record. Only runs with status `failed` or `cancelled` can be deleted.

**Permission required**: `data_imports:delete`

**Response**: `204 No Content`

**Error Response** (if run is not in a deletable state): `400 Bad Request`

---

### POST /api/data-imports/runs/:runId/stream

Open an SSE stream to receive real-time progress events for a run. Uses Fastify `reply.hijack()`. The frontend connects using `fetch()` with a `ReadableStream` reader. 400 for an ended run, 409 `IMPORT_RUN_ALREADY_EXECUTING` when the run is already executing. Closing the connection does not stop the import.

**Permission required**: `data_imports:write`

**Response**: `text/event-stream`

See the [SSE Streaming](#sse-streaming) section for the full list of events.

---

## RBAC Permissions

### Permission Definitions

| Permission | Description |
|-----------|-------------|
| `data_imports:read` | View import records, run history, and preview data |
| `data_imports:write` | Upload files, update config, create and cancel runs |
| `data_imports:delete` | Delete import records and run records |

### Role Assignments

| Permission | Admin | Contributor | Viewer |
|-----------|-------|-------------|--------|
| `data_imports:read` | Yes | Yes | Yes |
| `data_imports:write` | Yes | Yes | No |
| `data_imports:delete` | Yes | Yes | No |

### Ownership Scoping

None, by design. Data imports are system-level, shared by everyone with the `data_imports` permissions, like connections and semantic models: a role's permissions apply to every import and run, whoever created it. `createdByUserId` records the creator and does not restrict access.

---

## Status Lifecycle

### Import Status

```
draft
  │
  │  (user saves valid config via PATCH)
  ▼
pending
  │
  │  (run created via POST /runs and executed by the stream;
  │   the `importing` value exists in the enum but the service never sets it)
  │
  ├──→ ready     (all tables successfully produced)
  ├──→ partial   (some tables failed, others succeeded)
  └──→ failed    (pipeline error before producing any output)
       │
       │  (user creates new run after fixing config)
       └──→ a new run, ending in ready, partial or failed again
```

### Run Status

```
pending
  │
  │  (stream endpoint called; pipeline starts)
  ▼
parsing      (Phase 1)
  ▼
converting   (Phase 2)
  ▼
uploading    (Phase 3)
  ▼
connecting   (Phase 4)
  │
  ├──→ completed   (all phases succeeded)
  └──→ failed      (any phase hard-failed)

(from any active phase)
  └──→ cancelled   (user cancels via POST /cancel)
```

### Interrupted and abandoned runs (#819)

The process that runs an import renews `heartbeat_at` every 20 s. Every API process sweeps at start-up and every 30 s. It ends a run, and its `pending` or `importing` import, as `failed`:

- `interrupted`: a running run without a heartbeat for 2 minutes, or, with no heartbeat at all (from an earlier version), without an update for 60 minutes.
- `abandoned`: a `pending` run whose stream request has not arrived 10 minutes after creation.

The code is stored in `progress.code` and the sentence for it in `errorMessage`. On SIGTERM or SIGINT a process ends its own runs as `interrupted` at once. A maintenance command, which has no server, sweeps nothing. An ended run is not overwritten: a worker that was only slow saves no connection, and its open stream sends `run_error`. Each one is audited as `data_import.run_interrupted` with no actor (`runId`, `importId`, `code`). The work is not resumed: start a new run.

---

## Frontend Components

### Pages

| Page | Route | Description |
|------|-------|-------------|
| `DataImportsPage` | `/data-imports` | Paginated list with search and status filter |
| `NewDataImportPage` | `/data-imports/new` | 4-step wizard: Upload File, Configure, Review & Name, Importing |
| `DataImportDetailPage` | `/data-imports/:id` | Overview with the tabs Tables and Config |

![The Data Import list with search, a status filter and three imports showing file, type, status, rows and size](../ux/screenshots/web-data-imports-desktop-dark.png)

### Component Reference

All in `apps/web/src/components/data-imports/`: `DataImportFileUpload` (drag and drop), `CsvConfigPanel`, `ExcelSheetSelector`, `ImportPreview`, `ImportRunPanel` (progress, lost connection, Cancel and outcome of the followed run), `ImportProgressView`, `DataImportStatusChip`, `RunHistory`.

### Hooks

| Hook | Description |
|------|-------------|
| `useDataImports` | List, get and delete imports |
| `useDataImportRun` | Create or follow a run: polls it until it ends, reads the event stream, cancels |

### Following a Run

`useDataImportRun` polls `GET /api/data-imports/runs/:runId` (`usePolling`) for the whole life of a run; the stream starts a waiting run and adds the event log. A dropped stream, an end without a final event or 409 `IMPORT_RUN_ALREADY_EXECUTING` needs nothing from the person: polling follows the run, and `ConnectionNotice` shows when several polls fail. When the server refuses to start the run, the reason shows with "Try again". A 409 `IMPORT_RUN_IN_PROGRESS` on create (or no answer) makes the page follow the run that is already live.

`DataImportDetailPage` follows the import's live run, whoever started it, so a reload shows its progress. A person without `data_imports:write` only watches. A failed run shows `ErrorBanner` with "Try again"; Cancel is on the progress view and asks first (`useConfirm`).

---

## Security

### File Upload Validation

Checks before the upload to S3:

1. **Extension**: `.csv`, `.xlsx`, `.xls`
2. **Size**: at most 100 MB (the multipart limit and the service)
3. **MIME type**: an unexpected type is logged, not rejected

This is the data import's own upload path. The storage upload limits (`MAX_FILE_SIZE`, `ALLOWED_MIME_TYPES`) and content detection do not apply to it.

The S3 keys are `data-imports/{importId}/source/{fileName}` (the original file name) and `data-imports/{importId}/tables/{tableName}.parquet`.

### S3 Credential Security

The connection created in the last phase stores the S3 secret access key encrypted with AES-256-GCM using the same `ENCRYPTION_KEY` environment variable as the Database Connections feature. Credentials are decrypted only at query time within the API process — they are never returned in API responses.

### Authentication and Authorization

- All endpoints require a valid JWT Bearer token (`Authorization: Bearer <token>`)
- RBAC is enforced at the NestJS guard layer using the `@Auth({ permissions: [...] })` decorator
- Imports are shared by design, with no ownership scoping (see [Ownership Scoping](#ownership-scoping))

### Rate Limiting

The data import routes have no rate limit of their own.

---

## Configuration

### Environment Variables

Data import uses the application's storage settings (see `infra/compose/.env.example`); it has no variables of its own.

| Variable | Default | Description |
|----------|---------|-------------|
| `S3_BUCKET` | (empty) | Bucket for source files and Parquet output |
| `S3_REGION` | `us-east-1` | AWS region |
| `AWS_ACCESS_KEY_ID` | (empty) | Access key, also stored on the import's connection |
| `AWS_SECRET_ACCESS_KEY` | (empty) | Secret key, stored encrypted on the import's connection |

---

## File Inventory

### Backend

```
apps/api/src/data-imports/
  data-imports.module.ts
  data-imports.controller.ts
  data-imports-stream.controller.ts
  data-imports.service.ts        # CRUD, runs and the pipeline
  live-import-runs.service.ts    # claim, heartbeat and sweep of runs
  data-imports.parser.ts
  data-imports.types.ts
  dto/                           # create-import, update-import, import-query, preview-request, create-run, run-query
apps/api/src/common/utils/duckdb-writer.ts   # Parquet writing
```

### Frontend

```
apps/web/src/
  pages/
    DataImportsPage.tsx
    NewDataImportPage.tsx
    DataImportDetailPage.tsx
  components/data-imports/
    DataImportFileUpload.tsx
    CsvConfigPanel.tsx
    ExcelSheetSelector.tsx
    ImportPreview.tsx
    ImportRunPanel.tsx
    ImportProgressView.tsx
    DataImportStatusChip.tsx
    RunHistory.tsx
  hooks/
    useDataImports.ts
    useDataImportRun.ts
  services/api.ts                # API client functions
```

### Migrations

```
apps/api/prisma/migrations/
  20260224000000_add_data_imports/
  20260224010000_add_import_level_connection/
```
