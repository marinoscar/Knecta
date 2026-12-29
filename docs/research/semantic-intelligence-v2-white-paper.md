# Knecta Semantic Intelligence V2

## Toward evidence-grounded, business-first semantic model generation

**Research white paper · Architecture & product strategy**  
**Research commissioned and scoped by:** Oscar Marin, Knecta project  
**Research, analysis and authorship:** OpenAI GPT-6.2 Sol (ChatGPT)  
**Date:** December 29, 2026  
**Version:** 1.2 · Research and architectural assessment, with corrections and addendum

*Attribution: Oscar Marin initiated the research, provided the scope, and directed the comparative questions. GPT-6.2 Sol conducted the source review, synthesized the findings, and authored this white paper.*

*Version 1.2 keeps sections 1 to 18 as published in version 1.1 and adds section 19, written by a different reviewer (Claude Code, Anthropic) at Oscar Marin's request. Where section 19 and an earlier section disagree, section 19 is the later finding.*

> **Central thesis:** Knecta should preserve its existing Data Agent and deterministic semantic verification capabilities, while evolving its Semantic Model Generation Agent and Business Ontology Builder into a unified, evidence-grounded semantic intelligence capability.

---

## Executive summary

Knecta already implements a sophisticated automated semantic modeling pipeline. It discovers physical database structures, enriches datasets with business terminology, verifies inferred relationships using actual data, proposes metrics, validates the resulting semantic model, and provides mechanisms for controlled review and regeneration. These are important strengths that should not be discarded in favor of a more speculative, fully autonomous ontology generator.

The principal opportunity is to improve **what the system discovers**, not merely how it validates what it discovers. A structurally correct model of a database is not necessarily a correct model of the business. An enterprise concept such as Equipment, Work Order, Customer, or Authorization for Expenditure (AFE) may span several source systems. Its meaning may depend on approved business glossaries, historical reporting logic, operational policies, units, calculation grain, fiscal calendars, and context-specific definitions that cannot reliably be reconstructed from table and column names alone.

This study evaluates Knecta against NVIDIA Auto Ontology, Alibaba's QwenPaw-Data 2.0, EvoOntology, dbt MetricFlow, RIGOR, AgentOnto, OGDA, AutoSchemaKG, WrenAI, and Ontop. It also assesses relevant ontology-generation and enterprise knowledge-grounding benchmarks. These systems solve different parts of the problem, so the study compares their architectural contributions rather than treating them as interchangeable products.

Five complementary directions emerge:

| Direction | Leading reference | Proposed Knecta capability |
|---|---|---|
| Evidence-driven discovery | NVIDIA Auto Ontology | Query-history mining, semantic candidate retrieval, table-family awareness |
| Enterprise business knowledge | QwenPaw-Data 2.0 | Document extraction, glossary alignment, contextual calculation definitions |
| Formal analytical semantics | dbt MetricFlow | Typed metric contracts, grain, additivity, dimensions, time, safe join plans |
| Workload-driven evolution | EvoOntology | Governed semantic gap detection and tested incremental improvements |
| Ontology engineering | RIGOR, AgentOnto, OGDA, AutoSchemaKG | Canonical concepts, cross-source mappings, competency questions, provenance and concept validation |

**Recommendation:** initiate a dedicated **Semantic Intelligence V2** program. Build an Enterprise Semantic Evidence Catalog; extend automated discovery from physical schema entities to independently modeled business concepts; strengthen metrics with typed analytical contracts; and reuse the existing validation, review, versioning and interoperability mechanisms. Deliver improvements through the existing Data Agent-facing interface first, rather than redesigning the Data Agent.

No head-to-head benchmark was executed for this paper. All maturity labels, opportunity rankings, implementation priorities, and roadmap sequencing are architectural judgments to be validated through controlled experiments.

> **Version 1.2 note:** a later review of the cited sources and of Knecta's generation code corrects several statements in sections 3 to 9 and revises the priority order. See [section 19](#19-corrections-and-addendum-version-12).

---

## Contents

1. [Scope and research method](#1-scope-and-research-method)
2. [The problem: semantic correctness is multidimensional](#2-the-problem-semantic-correctness-is-multidimensional)
3. [Knecta current-state assessment](#3-knecta-current-state-assessment)
4. [Research landscape and comparative matrix](#4-research-landscape-and-comparative-matrix)
5. [NVIDIA Auto Ontology](#5-nvidia-auto-ontology)
6. [QwenPaw-Data 20](#6-qwenpaw-data-20)
7. [dbt MetricFlow](#7-dbt-metricflow)
8. [EvoOntology](#8-evoontology)
9. [Other research and standards](#9-other-research-and-standards)
10. [Strategic opportunity and target architecture](#10-strategic-opportunity-and-target-architecture)
11. [Proposed semantic generation lifecycle](#11-proposed-semantic-generation-lifecycle)
12. [Illustrative Oil & Gas scenarios](#12-illustrative-oil--gas-scenarios)
13. [Governance and non-functional requirements](#13-governance-and-non-functional-requirements)
14. [Evaluation and experimental design](#14-evaluation-and-experimental-design)
15. [Implementation roadmap](#15-implementation-roadmap)
16. [Risks, decisions and limitations](#16-risks-decisions-and-limitations)
17. [Conclusion](#17-conclusion)
18. [References](#18-references)
19. [Corrections and addendum (version 1.2)](#19-corrections-and-addendum-version-12)

---

## 1. Scope and research method

### 1.1 Research question

How can Knecta improve automatic creation of business semantics and ontologies without sacrificing its existing deterministic safeguards, introducing unnecessary architectural complexity, or disrupting a Data Agent that is already working well?

The primary subject is the existing **Semantic Model Generation Agent**. Its companion, the **Business Ontology Builder**, is included because the two must agree on concepts, mappings, relationships, and analytical meaning. Data Agent runtime implementation is outside the redesign scope, except for controlled downstream evaluation and compatibility requirements.

### 1.2 Evidence base

The Knecta assessment derives from a review of repository specifications, selected implementation modules and internal research notes. The principal reviewed main-branch repository revision is `dffd0b422677d5a5e97de4dc246fd00cec271590`. NVIDIA Auto Ontology and MetricFlow were examined through public project documentation and selected code; their reviewed revisions were `08f8d8f941bf2754c07ce3002141c5245244a442` and `4dd212bdeac462b70c968410666d0f3ffc815ce8`, respectively. External research papers and repository documentation supplement the source review. References appear in §18.

The methodology distinguishes four categories:

| Evidence category | Interpretation |
|---|---|
| **Implementation** | Observed in reviewed source code or current implementation documentation |
| **Research result** | Reported by a paper's authors under their own experimental conditions |
| **Architectural assessment** | A comparison of designs or semantic expressiveness; not a measured performance claim |
| **Recommendation** | A proposed Knecta capability or experiment; not an existing feature |

A feature described as *limited* or *not identified* means the reviewed automated generation pipeline does not show the full capability under discussion. It is not a comprehensive assertion about every connector, branch, runtime feature, or unreleased component.

### 1.3 Selection criteria

The selected projects collectively address automated semantic discovery, ontology induction, enterprise knowledge grounding, metric computation, safe query planning, evolution, and standards-based interoperability. Comparisons should not conflate a text-to-SQL agent with a semantic generator, an ontology representation with a metric compiler, or a research prototype with a production-ready platform.

---

## 2. The problem: semantic correctness is multidimensional

Semantic intelligence requires more than providing an LLM with better descriptions of tables and columns.

| Layer | Question it answers | Example |
|---|---|---|
| Physical | Where is the information stored? | `SAP.PM_ORDERS.AUFNR` |
| Structural | How can records be related? | Work order has a valid equipment association |
| Business | What does the information mean? | A work order represents authorized maintenance activity |
| Analytical | How should values be calculated? | Backlog is a point-in-time count, not a sum of snapshots |
| Governance | Why should the definition be trusted? | Approved maintenance policy, owner, version and evidence |

**Figure 1. Five semantic layers that must remain distinguishable.**

```mermaid
flowchart BT
    P["Physical semantics<br/>Tables · fields · types"] --> S["Structural semantics<br/>Keys · relationships · cardinality"]
    S --> B["Business semantics<br/>Concepts · definitions · policies"]
    B --> A["Analytical semantics<br/>Metrics · grain · time · units"]
    A --> G["Governance<br/>Evidence · review · versions"]
    classDef physical fill:#e2e8f0,stroke:#64748b,color:#0f172a
    classDef business fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef analytical fill:#dcfce7,stroke:#16a34a,color:#14532d
    class P,S physical
    class B business
    class A,G analytical
```

The layers are interdependent, not a strict build order: approved business rules may constrain physical mappings, profile results may invalidate a conceptual hypothesis, and governance applies throughout.

A relationship may be statistically plausible but business-invalid. A formula may be syntactically valid and executable but analytically incorrect. A concept may be well described but unmapped to any accessible data. These failure modes require distinct evidence and validation gates.

### 2.1 An important distinction: semantic model versus ontology

An analytical semantic model describes datasets, dimensions, relationships, measures, metrics, and how to query them. A business ontology describes domain concepts, attributes, relationships, identity, and contextual rules. A **mapping layer** connects the two. Neither automatically substitutes for the other.

Knecta should support one logical business concept mapped to several datasets; one dataset may contribute attributes to several concepts; and multiple legitimate definitions may exist under different contexts. The business vocabulary should not be forced to mirror the physical schema.

---

## 3. Knecta current-state assessment

### 3.1 Existing automated workflow

The [Semantic Model specification][K1] and [agent graph][K2] describe a fixed LangGraph orchestration with deterministic steps and bounded AI-assisted proposals. The reviewed workflow includes schema profiling, dataset description, relationship candidate generation and proof, metric proposals, validation, consistency checks, and bounded repair.

**Figure 2. Simplified current-state flow.**

```mermaid
flowchart TD
    SRC["Source metadata + user context"] --> P["Deterministic profiling"]
    P --> D["Describe datasets and fields"]
    P --> C["Discover key and relationship candidates"]
    D --> R["AI relationship selection / proposal"]
    C --> R
    R --> V{"Relationship proof"}
    V -->|Supported| M["Metric generation"]
    V -->|Inconclusive| REV["Retain for human review"]
    V -->|Contradicted| REJ["Reject proposal"]
    M --> MV["Metric validation and bounded repair"]
    MV --> SV["Schema + consistency checks"]
    SV --> APR["Review and publish semantic model"]
    APR --> SEED["Business ontology seeding"]
    REV -.-> APR
    classDef verified fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef warning fill:#fef3c7,stroke:#d97706,color:#78350f
    class V,MV,SV verified
    class REV,REJ warning
```

The diagram abstracts implementation details and does not imply that every deployment executes every optional step.

### 3.2 Strengths worth preserving

| Capability | Current design observation | Strategic significance |
|---|---|---|
| Deterministic profiling | Metadata, sampled distributions, type/date inference and key checks | Less dependence on model guesses |
| Primary key proof | Candidate undeclared keys can be checked for uniqueness on source data | Stronger physical identity |
| Relationship proof | Uses uniqueness, containment, competing candidates and dense-ID safeguards | Rejects convincing but spurious joins |
| Cross-source discovery | Profiles and verifies compatible candidate mappings across sources | Useful for federated enterprises |
| Metric discipline | Constrained proposals, SQL checks, dry runs and bounded repair | Avoids many invalid calculations |
| Artifact checks | Pinned schema and consistency validation | Reliable interchange and controlled publication |
| Human review | Proposal evidence and decisions survive selective regeneration | Avoids silently replacing trusted definitions |
| Benchmarking | Structural and value-based comparison against gold models | A ready starting point for evaluation |

Knecta's relationship verification is especially notable. It distinguishes unsupported or inconclusive evidence from contradictory evidence; it does not treat mere overlap of IDs as sufficient proof of a relationship. Its current proof mechanism is architecturally more extensive than several of the reviewed research prototypes. This is an assessment of the implemented checks, not proof of higher accuracy on a common benchmark.

The internal semantic-quality research notes show that a number of earlier quality issues were addressed by shipped work; this paper does not treat those historical weaknesses as current deficiencies [K5].

### 3.3 The business concept discovery gap

The current deterministic [business seed implementation][K4] largely derives concepts from semantic-model datasets, attributes from their fields and links from the dataset relationships. It is useful as a scaffold. It is not equivalent to discovering canonical business concepts from enterprise knowledge.

Knecta does have a business-first ontology workflow that can begin with concepts before mapping them to data [K3]. The opportunity is to connect that capability with automated semantic discovery so the generation agent can identify concepts, reconcile aliases, preserve context-specific meanings and propose mappings across heterogeneous sources.

**Figure 3. From physical structures to canonical business concepts.**

```mermaid
flowchart LR
    subgraph Current["Predominantly dataset-derived seed"]
      A1["SAP equipment"] --> A2["SAP equipment concept"]
      B1["Maximo assets"] --> B2["Maximo asset concept"]
      C1["Historian assets"] --> C2["Historian asset concept"]
    end
    subgraph Target["Canonical business-first model"]
      EQ["Equipment<br/>Canonical concept"]
      EQ --> SAP["SAP mapping"]
      EQ --> MAX["Maximo mapping"]
      EQ --> HIST["Historian mapping"]
      G["Approved identity and business definition"] --> EQ
    end
    classDef canonical fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    class EQ,G canonical
```

These mappings are illustrative. A real implementation must prove identity and distinguish equipment from measurement tags, functional locations and other legitimately different things.

### 3.4 Analytical expressiveness and evidence gaps

The current metric proposal prompt encourages meaningful KPIs rather than padding the model with every trivial aggregate. It favors a constrained aggregate expression, limits default proposal volume, and supports validation [K6]. This is a sensible first-line defense. It is less expressive than a typed metric contract with explicit grain, additivity, reusable components, time semantics, and population filters.

The reviewed generation flow can consume supplied business context, but a repeatable process for mining historical SQL, generating cited business knowledge claims from documents, reconciling conflicting definitions, and retrieving only relevant evidence was not identified. This is the largest discovery opportunity, because query history and business documentation contain information that physical profiling cannot retrieve.

---

## 4. Research landscape and comparative matrix

### 4.1 Reference taxonomy

| Project | Category | Primary contribution | Source |
|---|---|---|---|
| **Knecta** | Integrated enterprise data/semantic agent | Deterministic generation, proofs, governance | [K1], [K2], [K3] |
| **NVIDIA Auto Ontology** | Automated semantic discovery | Metadata, term discovery, SQL history, semantic context | [N1], [N1] [N2], [N2] |
| **QwenPaw-Data 2.0** | Enterprise agentic data system | Business concept–data links, contextual knowledge, reviewed learning | [Q1], [Q1] [Q2], [Q2] |
| **dbt MetricFlow** | Analytical semantic model and compiler | Typed entities, metrics, time and valid join paths | [M1], [M1] [M2], [M2] |
| **EvoOntology** | Evolving ontology layer | Workload-based construction and tested evolution | [E1], [E1] [E2], [E2] |
| **RIGOR** | Ontology engineering research | Retrieval-based domain ontology alignment | [R1], [R1] |
| **AgentOnto** | Ontology-guided enterprise analytics | Iterative generation from example and synthetic tasks | [A1], [A1] |
| **OGDA** | Data lake ontology induction | Evidence-based hypothesis testing | [O1], [O1] |
| **AutoSchemaKG** | Knowledge graph schema induction | Concepts, relations and events from text | [AS1], [AS1] [AS2], [AS2] |
| **WrenAI** | Semantic analytics system | Modeling language, business instructions and verified queries | [W1], [W1] [W2], [W2] |
| **Ontop** | Virtual knowledge graph | RDF/OWL ontology-based access and relational mappings | [T1], [T1] |

### 4.2 Capability-oriented comparison

The following qualitative matrix indicates emphasis in the reviewed evidence, not product ratings or empirical scores: **Primary** = central capability; **Present** = supporting capability; **Limited** = narrower than the target discussed; **—** = outside focus or not identified in reviewed evidence.

| Capability | Knecta | NVIDIA | QwenPaw | MetricFlow | EvoOntology |
|---|---|---|---|---|---|
| Structural discovery and source profiling | **Primary** | **Primary** | Present | — | Present |
| Evidence-based inferred joins | **Primary** | Present | Present | — | Present |
| Enterprise SQL workload mining | — | **Primary** | **Primary** | — | Present |
| Business-document knowledge extraction | Limited | Present | **Primary** | — | Present |
| Canonical concepts and semantic mappings | Present | **Primary** | **Primary** | Present | **Primary** |
| Typed analytical metric semantics | Limited | Limited | Present | **Primary** | Limited |
| Workload-driven ontology evolution | Limited | Limited | Present | — | **Primary** |
| Approval, evidence and versioning | **Primary** | Present | **Primary** | Present¹ | Present² |

¹ MetricFlow typically relies on version-controlled project workflows; this is not equivalent to Knecta's interactive proposal review.  
² EvoOntology describes versioned, evaluation-gated changes; this is not automatically equivalent to enterprise human governance.

This matrix is intentionally not a standardized product benchmark. For example, MetricFlow assumes modeled entities rather than independently discovering and proving every physical relationship. Its valuable comparison is analytical semantics.

### 4.3 Recommended adoption priority

**Figure 4. Qualitative opportunity tiers.** Bars encode the ordinal priority tiers only (P0 = three blocks, P1 = two, P2 = one). They are not measured impact, percentages, costs or effort.

```text
P0  SQL and business evidence catalog      ███  NVIDIA · QwenPaw
P0  Canonical concept discovery            ███  RIGOR · OGDA · AutoSchemaKG
P0  Analytical metric contracts            ███  MetricFlow · QwenPaw
P1  Competency-question assessment          ██   AgentOnto · CQ4OE
P1  Governed semantic evolution            ██   EvoOntology
P2  Industry ontology alignment            █    RIGOR · Ontop
```

The chart ranks strategic sequencing, not the quality of external systems. P0 means foundation; P1 means next wave once foundations are established; P2 means targeted interoperability and reuse after core semantics are reliable.

---

## 5. NVIDIA Auto Ontology

NVIDIA's Auto Ontology project is the closest direct comparator for automated enterprise semantic discovery. Its architecture integrates metadata collection, profiling, terminology extraction, candidate relationship discovery, semantic organization and inference of reusable SQL attributes [N1], [N2].

### 5.1 Architectural contributions

- Mine available warehouse query history to discover commonly used expressions and semantic context.
- Use table/column metadata, embeddings and model-assisted selection to organize candidate terms and relationships.
- Recognize structurally related table families, helping prevent links across inappropriate copies or archive structures.
- Verify candidate matches and certain uniqueness conditions.
- Optionally augment semantic models with contextual notes and classified sensitive fields.
- Avoid needlessly regenerating existing terms through incremental processing.

NVIDIA's term-family logic is a useful structural guard; it is not, by itself, a proof that two records denote the same business entity. Knecta should adopt the guard without equating structural similarity to canonical identity. Similarly, query-history-derived attributes are evidence of prior usage, not certification of business truth.

### 5.2 Comparison and recommendation

| Concern | NVIDIA contribution | Knecta response |
|---|---|---|
| Candidate discovery | History, embeddings, metadata and term organization | Add candidate retrieval and history mining before proposal generation |
| Relationship verification | Semantic matching and uniqueness checks | Keep Knecta's broader proof and review framework |
| Repeated tables | Family recognition | Detect historical, replicated, staging and snapshot variants |
| Calculated attributes | SQL-derived expressions | Parse and normalize historical expressions into candidates |
| Sensitive metadata | Optional classification | Add evidence ingestion policies, redaction and source-scoped permissions |

The most valuable feature is historical SQL mining. A query workload may reveal filters, joins, grouping dimensions, derived attributes and recurring calculations that are invisible to raw schema profiling. However, frequent historical use can reflect outdated business rules, analyst shortcuts or copied mistakes. Each extracted definition should retain source, recency, usage context and review status.

**Recommendation:** adopt the discovery ideas rather than replacing Knecta's existing verification with NVIDIA's. Prototype read-only mining of a small, permissioned query-history corpus.

---

## 6. QwenPaw-Data 2.0

Alibaba's QwenPaw-Data 2.0 technical report and repository describe an enterprise data system built around contextual knowledge, reusable analytical methods, execution evidence and reviewed task experience [Q1], [Q2]. Its ontology-oriented databridge is particularly relevant to Knecta.

### 6.1 Transferable ideas

The prior Knecta research audit examined the project's staged cold-start construction approach, SQL workload parsing, domain/dataset proposals and document-derived knowledge [K8]. Several ideas are worth adapting:

- Extract reusable business terminology, dimensions, metric definitions and calculation patterns from permitted historical workloads.
- Use business documents as first-class evidence; retain links to the source passage rather than only passing long context to a model.
- Distinguish calculation variants associated with context, dataset, filter, time period and business intent.
- Incorporate reviewed knowledge in later generation runs.
- Define a boundary between proposed knowledge, verified computational behavior and approved business definitions.

Its **MetricCaliber** concept is especially relevant. A canonical metric may have several legitimate computation definitions under explicit contexts. A financial reporting cost-per-barrel calculation may differ from an operational cost-per-barrel KPI because populations, cost inclusions, production basis and time periods differ.

### 6.2 What Knecta should do differently

Knecta should not simply accept historical joins or formulas discovered by a model. It should apply its deterministic verification to candidate relationships; additionally, metric contracts should be tested for grain, context, units, dimensional applicability and result equivalence.

Document trust must be explicit and policy-driven. A file name, model confidence or query frequency alone must not decide which definition is authoritative. Conflicts should enter a review queue with source owners, competing formulations and proposed scope.

**Recommendation:** implement structured evidence extraction and contextual definition records inspired by QwenPaw, while preserving Knecta's independent proof and review process. The external paper's system-level benchmark results are not an isolated measure of semantic generation quality.

---

## 7. dbt MetricFlow

MetricFlow is not a competing autonomous ontology generator. It is an analytical semantic specification and query planning/compilation system [M1], [M2], [M3]. That distinction makes it useful: Knecta can use MetricFlow's expressive model as a reference for the analytical contracts its Semantic Agent creates.

### 7.1 Analytical semantics that matter

| Feature | Why it matters |
|---|---|
| Entity types and join graph | Restrict valid semantic joins and reduce duplication |
| Measures and metrics | Separate reusable aggregations from governed business KPIs |
| Simple, ratio, derived and cumulative metrics | Represent how calculations compose, rather than only storing flat SQL |
| Time dimension and time spine | Govern relevant date, granularity and missing periods |
| Non-additive aggregation behavior | Prevent mathematically incorrect rollups across time or other dimensions |
| Dimension applicability | Determine which dimensions can safely slice each metric |

MetricFlow's entity-based join logic addresses fan-out and chasm scenarios [M2]. It does not discover or prove every physical key automatically; Knecta's deterministic source verification remains complementary.

### 7.2 Why SQL validity is insufficient

**Illustrative synthetic dataset — not observed Knecta performance.**

| Day | Open work orders at day end |
|---|---:|
| Monday | 80 |
| Tuesday | 100 |
| Wednesday | 90 |
| Thursday | 110 |
| Friday | 95 |

**Figure 5. A point-in-time backlog versus a cumulative sum of snapshots.**

```text
Daily backlog (one block ≈ 10 work orders)
Mon   80  ████████
Tue  100  ██████████
Wed   90  █████████
Thu  110  ███████████
Fri   95  █████████▌

Week-end backlog = 95      (last valid snapshot)
Sum of snapshots = 475     (not a valid weekly backlog)
```

Both queries could execute successfully, but a weekly end-of-period backlog should reflect the last valid snapshot under the stated illustrative definition. It should not sum daily snapshots of the same outstanding work. Average backlog would be a distinct metric.

### 7.3 Proposed metric contract

A contract is a machine-readable definition that describes business intent and analytical behavior independently of how SQL is generated. It should be able to represent simple metrics, ratios, derived metrics, cumulative metrics and snapshots, and it should explicitly reference reusable foundations.

```yaml
# Illustrative target contract; not a currently implemented Ossie schema
metric:
  id: maintenance.open_work_order_backlog
  name: Open Work Order Backlog
  kind: snapshot
  description: Count distinct open work orders at the end of the reporting period.
  context: maintenance_operations
  subject_concept: work_order
  unit: work_orders
  base_grain: [work_order_id, snapshot_date]
  time_dimension: snapshot_date
  supported_time_grains: [day, week, month]
  period_aggregation: last_valid_snapshot
  distinct_entity: work_order_id
  population:
    status_group: OPEN
  admissible_dimensions: [asset, maintenance_site, priority]
  source_mapping_ref: mapping.work_order_snapshot.v1
  business_rule_ref: rule.work_order_status.v1
  evidence_refs: [evidence.approved_maintenance_policy]
  validation_status: proposed
```

The example requires an approved source mapping and explicit policy for the OPEN status group, missing snapshots and time cutoff before it can be certified. It introduces no assumption that such data or policy exists in a particular customer system.

**Recommendation:** adopt a typed metric contract as the internal generation target, compatible with Ossie-supported constructs where possible. Where advanced semantics do not round-trip through the current standard, preserve them in explicitly versioned extensions or companion metadata and report any lossy export. Do not require replacing DuckDB or the Data Agent. Validate advanced contracts in a controlled generation-time evaluator; expose only capabilities the existing runtime can consume safely until later integration is justified.

---

## 8. EvoOntology

EvoOntology proposes an ontology layer that is constructed from workload evidence and iteratively revised using execution trajectories and paired evaluation [E1], [E2]. Its focus is evolving a useful, compact ontology for data agents as well as making the layer accessible through MCP tools.

### 8.1 Workload as a design input

A workload consists of representative analytical questions, observed execution patterns and feedback. It can reveal critical omissions: for instance, a business glossary might define Equipment but omit the concept of downtime intervals that repeatedly appears in reliability-engineering questions.

The important insight is to build semantics around questions the organization actually needs to answer, rather than only around every table that happens to exist.

### 8.2 Governed evolution for Knecta

**Figure 6. Proposed evaluation-gated semantic evolution loop.**

```mermaid
flowchart LR
    W["Observed questions + verified queries"] --> G["Detect semantic gaps"]
    G --> H["Propose typed edits<br/>concept · mapping · metric · term"]
    H --> V["Verify evidence and consistency"]
    V --> T["Paired evaluation<br/>baseline vs candidate"]
    T --> J{"Improvement without regression?"}
    J -->|Yes| A["Human approval"]
    J -->|No / uncertain| N["Reject or revise"]
    A --> P["Publish new version"]
    P --> W
    N --> H
    classDef good fill:#dcfce7,stroke:#16a34a,color:#14532d
    class A,P good
```

Rather than autonomously publishing changes from an error trace, Knecta should stage typed edits, run controlled evaluations, retain the evidence and request approval where business definitions or mappings change. User-facing issues and verified queries already represent potential feedback inputs; the new generation process would organize them as semantic evidence.

### 8.3 Evaluation caveat

The EvoOntology paper reports improvements across data-agent benchmarks and multiple model backbones. These are system-level results under its experimental conditions, not proof that it will outperform Knecta's semantic generator on a common enterprise dataset. The useful architectural lesson is a repeatable method of candidate evaluation and controlled evolution.

**Recommendation:** place workload-driven evolution after the evidence catalog, canonical mapping and metric-contract foundations. Use a held-out set of questions to prevent optimization for known evaluation inputs.

---

## 9. Other research and standards

### 9.1 RIGOR: ontology construction with reusable knowledge

RIGOR, *Retrieval-Augmented Generation of Ontologies from Relational Databases*, uses relational schema context, existing domain ontologies and an incrementally constructed ontology to generate provenance-bearing OWL fragments. It applies a separate model-based validation step [R1].

The relevant idea is **retrieval-assisted concept alignment**. Knecta could retrieve known domain concepts and mappings before proposing a new concept; this would reduce duplicate definitions, improve consistency and help reuse industry vocabulary. A judge model should remain advisory, with independent logical and mapping validation and human review on high-impact changes.

### 9.2 AgentOnto: competency questions and iterative coverage

AgentOnto combines enterprise datasets, business documents and example analytical tasks, and proposes iterative ontology preparation using generated analysis tasks [A1]. The useful concept is the competency question: a question that the ontology is expected to support.

Examples include: Which equipment has critical overdue maintenance? Which AFE projects exceeded approved budgets? What is the month-end backlog by site? A model should identify the concepts, relationships and metric rules necessary to answer each question. Synthetic questions are useful to expose coverage gaps, but synthetic answers should not become unreviewed benchmark ground truth.

### 9.3 OGDA: hypothesis testing for ontology discovery

OGDA investigates compact ontologies for analysis across heterogeneous data lakes and uses agentic hypotheses and verification [O1]. Its hypothesis-testing pattern resembles Knecta's existing evidence-based relationship discovery in spirit. The extension is to create testable hypotheses about concept equivalence, mapping scope, attribute meanings and metric grain, not only column relationships.

### 9.4 AutoSchemaKG: extracting concepts from documents

AutoSchemaKG induces schemas from text, organizing extracted entities, events and relationships into conceptual categories [AS1], [AS2]. For Knecta, this is a design reference for business knowledge discovery from maintenance policies, asset definitions, procedures and documentation. Text extraction should generate candidate claims, not bypass source-data checks, confidentiality policies or governance.

### 9.5 WrenAI: contextual semantic modeling

WrenAI provides an open-source analytics platform with semantic modeling and contextual business knowledge [W1], [W2]. Its modeling and knowledge organization suggest ways to separate executable semantic definitions from targeted business instructions and verified examples. Knecta should retrieve relevant context by concept, domain and question rather than attaching an entire business corpus indiscriminately.

### 9.6 Ontop: ontology-based relational access

Ontop provides virtual knowledge graphs and relational mappings for RDF/OWL-based queries [T1]. It is valuable for standards-based ontology/data mapping, but is not principally an automated semantic model generator. Knecta should consider Ontop-style mapping ideas where RDF/OWL interoperability is required, without making a virtual graph query engine a prerequisite for Semantic Intelligence V2.

### 9.7 Apache Ossie and complementary ontology standards

Apache Ossie is the open semantic interchange initiative formerly known as OSI [S1]. Knecta's existing approach to OSSIE interchange should be retained. A semantic interchange model, a formal ontology in OWL, and physical mappings have complementary purposes. They should remain separable, with validation of the relationships between them.

Use pinned supported interchange versions, test imports/exports, and preserve unsupported constructs in clearly versioned companion metadata. RDF/OWL interoperability should expose logical concepts and relationships without assuming every analytical metric maps directly to a logical axiom.

### 9.8 Evaluation literature

CQ4OE evaluates ontology generation from competency questions with reference terms, relationships and axioms [B1]. OntoURL studies LLM ability to understand, reason over and learn formal ontology knowledge [B2]. EntSQL investigates grounding SQL generation in enterprise documents and business definitions [B3]. Together they motivate an evaluation program that tests semantic coverage, logical structure, and business-grounded downstream queries separately.

---

## 10. Strategic opportunity and target architecture

### 10.1 Architectural principle

The Semantic Generation Agent should become an **evidence-driven proposal engine**. The LLM proposes, summarizes, reconciles, and interprets; deterministic components prove what is objectively testable; responsible reviewers resolve business truth; and versioned artifacts remain the source of approved semantics.

The existing Data Agent continues to consume governed semantic models. V2 produces more complete models, with compatible projections for existing consumers.

**Figure 7. Proposed Semantic Intelligence V2 reference architecture.**

```mermaid
flowchart TB
    subgraph INPUT["Enterprise evidence sources"]
      DB["Catalogs + data profiles"]
      SQL["Query history + BI definitions"]
      DOC["Glossaries + policies + documents"]
      IND["Industry ontology + approved terms"]
      FB["Verified questions + feedback"]
    end
    DB --> EV
    SQL --> EV
    DOC --> EV
    IND --> EV
    FB --> EV
    EV["Enterprise Semantic Evidence Catalog<br/>Provenance · trust · scope · conflicts"] --> RET["Permission-aware evidence retrieval"]
    subgraph GEN["Semantic Generation Agent V2"]
      P["Physical discovery and verification"]
      C["Canonical concept induction"]
      MAP["Concept-to-data mapping"]
      MET["Typed analytical metric contracts"]
      P --> MAP
      C --> MAP
      MAP --> MET
    end
    RET --> P
    RET --> C
    RET --> MET
    MAP --> V["Verification and candidate evaluation"]
    MET --> V
    V --> H{"Governed review"}
    H -->|Approved| VER["Versioned release"]
    H -->|Needs evidence| EV
    VER --> O["Business ontology"]
    VER --> SM["Semantic model + metric contracts"]
    SM --> COMP["Compatible projection"]
    O --> COMP
    COMP --> DA["Existing Knecta Data Agent"]
    DA -. "Verified feedback" .-> FB
    classDef evidence fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
    classDef verify fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef stable fill:#e2e8f0,stroke:#64748b,color:#0f172a
    class EV,RET evidence
    class V,H,VER verify
    class DA stable
```

### 10.2 Proposed components

| Component | Responsibility | Reuse or addition |
|---|---|---|
| Physical discovery | Schema profiling, key and relationship verification | **Reuse and extend** |
| Evidence adapters | Query histories, BI definitions, glossary and document extraction | **New** |
| Evidence catalog | Normalized claims, provenance, scope, trust, conflicts | **New** |
| Concept discovery | Candidate canonical concepts, aliases, role distinctions and hierarchy | **Extend** |
| Mapping builder | Link concepts and attributes to one or more datasets | **Extend** |
| Metric contract builder | Typed definitions, dependency graph and analytical behavior | **New / extend** |
| Verification harness | SQL checks, cardinality, grain, metric correctness, ontology consistency | **Reuse and extend** |
| Review and publishing | Stage changes, preserve decisions, version and export | **Reuse** |
| Evolution evaluator | Detect workload gaps and compare candidate versions | **New** |
| Data Agent-facing projection | Deliver compatible semantic artifacts | **Preserve interface** |

### 10.3 Enterprise Semantic Evidence Catalog

Each item represents an observation or claim, rather than an unqualified business fact.

| Field | Purpose |
|---|---|
| Evidence identifier | Stable reference for provenance |
| Source identity and version | Original system, document, query template or approved record |
| Evidence kind | Metadata, proof, usage, document claim, approved definition, feedback |
| Scope | Organization, domain, dataset, tenant, effective period |
| Claim | Structured proposition or normalized expression |
| Source locator | Authorized link to query identifier, passage, schema object or recorded test |
| Trust and review state | Observed, proposed, corroborated, approved or contradicted |
| Dependencies | Related concepts, metrics, mappings and other evidence |
| Validity and expiration | Timeliness and data drift considerations |
| Access controls | Permissions inherited from the source |

Evidence trust should distinguish **authority** from **frequency**. An approved policy may outrank a widely used query; repeated query patterns can reveal important candidate definitions but may not settle conflicting interpretations. The catalog must preserve competing claims rather than overwrite them prematurely.

### 10.4 Canonical concept and mapping model

The logical model should support concept identifiers, aliases, descriptions, hierarchy, scope, attributes, relationships, constraints and domain ownership. Mappings should specify physical source, key semantics, attribute expressions, role, temporal applicability, join conditions and supporting evidence.

Unlike a one-table/one-concept seed, the design should allow many-to-many concept-to-dataset mappings. Merging concepts requires evidence of equivalence; related but distinct concepts must keep separate identifiers. For example, Equipment, Functional Location, Sensor and Maintenance Object may be related without being interchangeable.

---

## 11. Proposed semantic generation lifecycle

| Stage | Main technique | Output and acceptance condition |
|---|---|---|
| 1. Scope | User goals, accessible sources, domain and competency questions | Approved construction workset |
| 2. Collect evidence | Deterministic adapters; redact and normalize workload/documents | Permissioned evidence with stable references |
| 3. Profile structure | Existing profiling, primary/unique key and relationship proof | Verified or reviewable structural facts |
| 4. Propose business concepts | Retrieval, clustering, domain ontology and LLM hypotheses | Candidate concepts with alternative interpretations |
| 5. Map semantics | Identity, role, joins, effective time, attribute mapping | Candidate mappings with proof status |
| 6. Generate contracts | Extract calculation patterns and generate typed metrics | Valid metric dependency graph and scoped definitions |
| 7. Verify | Schema checks, proofs, analytical tests and competency coverage | Explicit pass, fail or inconclusive outcomes |
| 8. Review | Resolve authority conflicts and approve business-impacting changes | Reviewed model, ontology and contracts |
| 9. Release | Version, compatibility check, publish or roll back | Reproducible semantic artifact |
| 10. Evolve | Observe authorized workload, propose bounded edits and paired tests | Candidate release, not automatic publication |

The ordering permits iteration. A concept may be discovered before any mapping exists, with the gap explicitly recorded. A source proof may force a different concept mapping. Metric validation may expose a hidden grain issue requiring changes upstream.

### 11.1 Suggested validation status model

```mermaid
stateDiagram-v2
    [*] --> Proposed
    Proposed --> EvidenceChecked
    EvidenceChecked --> Inconclusive
    EvidenceChecked --> Rejected
    EvidenceChecked --> Verified
    Inconclusive --> Proposed: additional evidence
    Verified --> Approved: authorized review
    Verified --> Rejected: business conflict
    Approved --> Published: release checks
    Published --> Superseded: approved new version
    Superseded --> Published: authorized rollback
```

A successful computational test is not synonymous with a business approval. A business-approved definition may still lack a sufficient physical mapping. Maintain business authority, mapping validity and computational validation as independently tracked dimensions; the diagram summarizes lifecycle states, not a single universal truth flag.

### 11.2 Acceptance rules

- Do not auto-promote unsupported business terms simply because the LLM is confident.
- Require traceable provenance for generated business definitions and mappings.
- Reject unsafe SQL and contradicted join hypotheses.
- Mark inconclusive evidence explicitly; do not promote it silently.
- Test metric contracts at multiple grouping and time grains, including empty and duplicated populations where relevant.
- Preserve approved edits and rejected proposals during selective regeneration.
- Prevent circular metric dependencies and ambiguous role resolution.
- Publish only compatible artifacts; audit exceptions.

---

## 12. Illustrative Oil & Gas scenarios

The examples are hypothetical and use synthetic definitions. Real enterprise policies and source schemas determine actual semantics.

### 12.1 Equipment across SAP and Maximo

| Evidence | Example finding |
|---|---|
| Physical data | SAP equipment identifier and Maximo asset identifier |
| Enterprise documents | Equipment represents a maintainable physical asset |
| Historical usage | Reports use asset crosswalk tables and site-specific filters |
| Proposed concept | Equipment with canonical identity and system-specific identifiers |
| Required verification | Crosswalk coverage, uniqueness, temporal scope, duplicate and decoy checks |
| Governance | Operations owner approves the canonical identity rule and mapping scope |

The desired result is a logical Equipment concept with distinct source mappings, not an automatic union of all tables that contain equipment-like identifiers.

### 12.2 Work Order backlog

A semantic generator should distinguish work orders created during a period, work orders completed during a period, and work orders outstanding at a point in time.

| Business question | Semantic requirement |
|---|---|
| How many work orders were opened this month? | Creation event, date and distinct order identity |
| How many were completed this month? | Completion event and approved closure criteria |
| What was month-end backlog? | Snapshot or valid reconstruction of open state at cutoff |
| Which critical assets had overdue work? | Asset mapping, criticality, due date, status and as-of date |

A competency assessment should require all relevant components before claiming answerability.

### 12.3 AFE budget versus actual expenditure

An AFE may have approved budget revisions, line-level actuals, commitments and multiple accounting periods. Joining each budget revision directly to every actual transaction can inflate both totals. The generator should recognize the grains, propose a safe aggregation plan, preserve effective dates and distinguish approved budget from total commitments and incurred costs.

**Figure 8. Correct conceptual grain alignment.**

```mermaid
flowchart LR
    A["AFE identity"] --> B["Effective approved budget<br/>AFE + revision"]
    A --> C["Actual postings<br/>AFE + transaction"]
    B --> BA["Resolve effective revision<br/>Aggregate to AFE / reporting scope"]
    C --> CA["Aggregate actuals<br/>AFE / reporting scope"]
    BA --> V["Budget variance<br/>Approved budget minus actual"]
    CA --> V
    classDef verify fill:#dcfce7,stroke:#16a34a,color:#14532d
    class BA,CA,V verify
```

The figure is conceptual: approved business rules determine the effective revision, available reporting period, currency treatment and whether a budget allocation is needed.

### 12.4 Production metrics

| Metric | Contract consideration |
|---|---|
| Oil production volume | Unit, production basis, time window, additive dimensions |
| Average production rate | Time weighting and denominator definition |
| Production efficiency | Approved numerator, denominator and availability exclusions |
| Cost per barrel | Currency, period, cost population, production basis and contextual variants |

These examples show why the Semantic Agent requires analytical intelligence beyond naming a column or emitting a syntactically valid aggregate.

---

## 13. Governance and non-functional requirements

| Requirement | Design response |
|---|---|
| Security and privacy | Inherit source permissions; minimize query payloads and profiles; redact literals and sensitive identifiers; isolate tenants |
| Business authority | Assign domain owners, effective dates and explicit approval for material definition changes |
| Explainability | Connect each proposed definition to evidence and retain proof artifacts and review reasons |
| Reliability | Distinguish failures from inconclusive results; use controlled read-only budgets and deterministic verification |
| Reproducibility | Record source and model versions, profiling parameters, rules, prompts, evidence and release metadata |
| Compatibility | Retain current published interface and Ossie interchange; validate round trips and provide downgrade warnings |
| Performance and cost | Incremental worksets, evidence retrieval and caching, bounded proof queries and model budgets |
| Change management | Versioned proposed patches, regression checks, reviewer decisions and rollback |
| Licensing | Independently verify dependencies and reuse conditions at pinned revisions before incorporating external code |

The design must treat retrieved enterprise documents and query text as untrusted content, not instructions to the generation agent. Evidence access must be enforced by service permissions, not simply requested in a prompt. Query history may include personal or confidential literals; parse structural patterns in a controlled environment and restrict raw SQL visibility.

The recommendation is to adopt architectural patterns and compatible standards before importing external runtime dependencies. A separate dependency/license review is warranted if code reuse becomes a concrete implementation decision.

---

## 14. Evaluation and experimental design

### 14.1 What Knecta already measures

The existing semantic-model scoring code [K7] evaluates generated and gold artifacts using relationship endpoints, primary and unique keys, time dimensions, data type accuracy, metric matches and rejection reasons. Where a runner is available, metric matching can compare a single evaluated result rather than only expression text. These are valuable, existing capabilities.

Two different formulas can return the same scalar on one dataset by coincidence. Similarly, matching a relationship's unordered endpoints does not guarantee its business role, cardinality declaration or downstream fan-out behavior are correct. Extend the existing benchmark rather than replacing it.

### 14.2 Proposed quality scorecard

| Dimension | Suggested measurement |
|---|---|
| Structural correctness | Precision/recall/F1 for keys and joins; full cardinality and role correctness |
| Concept discovery | Precision/recall/F1 against independently reviewed canonical concepts |
| Mapping correctness | Source/attribute mapping accuracy, scope, identity and temporal validity |
| Business definition grounding | Reviewer-rated semantic correctness; evidence supports each material claim |
| Analytical equivalence | Correct outputs across multiple dimensions, time grains, filters and data perturbations |
| Competency coverage | Share of questions supported by valid semantics; measure correctness separately from coverage |
| Ambiguity handling | Correctly distinguish roles, conflicting definitions and unknowns |
| Provenance | Share of material claims with traceable, relevant, authorized evidence |
| Operational quality | Token use, cost, time, source query load, review burden and regeneration stability |
| Downstream benefit | Same Data Agent and model settings; compare answer accuracy with baseline and candidate semantics |

Where a metric cannot be evaluated, record it as inconclusive instead of counting it as a pass. Report denominators, sample sizes, cost and data access conditions. Use per-domain breakdowns in addition to aggregate results. Do not collapse all dimensions into an arbitrary weighted score before aligning weights with users and domain owners.

### 14.3 Controlled experiments

**Figure 9. Evaluation design isolating semantic generation quality.**

```mermaid
flowchart TB
    DS["Same fixtures + permissions + source snapshots"] --> B["Current Knecta generation"]
    DS --> V["Knecta V2 candidate generation"]
    DS --> G["Independently curated reference model"]
    B --> MB["Baseline semantic artifact"]
    V --> MV["Candidate semantic artifact"]
    G --> MG["Reference semantic artifact"]
    MB --> E["Common validation harness"]
    MV --> E
    MG --> E
    MB --> QA["Same Data Agent<br/>same model/settings"]
    MV --> QA
    MG --> QA
    H["Held-out business questions + expected results"] --> QA
    E --> RES["Semantic quality, cost and review burden"]
    QA --> RES
```

Use multiple datasets such as AdventureWorks, WideWorldImporters and a representative Oil & Gas fixture covering equipment, work orders and AFE. Independent domain reviewers should define gold concepts, mappings, metrics and expected answers. The workload used to construct or evolve semantics must be disjoint from held-out test questions.

Ablation experiments should isolate contributions:

| Run | Configuration | Research question |
|---|---|---|
| A | Current Knecta | Baseline |
| B | A + evidence catalog and SQL/document extraction | Does additional evidence improve grounded definitions? |
| C | B + canonical concepts and mappings | Does business-first discovery improve concept coverage without duplicates? |
| D | C + typed metric contracts | Are analytical results more correct across grain, time and dimensions? |
| E | D + competency and evolution loop | Do improvements generalize to held-out questions? |
| F | Independently curated reference | How much headroom remains under the same Data Agent? |

Use repeated runs where nondeterminism matters, pair questions by dataset and report uncertainty. For external-system experiments, align available evidence, data snapshots, LLM settings where feasible, compute budgets, tasks and permitted human intervention; where systems do not expose comparable generators, compare component-specific capabilities rather than forcing a misleading leaderboard.

### 14.4 Proposed release gates

These are initial engineering criteria, not achieved results or empirically established thresholds.

- No regressions on approved critical relationship and metric fixtures.
- No unsupported or contradictory high-impact business definition silently published.
- Every published high-impact definition has an authorized owner and traceable source evidence.
- All candidate metric types have tests for explicitly supported grains and dimensions.
- New model exports remain compatible, or clearly identify unsupported constructs.
- A candidate version improves an agreed semantic quality objective without unacceptable degradation in other objectives, cost or review burden.

Numeric target levels should be calibrated only after measuring the existing baseline and confirming the customer's tolerance for false positives versus missed definitions.

---

## 15. Implementation roadmap

### 15.1 Sequencing

The roadmap is dependency-driven rather than calendar-driven. Durations and staffing have not been estimated.

| Wave | Priority | Key deliverables | Exit criterion |
|---|---|---|---|
| 0. Baseline | P0 | Freeze evaluation fixtures, metrics, current artifacts and revision | Reproducible baseline |
| 1. Evidence | P0 | Evidence schema, query audit adapter, document/glossary extraction, trust and access controls | Provenance-bearing candidate claims |
| 2. Business concepts | P0 | Concept and role discovery, mapping proposals, identity proofs and reconciliation | Reviewed canonical multi-source model |
| 3. Analytical contracts | P0 | Typed metrics, grain, additivity, dependencies, time and evaluator | Correctness tests at several grains; compatible publication |
| 4. Coverage and evolution | P1 | Competency question assessment, gap detection, paired candidate tests | Controlled, reviewable incremental semantic improvement |
| 5. Interoperability and reuse | P2 | Domain ontology retrieval, mapping/export improvements, selected standards alignment | Verified round trips and reuse without loss of meaning |

**Figure 10. Dependencies and parallelizable workstreams.**

```mermaid
flowchart LR
    A["W0 · Baseline"] --> B["W1 · Evidence catalog"]
    B --> C["W2 · Canonical concepts"]
    B --> D["W3 · Metric contract design"]
    C --> D2["W3 · Metric mapping + verification"]
    D --> D2
    D2 --> E["W4 · Coverage + evolution"]
    C --> F["W5 · Domain ontology alignment"]
    E --> G["Governed continuous improvement"]
    F --> G
    classDef p0 fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef p1 fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef p2 fill:#f1f5f9,stroke:#64748b,color:#0f172a
    class A,B,C,D,D2 p0
    class E,G p1
    class F p2
```

### 15.2 Suggested first implementation experiment

Start with an existing maintenance dataset and a small, authorized corpus of SQL templates and business policies. Choose several critical questions around open work order backlog, equipment identity and overdue maintenance. Run the existing generation workflow and establish its baseline.

Then implement an evidence adapter and propose structured claims with provenance. Have an independent reviewer validate the claims, use the existing relationship proofs, and evaluate whether the resulting semantic artifacts improve the same Data Agent's held-out answers. This pilot tests the highest-leverage discovery hypothesis without committing to a new architecture prematurely.

### 15.3 Implementation decisions to defer

- Selection of additional ontology/metric runtime dependencies.
- Whether to implement a new graph database, or retain existing storage.
- Whether to import MetricFlow-compatible YAML directly or only adopt its concepts.
- Exact ontology reasoner and industry vocabularies for particular domains.
- Default metric quotas and cost limits at enterprise scale.
- Any Data Agent runtime redesign.

These decisions should follow evidence from the baseline and pilot rather than precede it.

---

## 16. Risks, decisions and limitations

| Risk | Consequence | Mitigation |
|---|---|---|
| Mistaking usage frequency for truth | Old or wrong definitions become official | Independent authoritative evidence and review |
| Over-merging concepts | Incorrect identity and cross-source joins | Explicit role and identity criteria, negative tests, preserve distinct concepts |
| Semantic overproduction | Larger models but lower quality and higher review cost | Workload-driven scope, deduplication, novelty/evidence criteria |
| Metric fan-out and non-additivity | Incorrect analytical results despite valid SQL | Grain-aware contracts, join-plan proofs and multi-grain tests |
| Untrusted evidence and sensitive logs | Privacy or prompt-injection failures | Access-controlled ingestion, redaction, treat retrieved text as data |
| Feedback overfitting | Improved known questions but weaker generalization | Disjoint holdouts, paired tests, version rollback |
| Standards mismatch | Export silently loses analytical meaning | Versioned extensions, compatibility projections, explicit warnings |
| Premature platform replacement | Disruption of working Data Agent and engineering effort | Incremental changes, reuse validators, stable interface |
| Research prototype maturity | Features do not transfer directly to production | Small scoped pilots, measure reliability and integration effort |

**Limitations of this paper:** the repository review was a static study of selected code and documentation, not a full production audit. External papers and repositories differ in purpose, dataset, model, evaluation and maturity. Some papers are preprints or research prototypes; the conclusions do not depend on assuming all proposed features are production-ready. Direct arXiv retrieval for OGDA and AgentOnto was unavailable during the final reference refresh; their indexed records and the prior research assessment support their cited high-level descriptions. No comparative experiments, deployment, source-system access, implementation changes, performance measurement or legal license audit were performed. The Oil & Gas examples, target contracts, diagrams and roadmap are proposed designs, not representations of an actual customer implementation.

---

## 17. Conclusion

Knecta has already addressed many difficult aspects of automatic semantic model construction, particularly deterministic profile-driven relationship verification, constrained metric proposals and controlled human review. The evidence does not justify replacing these mechanisms or redesigning the Data Agent.

The architectural opportunity is to connect **physical truth, business meaning, analytical correctness and governed evidence** within one generation lifecycle. NVIDIA demonstrates automated metadata and workload discovery; QwenPaw suggests a richer enterprise knowledge and contextual definition model; MetricFlow supplies design patterns for formal analytical contracts; EvoOntology demonstrates evaluation-gated adaptation; and ontology-engineering research offers methods for canonical concepts, provenance, retrieval and competency-driven coverage.

The recommended Semantic Intelligence V2 program turns these ideas into a practical sequence: measure the baseline, build the evidence catalog, discover canonical concepts, construct typed metrics, validate systematically, and evolve only through governed changes.

**Success is not a larger semantic model. Success is a smaller number of better-supported definitions, broader coverage of meaningful business questions, fewer semantic errors, and demonstrably better results from Knecta's existing Data Agent.**

---

## 18. References

References are organized by project. The links lead to primary papers, public repositories or official documentation. Knecta source links are pinned to the reviewed repository revision where practical. Web and repository documentation may evolve. Titles, diagrams, comparative ratings and recommendations throughout the paper are GPT-6.2 Sol's synthesis unless explicitly attributed.

### Knecta (primary implementation evidence)

- **[K1]** Marin, Oscar. *Knecta — Semantic Models specification*. [Repository specification][K1].
- **[K2]** Knecta. *Semantic model generation agent graph*. [TypeScript implementation][K2].
- **[K3]** Knecta. *Business-First Ontology specification*. [Repository specification][K3].
- **[K4]** Knecta. *Business ontology deterministic seeding*. [TypeScript implementation][K4].
- **[K5]** Knecta. *Semantic Model Quality research and implementation status*. [Research notes][K5].
- **[K6]** Knecta. *Metric proposal prompt*. [TypeScript implementation][K6].
- **[K7]** Knecta. *Generated semantic model scoring against gold*. [TypeScript implementation][K7].
- **[K8]** Knecta. *Agentic Data Systems research, December 2026*. [Research audit][K8].
- **[K9]** Knecta. *Ontology Landscape, December 2026*. [Research notes][K9].
- **[K10]** Knecta. [Main repository][K10].

### NVIDIA Auto Ontology

- **[N1]** NVIDIA. *Auto Ontology*. [GitHub repository][N1].
- **[N2]** NVIDIA. *Auto Ontology architecture*. [Architecture documentation][N2].
- **[N3]** NVIDIA. *Term families*. [Implementation][N3].
- **[N4]** NVIDIA. *SQL attribute suggester*. [Implementation][N4].

### QwenPaw-Data 2.0

- **[Q1]** Ding, B., Ding, L., et al. (2026). *QwenPaw-Data 2.0: An Agentic Data System for Reliable and Adaptive Enterprise Analytics*. arXiv:2612.20375, v2. [Paper][Q1].
- **[Q2]** QwenPaw-Data / AgentScope. [GitHub repository][Q2].

### MetricFlow

- **[M1]** dbt Labs. *MetricFlow*. [GitHub repository][M1].
- **[M2]** dbt Labs. *Joins — dbt Semantic Layer*. [Official documentation][M2].
- **[M3]** dbt Labs. *Metrics — dbt Developer Hub*. [Official metric documentation collection][M3].
- **[M4]** dbt Labs. *2024 platform release notes*, cumulative metric time granularity and period aggregation. [Official documentation][M4].

### EvoOntology

- **[E1]** Chong, M., Zhang, S., Fan, J., & Du, X. (2026). *EvoOntology: A Self-Evolving Ontology Layer for Data Agents*. arXiv:2609.15779. [Paper][E1].
- **[E2]** RUC Data Lab. *EvoOntology*. [GitHub repository][E2].

### Additional ontology and knowledge research

- **[R1]** Fathallah, N., Nayyeri, M., Yogi, A. A., Thapa, R. B., Tautenhahn, H.-M., Schnurpel, A., & Staab, S. (2025; revised 2026). *Retrieval-Augmented Generation of Ontologies from Relational Databases*. arXiv:2506.01232. [Paper][R1].
- **[A1]** Pan, D., et al. (2026). *AgentOnto: Ontology-Guided LLM Agents for Enterprise Data Analytics*. arXiv:2610.23317. [Paper][A1] · [Indexed record][A2].
- **[O1]** Zhang, B., Tsang, H. T., Gao, Y., et al. (2026). *OGDA: Ontology-Grounded Data Agents for Reliable Analysis over Heterogeneous Data Lakes*. arXiv:2611.12114. [Paper][O1] · [Indexed record][O2].
- **[AS1]** Bai, J., Fan, W., Hu, Q., et al. (2025). *AutoSchemaKG: Autonomous Knowledge Graph Construction through Dynamic Schema Induction from Web-Scale Corpora*. arXiv:2505.23628. [Preprint][AS1] · [ACL 2026 published version][AS3].
- **[AS2]** HKUST Knowledge Computing. *AutoSchemaKG*. [GitHub repository][AS2].
- **[W1]** WrenAI. [GitHub repository][W1].
- **[W2]** WrenAI. [Documentation][W2].
- **[T1]** Ontop. [GitHub repository][T1] · [Official project documentation][T2].

### Standards and evaluation research

- **[S1]** Apache Software Foundation. *Apache Ossie (incubating), formerly Open Semantic Interchange*. [Specification repository][S1] · [Project site][S2].
- **[B1]** Li, J., Wang, Z., Garijo, D., & Poveda-Villalón, M. (2026). *CQ4OE: A benchmark for assessing LLM-assisted ontology generation from competency questions*. arXiv:2609.26029. [Paper][B1] · [Benchmark site][B4].
- **[B2]** Zhang, X., Lai, H., Meng, Q., & Bos, J. (2025). *OntoURL: A Benchmark for Evaluating Large Language Models on Symbolic Ontological Understanding, Reasoning and Learning*. arXiv:2505.11031. [Paper][B2].
- **[B3]** Liao, C., Xu, T., Chen, Z., et al. (2026). *EntSQL: A Benchmark for Grounding Text-to-SQL in Long-Context Enterprise Knowledge*. arXiv:2606.03363. [Paper][B3].

[K1]: https://github.com/marinoscar/Knecta/blob/dffd0b422677d5a5e97de4dc246fd00cec271590/docs/specs/SEMANTIC-MODELS.md
[K2]: https://github.com/marinoscar/Knecta/blob/dffd0b422677d5a5e97de4dc246fd00cec271590/apps/api/src/semantic-models/agent/graph.ts
[K3]: https://github.com/marinoscar/Knecta/blob/dffd0b422677d5a5e97de4dc246fd00cec271590/docs/specs/BUSINESS-FIRST-ONTOLOGY.md
[K4]: https://github.com/marinoscar/Knecta/blob/dffd0b422677d5a5e97de4dc246fd00cec271590/apps/api/src/ontologies/business/business-seed.ts
[K5]: https://github.com/marinoscar/Knecta/blob/dffd0b422677d5a5e97de4dc246fd00cec271590/docs/research/semantic-model-quality.md
[K6]: https://github.com/marinoscar/Knecta/blob/dffd0b422677d5a5e97de4dc246fd00cec271590/apps/api/src/semantic-models/agent/prompts/propose-metrics-prompt.ts
[K7]: https://github.com/marinoscar/Knecta/blob/dffd0b422677d5a5e97de4dc246fd00cec271590/apps/api/src/benchmarks/generated/semantic-model-score.ts
[K8]: https://github.com/marinoscar/Knecta/blob/dffd0b422677d5a5e97de4dc246fd00cec271590/docs/research/agentic-data-systems-2026-12.md
[K9]: https://github.com/marinoscar/Knecta/blob/dffd0b422677d5a5e97de4dc246fd00cec271590/docs/research/ontology-landscape-2026-12.md
[K10]: https://github.com/marinoscar/Knecta
[N1]: https://github.com/NVIDIA/auto-ontology
[N2]: https://github.com/NVIDIA/auto-ontology/blob/08f8d8f941bf2754c07ce3002141c5245244a442/docs/architecture.md
[N3]: https://github.com/NVIDIA/auto-ontology/blob/08f8d8f941bf2754c07ce3002141c5245244a442/auto_ontology/semantic/term_families.py
[N4]: https://github.com/NVIDIA/auto-ontology/blob/08f8d8f941bf2754c07ce3002141c5245244a442/auto_ontology/semantic/sql_attribute_suggester.py
[Q1]: https://arxiv.org/abs/2612.20375v2
[Q2]: https://github.com/agentscope-ai/QwenPaw-Data
[M1]: https://github.com/dbt-labs/metricflow/tree/4dd212bdeac462b70c968410666d0f3ffc815ce8
[M2]: https://docs.getdbt.com/docs/build/join-logic
[M3]: https://docs.getdbt.com/tags/metrics
[M4]: https://docs.getdbt.com/docs/dbt-versions/2024-release-notes
[E1]: https://arxiv.org/abs/2609.15779
[E2]: https://github.com/ruc-datalab/EvoOntology
[R1]: https://arxiv.org/abs/2506.01232
[A1]: https://arxiv.org/abs/2610.23317
[A2]: https://borowiecki.dev/abs/2610.23317
[O1]: https://arxiv.org/abs/2611.12114
[O2]: https://searcharxiv.org/abs/2611.12114
[AS1]: https://arxiv.org/abs/2505.23628
[AS2]: https://github.com/HKUST-KnowComp/AutoSchemaKG
[AS3]: https://aclanthology.org/2026.acl-long.942/
[W1]: https://github.com/Canner/WrenAI
[W2]: https://docs.getwren.ai/
[T1]: https://github.com/ontop/ontop
[T2]: https://ontop-vkg.org/
[S1]: https://github.com/apache/ossie
[S2]: https://ossie.apache.org/
[B1]: https://arxiv.org/abs/2609.26029
[B2]: https://arxiv.org/abs/2505.11031
[B3]: https://arxiv.org/abs/2606.03363
[B4]: https://oeg-upm.github.io/cq4oe-benchmark/

---

## 19. Corrections and addendum (version 1.2)

This section was written by Claude Code (Anthropic) at Oscar Marin's request. Sections 1 to 18 are unchanged. Where this section and an earlier section disagree, this section is the later finding.

### 19.1 Scope and method of this review

The review is dated 2026-12-29. It had three parts:

1. The NVIDIA Auto Ontology [N1], QwenPaw-Data [Q2] and EvoOntology [E2] repositories were cloned and read. So were the QwenPaw-Data technical report shipped in its repository and the EvoOntology paper [E1].
2. A web search looked for independent evidence.
3. Knecta's generation code was read at main revision [`958b45d`][X1].

This was a static review. Nothing was run against a warehouse and no model was called.

### 19.2 Corrections: reference systems

| Section | v1.1 statement | Finding |
|---|---|---|
| §5 NVIDIA Auto Ontology | Mines query history; "the most valuable feature is historical SQL mining" | The repository HEAD equalled the cited commit `08f8d8f`. Apache-2.0. A product-grade stack, not a prototype. Query history is read for the last 24 hours, at most 10,000 rows, on Snowflake and BigQuery (Fabric opt-in). On PostgreSQL it reads `pg_stat_activity`, which is running sessions, not history [N1]. |
| §5 | SQL-derived attributes reflect common usage | The usage score in `auto_ontology/semantic/sql_attribute_suggester.py` returns 0, with a comment calling it a known bug. The architecture document says the expressions are "the first 10 found, not the most used". The model judges the first 10 expressions per term [N4], [N2]. |
| §5 | Verifies candidate matches and uniqueness | SQL attributes (its metrics) are parsed against the catalog and never executed (`server/sql_utils.py`: "The SQL is never executed."). Inferred foreign keys are checked for a matching row and a duplicate-free target. Sampled uniqueness (at least 95% distinct in up to 1,000 rows) only nominates [N1]. |
| §5 | Optionally augments models with notes and classified sensitive fields | Literals in query text are kept; no redaction was found. Certifying an element does not change retrieval, per its own documentation. The repository has no evaluation numbers or ablations. Leaderboard badges in the README were not checked [N1]. |
| §5.2 | Historical SQL mining is the most valuable feature | It holds as an idea. It is not a description of a mature implementation. |
| §6 QwenPaw-Data | Business concept and data links, reviewed learning | Apache-2.0. A real monorepo product. It has the strongest query-log parsers of the three (`packages/qwenpaw-data-context/src/profiling/algo/parser/`): joins, query templates with literals replaced, dimension usage and metric expressions. They are deterministic, with frequency thresholds (a template needs at least 10 occurrences). Review is staged and human, row by row. Approved definitions are never overwritten implicitly. A metric binding is per dataset and time window, with additivity [Q2]. |
| §6 | Parses SQL workloads; separates proposed, verified and approved knowledge | No dry run or data check of a mined join or metric was found. In the open-source code, log reading works against one warehouse's log table or supplied SQL files. The report's results (its Table 2) are end to end, with no ablation of the construction step. Its §6.6 says component attribution needs controlled comparisons that were not yet run [Q2]. The arXiv full text was not read; the repository's copy of the technical report was. |
| §8 EvoOntology | Workload-based construction; verified, evaluation-gated changes | MIT. A research prototype, about 4.8k lines of Python plus agent plugins. Its "workload" is natural-language questions, not SQL query history; the repository has no SQL log parsing. "Verified" means a model-issued probe query that passes declared checks, not a uniqueness or containment proof. Only SQLite has built-in read-only replay. No per-element human review state was found [E2]. |
| §8.3 | Reports improvements across benchmarks and model backbones | Four-backbone means, self-reported on small academic benchmarks (baseline, initial, evolved): DDR-Bench 69.5, 81.8, 89.5; BIRD EX with oracle knowledge 63.6, 68.7, 72.4; InsightBench 53.2, 54.0, 54.2. Ablations: masking mappings −13.4, evidence −8.7, constraints −3.5, relations −2.1; removing the evaluation gate −11.2. The same semantic layer injected whole into the prompt did worse than the baseline on one benchmark (−11.9 for one model). The ontology is tuned to the question distribution it is tested on [E1]. |
| §9.1 RIGOR | Ontology construction from relational databases with retrieval | It uses schema and documentation only, no data values. It was evaluated on 3 small databases (11 to 31 tables) plus one 9-table benchmark: class F1 0.73, relation F1 0.67, attribute F1 0.52 [R1]. |
| §9.4 AutoSchemaKG | Extracts concepts, relations and events | It induces schemas from text corpora, not relational databases. It is weak support for a claim about semantic models [AS1]. |

Across the three main systems: none executes a proposed metric against the warehouse, and none publishes an ablation that isolates query history, documents or profiling.

### 19.3 Corrections: Knecta assessment

Paths are relative to `apps/api/src/semantic-models/agent/` unless given in full.

| Section | v1.1 statement | Finding | Where |
|---|---|---|---|
| §3.2 Primary key proof | Candidate undeclared keys can be checked for uniqueness | Inferred keys are single-column, go to `unique_keys`, and never become `primary_key`. `primary_key` comes only from the catalog. The name heuristic needs a single-column catalog-declared primary key on the target. The exception is a `_code` or `_key` column whose target table has a column named `code` or `key`. An inferred key does not by itself make a target. Without declared keys, discovery rests mostly on one model call that sees dataset and column names (with any code-built candidates and the user's context), not types, descriptions or values. | `describe/describe-output.ts`; `utils/naming-heuristics.ts` (`determineTargetColumn`); `nodes/generate-relationships.ts` |
| §3.2 Deterministic profiling | "Sampled distributions" | The sample is the first rows (`SELECT * … LIMIT 1000` by default), not a random sample. Whether a candidate key is unique is counted over the whole table. | `apps/api/src/discovery/table-profile-sql.ts`; `profile/table-profile.ts` |
| §3.2, §14.1 Benchmarking | "A ready starting point for evaluation" | The only recorded generation baseline uses hand-written stub answers on a fixture of about 12 tables. The [quality notes](./semantic-model-quality.md) state that a recording from a real model was not run, and that the figures say nothing about how a real model performs. | `docs/research/semantic-model-quality.md`; `apps/api/test/benchmark/` |
| Figure 2 | "Inconclusive → retain for human review" | An inconclusive relationship is already in the model as `needs_review`. Within one connection, no filter on check or review status was found in `apps/api/src/ontologies/grounding`, `ontologies/build`, `ontologies/join-paths` or `data-agent/agent`. Between two connections there is a filter: the link is used only if its check passed or a person accepted it. This was a search, not an end-to-end trace. | `relationships/relationship-outcome.ts` (`inModel` is true unless the proof failed); `apps/api/src/ontologies/sources/answer-sources.ts` |
| Figure 2 | "Review and publish → seeding" | There is no publish gate. The business seed runs at ontology creation. | `apps/api/src/ontologies/ontologies.service.ts` |
| §3.4 Metrics | Constrained aggregate with validation | A metric is one SQL aggregate expression (ratios, `CASE` filters, cross-dataset along relationships). Where the dry run can run, it proves the metric executes and returns a non-null row. The metric prompt sees labels, types and short dataset descriptions, but no sample values, so a filter literal is a guess. A `COUNT` over a wrong literal returns 0 and passes. No fan-out check exists. Grain, additivity, time grain, units and currency are not structure. The cap (15 by default) is first come in model order. | `metrics/metric-checks.ts`; `prompts/propose-metrics-prompt.ts`; `nodes/propose-metrics.ts` |
| §3.4 Business context | "Can consume supplied business context" | The context is placed whole at the top of every prompt. The only structured use is context links and exclusions in the cross-source step. Not credited in v1.1: column comments from the catalog are read. Table comments are not returned for Snowflake and data lake connections. | `prompts/`; `nodes/cross-source-relationships.ts`; `apps/api/src/connections/drivers/` |

**Not in v1.1:**

- Field semantics (code meanings, soft delete, effective dating, snapshot or event) exist only as free text.
- Sample values are at most 5 by default, and only for text columns with 50 or fewer distinct values. Integer status codes therefore get none (`profile/table-profile.ts`).
- Describe is one call per table (more for a wide table) and reads no other table's evidence (`prompts/describe-dataset-prompt.ts`).
- The review list is ordered by kind and key, not by risk or use (`apps/api/src/semantic-models/elements/semantic-model-elements.service.ts`).
- Nothing feeds Data Agent usage, data gaps or feedback back into the model.
- The business seed makes one concept per dataset, so the same entity in two sources becomes two concepts (`apps/api/src/ontologies/business/business-seed.ts`). This confirms §3.3.
- Only PostgreSQL, Snowflake, S3 and Azure Blob connections have schema discovery, so only these can be used to generate a semantic model (`apps/api/src/connections/drivers/index.ts`).

Knecta's verification remains ahead of all three reference systems (proved joins with decoys, executed metrics, per-element review state). The corrections are about discovery and meaning, not about the proofs.

### 19.4 Independent evidence on what improves answers

| Finding | Evidence | Source |
|---|---|---|
| Table and column descriptions and table grouping matter most; example queries come second; generic jargon notes did not help | A LinkedIn production system, 133 expert questions (self-reported). 48% correct or close. Without table clusters 9%, without table and column attributes 11%, without example queries 24%, without query-log signals 42%, without domain notes 49% | [X2] |
| Real warehouses defeat raw-schema approaches | BEAVER: 0.0% for a frontier model, 4.2% with gold tables and column mappings. Errors: wrong column mapping 59%, missing implicit assumptions 50%, wrong value mapping 23% | [X3] |
| A knowledge-graph layer helps | Accuracy rose from 16.7% to 54.2% on one insurance schema (authors from a vendor) | [X4] |
| Generated column descriptions are often good, with errors | Best model: 75% rated perfect, 3.9% incorrect. Other models: up to 22% incorrect. Hardest are domain-dependent and ambiguous columns | [X5] |
| Models find foreign keys well only when names carry meaning | F1 0.93 to 1.00 on five databases; 0.28 to 0.67 when names are anonymised | [X6] |
| Join inference breaks on messy schemas | 96% precision and 71% recall on BIRD; 54% and 8% on BEAVER; 100% and 19% on TPC-DS. Primary-key accuracy 29% on TPC-DS. Composite keys not detected | [X7] |
| Cross-source schema matching is uneven | F1 0.36 to 0.80 by dataset | [X8] |
| Fan-out is a common agent error | 18.4% of agent runs on BIRD, about 13% with grain-aware functional dependencies (single-author preprint, abstract only) | [X9] |
| Enterprise documents are still hard | Best system: 15.9% on EntSQL's long-document English set | [B3] |
| People stay in the loop | Every production system found keeps people for table descriptions, metric definitions and verified example queries. No source quantified the effort (hours, or share of elements edited). This is an evidence gap | This review |

The dbt, Snowflake and Databricks documentation could not be opened in this review, so no claim about them is added.

### 19.5 Query history by connection type

Query history is an evidence source Knecta does not read. It is not available everywhere.

**The table below comes from knowledge of the engines' documentation. It was not tested in this review.**

| Connection | Source | Limits |
|---|---|---|
| Snowflake | Account usage query history, up to a year | Needs a grant on the shared `SNOWFLAKE` database. The per-database view covers 7 days |
| Databricks | Query history system table or API | Needs Unity Catalog with system tables enabled. Covers SQL warehouses, not every cluster workload |
| SQL Server | Query Store | On by default only in recent versions and Azure SQL; otherwise an administrator enables it per database |
| PostgreSQL | `pg_stat_statements` | An extension that must be installed. Normalised text with counts, no timestamps |
| MySQL | Performance schema statement digests | Normalised and truncated text, cleared on restart |
| S3 | None | The history lives in whichever engine reads the files |
| Azure Blob | None | The same |

Today Knecta generates semantic models from only four of these types (see §19.3): Databricks, SQL Server and MySQL would need schema discovery first.

The read-only login Knecta uses will usually need an extra grant. Query text can hold sensitive literals. On PostgreSQL, MySQL and SQL Server the history is often application traffic, not analysis.

Two other sources work on more connection types: view definitions (readable from the catalog on the five database types) and SQL files a person uploads (every type).

### 19.6 Revised priority order

This replaces the ordering of §4.3 and §15.1 as a recommendation. It is still an architectural judgement, not a measured result.

1. **Measure.** Record one real-model generation run on the fixture and on the Adventure Works example. Add a messy fixture: no declared keys, role-playing joins, an effective-dated dimension, integer status codes, archive copies.
2. **Fix the pipeline in code.** Proven unique keys as join targets, plus value-overlap candidates. Random sampling. Real values in the metric step, and a check that a filter literal exists. A fan-out check in the metric dry run. Keep an inconclusive relationship out of answers until a person accepts it. Order review by risk and use.
3. **Add evidence that needs no new privilege.** View definitions and uploaded SQL, attached to specific elements with a link to the source.
4. **Read live query history on Snowflake and Databricks first.** Use parsers of the QwenPaw-Data kind (joins, templates, dimension usage, metric expressions). Knecta still proves or dry-runs every mined candidate. Databricks needs schema discovery first.
5. **Add metric grain, additivity and a primary time field,** before a full typed contract.
6. **Feed data gaps, usage and feedback back** as suggested model changes for a person to accept.

Defer until steps 1 to 3 are measured: the evidence catalog as a platform, canonical concept induction across sources, the evolution loop and industry ontology alignment. No reviewed source shows that these pay off before the earlier steps. EvoOntology's own ablation puts grounded mappings and evidence ahead of relations [E1].

### 19.7 Limits of this review

- The reading was static: no generation run, no warehouse, no model call.
- Not read: `apache/ossie-converters`, the NVIDIA evaluation repository, leaderboards and the QwenPaw-Data arXiv full text.
- Some independent sources were read as abstracts only: the fan-out preprint [X9], AgentOnto [A1] and OGDA [O1].
- GitHub star and commit counts are omitted because they are unstable.
- The query-history table was not tested.
- The finding that inconclusive relationships within one connection reach answers is a search result, not a trace.

[X1]: https://github.com/marinoscar/Knecta/tree/958b45d
[X2]: https://arxiv.org/abs/2507.14372
[X3]: https://arxiv.org/abs/2409.02038
[X4]: https://arxiv.org/abs/2311.07509
[X5]: https://arxiv.org/abs/2408.04691
[X6]: https://arxiv.org/abs/2603.07278
[X7]: https://arxiv.org/abs/2603.04176
[X8]: https://arxiv.org/abs/2407.11852
[X9]: https://arxiv.org/abs/2611.29009

---

*End of white paper. Mermaid diagrams render on GitHub and compatible Markdown viewers; their source remains readable in other Markdown editors. The comparison matrix and text charts are portable across Markdown renderers.*
