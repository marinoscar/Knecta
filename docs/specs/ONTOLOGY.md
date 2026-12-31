# Ontology Feature Specification

> A business layer (concepts, relationships, mappings, Business/Mapping/Physical views) sits on top of the graph. It was built in epic [#202](https://github.com/marinoscar/knecta/issues/202): its storage, API, Neo4j projection and screens are described in [Business layer](#business-layer), and its design in [ONTOLOGY-EXPERIENCE.md](../ONTOLOGY-EXPERIENCE.md). The rest of this spec describes the physical graph.

## Table of Contents

1. [Feature Overview](#feature-overview)
2. [Architecture](#architecture)
3. [Neo4j Graph Schema](#neo4j-graph-schema)
   - [Join Path Resolution](#join-path-resolution)
4. [Database Schema](#database-schema)
5. [API Endpoints](#api-endpoints)
6. [Security](#security)
7. [RBAC Permissions](#rbac-permissions)
8. [Data Flow](#data-flow)
9. [Frontend Components](#frontend-components)
10. [Key Patterns for Reuse](#key-patterns-for-reuse)
11. [File Inventory](#file-inventory)
12. [Testing](#testing)
13. [Configuration](#configuration)
14. [Builds](#builds-ob4-694)
15. [Business layer](#business-layer)
    - [Picture download](#picture-download-537)

---

## Feature Overview

The Ontology feature transforms semantic models into interactive graph-based representations using Neo4j. Users can visualize dataset relationships, explore field-level details, and inspect individual nodes with their YAML definitions.

### Core Capabilities

- **Graph Transformation**: Convert "ready" semantic models into Neo4j graph ontologies
- **Interactive Visualization**: Explore datasets and relationships using graph-based UI
- **Node Inspection**: View individual dataset/field nodes with full YAML definitions
- **Namespace Isolation**: Multi-tenancy via `ontologyId` property on all nodes
- **Relationship Exploration**: Navigate foreign key and inferred relationships visually
- **YAML Integration**: Each node contains its OSI YAML representation
- **Metrics and Model Context** (graph version 2): the semantic model's metrics, model-level `ai_context`, keys and synonyms are loaded into the graph and given to the Data Agent
- **Rebuild**: an existing ontology's graph can be reloaded from its semantic model without losing its chats and preferences

### Use Cases

1. **Data Analysts**: Visually explore data lineage and field relationships
2. **Data Engineers**: Understand complex database schemas through graph visualization
3. **Business Users**: Navigate data models without SQL knowledge
4. **Data Architects**: Validate semantic models and relationship accuracy

### Current Limitations

- **Graph payload**: `GET /api/ontologies/:id/graph` returns the whole graph in one response (no paging); embeddings are left out (BO.2), but every node still carries its `yaml`. Screens read [slices](#5a-graph-slices-ob8) instead where the whole graph is too much
- **Read-Only Visualization**: Currently no support for graph-based editing (edit via semantic model)
- **Graph Algorithms**: Join path resolution only (see [Join Path Resolution](#join-path-resolution)); no centrality or other analysis

---

## Architecture

The feature uses a dual-database architecture with PostgreSQL for metadata and Neo4j for graph storage:

```
┌─────────────────────────────────────────────────────────────┐
│                       Frontend Layer                        │
│  React + Material UI + Cytoscape (cytoscape-dagre)          │
│                                                               │
│  OntologiesPage (list view)                                 │
│         ↓                                                    │
│  CreateOntologyDialog (semantic model, or the business)     │
│         ↓                                                    │
│  OntologyDetailPage (graph visualization)                   │
│         ↓                                                    │
│  OntologyGraph (interactive graph viewer)                   │
│         ↓                                                    │
│  NodeInspector (YAML detail view)                           │
└────────────────────────────┬────────────────────────────────┘
                             │ HTTPS (Nginx)
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                       Backend Layer                         │
│  NestJS + Fastify + TypeScript                              │
│                                                               │
│  OntologiesController (REST API)                            │
│         ↓                                                    │
│  OntologiesService (Business Logic, PG CRUD)                │
│         ↓                                                    │
│  NeoOntologyService (Neo4j Graph Operations)                │
│         ↓                                                    │
│  Neo4j Driver (Cypher Queries)                              │
└────────────────────────────┬───────────────┬────────────────┘
                             │               │
                             ▼               ▼
┌──────────────────────────────┐  ┌──────────────────────────┐
│     PostgreSQL Database      │  │    Neo4j Graph Database  │
│  - ontologies table          │  │  - Dataset nodes         │
│  - Metadata, counts, status  │  │  - Field nodes           │
│  - Foreign keys to models    │  │  - HAS_FIELD edges       │
└──────────────────────────────┘  │  - RELATES_TO edges      │
                                  │  - ontologyId isolation  │
                                  └──────────────────────────┘
```

### System Components

#### Backend
- **OntologiesController**: REST API endpoints for CRUD operations
- **OntologiesService**: Business logic, PostgreSQL operations, validation
- **NeoOntologyService**: Neo4j graph creation, deletion, and queries
- **NeoGraphModule**: Global module providing Neo4j driver lifecycle management

#### Frontend
- **OntologiesPage**: List page with table view
- **CreateOntologyDialog**: Dialog to start an ontology from a semantic model or from the business
- **OntologyDetailPage**: Main visualization page with graph and inspector
- **OntologyGraph**: Interactive graph component (Cytoscape cards, layered layout)
- **NodeInspector**: Side panel showing YAML details for selected node

#### Database Layer
- **PostgreSQL**: Stores ontology metadata (name, status, counts, ownership)
- **Neo4j**: Stores graph data (nodes, relationships) with namespace isolation

---

## Neo4j Graph Schema

### Node Labels

| Label | Properties | Description |
|-------|-----------|-------------|
| **Dataset** | `ontologyId`, `name`, `label`, `source`, `description`, `yaml`, `embedding`; v2: `primaryKey`, `uniqueKeys`, `synonyms`, `aiContext` | Represents a table/view from the semantic model |
| **Field** | `ontologyId`, `datasetName`, `name`, `expression`, `label`, `description`, `yaml`, `embedding`; v2: `synonyms`, `isTime`, `aiContext` | Represents a column/field within a dataset |
| **Metric** (v2) | `ontologyId`, `name`, `description`, `expressions`, `synonyms`, `aiContext`, `yaml`, `unresolved`, `embedding` | An aggregate measure defined by the semantic model (`OSIMetric`) |
| **OntologyMeta** (v2) | `ontologyId`, `name`, `description`, `aiContext`, `graphVersion` | One per ontology: model-level context and the graph model version |

### Graph Versions

`NeoOntologyService.createGraph` writes **graph version 2** (epic #108, section 6.2; issue #112). It reads everything the semantic model defines: `datasets`, `relationships`, `metrics` and the model-level `ai_context`.

- A graph is version 2 when it has an `OntologyMeta` node with `graphVersion: 2`. A graph written before this change (version 1) has no `OntologyMeta`, no `Metric` nodes and none of the v2 properties.
- **Compatibility:** a version 1 ontology keeps working. `getModelContext` returns `null` for it, and the Data Agent then treats metrics and model context as absent (its prompts are byte-identical to before). Rebuild an ontology to upgrade it to version 2.
- `ai_context` values are flattened to one string (`aiContext`): the instructions, then `Examples:` with one example per line. Synonyms are stored separately as a list. Sample data is not stored.
- **Knecta values (SMQ.4):** since #312 a semantic model keeps `data_type`, `is_primary_key`, `sample_data`, relationship `column_types`, `source`, `confidence`, `overlap_ratio` and the dataset `label` in `custom_extensions` (`vendor_name: "COMMON"`, `data: '{"knecta":{...}}'`) instead of `ai_context`. The graph builder reads either place and writes the pre-SMQ.4 inline shape to Neo4j (`aiContext`, `label` and the rest as before), so grounding and prompts are unchanged. See `docs/specs/SEMANTIC-MODELS.md`, "Ossie schema validation".
- `nodeCount` on the `ontologies` row counts Dataset + Field + Metric nodes + the one OntologyMeta node; `relationshipCount` counts HAS_FIELD + RELATES_TO + USES edges.

### Node Properties

#### Dataset Node
```typescript
{
  ontologyId: string;        // UUID namespace isolation
  name: string;              // Dataset name (e.g., "customers")
  label: string;             // Display label (OSI `label`; may be empty)
  source: string;            // Schema-qualified table name (e.g., "public.customers"); empty for a query dataset
  sourceKind?: 'query';      // Query dataset only (#674)
  sourceTables?: string[];   // Query dataset only: the tables its query reads
  sourceKey?: string;        // Key of the model source (connection) the dataset is in; absent when it cannot be told
  sourceKeys?: string[];     // Query over several connections only (#676): every source it reads; no sourceKey then
  description?: string;      // Business description
  yaml: string;              // Full OSI YAML for this dataset
  embedding: number[];       // Embedding of name, label, description and synonyms (not the YAML)
  // Graph version 2
  primaryKey: string[];      // OSI primary_key
  uniqueKeys: string;        // JSON-stringified OSI unique_keys (string[][])
  synonyms: string[];        // ai_context.synonyms
  aiContext: string;         // ai_context instructions + examples, flattened
}
```

**Query datasets (#674).** A dataset whose `source` is a query is a Dataset node like any other, with its fields and relationships. Its `source` is empty, `sourceKind` is `query`, `sourceTables` lists the tables read (`database.schema.table` or `schema.table`; empty when they cannot be told) and its `yaml` has no `source`. The query is in no node property. A graph built earlier may still hold the query as `source`: every reader removes it on the way out (`datasetNodeSource` and `datasetNodeYaml` in `utils/graph-payload.util.ts`) and returns `sourceKind: "query"` with no tables. A rebuild fills `sourceTables` and removes the stored text. A query that reads [several connections](SEMANTIC-MODELS.md#several-connections-676) has `sourceKeys` and no `sourceKey`. Its relationships are marked as between connections.

Neither the batched build ([Writing and deleting the graph](#writing-and-deleting-the-graph)) nor the [graph slice routes](#5a-graph-slices-ob8) (`graph/overview`, `graph/datasets/:name`, `graph/search`) carry a query dataset's query: overview and search return no source, and the dataset route cleans a graph built before #674 on read (`withoutQueryText`).

#### Field Node

A `Field` has no `type`, `primaryKey`, `nullable` or `dataType` property. The epic's design planned a `dataType`; it was not built. Primary keys are on the `Dataset` node (`primaryKey`), and a field's other details are in its `yaml`.

```typescript
{
  ontologyId: string;        // UUID namespace isolation
  datasetName: string;       // Parent dataset name
  name: string;              // Field name (e.g., "customer_id")
  expression?: string;       // SQL expression (for calculated fields)
  label?: string;            // Display label
  description?: string;      // Business description
  yaml: string;              // Full OSI YAML for this field (holds everything else the semantic model says about it)
  embedding: number[];       // DA2.6: embedding of "<dataset> . <field>: <description>. Synonyms: ..."
  // Graph version 2
  synonyms: string[];        // ai_context.synonyms
  isTime: boolean;           // OSI dimension.is_time
  aiContext: string;         // ai_context instructions + examples, flattened
}
```

#### Metric Node (graph version 2)
```typescript
{
  ontologyId: string;
  name: string;              // Metric name (e.g., "total_revenue")
  description: string;
  expressions: string;       // JSON-stringified map, one per OSI dialect: {"ANSI_SQL": "SUM(public.orders.amount)"}
  synonyms: string[];        // ai_context.synonyms
  aiContext: string;         // ai_context instructions + examples, flattened
  yaml: string;              // Full OSI YAML for this metric
  unresolved: boolean;       // true when no dataset could be resolved from the expression
  embedding: number[];       // DA2.6: embedding of "<name>: <description>. Synonyms: ..."
}
```

**USES resolution.** For each metric, the datasets its expressions reference are resolved (`resolveMetricDatasets`, `apps/api/src/ontologies/utils/graph-v2.util.ts`), case-insensitively and ignoring identifier quotes:

1. A qualified reference (`dataset.field`, `schema.table.column`, `db.schema.table.column`) whose qualifier is a dataset's name, its `source`, or a suffix of its source. An exact dataset name wins; a qualifier that matches several datasets is ignored.
2. A bare identifier (not a function call) that is a field of exactly one dataset.

A metric whose datasets cannot be resolved is still loaded, with `unresolved: true` and no USES edges.

#### OntologyMeta Node (graph version 2)
```typescript
{
  ontologyId: string;
  name: string;              // Semantic model name
  description: string;       // Semantic model description
  aiContext: string;         // Model-level ai_context, flattened
  graphVersion: 2;
}
```

### Relationship Types

| Type | Direction | Properties | Description |
|------|-----------|-----------|-------------|
| **HAS_FIELD** | Dataset → Field | (none) | Dataset contains this field |
| **RELATES_TO** | Dataset → Dataset | `name`, `from`, `to`, `fromColumns`, `toColumns`, `yaml`; v2: `aiContext` | Foreign key or inferred relationship. `from` is the many side, `to` the one side |
| **USES** (v2) | Metric → Dataset | (none) | The metric's expression references this dataset |

### Relationship Properties

#### HAS_FIELD
```typescript
// No properties (simple containment relationship)
```

#### RELATES_TO
```typescript
{
  name: string;              // Relationship name (e.g., "fk_orders_customer_id")
  from: string;              // Source dataset name
  to: string;                // Target dataset name
  fromColumns: string;       // JSON-stringified source column names
  toColumns: string;         // JSON-stringified target column names
  yaml: string;              // Full OSI YAML for this relationship
  aiContext: string;         // v2: relationship ai_context, flattened
  crossSource?: boolean;     // The two datasets are in two sources; absent when the source of one is unknown
  heldBack?: true;           // No answer joins on it until a person accepts it (#1345); absent otherwise
}
```

<a id="held-back-relationships-1345"></a>**Held-back relationships (#1345).** A build marks `heldBack` on a relationship whose proof was `inconclusive` and that no person accepted (`sources/held-back-relationships.ts`). The edge is still in the graph and is still shown: `GET graph` and `GET graph/datasets/:name` return the property, and `overview` does not. Only the join path resolver leaves it out ([Join Path Resolution](#join-path-resolution)). A relationship never checked (an older model, an import, one written by hand) is not held back. A relationship between two sources is not marked: the [rules for answers across connections](DATA_AGENT.md#which-relationships-can-join-an-answer) decide it. A graph built before this has no mark, so it changes only when rebuilt.

`sourceKey` and `crossSource` (#648) are written when a graph is built, so an existing graph has them only after a rebuild. `GET /api/ontologies/:id/graph` returns them with the other properties. A relationship with `crossSource: true` is a declared relationship like any other. A dataset whose query [reads several connections](SEMANTIC-MODELS.md#several-connections-676) is on none of them, so a relationship between it and a dataset on a connection has `crossSource: true` (#676).

### Indexes (Neo4j)

`loadGraph` creates these range indexes if missing (`CREATE INDEX ... IF NOT EXISTS`, once per API process, in their own transaction; a failure is logged and does not stop graph creation): `ontologyId` and `(ontologyId, name)` on `Dataset`, `Field` and `Metric`, and `ontologyId` on `OntologyMeta`. The `dataset_embedding` vector index is unchanged.

One uniqueness constraint, `ontology_build_fence_ontology_id` on `OntologyBuildFence.ontologyId` (the [build fence](#restart)), is created before the first fence is taken. The Neo4j user must therefore be allowed to create constraints: unlike a range index, a failure here fails the build step.

### Writing and deleting the graph

Neo4j limits the memory of all transactions together, so no write or deletion grows with the ontology in one transaction (epic #690, `neo-graph/neo-batch.util.ts`).

- **Load.** `loadGraph` writes datasets, fields, relationships and metrics in batches of at most 1,000 rows and about 2 MB of YAML, each in its own transaction, then the `OntologyMeta` node. Rows are built as they are read.
- **Check.** It then compares the nodes per label and the edges per type in Neo4j with the counts the model gives. This catches, for example, a batch written twice after a commit the driver could not confirm.
- **Failure.** When a batch or the count check fails, everything written is deleted and the original error is thrown (a failed cleanup is only logged). The graph can be seen half-loaded while the load runs. A process that dies mid-load leaves nodes behind: the ontology is marked `failed` once its build counts as abandoned ([Restart](#restart)), and deleting it removes them. A build that [lost its claim](#restart) does not run this cleanup, because the graph may be a newer build's.
- **Delete.** `deleteGraph` and `BusinessProjectionService.removeAll` delete at most 1,000 nodes, with their edges, per transaction. An ontology deletion calls both as steps and reports progress per batch ([Delete Ontology](#4-delete-ontology)).

Measured with stub embeddings, a 512 MB Neo4j heap and 20 fields per table:

| Tables | `loadGraph` | Projection write | Delete graph + projection | Longest block of the batched write |
|---|---|---|---|---|
| 500 | 3.8 s | 3.9 s | 2.8 + 8.5 s | 44 ms |
| 1,000 | 7.6 s | 8.3 s | 6.9 + 18.1 s | 48 ms |
| 2,000 | 15 s | 14.5 s | 9.1 + 29.5 s | 51 ms |

Before batching, the projection, the rebuild and the delete failed at 1,000 tables with `MemoryPoolOutOfMemoryError`. An unchanged refresh of 3,000 concepts, now batched, takes about 2.3 s (1.2 s before).

### Embeddings

A build calls `loadGraph` (nodes and edges, see [Writing and deleting the graph](#writing-and-deleting-the-graph)) and then `embedGraph` (`createGraph` is the two together). `embedGraph` embeds every `Dataset`, `Field` and `Metric` node (DA2.6), in batches of 256 texts (`EMBEDDING_BATCH_SIZE`). The texts are short and name each object the way a question would (`apps/api/src/ontologies/utils/embedding-text.util.ts`):

| Node | Text |
|---|---|
| Dataset | `<name> (<label>): <description>. Synonyms: …` (label only when it differs from the name) |
| Field | `<dataset label or name> . <field label or name>: <description>. Synonyms: …` |
| Metric | `<name>: <description>. Synonyms: …` |

Datasets no longer embed their full YAML. Field embeddings are written by `NeoVectorService.updateFieldEmbeddings`, keyed by `(datasetName, name)` because field names repeat across datasets. An embedding failure is logged and does not fail graph creation: a node without a vector is found by lexical match only. `backfillEmbeddings(ontologyId)` regenerates all three from the stored graph. `embedGraph(id, model, { onlyMissing: true })` embeds only the nodes that have no vector yet.

#### Embedding in batches

The data graph and the business projection embed through one helper, `embedInBatches` (`apps/api/src/embedding/embed-in-batches.ts`):

- **Four batches at a time.** Batches are embedded in parallel (`EMBEDDING_CONCURRENCY`) and stored one after another: parallel writes to one graph can deadlock and add up in Neo4j's transaction memory, and they were not measurably faster. A batch is stored before its place is reused, so memory holds the vectors of the running batches only. The text of a graph node is built when its batch starts.
- **Retries.** A rate limit, a timeout, a lost connection or a server error is tried again up to 3 times: **4 attempts in all**. The waits are 1, 2 and 4 seconds, or the provider's retry-after when it is longer, plus up to a quarter at random, at most 60 seconds. The provider's own client does not retry these calls (`generateEmbeddings(texts, { retry: false })`), so the two do not multiply. One attempt lasts at most 60 seconds. A Neo4j write that failed for a passing reason is tried once more, with the vectors at hand.
- **One failed batch costs that batch only.** The others are stored. A batch with another number of vectors than texts fails.
- **When it stops.** A refused key, an exhausted quota or an invalid request stops the run at once. So do 5 failed batches in a row (`EMBEDDING_MAX_FAILURES_IN_A_ROW`), each already retried: the provider is down. Batches already sent may still be stored; the texts never sent count as failed.
- **Outcome.** Both callers return an `EmbeddingOutcome`: `total`, `stored`, `failed`, `noProvider` and `errorCode`. Any failure is `embedding_failed`, except the daily token cap of the person, `TOKEN_BUDGET_EXCEEDED`, which stops the pass without a retry. Either makes the step `failed` and the [build](#builds-ob4-694) `partial`. Progress counts stored texts and never goes back.
- **Logs** hold counts and the kind of error, never a message: a provider may repeat its input in one.

An ontology created before DA2.6 has dataset embeddings only (from the YAML): the Data Agent falls back to dataset-level search for it and logs a hint to rebuild.

**Embeddings never leave the API.** They are read only by Cypher inside the API (vector search, `getGroundingCatalog`'s `embedding IS NOT NULL` check). No HTTP or MCP response carries a vector:

- `getGraph` (behind `GET /api/ontologies/:id/graph` and the RDF export) copies node and edge properties through `toGraphResponseProperties`, which drops every key in `GRAPH_RESPONSE_HIDDEN_PROPERTIES` (`['embedding']`, `apps/api/src/ontologies/neo-ontology.service.ts`). Add a property there to keep it out of the response; the deny-list is applied in that one place.
- The graph slices (`GraphSlicesService`, OB.8) read `embedding: null` in Cypher and then apply the same deny-list.
- Every other read (`listDatasets`, `getDatasetsByNames`, `getAllRelationships`, `getMetricsByNames`, `getGroundingCatalog`, `findJoinPaths`) returns named properties only, never a whole node, so the MCP tools `get_ontology` and `get_dataset_schema` and the Data Agent's join plan in message metadata carry no vector.
- `apps/api/src/ontologies/neo-ontology.graph-payload.spec.ts` builds the benchmark fixture ontology with a 1536-number embedding on each node and asserts the graph response holds no array of more than 64 numbers. On that fixture (86 nodes, 95 edges) the response falls from about 2.8 MB to about 78 KB.

### Retrieval scoped to the ontology

The Data Agent's `GroundingService` (`apps/api/src/ontologies/grounding/`) retrieves fields, metrics and datasets for a question from the question's own ontology: exact cosine similarity with `NeoVectorService.searchScoped(ontologyId, label, queryEmbedding, topK)` (Cypher `vector.similarity.cosine`, Neo4j 5.18+, no vector index), fused with a lexical match on names, labels and synonyms, and builds the context pack with the join path resolver. See `docs/specs/DATA_AGENT.md`, section 3 "Grounding". Its name catalog is cached per ontology and graph version, like the join topology (see below).

### Read Methods (`NeoOntologyService`)

| Method | Returns |
|---|---|
| `listMetrics(ontologyId)` | All metrics: `{ name, description, expressions, synonyms, aiContext, datasets, unresolved }` (empty for v1) |
| `getMetricsByNames(ontologyId, names)` | The named metrics, same shape |
| `getModelContext(ontologyId)` | `{ name, description, aiContext, graphVersion }`, or `null` for a v1 graph |
| `getAllRelationships(ontologyId)` | RELATES_TO edges, now with `aiContext` (`''` for v1) |
| `getGraph(ontologyId)` | Dataset, Field and Metric nodes (OntologyMeta excluded) and all edges, including USES; properties without `embedding` (`GRAPH_RESPONSE_HIDDEN_PROPERTIES`) |
| `getGroundingCatalog(ontologyId)` | Datasets with label, source, synonyms, primary key and fields (name, label, synonyms, isTime), plus field and embedded-field counts; no YAML (DA2.6) |

### Example Cypher Queries

These are the statements `NeoOntologyService.createGraph` runs (parameters are bound from the semantic model), reduced to the essentials. Relationship `from` is the many side and `to` the one side.

#### Create Dataset Nodes
```cypher
UNWIND $datasets AS d
CREATE (ds:Dataset {
  ontologyId: $ontologyId, name: d.name, label: d.label, source: d.source,
  description: d.description, yaml: d.yaml, primaryKey: d.primaryKey,
  uniqueKeys: d.uniqueKeys, synonyms: d.synonyms, aiContext: d.aiContext
})
```

#### Create Field Nodes with HAS_FIELD
```cypher
UNWIND $fields AS f
MATCH (ds:Dataset {ontologyId: $ontologyId, name: f.datasetName})
CREATE (fld:Field {
  ontologyId: $ontologyId, datasetName: f.datasetName, name: f.name,
  expression: f.expression, label: f.label, description: f.description,
  yaml: f.yaml, synonyms: f.synonyms, isTime: f.isTime, aiContext: f.aiContext
})
CREATE (ds)-[:HAS_FIELD]->(fld)
```

#### Create Relationships Between Datasets
```cypher
UNWIND $relationships AS r
MATCH (fromDs:Dataset {ontologyId: $ontologyId, name: r.fromDataset})
MATCH (toDs:Dataset {ontologyId: $ontologyId, name: r.toDataset})
CREATE (fromDs)-[:RELATES_TO {
  name: r.name, from: r.from, to: r.to,
  fromColumns: r.fromColumns, toColumns: r.toColumns,
  yaml: r.yaml, aiContext: r.aiContext
}]->(toDs)
```

#### Create Metric Nodes with USES
```cypher
UNWIND $metrics AS m
CREATE (mt:Metric {
  ontologyId: $ontologyId, name: m.name, description: m.description,
  expressions: m.expressions, synonyms: m.synonyms, aiContext: m.aiContext,
  yaml: m.yaml, unresolved: m.unresolved
})
WITH mt, m
UNWIND m.datasets AS dsName
MATCH (ds:Dataset {ontologyId: $ontologyId, name: dsName})
CREATE (mt)-[:USES]->(ds)
```

#### Delete Ontology Graph
```cypher
MATCH (n {ontologyId: $ontologyId})
WHERE NOT n:Concept AND NOT n:ConceptRelationship
DETACH DELETE n
```

`deleteGraph` (used by delete and rebuild) removes the physical graph only; the business projection ([Graph projection](#graph-projection-bo6)) stays, so a rebuild never deletes a concept. Deleting an ontology also calls `BusinessProjectionService.removeAll` (step `delete_glossary`). `getGraph` (the Physical view) leaves out `Concept` and `ConceptRelationship` nodes and their edges.

### How relationship direction is used

A `RELATES_TO` edge points from the many side (`from`, the dataset that holds the foreign key) to the one side (`to`, the dataset that holds the referenced key). The direction is stored on the edge and is relied on in three places:

1. **Connectivity ignores it.** The join path resolver treats edges as undirected when it looks for paths between datasets, so a path can run against an edge's direction.
2. **Labelling uses it.** `labelDirections(tree, measureDataset)` walks a resolved tree outward from the dataset that holds the measure and labels each edge `many_to_one` (the walk follows the edge from its `from` side to its `to` side) or `one_to_many` (the walk runs against the edge). It sets `fanOutRisk` when any step is `one_to_many`. Two fact datasets that meet through a shared dimension are labelled this way too: from one fact the walk enters the dimension many-to-one and then leaves it one-to-many toward the other fact. The fan-out guard (see DATA_AGENT.md) consumes these labels.
3. **The prompt shows it.** The Planner prompt lists each declared relationship as `name: from (many) → to (one) ON from.col = to.col`, and the SQL Builder prompt marks each join of a step's tree as `from many → to one`, so the model knows which side is the dimension.

A relationship is never inferred in code from column names: only relationships the semantic model declares exist in the graph.

---

### Join Path Resolution

`JoinPathResolverService` (`apps/api/src/ontologies/join-paths/`) answers one question deterministically, without an LLM: *which declared relationships connect these datasets?* The Data Agent uses it to give the model a join tree that comes from the ontology instead of letting the model guess joins (epic #108, section 6.4).

**Topology and cache.** `getTopology(ontologyId)` loads every `Dataset` name and every `RELATES_TO` edge (`name`, from, to, `fromColumns`, `toColumns`, and `aiContext` when present) in one Cypher query. The result is kept in memory per ontology, bounded to 50 ontologies (least recently used evicted). An entry is kept with `ontologies.graph_version` as read before its load and used only while that is the stored version, so a change made by any API process is seen on the next read (#1404, [ARCHITECTURE](../ARCHITECTURE.md#58-copies-in-memory-and-several-servers)). `invalidate(ontologyId)`, called by a rebuild and a deletion, frees memory at once on that process. An empty topology or a failed load is not cached.

**Held-back edges (#1345).** `getTopology` leaves out an edge marked `heldBack`, unless since the build a person accepted the relationship or a proof of it passed (and it was not rejected). This is read from the element rows on each call, so it counts at once and needs no rebuild. The reverse needs a rebuild: an edge written without the mark stays usable when its relationship is later reopened or a later proof is inconclusive.

**`resolve(ontologyId, requiredDatasets, { maxDepth = 6, maxAlternatives = 5 })`** returns:

| `status` | Meaning | Payload |
|---|---|---|
| `ok` | One smallest join tree | `tree` |
| `ambiguous` | Several trees of the same minimum size | `alternatives` (ordered by relationship name, at most 5; `alternativesTruncated` when there were more) |
| `not_connected` | A required pair has no path within `maxDepth` hops | `disconnected: [a, b][]` |
| `unknown_dataset` | A required name is not in the ontology | `unknown` |

A `JoinTree` holds `datasets` (required, in request order, then bridges sorted), `bridgeDatasets` and `edges` (`relationshipName`, `fromDataset`, `toDataset`, `fromColumns`, `toColumns`, `aiContext?`), ordered breadth-first from the first required dataset.

**Algorithm** (pure function `resolveJoinTree` in `join-path-resolver.ts`):

1. Unknown names: return `unknown_dataset`. One required dataset: a tree with no edges.
2. Treat relationships as undirected. Breadth-first search from each required dataset, up to `maxDepth` hops, keeping every shortest-path predecessor.
3. Any required pair not reached: return `not_connected` with those pairs.
4. Minimum spanning tree over the shortest-path distances between required datasets (ties broken by name).
5. Expand each spanning-tree pair into its shortest paths (every combination, bounded), union them, break any cycle with a deterministic spanning tree, and prune leaves that are not required. Keep the distinct trees of minimum size.
6. Expand each tree into concrete relationships: parallel relationships between the same two datasets (for example `order_date` and `ship_date`) multiply the candidates.
7. One candidate: `ok`. Several: `ambiguous`, every candidate ordered by relationship names.

Bridge datasets are tree members that were not required; they need their schema in the prompt too. A self-relationship (a dataset related to itself, such as employee → manager) is returned only when that dataset is listed twice (a self-join by alias); otherwise it is ignored, and it never connects two datasets.

**Direction labels.** `labelDirections(tree, measureDataset)` walks the tree outward from the dataset whose columns are aggregated. `fromDataset` is the many side, so a step from `fromDataset` to `toDataset` is `many_to_one` and the reverse is `one_to_many`. `fanOutRisk` is true when any step is `one_to_many`: the measure's rows can be multiplied, and the SQL must aggregate before joining (the fan-out guard, DA2.8).

**Example.** Relationships `orders → customers` (`orders_customer`), `returns → customers` (`returns_customer`), `customers → regions` (`customer_region`). Resolving `["orders", "returns"]`:

```json
{
  "status": "ok",
  "tree": {
    "datasets": ["orders", "returns", "customers"],
    "bridgeDatasets": ["customers"],
    "edges": [
      { "relationshipName": "orders_customer", "fromDataset": "orders", "toDataset": "customers", "fromColumns": ["customer_id"], "toColumns": ["id"] },
      { "relationshipName": "returns_customer", "fromDataset": "returns", "toDataset": "customers", "fromColumns": ["customer_id"], "toColumns": ["id"] }
    ]
  }
}
```

`regions` is pruned (not required). `labelDirections(tree, "orders")` gives `orders → customers` `many_to_one` and `customers → returns` `one_to_many`, so `fanOutRisk` is true: two facts meet through a shared dimension.

**Performance.** Resolving 5 datasets in a generated 200-dataset, 400-relationship topology takes a few milliseconds (unit test asserts under 20 ms). `findJoinPaths` (Cypher `shortestPath`, two datasets) remains, and a unit test cross-checks path lengths against it.

---

## Database Schema

### Ontology Model (Prisma)

Located in `apps/api/prisma/schema.prisma`:

```prisma
enum OntologyStatus {
  creating
  ready
  failed
  deleting
}

model Ontology {
  id                  String           @id @default(uuid()) @db.Uuid
  name                String
  description         String?
  semanticModelId     String?          @map("semantic_model_id") @db.Uuid
  status              OntologyStatus   @default(creating)
  nodeCount           Int              @default(0) @map("node_count")
  relationshipCount   Int              @default(0) @map("relationship_count")
  errorMessage        String?          @map("error_message")
  dataAgentEnabled    Boolean          @default(true) @map("data_agent_enabled")
  sourceModelHash     String?          @map("source_model_hash") @db.VarChar(100)
  sourceModelVersion  Int?             @map("source_model_version")
  createdByUserId     String?          @map("created_by_user_id") @db.Uuid
  createdAt           DateTime         @default(now()) @map("created_at") @db.Timestamptz
  updatedAt           DateTime         @updatedAt @map("updated_at") @db.Timestamptz

  // Relations
  semanticModel SemanticModel? @relation("SemanticModelOntologies", fields: [semanticModelId], references: [id], onDelete: Restrict)
  createdByUser User?         @relation("UserOntologies", fields: [createdByUserId], references: [id], onDelete: SetNull)

  @@index([createdByUserId])
  @@index([semanticModelId])
  @@index([status])
  @@map("ontologies")
}
```

### Field Definitions

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | UUID | Yes | Primary key, also used as `ontologyId` in Neo4j |
| `name` | String | Yes | User-defined ontology name |
| `description` | String | No | Optional description |
| `semanticModelId` | UUID | No | Foreign key to semantic_models.id; null for an [ontology without a semantic model](#ontology-without-a-semantic-model) |
| `status` | Enum | Yes | creating, ready, failed, or deleting (being deleted, #744) |
| `nodeCount` | Integer | Yes | Dataset, Field, Metric and OntologyMeta nodes in the physical graph (default: 0) |
| `relationshipCount` | Integer | Yes | HAS_FIELD, RELATES_TO and USES edges (default: 0) |
| `errorMessage` | String | No | Message of a failed `load_graph` |
| `sourceModelHash` | String | No | SHA-256 of the semantic model the graph was last built from; null when not recorded |
| `sourceModelVersion` | Int | No | Version of that semantic model, read with its document when the build started; null when not recorded. The build marks this version in the [change history](CHANGE-HISTORY.md#the-version-an-ontology-was-built-from) |
| `dataAgentEnabled` | Boolean | Yes | "Available in the Data Agent" (default: true). Off keeps the ontology out of new chats, new messages and MCP; see "Availability in the Data Agent" |
| `createdByUserId` | UUID | No | Foreign key to users.id (for audit, nullable) |
| `createdAt` | Timestamp | Yes | Record creation time |
| `updatedAt` | Timestamp | Yes | Last update time |

### Indexes

- `createdByUserId` - Track creator for audit purposes
- `semanticModelId` - Find ontology for a semantic model
- `status` - Filter by status

The value index tables `ontology_field_values` and `ontology_field_value_stats` reference `ontologies` with cascade delete; see "Value index (DA2.14)".

---

## API Endpoints

All endpoints require authentication. Base path: `/api/ontologies`

**Access per ontology** ([ACCESS-CONTROL](ACCESS-CONTROL.md#8-ontologies)). The role permission and a level on the ontology are both needed: reads need `use`, writes need `edit`, deletion and sharing need `owner`. The owner and every administrator are `owner`. No access answers 404, as an unknown id; a level too low answers 403 `ACCESS_LEVEL_REQUIRED`. This applies to every route of this document, the business layer included. The list holds only the ontologies you can reach, in `items` and `total`.

**Semantic model of an ontology.** Without `use` on it, `semanticModel` is `{ "hidden": true }` and `semanticModelId` is absent; `null` still means there is none. So also in the deletion preview, the business history and a layer restore; the mapping export then names the ontology instead, with no `iri`. `use` on the ontology still shows its dataset sources and field names.

### 1. List Ontologies

```http
GET /api/ontologies
```

**Query Parameters:**
- `page` (number, default: 1) - Page number
- `pageSize` (number, default: 20, at most 100) - Items per page
- `search` (string, optional) - Search in name/description
- `status` (enum, optional) - Filter by status (creating, ready, failed, deleting)
- `dataAgentEnabled` (`true` | `false`, optional) - Filter by "Available in the Data Agent"; any other value is 400
- `sortBy` (enum, default: 'createdAt') - Sort field (name, status, createdAt, updatedAt)
- `sortOrder` (enum, default: 'desc') - Sort direction (asc, desc)

**Permission:** `ontologies:read`

**Response (200):**
```json
{
  "data": {
    "items": [
      {
        "id": "uuid",
        "name": "Sales Analytics Ontology",
        "description": "Graph representation of sales data",
        "semanticModelId": "uuid",
        "status": "ready",
        "semanticModel": { "name": "Sales", "status": "ready" },
        "nodeCount": 54,
        "relationshipCount": 57,
        "dataAgentEnabled": true,
        "benchmarkSuiteKey": null,
        "errorMessage": null,
        "build": null,
        "deletion": null,
        "createdByUserId": "uuid",
        "createdAt": "2024-01-01T00:00:00Z",
        "updatedAt": "2024-01-15T10:30:00Z"
      }
    ],
    "total": 15,
    "page": 1,
    "pageSize": 20,
    "totalPages": 1
  }
}
```

---

### 2. Get Ontology by ID

```http
GET /api/ontologies/:id
```

**Parameters:**
- `id` (UUID, path) - Ontology ID

**Permission:** `ontologies:read`

**Response (200):** Single ontology object with metadata, including `dataAgentEnabled`, `build` (see [Builds](#builds-ob4-694)) and `deletion` (see [Delete Ontology](#4-delete-ontology); `null` unless `deleting`); the list has both

**Response (404):** Ontology not found

---

### 2a. Switch the ontology on or off for the Data Agent

```http
PATCH /api/ontologies/:id
```

**Permission:** `ontologies:write`

**Request Body** (Zod, strict: no other key is accepted):
```json
{ "dataAgentEnabled": false }
```

**Response (200):** The ontology object with the new `dataAgentEnabled`

**Response (400):** Missing or non-boolean `dataAgentEnabled`, an unknown key, or an id that is not a UUID

**Response (403):** Missing `ontologies:write`

**Response (404):** Ontology not found

**Response (409):** `ONTOLOGY_DELETING`, or `ONTOLOGY_NO_SEMANTIC_MODEL` when switching on an ontology without a semantic model

**Side Effects:** Audit event `ontology.data_agent_availability_changed` with meta `{ "dataAgentEnabled": <new value> }`

#### Availability in the Data Agent

"Available in the Data Agent" (BM.2, `docs/specs/BENCHMARKS.md` §6) lets an owner keep a draft, retired or benchmark ontology out of people's way without deleting it. The switch is a property of the ontology, so it applies to everyone who has access to it. When it is off:

| Surface | Behaviour |
|---|---|
| New chat (web) | Not offered in the ontology picker (the picker lists `?status=ready&dataAgentEnabled=true`) |
| `POST /api/data-agent/chats` | 409, body `code: "ONTOLOGY_NOT_AVAILABLE"` |
| `POST /api/data-agent/chats/:id/messages` and the stream endpoint | 409 `ONTOLOGY_NOT_AVAILABLE`; the stream refuses before any SSE header is sent |
| Existing chats | Readable; `GET /api/data-agent/chats/:id` returns `ontology.dataAgentEnabled` so the UI can show a notice |
| Public share links | Keep working |
| MCP `list_ontologies` | Not listed, also with `includeAll` |
| MCP `get_ontology`, `get_dataset_schema`, `ask_question` | `not_found`, exactly as for an unknown id |
| Ontology pages, graph, rebuild, value index, verified queries | Unchanged |
| A benchmark of the ontology's own verified queries (`ontology:<id>`, BM.20) | Runs: the trial executor is the one caller of the bypass below |

The rule lives in one place: `apps/api/src/data-agent/ontology-availability.ts` (`isOntologyAvailableForAgent`, `OntologyNotAvailableException`), applied by `DataAgentService.assertOntologyAvailableForAgent` (chat creation, `createMessagePair`, the stream endpoint) and by the MCP tools. Its `allowDisabled` option lets the benchmark runner answer on a switched-off ontology; only code under `apps/api/src/benchmarks/` may pass it, enforced by `apps/api/test/architecture/ontology-availability.spec.ts`.

#### Benchmarking an ontology with its verified queries (BM.20)

An owner can measure an ontology on their own warehouse with the verified queries they already approved (`docs/specs/BENCHMARKS.md` §4.5). The benchmark suite `ontology:<ontologyId>` takes the ontology's **active** verified queries as questions (category `verified`) and their SQL as reference answers; `GET /api/benchmarks/suites` lists every ready ontology with its active count, and an ontology is available from **5** active queries. The ontology page's Verified queries tab is where more are added.

- **Hold-out.** While a verified query is tested, it is left out of the verified examples of that trial's prompts. `GroundingService.buildContextPack` takes `options.excludeVerifiedQueryIds`, passed to `VerifiedQueriesService.findSimilar` (`excludeIds`, filtered in the query and in process); `DataAgentAgentService.executeAgent` passes it only when its optional `options.excludeVerifiedQueryIds` is given, which only the benchmark trial executor does. A normal chat's call is unchanged. Nothing stored changes: the hold-out is per call, and `apps/api/test/architecture/verified-queries.spec.ts` still holds (the benchmark only reads the table).
- **Reference SQL** runs on the ontology's existing connection through `runValidatedQuery` (read-only validator, dry run, no repair) before the agent is called. Its rows are compared in memory and never stored, logged or audited; a trial keeps row counts and the kind of mismatch. A reference that fails is an `error` (`reference_error`) for every arm, with the validation error in the trial's `reference` check; an error raised while the statement ran has quoted values removed.
- **Access.** Starting needs `benchmarks:run` and `ontologies:read`; audit meta holds ids and counts. It works while the ontology is switched off in the Data Agent.

---

### 3. Create Ontology

```http
POST /api/ontologies
```

**Permission:** `ontologies:write`

**Request Body:**
```json
{
  "name": "Sales Analytics Ontology",
  "description": "Graph representation of sales data",
  "semanticModelId": "uuid"
}
```

**Validation Rules:**
- `name`: Required, 1-255 characters
- `description`: Optional, max 1000 characters
- `semanticModelId`: Optional; when given it must reference a "ready" semantic model. Without it, see [Ontology without a semantic model](#ontology-without-a-semantic-model); the rest of this section is about an ontology with one

**Response (201):**
```json
{
  "data": {
    "id": "uuid",
    "name": "Sales Analytics Ontology",
    "status": "creating",
    "createdByUserId": "uuid",
    "createdAt": "2024-01-15T10:00:00Z"
  }
}
```

**Response (400):** Validation error or semantic model not ready

**Response (404):** Semantic model not found, or no `use` on it (the same body; checked before the token budget)

The creator owns the ontology. It is private until [shared](../API.md#sharing).

**Side Effects:**
- Creates `Ontology` record with status "creating" and answers with it at once; the response has no `businessSeed`
- Builds the graph in the background (`OntologiesService.createInBackground`), because on a large semantic model the build takes longer than a proxy waits for a request
- Records the five steps of the [build](#builds-ob4-694) in `ontology_builds`; the responses hold it as `build`
- Once the graph is loaded and embedded, seeds a draft business model from the semantic model (BO.5, see [Seed](#seed-bo5)), projects it and embeds it. A failed step is recorded; it never fails the ontology
- Then sets status "ready" or "failed"; clients poll `GET /api/ontologies/:id` or the list
- Then writes the audit event `ontology.created` (meta: `name`, `semanticModelId`, `status`, `buildStatus`, `failedStep`, `failedStepCode`, and `businessSeed`, `businessSeedConcepts` when a seed ran) and starts the value index refresh

**Process:**
1. Validate semantic model is "ready"
2. Create ontology record in PostgreSQL (createdByUserId: userId)
3. Parse OSI model from semantic model
4. Create Dataset nodes in Neo4j (this and steps 5 and 6 in batches, see [Writing and deleting the graph](#writing-and-deleting-the-graph))
5. Create Field nodes with HAS_FIELD relationships
6. Create RELATES_TO relationships between datasets, Metric nodes and the OntologyMeta node, check the counts, then store the embeddings
7. Seed the business layer, project it and embed the concepts (only when the graph loaded)
8. Set the ontology status and counts, and end the build
9. Write the audit event and start the value index refresh (refresh only when `ready`)

Steps 3 to 9 run after the response. `OntologiesService.create()` still waits for the whole build; the benchmark suite install and the generated semantics use it.

**Failure:** only a failed graph load sets status `failed` with `errorMessage`; a later failed step leaves the ontology `ready` with a `partial` build (see [How a failure ends](#how-a-failure-ends)). A build lives in the API process, so a restart or a crash cuts it short. An API process then ends the abandoned build and marks an ontology still `creating` as `failed` with `The build was interrupted by an API restart. Try the build again.` (see [Restart](#restart)). A [retry](#8-retry-a-build) then builds it from step 1, concepts included.

#### Ontology without a semantic model

An ontology can start from the business concepts (BF.1, #1228; design: [`BUSINESS-FIRST-ONTOLOGY.md`](BUSINESS-FIRST-ONTOLOGY.md)). `POST /api/ontologies` without `semanticModelId` creates it `ready` at once: `semantic_model_id` is null, the counts are 0, there is no build, no seed and no value index refresh, and `dataAgentEnabled` is true. `ontology.created` is audited with `semanticModelId: null`.

The web also starts one **from a file** (#1295; no new route or import code). The ontology is created first, then:

- **Excel workbook:** the dialog uploads it to `POST /business/excel/check` (Merge) and opens `/ontologies/:id?excel=<jobId>`, where the page shows the check and its preview. The address keeps `?excel=<jobId>` while the dialog shows that check, so a reload shows it again; it goes when the dialog closes, another check starts or the import starts.
- **YAML or JSON:** the file is held in memory (`components/ontologies/pendingImport.ts`, given out once) and the page opens the import dialog, which runs its dry run in Merge by itself. A reload leaves the empty ontology.
- **A failed upload** keeps the dialog open with the ontology already created: **Upload again** repeats the upload only, **Close** opens the empty ontology.

| Part | Behaviour |
|---|---|
| Business layer | Works, projection and search included. Every write stores one version of [change history](CHANGE-HISTORY.md); reading, comparing, pinning and restoring work the same |
| Rebuild, build retry, value index refresh, verified query create, update and validate, Ontology Doctor run, business seed (every mode), answer review | 409 `ONTOLOGY_NO_SEMANTIC_MODEL` |
| Concept mapping | 409 `ONTOLOGY_NO_SEMANTIC_MODEL`: there is no dataset to point at. An import leaves the data links out and lists them ([below](#ontology-files-and-their-data-osl8-1511)). Removing a mapping and `POST /business/validate` are allowed |
| Graph, slices, RDF, values, verified queries | Empty |
| Scheduled and triggered check-ups, seed backfills, benchmark suites | Leave it out |
| Home | Offered for asking, after the ontologies with data the person has not used either. No semantic model name and no "out of date" notice |
| Data Agent and MCP | Explains its terms and refuses data questions, naming what has no data ([DATA_AGENT.md](DATA_AGENT.md#21-business-only-ontologies)). Starter questions ask for definitions. It can be switched off and on |
| Deletion | As any other; the preview has `semanticModel: null` |

The check is in one place, `apps/api/src/ontologies/no-semantic-model.ts`. `test/ontology-without-model.pg.integration.spec.ts` calls every ontology route on such an ontology and takes the list of routes from the controllers: a new route needs a case there.

**Rollback.** The migration only drops `NOT NULL` on `ontologies.semantic_model_id` and changes no row. An earlier build does not know a null model and fails on these ontologies. Before rolling back, delete every ontology without a semantic model, or [connect it to one](#connecting-data-bf9):

```sql
SELECT id, name FROM ontologies WHERE semantic_model_id IS NULL;
```

#### Connecting data (BF.9)

An ontology without a semantic model gets its data in three steps (#1236; routes and examples: [API.md](../API.md#put-ontologiesidsemantic-model) and [Connecting concepts to data](../API.md#connecting-concepts-to-data-bf9)). A person does each of them; no MCP tool, Data Agent code or job does.

1. **Connect.** `PUT /api/ontologies/:id/semantic-model`. One transaction (`OntologyBuildService.claimConnection`) sets the model, claims the build and records the version `data_connected` in [change history](CHANGE-HISTORY.md), also when the layer has no root record yet. The usual five steps then build the graph. Concepts stay as they are; the seed runs only when there is none. When the build fails, the ontology is `failed` with its model, and [retry](#8-retry-a-build) goes on. The model cannot be changed or taken away.
2. **Suggest.** `POST .../business/mapping-suggestions` compares each concept without data with the datasets, in code (`business/mapping-suggestions/mapping-matcher.ts`): names, labels, other names, descriptions, value kinds, keys and declared relationships, and the embeddings a build stored in the graph. It calls no model, reads no data source and writes nothing. The same layer and model give the same answer. When the graph does not answer in 5 seconds, names alone decide.
3. **Apply.** `POST .../business/mappings/apply` checks what the person confirmed, builds the Ossie mappings (`mapping-builder.ts`) and writes them through `BusinessOntologyService.write` as one version, `mappings_connected`. It never replaces a mapping.

**What `strong` means.** Everything below must hold. Some evidence with a doubt is `check`; no evidence is `none`.

| Of | `strong` |
|---|---|
| Dataset | A name of the concept (technical, display or other name) is a name of the dataset (name, label or other name), after words such as `dim`, `tbl` or `master`, plural and letter case are taken out; it has a `primary_key` or unique key; the concept has identifying attributes, and they are on exactly that key; at least half of the attributes have a fitting field; no value kind differs; and no other dataset or concept is as close |
| Attribute | The names are the same, or both are the only key; the value kind fits; only one field fits. A field with the name of the attribute goes before a bare `id` that is the key, and is then `check` |
| Relationship | Exactly one declared relationship joins the two datasets, no other relationship of the concept gets it (`shared_declared`), the concept is not its own target (`to_itself`: "manages" and "reports to" are the same join), and both datasets are `strong` or already connected |

- Two concepts never have the same dataset as `strong`: both are `check`, `wanted_by_another`.
- Words are compared in any script, without Latin accents, and singular with plural in English and Spanish (`proveedor`, `proveedores`). Usual short forms are read in full (`no`, `amt`). `inv`, `prod`, `emp` and `supp` have several meanings: alone they are a guess and give `check` at most, but `inv_no` in a table `invoices` is no doubt. The name of a value type is a name of its attribute only when no other attribute has that type and it says no less than the attribute (`Name` for "Contact name" does).
- A similarity of meaning counts from 0.85 and is never enough for `strong`. A dataset whose name says nothing is a candidate only when at least two telling field names, and half of the attributes, are the same.
- Numbers, texts, dates and flags are different value kinds. Only a clear difference counts: a field without a type fits any.
- A relationship between more than two concepts gets no suggestion. Neither does a value type or a calculated concept, or a calculated attribute.
- At most 20 datasets are compared field by field for one concept (`MAX_COMPARED_TABLES`): those with the same name first, then those with the most fields named like an attribute. The few found by their fields alone are extra. The API answers other requests between two concepts, and the request ends with 504 after 50 seconds.
- Times (2026-12-27, a shared machine with 4 cores): 100 concepts over 300 datasets of 30 fields took 0.6 s, over 500 datasets of 100 fields 1.4 to 1.7 s, and 1.7 s where every one of 500 datasets shares a word with every concept, with no pause between two steps longer than 42 ms.

**A relationship through the other table.** "Supplier holds Contract" is a column of `contracts`, so the mapping of Supplier reads `contracts` too, and Supplier `MAPS_TO` both datasets. The relationship cannot be answered without it. The consequence: a question about suppliers can bring `contracts` into the [grounding](DATA_AGENT.md#business-concepts-bo13-215) as well. Leave the relationship out, or put it on the other concept ("Contract is held by Supplier"), to avoid that. The seed writes only links whose foreign key is in the concept's own table.

**Afterwards.** The status of each concept is derived as always. What stays without data is refused with `no_data_yet`. Run `mode: "add_missing"` of the seed after applying, not before: it skips a dataset that a mapping names. The two routes also work on an ontology that always had a semantic model, for concepts without data.

**Screens** (BF.10, #1237). "Connect data" on the ontology page opens the dialog that chooses the semantic model, or, when there is one, `/ontologies/:id/connect` with the concepts without data. The screen reads the layer version first and the suggestions after it, 50 concepts per request, asks again for one concept when the person chooses another table, and sends every confirmed concept in one `mappings/apply`. Nothing is confirmed beforehand. The choices are kept in the person's browser until they are applied. On a 409 the screen reads both again and keeps the choices that still hold. A relationship whose other concept has no data is left out of the write and the screen says so; because a mapping is never replaced, it is added later in the Data tab of the concept. Behaviour: [UX-DESIGN-SYSTEM.md](../UX-DESIGN-SYSTEM.md), "Connect data".

![Connecting concepts to data: the concepts at the left, the table, fields and reasons of the chosen one at the right](../ux/screenshots/web-ontology-connect-concepts-desktop-dark.png)

**A table that is missing** (OSL.3 #1506). The screen adds no table itself. It links to "Add table" of the semantic model (`?addDataset=1&forOntology=<id>&forConcept=<name>`), only for someone who may edit that model (`semanticModel.canEdit` of the data link). Both names shown there are read from the API by id. With `graph: out_of_date` the screen offers **Rebuild ontology** (`POST /api/ontologies/:id/rebuild`), follows the build and then reads the data link and the suggestions again. A rebuild changes no concept, and the choices of the browser survive it; one whose table is gone is dropped with a sentence.

---

### 4. Delete Ontology

```http
DELETE /api/ontologies/:id
POST /api/ontologies/:id/deletion/continue
GET /api/ontologies/:id/deletion/preview
```

**Permission:** `ontologies:delete` (all three). Shapes and errors: [API.md](../API.md#delete-ontologiesid). No MCP tool and no Data Agent code reaches a deletion.

`DELETE` answers **202** with the ontology in `deleting` and its `deletion`; a deletion runs in the background (#744, `apps/api/src/ontologies/deletion/`). It cannot be stopped or undone. When it ends, `GET` answers 404.

![Delete confirmation with the counts of what goes and a field to type the ontology name](../ux/screenshots/web-ontology-delete-confirm-desktop-dark.png)

*The confirmation shows the preview counts and what is not touched (sample data).*

**What goes:** the physical graph and the business projection in Neo4j; business model, concepts, relationships and mappings; verified queries; value index; Doctor runs, findings, acknowledgements and schedule; **every user's chats on it** with messages, traces, shared links, feedback and answer reviews; preferences scoped to it; the build row. **What stays:** the semantic model (which cannot itself be deleted while an ontology uses it, 409 `SEMANTIC_MODEL_IN_USE`), its connections, the warehouse data, benchmark results (their links are set to null) and audit events.

**Claim.** The claim locks the ontology's row (as in [One build at a time](#one-build-at-a-time)), sets `status` to `deleting` and creates the `ontology_deletions` row in one transaction. So of two simultaneous `DELETE` calls one wins (409 `ONTOLOGY_DELETING`), and a running build refuses it (409 `ONTOLOGY_BUILDING`).

**Steps** (stable keys, in this order):

| Key | What it does | Counted |
|---|---|---|
| `take_out_of_use` | Stops the value index refresh, cancels a live Doctor check-up, waits for a running projection refresh, drops the caches | none |
| `delete_graph` | Removes the [build fence](#restart), then deletes the physical graph in batches; checks that no node is left | nodes |
| `delete_glossary` | Deletes the business projection in batches, checked empty; then relationships, mappings and concepts in PostgreSQL, in batches | nodes and rows |
| `delete_chats` | Every chat, benchmark trial chats included, 10 per transaction; traces and, for long chats, messages first in batches of their own | chats |
| `delete_rest` | Verified queries, value index, Doctor history and change history in batches; checks both graphs again; last, the ontology's row, whose cascade takes the rest | rows |

- Every count is taken before the first deletion. `percent` is items deleted out of items counted, at most 99, and never goes down.
- **The ontology's row goes last, and only after both graphs are confirmed empty.** A failure stops the deletion; it is never skipped.
- **Fence first.** Removing the fence waits for an open write of a build that lost its claim and refuses later ones. A write that stays open for 60 s counts as a passing failure (see Retry), so the deletion can stop with `graph_unavailable` and be continued.
- Every step deletes what is there now, so it can run again. Progress is stored with a batch, at most once a second.
- **Retry.** A passing failure (lost connection, timeout, deadlock) is tried 3 times, with waits of 2 s and 8 s; a try that deleted something starts the count again. Then `status` is `stopped` with `graph_unavailable`, `database_error` or `internal`, and `POST .../deletion/continue` goes on at the first step that is not done.
- **Restart.** At start-up and every 30 s an API process takes over `running` deletions that were released by a shutdown or have had no heartbeat for 2 minutes. The claim token makes every write conditional, so a worker that lost its claim stops before its next batch. A maintenance command without an HTTP server resumes nothing. A `deleting` ontology is not touched by the sweep of interrupted builds.
- **Other writers** refuse a `deleting` ontology (409 `ONTOLOGY_DELETING`; the Data Agent `ONTOLOGY_NOT_AVAILABLE`; MCP unknown): see [API.md](../API.md#a-deleting-ontology). Inside a write transaction the row is read `FOR SHARE` (`deletion/deletion-guard.ts`), and the projection checks before each transaction that creates nodes. An answer running on a deleted chat ends with `chat_deleted` and writes nothing.
- **Audit:** `ontology.deletion_started`, `ontology.deletion_stopped` (step, code), `ontology.deletion_continued` (step) and `ontology.deleted` (name and items deleted per step). The store and logs hold ids, codes, counts and times only.
- Benchmark suites use `OntologiesService.deleteAndWait`, the same steps in process.

**Deletion record.** Table `ontology_deletions` (model `OntologyDeletion`), one row per ontology, removed with it: `ontology_id` (key, cascade), `status` (`running` \| `stopped`), `steps` (JSONB `{ key, state, done, total, errorCode }`), `attempt`, `error_code`, `heartbeat_at`, `claim_token`, `started_by_user_id` (set null), `started_at`, `stopped_at`, `updated_at`.

**Progress in responses.** `deletion` also has `updatedAt` (last progress or sign of life), `canCancel` (always `false`) and `canRetry` (`true` when `stopped`): [API.md](../API.md#the-deletion-object-744). The deletion is a `resume` job of the [job module](../ARCHITECTURE.md#57-background-jobs); its percentage counts items, not step weights.

**Preview.** Counts of what would go (chats, people, shared links, concepts, verified queries, graph, check-ups), the semantic model that stays and what blocks a deletion now. It changes nothing, is not audited, and `graph` is `null` when Neo4j does not answer within 3 seconds or when the ontology has no semantic model, and so no data graph.

**Graphs left by earlier versions.** Before #744 a failed Neo4j deletion only logged a warning, and deleting a semantic model cascaded to its ontologies without cleaning Neo4j. `node scripts/clean-orphan-graphs.mjs --dry-run` lists graphs whose `ontologyId` has no row in PostgreSQL (a build fence left alone counts too); `--yes` deletes them (`--allow-empty` when the `ontologies` table is empty). It never touches a node with another label or a foreign id. **Warning:** if another deployment shares the Neo4j with its own PostgreSQL, its graphs are listed as orphans and `--yes` deletes them.

---

### 5. Get Ontology Graph

```http
GET /api/ontologies/:id/graph
```

**Permission:** `ontologies:read`

**Response (200):**
```json
{
  "data": {
    "nodes": [
      {
        "id": "customers",
        "label": "Dataset",
        "properties": {
          "name": "customers",
          "source": "public.customers",
          "description": "Customer master data",
          "fieldCount": 5
        }
      },
      {
        "id": "customers.customer_id",
        "label": "Field",
        "properties": {
          "name": "customer_id",
          "datasetName": "customers",
          "description": "Unique customer identifier",
          "isTime": false
        }
      }
    ],
    "edges": [
      {
        "id": "customers-HAS_FIELD-customer_id",
        "source": "customers",
        "target": "customers.customer_id",
        "label": "HAS_FIELD"
      },
      {
        "id": "orders-RELATES_TO-customers",
        "source": "orders",
        "target": "customers",
        "label": "RELATES_TO",
        "properties": {
          "name": "fk_orders_customer_id",
          "from": "orders",
          "to": "customers",
          "fromColumns": "[\"customer_id\"]",
          "toColumns": "[\"customer_id\"]",
          "yaml": "name: fk_orders_customer_id\nfrom:\n  dataset: orders\n  field: customer_id\nto:\n  dataset: customers\n  field: customer_id\n"
        }
      }
    ]
  }
}
```

**Response (404):** Ontology not found

**Note:** Returns graph data (nodes and edges) that the web graph view turns into Cytoscape elements. Node and edge `properties` are the stored properties except `embedding`: embeddings never leave the API.

### 5a. Graph slices (OB.8)

```http
GET /api/ontologies/:id/graph/overview
GET /api/ontologies/:id/graph/datasets/:name
GET /api/ontologies/:id/graph/search?q=&limit=
```

**Permission:** `ontologies:read`. Code: `graph-slices.controller.ts` and `graph-slices.service.ts` in `apps/api/src/ontologies/`. `GET /graph` above is unchanged. Response examples are in [`docs/API.md`](../API.md), "Graph slices".

| Route | Returns | Limits |
|---|---|---|
| `overview` | `{ ontologyId, datasets: [{ name, label, fieldCount }], relationships: [{ name, from, to }], metrics: [{ name, label, datasets }], totals, truncated }`; `from`, `to` and `datasets` are indices into `datasets`; no fields, YAML or descriptions | 5,000 datasets, 20,000 relationships, 5,000 metrics |
| `datasets/:name` | `{ dataset, fields, relationships, related, metrics, metricEdges, truncated }`, nodes and edges as in `GET /graph`; `related` (the datasets at the other end) comes without `yaml`; 404 `DATASET_NOT_FOUND` | 2,000 fields, 500 relationships, 500 metrics |
| `search` | `{ items: [{ type, name, label, dataset, datasets? }], truncated }`; names and labels that contain `q`, ignoring case; datasets, then metrics, then fields; exact matches, then prefixes | `q` 1-200; `limit` 20 by default, at most 50 |

Rules:

- Read-only. Every statement filters by `ontologyId` and has an explicit `LIMIT` (`GRAPH_SLICE_CYPHER`).
- `truncated` says that a limit left something out. In the overview, `totals` still holds the real counts.
- The search text is never logged or audited.
- An unknown ontology is 404 and one that is not `ready` is 400, as for `GET /graph`.

How the web app uses them: [`docs/ONTOLOGY-EXPERIENCE.md`](../ONTOLOGY-EXPERIENCE.md), "Physical view".

### 5b. Data link and the ontologies of a model (OSL.1)

```http
GET /api/ontologies/:id/data-link          # ontologies:read, level use
GET /api/semantic-models/:id/ontologies    # semantic_models:read, level use
```

The facts that link an ontology to its data. Code: `data-link.service.ts`, `data-link.controller.ts` and `model-ontologies.controller.ts` in `apps/api/src/ontologies/` (the second route lives here because the semantic models do not import the ontologies). Fields and examples: [`docs/API.md`](../API.md), "GET /ontologies/:id/data-link". Both only read PostgreSQL and the graph: no warehouse, no model call, not audited, never a description, expression or query text.

- **Whether the graph is current** is told by `sourceModelHash` alone (`graphState`): `current`, `out_of_date` or `unknown` (no model or no recorded hash). `sourceModelVersion` is not compared: a version also rises for changes that leave the graph as it is.
- **`data-link`** lists the datasets of the stored model, with their source read through `dataset-source.ts` and `SemanticModelSourcesService` (`sourceKey: null` when it cannot be told) and `inGraph` from the dataset names of the graph. It answers for an ontology of any status; at most 5,000 tables (`truncated`).
- **A hidden model** (no `use` on it): `semanticModel: { "hidden": true }`, no `sources`, and `tables` from the graph only, with `sourceKey: null` and `notInGraph: 0`. No connection name reaches the person.
- **`.../ontologies`** lists the ontologies on the model that the person reaches and counts the others in `hidden`; without `ontologies:read` all are counted there and `items` and `tables` are empty. `tables` has every dataset of the stored model, with the concepts whose stored mapping reads it (`[]` when none).
- **Concept counts** come from `conceptDataCounts` (`business/mapping-status.ts`): entity concepts that are not calculated, and those of them that are `mapped` or `partial` ([Mapping status](#mapping-status-bo6)).

---

### 6. Export Ontology as RDF

```http
GET /api/ontologies/:id/rdf
```

**Permission:** `ontologies:read`

**Response (200):**
```json
{
  "data": {
    "rdf": "@prefix knecta: <http://knecta.io/ontology#> .\n@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n...",
    "name": "Sales Analytics Ontology"
  }
}
```

**Response (400):** Ontology not in ready status

**Response (404):** Ontology not found

**RDF Format:** Turtle (.ttl)

**Namespaces:**

| Prefix | URI |
|--------|-----|
| `knecta:` | `http://knecta.io/ontology#` |
| `rdf:` | `http://www.w3.org/1999/02/22-rdf-syntax-ns#` |
| `rdfs:` | `http://www.w3.org/2000/01/rdf-schema#` |
| `xsd:` | `http://www.w3.org/2001/XMLSchema#` |
| `dcterms:` | `http://purl.org/dc/terms/` |

**RDF Mapping:**

| Neo4j Element | RDF Type | URI Pattern | Key Properties |
|---|---|---|---|
| Ontology metadata | `knecta:Ontology` | `knecta:Ontology_<id>` | `dcterms:title`, `dcterms:description`, `dcterms:created`, `knecta:nodeCount`, `knecta:relationshipCount`, `knecta:hasDataset` |
| Dataset node | `knecta:Dataset` | `knecta:Dataset_<name>` | `rdfs:label`, `knecta:source`, `rdfs:comment`, `knecta:hasField` |
| Field node | `knecta:Field` | `knecta:Field_<dataset>_<field>` | `rdfs:label`, `knecta:expression`, `knecta:fieldLabel`, `rdfs:comment`, `knecta:belongsToDataset` |
| RELATES_TO edge | `knecta:Relationship` | `knecta:Rel_<name>` | `rdfs:label`, `knecta:fromDataset`, `knecta:toDataset`, `knecta:fromColumns`, `knecta:toColumns` |
| Metric node (v2) | `knecta:Metric` | `knecta:Metric_<name>` | `rdfs:label`, `rdfs:comment`, `knecta:expression_<DIALECT>` (one per dialect), `knecta:synonym`, `knecta:aiContext`, `knecta:usesDataset`, `knecta:unresolved` (only when true); linked from the ontology by `knecta:hasMetric` |

A query dataset (#674) has no `knecta:source`. It has `knecta:sourceKind "query"` and one `knecta:readsTable` per table its query reads (none for a graph built earlier, until a rebuild). The query is never exported.

**Library:** n3 (Node.js RDF serializer)

**Frontend Integration:**
- "RDF" in the window that **Export** opens in the header of the ontology detail page ([Package](#package-osl10-1513))
- Visible when ontology status is `ready`
- Downloads `.ttl` file with ontology name

**Example Output (abbreviated):**
```turtle
@prefix knecta: <http://knecta.io/ontology#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix dcterms: <http://purl.org/dc/terms/> .

knecta:Ontology_abc123 a knecta:Ontology ;
    dcterms:title "Sales Ontology" ;
    knecta:hasDataset knecta:Dataset_customers, knecta:Dataset_orders .

knecta:Dataset_customers a knecta:Dataset ;
    rdfs:label "customers" ;
    knecta:source "public.customers" ;
    knecta:hasField knecta:Field_customers_customer_id .

knecta:Field_customers_customer_id a knecta:Field ;
    rdfs:label "customer_id" ;
    knecta:expression "customer_id" ;
    knecta:belongsToDataset knecta:Dataset_customers .

knecta:Rel_fk_orders_customer a knecta:Relationship ;
    knecta:fromDataset knecta:Dataset_orders ;
    knecta:toDataset knecta:Dataset_customers ;
    knecta:fromColumns "customer_id" ;
    knecta:toColumns "customer_id" .
```

---

### 7. Rebuild Ontology

```http
POST /api/ontologies/:id/rebuild
```

**Permission:** `ontologies:write`

Reloads the ontology's graph from its linked semantic model, as graph version 2. The ontology keeps its id, so its chats and preferences are kept.

It needs `edit` on the ontology only, not the connection or the semantic model, also when you cannot open that model: it reads what the model already declares, chosen by code. The same holds for the value index refresh.

**In the request** (`OntologiesService.rebuildInBackground`):
1. Checks the ontology exists (404) and that its semantic model exists, is `ready` and has model data (400)
2. Claims the ontology and sets status `creating` (see [One build at a time](#one-build-at-a-time)); **409** `ONTOLOGY_BUILDING` while a build runs
3. Answers **202** with the ontology and its `build`

**In the background**, the five steps of a build:
1. `load_graph`: deletes the ontology's physical Neo4j graph, in batches (the business projection is kept), and recreates it from the semantic model (datasets, fields, relationships, metrics, model context)
2. `embed_graph`: generates the dataset, field and metric embeddings
3. `seed_concepts`: checks the business layer (BO.5, see [Rebuild and the business layer](#rebuild-and-the-business-layer)): no concept is deleted or changed
4. `project_concepts` and 5. `embed_concepts`: refreshes the projection

Then, once each:
- re-validates the verified queries (DA2.15, see [Verified queries and connections](#verified-queries-and-connections)), when the graph was loaded
- sets status `ready` with new `nodeCount` / `relationshipCount`, or `failed` with `errorMessage`, in one transaction with the end of the build and its `report`
- invalidates the join path resolver's cached topology (`JoinPathResolverService.invalidate`) and the grounding catalog (`GroundingService.invalidate`), whether the rebuild worked or not
- creates audit event `ontology.rebuilt` (meta: `name`, `semanticModelId`, `status`, `buildStatus`, `failedStep`, `failedStepCode`, `nodeCount`, `relationshipCount`, and `verifiedQueriesChecked`, `verifiedQueriesDisabled`, `verifiedQueriesNotChecked`, `businessConcepts`, `businessConceptsWithGaps` when they were checked, and `relationshipsHeldBack` when there are any)
- when `ready`: refreshes the value index and emits the rebuild event the Ontology Doctor listens to

**`build.report`** (`BuildReport`, `build/build-steps.ts`): `{ verifiedQueries?: { checked, disabled: [ids], notChecked?: [ids] }, concepts?: { checked, gaps: [concept names], descriptionsBehind? }, relationships?: { heldBack } }` (`relationships`: the [held-back relationships](#held-back-relationships-1345) of the graph, absent when there are none, also in a first build's report) (`descriptionsBehind`: see [Rebuild and the business layer](#rebuild-and-the-business-layer)). It never holds a question, SQL or an error message.

**Response (400):** linked semantic model missing, not ready or empty · **(403)** missing `ontologies:write` · **(404)** ontology not found · **(409)** `ONTOLOGY_BUILDING`

`OntologiesService.rebuild()` does the same and waits for the end; the benchmark suite install uses it and fails when the ontology does not end `ready`. Questions asked in a chat while the graph is rebuilt may fail (the ontology is not `ready`).

**Frontend:** a "Rebuild" action on the ontology detail page (hidden without `ontologies:write`, while the status is `creating`, and after a failed build, where the card offers "Try again"), behind a confirmation.

---

### 8. Retry a Build

```http
POST /api/ontologies/:id/build/retry
```

**Permission:** `ontologies:write`

Continues the last build from its first failed step, in the background, and answers **202** with the ontology and its `build` (kind `retry`).

- **The ontology is `failed`: all five steps run**, exactly as a rebuild, and the status is `creating` meanwhile. This is also the case when the graph had been loaded and a restart cut a later step short. The row then never got the counts and the model hash of that graph, so nothing says which semantic model it was built from, and it is not trusted. It is the repair of a failed creation from before builds were recorded, too. Concepts whose text did not change keep their embeddings.
- **The ontology is `ready`: only the first failed step and the later ones that are not done run.** The status stays `ready` and questions keep working. After a failed `embed_graph` that is one step, because the build went on without it. `embed_graph` embeds only the nodes without a vector (`embedGraph(..., { onlyMissing: true })`). `project_concepts` always refreshes the whole projection, so it does not matter whether a read has repaired a stale one in between. The percentage starts from the steps that are done.

A retry of later steps loads no graph, so verified queries, the value index and the rebuild event stay out of it. It drops the grounding catalog, which knows which nodes have a vector. Audit event: `ontology.build_retried` with `{ step, outcome }`; a retry of all steps writes `ontology.rebuilt` as well.

**Response (400), (403), (404):** as for a rebuild · **(409)** `ONTOLOGY_BUILDING` while a build runs, `NOTHING_TO_RETRY` when the ontology is `ready` and no step failed

#### One build at a time

`OntologyBuildService.claimRebuild`, `claimRetry` and `claimDeletion` decide who may work on an ontology. Each locks its row (`SELECT ... FOR NO KEY UPDATE`), reads the status and the build, and writes its claim in the same transaction. So one of several simultaneous requests wins, also when they reach different API processes. A build runs when the status is `creating`, or when the build row of a `ready` ontology says a retry is `running`. A `deleting` ontology refuses every claim (409 `ONTOLOGY_DELETING`).

**Restart.** An abandoned retry on a `ready` ontology is ended as `partial`, with the step it was in `failed` (`interrupted`), and the ontology stays `ready`. An abandoned retry of all steps ends `failed`, like a creation. Both can be tried again. See [Restart](#restart).

Tests: `src/ontologies/ontologies.build.spec.ts` (a retry from each step, both 409 codes), `test/ontology-build.pg.integration.spec.ts` (opt-in, real PostgreSQL: simultaneous requests from two processes, a restart, a failed creation that ends `ready` with its concepts), `test/ontology-build-claims.pg.integration.spec.ts` (opt-in: build claims and abandoned builds).

---

### Data Agent use of metrics and model context

For a version 2 ontology, `DataAgentAgentService` loads `getModelContext` and `listMetrics` once per question into the graph state (`semanticContext`). The Planner and SQL Builder prompts then get a **Model Context** section and a **Metrics** section (`apps/api/src/data-agent/agent/prompts/metrics.prompt.ts`): name, description, synonyms and the expression for the connection's dialect (Snowflake → `SNOWFLAKE`, Databricks → `DATABRICKS`, otherwise `ANSI_SQL`, falling back to `ANSI_SQL` then the first defined). The prompt says a metric that matches the question must be used exactly as defined.

- Planner: metrics with at least one dataset among the pre-matched datasets.
- SQL Builder: metrics whose datasets are all in the join plan.
- Unresolved metrics are always listed, flagged. With no datasets in scope, all metrics are listed.

For a version 1 ontology (or if reading fails) `semanticContext` is `null` and the prompts are unchanged.

---

### 9. Value index status

```http
GET /api/ontologies/:id/values
```

**Permission:** `ontologies:read`

Returns the state of the ontology's value index, never its values:

```json
{
  "data": {
    "ontologyId": "uuid",
    "enabled": true,
    "state": "idle",
    "progress": null,
    "refresh": null,
    "lastRefreshedAt": "2026-12-14T10:05:00.000Z",
    "fieldsIndexed": 12,
    "fieldsSkipped": 40,
    "valuesStored": 830,
    "fields": [
      { "dataset": "customers", "field": "state", "indexed": true, "distinctCount": 51, "reasonSkipped": null, "refreshedAt": "...", "hasRange": false, "rangeRefreshedAt": null },
      { "dataset": "customers", "field": "email", "indexed": false, "distinctCount": null, "reasonSkipped": "deny_pattern", "refreshedAt": "...", "hasRange": false, "rangeRefreshedAt": null },
      { "dataset": "orders", "field": "order_date", "indexed": false, "distinctCount": null, "reasonSkipped": "time", "refreshedAt": "...", "hasRange": true, "rangeRefreshedAt": "..." }
    ]
  }
}
```

`refresh` is the [stored refresh](#stored-refresh-825), running or ended, or `null` when there was none. `state` is `running` while a refresh runs, in any API process (then `progress` has `fieldsDone`, `fieldsTotal`, `startedAt`). `reasonSkipped` is one of `not_text`, `calculated`, `key`, `time`, `sensitive`, `deny_pattern`, `no_source`, `stats_failed`, `no_values`, `too_many_values`, `input_too_large`, `field_cap`, `values_failed`, with several connections `source_unavailable`, `source_unresolved`, and for a query dataset `query_not_read_only`, `query_not_supported`. `hasRange` and `rangeRefreshedAt` tell whether and when the dates a time field covers were read (see "Date ranges of time fields"), never the dates.

**Response (404):** ontology not found

### 10. Refresh the value index

```http
POST /api/ontologies/:id/values/refresh
```

**Permission:** `ontologies:write`

Starts a background refresh and answers **202** with the status (`state: "running"`); poll the status endpoint. **(400)** the value index is switched off, or the ontology is not `ready` · **(404)** not found · **(409)** `VALUE_INDEX_REFRESHING`: a refresh already runs, in any API process; or `ONTOLOGY_DELETING`.

---

## Builds (OB.4, #694)

A build is what `POST /api/ontologies` and a rebuild run. The API records which step it is in, how far it is and how it ended. Code: `apps/api/src/ontologies/build/` and `runSteps` / `endBuild` in `ontologies.service.ts`. Response shape: [`API.md`, The `build` object](../API.md#the-build-object-ob4).

### Steps

| Step | Weight | Work | `total` counts |
|---|---|---|---|
| `load_graph` | 15 | Load the data graph (a rebuild deletes the old one first) | Nodes |
| `embed_graph` | 20 | Embed datasets, fields and metrics | Texts |
| `seed_concepts` | 10 | Create: seed the draft business model. Rebuild: check the stored mappings | Concepts |
| `project_concepts` | 15 | Project the business layer into Neo4j | Concepts |
| `embed_concepts` | 40 | Embed the new or changed concepts and relationships | Texts |

`percent` is the weights of the `done` and `skipped` steps plus, for a started step, weight times `done`/`total`, rounded down (`buildPercent`). It is 100 only when the build is `completed`. The value index is not a step.

![Build card at step 2 of 5 with a percentage and the five steps](../ux/screenshots/web-ontology-build-running-desktop-dark.png)

*A creation in progress on the ontology page (sample data).*

Besides the progress, `build` in a response has `updatedAt` (last progress or sign of life), `startedBy` (`{ id, name }` or `null`), `canCancel` (always `false`) and `canRetry` (`true` when the build is `failed` or `partial` and the ontology is not being deleted).

### How a failure ends

| What failed | Next steps | Ontology | Build |
|---|---|---|---|
| `load_graph` | Stay `waiting` | `failed` | `failed` |
| `embed_graph` | Steps 3 to 5 still run | `ready` | `partial` |
| `seed_concepts` | Stay `waiting` | `ready` | `partial` |
| `project_concepts` | Stay `waiting` | `ready` | `partial` |
| `embed_concepts` | None | `ready` | `partial` |

- One text without a vector fails its embedding step.
- Without an embedding provider the two embedding steps are `skipped` (`no_embedding_provider`). A new ontology whose semantic model has no datasets skips steps 3 to 5 (`no_datasets`). Skips do not make a build `partial`.
- A failed step holds a code only: `graph_out_of_memory`, `graph_unavailable`, `embedding_failed`, `timeout`, `invalid_model`, `TOKEN_BUDGET_EXCEEDED`, `interrupted` or `internal`. `buildErrorCode` derives it from the class or code of the error and its causes, never from the message.
- `ontology_builds`, the build logs and the audit meta hold keys, codes, ids and counts: no description, expression, value or provider message. `ontologies.error_message` still holds the message of a failed `load_graph`.

### Storage and order

Table `ontology_builds` (model `OntologyBuild`): one row per ontology, replaced by each new build, deleted with the ontology. Columns: `ontology_id` (key), `kind` (`create` \| `rebuild` \| `retry`), `status` (`running` \| `completed` \| `partial` \| `failed`), `steps` (JSONB, five entries `{ key, state, done, total, errorCode }`), `report` (JSONB: what a rebuild or retry checked, `BuildReport` under [Rebuild Ontology](#7-rebuild-ontology); null otherwise), `started_by_user_id` (set null when the user is deleted), `started_at`, `finished_at`, `updated_at`, `heartbeat_at` (last sign of life) and `claim_token` (the worker that holds the build). Older ontologies have no row.

- `OntologyBuildRecorder` writes when a step starts or ends and at most once per second in between. A failed write is logged and never fails the build. Every write is conditional on the claim token ([Restart](#restart)).
- The ontology stays `creating` until the last step ends, so it cannot be deleted or rebuilt meanwhile.
- The new ontology status and the end of the build are written in one transaction. The final write is tried three times; if it still fails, the status is written alone, only while the build is still held.

### Restart

A build is held by one worker (#772, `build/ontology-build.service.ts`). Claim, heartbeat, sweep and shutdown are those of the [job module](../ARCHITECTURE.md#57-background-jobs) (`common/jobs/`, #820); a build is an `interrupt` job.

- **Claim.** Each build has a claim token in its row. A creation writes the row together with the ontology. The worker gives a sign of life (`heartbeat_at`) every 20 s, also in a maintenance command.
- **Abandoned.** A `running` build with no token, or with no sign of life for 2 minutes.
- **Sweep.** Every API process looks for abandoned builds at start-up and every 30 s; a maintenance command without an HTTP server does not. The running step, or the next waiting one, becomes `failed` with `interrupted`. The build of a `ready` ontology ends `partial`, or `completed` when all steps had ended well; any other ends `failed`, and an ontology still `creating` is marked `failed`. An ontology `creating` with no running build, unchanged for 2 minutes, is marked `failed` too. All can be retried. Several API processes on one database are safe for builds.
- **Lost claim.** A build that lost its claim stops before its next batch or step. A Neo4j transaction already open can still commit, but not after another build has taken the fence or a deletion has removed it. When its ontology is being deleted or is gone, the build also removes its graph.
- **Fence.** The claim is in PostgreSQL and the graph in Neo4j, so each ontology also has one `OntologyBuildFence` node (`build/graph-fence.ts`). A build takes it (stores its claim token, proving the claim while the node is locked) before it writes. Every write of graph data by a build passes the check as `inWrite`: the transaction first locks the node and must find its token, else it rolls back. A deletion removes the node first. A new write path of a build must do the same. The node is not part of the graph and counts nowhere; an ontology without one is normal.
- **Open write.** A new build waits up to 60 s for an open write of the build before, then the step that needed the fence (`load_graph` in a creation or rebuild) fails with `timeout` and can be retried.
- **Seed.** The concept seed commits to PostgreSQL only while the build is still held.
- **Database outage.** An outage shorter than 2 minutes does not by itself end a build.
- **Shutdown.** On SIGTERM or SIGINT the API gives back its running builds and [deletions](#4-delete-ontology), waiting at most 3 s (`common/shutdown.ts`), so the next check acts on them without the 2-minute wait. After a crash it takes up to about 2.5 minutes. Nest's shutdown hooks stay off on purpose: closing the server would wait for open SSE streams. `start:prod` must keep `exec`, or npm does not pass the signal on to Node.
- **Upgrade.** Builds of a version without claim tokens have none, so in a rolling deploy the new version ends the builds the old one is running. The fence needs no migration, but a build of an older version running beside does not respect it.

---

## Value index (DA2.14)

The agent sees column names, types and descriptions, not values. If `state` stores `CA`, a query with `state = 'California'` returns nothing. The value index stores the distinct values of low-cardinality text columns so the agent filters on what the column holds (`apps/api/src/ontologies/value-index/`).

### Tables

- `ontology_field_values`: `id`, `ontology_id` (cascade delete), `dataset_name`, `field_name`, `value` (max 200 characters, exactly as stored in the warehouse), `value_normalized` (lower-cased, accents removed, every run of non-letters/digits collapsed to one space, trimmed), `created_at`. Unique on (`ontology_id`, `dataset_name`, `field_name`, `value`); index on (`ontology_id`, `value_normalized`).
- `ontology_field_value_stats`: one row per field of the last build: `distinct_count`, `indexed`, `reason_skipped`, `refreshed_at`, and for a time field `range_min`, `range_max` (ISO text) and `range_refreshed_at`. Unique on (`ontology_id`, `dataset_name`, `field_name`).

The migration enables `pg_trgm` when the server allows it; without it, matching uses exact and prefix matches only.

### Stored refresh (#825)

The progress and the end of the last refresh are one row per ontology in `ontology_value_refreshes`, so they survive a restart and every API process reads the same. Each new refresh replaces the row, and it is deleted with the ontology. It holds the status, the step, counts, an error code, the claim token, the heartbeat, who started it and the times: **never a value, a field name, a sample or a database message.** The refresh that follows a create or rebuild is a job of its own and writes the row too (with no starter).

- **One step**, `index_fields`, `done` of `total` fields. `total` is counted once, at the start: the text fields and the time fields to be read, each one field (fields skipped before any read are not counted). How many date ranges were read or failed is in the log line of the build, not in this row.
- **Status:** `running`, `completed`, `failed` or `cancelled`. A field that fails is recorded in the statistics and does not fail the refresh.
- **Error codes** of a `failed` refresh: `interrupted` (no process works on it any more: no claim, or no sign of life for 2 minutes), `model_source_missing` or `internal`.
- **One at a time.** A second start while one runs, in any process, is 409 `VALUE_INDEX_REFRESHING`. An abandoned one can be replaced.
- **Cancelled** when the ontology is being deleted or `dataAgent.valueIndex.enabled` is turned off, also when another API process runs it. After that it stores no value. No route cancels a refresh.
- **Interrupted refreshes** are ended by any API process, at start-up and every 30 s. A shutdown gives its refreshes back, so the next check ends them. They are not resumed: start a new one.

### Which fields

From the semantic model (`field-selection.ts`):

1. Text-typed (`data_type` of the field's Knecta extension, or `ai_context.data_type` in a model stored before SMQ.4: varchar, text, char, string, enum and their variants). A field without a recorded type (models generated before data types were recorded) is counted, and skipped as `not_text` when every value read is a number, a date or a boolean.
2. Not a key: not in the primary key or a single-column unique key, not the Knecta `is_primary_key` (extension, or `ai_context.is_primary_key` before SMQ.4), and the name does not look like an id (`id`, `*_id`, `*_key`, `uuid`, `guid`). A foreign-key code such as `customers.state_code` is not a key here: it is what a filter names.
3. Not a time field (`dimension.is_time` or a date/time type), not a calculated expression (the expression must be a plain column name).
4. Not marked sensitive in the field's or dataset's `ai_context` or custom extensions, and the name matches no deny pattern (setting `denyPatterns`).
5. Then the build counts each candidate's distinct values (`DiscoveryService.getColumnStats`) and keeps those with 1 to `maxValuesPerField` values, at most `maxFieldsPerOntology` fields, lowest count first.

### Build

A background job runs after a successful ontology create and rebuild, and on `POST /api/ontologies/:id/values/refresh`. It reads each selected field's distinct values with `DiscoveryService.getDistinctColumnValues(..., sampleRows: null)` (the whole column, read-only path), and the [date range of each time field](#date-ranges-of-time-fields-854). It replaces that field's rows and statistics in one transaction, and at the end removes rows of fields the run did not refresh. A field that fails (count or read) is recorded (`stats_failed`, `values_failed`) and the others go on; the ontology's own status never changes. The job checks the switch before each field and stops when the index is turned off.

With several sources (#648) each field is read on the connection of its dataset. Each connection and database is opened once first: the fields of one that does not open are skipped with `source_unavailable`, those of a dataset whose source the model does not tell with `source_unresolved`, and the rest are indexed. Values stored for a skipped field by an earlier build are removed, as for any field a run did not refresh. A model with no connection fails the refresh (`model_source_missing`). The log names the class of a warehouse error, not its text.

**Query datasets (#673).** A field of a dataset whose source is a [query](SEMANTIC-MODELS.md#reading-a-query-dataset-673) is a candidate under the same rules, deny patterns and caps; its column is a column of the query result. The stored query is checked against the read-only rules first, then read in a read-only session with `semanticModel.queryDatasets.testTimeoutSeconds` for each statement (`COUNT(DISTINCT)`, then `SELECT DISTINCT` up to the cap). This works while `semanticModel.queryDatasets.enabled` is off. Skip reasons:

| `reasonSkipped` | When |
|---|---|
| `query_not_read_only` | The stored query no longer passes the rules, a table outside the model included. Nothing is sent |
| `query_not_supported` | A connection that runs no dataset query |
| `input_too_large` | A query over several connections reads a table with more rows than `dataAgent.research.intermediateRowCap` (#676) |
| `source_unresolved` | The model has no source the query names |
| `source_unavailable` | The session did not open |
| `stats_failed`, `values_failed` | The count or the read of one field failed |

### Date ranges of time fields (#854)

A question about a period can only be answered with "there is no data for those dates" when the agent knows which dates the data covers. So the same refresh reads the earliest and latest value of each time field (`dimension.is_time`).

- **Which fields.** Plain columns only, on top of the text fields: at most `maxFieldsPerOntology` of them, in model order. A key is read too (the day of a calendar table); a sensitive, denied or calculated field is not. The field stays skipped for its values (`time`, or `key`).
- **How.** `DiscoveryService.getColumnStats` on the connection of the dataset: the true `MIN` and `MAX` of the whole column, not of a sample. A field of a query dataset is read through the checked query, in the same read-only session as its text fields.
- **What is stored** (`time-range.ts`):

| In the warehouse | Stored |
|---|---|
| Date | `2024-01-31` |
| Timestamp without a time zone | `2024-01-31T08:30:00`, as it is |
| Timestamp with a time zone | the same instant in UTC, `2024-01-31T14:30:00Z` |
| Timestamp at exactly midnight UTC, data lake connections only | `2024-01-31` |

- **When there is none.** Only ISO dates are read. A value such as `31/12/2024`, `infinity` or a time of day gives no range, because the order of such a column is not known to be the order of its dates. A read that fails also stores nothing, and removes the range of an earlier build. Both are counted in the log line of the build (`date ranges: 12 read, 1 failed`) and never fail the refresh. A column with no value stores the time of the read and no dates.
- **Limits.** The range is as old as the last refresh. A placeholder date such as `9999-12-31` is part of the data, so it is the end of the range.
- **Who reads it.** `ValueIndexReadService.timeRanges(ontologyId, fields)`, used by grounding for the time fields of the pack's datasets (`timeRanges` in the [context pack](DATA_AGENT.md#the-context-pack)); nothing when the index is off. The Data Agent compares them with the period of a question ([period coverage](DATA_AGENT.md#period-coverage-855)).

The ontology detail page shows the indexed field count, the build progress and the last refresh time next to the other counts, with a refresh button for `ontologies:write`.

### Settings

`dataAgent.valueIndex` in system settings (admin card **Administration → AI → Value index**, or `PATCH /api/system-settings`):

| Setting | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Build and match. Turning it off deletes every stored value and statistic. |
| `maxValuesPerField` | `1000` | Fields with more distinct values are skipped. |
| `maxFieldsPerOntology` | `200` | Most fields indexed per ontology, lowest distinct count first. |
| `denyPatterns` | e-mail, phone, ids, passwords, tokens, addresses, names of people, … | Case-insensitive regular expressions matched against field names (and labels), as written and with spaces, hyphens and dots as `_` ([SETTINGS.md](SETTINGS.md#sensitive-column-patterns-dataagentvalueindexdenypatterns-738)). |

### Matching at question time

In `GroundingService.buildContextPack`, with no LLM call:

- The question is normalised like stored values and split into 1–3 word phrases that neither start nor end with a stop word.
- **Exact**: `value_normalized` equals a phrase (uses the index). Then, for phrases of 4+ characters left unmatched, **prefix** (`value_normalized LIKE phrase%`, 3 per phrase), then **trigram** similarity of at least 0.5 when `pg_trgm` is installed (3 per phrase). Matches are ranked exact > prefix > trigram, longer phrases first, at most 25, one per value.
- An **exact** match adds its dataset to the candidates (reason `value`, at most 3 datasets beyond the cap). Prefix and trigram matches never add a dataset.
- `valueMatches: [{ phrase, dataset, field, value, matchType, similarity? }]` in the pack holds the matches of pack datasets.
- `fieldValues: [{ dataset, field, values, distinctCount }]` (optional) lists every value of the indexed fields with at most 30 values of the pack datasets.
- A matching error adds the warning `value_match_failed`, a failed read of the date ranges `time_ranges_failed`; the pack is still built. `timings.valuesMs` reports the time spent.

The Planner and SQL Builder prompts get a **Column Values** section (`apps/api/src/data-agent/agent/prompts/values.prompt.ts`; the SQL Builder only for its datasets) with the rule: a filter literal on one of these columns must be one of the listed values, written exactly; if the user's term matches none, say so in the assumptions (the plan's ambiguities, or the query notes) instead of guessing.

### Privacy

Values and date ranges are warehouse data copied into Knecta: read only through the ontology (`ontologies:read` for the status, which never includes values or dates); never logged or audited; LLM traces store the prompts and therefore contain the values listed there; deleted with the ontology and when the switch is turned off. See `docs/SECURITY-ARCHITECTURE.md`, "Stored warehouse values".

---

## Verified queries and connections

A verified query runs on one connection. With several sources (#648, `verified-queries/verified-query-source.ts`) the tables of its SQL decide which:

- All tables in one source: validated and dry-run there.
- Tables of several sources: refused, 422 `VERIFIED_QUERY_CROSS_SOURCE`. No cross-source form is stored.
- A table name that datasets of two sources share, or SQL whose tables cannot be matched: 422 `VERIFIED_QUERY_SOURCE_AMBIGUOUS`, until the SQL names the schema or database or the request sends `sourceKey`.
- A `sourceKey` the model does not have, or that does not hold the tables: 422 `VERIFIED_QUERY_SOURCE_INVALID`.

A verified query may name a query dataset after `FROM` or `JOIN`, by the dataset name with no schema (#674). It belongs to the connection the dataset's query reads. Its dry run (create, update, validate, rebuild) adds the dataset's checked query as a CTE; a dataset whose query is refused fails the validation. The stored SQL keeps the dataset name. The check of the Data Agent that refuses a table behind a query dataset is not applied to verified queries ([DATA_AGENT.md](DATA_AGENT.md#19-query-datasets)).

`data_agent_verified_queries.source_key` holds the `sourceKey` only when the tables alone do not tell the source, and every later check uses it. A rebuild disables an active query that is now across sources or whose stored key is no longer valid. One whose source cannot be told stays active, is not checked, and its id is in `build.report.verifiedQueries.notChecked`. With one source every statement runs on it. Routes: [`docs/API.md`](../API.md#verified-queries-da215).

On screen, the add or edit dialog shows a **Connection** choice when the SQL does not tell which connection it reads, or when one is already stored. **Validate** and **Enable** on a stored query ask for it in a "Choose the connection" dialog.

![Verified queries tab with two active queries and one disabled with its error](../ux/screenshots/web-ontology-verified-queries-desktop-dark.png)

*The Verified queries tab (sample data).*

---

## Business layer

Epic [#202](https://github.com/marinoscar/knecta/issues/202), issues BO.2 to BO.18. The business layer describes the enterprise in concepts, relationships between them and business rules, and maps them onto the semantic model. It follows the [Apache Ossie](https://github.com/apache/ossie) ontology and mapping drafts, specification version `0.3.0.dev0`, read at commit `5c13e62a31513dc7dd44e9b5e241878016a282b3`, the one pin shared with the core schema, the examples and the official validator CI runs. The two JSON Schemas are vendored unchanged in `apps/api/src/ontologies/business/spec/` (Apache-2.0, see its `README.md`). The semantic model itself stays on Ossie 0.1.1. It can be exported in the 0.3.0.dev0 shape (`GET /api/semantic-models/:id/export?spec=0.3`, SMQ.17), and imported from it; see [`SEMANTIC-MODELS.md`](SEMANTIC-MODELS.md#ossie-03-export-smq17). An exported mapping document's `semantic_model_ref` names that export.

**Map of this chapter.** [Invariants](#business-layer) · [Storage](#storage) · [Code](#code) · [Validation](#validation) · [Write API](#api-bo4) · [Graph projection and its speed](#graph-projection-bo6) · [Mapping status](#mapping-status-bo6) · [Slices](#slices-bo7) · [Search](#search-bo8) · [Seed](#seed-bo5) · [Rebuild](#rebuild-and-the-business-layer) · [Data Agent, MCP and settings](#data-agent-mcp-and-settings-bo13-bo14) · [Screens](#screens-bo9-to-bo12-bo16-bo17) · [Scale and how it is measured](#scale-and-how-it-is-measured-bo15)

**Endpoints** (all under `/api/ontologies/:id/business`, web JWT or personal access token; reads `ontologies:read`, writes `ontologies:write`; shapes in [`docs/API.md`](../API.md#business-layer-bo4)):

| Group | Endpoints |
|---|---|
| Model and concepts | `GET /`, `POST /concepts`, `GET` / `PUT` / `DELETE /concepts/:name`, `GET` / `PUT /concepts/:name/mapping` |
| Check, import, export, seed | `POST /validate`, `POST /import`, `GET /export`, `GET /concepts/:name/export`, `POST /seed` |
| Slices | `GET /summary`, `GET /overview`, `GET /concepts`, `GET /concepts/:name/neighbourhood`, `GET /hierarchy`, `GET /attributes` |
| Search | `GET /search` |

**Status of the build.** Storage, validation, the write API, the seed, the projection, the slices and search (BO.3 to BO.8, BO.18) are in the API; the Business, Mapping, Physical, Domains, overview, Explore, Browse and Glossary screens, the concept drawer and the YAML editor (BO.9 to BO.12, BO.16, BO.17) are in the web app; the Data Agent and MCP read the layer (BO.13, BO.14). The Data Agent always grounds on it; this is not a setting (#538).


Invariants (epic 4.1):

1. **The physical graph is untouched.** `Dataset`, `Field`, `Metric`, `HAS_FIELD`, `RELATES_TO`, `USES`, the join path resolver and `checkAllQueryJoins` do not change. A join in generated SQL is still a declared relationship of the semantic model.
2. **Postgres is the source of truth of the business layer; Neo4j holds a projection of it.** The projection is rebuilt from Postgres, never edited in place.
3. **A rebuild of the physical graph never deletes or changes a concept.** It re-validates mappings and re-projects.
4. **Mapping status is derived in code** from the mapping and the current semantic model. Nobody types a status.
5. **Only a signed-in user with `ontologies:write` creates or changes a concept, a relationship or a mapping**, through the business API. No agent node, MCP tool, model output or job does, except the deterministic seed at ontology creation, which writes drafts only.
6. **In Standard mode no LLM call navigates the business layer.** Concepts reach a prompt only through the grounding service. Deep research mode (epic #333) may navigate it through bounded read-only concept tools that never return a dataset, a column or SQL and never write.
7. **Audit entries hold ids and names**, never descriptions, expressions or search text.

How the code keeps them (BO.6):

- Invariant 1: no Cypher of the projection writes a `Dataset`, `Field` or `Metric` node; `Dataset` appears only in a `MATCH`, as the target of `MAPS_TO` (static test in `business-projection.service.spec.ts`). `deleteGraph` and `getGraph` leave the business nodes alone, and `nodeCount` / `relationshipCount` of the ontology still count the physical graph only.
- Invariant 2: every refresh rebuilds nodes from the layer loaded from Postgres (a `MATCH`-then-`CREATE` pair by key, then `SET n += props`; owned relationships and outgoing edges deleted and recreated; no `MERGE`, see Speed below). Nothing else writes `Concept` or `ConceptRelationship`.
- Invariant 3: `deleteGraph` keeps the projection; a rebuild re-projects (`refresh(ontologyId)`), which re-derives every status against the new semantic model.
- Invariant 4: `deriveStatus` in `mapping-status.ts` is the only source of a status; the API returns it and the projection stores it, neither accepts one.
- Invariants 5 and 6 (BO.4, BO.14): `apps/api/test/architecture/business-ontology.spec.ts` fails when anything under `data-agent/`, `mcp/`, `oauth/` or a job imports `BusinessOntologyService` (only the controller, the module and the seed do; the Data Agent and MCP read through `BusinessOntologyReadService` and the projection), when a write method is called from anywhere but the controller (`seed` only from `BusinessSeedService`), when a table of the layer is written by anything but the write service, and when an MCP tool name starts with `create_`, `update_` or `delete_`. A self-test proves the rule fails on a planted import.
- Projection writes (BO.18): every statement of `business-projection.service.ts` that finds a `Concept` or `ConceptRelationship` carries `USING INDEX SEEK`, and none uses `MERGE`, which takes no hint (the code comments say why; `business-projection-neo4j.spec.ts` times it).

### Storage

Four tables (`apps/api/prisma/schema.prisma`, migration `add_business_ontology_layer`). Each also has `id`, `created_at`, `updated_at`, `created_by_user_id` and `updated_by_user_id` (set null when the user is deleted). Every row is deleted with its ontology.

| Table | Columns | Keys and indexes |
|---|---|---|
| `ontology_business_models` | `ontology_id` (cascade), `name`, `description`, `ai_context` JSON, `prefixes` JSON, `requires` text[], `annotations` JSON, `spec_version` (`0.3.0.dev0`), `version` int (incremented on every change to the layer) | unique `ontology_id` |
| `ontology_concepts` | `ontology_id` (cascade), `name`, `type` (`entity` \| `value`), `description`, `extends`, `identify_by`, `derived_by`, `requires` (text[]), `iri`, `annotations` JSON, read-optimised copies `domain`, `display_name`, `synonyms` text[] taken from the annotations, `origin` (`seeded` \| `user` \| `import`), `review_status` (`draft` \| `reviewed`), `position`, `version` int (for `If-Match` on edits), `seed_description_hash` (SHA-256 of the description the seed wrote, of the empty text when it wrote none; null for a concept a person created and one seeded before the hash was recorded) | unique (`ontology_id`, `name`); index (`ontology_id`, `domain`), (`ontology_id`, `type`) |
| `ontology_concept_relationships` | `concept_id` (cascade), `ontology_id` (cascade), `name`, `description`, `roles` JSON (`[{ concept, name?, annotations? }]`), `multiplicity` (`many_to_one` \| `one_to_one` \| null for many to many), `verbalizes` text[] (check: at least one), `derived_by`, `requires`, `iri`, `annotations` JSON, `position` | unique (`concept_id`, `name`); index `ontology_id` |
| `ontology_concept_mappings` | `ontology_id` (cascade), `concept_id` (cascade), `object_mappings` JSON, `link_mappings` JSON (both in the Ossie mapping shape) | unique `concept_id`; index `ontology_id` |

Knecta-only data goes in `annotations` with a `knecta:` prefix: `knecta:domain`, `knecta:display_name`, `knecta:synonyms`, `knecta:preferred_source` (`knectaAnnotations(doc)` reads them). Annotations are stored whole, so keys Knecta does not know survive import and export. Mapping expressions reference the stored semantic model as `dataset.field`.

### Code

All in `apps/api/src/ontologies/business/`, pure (no I/O):

| File | Exports |
|---|---|
| `business.types.ts` | `OntologyDocument`, `ConceptDocument`, `RelationshipDocument`, `RoleDocument`, `MappingDocument`, `ConceptMapping`, `ObjectMapping`, `LinkMapping`, `ReferentMapping`, `DocumentReference`, `Problem`, the row shapes, `OSSIE_SPEC_VERSION`, `BUILT_IN_CONCEPTS`, `KNECTA_ANNOTATION` |
| `business-validator.ts` | `validateBusinessModel({ ontology, mapping?, semanticModel? })`, `isValid`, `classifyRelationship(rel, concepts)`, `knectaAnnotations(doc)`, `closestName` |
| `business-expressions.ts` | `expressionFieldRefs(expression)` (`dataset.field` references; string literals skipped), `indexSemanticModel(model)` |
| `business-rows.ts` | `conceptToRow` / `rowToConcept`, `relationshipToRow` / `rowToRelationship`, `ontologyToBusinessModelRow` / `businessModelRowToOntology`, `conceptMappingToRow` / `rowToConceptMapping`, `buildMappingDocument` |

`classifyRelationship` returns `flag` (no additional role), `link` (an additional role played by an entity type, or `Any`) or `attribute` (every additional role played by a value type, a built-in value type or an undeclared name).

### Validation

`validateBusinessModel` takes the whole ontology document after the change, an optional mapping document and the optional stored semantic model (`{ semantic_model: [{ datasets }] }` or `{ datasets }`). It returns `{ problems }`, each `{ severity, code, message, path, document, suggestion? }`: `path` is a JSON pointer into `document` (`ontology` or `mapping`) so the editor can find the line, and `suggestion` is the closest declared name for an unknown reference. An error blocks a save; a warning does not. A whole ontology document given by a person (import, dry run included, and validate with `ontology`) must carry `version: 0.3.0.dev0`, else a `shape` problem at the root (absent) or at `/version` (another value). Documents assembled in code (the stored layer, the seed, a concept write) have their version checked only when present.

| Check | Code | Severity |
|---|---|---|
| Shape: required keys (`name`, `type`, `verbalizes`; mapping `version`, `name`, `ontology_ref`, `semantic_model_ref`, `concept_mappings`), types and enums, non-empty strings, no repeated list entry, no unknown key, `version` is `0.3.0.dev0`, `knecta:` annotations of the right type. Deprecated `ontology_mappings` and an empty concept list are warnings. | `shape` | error |
| Concept names unique and not a built-in; relationship names unique within a concept; one concept mapping per concept | `duplicate_name` | error |
| `extends`, `roles[].concept`, `identify_by` name a declared concept, an inherited or own relationship, or a built-in; the closest name is suggested | `unknown_reference` | error |
| An entity type extends only entity types; a value type extends no entity type and reaches a built-in value type; no cycle in `extends` | `bad_extends` | error |
| `{Concept}` and `{Concept:role}` placeholders in `verbalizes` name a role of the relationship (error); every role appears in at least one pattern (warning) | `bad_verbalization` | error / warning |
| A concept playing two roles has a role `name` on the second, and two roles never share concept and name | `ambiguous_role` | error |
| `OneToOne` only with exactly one additional role (error); `ManyToOne` with no additional role (warning) | `bad_multiplicity` | error / warning |
| `iri` is a full IRI or a `prefix:local` whose prefix is declared; prefix values are full IRIs | `bad_iri` | error |
| `identify_by` entries are binary relationships of the concept or a supertype | `bad_identifier` | error |
| Mapping: `concept` exists (error); relationship names exist, a bare name resolved on the concept in context (the mapped concept, an object mapping's `concept`, or the last role of the enclosing relationship) and `Concept.name` on that concept (error); every `dataset.field` in an expression exists in the semantic model, compared case-insensitively (warning, it feeds the mapping status) | `unknown_mapping_target` | error / warning |

Expressions in `requires` and `derived_by` are stored and checked for shape only; they are not evaluated. Tests: `business-validator.spec.ts` (the Ossie examples `flights`, `people`, `sap_business_partner` in `apps/api/test/fixtures/ossie/` pass with no problem; one failing fixture per check), `business-rows.spec.ts` (round trip, unknown annotations kept) and the opt-in `test/business-layer-cascade.pg.integration.spec.ts` (cascades, unique keys and the verbalization check against a real PostgreSQL; set `BUSINESS_IT_DATABASE`).

### API (BO.4)

`BusinessOntologyController` (`/api/ontologies/:id/business`) serves the endpoints of epic 4.6 marked BO.4; request and response shapes are in [`docs/API.md`](../API.md#business-layer-bo4). Bodies are JSON in the Ossie shapes (`ConceptDocument`, `ConceptMapping`, `OntologyDocument`, `MappingDocument`); import also accepts YAML or JSON text.

| File | Role |
|---|---|
| `business-ontology.controller.ts` | The HTTP surface. Reads `ontologies:read`, writes `ontologies:write`; web JWT or personal access token |
| `business-ontology-read.service.ts` | `BusinessOntologyReadService`: `loadLayer`, `getModel`, `getConcept`, `getComposedConcept`, `listConcepts`, `getDomains`, `getConceptMapping`, `exportOntology`, `exportMapping`, `exportConcept`, `getConceptOverview`, `getSemanticModelIndex`, `getConceptStatuses`. Writes nothing; exported by `OntologiesModule` for grounding, MCP read tools, Deep research and slices |
| `business-concept-reads.ts` | The queries behind `getConcept`, `listConcepts`, `getConceptMapping`, `exportConcept` and `getConceptStatuses` (#713, #732, see below). Writes nothing |
| `business-ontology.service.ts` | `BusinessOntologyService`: `createConcept`, `replaceConcept`, `composeConcept`, `recomposeConcept`, `deleteConcept`, `putConceptMapping`, `importLayer`, `restoreElement`, `restoreLayer`, `validate`, and `seed` and `seedDomains` (both called only by `BusinessSeedService`), and `assignDomain`, `renameDomain`, `removeDomain` (SMQ.20). Not exported |
| `business-restore.ts` | Pure: `planElementRestore`, `planLayerRestore`: what a restore of [change history](CHANGE-HISTORY.md#restore-of-one-element) writes (#1169) |
| `business-compose.ts` | Pure: `composedConcept`, `composeNew`, `composeEdit`: a concept as a form and back (#1230, [A concept as a form](#a-concept-as-a-form-bf3)) |
| `business-edit.ts` | Pure: `renameConcept`, `conceptReferences`, `mergeOntology`, `mergeMappings`, `diffLayers` (and `diffLayersYielding`), `annotateProblems` |
| `business-projection.service.ts` | `BusinessProjectionService.refresh(ontologyId, conceptNames?)`, `removeAll(ontologyId)`, `retryIfStale(ontologyId, stale?)`, `generation(ontologyId)`, `isRefreshing(ontologyId)` (BO.6, see [Graph projection](#graph-projection-bo6)) |
| `business-slices.service.ts`, `business-slices.ts` | `BusinessSlicesService`: `summary`, `overview`, `list`, `neighbourhood`, `hierarchy`, `attributes` from the projection, cached per layer version; pure slicing and response types (BO.7, see [Slices](#slices-bo7)) |

**One concept is read without the layer** (#713). `getConcept`, `getConceptMapping`, `exportConcept` and `listConcepts` (one page, for MCP `list_concepts`) never call `loadLayer`. They read the concepts asked for, their supertypes (one query per level), the types of the concepts that play their roles, and the dataset and field names of the semantic model. For `getConcept`, three queries narrow down the rows that may name the concept (rules, relationships, mappings), and `conceptReferences` decides. The answer is the same as `describeConcept` over the whole layer; `business-concept-reads.spec.ts` and `test/business-reads.pg.integration.spec.ts` compare the two on a layer with a reference in every place. `listConcepts` filters on the `domain` and `display_name` columns, which every write copies from the annotations.

**MCP `get_ontology` and Deep research** (#732) do not call `loadLayer` either. `getConceptOverview` counts the concepts and their domains in the database. `getConceptStatuses` reads the named concepts with their mappings and, for a value type, the entity concepts that use it, 200 at a time, and gives each the status `describeConcept` would. The whole layer is still read by every write and the seed, `validate`, the projection refresh, the ontology and mapping exports, domain suggestions and the Ontology Doctor.

| Read, 42,000 concepts, real PostgreSQL | Before: time, longest block | After |
|---|---|---|
| `getConcept` | 6.6 s, 1.8 s | 0.29 s, 0.02 s |
| `getConceptMapping`, `exportConcept` | 6.2 to 6.7 s, 2.0 to 2.1 s | 0.01 s, 0.01 s |
| `list_concepts`, no filter | 14.4 s, 13.8 s at 4,200 concepts already | 0.22 s, 0.01 s |
| `list_concepts` with `query` | 15.0 s, 14.5 s at 4,200 concepts already | 0.53 s, 0.06 s |

The write path, the same for every write (and the seed):

1. One interactive transaction loads the whole layer and the stored semantic model. The seed passes the semantic model it built the documents from, so it is not read again.
2. The write builds the resulting ontology document and concept mappings (a rename rewrites references; a delete is refused with 409 and the references while another concept, a concept mapping or an ontology rule names the concept).
3. `validateBusinessModel` runs on the whole result with the mapping document and the semantic model. Any error: 422 with `problems`, each with `concept` and `conceptPath` added so a one-concept editor can find the line. Warnings are returned with the success.
4. Only what changed is written: added concepts (bulk inserts), changed concepts (document or mapping; `version + 1`, relationships and mapping rewritten), removed concepts (cascade). Positions follow the document order. The first write creates the `ontology_business_models` row from the ontology's name; every write increments its `version` with a compare-and-set, so a concurrent write is retried once and then answered with 409. A concept that comes back under the name of a deleted one gets the row id of the deleted one again.
5. **Every write is recorded** in the same transaction as one version of [change history](CHANGE-HISTORY.md#business-layer) (#1165): the new layer version, who, the action and what changed, also for the seed, the domain fill and an import. A write that changes nothing but still raises the version is recorded without changes; a dry run and a refused write are not. The first write of a layer from before change history also stores the layer as it was (`baseline`).
6. After commit: one audit event (ids, names and counts) and `BusinessProjectionService.refresh` with the touched names (old and new for a rename). A failed refresh is logged and never undoes the write. The seed refreshes in a separate step (`BusinessOntologyService.refreshProjection`), after it has let go of its documents.

**A restore is a write like the others** ([Restore of one element](CHANGE-HISTORY.md#restore-of-one-element), #1169). `POST /business/history/:version/elements/:lineageId/restore` and `POST /business/history/:version/restore` (`restoreElement`, `restoreLayer`) build the documents from an earlier version in step 2; the other steps are the same. Three things are its own: origin and review status come from history, a concept is matched to its row by lineage (so concepts can swap names in one write), and a concept that is added again carries no `seed_description_hash`, so `refresh_descriptions` never replaces its text.

#### A concept as a form (BF.3)

The compose routes (#1230) translate between a form and the documents of the layer. The body, the answer and the codes are in [`docs/API.md`](../API.md#a-concept-as-a-form-bf3); the translation is `business-compose.ts`, and the write is the usual one, with `concept_added` or `concept_edited`.

**What a form writes** has the shape of the seed: an attribute is a relationship to a value type of its own, named `<Concept><Attribute>`, which extends the built-in type of its kind of value and carries the display name and the description. A relationship is the sentence `{Concept} verb {Other}`, many to one. A sole identifier is one to one. A concept related to itself gives the second role a name. Technical names are made from the names given, in any script; accents on Latin letters are dropped. A name that is taken by a value type or a built-in type gets another technical name.

**An edit changes only what the form shows differently.** Each field of the body is compared with what `GET` would show now, and a document changes only where they differ. So a `PUT` of what the `GET` answered changes no document, and rules, hierarchy, calculated parts, relationships of more than two concepts, unknown annotations and mappings stay byte for byte. In particular:

- A rename goes through `renameConcept`, as `PUT /concepts/:name`. The value types of its attributes keep their technical names.
- An attribute keeps its technical name when its display name changes, and a relationship keeps it when its verb or its other concept changes.
- A relationship that names another concept than before loses its link to data and its other sentences: both were about the concept it named.
- A removed attribute or relationship leaves the concept mapping too. A value type goes with its attribute when nothing else names it. When the mapping finds the objects of the concept by it, or that of another concept does, the edit is refused.
- An attribute whose value type another relationship uses, or a concept extends, is not shown (`custom_value_types`): a change of it would change the other one.

`GET` reads the concept, the concepts its relationships name and who else uses their value types, never the whole layer.

An edit costs what the existing route costs. On a layer of 9,000 concepts (3,000 with two attributes and a relationship each) and real PostgreSQL, without the projection, the median of seven was 1.3 s for `PUT .../compose`, 1.6 s for `PUT /concepts/:name`, 1.7 s for a new concept, 2.1 s for a rename and 0.03 s for the `GET` (2026-12-27, a shared machine with 4 cores).

Tests: `src/ontologies/business/business-compose.spec.ts` (the seeded sample and the Ossie examples there and back, each problem and its path), `test/business-ontology.integration.spec.ts` (HTTP), and on PostgreSQL `test/business-history.pg.integration.spec.ts` (one version, going back) and `test/business-reads.pg.integration.spec.ts` (the `GET` against the whole layer).

#### Large layers (#712)

A model of 2,000 tables and 40,000 fields seeds 42,000 concepts. The database engine of Prisma runs inside the API process and keeps the rows of a query, or the values of an insert, several times over outside the JavaScript heap. One query for a whole layer took gigabytes there. These rules keep memory and the main thread bounded:

- `loadLayer` reads the ids in order, then pages of `LAYER_PAGE_SIZE` (1,000) concepts with three flat queries each: concepts, relationships, mappings, only the columns the documents need. No nested `include`. Other requests run between pages. Outside a transaction, a read of more than one page starts again when the layer version moved meanwhile (three attempts in all).
- A write builds and inserts its rows in batches of `WRITE_BATCH_ROWS` (1,000), in the one transaction. Each batch is one `INSERT ... SELECT` from `jsonb_to_recordset` with the batch as one parameter: `createMany` binds every value and spent most of the seed's transaction doing it. The statements name their columns, so a new column without a default must be added there. A unique violation in them counts as a concurrent write, as before.
- `validateBusinessModel(input, 'yielding')` and `diffLayersYielding` run the same checks as the synchronous calls, in slices of about 25 ms.
- The diff compares the content of a concept only when it is not the same object before and after, so an edit pays for the concepts it touched.
- The answer to an edit reads back the edited concept, not the layer.

Measured at 2,000 tables with a 1 GB heap, without the projection: the seed takes 10 s (8 s in the transaction) and the process stays under 600 MB; an edit of one concept takes 13 s and stays under 500 MB; the main thread is never held longer than 0.4 s.

`GET /business` answers before any write (an empty model: `exists: false`, version 0, counts 0). A concept's `version` covers its document and its mapping; `PUT /concepts/:name` needs it in `If-Match` (428 without, 409 when stale). Origins: `user` (created through the API), `import` (added by an import), `seeded` (BO.5, review status `draft`); concepts created or imported by a person are `reviewed`, and a later edit leaves the review status as it is.

Export writes `version: 0.3.0.dev0` and names files `<ontology>.ontology.yaml`, `<ontology>.mapping.yaml`, `<concept>.yaml` (or `.json`). The mapping document is rebuilt on export (`<ontology>_mapping`). Its references carry, at export only, a relative `iri`: `ontology_ref` is the business model name and `./<stem>.ontology.<format>`; `semantic_model_ref` is the `name` inside the model's 0.3 export and that export's file name, `./<model>.ossie-0.3.<format>` (without a stored model, the name alone, no `iri`). Saved in one folder under the download names, the three files pass the official validator's cross-document checks. Its concept mappings follow concept order; an imported `iri` is accepted and ignored. Export then import (`replace`) of the three Ossie examples is lossless, unknown annotations included.

Tests: `src/ontologies/business/business-edit.spec.ts` (rename, references, merge, diff, problem annotation), `test/business-layer-scale.spec.ts` (page borders, batches, one read per seed and edit, #712), `test/business-ontology.integration.spec.ts` (every endpoint for Admin, Contributor and Viewer over an in-memory store; 422, 409, 428, rename, delete, import/export round trip of the Ossie examples, dry run, audit contents), the opt-in `test/business-ontology.pg.integration.spec.ts` (the write path against a real PostgreSQL; set `BUSINESS_IT_DATABASE` and `POSTGRES_PORT`) and `test/architecture/business-ontology.spec.ts` (only the controller calls the write methods (`WRITE_METHODS`, which include `assignDomain`, `renameDomain` and `removeDomain`) and only the seed service calls `seed` and `seedDomains` (`SEED_METHODS`); the suggestion service never imports the write service; only the write service writes the four tables; nothing under `data-agent/`, `mcp/`, `oauth/` or a job imports the write service; a self-test proves the rule fails on a planted import).

### Graph projection (BO.6)

`BusinessProjectionService` (`business-projection.service.ts`) keeps a Neo4j projection of the layer for traversal and search; `business-projection-plan.ts` builds it as plain data (`buildBusinessProjection(input, only?)`, pure) and the service writes it.

| Element | Properties |
|---|---|
| `(:Concept)` | `ontologyId`, `name`, `type` (`entity` \| `value`; value types are projected, searchable, never drawn), `displayName`, `description`, `domain`, `synonyms`, `extends`, `calculated`, `status`, `statusReason`, `statusReasons`, `attributeCount`, `linkCount`, `degree`, `embedding`, `embeddingHash` |
| `(:ConceptRelationship)` | `ontologyId`, `key` (`Concept.name`), `owner`, `name`, `kind` (`attribute` \| `flag` \| `link`), `description`, `verbalizes`, `multiplicity`, `arity` (roles, the owner included; a flag has 1), `roleConcepts` (owner first), `calculated`, `status`, `statusReason`, `embedding`, `embeddingHash` |
| `(:Concept)-[:PLAYS {position, roleName}]->(:ConceptRelationship)` | One per role played by a declared concept; position 0 is the owner. A role played by a built-in (`String`, `Date`, `Any`, ...) has no node and so no edge (it is in `roleConcepts`) |
| `(:Concept)-[:EXTENDS]->(:Concept)` | From `extends`, declared supertypes only |
| `(:Concept)-[:MAPS_TO {via}]->(:Dataset)` | One per dataset of the semantic model a mapping expression of the concept reads; `via` lists `object` and the relationship names that read it. Datasets the model lacks get no edge |

Counts on `Concept`: `attributeCount` (owned attributes), `linkCount` (links it plays any role in), `degree` (distinct other entity concepts it shares a link with; a loop does not count). Counts are integers (`neo4j.int`). Business counts for the API come from Postgres (`GET /business`), not from these nodes.

**Refresh.** `refresh(ontologyId, names)` is full (every concept re-projected, nodes not in Postgres removed) when no names are given, the names cover every declared concept, or the projection is stale. Otherwise it is partial: the named concepts plus those that reference them (extends, roles, verbalizations, rules and mappings), found in one pass (`affectedConcepts`). Long CPU phases yield to the event loop, so the API keeps answering. A refresh first marks the projection stale (see Failure). The main write of a small refresh, where the concepts written plus removed are at most 1,000 (`SINGLE_TRANSACTION_CONCEPTS`), is one write transaction: delete the nodes of names that no longer exist, delete the stale owned relationships and the outgoing `EXTENDS`, `MAPS_TO` and incoming `PLAYS` of the re-projected concepts, create the missing nodes and set every property, create the edges, and update `linkCount` / `degree` of their old and new link partners (read from the projection just before the write transaction).

A larger refresh makes the same changes in batches, one transaction each, one after another (`writeInBatches`): first the stale relationship nodes and the removed concepts, then all concept nodes (an edge needs both ends), then for one group of concepts at a time (at most 1,000 concepts and about 1,000 edges; a concept with more is a group of its own) their relationship nodes and edges, and last the counts of link partners. A group's transaction removes its old edges before it creates the new ones, so a batch that the driver repeats doubles nothing. The layer can be read half-written meanwhile. `hooks.onProjectProgress` reports the concepts done. Vectors are written after the main write (see Embeddings). Refreshes of one ontology run one at a time. Callers: every write of BO.4, the seed and the rebuild (BO.5).

**Build hooks (OB.4).** A [build](#builds-ob4-694) follows the refresh through `hooks`: `onProjectProgress` (concepts written), `onProjected` (the main write committed, so `project_concepts` is done and `embed_concepts` starts) and `onEmbedProgress`. The result's `embedding` says how many texts were stored or failed. An error before `onProjected` fails `project_concepts`, one after it fails `embed_concepts`. Concept edits pass no hooks and behave as before.

**Failure.** A refresh sets `ontology_business_models.projection_stale` (migration `business_projection_stale`, written with raw SQL so the model's `updated_at` does not move) before its slow work, and clears it only after the main write has committed and the embedding batches have ended. So the flag means a refresh has not finished: it is running, it failed, or its process died. A failed single-transaction write rolls back, so the previous projection stays. A failed batched write keeps the batches already committed, so the projection is part old and part new until the full refresh that the flag forces. Either way the error is rethrown; the write that called the refresh is not undone. While the flag is set and no refresh runs, the next refresh of any concept is a full one, and `GET /business` and `GET /concepts/:name` call `retryIfStale` first (never fails the read), so a process that died mid-refresh is repaired by the next read. While a refresh of the ontology is queued or running, `retryIfStale` does nothing. `GET /business` returns `projectionStale`, which can therefore be `true` during a refresh.

**Embeddings** (epic L6), through `EmbeddingService`, in batches of 100: a concept embeds its display name, name, synonyms and the first 2,000 characters of its description; a relationship its verbalizations with display names substituted (`{Concept}` → display name, `{Concept:role}` → the role name) and its description. `embeddingHash` (SHA-256 of provider, dimensions and text) is stored on the node; a refresh embeds only nodes whose text is new or changed, and a node with an unchanged hash keeps its vector. The main write carries no vectors: it clears the vector and hash of each new or changed node. After it has committed, the pending texts are embedded with `embedInBatches` (see [Embedding in batches](#embedding-in-batches)), and each batch's vectors and hashes are stored in a write transaction of their own (`setConceptEmbeddings`, `setRelationshipEmbeddings`: `MATCH` with `USING INDEX SEEK` on the composite index, filtered by `ontologyId`, no `MERGE`). Memory is bounded by the running batches, not by the size of the layer. Until its batch is stored a changed node has no vector, so meaning search can miss it. Failures are logged with counts only; the nodes of a failed batch have no vector until the next refresh, which retries them, and the refresh does not fail. `embedded` in the refresh result counts the vectors stored. Without an embedding provider the projection is written without vectors. Vector indexes: `concept_embedding` (`Concept.embedding`), `concept_relationship_embedding` (`ConceptRelationship.embedding`), cosine, created when a provider exists.

**Indexes** (range, `IF NOT EXISTS`): `concept_ontology_id`, `concept_ontology_id_name` (`ontologyId, name`), `concept_ontology_id_domain` (`ontologyId, domain`), `concept_relationship_ontology_id`, `concept_relationship_ontology_id_key`, `concept_relationship_ontology_id_owner`. Every query filters by `ontologyId`. They are created once per API process, then `CALL db.awaitIndexes(300)` waits until they are online, because the statements name them in hints.

**Speed (BO.18, [#235](https://github.com/marinoscar/knecta/issues/235)).** Targets of epic 4.9 on the generated fixture (`test/fixtures/large-business-ontology.ts`: 3,000 concepts, 3,000 relationships, 7,022 `PLAYS`, 2,520 `EXTENDS`, 2,900 `MAPS_TO`), embeddings stubbed: a full refresh under 3 s, a refresh of one concept under 300 ms. How the statements meet them:

- Every statement that finds a `Concept` or `ConceptRelationship` by name, key or owner carries `USING INDEX SEEK` on the composite index. Neo4j plans from statistics that lag behind a refresh that has just written thousands of nodes; it then chose an index *scan* plus a filter for each `UNWIND` row (3,000 × 3,000 = 9 million rows; a plain `USING INDEX` hint was satisfied the same way). Single statements took 3 to 11 s. `MERGE` takes no hint, so nodes are created by a `MATCH`-then-`CREATE` pair (`createConcepts`, `createRelationships`) and then written by one `SET n += row.props`; a changed node's old vector and hash are removed there (a `null` removes the property), and the new ones are written afterwards, one transaction per batch.
- The `Dataset` end of `MAPS_TO` has no hint: datasets are written by an earlier transaction, so their statistics are current, and a hint would fail on a graph that lacks `dataset_ontology_id_name`.
- The statements of one write transaction are pipelined: sent back to back, awaited together (`Promise.all`); Neo4j runs them in order and the first failure rolls that transaction back. The JavaScript driver does not set `TCP_NODELAY` and writes in 1,400-byte chunks, so a statement whose parameters pass 1,400 bytes waited about 40 ms for a delayed acknowledgement; one round trip per transaction pays that once.
- The prior link partners are read before the write transaction (refreshes of one ontology are serialised), so a partial refresh builds only the concepts it writes: `buildBusinessProjection(input, only)` with the re-projected concepts and their old and new partners. Statuses still cover the whole layer; `deriveStatus` gets a name-to-type map instead of the concept array (one lookup per role instead of a scan of the layer).

The figures below were measured before #535, when vectors were written in the same transaction as the node properties. Measured with the opt-in test `test/integration/business-projection-neo4j.spec.ts` (Neo4j 5.26 in Docker, 4 CPUs; the test also compares every node property and every edge with the plan). "Fresh" is a Neo4j started a minute before, its JVM still compiling; "warm" is one that has run the test before. Before is the code of BO.6 (#208).

| Refresh of the 3,000-concept fixture | Before, fresh, no warm-up (3 runs) | Before, fresh, warmed on a small ontology (4 runs) | After, fresh, warmed on a small ontology (2 runs) | After, warm (5 runs) |
|---|---|---|---|---|
| First full refresh (embeds 6,000 texts) | 12.3 to 26.0 s | 2.3 to 3.6 s | 2.2 to 3.3 s | 0.7 to 2.2 s |
| Full refresh over the projection, unchanged | 9.0 to 12.6 s | 1.6 to 2.2 s | 1.2 to 1.7 s | 0.7 to 1.1 s |
| One concept, first after the full refresh | 1.6 to 2.0 s | 0.34 to 0.88 s | 0.16 to 0.76 s | 0.07 to 0.21 s |
| One concept, later edits (median of seven) | 0.55 to 0.8 s (one edit each) | 296 to 352 ms | 121 to 129 ms | 69 to 136 ms |
| The hub concept and its 150 referrers | 1.6 to 2.3 s | 1.1 to 1.4 s | 0.74 to 0.98 s | 0.2 to 1.2 s |

The bad plans before were not every run: once statistics had caught up (a warm Neo4j with the fixture already projected once), the old statements also did a full refresh in 1.3 to 1.5 s and one concept in about 250 ms. The hints make the plan independent of the statistics. The first projection on a Neo4j that has just started stays slower (the warm-up full refresh of the 31-concept fixture alone takes 1.7 to 3.3 s, before and after): JVM compilation and first planning, which no Cypher change removes. The first one-concept refresh after a large projection re-plans about a dozen statements once (Neo4j discards cached plans whose statistics changed); the test reports it and asserts the median of the refreshes that follow.

### Mapping status (BO.6)

`deriveStatus(concept, mapping, semanticModel, concepts?)` in `mapping-status.ts` (pure) returns the status of the concept and of each of its relationships, the reasons, and the datasets the mapping reads (`sources`).

| Status | Label | Rule | Reason codes |
|---|---|---|---|
| `none` | No data yet | The concept has no object mapping; a relationship is not named by any link mapping or top-level referent mapping of the concept | `no_object_mapping`; `no_link_mapping` |
| `conflicting` | Sources disagree | Two or more object mappings read different datasets and `knecta:preferred_source` names none of them (case-insensitive) | `several_sources` |
| `partial` | Partly mapped | An attribute or link (not a flag, not calculated) has status `none`, or an expression of the mapping names a dataset or field the semantic model lacks (a relationship: one of its own expressions) | `unmapped_members`, `unknown_dataset`, `unknown_field` |
| `mapped` | Mapped | Everything else | none |

`reasons` lists every reason that applies in the order `several_sources`, `unknown_dataset`, `unknown_field`, `unmapped_members`; `reason` is the first. Value types, calculated concepts (and their relationships) and calculated relationships have status `null`. Without the semantic model the dataset and field checks cannot run and are skipped. A relationship counts as mapped when a link mapping (at any depth) or a referent mapping at the top of an object mapping names it, bare or as `Concept.name`. `GET /concepts/:name` returns `status`, `statusReason`, `statusReasons` and `sources` on the concept and `status` / `statusReason` on every attribute, link, flag and inherited relationship (an inherited one with its owner's mapping).

![Mapping view with concepts coloured by mapping status and a list of unconnected concepts](../ux/screenshots/web-ontology-mapping-desktop-dark.png)

*The Mapping view colours each concept by its derived status (sample data).*

Tests: `mapping-status.spec.ts` (one case per status and reason code, preferred source, calculated, no model, `describeConcept`), `business-projection-plan.spec.ts` (node and edge counts of the three Ossie examples, including the 3-role `Flight.registers_longitude_series` and the 0-role flags, the people loop; referrers; embedding texts) and `business-projection.service.spec.ts` (a refresh of one concept writes it and its referrers only, counted on the Cypher rows; removed names; unchanged text not re-embedded; embedding change folded into the `SET` map; statements pipelined, a failed one fails the refresh; no provider; stale marking and retry; serialised refreshes; the static check that no Cypher writes `Dataset`, `Field` or `Metric`). Opt-in against a live Neo4j (`BUSINESS_NEO4J_URL`): `test/integration/business-projection-neo4j.spec.ts` (BO.18 timings and output equal to the plan) and `test/integration/business-slices-neo4j.spec.ts` (BO.7).

### Slices (BO.7)

No screen reads the whole layer. `BusinessSlicesService` (`business-slices.service.ts`) serves six read slices from the projection; `business-slices.ts` holds the pure slicing and the response types. Routes are in `BusinessOntologyController`, `ontologies:read` (a Viewer can read), shapes in [`docs/API.md`](../API.md#business-layer-slices-bo7).

| Endpoint | What it returns |
|---|---|
| `GET /business/summary` | Counts (entity concepts, value types, attributes, links), domains with their concept count and attention counts (`none`, `partial`, `conflicting`), links between each pair of domains, status counts, `notConnected`, `calculated` |
| `GET /business/overview` | Entity concepts as parallel arrays (`names`, `domain` index, `degree`, `status` code) and linked pairs as flat index pairs |
| `GET /business/concepts` | Paged list (50 by default, 100 at most) with filters and sorts; rows carry `summary`, never the description |
| `GET /business/concepts/:name/neighbourhood` | Concepts within 1-3 hops, at most `limit` (60 by default, 150 at most), links among them, group entries for fan-outs |
| `GET /business/hierarchy` | One level of the "kind of" hierarchy with child and descendant counts |
| `GET /business/attributes` | The first attributes (name, value type, identifier; at most 8) of 1 to 100 named concepts |

**Reading.** Each request reads the layer `version` and `projection_stale` from Postgres; a stale projection is re-projected first (`retryIfStale`). The index is loaded in one Neo4j read transaction: one statement counts the layer (`SLICE_COUNTS_CYPHER`), and two statements (`SLICE_CYPHER`) read the concepts (with the first 160 characters of the description, `statusReason` and the `MAPS_TO` dataset names) and the relationships with their `PLAYS` role names, in pages of 5,000 rows by key (`name`, relationship `key`), so a large layer is read whole. Entity concepts are read before value types, and links before attributes and flags. Every statement filters by `ontologyId`. No embedding and no full description is read. The relationships statement reads `PLAYS` with a pattern comprehension anchored on the relationship node: with `OPTIONAL MATCH (c:Concept {ontologyId})-[:PLAYS]->(r)` the planner scans every concept per relationship (9 million rows on the 3,000-concept fixture).

**Cache.** The rows become a `SliceIndex` (in memory), from which every slice is cut. It is built in steps of 2,000 rows that let other requests run, and requests that arrive together share one load. The index, the summary and the overview are cached per ontology under the key layer `version` + `ontologies.graph_version` + projection generation (`BusinessProjectionService.generation`, bumped after each refresh or removal in that process), so an edit and a re-projection without a version change (after a rebuild), by any API process, are both seen. Nothing is cached while a refresh runs or the projection is still stale. The cache lives in the API process and holds at most 16 ontologies and 250,000 rows (concepts plus relationships): the least recently used go first, and the newest always stays. A Neo4j failure answers 503.

**Safety limit.** At most 100,000 concepts and 250,000 relationships are loaded (2,000 tables of 20 fields are 42,000 concepts). Above that, what is read first stays (entity concepts, links), a warning is logged, and every slice carries `layerTruncated: true` and `layerTotals: { concepts, entityConcepts, relationships }` (headers on `hierarchy`). The counts of `summary` (`concepts`, `valueTypes`, `attributes`, `links`) stay the true ones; everything else is cut from the loaded part. A concept outside it answers 404 with a message that says so. The web shows a notice. This is not the `truncated` of a neighbourhood, which is about its `limit`.

**Response size.** A response is kept within 290 KB where it can grow with the layer's links or attributes. `overview` leaves link pairs out (`linksTruncated`, `linkTotal`; every linked concept keeps some, the links get at least 60 KB, and names are never cut). A neighbourhood gives every concept the same number of its first attributes (`attributesTruncated`) and leaves links out only when that is not enough (`relationshipsTruncated`, `relationshipTotal`).

**Rules of the slices.**
- *Domain*: `knecta:domain`; concepts without one are in `Unassigned` (also the value of the `domain` filter).
- *Not connected*: an entity concept with `degree` 0 (no link to another concept; a loop alone does not connect). `summary.notConnected` counts exactly what `GET /concepts?connected=false` lists. `connected` only matches entity concepts.
- *Status*: `status` and `statusReason` as in [Mapping status](#mapping-status-bo6). In `overview.status`: 0 `none`, 1 `partial`, 2 `conflicting`, 3 `mapped`, -1 no status.
- *Domain links*: each link relationship adds 1 to every pair of distinct domains among its entity concepts.
- *Neighbourhood*: breadth-first from the centre over links, nearest and most connected first, until `limit` concepts (the centre included); `truncated` is true when one was left out, `total` counts every concept within `depth`. The relationships of a concept are bucketed by relationship name and the role the concept plays; a bucket with more than 12 other concepts becomes a group `{ id: "g:<around>:<name>:<position>", around, relationshipKey (the key, or "*.<name>" when several relationships are pooled), label, count }` and its members are not added unless `expand` names the group. A link is returned when two of its concepts are in the slice (or it is a loop on one). The centre also walks the links of its supertypes; those carry `inheritedFrom` (the supertype whose role the centre plays). Attributes and flags are inside each concept, with `status` and `statusReason`; roles carry `valueType` (true for a value type or a built-in value type).
- *Hierarchy*: roots are entity concepts with no declared supertype; a concept with several parents is listed under each; `descendants` counts distinct transitive subtypes; at most `limit` rows (1,000 by default), `X-Total-Count` gives the total.
- *Attributes*: `concept` is repeated (never split on commas; duplicates collapse). Items follow the order asked; unknown names are left out. Identifiers come first, then the rest, each by name; `total` counts every attribute the concept owns. An identifier is an attribute named in the concept's own `identify_by`; that list is not in the projection, so it is read from PostgreSQL once per cached index. The write service is not involved.

**Scale (epic 4.9).** `apps/api/test/fixtures/large-business-ontology.ts` generates 3,000 concepts (2,900 entity, 100 value types) and 3,000 relationships (2,000 links, 800 attributes, 200 flags), 12 domains, 40 entity concepts with no link, four-level hierarchies with concepts of two parents, three-role links, loops and a hub with a fan-out of 150. `test/business-slices.scale.spec.ts` (in CI, in-memory graph) and `test/integration/business-slices-neo4j.spec.ts` (opt-in, `BUSINESS_NEO4J_URL`, a real Neo4j) check every response under 300 KB and 500 ms and print the sizes and times; the live test also checks that the real graph answers exactly what the in-memory fake answers. Largest responses: overview 122 KB, neighbourhood of 150 concepts 149 KB, hierarchy roots 60 KB.

Tests: `business-slices.service.spec.ts` (small fixture `test/fixtures/small-business-ontology.ts`: a three-role relationship, a loop, a flag, a concept with two parents, a concept with no link, a fan-out of 20, an inherited link; Cypher filters and LIMIT; cache keys and bounds; stale retry; 404 and 503; pages, the safety limit and the response cuts), `test/business-slices.integration.spec.ts` (Viewer 200, 401, query validation 400, 404).

### Search (BO.8)

`GET /api/ontologies/:id/business/search?q=&types=&limit=&conceptKind=` (`ontologies:read`) is served by `BusinessSearchService` (`business/business-search.service.ts`); the ranking is pure (`business-search-ranking.ts`). Request and response: [`docs/API.md`](../API.md), "Search".

- **Candidates** come from Postgres in flat pages of 2,000 rows, concepts first, then relationships (concepts with display name, synonyms, description and rules; their relationships with verbalizations and rules; the ontology's rules), so words always match the current layer, and from Neo4j for KPIs (`Metric` name, description, synonyms, and the concept that `MAPS_TO` a dataset the metric `USES`).
- **Meaning**: one `EmbeddingService` call for the query (none when only `rule` is asked). Concepts and relationships are read through the vector indexes `concept_embedding` and `concept_relationship_embedding` (500 candidates, filtered to the ontology); when that answer is full, above the score floor and still short of `topK` (`max(2 × limit, 20)`) for this ontology, or the index is missing, an exact ontology-scoped `vector.similarity.cosine` scan runs instead. Metrics are always scanned exactly. Hits below 0.6 (Neo4j's normalised score, cosine 0.2) are dropped. The reads run in parallel, one read transaction each, after `retryIfStale` when the projection is stale.
- **Kind of concept** (#851): `conceptKind` (`entity` or `value`) limits the concept candidates, in the two concept queries (`type` of the `Concept` node, before `topK`) and in the rows from Postgres. A concept result carries its `conceptKind`; a value type also carries `ownerConcept`, the first entity in layer order with a relationship in which it plays a role, read in one query for the results only (`readValueTypeOwners`), and only when a value type is among them.
- **One embedding for several searches** (#851): `embedQuery` returns the embedding of a text (it never throws), and `search` takes it as an optional third argument. The Deep research scope stage searches entities and value types this way.
- **Words**: `scoreTerms` of `grounding/lexical.ts` over three groups per candidate: names (name, display name), synonyms (concept `synonyms`, relationship `knecta:synonyms`, metric synonyms) and sentences (verbalizations with display names substituted, rule text). `matchedBy` is the group with the best score (name, then synonym, then sentence on ties); a hit found only by meaning is `meaning`.
- **Fusion**: `reciprocalRankFusion` of `grounding/fusion.ts` over one vector list and one lexical list across all types (ids `type:key`); `score` is the RRF score divided by its maximum (rank 1 in both).
- **Memory** (#713): `BusinessSearchRanker` takes the candidates page by page. It keeps the id and score of every match by words, and the text of a candidate only when it is a vector hit or among the `limit` best matches by words; nothing else can be a result. Of the whole layer only the names and display names stay in memory. The results are those of ranking the whole layer at once.
- **Degrade**: no provider, a failed or empty embedding, or a failed graph read answers from words alone with `mode: "lexical"` (KPIs then need the graph and are missing when it failed). Nothing fails silently: the mode says it, the log line names the reason.
- **Privacy**: the query text is never logged or audited (no audit entry at all). The service logs `ontology`, `qLength`, types, mode, reason, counts and timings; an embedding error is logged by its class name only (a provider may echo its input). `redactUrl` (`common/logger/redact-url.ts`) replaces `q` of this route by `[redacted]` in the Fastify request logger (`main.ts`), the HTTP logging interceptor, the exception filter and the OpenTelemetry HTTP span (`instrumentation.ts`).
- **Limits**: `q` 2-200 characters after trimming, `limit` 1-50 (default 20), `types` a subset of `concept,relationship,kpi,rule`; 60 searches per user per minute (counted over all API processes), then 429 with `details.retryAfterSeconds`.

**Scale** (epic 4.9, target 500 ms on 3,000 concepts and 3,000 relationships). `business-search.service.spec.ts` generates that size in process (1,536-number embeddings, provider and graph stubbed) and asserts both the hybrid and the lexical search answer under 500 ms and under 300 KB. Measured once against Neo4j 5.26 in Docker (3,000 concepts, 3,000 relationships and 200 metrics in each of two ontologies, Postgres rows stubbed, embedding stubbed): about 110 ms warm for a hybrid search, of which about 60 ms per index query; an exact scan of 3,000 nodes took about 220 ms per label, which is why the indexes are used first. At 42,000 concepts and 42,000 relationships on a real PostgreSQL, a search by words takes about 3.0 s with a longest block of 0.17 s and about 40 MB more process memory, and a search by meaning 3.6 to 3.9 s with 0.15 to 0.19 s (exact scan of 84,000 nodes with 64-number vectors, provider stubbed); before #713 it failed at that size.

Tests: `business-search.service.spec.ts` (meaning-only, synonym and sentence ranking; relationship centre concept; KPIs and rules with their owner; types, limit and kind of concept; the owner of a value type; index use, crowded index and missing index fallbacks; no provider, embedding failure and graph failure degrade to lexical; stale projection retry; rate limit; query validation; a log capture over every path; scale), `common/logger/redact-url.spec.ts`, and `test/business-search.integration.spec.ts` (HTTP: auth, 400, 404, 429, response shape, and a log capture through the interceptor and the exception filter).

### Seed (BO.5)

Every ontology starts with a draft business layer derived from its semantic model. The seed is deterministic code (`business-seed.ts`, pure; `BusinessSeedService`), never a model call: the same semantic model gives byte-identical exported documents.

| Semantic model (0.1.1) | Draft business layer |
|---|---|
| Dataset | An `EntityType`. `name` = PascalCase of the dataset name with the last word made singular by suffix rules (`order_items` → `OrderItem`, `categories` → `Category`); when that name is taken or built-in, the plain PascalCase, then a number. `description` = the dataset description, `knecta:display_name` = `label` or a humanised name, `knecta:synonyms` = `ai_context.synonyms`. `knecta:domain` = the dataset's domain in the semantic model (SMQ.19, SMQ.20), when it has one; a dataset without a domain gives none, and a value type never gets one. |
| Field | A `ValueType` named `<Concept><Field>` (`OrderStatus`; `OrderId` rather than `OrderOrderId` when the field already starts with the concept name) extending the built-in for `ai_context.data_type` (`Integer`, `Decimal`, `Float`, `Boolean`, `Date`, `DateTime`; default `String`), with the field description, label and synonyms. An attribute on the concept named after the field: `roles: [{ concept: <ValueType> }]`, `multiplicity: ManyToOne`, `verbalizes: ["{Concept} has {ValueType}"]`. |
| Key (see [Datasets without a primary key](#datasets-without-a-primary-key)) | `identify_by` naming the key attribute(s); the attribute of a one-field key is `OneToOne`. The key is the first usable of `primary_key`, a `unique_keys` entry, or the `to_columns` of the relationships into the dataset. With none there is no `identify_by`. |
| Relationship (`from` many, `to` one) | A link on the `from` concept named after the relationship: `roles: [{ concept: To }]`, `multiplicity: ManyToOne`, `verbalizes: ["{From} relates to {To}"]`, the relationship's `ai_context` (text) as description. No verb is invented. A self-relationship gets a role name (`stores_to_manager` on `stores` → `manager`; otherwise the relationship name): `"{Employee} relates to {Employee:manager}"`. |
| Metric | Not a concept. KPIs stay in the semantic model. |
| Mapping | One concept mapping per dataset: an object mapping from the key (`referent_mappings` over the key attributes, `dataset.field` expressions; over every field when the dataset has no key), and one link mapping identified the same way with a child per field (`object_mapping: { concept: <ValueType>, expression: dataset.field }`) and per relationship (`object_mapping: { concept: To, referent_mappings }` from `to_columns` to `from_columns`). Only a dataset without fields gets no concept mapping (the concept starts as "No data yet"). |

Seeded concepts are `origin: seeded`, `review_status: draft`. The seed goes through the same write path as every write (`BusinessOntologyService.seed`: validation of the whole result, one transaction, audit `ontology.business_seeded` with counts), and the seed service then refreshes the projection. `BusinessSeedService` is the only caller of `seed` (architecture test). With every concept it adds, the seed stores `seed_description_hash`. An edit through the API does not clear it: a description that no longer matches the hash is what marks an edit. The benchmark fixture model (`apps/api/src/benchmarks/packs/knecta-fixture/osi-model.ts`) seeds 13 concepts and 13 mappings with no validator problem.

#### Datasets without a primary key

A semantic model declares no primary key over a data lake connection, and over PostgreSQL or Snowflake tables without a key constraint. The seed then chooses the key of each dataset (`chooseKey`), in this order. Every key column must be a field of the dataset. Column names match without regard to letter case, and the key takes the field's spelling.

| Order | Key | `keySource` |
|---|---|---|
| 1 | `primary_key` | `primary_key` |
| 2 | A `unique_keys` entry: first the one whose columns are the `to_columns` of a relationship into the dataset, else the first usable one in document order | `unique_key` |
| 3 | The `to_columns` named by the most relationships into the dataset (ties: the first in document order) | `relationship` |
| 4 | None. The concept is mapped by row identity: one referent mapping per field, no `identify_by`, no `OneToOne` attribute | `row` |
| - | The dataset has no fields: no concept mapping | `none` |

The seed outcome reports this per dataset: `datasets[]` is `{ dataset, concept?, mapped, keySource?, skipped? }`. `mapped` is true for every `keySource` but `none`.

The choice is deterministic: no model call and no warehouse query. A key taken from a unique key or a relationship is a draft for a person to review, not a proven key.

It runs:

- **At ontology creation**, after the physical graph is built, as the `seed_concepts` step of the [build](#builds-ob4-694), while the ontology is still `creating`. The build then projects the concepts itself. A failure is logged and recorded in the build and the audit meta; it never fails the ontology.
- **Through `POST /api/ontologies/:id/business/seed`** (`ontologies:write`), body `{ mode?: "initial" | "add_missing" | "fill_domains" | "map_unmapped" | "refresh_descriptions", dryRun?, includeUnrecorded? }` (`dryRun` and `includeUnrecorded` only with `refresh_descriptions`, else 400). `initial` (the default) answers 409 `details.reason: "exists"` when the ontology has a business model. `add_missing` adds concepts only for datasets that no stored mapping references (a dataset is mapped when any expression of any concept mapping names it). It never adds a second concept for a dataset whose seeded concept exists without a mapping (#510): when a stored entity concept without a concept mapping has the name a first seed gives the dataset, the dataset is skipped. `map_unmapped` is what gives that concept its mapping. The pairing is by name only, so a renamed unmapped concept does not count and its dataset is still seeded. `datasets[]` reports a skipped dataset with `skipped`: `already_mapped` (`{ dataset, mapped: true, skipped }`) or `unmapped_concept` (`{ dataset, concept, mapped: false, skipped }`). A dataset without fields whose concept exists is also `unmapped_concept`, and `map_unmapped` reports that concept as `no_matching_dataset`. Names never clash with stored concepts; links of new concepts point at stored concepts by their current names (a renamed concept is found through its mapping), and at an unmapped stored concept by its stored name; stored concepts are never changed, so no link is added to them. With nothing to add it writes nothing and still returns `datasets[]`. Without a business model, `add_missing` is a full seed. 400 when the semantic model has no data.
- **`fill_domains` seeds no concept** (SMQ.20). It gives the domain of the dataset to each entity concept that has none (see [Domains](#domains-smq20)). Response 201 `{ mode: "fill_domains", dryRun, filled, alreadyAssigned, noDatasetDomain, layerVersion }`. It needs no `If-Match`, because it only fills gaps and never replaces a value. A concept that has a domain is never changed, whoever set it. It also works on a layer that has concepts but no seeded ones, so it is the way to fill domains on an ontology seeded before SMQ.19.
- **`map_unmapped` seeds no concept** (#508). It repairs concepts that have no mapping (see [Repair](#repair-concepts-without-a-mapping)).
- **`refresh_descriptions` seeds no concept** (#1139). It brings unedited seeded descriptions up to the semantic model (see [Refresh](#refresh-descriptions-of-seeded-concepts)).
- **Once, as a backfill** for ontologies created before BO.5: `node scripts/backfill-business-seed.mjs [--dry-run]` (in the dev API container when it runs, otherwise on this machine with `infra/compose/.env`), or `npm run business:seed-backfill -- [--dry-run]` in `apps/api`, or `node dist/cli/backfill-business-seed.js` in the production image. It seeds every `ready` ontology without a business model and prints ids and counts. Not a migration.
- **Domains once, for older ontologies** (SMQ.20): `node scripts/backfill-business-seed.mjs --fill-domains [--dry-run]` (the same ways to run it; `npm run business:seed-backfill -- --fill-domains`). It seeds nothing. For every `ready` ontology that has a business model it fills the domain of each entity concept that has none, is still `origin: seeded` and `review_status: draft`, and whose mapping reads exactly one dataset that has a domain. The script is stricter than the endpoint: a concept whose `origin` is not `seeded`, or whose `review_status` is not `draft`, is skipped and counted as `notSeededDraft`. An edit through the API does not change those two fields today, so the script cannot tell a seeded draft that a person edited from an untouched one. It only ever sets a domain where none is set. It runs without a user, so the audit event has no actor. It prints ids and counts per ontology (`filled`, `alreadyAssigned`, `noDatasetDomain`, `notSeededDraft`); exit 1 when an ontology failed.

#### Repair: concepts without a mapping

Ontologies seeded before the key fallback (#508) can hold concepts with no mapping. `POST /business/seed` with `mode: "map_unmapped"` (`ontologies:write`) repairs them. It is deterministic, with no model call.

- It looks at each stored entity concept that has no concept mapping at all (calculated concepts aside). It runs the seed on the current semantic model and writes the mapping of the seeded concept with the same name.
- A concept that has a mapping is never changed. Description, domain, relationships, origin and review status never change. `identify_by` is set only where the concept has none and the key attributes are still there.
- A concept is skipped with `no_matching_dataset` when the seed has no mapped concept of that name (for example a renamed concept, or one a person created). It is skipped with `relationships_changed` when the seeded mapping names a relationship that the stored layer no longer has.
- Response 201 `{ mode: "map_unmapped", mapped: [{ concept, dataset, keySource }], skipped: [{ concept, reason }], layerVersion }`. 400 when the semantic model has no data. With nothing to map it writes nothing.
- One validated write and one projection refresh. Audit `ontology.business_seeded` with the mode and counts only.

For every ontology at once: `node scripts/backfill-business-seed.mjs --map-unmapped [--dry-run]` (the same ways to run it as the backfills above; `npm run business:seed-backfill -- --map-unmapped`). It covers every `ready` ontology that has a business model. It writes unless `--dry-run` is given, runs without a user, and prints ids and counts (`mapped`, `skipped`); exit 1 when an ontology failed.

#### Refresh: descriptions of seeded concepts

The Data Agent reads a concept's stored description, so a correction made in the semantic model does not reach answers until the concept's description is refreshed (#1139). A rebuild does not do it. `POST /business/seed` with `mode: "refresh_descriptions"` (`ontologies:write`) does. It is deterministic, with no model call, and seeds nothing.

- **Which concepts.** A concept that has the name the seed gives a dataset or field of the current semantic model, and whose stored mapping does not tie it to another element. A concept whose dataset or field is gone (or that was renamed) is left alone and not counted.
- **What changes.** A concept that is `origin: seeded`, `review_status: draft` and still has the description the seed wrote takes the element's current description (none, when the element has none). Only the description changes: never the name, domain, synonyms, relationships, mapping, origin or review status. Its `version` goes up.
- **Skipped**, counted per reason, the first that applies:

| Reason | The concept |
|---|---|
| `not_seeded` | Was not made by the seed |
| `reviewed` | Is no longer a draft |
| `unchanged` | Already has the model's text |
| `edited` | Has a stored description that no longer has the recorded hash, or it changed between the read and the write |
| `no_seed_record` | Was seeded before the hash was recorded |

- **`includeUnrecorded: true`** refreshes a `no_seed_record` concept only at concept version 1: nothing has written it since the seed. The rest stay `no_seed_record`. Concepts that a domain fill, a mapping repair or a rename has touched are in that rest, so a description edited before this change is never overwritten. Such concepts can only be corrected by hand, in the concept editor.
- **Response 201** `{ mode: "refresh_descriptions", dryRun, refreshed, skipped: { not_seeded, reviewed, edited, no_seed_record, unchanged }, layerVersion }`, all counts. `dryRun: true` writes nothing and answers the same counts. No `If-Match`. 400 when the semantic model has no data; 409 `ONTOLOGY_DELETING` on a write.
- One validated write and one projection refresh; none when there is nothing to refresh. A write is audited `ontology.business_seeded` with the mode and counts, never a description.

For every `ready` ontology that has a business model: `node scripts/backfill-business-seed.mjs --refresh-descriptions [--include-unrecorded] [--dry-run]` (the same ways to run it as the backfills above; `npm run business:seed-backfill -- --refresh-descriptions`). **Run it with `--dry-run` first.** It runs without a user and prints ids and counts per ontology; exit 1 when an ontology failed.

#### Troubleshooting: every concept says "No data yet"

"No data yet" means that no dataset is mapped to the concept. It says nothing about whether the tables hold rows. A Deep research question on such concepts ends with `no_data_yet` and runs no query.

- **Cause.** The semantic model declares no primary keys, and the ontology was seeded before the key fallback, so its concepts have no mapping.
- **Repair.** On the ontology's business view choose **Choose the data** and confirm each concept, or **Map from the semantic model** to map all of them by name, or call `mode: "map_unmapped"`, or run the backfill with `--map-unmapped`.
- **`add_missing` does not repair this.** It reports such a dataset as `unmapped_concept` and leaves its concept as it is. A renamed concept is not recognised, so its dataset gets a second concept.
- A concept that is still skipped can be mapped by hand (`PUT /business/concepts/:name/mapping`, or the Data tab of the concept).

### Starter files (OSD.6)

`GET /api/ontologies/business/template?format=yaml|json` (`ontologies:read`) gives a file to start from, as `GET /api/ontologies/excel/template` does for Excel. `business/ontology-starter.ts` builds it from `exampleLayer()` of `excel/ontology-workbook.ts`, the one source of the examples (Sales order, Customer, Product), adds the listed domain `Sales` with a description, and writes it with `serializeDocument`, as the export does. It imports into an empty ontology with no problem and no warning. The YAML explains the words in a comment; JSON has no comments, so the same text is its `description`, which an import stores on the business record. No mapping file, no job, no audit.

### Domains (SMQ.20)

A domain groups concepts by area of the business (Sales, Purchasing, Production). Ossie has no domain, so Knecta stores it as the annotation `knecta:domain` on a concept (see [Storage](#storage)). `ontology_concepts.domain` is a read copy, and the projection and the slices read it. Pure helpers are in `business-domains.ts`.

**How a domain is set.** Three ways, and no other:

| Way | Who | What it does |
|---|---|---|
| The seed | Deterministic code, at ontology creation and `add_missing` | Copies the dataset's domain from the semantic model to the entity concept ([Seed](#seed-bo5)) |
| The fill | `POST /business/seed` with `mode: "fill_domains"`, or the CLI `--fill-domains` | Gives each entity concept without a domain the domain of its one mapped dataset. Never changes a domain that is set |
| A person | Signed-in user with `ontologies:write`, through `domains`, `domains/describe`, `domains/assign`, `domains/rename` and `domains/remove` | Adds, describes, sets, clears, renames, merges or removes domains |

An ontology's domains are those it lists and those its concepts name ([Domains of their own](#domains-of-their-own)), so a domain can have a description and can exist without any concept. Only entity concepts count in the domain lists. A value type can carry the annotation (a person can assign one), but the seed, the fill and the suggestion never give one to a value type.

**Name rules.** A name is trimmed, runs of white space become one space, and it has 1 to 60 characters. `Unassigned` (any letter case) is reserved: it is how the screens show a concept with no domain, and it is never stored. Anything else answers 422 `DOMAIN_NAME_INVALID`. A name that differs from a domain already in the layer only by letter case takes the layer's spelling, so `sales` does not create a second domain next to `Sales`. A rename matches the old name (`from`) and a remove matches the name as `GET /business/domains` shows it.

**The fill.** `planDomainFill` (`business-seed.ts`, pure) reads the semantic model's dataset domains (`datasetDomains`) and, for each entity concept without a domain, the datasets its object mapping reads (`mappedDatasetDomain`). Only a concept that reads exactly one dataset takes that dataset's domain. A concept with no mapping, with several datasets, or whose dataset has no domain is counted in `noDatasetDomain` and left alone. A concept that already has a domain is counted in `alreadyAssigned`. `BusinessSeedService.fillDomains` calls the write path through `BusinessOntologyService.seedDomains`, which gives a domain only to a concept that still has none at write time, so a domain a person sets in between is never overwritten. A filled concept keeps its `origin` and `review_status`; only the annotation changes.

**The writes.** `addDomain`, `describeDomain`, `assignDomain`, `renameDomain` and `removeDomain` use the same write path as every write: the whole model is validated once, each changed concept gets a new `version`, the layer `version` goes up once, and the projection is refreshed once for the changed concepts. Concepts keep their `origin` and `review_status`. All of them need the layer version in `If-Match` (from `GET /business` or `GET /business/domains`): 428 without it, 409 `details.reason: "stale"` with `currentVersion` when it is old. Each answers `{ layerVersion, changed, domains }`, where `changed` counts the concepts whose domain changed and `domains` is the list after the write.

| Route | Permission | Body | Notes |
|---|---|---|---|
| `GET /business/domains` | `ontologies:read` | none | `{ layerVersion, domains: [{ name, concepts, description }], unassigned }`. Read from PostgreSQL, so it never lags a write; `concepts` counts entity concepts |
| `POST /business/domains/assign` | `ontologies:write` | `{ concepts: string[], domain: string \| null }` | 1 to 500 concept names. `domain: null` clears. All or nothing: an unknown name is 422 `CONCEPTS_NOT_FOUND` with `details.unknown` |
| `POST /business/domains/rename` | `ontologies:write` | `{ from, to }` | Moves every concept of `from` to `to`. When `to` is already a domain the two merge. 404 `DOMAIN_NOT_FOUND`; 400 `DOMAIN_UNCHANGED` when `from` equals `to` |
| `POST /business/domains/remove` | `ontologies:write` | `{ domain }` | Clears the domain on every concept that has it. No concept is deleted. 404 `DOMAIN_NOT_FOUND` |
| `POST /business/domains/suggest` | `ontologies:write` | `{ scope?: "unassigned" \| "all", llmProvider? }` | Suggestions only; writes nothing ([below](#domain-suggestions-smq20)). 409 `LLM_NOT_CONFIGURED`, 429 `RATE_LIMITED` |

Only a concept whose domain changes gets a new version. Shapes and examples are in [`docs/API.md`](../API.md#business-layer-domains-smq20).

**Audit** (`targetType: ontology`; ids, names and counts only):

| Action | Meta |
|---|---|
| `ontology.business_domain_assigned` | `ontologyId`, `domain` (the name given, or null when cleared), `requested`, `changed`, `layerVersion` |
| `ontology.business_domain_renamed` | `ontologyId`, `from`, `to`, `merged`, `changed`, `layerVersion` |
| `ontology.business_domain_removed` | `ontologyId`, `domain`, `changed`, `layerVersion` |
| `ontology.business_domains_filled` | `ontologyId`, `requested`, `changed`, `layerVersion`; no actor for the CLI backfill |
| `ontology.business_domains_suggested` | See [Domain suggestions](#domain-suggestions-smq20) |

A domain name is a label an administrator chose, so it may appear in audit meta. A concept name, a description or a reason never does.

#### Domains of their own

Built in #1291 (epic #1288); approved screens in [Ontology Experience, "Editing domains"](../ONTOLOGY-EXPERIENCE.md#48b-editing-domains).

**Storage.** A new annotation `knecta:domains` on the root record of the business layer (`ontology_business_models.annotations`), never on a concept. No migration and no new table. A concept still names its domain with `knecta:domain`.

```yaml
annotations:
  knecta:domains:
    - name: Incidents
      description: What happened, and what we did about it
    - name: Training
```

Each entry is `{ name, description? }`; unknown keys are kept.

**The principle: the domains of an ontology are the listed ones plus every one a concept names.**

- Names are compared trimmed and ignoring letter case. When a listed name and a concept's name differ only by case, the listed one is shown.
- An ontology that exists today has no list. It shows what it shows now, and nothing is written to it.
- A domain disappears only when someone removes, renames or merges it, or replaces the layer.

**When the list is written.** Only when something needs it: a description, or a domain that no concept names. A write that loses no domain adds no key, so existing exports and history stay as they are. The list is in name order; an empty list removes the key, and `annotations` when nothing is left.

- The one private `write` method keeps domains: after the change and before validation and the diff, every domain of the layer before that the layer after lacks goes into the list, with the description it had.
- Left out: `renameDomain` and `removeDomain` (they change the list themselves), an import in `replace` mode (the file is the whole layer), a restore (it brings back what the version had), and the workbook import (its overlay returns the final list: [EXCEL-WORKBOOKS.md](EXCEL-WORKBOOKS.md#23-ontology-workbook)).
- A merge import merges `knecta:domains` by name: the imported entry wins for its name, the others stay.
- A seed, `replace` mode included, keeps the domains.
- A layer without concepts whose history holds only domain changes (`domain_added`, `domain_described`, `domain_renamed`, `domain_removed`) or `data_connected` counts as unseeded, so the seed still runs.

**Validation** (root annotations only; code `shape`, path `/annotations/knecta:domains/<i>`): an array of at most 500 objects; `name` follows the name rules above; `description` is a string of at most 1,000 characters; no name twice.

**New routes** (`ontologies:write`; `If-Match` is the layer version, 428 without it, 409 when stale; version 0 is valid, for an ontology without a business record yet).

| Route | Body | Answer |
|---|---|---|
| `POST /business/domains` | `{ name, description? }` | 201 with the answer of the other domain writes. 409 `DOMAIN_EXISTS` (`details.domain` is the existing spelling); 422 `DOMAIN_NAME_INVALID`, `DOMAIN_DESCRIPTION_TOO_LONG` |
| `POST /business/domains/describe` | `{ domain, description: string \| null }` | 200. `null` or an empty text removes the description; the same text writes nothing (`changed: 0`, same version). 404 `DOMAIN_NOT_FOUND`; 422 as above |

**Changes to existing routes.**

- `rename` also renames the list entry; on a merge the target keeps its description, or takes the source's when it has none. `remove` also removes the entry; its concepts become Unassigned and none is deleted. Both answer 404 only when the domain is neither listed nor named.
- `GET /business/domains` and every domain write answer give each domain `description: string | null` and list empty domains with `concepts: 0`.
- `GET /business` has `counts.domains`. `GET /business/summary` adds empty domains after the others, also for an ontology without any concept. `overview` does not change.
- `POST /business/import` answers `domains: { added, changed, removed }`, also on a dry run.
- `domains/suggest` counts listed domains as existing, by name only.

**History and audit.** New actions `domain_added` and `domain_described`; the changed field is `domains`. Audit `ontology.business_domain_added` and `ontology.business_domain_described` holds ids, the domain name, `described` and the layer version. A description is never logged, audited or put in a prompt. MCP, the Data Agent, data gaps and the Ontology Doctor do not read it.

### Ontology files and their data (OSL.8, #1511)

**What an export says about itself.** The ontology document has the annotation `knecta:export` (`ontology_id`, `layer_version`, `exported_at`); the mapping document has a `nonportable_extensions` entry of vendor `KNECTA` with the same and, when the person may use the semantic model, `semantic_model_id`, `semantic_model_name`, `semantic_model_version`. For a model they may not use, the mapping has no concept mappings. An import takes these out before it validates, compares or stores (`ontologies/business/file-facts.ts`).

**Import.** `POST business/import` takes `dataLinks` (`use_fitting`, `leave_out`; default `leave_out` for a file of another semantic model), `fileName` (at most 200) and `acceptOutdated`, and answers also `dataLinks`, `outdated` and `losingData`. A file exported from an older layer version of the same ontology is 409 `FILE_OUTDATED` (`details.exportedVersion`, `currentVersion`) unless `acceptOutdated`; a dry run answers `outdated` instead. A mapping is no longer refused on an ontology without a semantic model: its concepts are imported and its links listed. Concepts with data keep it. A file that changes nothing writes no version. **Limit:** the web remembers the name of the semantic model the last imported file named (in the browser, per person and ontology) and marks a model **Named in your file** when the choice dialog opens. It matches **by name only**, not by id or content, so two models of the same name are both marked. The same is available as background jobs for large files ([`EXCEL-WORKBOOKS.md`](EXCEL-WORKBOOKS.md#yaml-and-json-documents-as-jobs-osl8-1511)). `PUT .../concepts/:name/mapping` still answers 409 `ONTOLOGY_NO_SEMANTIC_MODEL`.

### Package (OSL.10, #1513)

One download with what is needed to set up the same ontology elsewhere: `<ontology>.knecta.zip`. Code: `apps/api/src/ontologies/package/`, the one definition of the format (`package-format.ts`), for the export and the import.

| Entry | Content |
|---|---|
| `manifest.json` | Below |
| `ontology.json` | The Ossie 0.3 ontology document, as `GET business/export` gives it |
| `mapping.json` | The Ossie mapping document; absent when no concept has data. Its `iri`s name `./ontology.json` and `./semantic-model.json` |
| `semantic-model.json` | The semantic model in its stored Ossie 0.1.1 shape, without the sample values of its fields; absent without a model |
| `README.txt` | What this is, how to import it, what it lacks |

The documents are JSON, not YAML: faster to parse, and without aliases.

```ts
interface PackageManifest {
  format: 'knecta.package/v1';
  exportedAt: string;
  ontology: { id: string; name: string; layerVersion: number; concepts: number }; // entity concepts
  semanticModel: null | { id: string; name: string; version: number; tables: number; // datasets
    sources: { key: string; connectionName: string; dbType: string; databaseName: string | null; tables: number }[] };
  files: Record<string, { sha256: string; bytes: number }>; // every entry but the manifest
  notIncluded: string[];
}
```

**Never in it:** data values (the `sample_data` of fields is left out), hosts, ports, user names, passwords and connection options. **Also not in it, listed in `notIncluded` and the README:** chats and answers, sharing, change history, verified questions, the generation context, review decisions and Ontology Doctor results. `notIncluded` is always `data_values`, `connection_details`, `chats_and_answers`, `sharing`, `change_history`, `verified_questions`, `generation_context`, `review_decisions`, `check_up_results`. Descriptions, expressions, rules and dataset queries are definitions a person or a run wrote, and are included as written.

**The job.** `POST /api/ontologies/:id/package/export` starts a job of format `package` on the row and service of the Excel jobs (`ontologies:read` and `semantic_models:read`; level `use` on the ontology and on its model). Steps: `read_content` 20, `read_model` 40 (counts tables; skipped `not_needed` without a model), `write_package` 30, `store_file` 10. The ontology, mapping and model are read in one repeatable-read transaction, so they belong together. It can be stopped at any step; a job whose process stopped is `interrupted`. The file is kept 24 hours. A package over 20 MB, or 60 MB unpacked, ends the job with `package_too_large`, as an import would refuse it.

**Access.** A person who may not use the model is 403 `PACKAGE_MODEL_NO_ACCESS`, without its name, at the start and again at each download. Only the person who started a job sees it (404). 409 `ONTOLOGY_DELETING`. At most 10 per person per minute, over all servers. Audit `ontology.package_exported`: ids, versions, `concepts`, `tables`, `bytes`. No MCP tool, OAuth code or Data Agent code reaches it.

**Web** (`components/ontologies/package/`). **Export** in the ontology's header opens the window "Export <name>" with four choices: **Complete package** (the default), **Excel workbook**, **Separate files** (the ontology, the data links and the semantic model, each as YAML or JSON) and **RDF** (only with a data graph). "In the package" states the ontology's version and concepts, the data links, the semantic model with its version, tables and connections, and what is not included. For a model the person may not use, or a role without `semantic_models:read`, the package is off with the reason and Excel workbook is selected. **Prepare package** closes the window (the button is busy for a job that ends within about a second) and the Excel export card, with the package's words, shows the steps and **Stop** on the page, then **Download** with "In the package" and "Not included". The page finds the job again after a reload, and a "work in progress" link (`?package=<jobId>`) opens it, also a card that was closed. There it is named "Preparing a package".

![The Export window](../ux/screenshots/web-package-export-desktop-dark.png)

![The package is ready](../ux/screenshots/web-package-ready-desktop-dark.png)

### Package import (OSL.11, #1514)

A package always becomes a new semantic model and a new ontology; nothing that exists is changed (to change an ontology, use its workbook or YAML import). One row of `ontology_package_imports` per upload, with one job at a time: job type `ontology_package`, claimed by one conditional update, so that of two servers one runs it.

| Phase | Steps (weight) | Stop |
|---|---|---|
| `read` (starts with the upload) | `open_package` 30, `check_files` 20, `check_content` 50 | at once |
| `check` (`{ ontologyName, modelName, sourceMap }`) | `look_up_tables` 60, `check_model` 25, `check_links` 15 | at once |
| `import` (after a passed check) | `create_model` 15, `create_ontology` 5, `import_concepts` 20, `connect_data` 45, `link_concepts` 15 | after the running step, `stopped` |

**The file is not trusted.** At most 20 MB, 60 MB unpacked and 10 entries, checked before an entry is unpacked; only the five known names, without folders, paths, repeats or encryption; nothing is written to disk. It is read in a process of its own. Every entry must have the size and hash of the manifest. Each document passes the checks of its own import, the data links are judged against the semantic model of the package, and dataset queries pass the read-only rules.

**Limits of what a package can carry.** A dataset query is never rewritten, so a package with one imports only where the database names are those the query uses (the check says so). A package with a semantic model but no concepts imports both; connecting the model to the empty business layer then seeds draft concepts from it, as for any ontology without concepts.

**Check.** Writes nothing but its result. The tables are looked up on the chosen connections (`use` on each, else 404). A source that cannot be listed is `could_not_be_checked`; the check completes and does not pass, so it is checked again or changed first. A missing table does not stop it, as in a new model from a file. A new check voids the earlier one. A statement that already runs on a connection ends by its own time limit.

**Import.** `create_model` is a new model from a file; `create_ontology` an ontology without a model; `import_concepts` replaces its empty business layer; `connect_data` connects the model and follows the build of the graph; `link_concepts` merges the mapping and leaves out the links that do not fit (`linksLeftOut`). A package without a semantic model has the second and third step only. The ids of what is made are stored in the transaction that makes it, so `continue` starts at the first step that is not done and never makes a second one. A failed build is retried with the retry of the ontology. Rights are read again before each step. An item made by a finished step and deleted since ends the job with `PACKAGE_ITEM_DELETED`. An import whose process stopped is `stopped`; a read or check is `failed` with `interrupted`.

Job codes: `PACKAGE_UNREADABLE`, `PACKAGE_TOO_LARGE`, `PACKAGE_ENTRY_REFUSED`, `PACKAGE_VERSION_UNSUPPORTED`, `PACKAGE_DAMAGED`, `PACKAGE_TOO_COMPLEX`, `PACKAGE_READ_TOO_SLOW`, `PACKAGE_READER_STOPPED`, `PACKAGE_INVALID`, `PACKAGE_PERMISSION_LOST`, `PACKAGE_CONNECTION_ACCESS_LOST`, `PACKAGE_ITEM_DELETED`, `PACKAGE_FILE_GONE`, `PACKAGE_BUILD_FAILED`, `TOKEN_BUDGET_EXCEEDED`, the codes of the imports it uses (such as `SEMANTIC_MODEL_NAME_TAKEN`, `IMPORT_SOURCE_UNMAPPED`, `SOURCE_NOT_DISCOVERABLE`, `ONTOLOGY_BUILDING`), `interrupted` and `internal`.

**Limits and privacy.** At most 5 packages with a file per person and 10 uploads per minute. The file is removed once the import completed or the read failed, and after 24 hours without use (hourly task). Only the uploader sees a package. Its names and texts are never logged or audited; audit `ontology.package_imported`: ids and counts. No MCP tool, OAuth code or Data Agent code reaches it (`apps/api/test/architecture/ontology-package-import.spec.ts`).

**Screens of the package import** (`apps/web/src/pages/OntologyPackagePage.tsx`, `components/ontologies/package/`). The page is at `/ontologies/import/:packageId`, so a reload, or the link in "Work in progress", finds the same package; another person's or an unknown one shows the not-found page. It follows a running phase by polling: `StepProgressCard` with the steps, the elapsed time and `ConnectionNotice` while Knecta cannot be reached. A phase that ends within a second shows its result with no card.

| State | Shows |
|---|---|
| Read | What the package holds; a connection for each source (only those Knecta can list; the one with the same name and type is preselected, and says so), its database when the source had one, the two names, and what will be created. **Check the package**. **Cancel** deletes the upload |
| Checked | "N tables in the file, M found" per connection; missing tables are listed and do not stop the import; a connection that was not checked, or a problem, does. **Import package** is offered for a passed check of the choices on screen; changing one asks for a new check |
| Importing | **Stop after this step** (with a confirmation) |
| Stopped | The step and why, **Continue**, and **Open** for the ontology once it exists |
| Done | **Open**, **Ask a question** (with `data_agent:write`; home then asks that ontology), the semantic model, the connections, and how many data links were left out |
| Not read | Why, the problems, and another file |

### Domain suggestions (SMQ.20)

`POST /business/domains/suggest` proposes a domain for entity concepts. **It writes nothing.** It reads the layer through `BusinessOntologyReadService` and returns a list; the only row it creates is its audit event. A person looks at the list and applies what they keep with `domains/assign`. This keeps the rule of the business layer: a model's output never writes a concept or a domain. Only a signed-in user with `ontologies:write`, through the business controller, and the deterministic seed and fill write (`apps/api/test/architecture/business-ontology.spec.ts`). `DomainSuggestionService` never imports the write service, and the suggestion route never calls the fill.

**Scope.** `scope: "unassigned"` (the default) covers entity concepts without a domain. `scope: "all"` covers every entity concept, so it can propose a different domain for one that has one; the answer carries `currentDomain`. Value types are never in scope.

**Two steps.**

1. **From the semantic model, no model call.** An entity concept whose mapping reads exactly one dataset takes that dataset's domain (`source: "semantic_model"`, no `reason`). A suggestion equal to the concept's current domain is left out. The count is `report.fromModel`.
2. **One structured model call** (phase `domains`, `semanticModel.domains.*` settings and the phase model of `agentConfigs.semanticModel.<provider>.phases.domains`) for the entity concepts still left, in name order, at most 400 (`MAX_SUGGEST_CONCEPTS`). When more are left, the first 400 are sent and the answer says `report.truncated: true` and `report.remaining`; ask again after applying. The count is `report.fromAi` (`source: "ai"`, with a one-sentence `reason`).

**What the prompt holds.** For each concept to place: its name, display name, the first sentence of its description (at most 160 characters), and the concept it is a kind of. Then the links between entity concepts as `from -> to` name pairs (at most 2,000), and the domains the ontology already has with up to five member names each, so the model reuses them. The domains the first step found are listed as existing too. The ontology name is in the prompt.

**What it does not hold.** No dataset, column, expression, mapping, SQL, sample value or value-index value. A concept's full description is not sent, only its first sentence.

**Sanitising in code** (`sanitiseConceptDomainSuggestion`). The model answer is checked against a schema. A concept name that is not in the list is dropped (letter case is forgiven); a concept named twice keeps its first domain; a domain name that is empty, longer than 60 characters or `Unassigned` places nothing; a name that differs from an existing domain only by case is that domain; and new domains beyond `semanticModel.domains.max` (default 12) minus the existing ones are dissolved, smallest first. Every placement not kept is counted in `report.dropped`. A reason is cut to 200 characters. A schema-invalid answer gets one retry with the error fed back.

**Fallback.** When both attempts fail, `report.fallback` is `llm_error` or `invalid_response` and only the step 1 suggestions are returned. While `semanticModel.domains.enabled` is off and concepts are left, no call is made and `report.skippedAi` is `"disabled"`. With no model configured and a call needed, the answer is 409 `LLM_NOT_CONFIGURED`; a request that needs no call (every concept got a domain from step 1) never fails for that reason.

**Cost control.** It spends tokens, so a user may make 10 requests a minute (`DOMAIN_SUGGEST_RATE_LIMIT`, counted over all API processes): 429 `RATE_LIMITED` with `details.retryAfterSeconds`. The check runs before any work.

**Audit** `ontology.business_domains_suggested`: `ontologyId`, `layerVersion`, `scope`, `inScope`, `fromModel`, `fromAi`, `dropped`, `fallback`, `skippedAi`, `truncated`, `remaining`, `llmCalls`, `promptTokens`, `completionTokens`. Counts and token numbers only. The logs hold the same. No concept name, reason, description or prompt is logged or audited, and the response is not stored.

### Domains in the web app (SMQ.21)

Code: `apps/web/src/components/ontologies/business/domains/` (picker, assign dialog, add and describe dialog, edit and rename dialogs, suggestion dialogs, `useDomainEditing`), `BrowseView.tsx`, `DomainsView.tsx`, `ConceptDrawer.tsx`. Every control needs `ontologies:write`; a reader sees none of them.

- **The drawer.** With `ontologies:write` the Domain fact of an entity concept is a picker: an existing domain (with its description on one line and its number of concepts; a search matches names only), "Unassigned" or a new name. The list ends with **New domain…**, which empties the field and asks for the name (Escape or leaving puts the current value back); a typed name that no domain has shows `Add “<name>” as a new domain` in its place. The concept form and **Assign domain…** have the same field. Choosing one saves it with `domains/assign`, on a phone too. Value types have no picker.
- **Browse.** With `ontologies:write` rows have checkboxes. **Assign domain…** opens a dialog (a domain, Unassigned or a new name) and sets the domain of every selected concept in one `domains/assign`. At most 500 concepts at a time: above that the toolbar says how many to clear, or to assign in two steps.
- **Domains view.** Actions in the header (`ontologies:write`): **Suggest domains**, **Use the semantic model's domains** (only when the semantic model has domains; the fill, no AI), **Add domain** and **Edit domains**. The first two are left out while there is no concept. **Edit domains** lists the domains with their descriptions (or **Add a description**), has **Add domain**, and gives each a menu: **Describe…**, **Rename…** (a name another domain has merges the two, and the dialog says so), **Merge into…** and **Remove domain** (its concepts become Unassigned; none is deleted). On a phone the list of domains has the same menu, and the actions are in the toolbar's overflow. An ontology with no domain shows "No domains yet" with **Add domain** first.
- **Suggest domains.** Two steps. First a dialog asks for the scope (**Only concepts without a domain** or **All concepts**) and says the AI uses tokens. Then **Review the suggested domains** lists, per proposed domain, the concepts it would take: current domain, proposed domain, the reason and where it came from (the semantic model or the AI), each with a checkbox. Concepts with no domain are ticked; a concept that has one is not, and says it stays unless ticked. Notes above the list say when the AI failed or is switched off (only the semantic model's domains are suggested) and, when more than 400 concepts were left, "Showing the first 400 concepts. N more are left; run it again after applying." **Apply selected** sends one `domains/assign` per target domain, in chunks of at most 500, each with the layer version the one before returned. If one fails, the notice says which domains were applied and which were not.
- **Add and describe (#1292).** **Add domain** asks for a name (at most 60 characters; a name that exists is said at the field) and an optional description (at most 1,000), with **Add and add another**. Describing asks for the description alone; an empty one removes it. A failed save stays in the dialog with what was typed. The screen behind follows when the dialog closes.
- **Without concepts (#1292).** No concept and no domain: the empty state offers **New concept**, **Add domain** and **Start from Excel**. No concept and some domains: the entry opens on Domains, on a phone too, unless the address names another; Explore, Browse and Overview show "No concepts yet" with **New concept**. An empty domain is a dashed bubble of the smallest size with "No concepts yet" (also in the PNG, the phone list and the keyboard list); choosing it opens **New concept** in that domain, and for a reader it does nothing.
- **Descriptions for a reader (#1319).** Without `ontologies:write` the Domains view shows the descriptions as text, in a region "What belongs in each domain" beside the drawing or in the rows of the phone list, and without them when they cannot be loaded.
- **Header.** An ontology without a semantic model shows `Domains: N`, read again after a domain write.
- **Unassigned.** Its entry in the Domains view opens Browse on the concepts without a domain, not Explore.
- **Stale layer.** A write that finds the layer changed (409) reads the domains again and asks the person to try again.

![Domains view with the Edit domains list, desktop, dark](../ux/screenshots/web-ontology-domains-menu-desktop-dark.png)

![Review the suggested domains, desktop, dark](../ux/screenshots/web-ontology-domains-suggest-desktop-dark.png)

![Browse with Assign domain, desktop, dark](../ux/screenshots/web-ontology-browse-assign-desktop-dark.png)

### Rebuild and the business layer

A rebuild of the physical graph (`OntologiesService.rebuild`) or a retry **never deletes or changes a concept, a relationship or a mapping**: a person's edits survive every rebuild. When the graph is `ready`, `BusinessSeedService.afterRebuild`:

1. loads the stored layer and the semantic model now linked to it;
2. re-validates every concept mapping against it and reports each concept whose mapping references a dataset (`missingDatasets`) or a field (`missingFields`) the model no longer has, by name in `build.report.concepts.gaps` and in the audit meta (`businessConceptsWithGaps`); such a concept and its mapping are kept, so it reads "No data yet" or "Partly mapped" once the status is derived (BO.6) and comes back when the dataset returns;
3. refreshes the whole projection (`BusinessProjectionService.refresh(ontologyId)`), which derives the statuses and removes nodes that have no row in PostgreSQL. This also runs when the ontology has no concepts, so a rebuild clears concept nodes left behind by a lost deletion.

With step 2 it also counts the seeded draft concepts whose description differs from the text of their dataset or field, those that [`refresh_descriptions`](#refresh-descriptions-of-seeded-concepts) would skip as `edited` or `no_seed_record` included: `build.report.concepts.descriptionsBehind`, absent when not counted. The rebuild changes none of them.

A failure here is logged and ends the step `seed_concepts` as `failed`, so the build is `partial`; the ontology is `ready` all the same. **An ontology with no business model and no concepts is seeded** as at creation (#696): its creation failed before that step. One whose concepts a person deleted keeps its business model row and is not seeded again.

Tests: `src/ontologies/business/business-seed.spec.ts` (the fixture seeds with no problem, byte-identical twice, the table above, keyless datasets, self-relationships, names, `add_missing`, mapping gaps), `test/business-seed.integration.spec.ts` (seed at creation, failure recorded, determinism, the seed endpoint for Contributor and Viewer, 409, `add_missing`, create → edit → rebuild keeps the edit, a removed dataset keeps its concept and is reported) and the opt-in `test/business-seed.pg.integration.spec.ts` (the same against a real PostgreSQL, plus the backfill; set `BUSINESS_IT_DATABASE`; `SEED_EXPORT_FILE` writes the fixture's exported YAML).

### Data Agent, MCP and settings (BO.13, BO.14)

Both read the layer; neither writes it.

- **Data Agent (BO.13, #215).** `GroundingService` reads the projection through `BusinessTermsReader` (`grounding/business-terms.reader.ts`, read-only Cypher filtered by `ontologyId`, after `retryIfStale`) and PostgreSQL for the matched concepts' rules. A matched concept brings in the datasets it `MAPS_TO` (reason `concept:<name>`); concept coverage can end in `cannotAnswer` with reason `no_data_yet` when the concept exists with status `none`. A business relationship is meaning only: it never becomes a join, and the join path resolver and `checkAllQueryJoins` are unchanged. This is always part of grounding and is not a setting (#538). An ontology with no business concepts, or a failed business read (a warning), gives a context pack and prompts with no business block (`business-terms-absent.spec.ts`). Full behaviour: [`DATA_AGENT.md`](DATA_AGENT.md#business-concepts-bo13-215).
- **MCP (BO.14, #216).** `get_ontology` adds `conceptCount` and `domains`; two read-only tools, `list_concepts` and `get_concept`, read through `BusinessOntologyReadService` (scope `ontologies:read`, audited as `mcp.tool_called` with tool, client and outcome only). There is no concept write tool. See [`MCP.md`](MCP.md).
- **Not changed.** The physical graph, the grounding of datasets, fields and metrics, the join resolver, the verified queries and `ask_question`'s guards.

### Screens (BO.9 to BO.12, BO.16, BO.17)

The Graph tab of the ontology page (`apps/web/src/pages/OntologyDetailPage.tsx`, components in `apps/web/src/components/ontologies/business/` and `.../graph/`) reads only the slices and the concept endpoints, never the whole layer. State lives in the address so a view can be shared: `?view=mapping|physical` (Business is the default and left out), `?concept=` (selected), `?entry=domains|explore|browse|overview`, and the Explore and Browse parameters. `?section=glossary` opens the Glossary tab.

| Screen | Reads | Notes |
|---|---|---|
| Business, Mapping, Physical (BO.9, BO.16, BO.17) | `neighbourhood`, `summary`; the physical graph endpoint | One Cytoscape canvas with HTML card text; Mapping tints the same graph by status; highlight and recentring |
| Domains, overview (BO.12) | `summary`, `overview`; the overview also `attributes` | Bubbles sized by concept count (a list of domains on a phone); the overview is described below |
| Explore (BO.12) | `search`, `neighbourhood` | Results grouped by concepts, relationships, KPIs and rules; never more than 150 cards |
| Browse, Glossary (BO.12) | `hierarchy`, `concepts` | A "kind of" tree beside a filterable, paged list (50); A to Z glossary with a print layout |
| Concept drawer (BO.10, BO.11) | `GET /concepts/:name`, `/mapping`, the export endpoints | Tabs Overview, Attributes, Relationships, Rules, Data, YAML; edit with `POST /validate` as you type, `PUT` with `If-Match`; full screen on a phone |
| Concept form (BF.4, #1231) | `GET`, `POST` and `PUT .../compose`, `domains`, `concepts` (search for the other end of a relationship) | "New concept" in the toolbar and "Edit" in the drawer, `ontologies:write`; `If-Match` with the layer version; the mapping stays, except the links of what is removed; on a phone too ([`BUSINESS-FIRST-ONTOLOGY.md`](BUSINESS-FIRST-ONTOLOGY.md), "The concept form") |
| Import (BO.11) | `POST /import` (dry run, then write) | Page action, `ontologies:write` |

**Overview ("Show every concept", #512).** Every entity concept at once, from the `overview` payload. A click on a concept opens Explore on it.

- **Show** (`?show=dots|names|attributes`): a dot sized by its links, a pill with the name, or a card with the name, up to 4 attributes (identifiers first, with value type) and how many are left out. The default is Names up to 200 concepts and Dots above.
- **Arrange** (`?arrange=domain|flow|grid`, default `domain`): one block per domain with the most connected in the middle; columns left to right along the links, with concepts without a link in a "Not connected" block; or one block per domain in name order. Both parameters are omitted at their default.
- **Auto arrange** puts dragged concepts back and fits the view. Dragged positions are not saved.
- **Attributes** are requested (`GET /business/attributes`) and shown only while 60 or fewer concepts are in view and the zoom is at least 65%; otherwise a notice with "Zoom in" says so.
- The layout (`overviewLayout.ts`, pure, run in a web worker) reserves the drawn size of every concept, so the layout never overlaps concepts. Domain titles and the names drawn over the canvas keep a fixed screen size (at most 60 names, only those that fit). Zoomed out past readable text, a pill or card becomes a block in its domain's colour and its own text is hidden (class `far`), so a name is drawn once: on the block, cut to its width, when the block is at least 48 px wide on screen (`NAME_ON_BOX_MIN`), else as for a dot. A fit never zooms in past 100%.
- **Narrow canvas** (`isNarrowOverview`, `OverviewLayout.narrow`): on a canvas narrower than tall (a phone), with Names or Attributes and at most 60 concepts (`NARROW_MAX_CONCEPTS`), `domain` and `grid` put one pill or card per row with the blocks stacked (`domain` most connected first, `grid` by name), and `flow` is an outline: each concept on its own row under the one it was reached from, indented 20 px per step (at most 6 steps), concepts without a link below. The view opens on its width, never below readable zoom (`overviewMinFitZoom`), and the rest is panned to; Auto arrange returns there.

![Overview of every concept, grouped by domain, shown as dots](../ux/screenshots/web-ontology-overview-desktop-dark.png)

*The overview of every concept, arranged by domain (sample data).*

On a phone (BO.15) the Graph tab opens on Browse with a "Show graph" action, Domains is a list, the drawer is full screen with scrollable tabs, the YAML is read-only with download and its editing says "Edit on a larger screen" (the concept form works on a phone), touch targets are at least 44 px and the page never scrolls sideways. The patterns are in [`UX-DESIGN-SYSTEM.md`](../UX-DESIGN-SYSTEM.md) section 9.2; the walkthrough, with screenshots, is [`ONTOLOGY-EXPERIENCE.md`](../ONTOLOGY-EXPERIENCE.md).

### Picture download (#537)

**Download PNG** saves a graph view as a PNG whose long edge is exactly 3840 or 7680 px, whatever the zoom or the device pixel ratio. What the person sees and chooses: [ONTOLOGY-EXPERIENCE.md](../ONTOLOGY-EXPERIENCE.md) 4.16. It is made **in the browser only**: no API route, permission, setting, migration or audit event, and nothing is logged. A user exports only what `ontologies:read` already shows them; the one request it can make is `GET /business/attributes`.

| File (`apps/web/src/components/ontologies/`) | Role |
|---|---|
| `graph/graphPng.ts` | The renderer, free of React: snapshot, off-screen copy, framing, title and legend, fonts, 4K fallback |
| `graph/graphPaint.ts`, `graph/legendSwatch.ts` | Canvas 2D helpers (text as CSS places it, boxes, icons, legend swatches) |
| `graph/useGraphPng.tsx`, `graph/GraphPngDialog.tsx` | The toolbar action, the dialog, notices, warnings and errors |
| `business/conceptCardPaint.ts` | Painter of the Business and Mapping cards |
| `business/overviewPaint.ts`, `business/overviewLabels.ts` | Painter of the overview; title and name placement shared with the screen |

**Rendering.**

1. `snapshotGraph` copies the elements, data and positions of the live graph, without the classes `far`, `html-text`, the highlight classes and `search-hit`, and records the area on screen. **The live instance is never changed.**
2. The elements are drawn in a temporary Cytoscape instance off screen (`pixelRatio: 1`, `min-zoomed-font-size: 0`), destroyed with its container in every outcome.
3. The area is the bounds of every element plus what the painter draws beside them (**Whole diagram**), or the area on screen (**Current view only**). `solveFrame` sizes the file so that its long edge, title and legend included, is exact. `cy.png()` draws the diagram with `maxWidth` and `maxHeight`, on the theme's `background.default`.
4. The view's painter then draws the text the screen shows as HTML, as vector text in model coordinates, clipped to the diagram. The canvas text of those elements is hidden. Fonts are loaded first.
5. An 8K picture that fails for any reason is made once in 4K. A drawing that is empty or of the wrong size is an error, so a partial file is never saved.

**Text and limits.** The small-text notice (whole diagram only) appears when the view's smallest concept text would be under `MIN_FILE_TEXT_PX` (9) in the file. The overview fetches missing attributes, at most 100 names a request, for up to `MAX_EXPORT_ATTRIBUTE_CARDS` (150) concepts in the picture; above that, and for concepts whose request failed, cards carry names only, and the dialog says so.

**Adding it to a new graph view.** Call `useGraphPng` with the view's `cy`, file name slug (extend `PngViewSlug`), title label, stylesheet, legend, `ready` and `smallestText`. Add the returned `action` to the toolbar and render `dialog`. If the view draws any text as HTML over the canvas, `prepare` must return a `GraphPngPainter` (`ownsText`, `paint`, and `extraBounds` for anything outside the elements) that uses the same data and measures as the HTML, or that text is missing from the file.

### Scale and how it is measured (BO.15)

Targets (epic 4.9), on a generated ontology of 3,000 concepts and 3,000 relationships: `summary`, `neighbourhood` and `search` answer in under 500 ms on the dev stack; no response exceeds 300 KB; the canvas never holds more than 150 cards; the list pages at 50. Three checks keep them:

1. `test/business-slices.scale.spec.ts` and `business-search.service.spec.ts` (CI, in memory) on `test/fixtures/large-business-ontology.ts`.
2. The opt-in live Neo4j specs (`BUSINESS_NEO4J_URL`): `business-projection-neo4j.spec.ts` and `business-slices-neo4j.spec.ts`.
3. `scripts/ontology-scale-check.mjs`, which calls the real HTTP endpoints of a running API and exits 1 on a miss. How to run it and the results recorded in the BO.15 pull request: [`TESTING.md`](../TESTING.md#the-scale-script).

---

## Security

### Encryption and Data Protection

Ontologies contain the same data as semantic models (metadata only, no credentials or row data):

- **No Credential Storage**: Ontologies reference semantic models which reference connections
- **Metadata Only**: Graph contains schema names, table structures, relationships (not row data)
- **Two locks**: an ontology needs the RBAC permission and a level on the ontology ([access per ontology](ACCESS-CONTROL.md#8-ontologies))
- **Namespace Isolation**: All Neo4j nodes tagged with `ontologyId` for multi-tenancy

### Neo4j Security

Graph data is isolated per ontology:

1. **Namespace Tagging**: Every node has `ontologyId` property matching PostgreSQL UUID
2. **Query Filtering**: All Cypher queries filter by `ontologyId`
3. **Deletion Safety**: Delete operations scoped to specific `ontologyId`
4. **Connection Pooling**: Neo4j driver managed by global module with connection limits

### Deletion Safety

Both graphs are confirmed empty before the PostgreSQL row is deleted, so a failure never leaves nodes without an ontology; it stops the deletion, which can be continued. Every Cypher statement filters by `ontologyId`. See [Delete Ontology](#4-delete-ontology).

---

## RBAC Permissions

Defined in `apps/api/src/common/constants/roles.constants.ts`:

```typescript
export const PERMISSIONS = {
  ONTOLOGIES_READ: 'ontologies:read',
  ONTOLOGIES_WRITE: 'ontologies:write',
  ONTOLOGIES_DELETE: 'ontologies:delete',
} as const;
```

### Permission Matrix

| Role | ontologies:read | ontologies:write | ontologies:delete |
|------|----------------|------------------|------------------|
| **Admin** | ✅ | ✅ | ✅ |
| **Contributor** | ✅ | ✅ | ✅ |
| **Viewer** | ✅ | ❌ | ❌ |

**Note:** Viewers can view the ontologies shared with them but cannot create or delete them. The permission is not enough on its own: see [Access per ontology](ACCESS-CONTROL.md#8-ontologies).

### Controller Usage

Permissions and the level on the item are enforced via the `@Auth` decorator. A list declares `access: 'in-service'` and filters with `AccessService.where`:

```typescript
@Get()
@Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: 'in-service' })
@ApiOperation({ summary: 'List ontologies' })
async list(@Query() query: OntologyQueryDto, @CurrentUser() user: RequestUser) {
  return this.service.list(query, this.access.where(user, 'ontology')); // shortened
}

@Get(':id')
@Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
```

---

## Data Flow

### Creating an Ontology

From a semantic model. An ontology that starts from the business sends no `semanticModelId`, is `ready` at once and has no build (see [CreateOntologyDialog](#2-createontologydialog)).

```
1. User selects "ready" semantic model
   ↓
2. Frontend sends POST /api/ontologies with semanticModelId
   ↓
3. OntologiesService validates:
   - Semantic model exists
   - Status is "ready"
   - Model has valid OSI JSON
   ↓
4. Create ontology record in PostgreSQL (status: creating, createdByUserId: userId)
   and answer 201; the rest runs in the background
   ↓
5. Parse OSI model JSON
   ↓
6. For each dataset in model:
   a. Create Dataset node in Neo4j with ontologyId
   b. Generate YAML for dataset
   c. For each field in dataset:
      - Create Field node
      - Create HAS_FIELD relationship
      - Generate YAML for field
   ↓
7. For each relationship in model:
   - Create RELATES_TO relationship between Dataset nodes
   ↓
8. Count nodes and relationships
   ↓
9. Embed the graph, then seed, project and embed the business concepts
   ↓
10. Update ontology status to "ready" with counts (or "failed" with errorMessage),
    write the audit event, start the value index refresh
   ↓
11. Frontend polls until the status is "ready" or "failed"
```

### Viewing an Ontology

```
1. User navigates to /ontologies/:id
   ↓
2. Frontend fetches GET /api/ontologies/:id (metadata)
   ↓
3. The Graph tab opens on the Business view, which reads the business slices
   ↓
4. Physical view: GET /api/ontologies/:id/graph/overview, then GET .../graph
   (the whole graph) only when the ontology is not large; otherwise datasets
   are loaded one by one (GET .../graph/datasets/:name)
   ↓
5. Frontend renders with Cytoscape (cards, layered layout)
   ↓
6. User clicks node → NodeInspector displays YAML from node.yaml property
```

### Deleting an Ontology

```
1. User clicks delete (list or ontology page)
   ↓
2. Confirmation with counts from GET .../deletion/preview; the person types the name
   ↓
3. DELETE /api/ontologies/:id → 202, status deleting
   ↓
4. In the background: take_out_of_use → delete_graph → delete_glossary →
   delete_chats → delete_rest (the PostgreSQL row last)
   ↓
5. The web polls until GET answers 404, then says it was deleted
```

---

## Frontend Components

### 1. OntologiesPage

File: `apps/web/src/pages/OntologiesPage.tsx`

**Purpose:** Main list page for ontologies

**Key Features:**
- Table with columns: Name, Semantic Model, Status, Owner, Access, Available in the Data Agent, Created, Actions (cards on a phone)
- An ontology without a semantic model says "Business only" where the model's name stands
- Search by name/description
- Filter by status (Creating, Ready, Failed, Deleting)
- Pagination
- Status:
  - Creating, with the build's progress
  - Ready
  - Failed
  - Deleting (with percentage, bar and step) and Deletion stopped
- Action buttons: View, Delete (the confirmation shows what goes and what stays)
- "New ontology" button (permission-aware)

**State Management:**
```typescript
const {
  ontologies,
  total,
  page,
  pageSize,
  isLoading,
  error,
  fetchOntologies,
  deleteOntology,
} = useOntologies();
```

---

### 2. CreateOntologyDialog

File: `apps/web/src/components/ontologies/CreateOntologyDialog.tsx`

**Purpose:** Dialog "New ontology" (full screen on a phone)

**Key Features:**
- **Where do you want to start?** Three choices, one under the other: **From a semantic model** (the default while a ready model exists), **From the business** (#1229) and **From a file** (#1295)
- From a file, **Knecta package** (#1514): a drop area for one `.knecta.zip` of at most 20 MB, no name and description here. **Upload and read the package** uploads it and opens `/ontologies/import/:packageId` ("Screens of the package import" under "Package import"). Without `ontologies:write`, `semantic_models:write` and `connections:read` the dialog says which is missing and who can help
- From a file: a switch **Excel workbook**, **YAML or JSON** or **Knecta package** (one under the other on a phone); a drop area (on a phone, a button the size of the area) for one file of at most 10 MB, and a link to the blank workbook or the starter files. The name is taken from the file name until the person types one. Changing the switch or the choice forgets the file, never a typed name. The button is **Create and check the file**; see "Ontology without a semantic model"
- Name (required, at most 255 characters) and description (optional, at most 1,000)
- From a semantic model: a list of the "ready" models, one must be selected. When the list cannot be read, a sentence and **Retry**; the other start still works
- From the business: no `semanticModelId` is sent; the new ontology opens at once
- From the business or a file, a note: to answer with data, a semantic model is chosen later (#1507). No model picker there
- Submit button disabled until valid
- Error display

**Form State:**
```typescript
const [name, setName] = useState('');
const [description, setDescription] = useState('');
const [semanticModelId, setSemanticModelId] = useState('');
const [chosen, setChosen] = useState<Start | null>(null); // null: the default start
```

---

### 3. OntologyDetailPage

File: `apps/web/src/pages/OntologyDetailPage.tsx`

**Purpose:** Main page of one ontology. Tabs: Graph, Glossary, Data gaps (`ontologies:read`), Verified queries, Review (`ontologies:write`) and Doctor (`ontologies:read`; see [ONTOLOGY-DOCTOR.md](ONTOLOGY-DOCTOR.md)). The layout below is the Physical view of the Graph tab.

**Business only** (#1229). An ontology whose `semanticModelId` is `null` has no data. `components/ontologies/businessOnly.tsx` holds the rule (`isBusinessOnly`) and the texts.

| Place | What it shows |
|---|---|
| Header | Chips "Business only", "Concepts: N", "Relationships: N", "No data connected"; "Value index: starts when data is connected". No RDF export, no rebuild |
| "Available in the Data Agent" | On from the start, and can be switched: the Data Agent explains the concepts and says what has no data yet |
| Graph, Business | The steps panel (`components/ontologies/DataSteps.tsx`, #1507) above the usual views: describe the business, choose a semantic model, match each concept to a table, ask about the numbers, and "See data gaps". The first step not done has the button (step 2 needs `ontologies:write`, `semantic_models:read` and a `ready` ontology; without the right to connect, it says who can). Hidden in full screen; on a phone it can be closed until the next visit. Concepts keep "No data yet"; Browse has no "Needs attention" filter and no domain is marked, because every concept would be |
| Graph, Business with no concepts | The same panel; step 1 holds **New concept**, **Add domain**, **Start from Excel** and "Download a blank template" (`ontologies:write`) |
| Graph, Mapping and Physical; Verified queries; Doctor; the Data tab of a concept | "Starts when data is connected" and one sentence on what the place will show |
| Glossary, Data gaps, Review, History | As for any ontology |

**Data gaps** (#1235; `components/ontologies/data-gaps/DataGapsPanel.tsx`, `?section=gaps`). What the business model describes and no data is mapped to, with how often it was asked for. The page works out no number itself. The steps panel links to it. States, filters and the chat side: [BUSINESS-FIRST-ONTOLOGY.md](BUSINESS-FIRST-ONTOLOGY.md#data-gaps-and-missing-items-in-a-chat-bf8).

The page of a business-only ontology asks the API for nothing that needs a semantic model: no data graph, value index, verified query, check-up or seed request (`__tests__/pages/BusinessOnlyOntology.test.tsx`).

**Layout:**
```
┌────────────────────────────────────────────────────────┐
│  Header: Name, Description, Stats, Actions            │
├────────────────────────────┬───────────────────────────┤
│                            │                           │
│  OntologyGraph             │  NodeInspector            │
│  (Cytoscape card graph)    │  (YAML detail panel)      │
│                            │                           │
│  - Datasets as big nodes   │  - Selected node name     │
│  - Fields as small nodes   │  - Node type (Dataset/Field)
│  - Relationships as edges  │  - YAML definition        │
│  - Interactive zoom/pan    │  - Syntax highlighting    │
│  - Click to select node    │                           │
│                            │                           │
└────────────────────────────┴───────────────────────────┘
```

**State:**
```typescript
const [ontology, setOntology] = useState<Ontology | null>(null);
const [graphData, setGraphData] = useState<GraphData | null>(null);
const [selectedNode, setSelectedNode] = useState<Node | null>(null);
```

---

### 4. OntologyGraph

File: `apps/web/src/components/ontologies/OntologyGraph.tsx` (props: `graph`, `onNodeClick`, `showFields`, `showMetrics`)

**Purpose:** The dataset (physical) graph: datasets and metrics drawn as labelled cards in a layered layout, with Cytoscape (`cytoscape` + `cytoscape-dagre`). It is a thin view over view-agnostic parts in `apps/web/src/components/ontologies/graph/`:

| File | Role |
|---|---|
| `graphModel.ts` | Pure view model: which nodes and edges are drawn, labels, counts, legend entries |
| `GraphCanvas.tsx` | Owns the Cytoscape instance and knows nothing about datasets or concepts. Props: `elements`, `stylesheet`, `layout(cy, aspect)`, `legend`, `onNodeTap(data)`, `onBackgroundTap()`, `selectedId?`, `emptyState`, `ariaLabel?`, `fitPadding?`. Creates the instance once, destroys it on unmount, replaces elements in a batch, fits (52 px padding by default) on first render, when nodes are added and on resize until the user pans or zooms, restyles on theme change, draws the legend as a strip below the drawing and shows `emptyState` when there are no nodes |
| `graphStyle.ts` | `buildGraphStylesheet(theme)`, `toCardElements` (card text and size per node), `buildGraphLegend`; colours from theme tokens only |
| `graphLabel.ts` | Pure card text fitting: word wrap and clamp lines to a pixel width, size the card (`fitCardText`) |
| `graphLayout.ts` | `runSchemaLayout(cy, aspect)`: dagre (`TB`, nodeSep 36, rankSep 90, edgeSep 14) per connected component, then shelf-packing of the components (`packComponents`, pure) into rows that follow the canvas aspect |

![Physical view with dataset cards, metric cards, joins and a legend](../ux/screenshots/web-ontology-physical-desktop-dark.png)

*The Physical view of the Graph tab (sample data).*

**Behaviour:**
- Datasets: rounded cards, `primary.main` border. Metrics: cut-corner cards, `secondary.main` border. Fields (with `showFields`): small cards, `divider` border.
- Joins (`RELATES_TO`): solid arrows; metric uses (`USES`): dashed arrows; `HAS_FIELD`: thin lines.
- The same graph gives the same layout on every load. Tap a card → `onNodeClick(graphNode)`. Cards can be dragged.
- The library is a separate chunk: `OntologyDetailPage` and the Data Agent `JoinGraphDialog` import `OntologyGraph` with `React.lazy`.
- A business view supplies its own elements and stylesheet to `GraphCanvas` and reuses `runScopedLayout`, `lineNames.ts` (places relationship names on their lines, pure) and `fitCardText`.
- Tests mock the library with `apps/web/src/__tests__/helpers/cytoscapeMock.ts`.

---

### 5. NodeInspector

File: `apps/web/src/components/ontologies/NodeInspector.tsx`

**Purpose:** Side panel showing YAML details for selected node

**Key Features:**
- Node name as header
- Node type badge (Dataset / Field)
- Read-only YAML display with line numbers (CodeMirror)
- Close button
- Empty state when no node selected

---

### 6. useOntologies Hook

File: `apps/web/src/hooks/useOntologies.ts`

**Purpose:** State management for ontologies

**State:**
```typescript
const [ontologies, setOntologies] = useState<Ontology[]>([]);
const [total, setTotal] = useState(0);
const [page, setPage] = useState(1);
const [pageSize, setPageSize] = useState(20);
const [isLoading, setIsLoading] = useState(false);
const [error, setError] = useState<string | null>(null);
```

**Methods:**
```typescript
fetchOntologies(params?, { silent? })
createOntology(data: CreateOntologyPayload)
replaceOntology(updated: Ontology)
```

Deletion goes through `apps/web/src/hooks/useDeleteOntology.tsx`.

**Auto-Refresh** (`apps/web/src/hooks/usePolling.ts`; rules in `docs/UX-DESIGN-SYSTEM.md`, "Long-running work"):
- After create, the dialog closes and the ontology is listed as "creating"
- The list and the detail page re-fetch silently every 3 s while an ontology they show is "creating"
- Polling stops when the status becomes "ready" or "failed"
- A running deletion is polled the same way; a 404 on it means it ended
- While all they show is a deletion that stopped, they re-fetch every 15 s (`STOPPED_DELETION_POLL_MS`), because another person may continue it
- A failed poll keeps what is on screen; after 3 in a row the page shows the connection notice and, on the build or deletion card, when it last read the state

---

### 7. Routing and Navigation

**Route Definitions:**

File: `apps/web/src/App.tsx`

```tsx
<Route path="/ontologies" element={<OntologiesPage />} />
<Route path="/ontologies/:id" element={<OntologyDetailPage />} />
```

**Navigation Entry:**

The `ontologies` row of the `NAVIGATION` table in `apps/web/src/components/shell/navigation.ts` (permission `ontologies:read`, group `build`).

---

## Key Patterns for Reuse

- **Namespace isolation.** Every node carries `ontologyId` and every query filters by it. Two ontologies never see each other's nodes. A range index on `(ontologyId, name)` backs this for `Dataset`, `Field` and `Metric`.
- **Bounded transactions, whole or nothing.** Large writes and deletions are split into transactions of a bounded size (see [Writing and deleting the graph](#writing-and-deleting-the-graph)). A failed build deletes what it wrote. Embeddings are written afterwards and their failure does not fail the build.
- **Derived data is rebuilt, not edited.** The graph is a projection of the semantic model. Change the semantic model, then rebuild (`POST /api/ontologies/:id/rebuild`). Nothing edits the graph in place.
- **Caches follow the graph.** The join topology cache and the grounding catalog cache are per ontology and graph version, on every API process (#1404).

The implementation is in `apps/api/src/ontologies/neo-ontology.service.ts` (graph writes and reads), `apps/api/src/ontologies/utils/graph-v2.util.ts` (node and edge preparation, `resolveMetricDatasets`) and `apps/api/src/ontologies/utils/embedding-text.util.ts` (embedding texts).

---

## File Inventory

### Backend Files (Created)

```
apps/api/
├── prisma/
│   ├── schema.prisma                           # Ontology model + status enum
│   └── migrations/
│       └── YYYYMMDDHHMMSS_add_ontologies/
│           └── migration.sql                   # SQL migration
├── src/
│   ├── common/
│   │   └── constants/
│   │       └── roles.constants.ts              # PERMISSIONS.ONTOLOGIES_* added
│   ├── ontologies/
│   │   ├── ontologies.module.ts                # NestJS module
│   │   ├── ontologies.controller.ts            # REST API endpoints
│   │   ├── ontologies.service.ts               # Business logic, PG operations
│   │   ├── neo-ontology.service.ts             # Neo4j graph operations
│   │   ├── join-paths/
│   │   │   ├── join-path-resolver.ts           # Pure join tree algorithm + direction labels
│   │   │   └── join-path-resolver.service.ts   # Topology cache (LRU 50) + resolve()
│   │   └── dto/
│   │       ├── create-ontology.dto.ts          # Create validation (Zod)
│   │       └── ontology-query.dto.ts           # List query validation (Zod)
│   └── neo-graph/
│       ├── neo-graph.module.ts                 # Global module for Neo4j driver
│       └── neo-graph.service.ts                # Driver and queries
└── test/
    ├── ontologies.integration.spec.ts          # Integration tests
    └── fixtures/
        └── test-data.factory.ts                # createMockOntology helper
```

### Frontend Files (Created)

```
apps/web/
└── src/
    ├── components/
    │   └── ontologies/
    │       ├── CreateOntologyDialog.tsx        # Creation dialog, two starts
    │       ├── businessOnly.tsx                # Business-only rule, texts and empty states
    │       ├── OntologyGraph.tsx               # Cytoscape graph component
    │       └── NodeInspector.tsx               # YAML detail panel
    ├── hooks/
    │   └── useOntologies.ts                    # State + API integration
    ├── pages/
    │   ├── OntologiesPage.tsx                  # List page
    │   └── OntologyDetailPage.tsx              # Visualization page
    ├── services/
    │   └── api.ts                              # API functions (modified)
    ├── types/
    │   └── index.ts                            # TypeScript types (modified)
    └── __tests__/
        └── pages/
            └── OntologiesPage.test.tsx         # Frontend tests
```

### Configuration Files (Modified)

```
apps/api/
├── package.json                                # Added: neo4j-driver
└── src/
    └── app.module.ts                           # Imported OntologiesModule, NeoGraphModule

apps/web/
├── package.json                                # Added: cytoscape, cytoscape-dagre
└── src/
    ├── App.tsx                                 # Added routes: /ontologies, /ontologies/:id
    └── components/
        └── shell/
            └── navigation.ts                   # Ontologies destination
```

---

## Testing

### Backend Tests

#### Integration Tests: Ontologies API

File: `apps/api/test/ontologies.integration.spec.ts`

**Coverage:**

**GET /api/ontologies**
- ✅ 401 if not authenticated
- ✅ 403 without read permission
- ✅ Empty list when no ontologies
- ✅ Paginated results
- ✅ Returns the ontologies the caller has access to
- ✅ Search by name/description
- ✅ Filter by status

**GET /api/ontologies/:id**
- ✅ 401 if not authenticated
- ✅ 403 without read permission
- ✅ 200 with ontology metadata
- ✅ 404 for non-existent ontology

**POST /api/ontologies**
- ✅ 401 if not authenticated
- ✅ 403 without write permission
- ✅ 201 with created ontology (createdByUserId set for audit)
- ✅ Validation errors (400)
- ✅ 404 for non-existent semantic model
- ✅ 400 if semantic model not "ready"

**DELETE /api/ontologies/:id**
- ✅ 401 if not authenticated
- ✅ 403 without delete permission
- ✅ 202 with the ontology in `deleting` (`test/ontologies.integration.spec.ts`)
- ✅ 404 for non-existent ontology
- ✅ Steps, retries, continue and resume (`src/ontologies/deletion/__tests__/`)
- ✅ 409 `ONTOLOGY_BUILDING` while the status is `creating`, nothing deleted; the same during a retry on a `ready` ontology (`src/ontologies/ontologies.build.spec.ts`, `test/ontology-build.pg.integration.spec.ts`)

**GET /api/ontologies/:id/graph**
- ✅ 401 if not authenticated
- ✅ 403 without read permission
- ✅ 200 with graph data
- ✅ Correct node/edge format
- ✅ 404 for non-existent ontology

**Run:**
```bash
cd apps/api && npm test -- ontologies.integration
```

---

### Frontend Tests

File: `apps/web/src/__tests__/pages/OntologiesPage.test.tsx`

**Coverage:**

**Page Layout**
- ✅ Renders page title
- ✅ Shows loading state
- ✅ Renders table after loading

**Ontologies Table**
- ✅ Displays ontology data correctly
- ✅ Shows status chip with color
- ✅ Displays statistics

**Empty State**
- ✅ Shows empty state when no ontologies

**Permissions**
- ✅ Shows "Create Ontology" button with write permission
- ✅ Hides button without permission

**Search and Filters**
- ✅ Renders search input
- ✅ Renders status filter dropdown
- ✅ Calls fetchOntologies with filters

**Actions**
- ✅ Opens detail page on View click
- ✅ Shows confirmation dialog on Delete click
- ✅ Starts the deletion on confirm (`src/__tests__/hooks/useDeleteOntology.test.tsx`)

**Run:**
```bash
cd apps/web && npm test -- OntologiesPage
```

---

## Configuration

### Environment Variables

Set in `infra/compose/.env` (defaults shown in `.env.example`):

```bash
# Neo4j Configuration
NEO4J_HOST=neo4j
NEO4J_PORT=7687
NEO4J_USER=neo4j
NEO4J_PASSWORD=changeme123
```

**Validation:**
- Neo4j is required for ontology features
- The API health endpoints check Neo4j

---

### Docker Compose

`infra/compose/base.compose.yml` defines the `neo4j` service (image `neo4j:5-community`, `NEO4J_AUTH` from `NEO4J_USER` and `NEO4J_PASSWORD`, volume `neo4j-data`, a `cypher-shell` health check); `dev.compose.yml` and `prod.compose.yml` adjust it.

---

### NPM Packages

Added to `apps/api/package.json`:

```json
{
  "dependencies": {
    "neo4j-driver": "^6.0.1",
    "js-yaml": "^4.1.1",
    "n3": "^2.0.1"
  },
  "devDependencies": {
    "@types/js-yaml": "^4.0.9"
  }
}
```

Added to `apps/web/package.json`:

```json
{
  "dependencies": {
    "cytoscape": "^3.35.1",
    "cytoscape-dagre": "^2.5.0",
    "@uiw/react-codemirror": "^4.25.4"
  }
}
```

**Install:**
```bash
cd apps/api && npm install
cd apps/web && npm install
```

---

### Database Migration

Run migration to create `ontologies` table:

```bash
cd apps/api && npm run prisma:migrate:dev -- --name add_ontologies
```

Or in production:

```bash
cd apps/api && npm run prisma:migrate
```

---

### Seed Permissions

Permissions automatically seeded when running:

```bash
cd apps/api && npm run prisma:seed
```

This creates:
- `ontologies:read` → Admin, Contributor, Viewer
- `ontologies:write` → Admin, Contributor
- `ontologies:delete` → Admin, Contributor

---

## Summary

The Ontology feature provides a graph-based visualization layer on top of semantic models. It demonstrates:

- **Dual-database architecture** with PostgreSQL for metadata and Neo4j for graph storage
- **Namespace isolation** for multi-tenancy in graph database
- **Interactive graph visualization** using Cytoscape (cards, layered layout)
- **YAML integration** for node-level detail inspection
- **Consistent RBAC** enforcement across PostgreSQL and Neo4j
- **Background graph builds** with step-by-step progress and retry
- **Background deletion** in recorded steps that never leaves graph data behind
- **Type safety** with TypeScript and Zod validation
- **Comprehensive testing** with integration tests for both databases

This specification serves as documentation and a blueprint for building graph-based features with Neo4j integration.
