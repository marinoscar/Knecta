import { HttpException, HttpStatus, Injectable, Logger, UnprocessableEntityException } from '@nestjs/common';
import neo4j from 'neo4j-driver';
import { throwIfBudgetEnded } from '../../../common/request-budget';
import { totalPagesOf } from '../../../common/utils/paging';
import { runYielding, type Steps } from '../../../common/utils/yield-to-event-loop';
import { NeoGraphService } from '../../../neo-graph/neo-graph.service';
import { RateLimiter } from '../../../oauth/rate-limiter';
import { PrismaService } from '../../../prisma/prisma.service';
import { assertHasSemanticModel } from '../../no-semantic-model';
import { BusinessOntologyReadService, type BusinessLayer } from '../business-ontology-read.service';
import type { SuggestMappingsBody } from '../dto/business.dto';
import { deriveStatus, type MappingStatus } from '../mapping-status';
import { attributesToConnect, canConnect, MappingMatcher, MEANING_MIN, type ConceptSuggestion, type MatchInput, type Similarities } from './mapping-matcher';

export interface MappingSuggestion extends ConceptSuggestion {
  status: MappingStatus | null;
}

export interface MappingSuggestionPage {
  items: MappingSuggestion[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** Requests per user per window (counted over all API processes), as the restores of one element. */
export const MAPPING_SUGGESTION_RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60 * 1000;

/** Time for the stored embeddings; without them names alone decide. */
const GRAPH_TIMEOUT_MS = 5000;
const NEAREST_DATASETS = 5;

export const MAPPING_SIMILARITY_CYPHER = {
  datasets: `
    MATCH (c:Concept {ontologyId: $ontologyId}) WHERE c.name IN $concepts AND c.embedding IS NOT NULL
    MATCH (d:Dataset {ontologyId: $ontologyId}) WHERE d.embedding IS NOT NULL AND size(d.embedding) = size(c.embedding)
    WITH c.name AS concept, d.name AS dataset, vector.similarity.cosine(c.embedding, d.embedding) AS score
    WHERE score >= $min
    WITH concept, dataset, score ORDER BY score DESC, dataset ASC
    WITH concept, collect({ name: dataset, score: score })[0..$nearest] AS hits
    RETURN concept AS key, hits`,
  fields: `
    UNWIND $pairs AS pair
    MATCH (v:Concept {ontologyId: $ontologyId, name: pair.valueType}) WHERE v.embedding IS NOT NULL
    MATCH (f:Field {ontologyId: $ontologyId, datasetName: pair.dataset}) WHERE f.embedding IS NOT NULL AND size(f.embedding) = size(v.embedding)
    WITH v.name AS key, f.datasetName + '.' + f.name AS field, vector.similarity.cosine(v.embedding, f.embedding) AS score
    WHERE score >= $min
    RETURN key, collect({ name: field, score: score }) AS hits`,
};

/**
 * `POST /business/mapping-suggestions` (BF.9, #1236): which table, fields and
 * declared relationships fit the concepts without data.
 *
 * Read-only: it reads the layer through BusinessOntologyReadService and the
 * embeddings a build stored, and writes nothing but its audit event. It calls no
 * model and no warehouse. A person applies what they confirm with `POST
 * /business/mappings/apply`; no MCP tool, Data Agent code or job reaches this
 * service (test/architecture/business-ontology.spec.ts).
 *
 * Logs and audit hold ids and counts only, never a name or a description.
 */
@Injectable()
export class MappingSuggestionService {
  private readonly logger = new Logger(MappingSuggestionService.name);
  readonly limiter = new RateLimiter('business.mapping-suggestions', MAPPING_SUGGESTION_RATE_LIMIT, RATE_WINDOW_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: BusinessOntologyReadService,
    private readonly graph: NeoGraphService,
  ) {}

  /** Counts one request of the user; 429 (`details.retryAfterSeconds`) over the limit. */
  async checkRateLimit(userId: string): Promise<void> {
    const { allowed, retryAfterSeconds } = await this.limiter.hit(userId);
    if (allowed) return;
    throw new HttpException(
      { code: 'TOO_MANY_REQUESTS', message: 'Too many suggestions at once. Wait a moment and try again', details: { retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  async suggest(ontologyId: string, body: SuggestMappingsBody, userId: string): Promise<MappingSuggestionPage> {
    const layer = await this.reader.loadLayer(ontologyId, { withSemanticModel: true });
    assertHasSemanticModel(layer.ontology);
    const { page, pageSize } = body;
    const wanted = this.conceptsOf(layer, body.concepts);
    const names = wanted.slice((page - 1) * pageSize, page * pageSize);
    const input: MatchInput = {
      semanticModel: layer.ontology.semanticModel,
      concepts: layer.document.concepts,
      mappings: layer.mappings,
      names,
      choices: new Map((body.choices ?? []).map((c) => [c.concept, c.dataset])),
    };
    const matcher = new MappingMatcher(input);
    this.checkChoices(input, matcher);
    const suggestions = names.length > 0 ? await this.match(ontologyId, input, matcher) : [];

    const byName = new Map(layer.document.concepts.map((c) => [c.name, c]));
    const items = suggestions.map(({ concept, displayName, ...rest }): MappingSuggestion => ({
      concept,
      displayName,
      status: deriveStatus(byName.get(concept)!, null, null, byName).status,
      ...rest,
    }));
    await this.audit(ontologyId, userId, items);
    return { items, total: wanted.length, page, pageSize, totalPages: totalPagesOf(wanted.length, pageSize) };
  }

  /** The concepts that can have data and have none, in the order of the layer; 422 `CONCEPTS_NOT_FOUND` for a name the layer lacks. */
  private conceptsOf(layer: BusinessLayer, asked: string[] | undefined): string[] {
    const known = new Set(layer.concepts.map((c) => c.name));
    const unknown = (asked ?? []).filter((n) => !known.has(n));
    if (unknown.length > 0) {
      throw new UnprocessableEntityException({
        code: 'CONCEPTS_NOT_FOUND',
        message: 'Some of these concepts are not in this ontology',
        details: { unknown },
      });
    }
    const only = asked && new Set(asked);
    return layer.concepts.filter((c) => c.mapping === null && canConnect(c.document) && (!only || only.has(c.name))).map((c) => c.name);
  }

  private checkChoices(input: MatchInput, matcher: MappingMatcher): void {
    const concepts = new Set(input.concepts.map((c) => c.name));
    const all = [...(input.choices ?? [])];
    const unknownConcepts = all.filter(([concept]) => !concepts.has(concept)).map(([concept]) => concept);
    const unknownDatasets = [...new Set(all.map(([, dataset]) => dataset))].filter((d) => !matcher.hasDataset(d));
    if (unknownConcepts.length === 0 && unknownDatasets.length === 0) return;
    throw new UnprocessableEntityException({
      code: 'CHOICES_NOT_FOUND',
      message: 'A choice names a concept that is not in this ontology, or a dataset that is not in its semantic model',
      details: { concepts: unknownConcepts, datasets: unknownDatasets },
    });
  }

  private async match(ontologyId: string, input: MatchInput, matcher: MappingMatcher): Promise<ConceptSuggestion[]> {
    const datasets = await this.similar(ontologyId, MAPPING_SIMILARITY_CYPHER.datasets, { concepts: [...input.names], nearest: neo4j.int(NEAREST_DATASETS) });
    if (!datasets) return runYielding(withinBudget(matcher.match()));
    const first = await runYielding(withinBudget(matcher.match({ datasets })));

    // Fields are compared by meaning only in the table that was found, for the attributes no name found
    const byName = new Map(input.concepts.map((c) => [c.name, c]));
    const pairs = first.flatMap(({ concept, suggestion }) => {
      if (!suggestion) return [];
      const open = new Set(suggestion.attributes.filter((a) => a.field === null).map((a) => a.attribute));
      return attributesToConnect(byName.get(concept)!, byName)
        .filter((r) => open.has(r.name) && byName.has(r.roles![0].concept))
        .map((r) => ({ valueType: r.roles![0].concept, dataset: suggestion.dataset }));
    });
    if (pairs.length === 0) return first;
    const fields = await this.similar(ontologyId, MAPPING_SIMILARITY_CYPHER.fields, { pairs });
    return fields && fields.size > 0 ? runYielding(withinBudget(matcher.match({ datasets, fields }))) : first;
  }

  /** Similarities of stored embeddings, or null when the graph does not answer. Every query is limited to the ontology. */
  private async similar(ontologyId: string, cypher: string, params: object): Promise<Similarities['datasets'] | null> {
    try {
      const result = await this.graph.readTransaction((tx) => tx.run(cypher, { ...params, ontologyId, min: MEANING_MIN }), undefined, {
        timeout: GRAPH_TIMEOUT_MS,
      });
      const out = new Map<string, Map<string, number>>();
      for (const record of result.records) {
        const hits = record.get('hits') as Array<{ name: string; score: number }>;
        out.set(record.get('key') as string, new Map(hits.map((h) => [h.name.toLowerCase(), h.score])));
      }
      return out;
    } catch (error) {
      this.logger.warn(`Mapping suggestions of ontology ${ontologyId} use names only: ${error instanceof Error ? error.name : typeof error}`);
      return null;
    }
  }

  private async audit(ontologyId: string, userId: string, items: MappingSuggestion[]): Promise<void> {
    const count = (strength: string) => items.filter((i) => (i.suggestion?.strength ?? 'none') === strength).length;
    try {
      await this.prisma.auditEvent.create({
        data: {
          actorUserId: userId,
          action: 'ontology.business_mappings_suggested',
          targetType: 'ontology',
          targetId: ontologyId,
          meta: { ontologyId, concepts: items.length, strong: count('strong'), check: count('check'), none: count('none') },
        },
      });
    } catch (error) {
      this.logger.error(`Audit of mapping suggestions for ontology ${ontologyId} failed: ${error instanceof Error ? error.name : typeof error}`);
    }
  }
}

/** The same steps, ended by the 504 of the request once its time is over. */
function* withinBudget<T>(steps: Steps<T>): Steps<T> {
  for (;;) {
    throwIfBudgetEnded();
    const step = steps.next();
    if (step.done) return step.value;
    yield;
  }
}
