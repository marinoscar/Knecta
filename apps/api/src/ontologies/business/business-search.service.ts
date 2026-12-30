import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import neo4j, { type ManagedTransaction } from 'neo4j-driver';
import { itemNotFound } from '../../access/access-items';
import { assertAiBudget, startAiUsage, withAiUsageDefault, type AiUsageContext } from '../../ai-usage/ai-usage-context';
import { TokenBudgetExceededException } from '../../ai-usage/token-budget.exception';
import { PrismaService } from '../../prisma/prisma.service';
import { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { EmbeddingService } from '../../embedding/embedding.service';
import { RateLimiter } from '../../oauth/rate-limiter';
import {
  BusinessProjectionService,
  CONCEPT_EMBEDDING_INDEX,
  CONCEPT_RELATIONSHIP_EMBEDDING_INDEX,
} from './business-projection.service';
import { readValueTypeOwners } from './business-concept-reads';
import { relationshipEmbeddingText } from './business-projection-plan';
import { knectaAnnotations } from './business-validator';
import type { RelationshipDocument } from './business.types';
import type { BusinessConceptKind, BusinessSearchQuery, BusinessSearchType } from './dto/business-search.dto';
import {
  candidateId,
  BusinessSearchRanker,
  type BusinessSearchCandidate,
  type BusinessSearchMode,
  type BusinessSearchResult,
  type VectorHit,
} from './business-search-ranking';

const searchUsage = (ontologyId: string, userId: string | null): AiUsageContext => ({
  userId,
  feature: 'business_search',
  sourceType: 'ontology',
  sourceId: ontologyId,
});

export interface BusinessSearchResponse {
  results: BusinessSearchResult[];
  tookMs: number;
  mode: BusinessSearchMode;
}

/** The embedding of a query text, or why there is none (the search then matches by words). */
export interface QueryEmbedding {
  vector: number[] | null;
  degraded: string | null;
}

/** Searches per user per window, counted over all API processes. */
export const BUSINESS_SEARCH_RATE_LIMIT = 60;
export const BUSINESS_SEARCH_RATE_WINDOW_MS = 60 * 1000;

/**
 * Vector hits below this Neo4j cosine score ((1 + cos) / 2, so cos 0.2) are
 * dropped: without a floor every query would return the nearest nodes,
 * however unrelated.
 */
export const MIN_VECTOR_SCORE = 0.6;

const SNIPPET_CHARS = 200;
const TITLE_CHARS = 120;

/** Rows read at a time from Postgres: the layer is never held whole. */
export const SEARCH_PAGE_SIZE = 2000;

/** Nodes asked from a vector index before the ontology filter. */
export const ANN_CANDIDATES = 500;

/**
 * Concepts and relationships are searched through their vector indexes
 * (concept_embedding, concept_relationship_embedding; approximate, about
 * 60 ms for 3,000 nodes) and filtered to the ontology. The indexes are
 * shared by every ontology, so when the index answer is full, still above the
 * score floor and holds fewer than topK nodes of this ontology (crowded out
 * by others), or the index is missing, the search falls back to an exact,
 * ontology-scoped cosine scan (the pattern of NeoVectorService.searchScoped).
 * Metrics (few per ontology, no index) are always scanned exactly.
 * `$conceptKind` limits concepts to entities or value types inside the query,
 * so the other kind cannot use up topK (#851).
 * Labels, index names, key properties and filters are fixed strings, never input.
 */
const indexedCypher = (index: string, keyProp: string, filter = '') => `
    CALL db.index.vector.queryNodes('${index}', $candidates, $embedding) YIELD node, score
    WITH count(*) AS raw, min(score) AS lowest,
         collect(CASE WHEN node.ontologyId = $ontologyId AND score >= $minScore${filter} THEN {key: node.${keyProp}, score: score} END) AS hits
    RETURN raw, lowest, hits[0..$topK] AS hits`;

const CONCEPT_KIND_FILTER = (node: string) => ` AND ($conceptKind IS NULL OR ${node}.type = $conceptKind)`;

const exactCypher = (label: string, keyProp: string, filter = '') => `
    MATCH (n:${label} {ontologyId: $ontologyId})
    WHERE n.embedding IS NOT NULL AND size(n.embedding) = size($embedding)${filter}
    WITH n, vector.similarity.cosine(n.embedding, $embedding) AS score
    WHERE score >= $minScore
    RETURN n.${keyProp} AS key, score
    ORDER BY score DESC, key ASC
    LIMIT $topK`;

export const SEARCH_CYPHER = {
  conceptsIndexed: indexedCypher(CONCEPT_EMBEDDING_INDEX, 'name', CONCEPT_KIND_FILTER('node')),
  relationshipsIndexed: indexedCypher(CONCEPT_RELATIONSHIP_EMBEDDING_INDEX, 'key'),
  conceptsExact: exactCypher('Concept', 'name', CONCEPT_KIND_FILTER('n')),
  relationshipsExact: exactCypher('ConceptRelationship', 'key'),
  metricVectors: exactCypher('Metric', 'name'),
  metrics: `
    MATCH (m:Metric {ontologyId: $ontologyId})
    OPTIONAL MATCH (m)-[:USES]->(:Dataset {ontologyId: $ontologyId})<-[:MAPS_TO]-(c:Concept {ontologyId: $ontologyId})
    WITH m, c.name AS concept
    ORDER BY concept
    RETURN m.name AS name, m.description AS description, m.synonyms AS synonyms, collect(concept) AS concepts
    ORDER BY name`,
} as const;

interface GraphRead {
  vector: VectorHit[];
  metrics: Array<{
    name: string;
    description: string | null;
    synonyms: string[];
    concepts: string[];
  }>;
}

function truncate(text: string | null | undefined, max: number): string | null {
  if (!text) return null;
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return null;
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

function humanize(s: string): string {
  return s.replace(/_+/g, ' ').trim();
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Search by meaning over the business layer (epic #202, BO.8): concepts,
 * relationship sentences, KPIs (Metric nodes) and rules (`requires`).
 *
 * Hybrid: one embedding call for the query, exact cosine against the
 * ontology's Concept, ConceptRelationship and Metric embeddings, plus lexical
 * matching with the grounding tokeniser; fused with reciprocal rank fusion.
 * No chat-model call. Without an embedding provider, or when the embedding or
 * the graph read fails, it answers from lexical matching with mode 'lexical'.
 *
 * Privacy: the query text is never logged or audited; logs hold the
 * ontology id, the query length, counts, the mode and timings.
 */
@Injectable()
export class BusinessSearchService {
  private readonly logger = new Logger(BusinessSearchService.name);
  readonly limiter = new RateLimiter('business.search', BUSINESS_SEARCH_RATE_LIMIT,
    BUSINESS_SEARCH_RATE_WINDOW_MS
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly neoGraph: NeoGraphService,
    private readonly embeddingService: EmbeddingService,
    private readonly projection: BusinessProjectionService
  ) {}

  /** Counts one search for the user; throws 429 (details.retryAfterSeconds) over the limit. */
  async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (!hit.allowed) {
      throw new HttpException(
        {
          message: 'Too many searches; try again later',
          details: { retryAfterSeconds: hit.retryAfterSeconds },
        },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
  }

  /**
   * The embedding of a query text: one provider call. Never throws; a caller
   * that searches the same text more than once passes the result to `search`.
   */
  async embedQuery(ontologyId: string, q: string): Promise<QueryEmbedding> {
    return withAiUsageDefault(searchUsage(ontologyId, null), () => this.embed(ontologyId, q));
  }

  private async embed(ontologyId: string, q: string): Promise<QueryEmbedding> {
    if (this.embeddingService.getEnabledProviders().length === 0) return { vector: null, degraded: 'no_embedding_provider' };
    try {
      const vector = await this.embeddingService.getProvider().generateEmbedding(q);
      if (!Array.isArray(vector) || vector.length === 0) return { vector: null, degraded: 'empty_embedding' };
      return { vector, degraded: null };
    } catch (error) {
      // The error message is not logged: a provider may echo its input.
      this.logger.warn(
        `Business search embedding failed for ontology ${ontologyId} (${errorName(error)}); using lexical matching`
      );
      return { vector: null, degraded: 'embedding_failed' };
    }
  }

  /**
   * `search` for a person's request: its embedding call is theirs (#990). At
   * their daily cap (#991) the search makes no call and answers from lexical
   * matching, as without an embedding provider: it is never refused.
   */
  async searchFor(userId: string, ontologyId: string, query: BusinessSearchQuery): Promise<BusinessSearchResponse> {
    const usage = searchUsage(ontologyId, userId);
    const overBudget = await assertAiBudget(usage).then(
      () => undefined,
      (error): QueryEmbedding => {
        if (error instanceof TokenBudgetExceededException) return { vector: null, degraded: 'budget_exceeded' };
        throw error;
      },
    );
    return startAiUsage({ ...usage, countOnly: true }, () => this.search(ontologyId, query, overBudget));
  }

  /** `queryEmbedding`: the embedding of `query.q` from `embedQuery`; without it the search makes its own call. */
  async search(
    ontologyId: string,
    query: BusinessSearchQuery,
    queryEmbedding?: QueryEmbedding
  ): Promise<BusinessSearchResponse> {
    const started = performance.now();
    const types = new Set<BusinessSearchType>(query.types);
    const q = query.q;

    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: { id: true },
    });
    if (!ontology) throw itemNotFound('ontology', ontologyId);

    const model = await this.prisma.ontologyBusinessModel.findUnique({
      where: { ontologyId },
      select: { requires: true, projectionStale: true },
    });

    // One embedding call for the query, only when a type is searched by meaning.
    const embedStart = performance.now();
    const meaningTypes = types.has('concept') || types.has('relationship') || types.has('kpi');
    let embedding: number[] | null = null;
    let degraded: string | null = meaningTypes ? null : 'no_meaning_types';
    if (meaningTypes) {
      ({ vector: embedding, degraded } = queryEmbedding ?? (await this.embedQuery(ontologyId, q)));
    }
    const embedMs = Math.round(performance.now() - embedStart);

    // The graph: vector hits and the KPI candidates.
    const graphStart = performance.now();
    let graph: GraphRead = { vector: [], metrics: [] };
    if (embedding || types.has('kpi')) {
      try {
        if (model?.projectionStale) await this.projection.retryIfStale(ontologyId, true);
        graph = await this.readGraph(ontologyId, types, embedding, query.limit, query.conceptKind);
      } catch (error) {
        if (embedding) degraded = 'graph_read_failed';
        embedding = null;
        this.logger.warn(
          `Business search graph read failed for ontology ${ontologyId} (${errorName(error)}); using lexical matching`
        );
      }
    }
    const graphMs = Math.round(performance.now() - graphStart);

    const ranker = new BusinessSearchRanker(q, embedding ? graph.vector : [], query.limit);
    await this.addCandidates(ranker, ontologyId, types, model?.requires ?? [], graph.metrics, query.conceptKind);
    const results = await this.withOwners(ontologyId, ranker.results());
    const mode: BusinessSearchMode = embedding ? 'hybrid' : 'lexical';
    const tookMs = Math.round(performance.now() - started);

    this.logger.log(
      `Business search ontology=${ontologyId} qLength=${q.length} types=${[...types].join(',')}${query.conceptKind ? ` conceptKind=${query.conceptKind}` : ''} mode=${mode}` +
        `${degraded ? ` reason=${degraded}` : ''} candidates=${ranker.count} vectorHits=${graph.vector.length}` +
        ` results=${results.length} embedMs=${embedMs} graphMs=${graphMs} tookMs=${tookMs}`
    );
    return { results, tookMs, mode };
  }

  /** Value type results with the entity concept whose attribute each is (#851); no read when there is none. */
  private async withOwners(ontologyId: string, results: BusinessSearchResult[]): Promise<BusinessSearchResult[]> {
    const names = results.filter((r) => r.conceptKind === 'value').map((r) => r.key);
    if (names.length === 0) return results;
    const owners = await readValueTypeOwners(this.prisma, ontologyId, names);
    return results.map((r) => (r.conceptKind === 'value' ? { ...r, ownerConcept: owners.get(r.key) ?? null } : r));
  }

  /**
   * Gives the ranker every candidate of the requested types, one page of rows
   * at a time: concepts first, because sentences and titles use their display
   * names, then relationships. Only the names stay in memory.
   */
  private async addCandidates(
    ranker: BusinessSearchRanker,
    ontologyId: string,
    types: ReadonlySet<BusinessSearchType>,
    modelRequires: string[],
    metrics: GraphRead['metrics'],
    conceptKind: BusinessConceptKind | undefined,
  ): Promise<void> {
    // Concepts are read for every type: a KPI's concept is kept only when it exists in Postgres.
    const owners = new Map<string, ConceptNames>();
    const displayNames = new Map<string, string>();
    const texts = types.has('concept') || types.has('rule');
    for await (const page of this.conceptPages(ontologyId, texts)) {
      for (const c of page) {
        owners.set(c.id, { name: c.name, title: c.displayName ?? c.name });
        displayNames.set(c.name, c.displayName ?? c.name);
        for (const candidate of conceptCandidates(types, c, conceptKind)) ranker.add(candidate);
      }
    }
    if (types.has('relationship') || types.has('rule')) {
      for await (const page of this.relationshipPages(ontologyId)) {
        for (const rel of page) {
          const owner = owners.get(rel.conceptId);
          // Its concept was added after the concepts were read.
          if (!owner) continue;
          for (const candidate of relationshipCandidates(types, owner, rel, displayNames)) ranker.add(candidate);
        }
      }
    }
    if (types.has('rule')) {
      modelRequires.forEach((rule, i) => ranker.add(ruleCandidate(`#${i + 1}`, rule, null, 'Ontology rule')));
    }
    if (types.has('kpi')) for (const m of metrics) ranker.add(metricCandidate(m, displayNames));
  }

  /**
   * The concepts of the ontology by id, in flat queries: a nested read of the
   * relationships of more than 32,767 concepts fails in the database client.
   */
  private conceptPages(ontologyId: string, texts: boolean): AsyncGenerator<ConceptRow[]> {
    return pagesById((page) =>
      this.prisma.ontologyConcept.findMany({
        where: { ontologyId, ...page.where },
        select: {
          id: true,
          name: true,
          type: true,
          displayName: true,
          ...(texts ? { domain: true, description: true, synonyms: true, requires: true } : {}),
        },
        orderBy: { id: 'asc' },
        take: page.take,
      }) as unknown as Promise<ConceptRow[]>,
    );
  }

  private relationshipPages(ontologyId: string): AsyncGenerator<RelationshipRow[]> {
    return pagesById((page) =>
      this.prisma.ontologyConceptRelationship.findMany({
        where: { ontologyId, ...page.where },
        select: {
          id: true,
          conceptId: true,
          name: true,
          description: true,
          verbalizes: true,
          requires: true,
          annotations: true,
        },
        orderBy: { id: 'asc' },
        take: page.take,
      }),
    );
  }

  /**
   * The graph reads, in parallel (one read transaction each): vector hits of
   * each requested type and the KPI candidates.
   */
  private async readGraph(
    ontologyId: string,
    types: Set<BusinessSearchType>,
    embedding: number[] | null,
    limit: number,
    conceptKind: BusinessConceptKind | undefined,
  ): Promise<GraphRead> {
    const topK = Math.max(limit * 2, 20);
    const params = { ontologyId, embedding, minScore: MIN_VECTOR_SCORE, topK: neo4j.int(topK), conceptKind: conceptKind ?? null };
    const toHits = (type: BusinessSearchType, rows: Array<{ key: unknown; score: unknown }>): VectorHit[] =>
      rows
        .filter((r) => typeof r.key === 'string')
        .map((r) => ({ id: candidateId(type, r.key as string), score: Number(r.score) }));

    const exact = (cypher: string, type: BusinessSearchType) =>
      this.neoGraph.readTransaction(async (tx: ManagedTransaction) => {
        const res = await tx.run(cypher, params);
        return toHits(type, res.records.map((r) => ({ key: r.get('key'), score: r.get('score') })));
      });

    const indexed = async (indexedQuery: string, exactQuery: string, type: BusinessSearchType): Promise<VectorHit[]> => {
      let answer: { raw: number; lowest: number | null; hits: Array<{ key: unknown; score: unknown }> } | null = null;
      try {
        answer = await this.neoGraph.readTransaction(async (tx: ManagedTransaction) => {
          const res = await tx.run(indexedQuery, { ...params, candidates: neo4j.int(ANN_CANDIDATES) });
          const rec = res.records[0];
          if (!rec) return { raw: 0, lowest: null, hits: [] };
          const lowest = rec.get('lowest');
          return {
            raw: Number(rec.get('raw')),
            lowest: lowest === null || lowest === undefined ? null : Number(lowest),
            hits: (rec.get('hits') as Array<{ key: unknown; score: unknown }> | null) ?? [],
          };
        });
      } catch (error) {
        // A missing index (no embedding written yet) or a dimension mismatch.
        this.logger.debug(`Vector index query failed for ontology ${ontologyId} (${errorName(error)}); scanning exactly`);
      }
      if (answer) {
        const crowded =
          answer.hits.length < topK && answer.raw >= ANN_CANDIDATES && (answer.lowest ?? 0) >= MIN_VECTOR_SCORE;
        if (!crowded) return toHits(type, answer.hits);
      }
      return exact(exactQuery, type);
    };

    const work: Array<Promise<VectorHit[]>> = [];
    if (embedding) {
      if (types.has('concept')) work.push(indexed(SEARCH_CYPHER.conceptsIndexed, SEARCH_CYPHER.conceptsExact, 'concept'));
      if (types.has('relationship')) {
        work.push(indexed(SEARCH_CYPHER.relationshipsIndexed, SEARCH_CYPHER.relationshipsExact, 'relationship'));
      }
      if (types.has('kpi')) work.push(exact(SEARCH_CYPHER.metricVectors, 'kpi'));
    }
    const metricsRead: Promise<GraphRead['metrics']> = types.has('kpi')
      ? this.neoGraph.readTransaction(async (tx: ManagedTransaction) => {
          const res = await tx.run(SEARCH_CYPHER.metrics, { ontologyId });
          return res.records.map((r) => ({
            name: r.get('name') as string,
            description: (r.get('description') as string | null) ?? null,
            synonyms: ((r.get('synonyms') as unknown[] | null) ?? []).filter((x): x is string => typeof x === 'string'),
            concepts: ((r.get('concepts') as unknown[] | null) ?? []).filter((x): x is string => typeof x === 'string'),
          }));
        })
      : Promise.resolve([]);

    const [vectorLists, metrics] = await Promise.all([Promise.all(work), metricsRead]);
    return { vector: vectorLists.flat(), metrics };
  }
}

/** A concept row the search reads. */
export interface ConceptRow {
  id: string;
  name: string;
  type: 'entity' | 'value';
  displayName: string | null;
  // Absent when neither concepts nor rules are searched.
  domain?: string | null;
  description?: string | null;
  synonyms?: string[];
  requires?: string[];
}

/** A relationship row the search reads. */
export interface RelationshipRow {
  id: string;
  conceptId: string;
  name: string;
  description: string | null;
  verbalizes: string[];
  requires: string[];
  annotations: Prisma.JsonValue;
}

interface ConceptNames {
  name: string;
  title: string;
}

/** Pages of rows in id order, each read after the last id of the one before. */
async function* pagesById<T extends { id: string }>(
  read: (page: { where: { id?: { gt: string } }; take: number }) => Promise<T[]>,
): AsyncGenerator<T[]> {
  let last: string | undefined;
  for (;;) {
    const rows = await read({ where: last === undefined ? {} : { id: { gt: last } }, take: SEARCH_PAGE_SIZE });
    if (rows.length > 0) yield rows;
    if (rows.length < SEARCH_PAGE_SIZE) return;
    last = rows[rows.length - 1].id;
  }
}

/** The candidates of one concept: itself (unless only the other kind is asked for) and its rules. */
function conceptCandidates(
  types: ReadonlySet<BusinessSearchType>,
  c: ConceptRow,
  conceptKind: BusinessConceptKind | undefined,
): BusinessSearchCandidate[] {
  const out: BusinessSearchCandidate[] = [];
  const title = c.displayName ?? c.name;
  if (types.has('concept') && (!conceptKind || c.type === conceptKind)) {
    out.push({
      type: 'concept',
      key: c.name,
      title,
      subtitle: [c.type === 'value' ? 'Value type' : 'Entity', c.domain].filter(Boolean).join(' · '),
      snippet: truncate(c.description, SNIPPET_CHARS),
      concept: c.name,
      conceptKind: c.type,
      nameTerms: [c.name, ...(c.displayName ? [c.displayName] : [])],
      synonymTerms: c.synonyms ?? [],
      sentenceTerms: [],
    });
  }
  if (types.has('rule')) {
    (c.requires ?? []).forEach((rule, i) => out.push(ruleCandidate(`${c.name}#${i + 1}`, rule, c.name, `Rule of ${title}`)));
  }
  return out;
}

/** The candidates of one relationship: its sentences and its rules. */
function relationshipCandidates(
  types: ReadonlySet<BusinessSearchType>,
  owner: ConceptNames,
  rel: RelationshipRow,
  displayNames: ReadonlyMap<string, string>,
): BusinessSearchCandidate[] {
  const out: BusinessSearchCandidate[] = [];
  const key = `${owner.name}.${rel.name}`;
  if (types.has('relationship')) {
    const sentences = (rel.verbalizes ?? [])
      .map((v) => relationshipEmbeddingText({ verbalizes: [v] } as RelationshipDocument, displayNames))
      .filter((s) => s.trim().length > 0);
    out.push({
      type: 'relationship',
      key,
      title: truncate(sentences[0], TITLE_CHARS) ?? `${owner.title} ${humanize(rel.name)}`,
      subtitle: `${owner.title} · ${humanize(rel.name)}`,
      snippet: truncate(rel.description, SNIPPET_CHARS) ?? truncate(sentences.slice(1).join('; '), SNIPPET_CHARS),
      // The concept that plays the first role: the owner.
      concept: owner.name,
      nameTerms: [rel.name],
      synonymTerms: knectaAnnotations({ annotations: rel.annotations }).synonyms,
      sentenceTerms: sentences,
    });
  }
  if (types.has('rule')) {
    (rel.requires ?? []).forEach((rule, i) =>
      out.push(ruleCandidate(`${key}#${i + 1}`, rule, owner.name, `Rule of ${owner.title} · ${humanize(rel.name)}`)),
    );
  }
  return out;
}

/** The candidate of one KPI; its concept is the first that exists in Postgres. */
function metricCandidate(m: GraphRead['metrics'][number], known: ReadonlyMap<string, unknown>): BusinessSearchCandidate {
  return {
    type: 'kpi',
    key: m.name,
    title: m.name,
    subtitle: 'KPI',
    snippet: truncate(m.description, SNIPPET_CHARS),
    concept: m.concepts.find((n) => known.has(n)) ?? null,
    nameTerms: [m.name],
    synonymTerms: m.synonyms,
    sentenceTerms: [],
  };
}

function ruleCandidate(
  key: string,
  rule: string,
  owner: string | null,
  subtitle: string
): BusinessSearchCandidate {
  return {
    type: 'rule',
    key,
    title: truncate(rule, TITLE_CHARS) ?? key,
    subtitle,
    snippet: truncate(rule, SNIPPET_CHARS),
    concept: owner,
    nameTerms: [],
    synonymTerms: [],
    sentenceTerms: [rule],
  };
}
