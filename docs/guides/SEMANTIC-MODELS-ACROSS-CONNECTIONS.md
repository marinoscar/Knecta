# Semantic models across several connections

This guide is for the person who builds a semantic model over more than one connection and asks questions of it: what you choose in the wizard, how Knecta relates tables of different connections, how you review the result, and what the Data Agent will and will not do with it.

The whole path from a connection to an answer is in [how Knecta fits together](HOW-KNECTA-FITS-TOGETHER.md). When you connect a concept to a table, the table chooser groups the tables by connection and filters by it when the model reads two or more.

Reviewing is covered in [reviewing a semantic model](SEMANTIC-MODEL-REVIEW.md) and adding by hand in [authoring a semantic model](SEMANTIC-MODEL-AUTHORING.md). The technical reference is [`SEMANTIC-MODELS.md`](../specs/SEMANTIC-MODELS.md#sources-of-a-model-638).

## When to use it

Use one model over several connections when your questions need data that is stored apart, for example orders in one PostgreSQL database and customers in Snowflake, or a warehouse table and files in a data lake.

A model lists the **sources** it reads. A source is one database of one connection. A connection can be used by several models.

If no question will ever need two of the connections together, separate models are simpler.

## Before you start

- Generating needs the permissions `semantic_models:generate` and `connections:read`. Making a new connection needs `connections:write`.
- Test each connection first. An untested connection says so on its card, with **Test it**, and a run on it is refused.
- Tables can be read from PostgreSQL, Snowflake, S3 and Azure Blob connections, and from data imports. MySQL, SQL Server and Databricks connections are greyed and cannot be opened.
- The database is optional on a connection. It is a default, not a limit: every database the login can read is offered, and the saved one is marked **default**. To limit what Knecta reads, limit the login in the warehouse.
- A model always reads at least one table. A model with no connection is not supported.

## 1. Name, context and connections

Open **New semantic model**. It has five steps: **Name**, **Context**, **Connections**, **Tables** and **Generate**. Knecta saves what you enter as a draft, so you can leave and go on later, also on another device. A draft is deleted 7 days after its last change.

**Name.** **Model name** is required (at most 255 characters) and must not already be used. **Short description** is optional (at most 1,000 characters); without one the agent writes it.

**Context.** What you tell the agent about your business. It is optional (**Skip for now**), but it matters more with several connections, because it is often the only place that says how they relate. **Insert outline** adds the headings Business, How the connections relate, Rules and Ignore. For example:

<img src="../ux/screenshots/web-semantic-model-wizard-context-desktop-dark.png" alt="The Context step: the generation context editor with its size meter and a panel about what to write" width="100%">

```markdown
## How the connections relate
orders.customer_no in the sales database is crm.customers.customer_number.
"status" means order status in sales and account status in the CRM; do not link them.
```

Name both sides, as table and column. A statement that names only one side cannot become a relationship candidate. You can also say that two columns are different things.

- The context has no length limit of its own. **Add files** takes PDF, Markdown, text, CSV, YAML, JSON and SQL files (see [the review guide](SEMANTIC-MODEL-REVIEW.md)).
- One request can carry at most 20 MB of text. A larger one is refused with `PAYLOAD_TOO_LARGE`.
- The size meter shows **About N tokens** (characters divided by four). When Knecta knows how much the model can read at once, it also shows the share. That is so for many Anthropic API and OpenAI API models, and for any model with a [context window stated on it](AI-MODELS.md#prices-and-context-window). When the context does not fit, you cannot go on, and the API answers `CONTEXT_EXCEEDS_MODEL_WINDOW`. For other models the limit is not known and nothing is blocked.
- A large context costs money on every AI call of the run; the page says about how many calls there will be.

The context is kept with the model. Change it later with the model's **Context** button.

**Connections.** Tick the connections that hold the tables (at most 20). A connection that is not there yet: **New connection** opens the New connection page, and **Save and go back** returns to your draft with it ticked.

## 2. Tables

Pick the tables of the connections you ticked. You can search or browse.

<img src="../ux/mocks/semantic-model-context-and-evidence/04-tables.png" alt="The Tables step: a search box, filters, the matching tables, databases and schemas, and the selected tables" width="100%">

- **Search** by table, schema or database name. Narrow with **Connection**, **Database**, **Schema** and **Type**. **Select all** takes every match, on every page.
- **Browse** one level at a time: pick a database, then a schema. **Add the whole schema** takes the tables it has now; **Open** lists them so you can tick some.
- **In your documents** lists the tables that your notes and files name.
- At the bottom you see how the selection was built. Remove a part with its button, or open **See the n tables** to remove single tables and see **Columns to profile** and **Estimated time**.

On PostgreSQL a search looks in the saved database unless you choose another one.

A run takes at most 2,000 tables and 20 connections.

## 3. Generate

The step sums up what the agent will work with and names any file that will not be used. Press **Generate**. The run shows relationships **inside each connection** and **across connections** separately, and **Relationships found so far**. The run works on the server: you can leave the page and come back, and **Stop the run** ends it.

<img src="../ux/screenshots/web-semantic-model-run-connections-desktop-dark.png" alt="A running generation with progress per step and the relationships found so far, across connections and within one" width="100%">

A connection that cannot be read fails only its own tables. The rest of the model is built, and you can retry the failed tables afterwards.

## Relationships between connections

No database can join tables of another connection, so Knecta proposes and proves these links itself.

**Proposed** from three places: your context, column names, types and value formats, and the AI model. Pairs that your context says are different things are left out.

**Proven** by reading key values only. Knecta takes a sample of distinct keys from one side (at most 5,000 by default), looks them up on the other side, and compares them inside the Knecta server. The keys are not stored, and no other column is read. Comparison ignores case and surrounding spaces; leading zeros are never removed.

| Outcome | What you see | What to do |
|---------|--------------|------------|
| Passed | "N of M sampled keys (x%) match", status **Needs review** | Check it, then **Accept** |
| Inconclusive | **Not proven:** and the reason | See below |
| Failed | Not added to the model, or **Rejected by checks** | Fix the keys or the context and regenerate |

Common reasons are too few distinct keys (fewer than 20), no matching keys, too few matching keys (under half), a target column that is not unique, and keys that are plain serial numbers, which match by chance.

**When a link is not proven**, the Data Agent does not use it. You have three choices, on the **Relationships** tab (filter **Not proven** or **Across connections**):

1. **Accept** it, if you know it is right. Your acceptance makes the agent use it, so check it first.
2. **Edit** the columns, or **Run the proof again** after the data changed.
3. Add a sentence to the context that names both columns, and regenerate. **Run the proof again** does not read the context.

A relationship that failed its proof cannot be accepted (`RELATIONSHIP_NOT_PROVEN`).

<img src="../ux/screenshots/web-semantic-model-relationships-across-desktop-dark.png" alt="The Relationships tab with links across connections, their proofs and review buttons" width="100%">

An administrator can switch this off or change the sample size and the number of pairs checked in **Administration > Semantic models**, section **Relationships between connections**.

## Review, regenerate and keep up with changes

- **Review** works as described in [reviewing a semantic model](SEMANTIC-MODEL-REVIEW.md). The model's header lists its **Sources**, the **Overview** lists its **Connections**, and each table shows its connection.
- **Metrics** that use tables of two connections are saved but never run. Their check says why. You can accept one, but the Data Agent refuses a question that needs it.
- **Regenerate** reads the saved context. What you accepted or edited is kept, and a new version is offered as a proposal. Choosing tables of a connection the model does not have yet adds that connection.
- **Adding one table by hand** can add a connection too, from a table or [from a query](SEMANTIC-MODEL-AUTHORING.md#tables-from-a-query). It needs permission to view connections, and the connection joins the model when the table is saved.
- **Schema changes** are listed per connection. A connection that could not be read says so; it is not reported as unchanged.
- **Export** gives the Apache Ossie document without connection ids or credentials.
- **Import** asks **Which connection is each source?** when the file names a database Knecta does not know. Through the API, send `sourceMap`; unmapped names give `IMPORT_SOURCE_UNMAPPED`. A table whose source names no database must be written as `database.schema.table`.
- A connection that a model reads cannot be deleted (`CONNECTION_IN_USE`).

## Ontology and Doctor

Create the ontology from the model on the **Ontologies** page with **New ontology**. Adding a connection changes the model, so press **Rebuild** on an existing ontology. A rebuild keeps chats, preferences and business concepts. It checks verified queries again and disables those that fail.

The [Ontology Doctor](../specs/ONTOLOGY-DOCTOR.md) checks each connection on its own. A connection it cannot reach is a finding, and the result is then **Needs attention** at best, never healthy. **Full examination** also proves relationships between connections by sampled keys.

## Asking questions

Ask as usual, in Standard mode or in **Deep research**. There is no switch for several connections.

When an answer needs more than one connection, the agent:

1. writes one read-only query per connection (one per group of tables it can join inside that connection),
2. runs each on its own warehouse,
3. joins the results on a declared relationship in DuckDB, inside Knecta.

It uses a relationship between connections only if it is in the model, not rejected, and either passed its proof or was accepted by a person. The answer notes that the connections were read at slightly different moments. In Standard mode such a question takes one more AI call than usual.

![An answer that says how the question was read and names the two connections joined in Knecta](../ux/screenshots/web-agent-cross-connection-desktop-dark.png)

*An answer built from two connections (sample data).*

### When the agent refuses

The agent never answers from one connection only when the question needs two.

| Reason | Meaning | What to do |
|--------|---------|------------|
| `connections_not_related` | No path of declared relationships (at most 6 joins) joins the data | Add or accept a relationship |
| `connection_link_not_checked` | The only link was not proven or accepted | Accept or prove it |
| `several_connections` | Two equally short ways to join, or keys that cannot be compared (for example dates or true/false) | Keep one relationship, or join on a text or number key |
| `connection_unknown` | Knecta cannot tell which connection a table is in | Check the model's sources, rebuild the ontology |
| `cross_source_metric` | The metric uses tables of two connections | Define the metric inside one connection |
| `input_truncated` | One connection's part of the result is larger than the row limit | Ask a narrower question |
| `combine_failed` | The join of the results failed | Ask again; if it repeats, report it with the diagnostics |

![A refusal because the relationship between two connections is not confirmed, with a Check the relationship button](../ux/screenshots/web-agent-connection-refusal-desktop-dark.png)

*A refusal that names the relationship to check or accept.*

## Limits

- Each connection's part of an answer holds at most 10,000 rows by default (setting `dataAgent.research.intermediateRowCap`, 100 to 50,000; it applies to both modes). More is refused, never cut silently.
- A combined result shows at most 500 rows and says when it was cut.
- Keys written differently on the two sides do not match. An empty join carries a caveat.
- A verified query runs on one connection. One that reads two is refused (`VERIFIED_QUERY_CROSS_SOURCE`). If a table name exists in several places (`VERIFIED_QUERY_SOURCE_AMBIGUOUS`), write the schema or database, or choose the **Connection** in the dialog.
- Accuracy, cost and speed of answers across connections have not been benchmarked. Check important answers against their SQL.

## After upgrading

If your deployment comes from a version where a model had one connection:

1. **Back up PostgreSQL** before upgrading. The migrations change the database and copy each model's connection into its sources.
2. **Host Nginx:** if your own Nginx is in front of Knecta, make sure it has `client_max_body_size 52m;` or more, since context files (a PDF of up to 50 MB) go through it. The default is 1 MB, so a large context, file or import is refused.
3. **Rebuild existing ontologies** so their graphs record the source of each table.
4. **S3 and Azure models:** an earlier version could profile the wrong table when a `default/` folder held a table of the same name, and could fail on others. Regenerate models built on these connections and review the proposals.
5. **Verified queries on data lakes:** a table name without its folder is now an error when several folders hold that name. Rebuild or press **Validate**, and add the folder to queries that fail.
