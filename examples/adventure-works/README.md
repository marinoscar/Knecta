# Adventure Works example

Load Microsoft's Adventure Works sample into PostgreSQL, give Knecta a reviewed semantic model and verified questions, and run your first benchmark on your own ontology.

**Only want to try Knecta?** An administrator can install this sample from **Administration > Sample data**, and remove it there ([spec](../../docs/specs/SAMPLE-DATA.md)). Use this command-line kit instead when the data belongs on another PostgreSQL server, when the Knecta server cannot reach GitHub, or when you want to run each step by hand, for example for benchmarks.

## What you get

- **13 tables** of sales and product data.
- **A reviewed semantic model** (`semantic-model.yaml`): 14 tables, 12 relationships, 12 metrics. One table, `salesperson_quota_performance`, is made from a query (a `dataset` in the files).
- **40 verified questions** (`verified-queries.yaml`): 31 name no date, 9 name a fixed year or quarter.
- **A benchmark:** an ontology with verified questions is a benchmark suite.

Loading the data, connecting it and getting the model in (steps 1 to 3) need no LLM key. Adding the questions (step 5) and running the benchmark (step 6) do.

## What you need

- Node 24 or later, and `psql`.
- A PostgreSQL server that the Knecta API can reach, where you can create a database and a role.
- A running Knecta with:
  - an LLM provider (**Administration > LLM providers**);
  - `OPENAI_API_KEY` set in the API's environment. Knecta makes its embeddings with OpenAI, and a verified question cannot be saved without them.
- An **Admin** account. Only Admin can run benchmarks by default (`benchmarks:run`). The other steps need `connections:write` and `connections:test`, `connections:read`, `semantic_models:write`, `ontologies:read` and `ontologies:write`.

Run all commands from this folder:

```bash
cd examples/adventure-works
```

Add your usual `-h`, `-p` and `-U` options to `createdb` and `psql` if the server is not local.

## 1. Load the data

The database name must be `adventureworks`: the semantic model names it, also inside the query of the quota table.

```bash
createdb adventureworks
node build-sql.mjs --out adventure-works.sql
psql -d adventureworks -f adventure-works.sql
```

`build-sql.mjs` downloads 13 files (about 22 MB) and checks each one by SHA-256 and row count. When one is wrong, it writes nothing. The SQL file loads everything into schema `main` in one transaction, and stops if a table exists already.

**Offline, or behind a proxy that Node does not use:** download the files listed in `lib/tables.mjs` into a folder, then run `node build-sql.mjs --out adventure-works.sql --from <folder>`.

Then create a read-only login for Knecta:

```bash
psql -d adventureworks <<'SQL'
CREATE ROLE knecta_reader LOGIN PASSWORD '<choose one>';
GRANT CONNECT ON DATABASE adventureworks TO knecta_reader;
GRANT USAGE ON SCHEMA main TO knecta_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA main TO knecta_reader;
SQL
```

## 2. Create the connection

In Knecta, open **Connections > New connection**:

| Field | Value |
|---|---|
| Connection Name | `Adventure Works` |
| Database Type | PostgreSQL |
| Host, Port | your server, as the Knecta API reaches it |
| Database Name | `adventureworks` |
| Username, Password | `knecta_reader` and the password you chose |

Select **Test connection**, then **Save**.

With the name `Adventure Works` and the database `adventureworks`, step 3 can preselect your connection. With another name, you choose it there.

## 3. Get the model in

This needs no LLM key and spends no tokens. Your user needs `semantic_models:write` and `connections:read`.

1. Open **Semantic models** and select **From a file**.
2. Choose `semantic-model.yaml`. The name is filled in as `Adventure Works`.
3. Select **Dry run**. The first time, the dialog asks **Which connection is each source?** The file has two names, `adventureworks` and `adventure-works`. Both are the connection `Adventure Works` and the database `adventureworks`. Check what is preselected.
4. Select **Dry run** again. Nothing is saved yet. Expect 14 tables, 12 relationships and 12 metrics.
5. Select **Create model**.

The database must be named `adventureworks`: the query of the quota table names it, and a query is never rewritten.

Imported elements show as **Needs review**. They are part of the model and the ontology uses them, so accepting them is optional. To accept them:

- **Tables** tab: **Accept all**, then **Accept** in the dialog. This accepts tables and fields.
- **Relationships** and **Metrics** tabs: open each one and select **Accept**. The bulk buttons there take only elements whose checks have run, and an import runs none.

## 4. Build the ontology

1. **Ontologies > New ontology**.
2. Enter a name, keep **From a semantic model**, choose the `Adventure Works` semantic model, and select **Create ontology**.
3. Wait until it is ready. Copy the ontology id from the page address: `/ontologies/<id>`.

## 5. Add the verified questions

Create a token in **Settings > Access tokens > Create token**. It is shown once.

```bash
export KNECTA_URL=https://knecta.example.com   # your Knecta address
export KNECTA_PAT=pat_...                      # your token

node import-queries.mjs --ontology <id> --dry-run   # writes nothing
node import-queries.mjs --ontology <id>
```

Knecta checks each query and runs it once as a dry run. The last line should be:

```text
40 added, 0 already there, 0 refused.
```

You can run it again: a question that is there is skipped.

## 6. Run a benchmark

**A benchmark spends model tokens.**

1. Open **Administration > Benchmarks**. Your ontology is listed under **Your ontologies** as **Available**.
2. Select **New benchmark**, enter a name and choose your ontology as the suite.
3. Choose the provider and model of the arm. Set **Trials per question**: the default of 3 gives 120 trials, 1 gives 40.
4. Read **Before you start**: trials, estimated spend and estimated time.
5. Select **Start ... trials** and confirm.

As a guide, Knecta's own estimate for 40 trials with `gpt-4o` was 3.30 to 4.38 US dollars and 35 to 51 minutes. This is an estimate, not a measured run.

An ontology suite has no schema-only control arm and no component checks.

**Optional:** on the ontology's **Doctor** tab, select **Run check-up**, then **Full examination**. It runs read-only queries on your database and calls no model.

## Asking your own questions

- The data runs from 2011-05-31 to 2014-06-30. Knecta counts "last quarter" from today, so name the period.
- Only 2012 and 2013 are complete years.
- Salespeople are IDs; the data here has no names for them.
- The `productline`, `class` and `style` codes keep the trailing spaces of the source (`'R '`).

## Reading the score

- Compare scores only while model, questions and data are the same. A changed question gives the suite a new version; a changed model or changed data does not.
- AI models know this sample. It is good for demos and for catching regressions, not a proof of accuracy.
- No paid benchmark has been run on this kit yet.

## Check the load

| Question | Answer |
|---|---|
| Sales orders in total | 31,465 |
| Total net sales revenue | 109,846,381.40 |
| Overall quota attainment rate | 0.8409 |
| Salespeople who ever met a quota | 280 (5 times) and 283 (3 times) |

## The sample

The kit pins commit `b062f2c734cf77257c3d1f41860f7e7d857cd1a7` (February 2023) of Microsoft's `sql-server-samples`. The current files of that repository have shifted dates (the first order is in 2022), so the questions and their answers would not match. Source, changes and licence: [NOTICE.md](NOTICE.md).

## Clean up

1. Delete the ontology, then the semantic model, then the connection.
2. Drop the database and the login:

```bash
dropdb adventureworks
psql -d postgres -c 'DROP ROLE knecta_reader;'
```
