# Sample data

An administrator installs the Adventure Works sample from **Administration > Sample data** (`/admin/settings/sample-data`) to try Knecta, and removes it again (#1007). The code is in `apps/api/src/sample-data/`. The routes are in [API.md](../API.md#sample-data).

![The Sample data page after an install, with links to the connection, the semantic model and the ontology, dark](../ux/screenshots/web-admin-sample-data-ready-desktop-dark.png)

## What it creates

| Thing | Name | Notes |
|---|---|---|
| Database | `knecta_sample_adventureworks`, schema `main` | On Knecta's own PostgreSQL server; 13 tables |
| Login | `knecta_sample_adventureworks_ro` | Reads only; a random password, stored only in the connection (encrypted) |
| Connection | `Adventure Works (sample)` | Uses that login |
| Semantic model | `Adventure Works (sample)` | 14 tables (`datasets`), 12 relationships, 12 metrics |
| Ontology | `Adventure Works (sample)` | Available in the Data Agent |
| Verified questions | 40 | On that ontology |

The data, the model and the questions are those of the [Adventure Works example kit](../../examples/adventure-works/README.md). `apps/api/src/sample-data/adventure-works/` holds copies of the kit's `semantic-model.yaml`, `verified-queries.yaml` and `NOTICE.md`, and a TypeScript copy of its table list (test `same-as-example.spec.ts`). The data is not in Knecta: the install downloads 13 files (about 21 MB) from `raw.githubusercontent.com`, at a pinned commit of `microsoft/sql-server-samples` (MIT).

The only change to the shipped model is the database name: `adventureworks` becomes `knecta_sample_adventureworks`, also inside the query of the quota table.

Everything is made as the administrator who asked. The model goes through the code of "A new model from a file". The questions go through `VerifiedQueriesController`, the code of the verified-query endpoint. No chat model is called. The embeddings of the ontology and the questions use a small amount of the OpenAI key.

## Install steps

An install and a removal are [background jobs](../ARCHITECTURE.md#57-background-jobs) (type `sample_data`) on the one row of `sample_data_installs`. The page polls `GET /api/sample-data`.

| Step | What it does |
|---|---|
| `download` | Downloads the 13 files into a new temporary folder and checks each SHA-256 |
| `verify` | Reads every file: rows, columns and values |
| `create_database` | Creates the database and marks it |
| `load_data` | Loads the tables, keys and foreign keys in one transaction, then `ANALYZE` |
| `create_connection` | Creates the login and the connection, checks that the login cannot write, and tests the connection |
| `create_model` | Creates the semantic model |
| `build_ontology` | Builds the ontology and checks that every table and field has an embedding |
| `add_questions` | Adds the verified questions |

Nothing is created before all 13 files are downloaded and checked. The temporary folder is deleted when the steps end, also after a failure; a process that is killed leaves it in the temporary folder of the API container.

## States

| `state` | Meaning |
|---|---|
| `not_installed` | There is no row |
| `installing` | An install runs |
| `ready` | An install ended well. `complete` says whether everything is there |
| `failed` | The last install or removal failed |
| `removing` | A removal runs |

`complete` is true when the state is `ready`, the ontology is `ready` and all 40 questions are on it. A question is matched by its text (spaces around it and case are ignored). So a ready sample is no longer complete after a person deletes the ontology, or deletes or rewords a question. **Finish installing** then adds what is missing.

## Without an OpenAI key

The ontology and the questions need embeddings, so `OPENAI_API_KEY`. Without it, the data, the connection and the semantic model are installed. `build_ontology` and `add_questions` are skipped (`embeddings_unavailable`), the job ends `partial`, the state is `ready` and `complete` is false. Set the key, restart the API, and select **Finish installing**.

Asking a question also needs an LLM provider. The install does not.

## At the daily token cap

The embeddings count toward the [daily cap](AI-USAGE.md#daily-caps) of the administrator who installs, as `ontology_build` and `verified_queries`.

- **At the start:** 429 `TOKEN_BUDGET_EXCEEDED`, and nothing is created. Not when nothing is left to embed, or without an OpenAI key.
- **During the install:** `build_ontology` or `add_questions` fails with `TOKEN_BUDGET_EXCEEDED`, and so does the job. What was made stays. **Try again** is off until the budget is open again; then it goes on. An ontology whose build stopped at the cap is built again from the start; the questions already added stay.
- **A removal** is never refused for it.

## Going on after a failure or a crash

Each thing that is made is written to the row at once. **Try again** (or **Finish installing**) starts a new install that goes on from there.

- When the data was loaded and the database is still ours, `download`, `verify`, `create_database` and `load_data` are skipped (`unchanged`). Otherwise the schema is dropped and loaded again.
- The connection gets a new password each time. A new name that a person gave it stays; its address and login are set again.
- A semantic model that is there is not touched. An ontology that is ready and fully embedded, and whose last build did not stop at the daily cap, is not touched; otherwise it is rebuilt. A question that is there is left alone. A person's edits to the model or the ontology are never overwritten.
- A connection, model or ontology made just before a crash, and not yet written to the row, is found again. The connection is found by its server, database and login. The model and the ontology are found by name, by what they are built on, by the same person and by the time of that install.

A process that stops leaves the job `failed` with `interrupted`. It is not resumed by itself. A job cannot be cancelled.

## Whose database it is

The database is written to or dropped only when **both** are true:

1. the row has `database_owned`, written before the database is created, and
2. the database has the comment `Knecta sample data <row id>`.

The login has the same comment, and is created together with it in one transaction.

One case has no comment: the process stopped between creating the database and marking it. A database without a comment then counts as ours only when the row has `database_owned`, no data was ever loaded, and the database is empty.

**A foreign database or login** (same name, not ours) is never changed. `POST /api/sample-data/install` answers 409 `DATABASE_EXISTS`, and the page says so before the install. Rename or delete it on the PostgreSQL server, then select **Check again**. A removal leaves it where it is.

## Removal

**Remove** deletes for good:

- the ontology, with its verified questions and **every person's chats on it**;
- the semantic model, with every change made to it;
- the connection;
- the database and its login.

The steps are `delete_ontology`, `delete_model`, `delete_connection` and `drop_database`. A step with nothing to remove is skipped (`nothing_to_delete`). What a person renamed is still removed. After the last step the row is deleted and the state is `not_installed`.

Before anything is removed, the request is refused when:

| Code (409) | Why |
|---|---|
| `SAMPLE_DATA_IN_USE` | Another semantic model uses the connection, or another ontology uses the model. `details` names them |
| `RUN_IN_PROGRESS` | A semantic model run on it is live |
| `BENCHMARK_RUNNING` | A benchmark on the ontology is queued or running |
| `SAMPLE_DATA_BUSY` | An install or a removal runs, or the ontology is being built |

A failed removal can be asked again and goes on. A failed install can be removed.

## Privileges

The database user of Knecta (`POSTGRES_USER`) needs `CREATEDB` and `CREATEROLE`, or to be a superuser. When it lacks one, nothing is created: the page and the 409 `INSUFFICIENT_PRIVILEGE` give the SQL a PostgreSQL administrator runs first, for example:

```sql
ALTER ROLE "knecta" CREATEDB;
ALTER ROLE "knecta" CREATEROLE;
```

Do not create the database by hand: it would not be ours, and the install would be refused.

The read-only login is created `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION`, with `default_transaction_read_only = on`, `CONNECT` on the database and `SELECT` on the tables of schema `main` only. `CONNECT` and other database rights are revoked from `PUBLIC`. If it was given more rights since (`BYPASSRLS` included), a new install stops with `insufficient_privilege` and leaves it unchanged.

## Error codes

`errorCode` of the view, and of the failed step:

| Code | Meaning |
|---|---|
| `download_failed` | GitHub could not be reached, or the transfer was cut off |
| `checksum_mismatch` | A file is not the expected one, or is too large |
| `row_count_mismatch` | A file does not have the expected rows, columns or values |
| `insufficient_privilege` | PostgreSQL refused a statement |
| `database_exists` | The database or login is not ours |
| `login_can_write` | The read-only login could write |
| `model_name_taken` | Another semantic model has the name of the sample |
| `model_refused` | The semantic model could not be created |
| `embeddings_incomplete` | A table, field or question could not be embedded |
| `ontology_failed` | The ontology could not be built |
| `questions_refused` | A verified question was refused |
| `in_use` | A removal step found something that still uses it |
| `TOKEN_BUDGET_EXCEEDED` | The administrator who started the install reached their daily token cap |
| `interrupted` | The API stopped while the job ran |
| `internal` | Anything else, for example a connection test that failed |

A `POST` can also be refused with 409 `SEMANTIC_MODEL_NAME_TAKEN`, when the model must be created and another has its name, or with 429 `TOKEN_BUDGET_EXCEEDED`.

## Permissions and audit

`GET` needs `system_settings:read`. Installing needs `system_settings:write`, `connections:write`, `semantic_models:write` and `ontologies:write`. Removing needs `system_settings:write`, `connections:delete`, `semantic_models:delete` and `ontologies:delete`. Admin has them.

Audit events (`targetType` `sample_data`): `sample_data.installed`, `sample_data.install_failed` and `sample_data.removed`, with ids, codes and counts only. A job ended as `interrupted` writes none, and neither does a failed removal. Logs, rows and audit never hold SQL, a question, a password or a value.

No MCP tool and no Data Agent code reaches the sample data.

## Limits

- Only on Knecta's own PostgreSQL server, under the fixed names above. Two deployments that share a server cannot both install it: the second is refused with `DATABASE_EXISTS`.
- The API must reach `raw.githubusercontent.com`.
- The ontology and the questions need `OPENAI_API_KEY`.
- The mark holds the id of the row. If Knecta's database is reset or restored without that row, the sample database counts as foreign: drop it and its login by hand.

For another PostgreSQL server, a server without access to GitHub, or to run each step by hand, use the [example kit](../../examples/adventure-works/README.md).
