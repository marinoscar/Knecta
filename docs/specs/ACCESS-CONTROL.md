# Access control

Who may see, use, change and share a connection, a semantic model and an ontology, and who may use a model of an LLM provider. Epic [#1372](https://github.com/marinoscar/knecta/issues/1372). This is the design of record. Approved screens: [`docs/ux/mocks/access-control/`](../ux/mocks/access-control/README.md) (sample data, dark theme).

**Status: in force on the Share API, on connections, the catalog, schema discovery and data imports, on every route under `/api/semantic-models` and `/api/ontologies`, in the Data Agent, through MCP, on home and in work in progress. The web shows owner and access, has the Share dialog, for LLM models too, Groups and Access review, and tells a person without access what they can do.** Guide for administrators: [ACCESS-CONTROL](../guides/ACCESS-CONTROL.md). Built: the tables and owner columns ([ACC.1](https://github.com/marinoscar/knecta/issues/1375)), the groups API ([ACC.2](https://github.com/marinoscar/knecta/issues/1376)), the access check, Share API and route declaration ([ACC.3](https://github.com/marinoscar/knecta/issues/1377)), connections, the catalog and data imports ([ACC.4](https://github.com/marinoscar/knecta/issues/1378), [section 6](#6-connections-catalog-discovery-and-data-imports)), semantic models ([ACC.5](https://github.com/marinoscar/knecta/issues/1379), [section 7](#7-semantic-models)), ontologies ([ACC.6](https://github.com/marinoscar/knecta/issues/1380), [section 8](#8-ontologies)), the ways to ask ([ACC.7](https://github.com/marinoscar/knecta/issues/1381), sections [9](#9-data-agent) and [10](#10-mcp-home-and-work-in-progress)), the switches for public links and new connections ([ACC.8](https://github.com/marinoscar/knecta/issues/1382), [section 14](#14-switches)), the Share dialog, owner and access in the web ([ACC.9](https://github.com/marinoscar/knecta/issues/1383), [section 15](#15-web-app-and-cli)), the Groups and Access review pages with their API ([ACC.10](https://github.com/marinoscar/knecta/issues/1384), sections [13](#13-access-review-api) and [15](#built-acc10)), and what a person without access sees ([ACC.11](https://github.com/marinoscar/knecta/issues/1385), [section 15](#built-acc11)). There is no row-level security. What proves it: [Proof](#proof).

## Contents

1. [The model](#1-the-model)
2. [Tables](#2-tables)
3. [AccessService](#3-accessservice)
4. [Refusals](#4-refusals)
5. [Route declaration and architecture test](#5-route-declaration-and-architecture-test)
6. [Connections, catalog, discovery and data imports](#6-connections-catalog-discovery-and-data-imports)
7. [Semantic models](#7-semantic-models)
8. [Ontologies](#8-ontologies)
9. [Data Agent](#9-data-agent)
10. [MCP, home and work in progress](#10-mcp-home-and-work-in-progress)
11. [Share API](#11-share-api)
12. [Groups API](#12-groups-api)
13. [Access review API](#13-access-review-api)
14. [Switches](#14-switches)
15. [Web app and CLI](#15-web-app-and-cli)
16. [Audit, limits and decisions](#16-audit-limits-and-decisions)
17. [Upgrade](#17-upgrade)
18. [Status](#18-status)

## 1. The model

### Two locks, both needed

- The **role** says what a person may do: a Viewer asks, a Contributor builds, an Admin runs the platform. This is the RBAC that exists today.
- The **grant** says on which items.

A request passes only when both allow it. "Can edit" does not make a Viewer an editor. Owning an item does not give a permission the role lacks.

```mermaid
flowchart LR
  R[Request] --> P{Role has the permission?}
  P -- no --> F1[403]
  P -- yes --> G{AccessService: admin, owner or grant?}
  G -- none --> F2[404, as if it did not exist]
  G -- level too low --> F3[403 ACCESS_LEVEL_REQUIRED]
  G -- yes --> H[Handler]
  L[Lists, home, MCP, catalog] --> W[AccessService.where: only reachable rows]
```

### Levels

`use`, `edit`, `owner`, in that order. A grant holds `use` or `edit`. `owner` is never a grant: it is the owner of the item, or any person with the role `admin`. The highest level wins. There are no deny rules.

A grant is to one **subject**: a person, a group, or everyone (everyone who can sign in).

A new connection, semantic model or ontology is private to its owner until shared.

### Table of rights

| Item | Can use | Can edit | Owner and administrators only |
|---|---|---|---|
| **Ontology** | See it, ask questions, export | Change it, rebuild it, concepts, verified queries | Share, delete, change owner (administrators only) |
| **Semantic model** | See it, export it, build an ontology on it | Change it. Anything that reads the warehouse or changes what is read also needs the connection | Share, delete, change owner (administrators only) |
| **Connection** | Browse its tables, build semantic models on it. Never the password | Not offered | Edit, test, share, delete, change owner (administrators only) |
| **LLM model** | Choose it for a question, while it and its provider are on | Not offered | It has no owner: administrators manage and share it |

- **An ontology works without its model or connection.** A business user is given the ontology only. Knecta queries the warehouse for them.
- **"Can edit" on a semantic model never opens its connection** ([section 7](#the-connection-rule)).

### LLM models

A model of an LLM provider (`ai_model`, [#1392](https://github.com/marinoscar/knecta/issues/1392)) differs from the three items above:

- **It has no owner.** Only an administrator has level `owner` on it. There is no owner route and no owner column.
- **The default model is open to everyone.** A grant on it is stored and has no effect while it is the default. Choosing another default changes no grant: whoever had the old one only as the default loses it.
- **A new model is shared with nobody.** Administrators can use it and share it.
- **"Shared" and "on" are two things.** `AccessService` decides who may; `ModelAccessService` ([LLM providers](LLM-PROVIDERS.md#who-can-use-a-model)) adds that the model and its provider are on. So an administrator can share a model that is off, and nobody, an administrator included, can use it.
- **A question on a model checks the ontology first** (403 `ONTOLOGY_ACCESS_REMOVED`), then the model: 403 `MODEL_NOT_AVAILABLE`, the same for one that does not exist. A model lost later is replaced by one the person may use, with a notice, and never used after the check at the start of the answer ([rules](LLM-PROVIDERS.md#which-model-a-question-runs-on-1393)).

## 2. Tables

One migration (`access_control`). Prisma models `UserGroup`, `UserGroupMember`, `AccessGrant`.

### `user_groups`

| Column | Notes |
|---|---|
| `id` | UUID |
| `name` | 1-80 characters, unique without case (an index on `lower(name)`, added by hand in the migration) |
| `description` | Optional, at most 300 characters |
| `created_by_user_id` | Optional, set null when the user is deleted |
| `created_at`, `updated_at` | |

Groups are not nested.

### `user_group_members`

| Column | Notes |
|---|---|
| `group_id`, `user_id` | Primary key on both; both cascade; index on `user_id` |
| `added_by_user_id` | Optional |
| `created_at` | |

### `access_grants`

| Column | Notes |
|---|---|
| `id` | UUID |
| `subject` | Enum `everyone`, `user`, `group` |
| `user_id`, `group_id` | Optional, cascade |
| `connection_id`, `semantic_model_id`, `ontology_id`, `llm_model_id` | Optional, real foreign keys, cascade |
| `level` | Enum `use`, `edit` |
| `created_by_user_id` | Optional, set null |
| `created_at`, `updated_at` | |

Constraints, added by hand in the migration:

- Exactly one of the four item columns. `llm_model_id` came with the migration `model_access` (#1392).
- `user_id` is set for `subject = user` and only then; `group_id` for `group` and only then.
- A grant on a connection or an LLM model has `level = use`.
- One grant per item and subject (partial unique indexes).
- Indexes on `user_id`, `group_id` and each item column.

Deleting a user, a group or an item removes its grants.

### Owner columns

`owner_user_id` (optional, indexed, set null) on `data_connections`, `semantic_models` and `ontologies`. `created_by_user_id` stays as the record of who made the item; it grants nothing.

Every path that creates one of the three sets `ownerUserId` to the person it sets `createdByUserId` to: the services, data import runs, sample data, benchmark suite installs, a model from a file and from a workbook. An item whose owner was deleted has no owner, and administrators manage it.

## 3. AccessService

`apps/api/src/access/access.service.ts`, in the global module `AccessModule`. It is the only code that decides, and only `access/` queries `access_grants`.

```ts
type AccessItemType = 'connection' | 'semantic_model' | 'ontology' | 'ai_model';
type AccessLevel = 'use' | 'edit' | 'owner'; // in this order
```

An `actor` is a person (`{ id, roles }`; `RequestUser` fits) or `systemActor()`.

| Method | What it does |
|---|---|
| `levelOf(actor, type, id, db?)` | `Promise<AccessLevel \| null>`. `owner` for an administrator and for the owner; else the highest grant to everyone, to the person and to their groups; else `null`. `null` for an unknown id too, also for an administrator. One query |
| `assert(actor, type, id, level, db?)` | Answers the level held. `null`: throws `itemNotFound(type, id)`. Too low: 403 `ACCESS_LEVEL_REQUIRED` with `details: { required, level }`. Inside a transaction, pass its client as `db` |
| `levelsOf(actor, type, ids)` | The levels of one page of a list by id, in one query. An item without access is left out |
| `where(actor, type)` | A Prisma `where` for lists: `{}` for an administrator, else one `AND`, so that it never replaces the `OR` of a search. Combine it with `AND` |
| `sqlWhere(actor, type, alias)` | The same as `Prisma.sql`, for the few raw queries (`TRUE` for an administrator). `alias` is a constant of the code; `ag` and `agm` are refused |
| `describe(actor, type, ids, db?)` | The `access` of each item of a page by id: `{ level, owner: { id, displayName } \| null, shared? }`, `shared` only for level `owner`. One query |
| `sharedOf('ai_model', ids)` | Whom the grants of LLM models reach, by id: `private`, `some` or `everyone`. For the administrators' answers of the models, which need `llm_providers:write`; it takes no person and decides nothing. One query |
| `withAccess(actor, type, item)` | The item with its `access` |
| `withAccessPage(actor, type, page)` | The page of a list with the `access` of each item. Adds one query to the list |
| `systemActor()` | A function in `access-actor.ts`, not a method: the actor of work without a person (scheduled and triggered check-ups, retention, projections). It passes every check. Only files listed in the architecture test may use it; the list is empty so far |

- `itemNotFound(type, id)` (`access-items.ts`) builds the 404 of an unknown id: `Connection`, `Semantic model` or `Ontology` `with ID <id> not found`. The services of the three areas use it for unknown ids too, so the two answers cannot differ.
- `ACCESS_ITEMS` (`access-items.ts`) says what differs per type: the table, the levels a grant may hold (`grantLevels`), and for a type without an owner (`unowned`) the column that opens a row to everyone: `is_default` of an LLM model. The three methods that read the database take the owner or this column from there, so the rule stays in one place.
- "Administrator" is the role `admin` (`ROLES.ADMIN`), read from `RequestUser.roles`.
- A person without an id is refused with an error, never matched against every item.
- No cache between requests, so a removed grant works on the next request without a sign-out. Inside one request a result may be reused.
- A personal access token and an MCP token have the rights of their user, read on each call.
- Background jobs run with the rights checked when they start and do not check again.

## 4. Refusals

- **No access looks like "does not exist".** 404 with the same body as an unknown id, so that the answer tells nothing.
- **A person who can see an item but not change it gets 403** `ACCESS_LEVEL_REQUIRED`.

Order, for a route on one item:

1. 401: not signed in.
2. 403 `WEB_SESSION_REQUIRED`: a personal access token on a route that needs a web session.
3. 403: the role lacks the permission. The item is not looked at, so this says nothing about it.
4. 400: a malformed id. `AccessGuard` runs `ParseUUIDPipe` itself, so the answer is the pipe's.
5. 404: no access, or no such item.
6. 403 `ACCESS_LEVEL_REQUIRED`: the level is too low.
7. The body validation (400) and the refusals of the area (403 `CONNECTION_ACCESS_REQUIRED`, 409 for the item's state, 429 and so on).

The Data Agent has its own order: no access, then 409 `ONTOLOGY_NOT_AVAILABLE`, then 429 `TOKEN_BUDGET_EXCEEDED`. No access is 404 where the person names an ontology, and 403 `ONTOLOGY_ACCESS_REMOVED` in a chat of their own ([section 9](#9-data-agent)).

**Refusals name only what the caller may see.** `CONNECTION_IN_USE` keeps `details.semanticModels` for models the caller reaches and adds `details.hidden` (a number) for the rest. `SEMANTIC_MODEL_IN_USE` and `ontologiesOutOfDate` name only ontologies the caller reaches, with `hidden` for the number of others. One exception, on purpose: `SEMANTIC_MODEL_NAME_TAKEN` stays platform-wide, so it tells that a model with that name exists.

## 5. Route declaration and architecture test

```ts
@Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
```

`@Auth()` puts `AccessGuard` last, after `PermissionsGuard`. It reads the path parameter `param` and calls `assert`; a handler reads the level with `@ItemLevel()`. A route whose item is not in the path, or has many, takes `access: 'in-service'`: the guard is not added and the handler calls `AccessService` itself. A declaration that does not fit the path (a `param` the path does not have) answers 500 and never opens the route.

`@Auth({ guards })` takes the guards of a feature, such as a switch that answers 404 while it is off. They run after the permissions and before `AccessGuard`, so their answer does not depend on the item.

`@Auth()` also documents the access: the API reference states the level and the 404, and the 403 `ACCESS_LEVEL_REQUIRED` for a level above `use`. A route does not write this itself.

`apps/api/test/architecture/access-control.spec.ts`:

- Every route whose path starts with `ontologies`, `semantic-models`, `connections`, `catalog`, `data-imports` or `data-agent`, whatever folder its controller is in, declares `access`.
- A declared `param` is in the path, right after the word of its type (`/ontologies/:id`), so the id of something else, such as a run, cannot be used. `AccessGuard` runs last and `PermissionsGuard` is there.
- An `in-service` route reaches `assert`, `levelOf`, `levelsOf`, `where` or `sqlWhere`.
- The fifteen Share routes always declare, with the levels of [section 11](#11-share-api): twelve of the three items, three of an LLM model, which has no owner route.
- `GET /api/llm/models` is `in-service`, and `llm/model-access.service.ts` asks `AccessService.where` and keeps no answer. Only the upgrade of the providers shares a model without a person asking.
- Every area is enforced: there is no list of exceptions besides `NO_ITEM` below.
- Only `access/` queries `access_grants`, and only the listed files use `systemActor()`.

Routes that reach no item, or have a check of their own, are listed in the test as `NO_ITEM` and declare no `access`:

| Routes | Why |
|---|---|
| `GET /semantic-models/excel/template`, `GET /ontologies/excel/template` | A blank workbook |
| Under `/semantic-models/drafts/:id`: `DELETE`, `context`, `context/files` | A draft has no grants: only the person who made it |
| `GET /semantic-models/excel/jobs/latest`, `.../jobs/:jobId`; `POST .../jobs/:jobId/cancel` | The caller's own jobs of a new model |
| `POST /semantic-models/validate` | Checks the document of the request |
| `GET /ontologies/business/template` | A starter file with made-up examples |
| `POST /semantic-models/context/measure` | Measures the text of the request |
| `GET /data-agent/features` | The switches of the chat |
| `POST /connections`, `POST /connections/test` | A new connection, not yet an item: `ConnectionCreationGuard` |
| All routes under `data-imports` | A data import is not a shared item: its service keeps it to its creator and administrators ([section 6](#data-imports)) |
| `GET /data-agent/chats`; `PATCH`, `DELETE /data-agent/chats/:id` | The caller's own chats |
| Under `/data-agent/chats/:chatId/messages/:messageId`: `traces`, `stop`, `answer-now`, `feedback` | An answer of an own chat; they start no new work |
| `GET`, `DELETE /data-agent/chats/:id/share` | The public link of an own chat. Making one is `in-service` ([public links](#public-links)) |
| `GET`, `DELETE /data-agent/preferences`, `DELETE /data-agent/preferences/:id` | The caller's own preferences |
| `GET /data-agent/answers/export` | Every ontology: `data_agent:diagnostics`, which only administrators have |
| `GET /data-agent/share/:shareToken` | The public shared chat: the token is the access |
| `POST`, `GET`, `DELETE /data-agent/mcp` | `McpAuthGuard`; each tool checks the ontology it is asked for |

When the test fails, the design is wrong, not the test.

## 6. Connections, catalog, discovery and data imports

Built (ACC.4). A connection has two levels in practice: `use` and owner (`edit` is not offered). Administrators are owners of every connection. A connection you have no access to answers the same 404 as an unknown id; one you can use but not change answers 403 `ACCESS_LEVEL_REQUIRED`. The role permission of the route is needed too.

| Area | Level |
|---|---|
| `GET /api/connections` | Listed by `where` |
| `GET /api/connections/:id` | `use` |
| `POST /api/connections`, `POST /api/connections/test` | Who may create connections ([below](#who-may-create-connections-and-change-settings)) |
| `PATCH`, `DELETE`, `POST :id/test` | `owner` |
| `GET :id/query-history` | `use`. `excludeLogins` and `grantSql` (it names the role of the login) are null without `owner` and `connections:write` |
| `PUT :id/query-history` | `owner` |
| Discovery (`/api/connections/:id/databases...`) | `use` |
| Catalog `connections` | Listed by `where` |
| Catalog `tree` | `use` |
| Catalog `tables`, `tables/resolve`, `tables/columns` | Every `connectionId` needs `use`. One id without access refuses the whole request with 404, before anything is read, the memory cache included (`loadConnections` in `catalog.service.ts`) |
| Catalog `usage` | `use`, checked before the request is counted and before the memory cache |

A refused connection gives no name, count or table. The catalog cache is per connection, not per person, so access is checked before it is read. Creating a connection makes the caller its owner, and it is private.

### What a connection shows

`apps/api/src/connections/connection-view.ts` holds the lists. A field that is not listed is left out, so a new column is hidden until someone adds it.

| Who | Fields |
|---|---|
| `use` | `id`, `name`, `description`, `dbType`, `databaseName`, `capabilities`, `access` |
| Owner, and administrators | Everything a connection has, never the password |
| Owner of the connection of a data import, unless an administrator | The `use` fields and `hasCredential`, `lastTestedAt`, `lastTestResult`, `createdAt`, `updatedAt`, `createdByUserId` |

The connection a data import makes signs in to Knecta's own storage, so its host, account, options and test message are shown to administrators only. When its owner tests it and the test fails, the message is replaced by one that asks them to tell an administrator.

`apps/api/src/connections/connection-settings.ts` tells an import's connection: an import or one of its tables names it, or, when it outlived its import, its folder is under `data-imports/` or it signs in with the access key of Knecta's storage.

### Who may create connections and change settings

The settings of a connection are every field but `name` and `description`. A value sent equal to the stored one is no change; a password is always a change.

| Action | Who |
|---|---|
| Create a connection, test unsaved settings | Administrators. With `access.contributorsCreateConnections` on ([section 14](#14-switches)), also a person with `connections:write` or `connections:test` through a role other than Viewer |
| Change the settings of a connection | Its owner, while they may also create connections |
| Change the settings of a data import's connection | Administrators only, with or without the switch |
| Change `name` or `description`, test, delete, share, switch the query history | The owner, with or without the switch |

Anyone else gets 403 `CONNECTION_CREATION_RESTRICTED`. One function decides, `mayCreateConnections` (`apps/api/src/connections/connection-creation.guard.ts`). A change of settings reads the switch in the transaction that locks and writes the connection. A switch that cannot be read refuses everyone but an administrator, and nothing is written.

A stored password belongs to the address it was given for. A person who is no administrator and changes `dbType`, `host`, `port`, `useSsl` or `options` of a connection with a stored password must send the password again, else 400 `CONNECTION_PASSWORD_REQUIRED`.

What a storage connection with a `pathPrefix` can read is in [CLOUD-STORAGE-CONNECTIONS](CLOUD-STORAGE-CONNECTIONS.md#what-a-storage-connection-can-read).

### Naming a connection

Every way to name a connection needs `use` on it, also a connection the semantic model already reads: `selection` of `POST /api/semantic-models/runs` (also a run from a draft), `sourceMap` and `defaultSource` of imports and workbooks, `connectionId` of a regeneration, `tables/available` and `elements/from-table`, and `datasetSource` of the element routes and the dataset query routes. Without access the answer is the 404 of an unknown connection. One helper, `SemanticModelsService.connectionsToUse`, checks it for all of them. A run reads the query history of its own connections only, which this check covers. Naming a source by `sourceKey` is not checked here: the sources a model already has are covered by [section 7](#the-connection-rule).

- A [draft](SEMANTIC-MODELS.md#drafts-of-the-wizard) leaves the connections the person can no longer use, their tables and their query history choices out of its answers and says how many in `unavailableConnections`. They stay stored. A run from such a draft answers 404 until they are taken out.
- `409 CONNECTION_IN_USE` names only the semantic models the caller reaches in `details.semanticModels` and counts the others in `details.hidden`.

### What a failing data source says

The text of a data source can name its host, login or storage, so it reaches a person in two ways only:

- **Test connection** (`POST /api/connections/:id/test`, level `owner`, and the test of unsaved settings).
- **An SQL error about their own statement**: the database's text about a statement it refused, with addresses replaced by `(address not shown)`. Any other failure of a statement (connection, permission, timeout, unavailable) is a fixed sentence.

Schema discovery answers 503 `CATALOG_UNAVAILABLE` with a reason and no text, whoever asks. Logs of these failures hold ids, reasons and codes.

### Data imports

A data import, its preview and its runs are visible to the person who created it and to administrators. It is not one of the three shared items and has no grants; anyone else gets the 404 of an unknown id. Contributors keep uploading files (`data_imports:write`), whoever may create connections.

- The connection a new import makes is owned by the person who ran the import and is private. Others reach the data by a grant on that connection.
- An import answers `connectionId` and `connection` as `null` to someone who no longer reaches its connection, and leaves those ids out of `outputTables`. `connection.options` is `null` except for administrators.
- Deleting an import deletes its connection too when the caller owns it and nothing uses it. Another person's connection stays.

Access is read from PostgreSQL on each request and never cached between requests, so a change applies at once on every API server.

## 7. Semantic models

Built (ACC.5). Every route under `/api/semantic-models` checks access, next to the role permission.

| Routes | Level |
|---|---|
| Reads: list (by `where`), detail, yaml, export, the Excel export and own jobs, elements with their `provenance` and `review`, summary, domains, context, its files and one section, history, evidence summary, drift, runs of a model, synonym jobs | `use` |
| LLM traces of a run | `edit` (prompts hold samples of the data) |
| Writes and the preview of one (`context/impact`): everything else under `:id` that needs `semantic_models:write` or `semantic_models:generate`, the columns of a dataset, and the pins and restores of history | `edit` |
| `DELETE :id`, `deletion/continue` | `owner` |
| `runs/:runId...` | [Below](#runs) |
| `POST runs`, `import`, `excel/*` for a new model | `use` on each [connection named](#naming-a-connection). The creator is the owner |
| `drafts/...` | The person who made the draft only; `fromRunId` needs `use` on that run |

- No access is the 404 of an unknown id; a level too low is 403 `ACCESS_LEVEL_REQUIRED`. The list is filtered in `items` and in `total`.
- The 404 comes before a route's rate limit.
- Whoever makes a model owns it: a generation run, a file or workbook import, the sample data and a benchmark suite install.
- `SEMANTIC_MODEL_NAME_TAKEN` is platform-wide. It is the one answer that tells that a model exists.
- A refusal names only what the caller reaches: `SEMANTIC_MODEL_IN_USE` lists those ontologies in `details.ontologies` and counts the others in `details.hidden`. A `PATCH` answers `ontologiesOutOfDate` for those ontologies and counts the others in `ontologiesOutOfDateHidden`.
- A restore lists verified queries, concepts and ontologies of the ontologies the caller reaches, and counts the others in `impact.hidden`. A field remap lists them the same way; `conceptCount` and `verifiedQueryCount` count all. The `usedBy` counts of history count all too: numbers, no names.

### The connection rule

A semantic model decides what the Data Agent can read. So "Can edit" on a model never opens its connection. Without `use` on a connection the model reads, an editor:

| Can | Gets 403 `CONNECTION_ACCESS_REQUIRED` for |
|---|---|
| Change texts ([the keys](#what-counts-as-text)), by `PATCH`, element replace, import, workbook or restore | A new, removed or changed dataset, field, relationship or metric, apart from texts |
| Rename an element | A changed source, query, expression, key or join |
| Accept, reject and reopen elements | Recheck, remap, columns, element check, tables available, from-table, from-query, dataset query test and draft, drift, regeneration |
| Edit the generation context | A draft of a relationship or a metric |
| Ask for AI texts (suggestions, a dataset draft) | |

- The refusal has `details: { sourceKeys }`: keys only. Administrators lack nothing.
- **Which connections count.** A single write or read: those of the datasets concerned (a relationship: both ends, and all sources for a draft that names only one; a metric: the datasets its formula reads, and for a draft also those joined to the dataset it names). All sources of the model when that cannot be told. Regeneration and drift: all. A source a write adds counts too.
- A connection is asked anew on each request. It is judged inside the write's transaction, by comparing the model before and after, so a refused write stores nothing.
- `POST :id/validate` is not refused. Its source check does not ask the connections the caller may not use: those datasets are `unchecked` with reason `connection_access_required`.
- **Import.** `POST :id/import` answers the 403, a dry run too. A workbook check reports it as a problem of the check (`CONNECTION_ACCESS_REQUIRED`) and looks up no table. An import job whose grant went away ends `import_refused`.
- **Restore.** A restore that changes texts only is applied, and the check results of today stay. One that changes structure is refused; a dry run answers `canRestore: false`. A restore or import that would undo a later recheck of a relationship changes structure.
- **Removing** an element outside a review (accept, reject, delete rejected) is a change of structure.
- **Drafts** (`tables-in-documents`, answers of a draft) leave out a connection the person no longer reaches.
- The context impact and the context read look up names of other tables only on connections the person may use.

`GET /api/semantic-models/:id` answers `access.canReadWarehouse`, and from level `edit` also `access.missingSources: [{ sourceKey, connectionName, ownerName }]` (empty when none is missing; a display name, never an email). Everyone who reads a model sees the names of its connections in `sources`; nothing else about a connection is answered.

### What counts as text

One list decides (`apps/api/src/semantic-models/access/model-structure.ts`). A key that is not on it, an unknown one too, is structure.

| Where | Text keys | Why |
|---|---|---|
| Model | `name`, `description`, business domains (`knecta.domains`) | Words for people; domains group the screen only |
| Dataset | `description`, `label`; `knecta.label`, `domain`, `domain_reason` | They do not change what is read |
| Field | `label`, `description` | The same |
| Relationship | `description` | The same |
| Metric | `description`; `knecta.label` | The same |
| All of these | `ai_context`: a string, or its `instructions`, `synonyms` and `examples` | Instructions and words for the model. Another key inside `ai_context` is structure |

Two changes are also allowed although a key of structure differs:

- A rename whose references are rewritten as an element edit does it, when every element reads what it read before. A rename to a name already used elsewhere (a formula, the columns of a relationship, a key, a rejected element) is structure. A formula that Knecta cannot read counts when its text has the name.
- Another spelling of the same column in a field expression.

A change to anything else in the document counts for all sources.

### Runs

| Request | Rule |
|---|---|
| Read a run, list runs | `use` on the run's model |
| Traces, cancel, stream, delete | `edit` on the run's model |
| A run without a model yet | The person who started it, and administrators |
| Unknown run, or a run of a model you have no access to | The same 404 |

The stored report of a regeneration has every ontology it left out of date. An answer names those the reader reaches in `report.regeneration.outOfDateOntologies` and counts the others, and those deleted since, in `outOfDateOntologiesHidden`: in the run lists, one run, the answers to starting and cancelling one, and the last event of its stream. When access cannot be read, none is named (`apps/api/src/semantic-models/runs/report-ontologies.ts`).

The `sources` of a run name the connections of its model to everyone who reads it, and of a run without a model all of them. A connection that the model does not have, of a run that should have added it, has its name and type for those with `use` on it; for others they are `null`.

A run that ended by an unexpected error reads `The run ended because of an unexpected error; the log of the server names its kind`, in `errorMessage` and the report, also for a run stored earlier.

### Background work

**Synonym suggestions** of another person are read and stopped with `semantic_models:write` and `edit` on the model. For anyone else the job is unknown (404 `SUGGESTIONS_NOT_FOUND`). The person who started it keeps their own.

Jobs run with the rights checked when they started: a regeneration already running when access is removed finishes. One exception: a workbook import is judged again when it writes, so it ends `import_refused` if access to a connection went away.

Rights are read from PostgreSQL on every request and never cached between requests, so every API server agrees. There is no row-level security.

## 8. Ontologies

Built (ACC.6). Every route under `/api/ontologies`, whatever folder its controller is in, checks access.

| Routes | Level |
|---|---|
| Reads: list, detail, graph, slices, rdf, values status, verified queries, all `business/*` reads, search, exports (the Excel export jobs included), history, data gaps, Doctor runs, findings, schedule and exports, own Excel jobs | `use` (the list by `where`) |
| Every route that needs `ontologies:write`, the Share routes apart: rebuild, retry, values refresh, availability, concepts, domains, mappings, seed, imports, restores, pins, verified queries, answer feedback and reviews, Doctor runs, schedule and acknowledgements, dismissing a suggestion | `edit` |
| `DELETE :id`, `deletion/*`, and changing who it is shared with or who owns it | `owner` |
| `data_agent:diagnostics` routes (answers, diagnostics, usage, suggestions) | `use`; dismissing and restoring a suggestion `edit`. The permission is Admin only, and an administrator is owner of everything |
| `GET :id/answers/:messageId` | `edit`; then the permission rules of [Answers](ANSWERS.md#routes) |
| `POST /api/ontologies` with `semanticModelId`; `PUT :id/semantic-model` | `use` on the semantic model (and `edit` on the ontology for `PUT`) |

- The list is filtered in `items` and in `total`. No access is the 404 of an unknown id; a level too low is 403 `ACCESS_LEVEL_REQUIRED`.
- Without `use` on the semantic model, creating and connecting answer 404 `Semantic model with ID <id> not found`, before the token budget is checked. The creator owns the ontology.
- **Rebuild, value index and Doctor need `edit` on the ontology only**, not the connection or the semantic model: they read what the semantic model already declares, chosen by code, so the person cannot widen what is read.
- A rebuild takes the semantic model as it is now, also when the person cannot open that model.
- **A semantic model the reader may not use is `semanticModel: { "hidden": true }`**, and `semanticModelId` is absent. `null` still means there is none. This holds in ontology answers (list, detail and writes), the deletion preview, the business history (list and one version) and the versions a layer restore would undo. The mapping export then names the ontology instead of the model, with no `iri` (`semantic-model-visibility.ts`).
- `use` on an ontology still shows dataset sources and field names, in the graph and the RDF export among others.
- The Doctor's grant statement names the warehouse login only to the owner of that connection ([Doctor](ONTOLOGY-DOCTOR.md#4-finding-catalogue)).
- Verified queries are created by a person with `edit`; their other rules do not change.
- Scheduled and triggered check-ups, retention and projections are work without a person: they pass no access check, so they also run on private ontologies. Doctor emails go to administrators only, as today.
- Routes over all ontologies that need an Admin permission (change history stats, Doctor schedule) do not change.
- A feature switch that is off answers 404 before the access check.
- A slice, search or export of an ontology without access answers 404 before any Neo4j or model call.
- Asking a question on an ontology, by any way, needs `use` on it ([section 9](#9-data-agent)).

## 9. Data Agent

Built (ACC.7).

- **One rule for every way to ask.** `DataAgentService.assertOntologyAvailableForAgent` needs `use` on the ontology. Chat creation, message creation, the stream and MCP `ask_question` go through it or check the same level. The level is read from the database on each request and never cached. So a removal stops the next question, on every server.
- **Order of refusals:** no access, then 409 `ONTOLOGY_NOT_AVAILABLE`, then 429 `TOKEN_BUDGET_EXCEEDED`. A refused question makes no model call, no warehouse call and no trace.

| Request without access | Answer |
|---|---|
| New chat, starter questions | 404, as for an unknown id |
| A message in an own chat | 403 `ONTOLOGY_ACCESS_REMOVED`: the person already knows the ontology |
| The stream of a pending message | 403 `ONTOLOGY_ACCESS_REMOVED`; the message ends `failed` with `ontology_access_removed` |
| Create or change a preference for the ontology | 404 |

- **An answer already being written finishes.**
- **Old chats stay with their owner:** read, export, rename, rate and delete. `GET /api/data-agent/chats/:id` answers `ontologyAccess`: `ok`, `none` (no access) or `off` (switched off for the Data Agent, or being deleted). Traces and diagnostics of their own answers stay.
- **The id of the semantic model is not sent in chats** (`GET` of a chat and the stream events). In the owner's diagnostics bundle it is left out without access to that model.
- **Benchmarks** run with the access of the administrator who started them, read again before each trial. If that person is deleted, deactivated or no longer an administrator, the benchmark ends `failed` and the trials left are skipped with reason `starter_not_administrator`. They still pass `allowDisabled`.
- **Viewers ask.** `viewer` has `data_agent:write` and `data_agent:delete`, from the seed and, on an existing deployment, from the migration `20261229230000_viewer_can_ask`. Token budgets apply to them ([section 17](#17-upgrade)).

### Public links

Built (ACC.8). Anyone with a public link reads the chat without signing in. The link works only while the chat's owner may use the ontology.

**Making a link** needs `data_agent:share`, which Contributors and administrators have and Viewers do not. Refusals, in this order:

1. 403 without the permission.
2. 404 for a chat that is not the person's own.
3. 403 `PUBLIC_LINKS_DISABLED` while `access.publicChatLinks.enabled` is off.
4. 403 `ONTOLOGY_ACCESS_REMOVED` without `use` on the ontology of the chat.

**Opening a link** answers 410 with one message, "This shared conversation is no longer available", when:

- the link was revoked or has expired,
- public links are switched off,
- the owner of the chat no longer has access to its ontology, or
- the account of the owner is disabled.

The message does not say which. An unknown token is 404. A refused request does not raise the view count.

- **Nothing is deleted.** When the switch is on again, or the access or the account is back, a link that is not revoked or expired opens again.
- **The owner always sees and revokes their own link**, also when links are off or the access is gone.
- **A person whose role becomes Viewer** makes no new links. The links they made stay open while they have access, and they can revoke them.
- An ontology that is only switched off for the Data Agent does not close its links.
- The switch, the account and the access are read from the database on each request, so a change counts on every server at once.

## 10. MCP, home and work in progress

Built (ACC.7).

- **MCP.** `list_ontologies`, `includeAll` or not, and the resource list hold only the ontologies the person may use. A tool or resource on another ontology answers as for an unknown id (`not_found`). The rights are read on each call, so a connected app loses access at once. No tool shares or lists access.
- **Personal access tokens** have the rights of their user, read on each request.
- **Home** (`home.service.ts`): `ontologies`, `defaultOntologyId`, `counts`, `attention`, `setup` and `state` hold or count only what the person reaches. A setup run of a model that does not exist yet is shown to the person who started it, and to administrators. A person who reaches no ontology and does not have `ontologies:write` gets the state `nothing_shared`, and `setup` is null. `recentChats` is the person's own chats, those on an ontology they lost included, each with its `ontologyAccess` (`ok`, `none` or `off`), as in the chat list. An attention item that asks to fix a semantic model or an ontology is given only with level `edit` on it. The exception is `ontology_needs_treatment` (from the Ontology Doctor): it is given to whoever reaches the ontology and has `ontologies:read`. `counts.dataImports` (the person's own) and `canCreateConnections` complete what the navigation of the web needs.
- **`GET /api/jobs/mine`** still lists only the caller's own jobs. `subject.name` is null for an ontology or a semantic model they no longer reach.

## 11. Share API

Built (ACC.3). The same routes for `/api/connections/:id/access`, `/api/semantic-models/:id/access` and `/api/ontologies/:id/access`: one controller each over one service (`apps/api/src/access/sharing/`). Reference: [`docs/API.md`](../API.md#sharing).

| Route | Rule |
|---|---|
| `GET` | Level `use`. With `owner`: `{ owner, myLevel, canShare, everyone, everyoneGrantId, grants }`. With `use` or `edit`: `owner`, `myLevel` and `canShare: false` only |
| `PUT` `{ subject: { kind, id? }, level }` | Level `owner`. Adds or changes one grant; the same level again changes nothing. 422 `LEVEL_NOT_ALLOWED` (`edit` on a connection or an LLM model), `SUBJECT_IS_OWNER`, `SUBJECT_NOT_FOUND` (no group, or no active user) |
| `DELETE /:grantId` | Level `owner`. 204. 404 `GRANT_NOT_FOUND` when the item has no grant with this id |
| `PUT /owner` `{ userId }` | Administrators only (403 for the owner too), web session only. The new owner is active and holds the write permission of the item (or has the role `admin`), else 422 `OWNER_NOT_ALLOWED`. A grant the new owner had is removed; other grants stay. The current owner changes nothing |

- **An LLM model:** `GET` and `PUT /api/llm/models/:id/access` and `DELETE .../:grantId`, all with `llm_providers:write`, so for administrators only; no `PUT /owner`. `level` is `use`. `owner` is always null, and the answer adds `isDefault`: while it is true, everyone may use the model whatever its grants say.
- `GET` needs the read permission of the area. Writes need its write permission and a web session: a personal access token may not change access (403 `WEB_SESSION_REQUIRED`).
- `owner` is `{ id, displayName }` or null; `everyone` is null, `use` or `edit`; `everyoneGrantId` is the id to delete to stop sharing with everyone. `grants` holds people and groups only, oldest first: `{ id, subject: { kind, id, name, detail }, level, grantedBy, createdAt }`.
- `canShare` is true for level `owner` with the write permission of the item.
- A write holds a lock on the row of the item in one transaction and reads the right to share again under it. An item in status `deleting` refuses writes with its usual 409 (a connection has no such status).
- Lists and details of the three items add `access: { level, owner: { id, displayName } | null, shared: 'private' | 'some' | 'everyone' }`; `shared` only for level `owner`. The answers of the writes that return the item carry it too. An item is returned only to a person who reaches it.

```json
{
  "owner": { "id": "…", "displayName": "Sofía Ramírez" },
  "myLevel": "owner",
  "canShare": true,
  "everyone": null,
  "everyoneGrantId": null,
  "grants": [
    { "id": "…", "subject": { "kind": "user", "id": "…", "name": "Javier Ortega", "detail": "javier@example.com" },
      "level": "use", "grantedBy": { "id": "…", "displayName": "Sofía Ramírez" }, "createdAt": "2027-01-12T15:04:00Z" }
  ]
}
```

## 12. Groups API

Built (ACC.2). Module `apps/api/src/groups/`, and `apps/api/src/access/subjects/` for the search. Reads need `users:read`, writes `users:write`; no new permission. Reference: [`docs/API.md`](../API.md#groups).

| Route | Notes |
|---|---|
| `GET /api/groups?q=&page=&pageSize=` | Paged (25, at most 100), by name without case: `{ id, name, description, memberCount, members (first 5 { id, displayName }), grantCount }` |
| `GET /api/groups/:id` | The same without the limit of 5: all members `{ id, displayName, email, role, isActive }` |
| `POST /api/groups` `{ name, description?, memberIds? }` | 201; 409 `GROUP_NAME_TAKEN`; 422 `USERS_NOT_FOUND`; at most 500 members a request |
| `PATCH /api/groups/:id` `{ name?, description? }` | 409 `GROUP_NAME_TAKEN` |
| `PUT /api/groups/:id/members` `{ memberIds }` | The whole list; 422 `USERS_NOT_FOUND` |
| `DELETE /api/groups/:id` | 204; its grants go with it. The web asks first and names the count |

- Creating a group, changing its members and deleting it need a web session (403 `WEB_SESSION_REQUIRED` for a personal access token). `PATCH` and the reads do not.
- An unknown id is 404 `GROUP_NOT_FOUND`. `POST`, `PATCH` and `PUT` answer the list row. A body with an unknown key is 400.
- A name has 1 to 80 characters after trimming and is unique without regard to letter case (the unique index decides); a description has at most 300.
- Disabled people can be members and are listed with `isActive: false`. For a person without a name `displayName` is the email.
- A change of members or a delete holds a lock on the group, so two changes of one group do not mix.
- **Names to share with:** `GET /api/access/subjects?q=&limit=` answers active users and groups as `{ kind: 'user' | 'group', id, name, detail }`. `detail` is the email of a user (a string) and the member count of a group (a number); `name` is the email for a person without a name. `q` at least 2 characters, matched in names and emails, names that start with it first; at most 20 results; 60 per user per minute, counted in PostgreSQL over all API processes (429 `RATE_LIMITED` with `details.retryAfterSeconds`); `q` redacted in request logs. Needs one of `connections:write`, `semantic_models:write`, `ontologies:write`, so a Viewer cannot list people. Disabled users and pending invitations are left out.

## 13. Access review API

Built (ACC.10), with its [page](#built-acc10). Folder `apps/api/src/access/review/`. Permission `rbac:manage`. It answers "who can see what?". Reference: [`docs/API.md`](../API.md#access-review).

- `GET /api/access/review?q=&type=&ownerId=&subjectKind=&subjectId=&shared=&page=&pageSize=`: one row per item `{ type, id, name, owner, everyone, grants (first 5), grantCount, peopleCount }`, ontologies, then semantic models, then connections, then LLM models, by name. `peopleCount` counts the active people who reach the item, the owner included, administrators left out, each once; a caption says that administrators reach everything.
- **A filter by a person** answers "what can this person see?", through groups and everyone too. It is the condition of `AccessService.sqlWhere`, not a second rule. A disabled person reaches nothing, an administrator everything.
- **No owner:** `ownerId=none` lists the items without an owner. A type that nobody owns (`ownerColumn: null` in `ACCESS_ITEMS`) misses no owner and is not among them.
- **LLM models** (`ai_model`, [#1392](https://github.com/marinoscar/knecta/issues/1392)) are listed also when they or their provider are off: access is what was given. The default model is open to everyone here too: `everyone` is `use`, `shared=everyone` finds it, and the export has a row `everyone` for each person, one row also when it has a grant to everyone. Every query of the review reads this from `openToAll` of `ACCESS_ITEMS`. The chip on the providers page (`AccessService.sharedOf`) stays from the grants alone.
- `GET /api/access/review/export?format=csv|xlsx`: one row for each way each person got to an item (`owner`, `person`, `group` with its name, `everyone`) and the level; at most 100,000 rows, headers `X-Access-Count`, `-Total`, `-Truncated`; text is never a formula; 10 per user per minute, counted in PostgreSQL over all API processes (429 `TOO_MANY_REQUESTS` with `Retry-After` and `details.retryAfterSeconds`); audited `access.review_exported`, format and counts only. With a person or a group as filter it holds only their rows, so that the limit does not cut them off; an administrator has one row per item with `administrator`.
- **The export is written while it is read.** The server first counts the rows of each item, then reads whole items, about 5,000 rows at a time, and waits for a slow reader.
- **For the pages:** a group row says how many items are shared with the group (`grantCount`), and a row of `GET /api/users` how many items the person owns (`ownedItemCount`).

A page of the review of 2,000 items and 1,000 people answers in under 1 s (`apps/api/test/access-review.pg.integration.spec.ts`). It needed no new index.

## 14. Switches

System settings block `access`, with defaults for a missing block. Both are built (ACC.8). They are changed on the Access review page ([section 15](#built-acc10)), which sends `PATCH /api/system-settings`. Each change is audited with from and to. Both are read from the database each time they decide, never from a cache, so a change counts on every server at once. No MCP tool reaches them. Keys and behaviour of `PUT`: [SETTINGS](SETTINGS.md#access-switches-access-1382).

| Key | Default | Effect |
|---|---|---|
| `access.publicChatLinks.enabled` | `false`; the migration `20261230000000_access_switches` writes `true` for a deployment that already has users | Off: no new link, and existing links answer 410 ([public links](#public-links)). Nothing is deleted, and revoking still works |
| `access.contributorsCreateConnections` | `false` | On: Contributors create connections, test new settings and change the settings of their own connections ([who](#who-may-create-connections-and-change-settings)). **Knecta's server then connects to addresses they choose.** Off: 403 `CONNECTION_CREATION_RESTRICTED` for anyone but an administrator. Importing a file is not affected |

`GET /api/data-agent/features` has `publicLinks.enabled` and `GET /api/connections` has `canCreate`. Each says what the caller can do now, switch and permission together, so the web does not guess.

## 15. Web app and CLI

The screens and their texts are those of the [approved mocks](../ux/mocks/access-control/README.md), built with the kit (`apps/web/src/ui`), on phones too.

### Built (ACC.9)

The parts are in `apps/web/src/components/access/`; the screenshots are `docs/ux/screenshots/web-access-*` and, for a model, `web-admin-llm-model-access-*`.

- **One helper.** `useItemAccess.ts` reads `access` from the API and joins it with the role permissions: what a person may do needs both. No screen works out rights by itself. An item in another item's screen (the ontology of a chat, the model of a run) is read first with `useReadAccess.ts`; until it is read, nothing is allowed.
- **Share dialog** (`ShareDialog.tsx`) for the three items and for an LLM model: person or group search (from 2 characters), a level per grant, a row "Everyone else" (No access, Can use, Can edit; giving access to everyone asks first), each change saved at once. A change that fails puts the row back and says why. A table in the file holds what differs per item type: title, levels (a connection takes "Can use" only), whether it has an owner, note. "Share" is offered in headers and list rows only for level `owner` with the write permission. It is not the dialog of a chat's public link (`components/data-agent/ShareDialog.tsx`).
- **An LLM model** is shared from Administration > LLM providers, by the row action "Who can use it" or the chip of that column. The dialog is titled "Who can use <model>?", has no owner row and no level to choose ("Can use" only), and notes "Admins can always use every model." For the default model it also says that everyone can use it now and that what is set counts once another model is the default.
- **Lists** show the owner ("You" for your own, "No owner") and an access chip: for your own items Private, Shared or Everyone, for the others your level. On a phone both are in the card. The filter All, Mine, Shared with me is worked out in the web, because the list routes have no such parameter: it reads the first 1,000 items and says so when there are more (`services/ownedItems.ts`).
- **Actions follow the level:** what it does not allow is hidden. With "Can use" there is no edit, rebuild, share or delete.
- **A connection** with "Can use" shows name, type and database, and "Not tested" without a test result; Edit is not offered. An owner who may not change the settings sees them read-only and saves name and description only. Another destination needs the password again, said at its field. `canCreate` of `GET /api/connections` decides whether "New connection" is offered in the list, the wizard and on home, and whether `/connections/new` shows its form; while the answer has no `canCreate`, only administrators are offered it.
- **A semantic model without its connection** (`WarehouseAccess.tsx`; `access.canReadWarehouse`, `access.missingSources`): a banner names the connection and whom to ask. Texts, names and reviews stay possible. What reads the data source stays visible and disabled, with the reason in its tooltip. In a model with several connections, an action on one dataset is off only when that dataset's connection is missing; what adds to the model or reads all of it is off.
- **Counts of what the reader cannot see:** a refused deletion says "and 2 more you cannot see"; so do the notice of ontologies out of date and what a restore touches. Names are never shown.
- **A draft of the wizard** with connections that are no longer available says so in place of the steps, and keeps them until the person chooses "Go on without them". Until then the wizard saves no change of connections, tables or query history.
- **Pickers** show only what the API returns.

### Chat links and new connections (ACC.8)

"Share" in a chat and "New connection" on the Connections page are hidden from a person who cannot use them.

### Built (ACC.10)

Two cards of Administration, "People & access". A person without the permission sees neither the card nor the page.

- **Groups** (`/admin/settings/groups`, `users:read`; changes need `users:write`; `components/admin/groups/`): search, list with the first members, one dialog to create and edit with a picker of people. Deleting asks first and says how many items are shared with the group (`grantCount`), with a link to them in the review.
- **Access review** (`/admin/settings/access-review`, `rbac:manage`; `components/admin/access-review/`): the two [switches](#14-switches), then the table of [section 13](#13-access-review-api). A switch is changed with `system_settings:write`. Turning public links on or off, and turning connections on, asks first and says what happens.
- **Filters** (text, type, owner with "No owner", person or group, shared) and the page are in the address: `?q=`, `type`, `ownerId`, `subjectKind` with `subjectId`, `shared`, `page`, `pageSize`. A value that is not valid is ignored. `accessReviewLink` builds the links from other pages.
- **Manage** opens the Share dialog, or Change owner: people only, active ones; what the new owner lacks is said by the API (422 `OWNER_NOT_ALLOWED`).
- **Export** is Excel or CSV with the filters of the page, and says when the file is cut (`X-Access-Truncated`).
- **Users:** the row menu has "What this person can access" (with `rbac:manage`). Disabling a person who owns items says how many and links to them.
- **A later type of item is one entry** of `KINDS` in `components/access/ShareDialog.tsx`: its title, levels, whether it has an owner, and its note. The type filter, the table, Share and Change owner follow it. Without an owner, Change owner is not offered.

### Built (ACC.11)

What a person sees who reaches little or nothing.

- **Home** shows "Nothing has been shared with you yet" for `nothing_shared`, and whom to ask. Old chats stay listed under it. `/agent` shows the same in place of the question box.
- **Navigation:** Connections, Semantic models and Data import are hidden for a person who can neither create nor reach one. Ontologies always stays. Hiding is not a refusal: the address still opens the list, which is then empty. The condition comes from one `GET /api/home/summary` per page load (`services/homeSummary.ts`, shared with home); an administrator needs no answer. The browser remembers the last answer as yes or no per destination. Until the first answer the three are hidden; when it fails and nothing is remembered they are shown.
- **Page not found** (`components/access/ItemNotFound.tsx`) is one page for a semantic model, an ontology and a data import, and for the pages under them. The text is the same for an unknown id and for an item without access. Connections have no page of their own.
- **A chat whose ontology was taken away** stays readable. A notice replaces the question box; retry, follow-up questions and starter questions are not offered, Share only to remove a link that exists, and the ontology's name is not a link. Insights, ratings, rename and delete stay. The notice also appears when a question is refused with `ONTOLOGY_ACCESS_REMOVED` while the chat is open. Chat lists show "No access" in place of the outcome.
- **Another item's level:** the answer page of an ontology, dismissing a suggested verified query and the model link in a chat need `edit` on that item, not only the role permission. While the level is read the page shows a skeleton.
- **CLI** (`tools/app/src/lib/access-errors.ts`): a 404 of a connection, semantic model or ontology, and the 403 codes `ACCESS_LEVEL_REQUIRED`, `ONTOLOGY_ACCESS_REMOVED`, `CONNECTION_ACCESS_REQUIRED` and `CONNECTION_CREATION_RESTRICTED`, are plain sentences for every command.

## 16. Audit, limits and decisions

### Audit actions

| Action | Meta |
|---|---|
| `access.granted`, `access.changed`, `access.revoked` | Target: the item (`data_connection`, `semantic_model`, `ontology` or `llm_model`). `subjectKind`, `subjectId` (null for everyone), `from`, `to` (levels; null for none). A request that changes nothing records nothing |
| `access.owner_changed` | Target: the item. `fromUserId`, `toUserId`, `removedLevel` (the grant the new owner had, or null) |
| `group.created`, `group.updated`, `group.members_changed`, `group.deleted` | Target: the group. `group.created`: `memberIds`; `group.updated`: `changed` (field names, never values); `group.members_changed`: `added`, `removed` (ids); `group.deleted`: `name`, `memberCount`, `grantCount`. A request that changes nothing records nothing |
| `access.review_exported` | Target: `access_review`. `format`, `count`, `total`, `truncated`: no filter, id or name |
| `system_settings:patch`, `system_settings:replace` | For a switch that changed: `publicChatLinks: { from, to }`, `contributorsCreateConnections: { from, to }` |

Ids and levels only, plus the name of a deleted group: no email, no content.

### Limits, by design

1. **Everyone who can use an ontology sees all data it reaches.** Knecta reads the warehouse with the login of the connection. For two audiences, make two ontologies, or two connections with narrower logins. There is no row-level security and there are no rights per dataset or field.
2. **Access travels with what is built.** A person with "Can use" on a semantic model can build an ontology on it, own it and share it. The dialog says so, and Access review shows it.
3. **An ontology keeps working when its owner loses the model or the connection.** An administrator who wants it closed removes its grants or changes its owner.

Not part of this design: corporate sign-in through a company directory, filling groups from a directory, deny rules, nested groups, expiring access and access requests.

### Decisions (2026-12-29)

| Question | Decision |
|---|---|
| New connection, semantic model or ontology | Private to its owner until shared |
| Who sees everything | Platform administrators (role Admin) |
| Who can be given access | A person, a group, or everyone |
| Levels | Ontology and semantic model: Can use, Can edit. Connection: Can use only |
| Who creates warehouse connections | Administrators only; an administrator can allow Contributors in the console |
| Viewers | Can ask questions on ontologies shared with them |
| Access taken away | Takes effect on the next request. Old chats stay readable by their owner; new questions are refused |
| Existing items on upgrade | Stay open to everyone; owners restrict them when ready |
| Public chat links | Off on new installations; unchanged on an upgrade; an administrator switches them |
| Groups | In this release, managed in Knecta. Filling them from a company directory comes later |

## 17. Upgrade

The migration that adds the tables also:

- Sets `owner_user_id` = `created_by_user_id`. An item without a creator has no owner; administrators manage it.
- Gives every existing semantic model and ontology `everyone / edit`, and every existing connection `everyone / use`. Items of benchmark suites and sample data are treated like all others.

A fresh installation has no grants, so new items are private.

**LLM models** (#1392). Everyone could choose every provider, so the model that the upgrade makes of an existing provider gets `everyone / use`, once, in the transaction that makes it ([LLM providers](LLM-PROVIDERS.md#upgrade-of-existing-providers)). Every other model starts shared with nobody.

**Not kept, on purpose.** Once enforcement is in force:

- A Contributor who edited, tested or deleted a connection made by someone else can no longer do it.
- A semantic model or an ontology made by someone else can still be changed, but only its owner or an administrator deletes it.
- A data import is visible to its creator and administrators only. The connections of existing imports stay usable by everyone, as all existing connections do.
- Only administrators create connections and change their settings, unless an administrator turns on `access.contributorsCreateConnections`. The connection of a data import is changed by administrators only.
- A person with "Can use" on a connection no longer sees its host, port, user name, options or test results.

And one thing is added: Viewers can ask questions. Release notes say all of this.

**Release note: Viewers can ask questions.**

- The upgrade gives the Viewer role `data_agent:write` and `data_agent:delete`. They ask on the ontologies shared with them and delete their own chats. After the upgrade, existing ontologies are shared with everyone.
- This can raise model use. The daily token cap applies to Viewers, and its default is **no limit**. To limit use, set `aiUsage.defaultDailyTokenCap` ([AI usage](AI-USAGE.md#daily-caps)) or a cap per person.
- The same permission lets a Viewer rate answers. **A Viewer cannot make public links.** That needs `data_agent:share`, which the upgrade gives to Contributors and administrators.
- A personal access token or a connected app of a Viewer can ask too, if the app was approved for that scope.

**Release note: public links and new connections have a switch.**

- **Public links stay on after an upgrade.** On a new installation they are off until an administrator turns them on.
- A link stops opening when the person who made it no longer has access to the ontology or their account is disabled.
- `access.contributorsCreateConnections` is off after an upgrade too: only administrators create connections until one turns it on. Contributors import files as before.
- During a rolling upgrade, an item that a server of the earlier release creates has no owner and no grant: only administrators reach it until they set an owner (Change owner).
- During a rolling upgrade, a server that still runs the earlier release does not know the switches. They hold once every server runs the new one.

## 18. Status

| Issue | What | Built |
|---|---|---|
| [ACC.1 #1375](https://github.com/marinoscar/knecta/issues/1375) | This spec, tables, owner columns, upgrade | Built: tables and owner columns |
| [ACC.2 #1376](https://github.com/marinoscar/knecta/issues/1376) | Groups API | Built: the groups routes and `GET /api/access/subjects` |
| [ACC.3 #1377](https://github.com/marinoscar/knecta/issues/1377) | `AccessService`, Share API, route declaration | Built |
| [ACC.4 #1378](https://github.com/marinoscar/knecta/issues/1378) | Connections, catalog, data imports | Built: connections, catalog, discovery, data imports, and naming a connection in a semantic model route |
| [ACC.5 #1379](https://github.com/marinoscar/knecta/issues/1379) | Semantic models | Built: every route under `/api/semantic-models`, and the connection rule |
| [ACC.6 #1380](https://github.com/marinoscar/knecta/issues/1380) | Ontologies | Built: every route under `/api/ontologies` |
| [ACC.7 #1381](https://github.com/marinoscar/knecta/issues/1381) | Data Agent, MCP, home; Viewers ask | Built |
| [ACC.8 #1382](https://github.com/marinoscar/knecta/issues/1382) | Switches, public links | Built: the API, and the screen of the switches with ACC.10 |
| [ACC.9 #1383](https://github.com/marinoscar/knecta/issues/1383) | Share dialog, owner and access in the web | Built: [section 15](#15-web-app-and-cli) |
| [ACC.10 #1384](https://github.com/marinoscar/knecta/issues/1384) | Groups page, Access review | Built: the API of the review and its export, both pages, the switches |
| [ACC.11 #1385](https://github.com/marinoscar/knecta/issues/1385) | What a person without access sees | Built: [section 15](#built-acc11) |
| [ACC.12 #1386](https://github.com/marinoscar/knecta/issues/1386) | End-to-end proof, documents, epic to `main` | Built: [Proof](#proof) and the documents |
| [MDL.6 #1392](https://github.com/marinoscar/knecta/issues/1392) (epic #1373) | LLM models as items | The grant, the Share API, `GET /api/llm/models`, the upgrade, the Share dialog on the providers page, and models in the [access review](#13-access-review-api) and its export |
| [MDL.7 #1393](https://github.com/marinoscar/knecta/issues/1393) (epic #1373) | The model of a question | Checked when the question is stored and again when its answer starts ([LLM providers](LLM-PROVIDERS.md#which-model-a-question-runs-on-1393)). Not the picker (MDL.8) |

Each issue updates its row and the status line at the top. The epic reaches `main` as one change: access that is only partly enforced looks secure and is not.

### Proof

| Test | What it shows |
|---|---|
| `apps/api/test/access-matrix.pg.integration.spec.ts` | The leak test. It reads every route from the running application. It calls the routes of the protected areas as the administrator, the owner, a person with `edit`, one with `use`, a member of a group with `use` and a person with nothing, who all have one role. The expected answer comes from the access the route declares; a new route without an expectation fails the test. Reads are asked with a web session and a personal access token, and MCP is asked too. A person without access gets no name, text or id of what is behind an item, gets the answer of an unknown id, changes no row and reaches no data source. A Contributor and a Viewer with nothing find nothing in any read. LLM models are covered too: no answer to anyone but an administrator holds a word of a model that is shared with nobody, and a question, a default and `ask_question` refuse it like an unknown one |
| `apps/api/test/access-upgrade.pg.integration.spec.ts` | A database of the release before access control, with its roles, people and items, is migrated and the application started. Each person reaches what [Upgrade](#17-upgrade) says. It also covers writes by a server of the earlier release on the new schema |
| `apps/api/test/access-speed.pg.integration.spec.ts` | A measurement, not a limit: the time of the lists, home and the start of a Data Agent stream with 2,000 connections, semantic models and ontologies, 200 groups and 1,000 people. It prints a table. Not run in CI (`ACCESS_SPEED_IT=1`) |
| `tests/e2e/specs/access-control.spec.ts` | The flow through the screens in a headful browser: share, ask, take access away, the next question refused ([Testing](../TESTING.md#in-the-browser-access-control-flow-1386)) |

```bash
cd apps/api && ACCESS_CONTROL_IT=1 npx jest --config ./test/jest.config.js -w 1 'test/access-.*\.pg'
cd apps/api && ACCESS_SPEED_IT=1 AUTH_E2E_PG_HOST=127.0.0.1 npx jest --config ./test/jest.config.js access-speed -w 1
xvfb-run -a node scripts/e2e/long-running.mjs --suite access-control
```

The API specs need a PostgreSQL server; each creates and drops a database of its own.
