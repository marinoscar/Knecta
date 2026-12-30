import { Injectable, Logger, Optional } from '@nestjs/common';
import { EmbeddingService } from '../../embedding/embedding.service';
import { NeoVectorService, ScopedSearchHit } from '../../neo-graph/neo-vector.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import {
  dataAgentSettingsSchema,
  resolveDataAgentSettings,
} from '../../common/schemas/settings.schema';
import { JoinPathResolverService } from '../join-paths/join-path-resolver.service';
import type { JoinResolution, JoinTree, OntologyTopology } from '../join-paths/join-path-resolver';
import {
  GroundingCatalogDataset,
  NeoOntologyService,
  OntologyMetric,
  OntologyModelContext,
} from '../neo-ontology.service';
import {
  ONTOLOGY_GRAPH_VERSION,
  osiDialectForDatabaseType,
  pickExpression,
} from '../utils/graph-v2.util';
import { FusedHit, reciprocalRankFusion, RRF_K, rollUpToDatasets, selectCandidates } from './fusion';
import { LexicalCandidate, questionTerms, rankLexical } from './lexical';
import { shownFields, trimToBudget } from './trim';
import { buildGroundingDecisions } from './decisions';
import { BusinessTermsReader } from './business-terms.reader';
import {
  BUSINESS_TERMS_BUDGET_SHARE,
  buildBusinessTermsPack,
  businessTermsTokens,
  CONCEPT_VECTOR_TOP_K,
  conceptDatasets,
  matchBusinessTerms,
  MAX_CONCEPT_DATASETS,
  MAX_PACK_CONCEPTS,
  type BusinessTermMatches,
  type BusinessTermsCatalog,
  type BusinessTermsPack,
  type BusinessVectorHits,
} from './business-terms';
import type { AnswerSources } from '../sources/answer-sources';
import { ValueIndexReadService } from '../value-index/value-index-read.service';
import { ValueIndexService } from '../value-index/value-index.service';
import type { FieldTimeRange, FieldValueList, ValueMatch } from '../value-index/value-index.types';
import { VerifiedQueriesService } from '../verified-queries/verified-queries.service';
import { datasetsReferencedBySql } from '../verified-queries/verified-query-match';
import type { VerifiedExample } from '../verified-queries/verified-query.types';
import type {
  ContextPack,
  ContextPackDataset,
  ContextPackJoinGroup,
  ContextPackJoins,
  ContextPackMetric,
  GroundingConversationMessage,
  GroundingOptions,
  GroundingPreference,
  RetrievalHit,
  RetrievalMode,
} from './grounding.types';
import { traceErrorText } from '../../llm/credential-redaction';

/** What a Deep research sub-question adds to the normal retrieval (#343). */
export interface SubQuestionPackInput {
  ontologyId: string;
  /** The sub-question text: embedded once, matched lexically. Never logged. */
  text: string;
  /** Concepts whose mapped datasets the pack must hold (`concept:<name>`), beyond every cap. */
  concepts: string[];
  /**
   * Concepts that only add their definitions to the Business terms block
   * (brief concepts no sub-question names). Their datasets are added like a
   * matched concept's in BO.13 (at most `MAX_CONCEPT_DATASETS`).
   */
  contextConcepts?: string[];
  /** Datasets of the findings the sub-question depends on (`dependency`), kept whatever the budget. */
  carryDatasets: string[];
  /** Grounding overrides (dialect, budget, caps). */
  settings?: GroundingOptions;
  /** The business catalog, when the caller already read it (one read per run). */
  businessCatalog?: BusinessTermsCatalog;
  /** Fields each concept's mapping reads, per dataset; kept when a dataset is trimmed. */
  mappingFields?: ReadonlyMap<string, Array<{ dataset: string; fields: string[] }>>;
}

/** What a second look adds to a pack (`extendContextPack`, #852). */
export interface PackAddition {
  /** The pack grounded on the missing phrases alone. */
  found: ContextPack;
  /** The datasets of it that cover them. */
  datasets: string[];
  /** The metrics of it that cover them. */
  metrics: string[];
}

/** The research part of `assemblePack`: absent for Standard mode. */
interface ResearchPackExtras {
  concepts: string[];
  contextConcepts: string[];
  carryDatasets: string[];
  businessCatalog?: BusinessTermsCatalog;
  mappingFields?: ReadonlyMap<string, Array<{ dataset: string; fields: string[] }>>;
}

/** Nodes asked from each scoped vector search. */
export const VECTOR_TOP_K = { Dataset: 20, Field: 50, Metric: 10 } as const;
/** Lexical hits kept per node type before fusion. */
export const LEXICAL_TOP_K = 50;
/**
 * A metric counts as matched (its datasets join the candidates, beyond the
 * cap) when it matched lexically or is among this many best vector hits.
 */
export const MATCHED_METRIC_VECTOR_RANK = 2;
/** Matched field names reported per dataset. */
export const MAX_MATCHED_FIELDS = 10;
/** Hits per type reported in `retrieval`. */
export const RETRIEVAL_REPORT_LIMIT = { dataset: 15, field: 25, metric: 10 } as const;
/** Datasets an exact value match may add to the candidates, beyond the cap. */
export const MAX_VALUE_DATASETS = 3;
/** Ontology catalogs kept in memory (least recently used evicted). */
export const CATALOG_CACHE_SIZE = 50;

const DEFAULT_GROUNDING = dataAgentSettingsSchema.parse({}).grounding;
const DEFAULT_VERIFIED = dataAgentSettingsSchema.parse({}).verifiedQueries;
const FIELD_KEY_SEP = '\u0000';

interface ResolvedGroundingSettings {
  maxDatasets: number;
  schemaTokenBudget: number;
  verifiedQueryThreshold: number;
  maxVerifiedExamples: number;
}

/** What grounding caches per ontology: names and metrics, no YAML. */
export interface GroundingCatalog {
  datasets: GroundingCatalogDataset[];
  fieldCount: number;
  embeddedFieldCount: number;
  metrics: OntologyMetric[];
  model: OntologyModelContext | null;
}

/**
 * Builds the context pack for a question (DA2.6, epic #108 section 6.6).
 *
 * Retrieval is scoped to the question's ontology: exact cosine similarity over
 * the ontology's Field, Metric and Dataset embeddings (`searchScoped`) fused
 * with a lexical match on names, labels and synonyms. Field and metric hits
 * roll up to datasets; the top datasets (setting
 * `dataAgent.grounding.maxDatasets`), the datasets of matched metrics and of
 * the previous answer's lineage become candidates; the join path resolver adds
 * bridge datasets. No LLM call.
 *
 * Caches each ontology's name catalog, and uses it only while
 * `ontologies.graph_version` is the one read before its load (SRV.1).
 * `invalidate` only frees memory at once on the server that did the work.
 */
@Injectable()
export class GroundingService {
  private readonly logger = new Logger(GroundingService.name);
  /** Insertion order is recency order. */
  private readonly catalogCache = new Map<string, { version: number; catalog: Promise<GroundingCatalog> }>();

  constructor(
    private readonly neoOntologyService: NeoOntologyService,
    private readonly neoVectorService: NeoVectorService,
    private readonly embeddingService: EmbeddingService,
    private readonly joinPathResolver: JoinPathResolverService,
    @Optional() private readonly systemSettingsService?: SystemSettingsService,
    @Optional() private readonly valueIndexService?: ValueIndexService,
    @Optional() private readonly verifiedQueriesService?: VerifiedQueriesService,
    @Optional() private readonly businessTermsReader?: BusinessTermsReader,
    @Optional() private readonly valueIndexReadService?: ValueIndexReadService,
  ) {}

  /** Drop the cached catalog of an ontology (call on delete and rebuild). */
  invalidate(ontologyId: string): void {
    this.catalogCache.delete(ontologyId);
  }

  /** Number of cached catalogs (tests and diagnostics). */
  get cacheSize(): number {
    return this.catalogCache.size;
  }

  /**
   * Build the context pack for `question` in `ontologyId`.
   *
   * @param conversation previous messages, oldest first; the last assistant
   *   message's `metadata.dataLineage.datasets` become candidates
   * @param preferences effective user preferences, passed through to the pack
   * @param options dialect for metric expressions and setting overrides
   */
  async buildContextPack(
    ontologyId: string,
    question: string,
    conversation: GroundingConversationMessage[] = [],
    preferences: GroundingPreference[] = [],
    options: GroundingOptions = {},
  ): Promise<ContextPack> {
    return this.assemblePack(ontologyId, question, conversation, preferences, options, null);
  }

  /**
   * The context pack of one Deep research sub-question (#343, Locate). The
   * normal retrieval for `text` (one embedding call, no chat model), plus the
   * datasets each of `concepts` maps to (`MAPS_TO`, reason `concept:<name>`),
   * beyond the cap of a matched concept's datasets, plus `carryDatasets`
   * (reason `dependency`). Both are added beyond the caps and stay in the pack
   * when the schemas are trimmed. Bridges, value matches, verified examples,
   * trimming and the budget are the Standard code; the Business terms block
   * holds the sub-question's concepts first. Standard `buildContextPack` is
   * not changed by this method.
   */
  async buildContextPackForSubQuestion(input: SubQuestionPackInput): Promise<ContextPack> {
    return this.assemblePack(input.ontologyId, input.text, [], [], input.settings ?? {}, {
      concepts: [...new Set(input.concepts)],
      contextConcepts: [...new Set(input.contextConcepts ?? [])].filter((c) => !input.concepts.includes(c)),
      carryDatasets: [...new Set(input.carryDatasets)],
      businessCatalog: input.businessCatalog,
      mappingFields: input.mappingFields,
    });
  }

  /**
   * `pack` with the datasets a second look found (#852), for a question whose
   * missing concept they hold: they become candidates with the reason
   * `coverage_retry`, the joins are resolved again over all candidates, and
   * bridges, metrics, value matches and the schema budget follow. What the
   * pack held stays. No embedding and no model call.
   */
  async extendContextPack(pack: ContextPack, addition: PackAddition, options: GroundingOptions = {}): Promise<ContextPack> {
    const { ontologyId } = pack;
    const { found } = addition;
    const { sources } = options;
    // One graph version for the catalog, the topology and the joins (SRV.1)
    const version = await this.joinPathResolver.readGraphVersion(ontologyId);
    const [settings, catalog, stored] = await Promise.all([
      this.resolveSettings(options),
      this.getCatalog(ontologyId, version),
      this.joinPathResolver.getTopology(ontologyId, version),
    ]);
    const known = new Set(catalog.datasets.map((d) => d.name));
    const added = new Set(addition.datasets.filter((d) => known.has(d)));

    // ── Joins over the larger set of candidates ──
    const held = new Map(pack.datasets.map((d) => [d.name, d]));
    const foundDatasets = new Map(found.datasets.map((d) => [d.name, d]));
    const candidateNames = [...new Set([...pack.datasets.filter((d) => d.role === 'candidate').map((d) => d.name), ...added])];
    const topology = sources ? sources.markTopology(stored) : stored;
    const { joins, bridges } = await this.resolveJoins(ontologyId, candidateNames, sources, version);
    const packNames = [...new Set([...candidateNames, ...held.keys(), ...bridges])];
    const relationships = relationshipsAmong(topology, new Set(packNames));

    // ── Datasets: read in full again, then trimmed together; a field shown before stays ──
    const details = new Map((await this.neoOntologyService.getDatasetsByNames(ontologyId, packNames)).map((d) => [d.name, d]));
    const untrimmed = packNames.flatMap((name): ContextPackDataset[] => {
      const before = held.get(name);
      const detail = details.get(name);
      if (!detail) return before ? [before] : [];
      const match = added.has(name) ? foundDatasets.get(name) : undefined;
      const reasons = [
        ...(before?.reasons ?? []).filter((r) => r !== 'bridge' || !added.has(name)),
        ...(added.has(name) ? ['coverage_retry' as const] : before ? [] : ['bridge' as const]),
      ];
      return [
        {
          name,
          source: detail.source,
          ...(detail.sourceKind === 'query' ? { sourceKind: detail.sourceKind, sourceTables: detail.sourceTables ?? [] } : {}),
          description: detail.description,
          yaml: detail.yaml,
          role: added.has(name) ? 'candidate' : (before?.role ?? 'bridge'),
          matchedFields: [...new Set([...(before?.matchedFields ?? []), ...(match?.matchedFields ?? [])])].slice(0, MAX_MATCHED_FIELDS),
          score: Math.max(before?.score ?? 0, match?.score ?? 0),
          reasons,
          trimmed: false,
          ...(sources ? { sourceKey: sources.sourceKeyOf(name) } : {}),
        },
      ];
    });
    const concepts = [
      ...(pack.concepts ?? []),
      ...(found.concepts ?? []).filter((c) => c.mapsTo.some((d) => added.has(d)) && !pack.concepts?.some((p) => p.name === c.name)),
    ];
    const conceptRelationships = pack.conceptRelationships ?? [];
    const { yamlByName, trimming } = trimToBudget(
      untrimmed.map((d) => ({
        name: d.name,
        yaml: d.yaml,
        score: d.score,
        role: d.role,
        keepFields: [
          ...d.matchedFields,
          ...(foundDatasets.get(d.name)?.matchedFields ?? []),
          ...joinColumns(relationships, d.name),
          ...(held.get(d.name)?.trimmed ? shownFields(held.get(d.name)!.yaml) : []),
        ],
      })),
      settings.schemaTokenBudget - businessTermsTokens(concepts, conceptRelationships),
    );
    trimming.budgetTokens = settings.schemaTokenBudget;
    const datasets = untrimmed.map((d) => (yamlByName.has(d.name) ? { ...d, yaml: yamlByName.get(d.name)!, trimmed: true } : d));
    const names = new Set(datasets.map((d) => d.name));

    // ── Metrics: those the pack had, those found, and those whose datasets are now all there ──
    const heldMetrics = new Set(pack.metrics.map((m) => m.name));
    const metrics = [
      ...pack.metrics,
      ...catalog.metrics
        .filter((m) => !heldMetrics.has(m.name))
        .filter((m) => addition.metrics.includes(m.name) || (m.datasets.length > 0 && m.datasets.every((d) => names.has(d))))
        .map((m) => packMetric(m, addition.metrics.includes(m.name), options)),
    ];
    const newTo = (dataset: string) => added.has(dataset) && !held.has(dataset);
    const fieldValues = [...(pack.fieldValues ?? []), ...(found.fieldValues ?? []).filter((v) => newTo(v.dataset))];

    // The dates of the datasets found (#854)
    const timeRanges = [...(pack.timeRanges ?? []), ...(found.timeRanges ?? []).filter((r) => newTo(r.dataset))];
    this.logger.log(
      `Context pack for ontology ${ontologyId} extended after a second look: ${added.size} datasets found, ` +
        `${datasets.length} datasets, ${metrics.length} metrics, joins=${joins.status}`,
    );
    return {
      ...pack,
      datasets,
      joins,
      relationships,
      metrics,
      valueMatches: [...pack.valueMatches, ...found.valueMatches.filter((v) => newTo(v.dataset))],
      ...(fieldValues.length > 0 ? { fieldValues } : {}),
      ...(timeRanges.length > 0 ? { timeRanges } : {}),
      ...(sources ? { connections: sources.describe([...names], relationships, metrics) } : {}),
      ...(pack.concepts || concepts.length > 0 ? { concepts, conceptRelationships } : {}),
      retrieval: [
        ...pack.retrieval,
        ...found.retrieval.filter(
          (h) =>
            (h.type === 'metric' ? addition.metrics.includes(h.node) : added.has(h.dataset ?? h.node)) &&
            !pack.retrieval.some((p) => p.node === h.node && p.type === h.type && p.source === h.source),
        ),
      ],
      trimming,
      ...(pack.decisions
        ? {
            decisions: {
              ...pack.decisions,
              datasets: datasets.map(({ name, role, score, reasons, matchedFields }) => ({ name, role, score, reasons, matchedFields })),
              omittedDatasets: pack.decisions.omittedDatasets.filter((d) => !names.has(d.name)),
              ...(pack.decisions.timeRangeCount !== undefined || timeRanges.length > 0 ? { timeRangeCount: timeRanges.length } : {}),
              trimming,
            },
          }
        : {}),
      warnings: [...pack.warnings.filter((w) => w !== 'schemas_trimmed'), ...(trimming.applied ? ['schemas_trimmed'] : [])],
    };
  }

  /**
   * The business catalog of an ontology (concepts with their `MAPS_TO`
   * datasets and relationships), read through `BusinessTermsReader`. Throws
   * when the reader is not wired or the read fails (Deep research Locate
   * cannot run without it).
   */
  async loadBusinessCatalog(ontologyId: string): Promise<BusinessTermsCatalog> {
    if (!this.businessTermsReader) throw new Error('business_terms_unavailable');
    return this.businessTermsReader.loadCatalog(ontologyId);
  }

  /** Fields the named concepts' mappings read, per dataset (empty map without the reader). */
  async loadConceptMappingFields(
    ontologyId: string,
    names: string[],
  ): Promise<Map<string, Array<{ dataset: string; fields: string[] }>>> {
    if (!this.businessTermsReader || names.length === 0) return new Map();
    return this.businessTermsReader.loadMappingFields(ontologyId, names);
  }

  /**
   * The stored date ranges of the time fields of the datasets the named
   * concepts map to (#962; the same ranges as `ContextPack.timeRanges`, #854).
   * Empty when the value index is off or nothing is stored. The ranges are
   * warehouse values: never logged.
   */
  async loadConceptTimeRanges(ontologyId: string, names: string[]): Promise<FieldTimeRange[]> {
    if (!this.valueIndexReadService || names.length === 0 || !(await this.valueIndexEnabled())) return [];
    const mapped = await this.loadConceptMappingFields(ontologyId, names);
    const datasets = [...new Set([...mapped.values()].flatMap((list) => list.map((m) => m.dataset)))];
    if (datasets.length === 0) return [];
    const timeFields = timeFieldsOf(await this.getCatalog(ontologyId), datasets);
    return timeFields.length > 0 ? this.valueIndexReadService.timeRanges(ontologyId, timeFields, true) : [];
  }

  private async assemblePack(
    ontologyId: string,
    question: string,
    conversation: GroundingConversationMessage[],
    preferences: GroundingPreference[],
    options: GroundingOptions,
    research: ResearchPackExtras | null,
  ): Promise<ContextPack> {
    const started = Date.now();
    const warnings: string[] = [];
    const settings = await this.resolveSettings(options);

    // ── Embed the question (a failure leaves lexical matching) ──
    const embeddingStart = Date.now();
    let queryEmbedding: number[] | null = null;
    try {
      queryEmbedding = await this.embeddingService.getProvider().generateEmbedding(question);
    } catch (error) {
      warnings.push('question_embedding_failed');
      this.logger.warn(`Question embedding failed for ontology ${ontologyId}, using lexical match only: ${traceErrorText(error)}`);
    }
    const embeddingMs = Date.now() - embeddingStart;

    // ── Retrieve ──
    const retrievalStart = Date.now();
    // One graph version for the catalog, the topology and the joins (SRV.1)
    const version = await this.joinPathResolver.readGraphVersion(ontologyId);
    const catalog = await this.getCatalog(ontologyId, version);
    const graphVersion = catalog.model?.graphVersion ?? 1;
    const known = new Set(catalog.datasets.map((d) => d.name));

    let mode: RetrievalMode;
    if (!queryEmbedding) {
      mode = 'lexical';
    } else if (graphVersion >= ONTOLOGY_GRAPH_VERSION && catalog.embeddedFieldCount > 0) {
      mode = 'fields';
    } else {
      mode = 'datasets';
      warnings.push('field_embeddings_missing');
      this.logger.warn(
        `Ontology ${ontologyId} has no field embeddings (graph version ${graphVersion}): using dataset-level retrieval. Rebuild the ontology (POST /api/ontologies/${ontologyId}/rebuild) for field-level retrieval.`,
      );
    }

    const vector = await this.vectorSearch(ontologyId, queryEmbedding, mode, catalog, warnings);
    const verifiedExamples = await this.retrieveVerifiedExamples(
      ontologyId,
      queryEmbedding,
      catalog,
      settings,
      warnings,
      options.excludeVerifiedQueryIds,
      options.sources,
    );

    // ── Business concepts (BO.13): always read (#538). A Standard pack of an ontology with no
    // business layer (no concept, no relationship) is built without it: no `concepts` keys,
    // no `conceptsMs`, the budget reported as without the layer, so its prompts carry no block ──
    const retrieved = await this.retrieveBusinessTerms(ontologyId, question, queryEmbedding, warnings, research ?? undefined);
    const business =
      research || !retrieved || retrieved.catalog.concepts.length > 0 || retrieved.catalog.relationships.length > 0
        ? retrieved
        : null;
    // The research sub-question's own concepts: their datasets are required, the others' capped (BO.13)
    const requiredConcepts = new Set(research?.concepts ?? []);

    const q = questionTerms(question);
    const lexDatasets = rankLexical(
      q,
      catalog.datasets.map((d) => ({ key: d.name, terms: [d.name, d.label, ...d.synonyms] })),
    ).slice(0, LEXICAL_TOP_K);
    const lexFields = rankLexical(
      q,
      catalog.datasets.flatMap((d) =>
        d.fields.map<LexicalCandidate>((f) => ({
          key: fieldKey(d.name, f.name),
          terms: [f.name, f.label, ...f.synonyms],
        })),
      ),
    ).slice(0, LEXICAL_TOP_K);
    const lexMetrics = rankLexical(
      q,
      catalog.metrics.map((m) => ({ key: m.name, terms: [m.name, ...m.synonyms] })),
    ).slice(0, LEXICAL_TOP_K);

    const fusedDatasets = reciprocalRankFusion(
      vector.datasets.map((h) => h.name).filter((n) => known.has(n)),
      lexDatasets.map((h) => h.key),
    );
    const fusedFields = reciprocalRankFusion(
      vector.fields.filter((h) => h.datasetName && known.has(h.datasetName)).map((h) => fieldKey(h.datasetName!, h.name)),
      lexFields.map((h) => h.key),
    );
    const metricByName = new Map(catalog.metrics.map((m) => [m.name, m]));
    const fusedMetrics = reciprocalRankFusion(
      vector.metrics.map((h) => h.name).filter((n) => metricByName.has(n)),
      lexMetrics.map((h) => h.key),
    );

    const topVectorMetrics = new Set(vector.metrics.slice(0, MATCHED_METRIC_VECTOR_RANK).map((h) => h.name));
    const matchedMetrics = fusedMetrics.filter((h) => h.source !== 'vector' || topVectorMetrics.has(h.key));

    const rollup = rollUpToDatasets({
      datasets: fusedDatasets,
      fields: fusedFields.map((h) => {
        const [dataset, field] = splitFieldKey(h.key);
        return { ...h, dataset, field };
      }),
      metrics: [
        ...matchedMetrics.map((h) => ({ ...h, datasets: metricByName.get(h.key)?.datasets ?? [] })),
        // A matched concept scores the datasets it maps to, like a matched metric (BO.13)
        ...(business
          ? business.matches.concepts.map((h) => ({
              ...h,
              datasets: business.catalog.concepts.find((c) => c.name === h.key)?.mapsTo.filter((d) => known.has(d)) ?? [],
            }))
          : []),
      ],
    });
    const rollupByName = new Map(rollup.map((r) => [r.name, r]));

    // ── Value index (DA2.14): phrases of the question that name stored values ──
    const valuesStart = Date.now();
    const valueIndexOn = await this.valueIndexEnabled();
    let allValueMatches: ValueMatch[] = [];
    if (valueIndexOn) {
      try {
        allValueMatches = (await this.valueIndexService!.matchQuestion(ontologyId, question, true)).filter((m) =>
          known.has(m.dataset),
        );
      } catch (error) {
        warnings.push('value_match_failed');
        this.logger.warn(`Value matching failed for ontology ${ontologyId}: ${errorText(error)}`);
      }
    }
    let valuesMs = Date.now() - valuesStart;

    // Datasets of the matched concepts, added beyond the cap up to MAX_CONCEPT_DATASETS (BO.13)
    const matchedConceptDatasets = business
      ? conceptDatasets(
          business.matches.concepts.filter((h) => !requiredConcepts.has(h.key)),
          business.catalog,
          known,
        )
      : [];

    const candidates = selectCandidates({
      ranked: rollup,
      maxDatasets: settings.maxDatasets,
      metricDatasets: matchedMetrics.flatMap((h) => metricByName.get(h.key)?.datasets ?? []),
      lineageDatasets: lineageDatasets(conversation),
      valueDatasets: valueMatchDatasets(allValueMatches),
      verifiedDatasets: [...new Set(verifiedExamples.flatMap((e) => e.datasets))],
      ...(business
        ? {
            conceptDatasets: matchedConceptDatasets,
            maxConceptDatasets: MAX_CONCEPT_DATASETS,
          }
        : {}),
      ...(research
        ? {
            requiredDatasets: [
              ...(business
                ? conceptDatasets(
                    business.matches.concepts.filter((h) => requiredConcepts.has(h.key)),
                    business.catalog,
                    known,
                  )
                : []),
              ...research.carryDatasets.map((dataset) => ({ dataset, reasons: ['dependency' as const] })),
            ],
          }
        : {}),
      known,
    });
    const candidateNames = candidates.map((c) => c.name);

    // ── Resolve joins over the candidates ──
    const resolveStart = Date.now();
    const { sources } = options;
    const stored = await this.joinPathResolver.getTopology(ontologyId, version);
    const topology = sources ? sources.markTopology(stored) : stored;
    const { joins, bridges } = await this.resolveJoins(ontologyId, candidateNames, sources, version);
    const resolveMs = Date.now() - resolveStart;

    // ── Fetch YAML of the pack datasets ──
    const packNames = [...candidateNames, ...bridges.filter((b) => !candidateNames.includes(b))];
    const yamlStart = Date.now();
    const details = packNames.length > 0 ? await this.neoOntologyService.getDatasetsByNames(ontologyId, packNames) : [];
    const yamlFetchMs = Date.now() - yamlStart;
    const detailByName = new Map(details.map((d) => [d.name, d]));

    const packSet = new Set(packNames);
    const relationships = relationshipsAmong(topology, packSet);

    // Value matches of pack datasets only, and every value of their small fields
    const valueMatches = allValueMatches.filter((m) => packSet.has(m.dataset));
    let fieldValues: FieldValueList[] = [];
    if (valueIndexOn) {
      const lookupStart = Date.now();
      try {
        fieldValues = await this.valueIndexService!.fieldValueLists(
          ontologyId,
          packNames.filter((n) => detailByName.has(n)),
          undefined,
          true,
        );
      } catch (error) {
        if (!warnings.includes('value_match_failed')) warnings.push('value_match_failed');
        this.logger.warn(`Value lookup failed for ontology ${ontologyId}: ${errorText(error)}`);
      }
      valuesMs += Date.now() - lookupStart;
    }

    // The dates the time fields of the pack datasets cover (#854)
    const timeFields = timeFieldsOf(catalog, packNames.filter((n) => detailByName.has(n)));
    let timeRanges: FieldTimeRange[] | undefined;
    if (valueIndexOn && this.valueIndexReadService && timeFields.length > 0) {
      const rangesStart = Date.now();
      try {
        timeRanges = await this.valueIndexReadService.timeRanges(ontologyId, timeFields, true);
      } catch (error) {
        warnings.push('time_ranges_failed');
        this.logger.warn(`Time range lookup failed for ontology ${ontologyId}: ${errorText(error)}`);
      }
      valuesMs += Date.now() - rangesStart;
    }

    // ── Business terms (BO.13): matched concepts and relationships, inside the budget ──
    let terms: BusinessTermsPack | null = null;
    if (business) {
      const conceptsStart = Date.now();
      terms = await this.businessTermsPack(ontologyId, business, settings.schemaTokenBudget, warnings);
      business.ms += Date.now() - conceptsStart;
      if (terms.trimmed) warnings.push('business_terms_trimmed');
    }

    // ── Assemble datasets, then trim to the budget ──
    const reasonsByName = new Map(candidates.map((c) => [c.name, c.reasons]));
    let datasets: ContextPackDataset[] = packNames
      .filter((name) => detailByName.has(name))
      .map((name) => {
        const detail = detailByName.get(name)!;
        const isCandidate = reasonsByName.has(name);
        return {
          name,
          source: detail.source,
          ...(detail.sourceKind === 'query' ? { sourceKind: detail.sourceKind, sourceTables: detail.sourceTables ?? [] } : {}),
          description: detail.description,
          yaml: detail.yaml,
          role: isCandidate ? 'candidate' : 'bridge',
          matchedFields: (rollupByName.get(name)?.matchedFields ?? []).slice(0, MAX_MATCHED_FIELDS),
          score: round(rollupByName.get(name)?.score ?? 0),
          reasons: isCandidate ? [...reasonsByName.get(name)!] : ['bridge'],
          trimmed: false,
          ...(sources ? { sourceKey: sources.sourceKeyOf(name) } : {}),
        };
      });

    const { yamlByName, trimming } = trimToBudget(
      datasets.map((d) => ({
        name: d.name,
        yaml: d.yaml,
        score: d.score,
        role: d.role,
        keepFields: [
          ...d.matchedFields,
          ...joinColumns(relationships, d.name),
          ...(research ? mappedFieldsOf(research.mappingFields, d.name) : []),
        ],
      })),
      // Business terms take their share of the same budget (BO.13; 0 without a business layer)
      settings.schemaTokenBudget - (terms?.estimatedTokens ?? 0),
    );
    if (terms) trimming.budgetTokens = settings.schemaTokenBudget;
    if (trimming.applied) {
      warnings.push('schemas_trimmed');
      datasets = datasets.map((d) =>
        yamlByName.has(d.name) ? { ...d, yaml: yamlByName.get(d.name)!, trimmed: true } : d,
      );
    }

    // ── Metrics: matched ones, then those whose datasets are all in the pack ──
    const matchedNames = new Set(matchedMetrics.map((h) => h.key));
    const metrics: ContextPackMetric[] = [
      ...matchedMetrics.map((h) => metricByName.get(h.key)!).filter(Boolean),
      ...catalog.metrics.filter(
        (m) => !matchedNames.has(m.name) && m.datasets.length > 0 && m.datasets.every((d) => packSet.has(d)),
      ),
    ].map((m) => packMetric(m, matchedNames.has(m.name), options));

    const retrievalMs = Date.now() - retrievalStart - resolveMs;
    const model = catalog.model && catalog.model.graphVersion >= ONTOLOGY_GRAPH_VERSION ? catalog.model : null;
    const modelContext = model ? [model.description, model.aiContext].filter(Boolean).join('\n\n') || null : null;

    const pack: ContextPack = {
      ontologyId,
      datasets,
      joins,
      relationships,
      metrics,
      modelContext,
      model,
      graphVersion,
      valueMatches,
      ...(fieldValues.length > 0 ? { fieldValues } : {}),
      ...(timeRanges?.length ? { timeRanges } : {}),
      verifiedExamples,
      ...(sources ? { connections: sources.describe(datasets.map((d) => d.name), relationships, metrics) } : {}),
      preferences,
      ...(terms ? { concepts: terms.concepts, conceptRelationships: terms.conceptRelationships } : {}),
      timings: {
        embeddingMs,
        retrievalMs,
        resolveMs,
        yamlFetchMs,
        totalMs: Date.now() - started,
        ...(valueIndexOn ? { valuesMs } : {}),
        ...(business ? { conceptsMs: business.ms } : {}),
      },
      retrieval: retrievalReport(fusedDatasets, fusedFields, fusedMetrics),
      retrievalMode: mode,
      trimming,
      // Why the pack holds what it holds (DIAG2.1): from the values above, for diagnostics only
      decisions: buildGroundingDecisions({
        datasets,
        ranked: rollup,
        known,
        selected: packNames,
        conceptDatasets: matchedConceptDatasets.map((c) => c.dataset),
        concepts: business?.matches.concepts ?? [],
        briefConcepts: business?.briefOnly,
        conceptCatalog: business?.catalog.concepts ?? [],
        packConcepts: (terms?.concepts ?? []).map((c) => c.name),
        timeRangeCount: timeRanges?.length,
        metrics: matchedMetrics,
        caps: {
          maxDatasets: settings.maxDatasets,
          maxConcepts: MAX_PACK_CONCEPTS,
          maxConceptDatasets: MAX_CONCEPT_DATASETS,
        },
        trimming,
      }),
      ontologyDatasetCount: catalog.datasets.length,
      warnings,
    };

    this.logger.log(
      `Context pack for ontology ${ontologyId}: mode=${mode} ${datasets.length} datasets ` +
        `(${datasets.filter((d) => d.role === 'bridge').length} bridge), ${metrics.length} metrics, ` +
        `joins=${joins.status}${trimming.applied ? `, trimmed ${trimming.trimmedDatasets.length}` : ''}` +
        `${valueIndexOn ? `, ${valueMatches.length} value matches, ${fieldValues.length} value lists` : ''}` +
        `, ${verifiedExamples.length} verified examples` +
        `${terms ? `, ${terms.concepts.length} concepts, ${terms.conceptRelationships.length} business relationships` : ''} ` +
        `in ${pack.timings.totalMs} ms`,
    );
    return pack;
  }

  /**
   * The ontology's name catalog, cached (empty catalogs are not kept).
   * `graphVersion` is the one the caller read before; without it, it is read here.
   */
  async getCatalog(ontologyId: string, graphVersion?: number | null): Promise<GroundingCatalog> {
    const version = graphVersion === undefined ? await this.joinPathResolver.readGraphVersion(ontologyId) : graphVersion;
    const cached = this.catalogCache.get(ontologyId);
    if (cached && cached.version === version) {
      this.catalogCache.delete(ontologyId);
      this.catalogCache.set(ontologyId, cached);
      return cached.catalog;
    }
    const pending = this.loadCatalog(ontologyId);
    // Not kept without the ontology, nor over a copy of a newer version
    if (version === null) {
      this.catalogCache.delete(ontologyId);
      return pending;
    }
    if (cached && cached.version > version) return pending;
    this.catalogCache.set(ontologyId, { version, catalog: pending });
    while (this.catalogCache.size > CATALOG_CACHE_SIZE) {
      this.catalogCache.delete(this.catalogCache.keys().next().value as string);
    }
    try {
      const catalog = await pending;
      if (catalog.datasets.length === 0 && this.catalogCache.get(ontologyId)?.catalog === pending) {
        this.catalogCache.delete(ontologyId);
      }
      return catalog;
    } catch (error) {
      if (this.catalogCache.get(ontologyId)?.catalog === pending) this.catalogCache.delete(ontologyId);
      throw error;
    }
  }

  private async loadCatalog(ontologyId: string): Promise<GroundingCatalog> {
    const [names, model] = await Promise.all([
      this.neoOntologyService.getGroundingCatalog(ontologyId),
      this.neoOntologyService.getModelContext(ontologyId),
    ]);
    const metrics =
      model && model.graphVersion >= ONTOLOGY_GRAPH_VERSION
        ? await this.neoOntologyService.listMetrics(ontologyId)
        : [];
    return { ...names, metrics, model };
  }

  private async resolveSettings(options: GroundingOptions): Promise<ResolvedGroundingSettings> {
    let grounding = DEFAULT_GROUNDING;
    let verified = DEFAULT_VERIFIED;
    const needsStored =
      options.maxDatasets === undefined ||
      options.schemaTokenBudget === undefined ||
      options.verifiedQueryThreshold === undefined ||
      options.maxVerifiedExamples === undefined;
    if (this.systemSettingsService && needsStored) {
      try {
        const settings: any = await this.systemSettingsService.getSettings();
        const dataAgent = resolveDataAgentSettings(settings?.dataAgent);
        grounding = dataAgent.grounding;
        verified = dataAgent.verifiedQueries;
      } catch (error) {
        this.logger.warn(`Could not read grounding settings, using defaults: ${errorText(error)}`);
      }
    }
    return {
      maxDatasets: options.maxDatasets ?? grounding.maxDatasets,
      schemaTokenBudget: options.schemaTokenBudget ?? grounding.schemaTokenBudget,
      verifiedQueryThreshold: options.verifiedQueryThreshold ?? verified.threshold,
      maxVerifiedExamples: options.maxVerifiedExamples ?? verified.maxExamples,
    };
  }

  /**
   * Business concepts and relationships that match the question (BO.13):
   * lexical over names, display names, synonyms and sentences, fused with
   * cosine similarity over their embeddings. Read-only Cypher filtered by the
   * ontology. A failure is a warning, never an error: the pack is built
   * without concepts. Never lets a model navigate the business layer.
   */
  private async retrieveBusinessTerms(
    ontologyId: string,
    question: string,
    embedding: number[] | null,
    warnings: string[],
    research?: ResearchPackExtras,
  ): Promise<{
    catalog: BusinessTermsCatalog;
    matches: BusinessTermMatches;
    ms: number;
    /** Research concepts put first although the text did not match them (recorded in the decisions). */
    briefOnly?: Set<string>;
  } | null> {
    if (!this.businessTermsReader && !research?.businessCatalog) {
      warnings.push('business_terms_unavailable');
      return null;
    }
    const started = Date.now();
    let catalog: BusinessTermsCatalog;
    try {
      catalog = research?.businessCatalog ?? (await this.businessTermsReader!.loadCatalog(ontologyId));
    } catch (error) {
      warnings.push('business_terms_failed');
      this.logger.warn(`Business concept retrieval failed for ontology ${ontologyId}: ${errorText(error)}`);
      return null;
    }
    if (catalog.concepts.length === 0 && catalog.relationships.length === 0) {
      return { catalog, matches: { concepts: [], relationships: [] }, ms: Date.now() - started };
    }
    let vector: BusinessVectorHits = { concepts: [], relationships: [] };
    if (embedding && this.businessTermsReader) {
      try {
        vector = await this.businessTermsReader.searchVector(ontologyId, embedding, CONCEPT_VECTOR_TOP_K);
      } catch (error) {
        warnings.push('business_vector_search_failed');
        this.logger.warn(`Business concept vector search failed for ontology ${ontologyId}: ${errorText(error)}`);
      }
    }
    const matches = matchBusinessTerms(question, catalog, vector);
    let briefOnly: Set<string> | undefined;
    if (research) {
      // The sub-question's concepts, then the brief's context concepts, lead the matches whatever the text says
      const forced = [...research.concepts, ...research.contextConcepts].filter((name) =>
        catalog.concepts.some((c) => c.name === name),
      );
      const textHit = new Map(matches.concepts.map((h) => [h.key, h]));
      briefOnly = new Set(forced.filter((name) => !textHit.has(name)));
      const lead: FusedHit[] = forced.map(
        (key) => textHit.get(key) ?? { key, score: 1 / (RRF_K + 1), source: 'lexical' as const },
      );
      matches.concepts = [...lead, ...matches.concepts.filter((h) => !forced.includes(h.key))];
    }
    return { catalog, matches, ms: Date.now() - started, ...(briefOnly ? { briefOnly } : {}) };
  }

  /** The pack's business terms within their share of the schema budget, with the matched concepts' rules. */
  private async businessTermsPack(
    ontologyId: string,
    business: { catalog: BusinessTermsCatalog; matches: BusinessTermMatches },
    schemaTokenBudget: number,
    warnings: string[],
  ): Promise<BusinessTermsPack> {
    let rules = new Map<string, string[]>();
    const names = business.matches.concepts.map((h) => h.key);
    if (names.length > 0 && this.businessTermsReader) {
      try {
        rules = await this.businessTermsReader.loadRules(ontologyId, names);
      } catch (error) {
        warnings.push('business_rules_failed');
        this.logger.warn(`Loading concept rules failed for ontology ${ontologyId}: ${errorText(error)}`);
      }
    }
    return buildBusinessTermsPack(
      business.matches,
      business.catalog,
      Math.floor(schemaTokenBudget * BUSINESS_TERMS_BUDGET_SHARE),
      rules,
    );
  }

  /**
   * Similar verified queries (DA2.15): the question embedding against the
   * ontology's active verified queries, in process. Each example carries the
   * datasets its SQL references, which join the candidate set. A failure is
   * a warning, never an error: the pack is built without examples.
   * `excludeIds` (BM.20 hold-out) leaves those queries out of this call only.
   */
  private async retrieveVerifiedExamples(
    ontologyId: string,
    embedding: number[] | null,
    catalog: GroundingCatalog,
    settings: ResolvedGroundingSettings,
    warnings: string[],
    excludeIds?: string[],
    sources?: AnswerSources,
  ): Promise<VerifiedExample[]> {
    if (!this.verifiedQueriesService || !embedding || settings.maxVerifiedExamples <= 0) return [];
    try {
      const similar = await this.verifiedQueriesService.findSimilar(ontologyId, embedding, {
        threshold: settings.verifiedQueryThreshold,
        limit: settings.maxVerifiedExamples,
        ...(excludeIds?.length ? { excludeIds } : {}),
        onLeftOut: (count) => {
          warnings.push('verified_examples_not_datasets');
          this.logger.warn(`${count} verified examples of ontology ${ontologyId} left out: their SQL reads something else than its datasets`);
        },
      });
      const examples = similar.map((e) => ({ ...e, datasets: datasetsReferencedBySql(e.sql, catalog.datasets) }));
      if (!sources) return examples;
      // Of several connections, an example is shown only with the one it runs on
      const placed = examples.flatMap((e) => {
        const at = sources.forSql(e.sql, e.sourceKey);
        return at.status === 'source' ? [{ ...e, sourceKey: at.source.sourceKey }] : [];
      });
      if (placed.length < examples.length) {
        warnings.push('verified_examples_without_connection');
        this.logger.warn(`${examples.length - placed.length} verified examples of ontology ${ontologyId} left out: their connection cannot be told`);
      }
      return placed;
    } catch (error) {
      warnings.push('verified_queries_failed');
      this.logger.warn(`Verified query retrieval failed for ontology ${ontologyId}: ${errorText(error)}`);
      return [];
    }
  }

  /** Whether value matching runs: the service is wired and the setting is on. */
  private async valueIndexEnabled(): Promise<boolean> {
    if (!this.valueIndexService) return false;
    try {
      return (await this.valueIndexService.getSettings()).enabled;
    } catch {
      return false;
    }
  }

  private async vectorSearch(
    ontologyId: string,
    embedding: number[] | null,
    mode: RetrievalMode,
    catalog: GroundingCatalog,
    warnings: string[],
  ): Promise<{ datasets: ScopedSearchHit[]; fields: ScopedSearchHit[]; metrics: ScopedSearchHit[] }> {
    const empty = { datasets: [], fields: [], metrics: [] };
    if (!embedding || mode === 'lexical') return empty;
    try {
      const [datasets, fields, metrics] = await Promise.all([
        this.neoVectorService.searchScoped(ontologyId, 'Dataset', embedding, VECTOR_TOP_K.Dataset),
        mode === 'fields'
          ? this.neoVectorService.searchScoped(ontologyId, 'Field', embedding, VECTOR_TOP_K.Field)
          : Promise.resolve([]),
        mode === 'fields' && catalog.metrics.length > 0
          ? this.neoVectorService.searchScoped(ontologyId, 'Metric', embedding, VECTOR_TOP_K.Metric)
          : Promise.resolve([]),
      ]);
      return { datasets, fields, metrics };
    } catch (error) {
      warnings.push('vector_search_failed');
      this.logger.warn(`Scoped vector search failed for ontology ${ontologyId}, using lexical match only: ${traceErrorText(error)}`);
      return empty;
    }
  }

  /**
   * Resolve the join tree over the candidates. When some candidates cannot be
   * joined, the connected groups are resolved one by one so bridges are still
   * found; the group of the best candidate gives `tree` / `alternatives`.
   */
  private async resolveJoins(
    ontologyId: string,
    candidates: string[],
    sources?: AnswerSources,
    graphVersion?: number | null,
  ): Promise<{ joins: ContextPackJoins; bridges: string[] }> {
    if (candidates.length < 2) return { joins: { status: 'single' }, bridges: [] };

    const resolve = (names: string[]) =>
      this.joinPathResolver.resolve(ontologyId, names, { ...(sources ? { sources } : {}), graphVersion });
    const resolution = await resolve(candidates);
    if (resolution.status !== 'not_connected') {
      return { joins: fromResolution(resolution), bridges: bridgesOf([resolution]) };
    }

    const groups = connectedGroups(candidates, resolution.disconnected ?? []);
    const resolvedGroups: ContextPackJoinGroup[] = [];
    for (const group of groups) {
      const groupResolution: JoinResolution =
        group.length < 2
          ? { status: 'ok', tree: { datasets: group, bridgeDatasets: [], edges: [] } }
          : await resolve(group);
      resolvedGroups.push({ datasets: group, resolution: groupResolution });
    }
    const primary = resolvedGroups.find((g) => g.datasets.includes(candidates[0]))?.resolution;
    return {
      joins: {
        status: 'not_connected',
        disconnected: resolution.disconnected,
        ...(resolution.blocked ? { blocked: resolution.blocked } : {}),
        groups: resolvedGroups,
        ...(primary?.tree ? { tree: primary.tree } : {}),
        ...(primary?.alternatives ? { alternatives: primary.alternatives } : {}),
        ...(primary?.alternativesTruncated ? { alternativesTruncated: true } : {}),
      },
      bridges: bridgesOf(resolvedGroups.map((g) => g.resolution)),
    };
  }
}

// ─── helpers ────────────────────────────────────────────────────────────────

/** A metric as a pack holds it: with its formula for the connection it runs on. */
function packMetric(m: OntologyMetric, matched: boolean, { databaseType, sources }: GroundingOptions): ContextPackMetric {
  if (!sources) return { ...m, expression: pickExpression(m.expressions, osiDialectForDatabaseType(databaseType)), matched };
  // In the dialect of the metric's own connection: the one formula every prompt then shows
  const at = sources.forDatasets(m.datasets);
  const own = osiDialectForDatabaseType(at.status === 'source' ? at.source.databaseType : undefined);
  const expression = pickExpression(m.expressions, own);
  const crossSource = sources.isCrossSourceMetric(m.name, m.datasets);
  return { ...m, expressions: { ANSI_SQL: expression }, expression, matched, ...(crossSource ? { crossSource: true as const } : {}) };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function fieldKey(dataset: string, field: string): string {
  return `${dataset}${FIELD_KEY_SEP}${field}`;
}

function splitFieldKey(key: string): [string, string] {
  const i = key.indexOf(FIELD_KEY_SEP);
  return [key.slice(0, i), key.slice(i + 1)];
}

/** The time fields of the named datasets, in dataset then field order (#854). */
function timeFieldsOf(catalog: GroundingCatalog, datasets: readonly string[]): Array<{ dataset: string; field: string }> {
  const byName = new Map(catalog.datasets.map((d) => [d.name, d]));
  return datasets.flatMap((dataset) =>
    (byName.get(dataset)?.fields ?? []).filter((f) => f.isTime).map((f) => ({ dataset, field: f.name })),
  );
}

function fromResolution(r: JoinResolution): ContextPackJoins {
  return {
    status: r.status,
    ...(r.tree ? { tree: r.tree } : {}),
    ...(r.alternatives ? { alternatives: r.alternatives } : {}),
    ...(r.alternativesTruncated ? { alternativesTruncated: true } : {}),
    ...(r.disconnected ? { disconnected: r.disconnected } : {}),
    ...(r.blocked ? { blocked: r.blocked } : {}),
  };
}

/** Bridge datasets of every tree and alternative, sorted, de-duplicated. */
function bridgesOf(resolutions: JoinResolution[]): string[] {
  const trees: JoinTree[] = resolutions.flatMap((r) => [...(r.tree ? [r.tree] : []), ...(r.alternatives ?? [])]);
  return [...new Set(trees.flatMap((t) => t.bridgeDatasets))].sort();
}

/**
 * Group candidates that can reach each other: every pair not reported as
 * disconnected is connected. Groups keep candidate order.
 */
export function connectedGroups(candidates: string[], disconnected: Array<[string, string]>): string[][] {
  const blocked = new Set(disconnected.map(([a, b]) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`)));
  const parent = new Map(candidates.map((c) => [c, c]));
  const find = (x: string): string => {
    while (parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const a = candidates[i];
      const b = candidates[j];
      if (blocked.has(a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`)) continue;
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(rb, ra);
    }
  }
  const groups = new Map<string, string[]>();
  for (const c of candidates) {
    const root = find(c);
    groups.set(root, [...(groups.get(root) ?? []), c]);
  }
  return [...groups.values()];
}

/** Every declared edge whose two datasets are in the pack. */
function relationshipsAmong(topology: OntologyTopology, names: Set<string>) {
  return topology.edges.filter((e) => names.has(e.fromDataset) && names.has(e.toDataset));
}

/** Fields the research concepts' mappings read in `dataset` (case-insensitive dataset name). */
function mappedFieldsOf(
  mappingFields: ResearchPackExtras['mappingFields'],
  dataset: string,
): string[] {
  if (!mappingFields) return [];
  const lower = dataset.toLowerCase();
  return [...mappingFields.values()].flatMap((entries) =>
    entries.filter((e) => e.dataset.toLowerCase() === lower).flatMap((e) => e.fields),
  );
}

function joinColumns(relationships: OntologyTopology['edges'], dataset: string): string[] {
  return relationships.flatMap((e) => [
    ...(e.fromDataset === dataset ? e.fromColumns : []),
    ...(e.toDataset === dataset ? e.toColumns : []),
  ]);
}

/**
 * Datasets of exact value matches, best match first, at most
 * `MAX_VALUE_DATASETS`. Prefix and trigram matches never add a dataset.
 */
export function valueMatchDatasets(matches: ValueMatch[]): string[] {
  const out: string[] = [];
  for (const m of matches) {
    if (m.matchType !== 'exact' || out.includes(m.dataset)) continue;
    out.push(m.dataset);
    if (out.length >= MAX_VALUE_DATASETS) break;
  }
  return out;
}

/**
 * Datasets of the last assistant data answer: its turn summary
 * (`metadata.turnSummary.datasets`, DA2.16), else its lineage
 * (`metadata.dataLineage.datasets`).
 */
export function lineageDatasets(conversation: GroundingConversationMessage[]): string[] {
  for (let i = conversation.length - 1; i >= 0; i--) {
    const m = conversation[i];
    if (m.role !== 'assistant') continue;
    const meta = m.metadata as any;
    const summarised = meta?.turnSummary?.datasets;
    const datasets = Array.isArray(summarised) && summarised.length > 0 ? summarised : meta?.dataLineage?.datasets;
    if (Array.isArray(datasets) && datasets.length > 0) {
      return datasets.filter((d: unknown): d is string => typeof d === 'string');
    }
  }
  return [];
}

function retrievalReport(datasets: FusedHit[], fields: FusedHit[], metrics: FusedHit[]): RetrievalHit[] {
  return [
    ...datasets.slice(0, RETRIEVAL_REPORT_LIMIT.dataset).map<RetrievalHit>((h) => ({
      node: h.key,
      type: 'dataset',
      score: round(h.score),
      source: h.source,
    })),
    ...fields.slice(0, RETRIEVAL_REPORT_LIMIT.field).map<RetrievalHit>((h) => {
      const [dataset, field] = splitFieldKey(h.key);
      return { node: `${dataset}.${field}`, type: 'field', score: round(h.score), source: h.source, dataset, field };
    }),
    ...metrics.slice(0, RETRIEVAL_REPORT_LIMIT.metric).map<RetrievalHit>((h) => ({
      node: h.key,
      type: 'metric',
      score: round(h.score),
      source: h.source,
    })),
  ];
}
