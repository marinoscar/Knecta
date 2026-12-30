import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Prisma } from '@prisma/client';
import type { ZodTypeAny } from 'zod';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { startAiUsage } from '../../ai-usage/ai-usage-context';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService, PhaseModelInfo } from '../../llm/llm.service';
import { SUGGEST_CREATIVE_TEMPERATURE_BOOST } from '../../llm/phase-defaults';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings, resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { RateLimiter } from '../../oauth/rate-limiter';
import { AgentService } from '../agent/agent.service';
import { modelWindowTokens } from '../../llm/model-windows';
import { assertContextFits } from '../context/context-window';
import type { PromptContext } from '../context/context-block';
import { ModelContextService, typedContext, type OpenedContext } from '../context/model-context.service';
import { SuggestionsFailedError, type SynonymJob } from './synonym-job';
import { splitChildKey } from '../elements/element-document';
import { datasetsOfElements } from '../elements/element-datasets';
import { resolveRequestContext } from '../context/generation-context';
import { StructuredCallResult, tracedStructuredCall } from '../utils/traced-structured-call';
import {
  buildDatasetFacts,
  buildFieldFacts,
  buildMetricFacts,
  buildRelationshipFacts,
  datasetsOf,
  fieldsOf,
  findDataset,
  FieldFactsOptions,
  ModelTermIndex,
  synonymsOf,
} from './suggestion-input';
import { buildBulkSynonymPrompt, buildElementSuggestionPrompt, buildMetricSuggestionPrompt, buildRelationshipSuggestionPrompt } from './suggestion-prompt';
import {
  BulkSynonymOutputSchema,
  SuggestionOutputSchema,
  finalizeDescriptionSuggestions,
  finalizeSynonymSuggestions,
} from './suggestion-output';
import {
  BULK_SUGGESTIONS_RATE_LIMIT,
  BULK_SYNONYM_CONCURRENCY,
  BulkSynonymItem,
  BulkSynonymSkipped,
  BulkSynonymSuggestionsResult,
  ContextUsed,
  MAX_BULK_SYNONYM_TARGETS,
  MAX_DESCRIPTION_SUGGESTIONS,
  MAX_SYNONYM_SUGGESTIONS,
  SUGGESTIONS_RATE_LIMIT,
  SUGGESTIONS_RATE_WINDOW_MS,
  SuggestionMode,
  SuggestionTarget,
  SuggestionsResponse,
} from './suggestion-types';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

/** Most fields one bulk synonym call covers (SMS.4 batches above it). */
export const MAX_BULK_FIELDS = 40;
/** Default synonyms per field of a bulk call. */
export const DEFAULT_BULK_SYNONYMS_PER_FIELD = 5;

export interface ElementSuggestionRequest {
  target: SuggestionTarget;
  mode: SuggestionMode;
  /** Present: used instead of the saved context, for this request only. */
  context?: string;
  count?: number;
}

type SubjectRequest = { target: SuggestionTarget; mode: SuggestionMode; count: number };

/** What the suggestions are for: its datasets, its prompt, and the texts that are never suggested again. */
interface SuggestionSubject {
  datasets: unknown[];
  prompt: (context: PromptContext) => string;
  name: string;
  synonyms: string[];
  description?: string;
}

export interface BulkSynonymRequest {
  mode: SuggestionMode;
  /** Field names of the dataset (at most `MAX_BULK_FIELDS`). */
  fields: string[];
  context?: string;
  /** Per field; default `DEFAULT_BULK_SYNONYMS_PER_FIELD`, at most `MAX_SYNONYM_SUGGESTIONS`. */
  countPerField?: number;
}

export interface LoadedModel {
  id: string;
  status: string;
  model: unknown;
  generationContext: string | null;
}

type CallResult = StructuredCallResult;

/** `POST /api/semantic-models/:id/suggestions/synonyms` (SMS.4). */
export interface BulkSynonymsRequest {
  mode: SuggestionMode;
  /** Field elements to cover (any synonyms); absent: every field without synonyms. */
  elementIds?: string[];
  /** Only fields of these datasets. */
  datasets?: string[];
  context?: string;
  countPerField?: number;
}

interface BulkTarget {
  elementId: string;
  dataset: string;
  field: string;
  key: string;
}

type BatchRun =
  | { ok: true; call: CallResult; contextUsed: ContextUsed; fieldCount: number; result: BulkSynonymSuggestionsResult }
  | { ok: false; outcome: 'llm_error' | 'llm_timeout' | 'invalid_response'; call: CallResult; contextUsed: ContextUsed; fieldCount: number };

type PhaseModel = { llm: BaseChatModel; provider: string; info: PhaseModelInfo };

/** What the calls of one bulk job share, and what ends one of them: `signal` holds `limit`, the time limit of the call. */
interface BatchCall {
  phase: PhaseModel;
  context: OpenedContext;
  signal: AbortSignal;
  limit?: AbortSignal;
}

/** A bulk request that was accepted (`prepareBulk`). */
export interface BulkSynonymsWork {
  model: LoadedModel;
  contextUsed: ContextUsed;
  /** Read as it was when the job was asked for: every batch starts with the same text. */
  context: OpenedContext;
  phase: PhaseModel;
}

/** The fields of the batches that ended, in the order they were asked for. */
function bulkAnswers(batches: BulkTarget[][], runs: Array<BatchRun | undefined>): { items: BulkSynonymItem[]; skipped: BulkSynonymSkipped[] } {
  const items: BulkSynonymItem[] = [];
  const skipped: BulkSynonymSkipped[] = [];
  runs.forEach((run, i) => {
    if (!run) return;
    const fields = batches[i].map(({ elementId, dataset, field }) => ({ elementId, dataset, field }));
    if (!run.ok) skipped.push(...fields.map((f) => ({ ...f, reason: run.outcome })));
    else {
      const byField = new Map(run.result.fields.map((f) => [f.field, f.suggestions]));
      items.push(...fields.map((f) => ({ ...f, suggestions: byField.get(f.field) ?? [] })));
    }
  });
  return { items, skipped };
}

/**
 * SMS.2 (#461): AI suggestions of synonyms and descriptions for a dataset or
 * a field of a semantic model, and (SMS.4, #463) of synonyms for many fields
 * of one dataset in one call. SMA.4 (#622): also of a relationship's
 * description and a metric's description and synonyms.
 *
 * Never writes the model or an element, never queries the warehouse: the
 * prompt holds what the model already stores (document and element
 * evidence). One model call per request on the `suggest` phase of
 * `agentConfigs.semanticModel`, traced in `llm_traces` linked to the model.
 * Logs and audit hold ids, target, mode and counts; never the prompt, the
 * context, a suggestion or a sample value.
 */
@Injectable()
export class SuggestionsService {
  private readonly logger = new Logger(SuggestionsService.name);
  readonly limiter = new RateLimiter('semantic-model.suggestions', SUGGESTIONS_RATE_LIMIT, SUGGESTIONS_RATE_WINDOW_MS);
  /** SMS.4: bulk requests have their own limit (each runs up to five model calls per 200 fields). */
  readonly bulkLimiter = new RateLimiter('semantic-model.suggestions.bulk', BULK_SUGGESTIONS_RATE_LIMIT, SUGGESTIONS_RATE_WINDOW_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmService: LlmService,
    private readonly agentService: AgentService,
    private readonly systemSettingsService: SystemSettingsService,
    @Optional() private readonly modelContext?: ModelContextService,
  ) {}

  /** Counts one request for the user; 429 (details.retryAfterSeconds) over 30 per minute. */
  async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (!hit.allowed) {
      throw new HttpException(
        {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many suggestion requests; try again later',
          details: { retryAfterSeconds: hit.retryAfterSeconds },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** `POST /api/semantic-models/:id/elements/:elementId/suggestions`. */
  async suggestForElement(modelId: string, elementId: string, req: ElementSuggestionRequest, person: PersonActor): Promise<SuggestionsResponse> {
    return startAiUsage({ userId: person.id, feature: 'semantic_model_suggestions', sourceType: 'semantic_model', sourceId: modelId }, () =>
      this.elementSuggestions(modelId, elementId, req, person),
    );
  }

  private async elementSuggestions(modelId: string, elementId: string, req: ElementSuggestionRequest, person: PersonActor): Promise<SuggestionsResponse> {
    const { id: userId } = person;
    const model = await this.loadModel(modelId);
    const row = await this.prisma.semanticModelElement.findFirst({
      where: { id: elementId, semanticModelId: modelId },
      select: { id: true, kind: true, key: true, evidence: true },
    });
    if (!row) throw new NotFoundException(`Element ${elementId} not found in semantic model ${modelId}`);
    // SMA.4 (#622): the 0.1.1 relationship has no synonyms worth asking for; its description is `ai_context.instructions`
    if (row.kind === 'relationship' && req.target !== 'description') {
      throw new BadRequestException({
        code: 'SUGGESTIONS_NOT_SUPPORTED',
        message: 'Only a description can be suggested for a relationship',
      });
    }

    const { context, contextUsed } = resolveRequestContext(model.generationContext, req.context);
    const max = req.target === 'synonyms' ? MAX_SYNONYM_SUGGESTIONS : MAX_DESCRIPTION_SUGGESTIONS;
    const count = Math.min(max, Math.max(1, Math.floor(req.count ?? max)));
    const subject =
      row.kind === 'relationship' || row.kind === 'metric'
        ? this.joinOrMetricSubject(model.model, row.kind, row.key, { ...req, count })
        : await this.datasetOrFieldSubject(modelId, model.model, { ...row, kind: row.kind }, { ...req, count });
    const purpose = `suggest_${req.target}`;
    const phase = await this.phaseModel(req.mode);
    const own = await (await this.openContext(modelId, context, contextUsed, phase, person)).forDatasets(subject.datasets, { promptCharacters: subject.prompt(null).length });
    const call = await this.callModel(modelId, SuggestionOutputSchema, purpose, subject.prompt(own), own, phase);
    const auditBase = {
      semanticModelId: modelId,
      elementId: row.id,
      elementKind: row.kind,
      target: req.target,
      mode: req.mode,
      contextUsed,
      traceId: call.traceId,
    };
    const parsed = call.error ? null : SuggestionOutputSchema.safeParse(call.candidate);
    if (!parsed?.success) {
      await this.audit(userId, modelId, { ...auditBase, outcome: call.error ? 'llm_error' : 'invalid_response', count: 0 });
      this.fail(call, modelId, purpose);
    }

    const items = parsed!.data.suggestions;
    const suggestions =
      req.target === 'synonyms'
        ? finalizeSynonymSuggestions(items, {
            mode: req.mode,
            count,
            rawName: subject.name,
            existing: subject.synonyms,
            index: new ModelTermIndex(model.model),
            // Synonyms are never suggested for a relationship (400 above)
            own: { kind: row.kind as Exclude<typeof row.kind, 'relationship'>, key: row.key },
          })
        : finalizeDescriptionSuggestions(items, {
            mode: req.mode,
            count,
            existing: subject.description,
          });

    const conflicts = suggestions.filter((s) => s.conflict).length;
    await this.audit(userId, modelId, { ...auditBase, outcome: 'ok', count: suggestions.length, conflicts });
    this.logger.log(
      `Suggestions for element ${row.id} of model ${modelId}: ${req.target}, ${req.mode}, ${suggestions.length} returned ` +
        `(${items.length} proposed, ${conflicts} conflicting), context ${contextUsed}, by user ${userId}`,
    );
    return { suggestions, contextUsed, traceId: call.traceId };
  }

  /** Prompt and current texts of a dataset or a field. */
  private async datasetOrFieldSubject(
    modelId: string,
    doc: unknown,
    row: { kind: 'dataset' | 'field'; key: string; evidence: unknown },
    ask: SubjectRequest,
  ): Promise<SuggestionSubject> {
    const datasetName = row.kind === 'dataset' ? row.key : splitChildKey('field', row.key).dataset;
    const fieldName = row.kind === 'field' ? splitChildKey('field', row.key).name : undefined;
    const dataset = findDataset(doc, datasetName);
    const field = dataset && fieldName ? fieldsOf(dataset).find((f) => f.name === fieldName) : undefined;
    if (!dataset || (row.kind === 'field' && !field)) this.notInModel();

    const datasetEvidence =
      row.kind === 'dataset'
        ? row.evidence
        : (await this.prisma.semanticModelElement.findFirst({
            where: { semanticModelId: modelId, kind: 'dataset', key: datasetName },
            select: { evidence: true },
          }))?.evidence;
    const datasetFacts = buildDatasetFacts(dataset!, datasetEvidence);
    const fieldFacts = field ? buildFieldFacts(datasetName, field, row.evidence, await this.factsOptions()) : undefined;
    const own = fieldFacts ?? datasetFacts;
    return {
      name: own.name,
      synonyms: own.synonyms,
      description: own.description,
      datasets: [dataset],
      prompt: (context) =>
        buildElementSuggestionPrompt({
          target: ask.target,
          mode: ask.mode,
          count: ask.count,
          dataset: datasetFacts,
          field: fieldFacts,
          neighbours: datasetFacts.fieldNames.filter((n) => n !== fieldName),
          context,
        }),
    };
  }

  /** Prompt and current texts of a relationship or a metric (SMA.4, #622). */
  private joinOrMetricSubject(doc: unknown, kind: 'relationship' | 'metric', key: string, ask: SubjectRequest): SuggestionSubject {
    const params = { target: ask.target, mode: ask.mode, count: ask.count };
    const datasets = datasetsOfElements(doc, [{ kind, key }]);
    if (kind === 'relationship') {
      const facts = buildRelationshipFacts(doc, key) ?? this.notInModel();
      return {
        name: facts.name,
        synonyms: [],
        description: facts.description,
        datasets,
        prompt: (context) => buildRelationshipSuggestionPrompt({ ...params, relationship: facts, context }),
      };
    }
    const facts = buildMetricFacts(doc, key) ?? this.notInModel();
    return {
      name: facts.name,
      synonyms: facts.synonyms,
      description: facts.description,
      datasets,
      prompt: (context) => buildMetricSuggestionPrompt({ ...params, metric: facts, context }),
    };
  }

  private notInModel(): never {
    throw new ConflictException({ code: 'ELEMENT_NOT_IN_MODEL', message: 'The element is not in the model document (rejected or removed)' });
  }

  /**
   * Synonym suggestions for several fields of one dataset in one model call
   * (SMS.4, #463 adds the route). Same rules as one field: code dedupes per
   * field and flags conflicts across the model. 400 for an empty or too long
   * list or an unknown field; 404 for an unknown dataset. Audits one
   * `semantic_model.suggestions_requested` entry; 502 when the call fails.
   */
  async suggestFieldSynonyms(modelId: string, datasetName: string, req: BulkSynonymRequest, person: PersonActor): Promise<BulkSynonymSuggestionsResult> {
    return startAiUsage({ userId: person.id, feature: 'semantic_model_suggestions', sourceType: 'semantic_model', sourceId: modelId }, () =>
      this.fieldSynonyms(modelId, datasetName, req, person),
    );
  }

  private async fieldSynonyms(modelId: string, datasetName: string, req: BulkSynonymRequest, person: PersonActor): Promise<BulkSynonymSuggestionsResult> {
    const { id: userId } = person;
    const model = await this.loadModel(modelId);
    const batch = await this.runFieldSynonymBatch(model, datasetName, req, await this.factsOptions(), new ModelTermIndex(model.model), { person });
    const auditBase = {
      semanticModelId: modelId,
      dataset: datasetName,
      fieldCount: batch.fieldCount,
      target: 'synonyms',
      mode: req.mode,
      bulk: true,
      contextUsed: batch.contextUsed,
      traceId: batch.call.traceId,
    };
    if (!batch.ok) {
      await this.audit(userId, modelId, { ...auditBase, outcome: batch.outcome, count: 0 });
      this.fail(batch.call, modelId, 'suggest_synonyms_bulk', false);
    }
    const total = batch.result.fields.reduce((n, f) => n + f.suggestions.length, 0);
    await this.audit(userId, modelId, { ...auditBase, outcome: 'ok', count: total });
    this.logger.log(
      `Bulk synonym suggestions for ${batch.fieldCount} fields of model ${modelId}: ${req.mode}, ${total} returned, context ${batch.contextUsed}, by user ${userId}`,
    );
    return batch.result;
  }

  /** Counts one bulk request for the user; 429 (details.retryAfterSeconds) over 5 per minute. */
  async checkBulkRateLimit(userId: string): Promise<void> {
    const hit = await this.bulkLimiter.hit(userId);
    if (!hit.allowed) {
      throw new HttpException(
        {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many bulk suggestion requests; try again later',
          details: { retryAfterSeconds: hit.retryAfterSeconds },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * What a bulk request can be refused for before its job starts: 404 without
   * the model, 409 without a document, 422 when what every batch reads of the
   * context does not fit the known window of the model.
   */
  async prepareBulk(modelId: string, req: BulkSynonymsRequest, person: PersonActor): Promise<BulkSynonymsWork> {
    const model = await this.loadModel(modelId);
    const { context, contextUsed } = resolveRequestContext(model.generationContext, req.context);
    const phase = await this.phaseModel(req.mode);
    const window = { phase: 'suggest', model: phase.info?.model, windowTokens: modelWindowTokens(phase.provider, phase.info?.model) };
    // What every batch sends besides its dataset and fields
    const frame = buildBulkSynonymPrompt({
      mode: req.mode,
      count: this.countPerField(req),
      dataset: { name: '', synonyms: [], primaryKey: [], fieldNames: [] },
      fields: [],
      context: null,
    });
    const opened = await this.openContext(modelId, context, contextUsed, phase, person);
    assertContextFits(window, await opened.forTables([]), frame.length);
    return { model, contextUsed, context: opened, phase };
  }

  /**
   * The work of `POST /api/semantic-models/:id/suggestions/synonyms` (SMS.4,
   * #463; a background job since #827, `SynonymJobsService`). Targets: the
   * given field elements (with or without synonyms), else every field of the
   * model (of `datasets` when given) that is in the model, not rejected and has
   * no synonym; at most `MAX_BULK_SYNONYM_TARGETS` (`truncated` beyond). Fields
   * are grouped by dataset and sent in batches of at most min(40,
   * `semanticModel.describe.columnsPerCall`), two at a time, each within
   * `semanticModel.llm.callTimeoutSeconds`. A failed batch puts its fields in
   * `skipped` and the rest go on; `SuggestionsFailedError` when every one
   * failed. The answers are recorded on the job as they come. Never writes the
   * model or an element.
   */
  async runBulk({ model, contextUsed, context, phase }: BulkSynonymsWork, req: BulkSynonymsRequest, job: SynonymJob): Promise<void> {
    await job.stepStarted('read_fields');
    const unusable: BulkSynonymSkipped[] = [];
    const targets = await this.bulkTargets(model.id, model.model, req, unusable);
    const truncated = targets.length > MAX_BULK_SYNONYM_TARGETS;
    const chosen = targets.slice(0, MAX_BULK_SYNONYM_TARGETS);

    const settings = resolveSemanticModelSettings((await this.systemSettingsService.getSettings())?.semanticModel);
    const batchSize = Math.max(1, Math.min(MAX_BULK_FIELDS, settings.describe.columnsPerCall));
    const batches: BulkTarget[][] = [];
    const byDataset = new Map<string, BulkTarget[]>();
    for (const t of chosen) byDataset.set(t.dataset, [...(byDataset.get(t.dataset) ?? []), t]);
    for (const list of byDataset.values()) {
      for (let i = 0; i < list.length; i += batchSize) batches.push(list.slice(i, i + batchSize));
    }
    const runs: Array<BatchRun | undefined> = new Array(batches.length).fill(undefined);
    const record = (items: BulkSynonymItem[], skipped: BulkSynonymSkipped[]) => {
      const suggestions = items.flatMap((item) => item.suggestions);
      job.record({
        counts: {
          fieldCount: chosen.length,
          datasetCount: byDataset.size,
          batches: batches.length,
          failedBatches: runs.filter((run) => run && !run.ok).length,
          count: suggestions.length,
          conflicts: suggestions.filter((s) => s.conflict).length,
        },
        result: {
          items,
          skipped,
          contextUsed,
          traceIds: runs.flatMap((run) => (run ? [run.call.traceId] : [])),
          truncated,
          batches: batches.length,
          fieldCount: chosen.length,
        },
      });
    };
    record([], unusable);
    const factsOpts = await this.factsOptions();
    const index = new ModelTermIndex(model.model);
    await job.stepEnded('read_fields', 'done');

    await job.stepStarted('ask_model', chosen.length);
    const { callTimeoutSeconds } = settings.llm;
    let next = 0;
    const worker = async () => {
      while (next < batches.length) {
        const i = next++;
        const batch = batches[i];
        try {
          await job.prove();
          const limit = callTimeoutSeconds > 0 ? AbortSignal.timeout(callTimeoutSeconds * 1000) : undefined;
          const run = await this.runFieldSynonymBatch(
            model,
            batch[0].dataset,
            { mode: req.mode, fields: batch.map((t) => t.field), context: req.context, countPerField: req.countPerField },
            factsOpts,
            index,
            { phase, context, limit, signal: limit ? AbortSignal.any([job.signal, limit]) : job.signal },
          );
          // The job was stopped, not the batch refused
          if (!run.ok && job.stopReason) return;
          runs[i] = run;
        } catch (err) {
          // Not a failed batch (a context that does not fit the model, a stop): start no other one
          next = batches.length;
          throw err;
        }
        const { items, skipped } = bulkAnswers(batches, runs);
        record(items, [...unusable, ...skipped]);
        job.advance('ask_model', runs.reduce((n, run, b) => n + (run ? batches[b].length : 0), 0));
        // At once, not with the next progress write: the answer is paid for
        await job.save();
      }
    };
    // Both are waited for: an answer that is already paid for is kept
    const ended = await Promise.allSettled(Array.from({ length: Math.min(BULK_SYNONYM_CONCURRENCY, batches.length) }, worker));
    if (job.stopReason) throw job.stopReason;
    for (const e of ended) if (e.status === 'rejected') throw e.reason;
    if (batches.length > 0 && runs.every((run) => run && !run.ok)) {
      throw new SuggestionsFailedError(runs.every((run) => run && !run.ok && run.outcome === 'llm_timeout') ? 'llm_timeout' : 'suggestions_failed');
    }
    await job.stepEnded('ask_model', 'done');

    const { items, skipped } = bulkAnswers(batches, runs);
    await job.stepStarted('check_suggestions', items.length);
    const checked = await this.checkAgainstCurrentModel(model.id, items, req);
    record(checked.items, [...unusable, ...skipped, ...checked.skipped]);
    await job.stepEnded('check_suggestions', 'done');
  }

  /**
   * The model can have changed while the job ran: a field that left it is
   * skipped, a synonym the field got meanwhile is dropped, and conflicts are
   * those of the model as it is now.
   */
  private async checkAgainstCurrentModel(modelId: string, items: BulkSynonymItem[], req: BulkSynonymsRequest) {
    const { model: doc } = await this.loadModel(modelId);
    const index = new ModelTermIndex(doc);
    const kept: BulkSynonymItem[] = [];
    const skipped: BulkSynonymSkipped[] = [];
    for (const item of items) {
      const { elementId, dataset, field } = item;
      const ds = findDataset(doc, dataset);
      const current = ds && fieldsOf(ds).find((f) => f.name === field);
      if (!current) {
        skipped.push({ elementId, dataset, field, reason: 'not_in_model' });
        continue;
      }
      const suggestions = finalizeSynonymSuggestions(item.suggestions, {
        mode: req.mode,
        count: this.countPerField(req),
        rawName: field,
        existing: synonymsOf(current),
        index,
        own: { kind: 'field', key: `${dataset}.${field}` },
      });
      kept.push({ ...item, suggestions });
    }
    return { items: kept, skipped };
  }

  private countPerField(req: { countPerField?: number }): number {
    return Math.min(MAX_SYNONYM_SUGGESTIONS, Math.max(1, Math.floor(req.countPerField ?? DEFAULT_BULK_SYNONYMS_PER_FIELD)));
  }

  /**
   * The fields a bulk request covers, in document order per dataset. Element
   * ids that are unknown, not a field, rejected or out of the model, and
   * unknown dataset names, go to `skipped`.
   */
  private async bulkTargets(modelId: string, doc: unknown, req: BulkSynonymsRequest, skipped: BulkSynonymSkipped[]): Promise<BulkTarget[]> {
    const datasets = datasetsOf(doc);
    const order = new Map<string, number>();
    datasets.forEach((d, i) => fieldsOf(d).forEach((f, j) => order.set(`${d.name}.${f.name}`, i * 100_000 + j)));
    const docField = (key: string) => {
      const { dataset, name } = splitChildKey('field', key);
      const ds = findDataset(doc, dataset);
      const field = ds ? fieldsOf(ds).find((f) => f.name === name) : undefined;
      return { dataset, name, ds, field };
    };
    const wantedDatasets = req.datasets ? [...new Set(req.datasets)] : undefined;
    for (const d of wantedDatasets ?? []) if (!findDataset(doc, d)) skipped.push({ dataset: d, reason: 'dataset_not_found' });
    const inDatasets = (dataset: string) => !wantedDatasets || wantedDatasets.includes(dataset);

    const out: BulkTarget[] = [];
    if (req.elementIds) {
      const ids = [...new Set(req.elementIds)];
      const rows = await this.prisma.semanticModelElement.findMany({
        where: { semanticModelId: modelId, id: { in: ids } },
        select: { id: true, kind: true, key: true, inModel: true, reviewStatus: true },
      });
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const id of ids) {
        const r = byId.get(id);
        if (!r) {
          skipped.push({ elementId: id, dataset: '', reason: 'not_found' });
          continue;
        }
        if (r.kind !== 'field') {
          skipped.push({ elementId: id, dataset: r.kind === 'dataset' ? r.key : '', reason: 'not_a_field' });
          continue;
        }
        const f = docField(r.key);
        if (!inDatasets(f.dataset)) continue;
        if (!r.inModel || r.reviewStatus === 'rejected' || !f.field) {
          skipped.push({ elementId: id, dataset: f.dataset, field: f.name, reason: 'not_in_model' });
          continue;
        }
        out.push({ elementId: r.id, dataset: f.dataset, field: f.name, key: r.key });
      }
    } else {
      const rows = await this.prisma.semanticModelElement.findMany({
        where: { semanticModelId: modelId, kind: 'field', inModel: true, reviewStatus: { not: 'rejected' } },
        select: { id: true, key: true },
      });
      for (const r of rows) {
        const f = docField(r.key);
        if (!f.field || !inDatasets(f.dataset)) continue;
        if (synonymsOf(f.field).length > 0) continue;
        out.push({ elementId: r.id, dataset: f.dataset, field: f.name, key: r.key });
      }
    }
    return out.sort((a, b) => (order.get(a.key) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.key) ?? Number.MAX_SAFE_INTEGER));
  }

  /**
   * One bulk synonym call for fields of one dataset: validates the fields,
   * calls the model, finalizes the suggestions. Neither audits nor throws on
   * a failed call (the caller decides); 400/404 for bad input as above.
   */
  private async runFieldSynonymBatch(
    model: LoadedModel,
    datasetName: string,
    req: BulkSynonymRequest,
    factsOpts: FieldFactsOptions,
    index: ModelTermIndex,
    ask: BatchCall | { person: PersonActor },
  ): Promise<BatchRun> {
    const modelId = model.id;
    const dataset = findDataset(model.model, datasetName);
    if (!dataset) throw new NotFoundException(`Dataset ${datasetName} not found in semantic model ${modelId}`);
    const wanted = [...new Set(req.fields)];
    if (wanted.length === 0 || wanted.length > MAX_BULK_FIELDS) {
      throw new BadRequestException({ code: 'INVALID_FIELDS', message: `Give 1 to ${MAX_BULK_FIELDS} field names` });
    }
    const byName = new Map(fieldsOf(dataset).map((f) => [f.name, f]));
    const unknown = wanted.filter((n) => !byName.has(n));
    if (unknown.length > 0) {
      throw new BadRequestException({ code: 'INVALID_FIELDS', message: 'Unknown field names', details: { fields: unknown.slice(0, 20) } });
    }

    const keys = wanted.map((n) => `${datasetName}.${n}`);
    const rows = await this.prisma.semanticModelElement.findMany({
      where: { semanticModelId: modelId, OR: [{ kind: 'dataset', key: datasetName }, { kind: 'field', key: { in: keys } }] },
      select: { kind: true, key: true, evidence: true },
    });
    const evidenceOf = (kind: string, key: string) => rows.find((r) => r.kind === kind && r.key === key)?.evidence;
    const datasetFacts = buildDatasetFacts(dataset, evidenceOf('dataset', datasetName));
    const fields = wanted.map((n) => buildFieldFacts(datasetName, byName.get(n)!, evidenceOf('field', `${datasetName}.${n}`), factsOpts));
    const { context: saved, contextUsed } = resolveRequestContext(model.generationContext, req.context);
    const job = 'phase' in ask ? ask : null;
    const phase = job?.phase ?? (await this.phaseModel(req.mode));
    const opened = await ('person' in ask ? this.openContext(modelId, saved, contextUsed, phase, ask.person) : ask.context);
    const count = this.countPerField(req);
    const facts = { mode: req.mode, count, dataset: datasetFacts, fields };
    const context = await opened.forDatasets([dataset], { promptCharacters: buildBulkSynonymPrompt({ ...facts, context: null }).length });
    const prompt = buildBulkSynonymPrompt({ ...facts, context });
    const call = await this.callModel(modelId, BulkSynonymOutputSchema, 'suggest_synonyms_bulk', prompt, context, phase, job?.signal);
    const parsed = call.error ? null : BulkSynonymOutputSchema.safeParse(call.candidate);
    if (!parsed?.success) {
      // A call that was stopped did not fail
      const stopped = job?.signal.aborted && !job.limit?.aborted;
      if (!call.error) this.logger.warn(`Suggestion call suggest_synonyms_bulk on model ${modelId} answered outside the schema (trace ${call.traceId ?? 'not stored'})`);
      else if (!stopped) this.logger.warn(`Suggestion call suggest_synonyms_bulk on model ${modelId} failed (trace ${call.traceId ?? 'not stored'})`);
      const outcome = !call.error ? 'invalid_response' : job?.limit?.aborted ? 'llm_timeout' : 'llm_error';
      return { ok: false, outcome, call, contextUsed, fieldCount: fields.length };
    }

    const answers = new Map<string, (typeof parsed.data.fields)[number]['suggestions']>();
    for (const f of parsed.data.fields) {
      const name = wanted.find((n) => n.toLowerCase() === f.name.trim().toLowerCase());
      if (name && !answers.has(name)) answers.set(name, f.suggestions);
    }
    const out = fields.map((f) => ({
      field: f.name,
      key: `${datasetName}.${f.name}`,
      suggestions: finalizeSynonymSuggestions(answers.get(f.name), {
        mode: req.mode,
        count,
        rawName: f.name,
        existing: f.synonyms,
        index,
        own: { kind: 'field', key: `${datasetName}.${f.name}` },
      }),
    }));
    return {
      ok: true,
      call,
      contextUsed,
      fieldCount: fields.length,
      result: { dataset: datasetName, fields: out, contextUsed, traceId: call.traceId },
    };
  }

  // ---------------------------------------------------------------------------

  private async loadModel(modelId: string): Promise<LoadedModel> {
    const model = (await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: { id: true, status: true, model: true, generationContext: true },
    })) as LoadedModel | null;
    if (!model) throw itemNotFound('semantic_model', modelId);
    assertModelNotDeleting(model);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    return model;
  }

  private async factsOptions(): Promise<FieldFactsOptions> {
    const settings = await this.systemSettingsService.getSettings();
    return {
      maxSampleValues: resolveSemanticModelSettings(settings?.semanticModel).profiling.maxSampleValues,
      denyPatterns: resolveDataAgentSettings(settings?.dataAgent).valueIndex.denyPatterns,
    };
  }

  /**
   * The `suggest` phase model of the default provider; creative mode raises
   * its temperature by `SUGGEST_CREATIVE_TEMPERATURE_BOOST` (capped at 1; left
   * out for a model that accepts none).
   */
  private async phaseModel(mode: SuggestionMode): Promise<PhaseModel> {
    const { provider, agentConfig, client } = await this.agentService.resolveAgentConfig();
    const { config, info } = await this.llmService.resolveSemanticModelPhaseConfig(provider, agentConfig, 'suggest', {
      temperatureBoost: mode === 'creative' ? SUGGEST_CREATIVE_TEMPERATURE_BOOST : 0,
    });
    const llm = await this.llmService.getChatModel(provider, config, client);
    return { llm, provider, info };
  }

  /** The saved context, or the one given in its place, for the calls on this model. */
  private async openContext(semanticModelId: string, context: string | null, contextUsed: ContextUsed, { provider, info }: PhaseModel, person: PersonActor): Promise<OpenedContext> {
    const request = { semanticModelId, context, contextUsed, windowTokens: modelWindowTokens(provider, info?.model), model: info?.model, person };
    return this.modelContext ? this.modelContext.open(request) : typedContext(request);
  }

  /** One structured call, traced in one `llm_traces` row linked to the model. */
  private callModel(
    modelId: string,
    schema: ZodTypeAny,
    purpose: string,
    prompt: string,
    context: PromptContext,
    { llm, provider, info }: PhaseModel,
    signal?: AbortSignal,
  ): Promise<CallResult> {
    return tracedStructuredCall(this.prisma, this.logger, { modelId, llm, provider, info, phase: 'suggest', purpose, schema, prompt, context, signal, what: 'suggestion' });
  }

  private fail(call: CallResult, modelId: string, purpose: string, log = true): never {
    if (call.error) {
      if (log) this.logger.warn(`Suggestion call ${purpose} on model ${modelId} failed (trace ${call.traceId ?? 'not stored'})`);
      throw new BadGatewayException({ code: 'SUGGESTIONS_FAILED', message: 'The model call failed; try again', details: { traceId: call.traceId } });
    }
    if (log) this.logger.warn(`Suggestion call ${purpose} on model ${modelId} answered outside the schema (trace ${call.traceId ?? 'not stored'})`);
    throw new BadGatewayException({
      code: 'SUGGESTIONS_INVALID_RESPONSE',
      message: 'The model answer could not be read; try again',
      details: { traceId: call.traceId },
    });
  }

  /** `semantic_model.suggestions_requested`: ids, target, mode, counts and outcome only. */
  private async audit(userId: string, modelId: string, meta: Record<string, unknown>): Promise<void> {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'semantic_model.suggestions_requested',
        targetType: 'semantic_model',
        targetId: modelId,
        meta: meta as Prisma.InputJsonValue,
      },
    });
  }
}
