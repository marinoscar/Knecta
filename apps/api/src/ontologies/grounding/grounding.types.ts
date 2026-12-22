/**
 * Types of the context pack built by `GroundingService` (DA2.6, epic #108
 * sections 6.3 and 6.6).
 *
 * The context pack is the one place the agent's LLM phases get ontology
 * structure from: the datasets relevant to the question (with their YAML),
 * the declared joins that connect them, the metrics and the model context.
 * It is built without any LLM call.
 */
import type {
  JoinResolution,
  JoinResolutionStatus,
  JoinTree,
  TopologyEdge,
} from '../join-paths/join-path-resolver';
import type { OntologyMetric, OntologyModelContext } from '../neo-ontology.service';
import type { FieldValueList, ValueMatch } from '../value-index/value-index.types';
import type { VerifiedExample } from '../verified-queries/verified-query.types';

export type RetrievalNodeType = 'dataset' | 'field' | 'metric';
export type RetrievalSource = 'vector' | 'lexical' | 'both';

/** One retrieved node, after fusion of the vector and lexical rankings. */
export interface RetrievalHit {
  /** Dataset name, `dataset.field` for a field, metric name for a metric. */
  node: string;
  type: RetrievalNodeType;
  /** Reciprocal rank fusion score (higher is better). */
  score: number;
  source: RetrievalSource;
  /** Dataset of a field hit. */
  dataset?: string;
  /** Field name of a field hit. */
  field?: string;
}

export interface ContextPackDataset {
  name: string;
  source: string;
  description: string;
  /** Dataset YAML; trimmed to the relevant fields when `trimmed` is true. */
  yaml: string;
  /** `candidate`: retrieved for the question; `bridge`: needed only to join candidates. */
  role: 'candidate' | 'bridge';
  /** Fields of this dataset that matched the question, best first. */
  matchedFields: string[];
  /** Rolled-up retrieval score (0 when nothing of the dataset matched, e.g. most bridges). */
  score: number;
  /**
   * Why the dataset is in the pack. `concept:<name>`: a matched business
   * concept maps to it (BO.13; Standard packs and Deep research sub-question
   * packs alike). `dependency`: a finding the
   * research sub-question depends on used it (#343; research packs only).
   */
  reasons: Array<'retrieved' | 'metric' | 'lineage' | 'value' | 'verified' | 'dependency' | 'bridge' | ConceptReason>;
  /** True when the YAML was trimmed to fit the schema token budget. */
  trimmed: boolean;
}

/** Reason of a dataset brought into the pack by a matched business concept (BO.13). */
export type ConceptReason = `concept:${string}`;

/** Mapping status of a business concept (BO.6, `mapping-status.ts`). */
export type ContextPackConceptStatus = 'none' | 'partial' | 'conflicting' | 'mapped' | null;

/**
 * A business concept that matched the question (BO.13, #215). It describes
 * meaning only: SQL still uses only the pack's datasets, fields and joins.
 */
export interface ContextPackConcept {
  name: string;
  displayName: string | null;
  /** The business definition, trimmed to fit the token budget. */
  description: string | null;
  /** True when `description` was cut. */
  descriptionTrimmed?: boolean;
  synonyms: string[];
  /** `none`: the business model defines it, but no data is mapped to it yet. */
  status: ContextPackConceptStatus;
  /** Datasets of the semantic model the concept's mapping reads (MAPS_TO). */
  mapsTo: string[];
  /** How it matched: name, display name or synonym (`lexical`), embedding (`vector`), or both. */
  matchedBy: RetrievalSource;
  /** Rules (Ossie `requires`) of the concept; quoted by the information route only. */
  rules?: string[];
}

/** A business relationship that matched the question, as sentences (BO.13). Never a join. */
export interface ContextPackConceptRelationship {
  /** `Owner.name` */
  key: string;
  /** Its verbalizations with concept display names filled in. */
  sentences: string[];
  /** Concepts of its roles, owner first. */
  concepts: string[];
  description?: string | null;
}

/** One connected group of candidates and its join resolution. */
export interface ContextPackJoinGroup {
  datasets: string[];
  resolution: JoinResolution;
}

/**
 * The join tree that connects the candidates (`JoinPathResolverService`).
 *
 * - `ok`: `tree` connects every candidate.
 * - `ambiguous`: `alternatives` are the equally small trees; the LLM chooses.
 * - `not_connected`: some candidates cannot be joined; `disconnected` lists the
 *   pairs and `groups` the connected groups with their own resolution. `tree`
 *   or `alternatives` then describe the group of the best-scored candidate.
 * - `single`: fewer than two candidates, nothing to join.
 */
export interface ContextPackJoins {
  status: JoinResolutionStatus | 'single';
  tree?: JoinTree;
  alternatives?: JoinTree[];
  alternativesTruncated?: boolean;
  disconnected?: Array<[string, string]>;
  groups?: ContextPackJoinGroup[];
}

/** A metric in the pack: the ontology metric plus its expression for the connection's dialect. */
export interface ContextPackMetric extends OntologyMetric {
  /** Expression for the requested dialect (falls back to ANSI_SQL, then the first one). */
  expression: string;
  /** True when the metric itself matched the question (not only included because its datasets are in the pack). */
  matched: boolean;
}

export interface ContextPackTimings {
  /** Embedding the question. */
  embeddingMs: number;
  /** Catalog, vector search, lexical match, fusion and YAML fetch. */
  retrievalMs: number;
  /** Join resolution. */
  resolveMs: number;
  /** YAML fetch alone (part of `retrievalMs`). */
  yamlFetchMs: number;
  totalMs: number;
  /** Value matching and small-field value lookup (DA2.14). */
  valuesMs?: number;
  /** Business concept retrieval (BO.13); absent when off. */
  conceptsMs?: number;
}

export interface ContextPackTrimming {
  applied: boolean;
  budgetTokens: number;
  /** Estimated tokens of all dataset YAML before and after trimming (chars / 4). */
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
  trimmedDatasets: string[];
}

/**
 * `fields`: Field, Metric and Dataset embeddings plus lexical match (graph v2).
 * `datasets`: Dataset embeddings plus lexical match (graph v1 or not embedded
 * yet; rebuild the ontology to get field-level retrieval).
 * `lexical`: no question embedding was available (provider error).
 */
export type RetrievalMode = 'fields' | 'datasets' | 'lexical';

export interface ContextPack {
  ontologyId: string;
  datasets: ContextPackDataset[];
  joins: ContextPackJoins;
  /** Every declared RELATES_TO edge among pack datasets; `fromDataset` is the many side. */
  relationships: TopologyEdge[];
  metrics: ContextPackMetric[];
  /** Model description and ai_context as one text, or null (graph v1 or none). */
  modelContext: string | null;
  /** The OntologyMeta node, or null for a version 1 graph. */
  model: OntologyModelContext | null;
  graphVersion: number;
  /**
   * Phrases of the question that matched stored values of indexed fields of
   * pack datasets (value index, DA2.14), best first. Empty when the index is
   * off. Warehouse data: never logged.
   */
  valueMatches: ValueMatch[];
  /**
   * Every stored value of the small indexed fields (at most 30 values) of the
   * pack datasets (DA2.14). Absent when the index is off or has none.
   */
  fieldValues?: FieldValueList[];
  /**
   * Similar verified question and SQL pairs of this ontology (DA2.15): at most
   * `dataAgent.verifiedQueries.maxExamples`, cosine similarity of at least
   * `dataAgent.verifiedQueries.threshold`, best first.
   */
  verifiedExamples: VerifiedExample[];
  /** User preferences, passed through for the prompts. */
  preferences: GroundingPreference[];
  /**
   * Business concepts that matched the question, best first (BO.13). Present
   * (possibly empty) whenever the ontology has a business layer; absent when
   * it has no concept and no relationship, or when the layer could not be
   * read (see `warnings`).
   */
  concepts?: ContextPackConcept[];
  /** Business relationships that matched the question, as sentences (BO.13). Absent when `concepts` is. */
  conceptRelationships?: ContextPackConceptRelationship[];
  timings: ContextPackTimings;
  /** Top fused hits per node type, best first. */
  retrieval: RetrievalHit[];
  retrievalMode: RetrievalMode;
  trimming: ContextPackTrimming;
  /** Number of datasets in the ontology (0 means the graph is empty). */
  ontologyDatasetCount: number;
  /** Things the agent should surface as caveats (fallbacks, missing embeddings). */
  warnings: string[];
}

export interface GroundingPreference {
  key: string;
  value: string;
  source?: string;
}

/** A previous message of the conversation, as far as grounding reads it. */
export interface GroundingConversationMessage {
  role: string;
  content?: string;
  /** Message metadata; `dataLineage.datasets` of the last assistant answer is used. */
  metadata?: unknown;
}

export interface GroundingOptions {
  /** Database type of the connection, used to pick metric expressions. */
  databaseType?: string;
  /** Overrides `dataAgent.grounding.maxDatasets`. */
  maxDatasets?: number;
  /** Overrides `dataAgent.grounding.schemaTokenBudget`. */
  schemaTokenBudget?: number;
  /** Overrides `dataAgent.verifiedQueries.threshold` (DA2.15). */
  verifiedQueryThreshold?: number;
  /** Overrides `dataAgent.verifiedQueries.maxExamples`; 0 turns verified examples off (DA2.15). */
  maxVerifiedExamples?: number;
  /**
   * Verified query ids left out of `verifiedExamples` for this call only
   * (BM.20 hold-out: a benchmark of an ontology's own verified queries never
   * shows the query under test to its own trial). The stored queries are not
   * changed. Absent or empty: retrieval is exactly as before.
   */
  excludeVerifiedQueryIds?: string[];
}
