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
- **Run Tracking**: A run starts with the request that creates it and works in the background, with typed steps, counts, cancel and an optional live view. The import goes on when the browser leaves

### Use Cases

1. **Routine Data Loading**: Upload a monthly export CSV from an ERP system and query it immediately in the Data Agent
2. **Multi-Sheet Excel Workbooks**: Import a workbook with separate sheets for each region, each becoming its own queryable table
3. **Predictable Pipelines**: Scheduled or repeated imports where the schema is known and consistent
4. **Self-Service Analyst Ingestion**: Business users upload their own data without needing AI interpretation

### Current Limitations

- **Formats**: CSV (`.csv`) and Excel (`.xlsx`, `.xls`) only; JSON, Parquet, ORC not supported in this feature
- **100 MB Per File**: Maximum single file size, checked by the web and the API
- **No Preview of Very Large Files**: a file that takes over 40 seconds to look into (a 100 MB workbook) has no preview; its import can still run with the detected settings
- **No Formula Evaluation**: Excel formulas are read as their cached values, not re-evaluated
- **S3 Only**: Azure Blob Storage not supported in the initial version
- **No Incremental Updates**: A new run imports the whole file again. It deletes the earlier run records at once, and replaces the tables only when it ends well ([Re-import](#re-import))
- **No Row Limit**: every row of a CSV file or an Excel sheet is imported ([rows and table names](#rows-and-table-names)). A file that needs more memory than its reader may use fails with `file_too_complex`; no partial table is made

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
│    Step 4: Importing (polled progress)                               │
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
│  DataImportsController (imports, runs: POST /runs starts the run)    │
│           ↓                                                           │
│  DataImportsService (CRUD, runs, pipeline)                           │
│           ↓ job runner, in the background                            │
│  ┌──────────────────────────────────────────────────────────────┐   │
│  │ 4-Step Deterministic Pipeline                                │   │
│  │                                                               │   │
│  │  1: parsing    →  2: converting                              │   │
│  │         ↓                      ↓                             │   │
│  │  3: uploading  →  4: connecting                              │   │
│  └──────────────────────────────────────────────────────────────┘   │
│                                                                       │
│  ImportFileReader → reader process (DataImportsParser)              │
│  DataImportsStreamController (optional live view, starts nothing)   │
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
- **DataImportsStreamController**: optional live view of a run (SSE)
- **DataImportsService**: database access, run lifecycle and the 4-step pipeline
- **LiveImportRunsService**: the claim, progress and sweep of runs, on the [job module](../ARCHITECTURE.md#57-background-jobs)
- **ImportFileReader** and `import-file.worker.ts`: reads files in a process of their own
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

`POST /api/data-imports/runs` creates the run, claimed, and starts it in the background after the request returns. No other request is needed. The pipeline is linear and deterministic. Before each table, and in each write of its progress, the worker proves it still holds the run; one that was cancelled, interrupted or deleted stops there and leaves no files, connection or ready import.

### Steps

| Key | Work | `done` / `total` | Weight |
|-----|------|------------------|--------|
| `parsing` | Read the source file (local cache, else S3); apply delimiter, header row, sheets and ranges | sheets (CSV: 1) | 45 |
| `converting` | Apply the column types; write one Parquet file per table with DuckDB, counting [values that do not fit](#column-types-and-values) | tables; `rowsDone` counts rows | 40 |
| `uploading` | Upload to `data-imports/{importId}/tables/{runId}/{tableName}.parquet` | tables | 13 |
| `connecting` | Create or update the import's `s3` connection (secret access key encrypted with AES-256-GCM) | none | 2 |

The keys are also the run statuses while it runs (`status`, `currentPhase`). The connection, the end of the run and the result of the import are written together: the import is `ready`, or `partial` when some tables failed to convert.

### Run Progress

`progress` of a run is the job view (`JobProgressView`, [job module](../ARCHITECTURE.md#57-background-jobs)) with `kind: "import"` and:

- `rowsDone`: rows converted so far, of all tables.
- `sheetsWithoutData`: sheets that made no table because they have no data ([rows and table names](#rows-and-table-names)); 0 for most runs. They are no failure and no part of the counts of `converting`.
- `unfitValues`: values that the type of their column could not hold, left empty ([column types and values](#column-types-and-values)); 0 for most runs. A job row holds counts only, so which columns is in the import's `outputTables`.
- `steps[]`: `key`, `state`, `done`, `total`, `errorCode`. Counts are written at most once a second, and on every step change.
- `phase`, `tablesDone`, `tablesTotal`, `code`: **deprecated**, kept for older clients. Use `steps` and `errorCode`.

`canCancel` is true while the run is live, `canRetry` after it failed, was cancelled or ended `partial`; a retry is a new run. The job `status` is `running` in every step, `partial` for a `completed` run with a failed step, else the run's own end. An example is in [API.md](../API.md#data-imports).

### Errors

- **Converting** is isolated per table: a failure emits `table_error` (its `error` is always "This table could not be converted."), the other tables continue, and the step ends `failed` with `tables_failed`.
- When no table at all could be converted, or nothing in the file or the chosen sheets has data, the run and the import fail with `no_table_converted`; the message says which.
- When the reader process runs out of memory or stops, the run fails with `file_too_complex` or `file_reader_stopped`.
- When the reader of a run works on its file for more than 30 minutes, the run and the import fail with `file_read_too_slow`, also during conversion (it is not a `table_error`), and the next waiting run starts. The `errorMessage` says: "Reading this file took more than 30 minutes, so the import was stopped. Split it into smaller files and import each one."
- Any other failure fails the run and the import with `import_failed`. The `errorMessage` is one of Knecta's own sentences, never the text of the storage, DuckDB, the file system or the reading library: the missing sheet (`Sheet '<name>' not found in workbook`), "This file could not be read…", "The result of the import could not be saved. Try again.", or else "The import stopped because of a problem on the server. Try again." The log holds ids and the kind of error.

### Reading Files (a process of its own)

SheetJS is synchronous, so every file is read in a child process (`child_process.fork` of `import-file.worker`): the upload, the sheet preview and the run. The API keeps answering meanwhile. A worker thread is not enough: when one large allocation fails in a thread, V8 ends the whole process, the API included. The reader opens the source file in the local cache (`/tmp/data-imports/{importId}/source/`, downloaded from S3 when missing) and gets none of the API's environment except `TZ` and `LD_LIBRARY_PATH`. The run asks it for rows in batches of 1,000, one batch at a time.

- **Memory:** the heap of one reader is 35% of the container's memory (the machine's, without a limit), at least 512 MB and at most 4096 MB. `NODE_OPTIONS` does not change it. When the container itself runs out of memory, the kernel ends the reader before the API (`oom_score_adj` 1000, Linux only).
- **Concurrency:** per API process, one reader for runs and one for previews (upload included). Others wait, so a long import does not hold up an upload; a waiting run shows `parsing`.
- **Time:** the look into a file at upload and a sheet preview take at most 40 seconds, waiting for their turn included, because the proxy ends a request after 60. Over it the reader is killed (`file_read_too_slow`). The reader of a run may work on its file for 30 minutes (not a setting), counted as the time it takes to answer: loading the file, then each batch of rows. Waiting for its turn, the download of the source file, and the Parquet writes and uploads in between do not count. Over it the reader is killed too.
- **End:** the reader is killed (SIGKILL) when its work is done, its time is over (40 seconds for a look, 30 minutes for a run), the run is cancelled, the client of a sheet preview leaves, or the API stops. Only when the API itself is killed does it finish what it is reading first, at most the current sheet of a run or the whole file of a preview.
- **Client gone during an upload:** before the file is stored in S3, nothing is kept. From then on the import is recorded and stays: the look into the file goes on and its result is stored, whether the client is there or not. `parseResult` is `null` until then, and stays `null` when the API stops in between; the import can run without it.
- **Failures:** out of memory is `file_too_complex`, whether V8 aborts (SIGABRT, exit code 134) or the kernel kills (SIGKILL, 137); any other end is `file_reader_stopped`. A sheet preview answers 422 `FILE_TOO_COMPLEX`, `FILE_READER_STOPPED` or `FILE_READ_TOO_SLOW`; a content the reader cannot read is 422 `FILE_UNREADABLE`, a sheet the file does not have 422 `SHEET_NOT_FOUND`.
- **An upload that cannot be read** still answers 201 with the import; its `parseResult` is `{ type, error, errorCode }` (older imports have no `errorCode`):

| `errorCode` | Meaning | What the person can do |
|---|---|---|
| `file_read_too_slow` | The look took over 40 seconds. A run fails with the same code when its reader works for over 30 minutes | Run the import without a preview, or split the file. After a failed run, split the file and import each part |
| `file_reader_stopped` | The reader ended unexpectedly | Run the import |
| `file_too_complex` | Out of memory; a run fails the same way | Split the file and upload the parts |
| `file_unreadable` | Not a readable CSV or Excel file | Check the file, or save it as CSV, and upload it again |

The web says it in `importText.ts` (`fileProblemText`), on the new import page and on the page of a `draft` import. A run without a preview uses the detected delimiter, header and column types, and reads every sheet of an Excel file.

### Re-import

A new run deletes the earlier run records. The import's tables, connection and files stay as they are until the new run ends well; then the connection points at the new run's folder and the replaced files are deleted. A run that fails or is cancelled leaves them, with the import `failed`. Each run writes its own folder, so it never touches another run's files.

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

The result (columns with types [guessed from every row](#column-types-and-values), up to 100 sample rows, row count) is stored in `parseResult`.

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

### Column Types and Values

An import never changes or drops a value without saying so (#1134). These rules are for CSV and Excel alike, and are code in `apps/api/src/common/utils/cell-values.ts`, which both the type guessing and the Parquet writer use.

**A CSV file is read as text.** No value is converted before its column type is applied: `007`, `1,234`, `$5`, `50%`, `=1+1` and dates arrive as written. An Excel cell arrives as the workbook stores it (text, number or boolean).

**The type of a column is guessed from every row**, in the upload preview, the sheet preview and the run. It is the first of these that holds every value that is not empty:

| Type | Every value is |
|------|----------------|
| `BOOLEAN` | `true`/`false`, `yes`/`no` or `1`/`0` |
| `BIGINT` | A whole number without a leading zero, small enough to keep exactly (up to 2^53 - 1) |
| `DOUBLE` | A whole or decimal number without a leading zero that a double reads back the same (a CSV value with an exponent stays text) |
| `TIMESTAMP` | An ISO date and time: `YYYY-MM-DD HH:MM[:SS[.ffffff]]`, `T` or a space, with an optional `Z` or offset |
| `DATE` | An ISO date (`YYYY-MM-DD`), or `M/D/YYYY` (also with `-`) when at least one day above 12 shows that the month comes first; the date must exist |
| `VARCHAR` | Everything else, and a column with no value |

So `007`, a 20-digit code, `31/12/2024`, and `3/4/2024` in a column where no day is above 12 stay text. `INTEGER` can be chosen as an override but is not detected.

**A type chosen by a person** (`config.columns`) is applied without rounding or guessing. A value it cannot hold is written as empty (`NULL`) and counted:

| Chosen type | Holds | Does not hold, for example |
|-------------|-------|----------------------------|
| `BIGINT`, `INTEGER` | Whole numbers within 64 bits, also `7.00`, `1e3`, `007` (as 7) | `2.75`, `N/A` |
| `DOUBLE` | Numbers a double reads back the same | A number with more digits than a double keeps, `1,5` |
| `BOOLEAN` | `true`, `false`, `yes`, `no`, `1`, `0` | `5` |
| `DATE` | ISO dates, `M/D/YYYY` (read month first), a midnight date-time | A time of day, `31/12/2024`, an Excel date cell's serial number |
| `TIMESTAMP` | The forms above, with or without a time; an offset is turned into UTC | `soon`, more than six digits after the second |
| `VARCHAR` | Everything | - |

An empty value is `NULL` and is not counted. The run's `progress.unfitValues` is the total; each column of `outputTables` that lost values has `unfitValues` with its count. Only counts and column names are kept, never a value. The run still ends `completed`; the run card says how many values were left empty, and the Tables tab of the import names the columns.

Reading a CSV file of 100 MB (1.38 million rows, 8 columns) with type guessing took 13 s and a peak of 1.9 GB in the reader process, and its preview 8.5 s (4-core, 15 GB machine, so a reader heap of 4 GB). At the production container limits the heap is much smaller: about 896 MB at 2560M and 537 MB at 1536M. There, an 8-column CSV of 30 MB loads (before type checking kept every value, it failed too) and one of 60 MB fails; an `.xlsx` up to 21 MB (200,000 rows) loads. A reader heap too small for a file fails it with `file_too_complex`.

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
  tableName?: string;   // ^[a-z][a-z0-9_]*$, max 63; default: from the sheet name (see Rows and Table Names)
  range?: { startRow: number; endRow?: number; startCol: number; endCol?: number }; // 0-based
  hasHeader: boolean;   // default: true
  columns?: Array<{ sourceName: string; outputName: string; outputType: string; include: boolean }>;
}
```

A run without any sheet configuration imports every sheet.

### Rows and Table Names

A run reads every row of each sheet, or of its range. Blank rows at the end are left out, in the run and in the sheet preview: a sheet formatted down to its last row otherwise counts up to a million empty rows. Blank rows between data rows are kept. `rowCount` in the sheet inventory is the size of the sheet's used area, so it can be larger than the number of rows imported.

A sheet without a value, also one that only has formatting, or a chosen range without one, makes no table. That is no failure: the run completes with the other sheets, and `progress.sheetsWithoutData` counts the ones left out. The inventory gives a sheet without a value 0 rows and 0 columns. A sheet with only a header row makes a table with no rows.

Each sheet gets its own table, also when names collide (`tablesOfSheets` in `data-imports.parser.ts`):

- The default name is the sheet name in lower case, with `_` for spaces; other characters than `a-z`, `0-9` and `_` are removed, as are `_` at both ends, and it is cut to 63 characters. A sheet name with nothing left (no letter `a-z` or digit) gives `sheet`.
- When two sheets would get one name, a `tableName` the person chose wins over a default; otherwise the earlier sheet keeps it (in the order of `config.sheets`, else of the workbook).
- The others get `_2`, `_3` and so on, within 63 characters. A suffix never takes the name another sheet asked for. Two equal chosen `tableName`s are treated the same way: the second gets the suffix.

A CSV file makes one table, named from the import's name by the same rule, or `data`.

Every import in an API response (upload, list, get, update) carries `plannedTables`: the tables a run would make with the saved configuration, with their final names, as `{ tableName, sheetName? }` (`sheetName` is absent for CSV). Without a choice of sheets it lists all of them. A sheet with 0 rows in the inventory is not listed, but counts in the naming as it does in a run, so it changes no other name; an empty chosen range is only found by the run. It is `null` when the sheets of an Excel file are not known (the file is still looked into, or could not be read).

### Live Preview

`ExcelSheetSelector` calls `POST /api/data-imports/:id/preview` with the sheet, range and header choice; nothing is stored.

### Excel Output

Each selected sheet produces one Parquet file, `data-imports/{importId}/tables/{runId}/{tableName}.parquet`, a table of the import's connection.

---

## SSE Streaming

`POST /api/data-imports/runs/:runId/stream` is an optional live view of a run. It starts nothing and nobody needs it: `GET /api/data-imports/runs/:runId` says the same. It needs `data_imports:read`, and any number of clients may attach. The route uses `POST` with a `fetch()` stream reader because it needs the JWT header.

### Event Types

| Event | `data` | Description |
|-------|--------|-------------|
| `progress` | the run, as `GET runs/:runId` returns it | First, and after each change |
| `phase_start` | `phase`, `tableCount?` | A step begins |
| `phase_complete` | `phase` and a count | The step ended |
| `table_start` | `tableName`, `index`, `total` | Conversion of a table starts |
| `table_complete` | `tableName`, `rowCount`, `index`, `total`, `percentComplete` | Table converted |
| `table_error` | `tableName`, `error` (a fixed sentence) | Table failed; others continue |
| `run_complete` | `importId`, `runId`, `status`, `totalTables`, `totalRows`, `totalBytes` | The run completed; last event |
| `run_error` | `code`, `message` | The run failed or was cancelled; last event |

`phase_*` and `table_*` come only when the API process that serves the stream is the one doing the import, and are not replayed. `progress` and the last event are read from the database (at least every 2 s), so they work from any process. A run that has ended sends only its last event. A stream that ends without one says nothing about the run: poll it.

`run_error` is `{ type: "run_error", data: { code, message }, timestamp }`. The codes:

| `code` | Meaning |
|--------|---------|
| `import_failed` | A step of the pipeline failed; `message` is one of the sentences of [Errors](#errors) |
| `no_table_converted` | None of the tables could be converted, or there is no data to import |
| `file_too_complex` | Reading the file needs more memory than its reader may use |
| `file_reader_stopped` | The reader process stopped unexpectedly |
| `file_read_too_slow` | The reader worked on the file for more than 30 minutes |
| `cancelled` | The run was cancelled, or is gone (deleted or replaced) |
| `interrupted` | The run was ended because its process stopped working on it |
| `abandoned` | A `pending` run of an earlier version was never started |

### Event Format

```
event: phase_start
data: {"type":"phase_start","data":{"phase":"parsing"},"timestamp":"2026-02-23T10:02:05.000Z"}
```

A comment line (`: keep-alive`) is sent every 30 seconds. The proxy needs a long-timeout, unbuffered location for the stream: `infra/nginx/nginx.conf` and, for the VPS deployment, `infra/deploy/knecta.conf` ([DEPLOY.md](../../infra/deploy/DEPLOY.md#data-import-streaming-location-818)).

### Disconnects and Cancel

Closing the stream, a reload or a network loss changes nothing: the run goes on.

Only `POST /api/data-imports/runs/:runId/cancel` stops a run. It ends the run as `cancelled` and its waiting import as `failed` ("Cancelled") at once. A worker in the same process stops immediately, also while it reads the file; one in another process stops at its next write or sign of life. No connection is saved, and the worker deletes the files it uploaded.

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

A new run deletes the import's earlier run records, so an import keeps at most one run. The import is `importing` while its run is live. `pending` is a run status only on rows from earlier versions.

At most one run of an import is live (`pending` or in a step). `POST /runs` locks the import row while it checks this and creates the run, so of two requests at once one gets 409.

---

## API Endpoints

All endpoints require a valid JWT Bearer token. RBAC is enforced per endpoint, and every route on an import or a run answers only its [creator and administrators](#ownership-scoping). Responses are wrapped as `{ "data": ... }`; the examples below show the content of `data`.

### Base URL

```
/api/data-imports
```

---

### POST /api/data-imports/upload

Upload a CSV or Excel file to create a new import record. Once the file is stored the import is kept, also when the client leaves or the file cannot be read within 40 seconds; then `parseResult` has `error` and `errorCode` ([Reading files](#reading-files-a-process-of-its-own)). The file is stored in S3 and the backend auto-detects CSV properties or enumerates Excel sheets to populate the initial `config` and `parseResult`.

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
  "plannedTables": [{ "tableName": "q1_sales", "sheetName": "Q1 Sales" }],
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

List imports: your own; an administrator sees all.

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

Get a single import by ID including full config, parseResult, outputTables and `liveRun`: its live run, as `GET runs/:runId` returns it, or `null`. The items of the list carry it too.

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

`limit` is 1-200 (default 50). 422 `FILE_TOO_COMPLEX` or `FILE_READER_STOPPED` when the [reader process](#reading-files-a-process-of-its-own) fails, `FILE_READ_TOO_SLOW` after 40 seconds. 422 `FILE_UNREADABLE` when the file is not a workbook that can be read, and 422 `SHEET_NOT_FOUND` when it has no such sheet.

**Response**: `201 Created` with `columns` (`name`, `detectedType`), `rows`, `totalRows` and `detectedTypes`. The types are guessed from every row of the sheet or range, not only from the `limit` rows returned.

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

Delete an import, its runs and its S3 files; a live run is stopped. Its connection is deleted too when you own it (administrators own every connection) and no semantic model uses it. A connection with another owner stays.

**Permission required**: `data_imports:delete`

**Response**: `204 No Content`

---

### POST /api/data-imports/runs

Create a run and start it in the background; no other request is needed. The import becomes `importing`. 409 `IMPORT_RUN_IN_PROGRESS` while a run of the import is live (`details.runId`), or while the import is `importing`; the live run is not touched. 404 for an unknown import. It deletes the earlier run records; the tables, connection and files stay until the new run ends well ([Re-import](#re-import)).

**Permission required**: `data_imports:write`

**Request Body**:

```json
{
  "importId": "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
}
```

**Response**: `201 Created` with the run, already in `parsing` ([example](../API.md#data-imports)).

---

### GET /api/data-imports/:id/runs

List all runs for a specific import, ordered by creation date descending.

**Permission required**: `data_imports:read`

**Query Parameters**: `page`, `pageSize` (same defaults as list endpoint)

**Response**: `200 OK` — paginated list of run records.

---

### GET /api/data-imports/runs/:runId

Get a single run by ID with its [progress](#run-progress). Poll it to follow a run.

**Permission required**: `data_imports:read`

**Response**: `200 OK` with the run ([example](../API.md#data-imports)). 404 for an unknown run.

---

### POST /api/data-imports/runs/:runId/cancel

Cancel a live run. The run and its waiting import end at once, and no connection is saved ([Disconnects and Cancel](#disconnects-and-cancel)). 404 for an unknown run, 409 `IMPORT_RUN_NOT_LIVE` for one that has ended.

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

Optional live view of a run as Server-Sent Events. It starts nothing. 404 for an unknown run; a run that has ended answers with its last event. See [SSE Streaming](#sse-streaming).

**Permission required**: `data_imports:read`

**Response**: `200` `text/event-stream`

---

## RBAC Permissions

### Permission Definitions

| Permission | Description |
|-----------|-------------|
| `data_imports:read` | View import records, run history and preview data; watch a run |
| `data_imports:write` | Upload files, update config, create and cancel runs |
| `data_imports:delete` | Delete import records and run records |

### Role Assignments

| Permission | Admin | Contributor | Viewer |
|-----------|-------|-------------|--------|
| `data_imports:read` | Yes | Yes | Yes |
| `data_imports:write` | Yes | Yes | No |
| `data_imports:delete` | Yes | Yes | No |

### Ownership Scoping

An import, its preview and its runs are visible to the person who created the import (`createdByUserId`) and to administrators, on every route. Anyone else gets the 404 of an unknown id, also for a run id, and the list leaves it out. The `data_imports` permissions are needed as well. An import is not a shared item and cannot be shared. The routes declare no `access`: `data-imports.service.ts` checks it.

What a run makes is shared through its **connection**, not through the import:

- A new connection is owned by the person who ran the import and is private. An existing one keeps its owner.
- Others reach the data by a grant on that connection ([ACCESS-CONTROL](ACCESS-CONTROL.md#data-imports)).
- `connectionId` and `connection` of an import are `null`, and `outputTables[].connectionId` is left out, for a caller who has no access to the connection any more.
- `connection.options` is `null` except for administrators: the connection signs in to Knecta's own storage, so only administrators see its host, account and options or change its settings.

The connection a data import made signs in to Knecta's own storage: only administrators change its settings ([DATABASE-CONNECTIONS.md](DATABASE-CONNECTIONS.md#changing-settings)). Its name and description stay open.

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
  │  (run created and started by POST /runs)
  ▼
importing
  │
  ├──→ ready     (all tables successfully produced)
  ├──→ partial   (some tables failed, others succeeded)
  └──→ failed    (the run failed or was cancelled)
       │
       │  (user creates new run after fixing config)
       └──→ a new run, ending in ready, partial or failed again
```

### Run Status

```
parsing      (set by POST /runs)
  ▼
converting
  ▼
uploading
  ▼
connecting
  │
  ├──→ completed   (all tables, or some when others failed to convert)
  └──→ failed      (the run failed)

(from any live state)
  └──→ cancelled   (user cancels via POST /cancel)
```

### Interrupted and abandoned runs (#819)

The process that runs an import renews `heartbeat_at` every 20 s. Every API process sweeps at start-up and every 30 s. It ends a run, and its `pending` or `importing` import, as `failed`:

- `interrupted`: a running run without a heartbeat for 2 minutes, or, with no heartbeat at all (from an earlier version), without an update for 60 minutes.
- `abandoned`: a `pending` run, as earlier versions created it, that was not started within 10 minutes.

The code is in `progress.errorCode` (and the deprecated `progress.code`), the step that was running is `failed` with it, and `errorMessage` holds the sentence. On SIGTERM or SIGINT a process ends its own runs as `interrupted` at once. A maintenance command, which has no server, sweeps nothing. An ended run is not overwritten: a worker that was only slow saves no connection. Each one is audited as `data_import.run_interrupted` with no actor (`runId`, `importId`, `code`). The work is not resumed: start a new run, which also deletes any files the stopped one left.

---

## Frontend Components

### Pages

| Page | Route | Description |
|------|-------|-------------|
| `DataImportsPage` | `/data-imports` | Paginated list with search and status filter |
| `NewDataImportPage` | `/data-imports/new` | 4-step wizard: Upload File, Configure, Review & Name, Importing |
| `DataImportDetailPage` | `/data-imports/:id` | Overview with the tabs Tables and Config |

![The Data Import list with search, a status filter and three imports showing file, type, status, rows and size](../ux/screenshots/web-data-imports-desktop-dark.png)

![An import at step 2 of 4: the percentage, the four steps with tables and rows converted, and Cancel the import](../ux/screenshots/web-data-import-running-desktop-dark.png)

**Screenshots** (dark and light, desktop and phone): `docs/ux/screenshots/web-data-import-*.png`: `running`, `running-again` (over earlier tables), `connection-lost`, `partial`, `failed`, `cancelled` and `done`.

### Component Reference

All in `apps/web/src/components/data-imports/`: `DataImportFileUpload` (drag and drop), `CsvConfigPanel`, `ExcelSheetSelector`, `ImportPreview`, `ImportProgressCard` (progress, lost connection, Cancel, Try again and outcome of the followed run), `DataImportStatusChip`. The words and step titles of a run are in `importText.ts`.

### Table Names on Screen

The Review step of an Excel import (`ImportPreview`) and the Tables tab of an import's page (`DataImportDetailPage`) show each table's final name with "From sheet “…”" below it. The Review step takes the names from `plannedTables` of the saved import. `ExcelSheetSelector` proposes no name derived from the sheet: a blank table name field leaves the naming to the API ([rows and table names](#rows-and-table-names)).

For each Excel table, the Review step also shows the columns, column count, row count and sample rows taken from the sheet preview for the chosen range and header option (`useSheetPreviews`). While that preview is loading, has failed or has no data, the step says so and shows no invented count.

### Hooks

| Hook | Description |
|------|-------------|
| `useDataImports` | List, get and delete imports |
| `useDataImportRun` | Create or follow a run: polls it until it ends, cancels |
| `useSheetPreviews` | Preview each sheet of an Excel import for its range and header option; drops an outdated answer |

### Following a Run

`useDataImportRun` polls `GET /api/data-imports/runs/:runId` (`usePolling`) for the whole life of a run; the run needs nothing from the page to go on, and `ConnectionNotice` shows when several polls fail. A 409 `IMPORT_RUN_IN_PROGRESS` on create (or no answer) makes the page follow the run that is already live.

`DataImportDetailPage` follows the import's live run, whoever started it, so a reload shows its progress. Once a run has started, `NewDataImportPage` puts `?import=<id>` in its address (replaced, not pushed); opening that address, as a reload does, goes to `/data-imports/<id>`. A person without `data_imports:write` only watches. A run that ended short stays on its card with the reason and "Try again"; Cancel is on the progress view and asks first (`useConfirm`).

---

## Security

### File Upload Validation

Checks before the upload to S3:

1. **Extension**: `.csv`, `.xlsx`, `.xls`
2. **Size**: at most 100 MB (the multipart limit and the service)
3. **MIME type**: an unexpected type is logged, not rejected

This is the data import's own upload path. The storage upload limits (`MAX_FILE_SIZE`, `ALLOWED_MIME_TYPES`) and content detection do not apply to it.

The S3 keys are `data-imports/{importId}/source/{fileName}` (the original file name) and `data-imports/{importId}/tables/{runId}/{tableName}.parquet`.

### S3 Credential Security

The connection written in the last step stores the S3 secret access key encrypted with AES-256-GCM using the same `ENCRYPTION_KEY` environment variable as the Database Connections feature. Credentials are decrypted only at query time within the API process — they are never returned in API responses.

### Authentication and Authorization

- All endpoints require a valid JWT Bearer token (`Authorization: Bearer <token>`)
- RBAC is enforced at the NestJS guard layer using the `@Auth({ permissions: [...] })` decorator
- An import is visible to its creator and administrators only (see [Ownership Scoping](#ownership-scoping))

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
  live-import-runs.service.ts    # claim, progress and sweep of runs
  import-run-view.ts             # steps and the run as the API shows it
  import-file-reader.service.ts  # starts, limits and stops the process that reads a file
  import-file.worker.ts          # that process
  data-imports.parser.ts
  data-imports.types.ts
  dto/                           # create-import, update-import, import-query, preview-request, create-run, run-query
apps/api/src/common/utils/duckdb-writer.ts   # Parquet writing
apps/api/src/common/utils/cell-values.ts     # column types: guessing and conversion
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
    ImportProgressCard.tsx
    DataImportStatusChip.tsx
    importText.ts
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
