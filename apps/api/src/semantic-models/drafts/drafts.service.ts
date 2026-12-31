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
import { itemNotFound } from '../../access/access-items';
import { resolveDataAgentSettings, resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { LlmService, type PhaseModelInfo } from '../../llm/llm.service';
import { windowOf, type RegisteredModelFacts } from '../../llm/registered-model-facts';
import { SUGGEST_CREATIVE_TEMPERATURE_BOOST } from '../../llm/phase-defaults';
import { RateLimiter } from '../../oauth/rate-limiter';
import { startAiUsage } from '../../ai-usage/ai-usage-context';
import type { PersonActor } from '../../access/access-actor';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { ModelConnections } from '../access/model-connections';
import { AgentService } from '../agent/agent.service';
import { DescribeOutputSchema } from '../agent/describe/describe-output';
import { warehouseEngineName } from '../agent/metrics/warehouse-engine';
import { batchColumns } from '../agent/prompts/describe-dataset-prompt';
import { contextText, type PromptContext } from '../context/context-block';
import { ModelContextService, typedContext } from '../context/model-context.service';
import { resolveRequestContext } from '../context/generation-context';
import { definitionOf, extractElements, splitChildKey, summarizeFragment } from '../elements/element-document';
import { fieldsOf } from '../suggestions/suggestion-input';
import { tracedStructuredCall, type StructuredCallResult } from '../utils/traced-structured-call';
import { applyDescribeAnswer, profileFromFragment, readDescribeAnswer } from './dataset-draft';
import { readsStoredSource, resolveDataset, text, withStatedSource, withUnsavedDataset } from './draft-document';
import {
  DESCRIBE_CONCURRENCY,
  DRAFT_DATASETS_TOKEN_BUDGET,
  DRAFTS_RATE_LIMIT,
  DRAFTS_RATE_WINDOW_MS,
  DROP_REASONS,
  MAX_DRAFT_FIELDS,
  MAX_RELATIONSHIP_CANDIDATES,
  type Draft,
  type DraftKind,
  type DraftMode,
  type DraftRequest,
  type DraftResponse,
  type Dropped,
  type Fragment,
  type StoredEvidence,
} from './draft-types';
import { DraftMetricsOutputSchema, finalizeMetricDraft, metricFormState, metricPromptScope } from './metric-draft';
import { buildDatasetDraftPrompt } from './prompts/dataset-draft.prompt';
import { buildMetricDraftPrompt } from './prompts/metric-draft.prompt';
import { buildRelationshipDraftPrompt } from './prompts/relationship-draft.prompt';
import {
  DraftRelationshipsOutputSchema,
  finalizeRelationshipDrafts,
  joinOf,
  otherRelationships,
  relationshipPromptDatasets,
  type RelationshipScope,
} from './relationship-draft';
import { RunSource, connectionOfDataset, promptConnectionOfDataset, severalSources } from '../sources/run-sources';
import { SemanticModelSourcesService } from '../sources/semantic-model-sources.service';
import { requireSources } from '../sources/source-rows';
import { engineOfMetric } from '../elements/metric-source';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

/** Phase of `agentConfigs.semanticModel` each kind runs on. */
const PHASE_OF = { dataset: 'describe', relationship: 'relationships', metric: 'metrics' } as const;

interface LoadedModel {
  id: string;
  name: string;
  sources: readonly RunSource[];
  model: unknown;
  generationContext: string | null;
}

/** The stored element a draft is for. `fragment` is null when a rejection took it out of the document. */
interface StoredElement {
  key: string;
  /** Dataset a metric is declared on. */
  dataset?: string;
  fragment: Fragment | null;
}

interface ChatModel {
  llm: BaseChatModel;
  provider: string;
  info: PhaseModelInfo;
  facts: RegisteredModelFacts[];
}

/** Everything the code of one kind needs. */
interface DraftJob {
  model: LoadedModel;
  req: DraftRequest;
  stored: StoredElement | null;
  /** The form state, else the stored fragment. */
  form: Fragment | null;
  /** What the calls about these datasets read of the context. */
  contextFor: (datasets: readonly unknown[], of: { sources: readonly RunSource[]; promptCharacters: number }) => Promise<PromptContext>;
  call: (schema: ZodTypeAny, prompt: string, context: PromptContext, callIndex?: number) => Promise<StructuredCallResult>;
}

/** The dataset a metric request names, and what the prompt holds of the model. */
type MetricScope = ReturnType<typeof metricPromptScope> & { dataset: string | null };

interface DraftResult {
  drafts: Draft[];
  dropped: Dropped[];
  traceId: string | null;
}

/** The one dataset a relationship request names, which leaves the other end open; null when both ends are fixed. */
function anchorOf(req: DraftRequest): string | null {
  if (req.from && req.to) return null;
  return (req.datasetFragment?.name ?? req.dataset ?? req.from ?? req.to) || null;
}

/** A failed draft: what to answer, and the outcome the audit entry records. */
class DraftCallError extends Error {
  constructor(
    readonly outcome: 'llm_error' | 'invalid_response',
    readonly traceId: string | null,
  ) {
    super(outcome);
  }
}

/**
 * SMA.4 (#622): asks the AI to draft a dataset's descriptive content, a
 * relationship or a metric, for a new or a stored element.
 *
 * Never writes the model or an element and never queries the warehouse: the
 * prompt holds what the model and the editor already have, and the client
 * runs `elements/check` on what comes back. Every call is one `llm_traces`
 * row linked to the model; the audit entry and the logs hold ids, the kind,
 * codes and counts only.
 */
@Injectable()
export class DraftsService {
  private readonly logger = new Logger(DraftsService.name);
  /** Per user, counted over all API processes. */
  readonly limiter = new RateLimiter('semantic-model.drafts', DRAFTS_RATE_LIMIT, DRAFTS_RATE_WINDOW_MS);

  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmService: LlmService,
    private readonly agentService: AgentService,
    private readonly systemSettingsService: SystemSettingsService,
    private readonly sources: SemanticModelSourcesService,
    @Optional() private readonly modelContext?: ModelContextService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  /** Counts one draft request for the user; 429 over the limit. */
  async checkRateLimit(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (!hit.allowed) {
      throw new HttpException(
        {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many draft requests; try again later',
          details: { retryAfterSeconds: hit.retryAfterSeconds },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async draft(modelId: string, req: DraftRequest, person: PersonActor): Promise<DraftResponse> {
    return startAiUsage({ userId: person.id, feature: 'semantic_model_drafts', sourceType: 'semantic_model', sourceId: modelId }, () =>
      this.draftElement(modelId, req, person),
    );
  }

  private async draftElement(modelId: string, req: DraftRequest, person: PersonActor): Promise<DraftResponse> {
    const { id: userId } = person;
    const model = await this.loadModel(modelId);
    const stored = req.elementId ? await this.loadElement(model, req.kind, req.elementId) : null;
    const form = req.fragment ?? stored?.fragment ?? null;
    if (stored && !form) {
      throw new ConflictException({ code: 'ELEMENT_NOT_IN_MODEL', message: 'The element is not in the model document (rejected or removed)' });
    }
    const metricScope = req.kind === 'metric' ? this.metricScope(model, req) : null;
    if (req.kind !== 'dataset') await this.assertMayDraft(model, req, stored, form, metricScope, person);
    const { context, contextUsed } = resolveRequestContext(model.generationContext, req.context);

    // Built on the first call, so a request that names a missing dataset answers 404 with or without a provider
    let chatModel: Promise<ChatModel> | undefined;
    const chat = () => (chatModel ??= this.phaseModel(req.kind, req.mode));
    let calls = 0;
    const job: DraftJob = {
      model,
      req,
      stored,
      form,
      contextFor: async (datasets, of) => {
        const request = { semanticModelId: modelId, context, contextUsed, ...windowOf(await chat()), person };
        return (this.modelContext ? await this.modelContext.open(request) : typedContext(request)).forDatasets(datasets, of);
      },
      call: async (schema, prompt, context, callIndex = 0) => {
        const { llm, provider, info, facts } = await chat();
        calls += 1;
        return tracedStructuredCall(this.prisma, this.logger, {
          modelId,
          llm,
          provider,
          info,
          facts,
          phase: PHASE_OF[req.kind],
          purpose: `draft_${req.kind}`,
          schema,
          prompt,
          context,
          callIndex,
          what: 'draft',
        });
      },
    };

    const auditBase = { semanticModelId: modelId, kind: req.kind, ...(req.elementId ? { elementId: req.elementId } : {}), mode: req.mode, contextUsed };
    let result: DraftResult;
    try {
      result =
        req.kind === 'dataset' ? await this.draftDataset(job) : metricScope ? await this.draftMetric(job, metricScope) : await this.draftRelationship(job);
    } catch (err) {
      if (!(err instanceof DraftCallError)) throw err;
      await this.audit(userId, modelId, { ...auditBase, outcome: err.outcome, calls, draftCount: 0, droppedCount: 0, traceId: err.traceId });
      this.logger.warn(`Draft of a ${req.kind} on model ${modelId} failed: ${err.outcome} (trace ${err.traceId ?? 'not stored'})`);
      throw new BadGatewayException(
        err.outcome === 'llm_error'
          ? { code: 'DRAFT_FAILED', message: 'The model call failed; try again', details: { traceId: err.traceId } }
          : { code: 'DRAFT_INVALID_RESPONSE', message: 'The model answer could not be read; try again', details: { traceId: err.traceId } },
      );
    }

    const { drafts, dropped, traceId } = result;
    await this.audit(userId, modelId, { ...auditBase, outcome: 'ok', calls, draftCount: drafts.length, droppedCount: dropped.length, traceId });
    this.logger.log(`Draft of a ${req.kind} on model ${modelId}: ${drafts.length} drafts, ${dropped.length} dropped, ${calls} calls`);
    return { drafts, dropped, contextUsed, traceId };
  }

  /**
   * A relationship and a metric are structure: they need the connections of the
   * datasets they are about, of every one when the request does not say which,
   * or names one end of a relationship and leaves the other to the draft. A
   * metric is about the named dataset and those joined to it, also one that did
   * not fit in the prompt: the answer names it. The texts of a dataset need none.
   */
  private async assertMayDraft(model: LoadedModel, req: DraftRequest, stored: StoredElement | null, form: Fragment | null, metric: MetricScope | null, person: PersonActor): Promise<void> {
    if (stored?.fragment) await this.connections.assertMayReadElement(person, model.sources, model.model, { kind: req.kind, key: stored.key, ...(stored.dataset ? { dataset: stored.dataset } : {}), fragment: stored.fragment });
    if (metric) {
      const about = metric.dataset ? [metric.dataset, ...metric.datasets.map((d) => d.name), ...metric.omitted] : [];
      // No name means every source
      return this.connections.assertMayReadDatasetsNamed(person, model.sources, model.model, about);
    }
    const { sources, model: document } = withStatedSource(model, req.datasetFragment);
    const doc = withUnsavedDataset(document, req.datasetFragment);
    const names = [req.from, req.to, req.dataset, req.datasetFragment?.name, form?.from, form?.to];
    const about = [...new Set(names.filter((name): name is string => typeof name === 'string' && name !== ''))].map((name) => this.datasetName(doc, name));
    const openEnd = anchorOf(req) !== null;
    if (about.length > 0 || !stored) await this.connections.assertMayReadDatasetsNamed(person, sources, doc, openEnd ? [] : about);
  }

  // ── Dataset ────────────────────────────────────────────────────────────────

  /**
   * One describe call per batch of fields. A batch that fails lists its
   * fields in `dropped` and the others go on; when every batch fails, the
   * request fails.
   */
  private async draftDataset(job: DraftJob): Promise<DraftResult> {
    const { req, stored } = job;
    const dataset = job.form!;
    const model = withStatedSource(job.model, dataset, stored?.fragment);
    const storedName = stored?.key ?? dataset.name;
    const settings = await this.systemSettingsService.getSettings();
    const { profiling, describe } = resolveSemanticModelSettings(settings.semanticModel);
    const profile = profileFromFragment(dataset, {
      doc: model.model,
      evidence: await this.evidenceOf(model.id, [storedName]),
      evidenceName: readsStoredSource(model.model, dataset, storedName) ? storedName : null,
      facts: { maxSampleValues: profiling.maxSampleValues, denyPatterns: resolveDataAgentSettings(settings.dataAgent).valueIndex.denyPatterns },
      maxFields: MAX_DRAFT_FIELDS,
    });
    const at = connectionOfDataset(dataset, model.sources);
    const batches = batchColumns(profile.columns, describe.columnsPerCall);
    const promptOf = (batch: (typeof batches)[number], context: PromptContext) =>
      buildDatasetDraftPrompt({
        profile,
        databaseName: at?.database ?? '',
        connection: promptConnectionOfDataset(dataset, model.sources),
        modelName: model.name,
        batch,
        mode: req.mode,
        context,
        request: text(req.request),
      });
    // Every batch gets the same context
    const promptCharacters = Math.max(...batches.map((batch) => promptOf(batch, null).length));
    const context = await job.contextFor([dataset], { sources: model.sources, promptCharacters });

    const run = async (i: number) => {
      const batch = batches[i];
      const columns = batch.columns.map((c) => c.name);
      const prompt = promptOf(batch, context);
      const call = await job.call(DescribeOutputSchema, prompt, context, i);
      return { call, columns, answer: call.error ? null : readDescribeAnswer(call.candidate, dataset.name, columns) };
    };
    const results: Array<Awaited<ReturnType<typeof run>>> = [];
    for (let i = 0; i < batches.length; i += DESCRIBE_CONCURRENCY) {
      results.push(...(await Promise.all(batches.slice(i, i + DESCRIBE_CONCURRENCY).map((_, j) => run(i + j)))));
    }

    const answers = results.flatMap((r) => (r.answer ? [r.answer.value] : []));
    const { call: first } = results[0];
    if (answers.length === 0) {
      throw new DraftCallError(results.every((r) => r.call.error) ? 'llm_error' : 'invalid_response', first.traceId);
    }
    const field = (name: string) => `${dataset.name}.${name}`;
    return {
      drafts: [applyDescribeAnswer(dataset, profile, answers)],
      dropped: [
        ...results.flatMap((r) =>
          r.answer
            ? r.answer.dropped
            : r.columns.map((c) => ({ what: field(c), reason: r.call.error ? DROP_REASONS.callFailed : DROP_REASONS.unreadable })),
        ),
        ...fieldsOf(dataset)
          .slice(MAX_DRAFT_FIELDS)
          .map((f) => ({ what: field(f.name), reason: DROP_REASONS.tooManyFields })),
      ],
      traceId: first.traceId,
    };
  }

  // ── Relationship ───────────────────────────────────────────────────────────

  private async draftRelationship(job: DraftJob): Promise<DraftResult> {
    const { req, stored, form } = job;
    const model = withStatedSource(job.model, req.datasetFragment);
    const doc = withUnsavedDataset(model.model, req.datasetFragment);
    const scope = this.relationshipScope(doc, req, form);
    const max = 'pair' in scope ? 1 : MAX_RELATIONSHIP_CANDIDATES;
    const evidence = await this.evidenceOf(model.id, 'pair' in scope ? scope.pair : null);
    const unsaved = req.datasetFragment;
    const { datasets, omitted } = relationshipPromptDatasets(
      doc,
      scope,
      evidence,
      (name) => !unsaved || name !== unsaved.name || readsStoredSource(model.model, unsaved, name),
      DRAFT_DATASETS_TOKEN_BUDGET,
      model.sources,
    );
    const existing = otherRelationships(doc, stored?.key ?? null);
    const exclude = (req.exclude ?? []).map(joinOf).filter((j) => j !== null);
    const shown = new Set(datasets.map((d) => d.name));

    const promptWith = (context: PromptContext) => buildRelationshipDraftPrompt({
      modelName: model.name,
      datasets,
      scope,
      max,
      known: [...existing, ...exclude].filter((j) => shown.has(j.from) && shown.has(j.to)),
      form: { name: text(form?.name), join: joinOf(form), description: text(summarizeFragment('relationship', form).note) },
      mode: req.mode,
      context,
      request: text(req.request),
    });
    const context = await job.contextFor(
      [...shown].map((name) => resolveDataset(doc, name)),
      { sources: model.sources, promptCharacters: promptWith(null).length },
    );
    const prompt = promptWith(context);
    const editorNames = (req.exclude ?? []).map((r) => text(r.name)).filter(Boolean);
    const takenNames = [...(await this.takenNames(model, 'relationship', stored?.key ?? null)), ...editorNames];
    const call = await job.call(DraftRelationshipsOutputSchema, prompt, context);
    const result = this.read(call, (candidate) =>
      finalizeRelationshipDrafts(candidate, {
        doc,
        scope,
        max,
        // Candidates of one dataset are several relationships, so the form's own is not their base
        form: 'pair' in scope ? form : null,
        existing,
        exclude,
        takenNames,
        sources: model.sources,
      }),
    );
    return { ...result, dropped: [...result.dropped, ...notConsidered(omitted)], traceId: call.traceId };
  }

  /** Two datasets, or the one every candidate must touch. 404 for a name that is not in the document. */
  private relationshipScope(doc: unknown, req: DraftRequest, form: Fragment | null): RelationshipScope {
    const find = (name: string) => this.datasetName(doc, name);
    if (req.from && req.to) return { pair: [find(req.from), find(req.to)] };
    const anchor = anchorOf(req);
    if (anchor) return { anchor: find(anchor) };
    // A stored relationship: its own ends
    return { pair: [find(text(form?.from)), find(text(form?.to))] };
  }

  // ── Metric ─────────────────────────────────────────────────────────────────

  /** Chosen once, before the first call: the connections are judged on what the prompt then holds. */
  private metricScope(model: LoadedModel, req: DraftRequest): MetricScope {
    const dataset = req.dataset ? this.datasetName(model.model, req.dataset) : null;
    const connectionOf = (d: unknown) => promptConnectionOfDataset(d, model.sources);
    return { dataset, ...metricPromptScope(model.model, { dataset, request: text(req.request), budget: DRAFT_DATASETS_TOKEN_BUDGET, connectionOf }) };
  }

  private async draftMetric(job: DraftJob, { dataset, datasets, relationships, omitted }: MetricScope): Promise<DraftResult> {
    const { model, req, stored, form } = job;
    const { sources } = model;
    // With several, the prompt names the engine of each dataset, not one for the model
    const engine = severalSources(sources) ? null : sources[0].dbType;
    const databaseType = form ? engineOfMetric(model.model, { name: text(form.name), fragment: form, dataset: stored?.dataset }, sources) : engine;

    const promptWith = (context: PromptContext) => buildMetricDraftPrompt({
      modelName: model.name,
      engine: warehouseEngineName(engine),
      datasets,
      relationships,
      mode: req.mode,
      context,
      request: text(req.request),
      dataset,
      form: metricFormState(form, databaseType),
    });
    const context = await job.contextFor(
      datasets.map((d) => resolveDataset(model.model, d.name)),
      { sources, promptCharacters: promptWith(null).length },
    );
    const prompt = promptWith(context);
    const takenNames = await this.takenNames(model, 'metric', stored?.key ?? null);
    const call = await job.call(DraftMetricsOutputSchema, prompt, context);
    const result = this.read(call, (candidate) =>
      finalizeMetricDraft(candidate, {
        doc: model.model,
        form,
        takenNames,
        declaredOn: stored?.dataset,
        context: `${contextText(context)}\n${text(req.request)}`,
      }),
    );
    return { ...result, dropped: [...result.dropped, ...notConsidered(omitted)], traceId: call.traceId };
  }

  // ── Shared ─────────────────────────────────────────────────────────────────

  private read<T>(call: StructuredCallResult, finalize: (candidate: unknown) => T | null): T {
    if (call.error) throw new DraftCallError('llm_error', call.traceId);
    const result = finalize(call.candidate);
    if (result === null) throw new DraftCallError('invalid_response', call.traceId);
    return result;
  }

  private async loadModel(modelId: string): Promise<LoadedModel> {
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: { id: true, name: true, status: true, model: true, generationContext: true },
    });
    if (!model) throw itemNotFound('semantic_model', modelId);
    assertModelNotDeleting(model);
    if (!definitionOf(model.model)) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    return { ...model, sources: requireSources(await this.sources.sourcesOf(modelId)) };
  }

  private async loadElement(model: LoadedModel, kind: DraftKind, elementId: string): Promise<StoredElement> {
    const row = await this.prisma.semanticModelElement.findFirst({
      where: { id: elementId, semanticModelId: model.id },
      select: { kind: true, key: true },
    });
    if (!row) throw new NotFoundException(`Element ${elementId} not found in semantic model ${model.id}`);
    if (row.kind !== kind) {
      throw new BadRequestException({ code: 'ELEMENT_KIND_MISMATCH', message: `The element is a ${row.kind}, not a ${kind}` });
    }
    const element = extractElements(model.model).find((e) => e.kind === kind && e.key === row.key);
    const declaredOn = kind === 'metric' ? splitChildKey('metric', row.key).dataset : '';
    return { key: row.key, ...(declaredOn ? { dataset: declaredOn } : {}), fragment: element?.fragment ?? null };
  }

  private datasetName(doc: unknown, name: string): string {
    const dataset = resolveDataset(doc, name);
    if (!dataset) throw new NotFoundException({ code: 'DATASET_NOT_FOUND', message: `The model has no dataset "${name}"` });
    return dataset.name;
  }

  /** Names in use by other elements of the kind: in the document, or a rejected one that still has a row. */
  private async takenNames(model: LoadedModel, kind: 'relationship' | 'metric', ownKey: string | null): Promise<string[]> {
    const rows = await this.prisma.semanticModelElement.findMany({ where: { semanticModelId: model.id, kind }, select: { key: true } });
    const keys = new Set([...rows.map((r) => r.key), ...extractElements(model.model).filter((e) => e.kind === kind).map((e) => e.key)]);
    if (ownKey !== null) keys.delete(ownKey);
    return [...keys].map((k) => (kind === 'metric' ? splitChildKey('metric', k).name : k));
  }

  /** Profile counts of the stored rows of these datasets (null: every dataset) and their fields; never a value. */
  private async evidenceOf(modelId: string, datasets: string[] | null): Promise<StoredEvidence> {
    const rows = await this.prisma.semanticModelElement.findMany({
      where: {
        semanticModelId: modelId,
        kind: { in: ['dataset', 'field'] },
        ...(datasets ? { OR: datasets.flatMap((d) => [{ key: d }, { key: { startsWith: `${d}.` } }]) } : {}),
      },
      select: { kind: true, key: true, evidence: true },
    });
    const of = (kind: string) => new Map<string, unknown>(rows.filter((r) => r.kind === kind).map((r) => [r.key, r.evidence]));
    return { dataset: of('dataset'), field: of('field') };
  }

  /** The chat model of the kind's phase; 409 `LLM_NOT_CONFIGURED` when none can be built. */
  private async phaseModel(kind: DraftKind, mode: DraftMode): Promise<ChatModel> {
    try {
      const { provider, agentConfig, client, facts } = await this.agentService.resolveAgentConfig();
      const { config, info } = await this.llmService.resolveSemanticModelPhaseConfig(provider, agentConfig, PHASE_OF[kind], {
        temperatureBoost: mode === 'creative' ? SUGGEST_CREATIVE_TEMPERATURE_BOOST : 0,
      });
      return { llm: await this.llmService.getChatModel(provider, config, client), provider, info, facts };
    } catch (error) {
      this.logger.warn(`No chat model for the ${PHASE_OF[kind]} phase (${(error as Error)?.name ?? 'Error'})`);
      throw new ConflictException({
        code: 'LLM_NOT_CONFIGURED',
        message: 'No LLM provider is configured for drafts. Add or enable one under Administration, LLM providers.',
      });
    }
  }

  /** `semantic_model.draft_requested`: ids, kind, mode, outcome and counts only. */
  private async audit(userId: string, modelId: string, meta: Record<string, unknown>): Promise<void> {
    await this.prisma.auditEvent.create({
      data: {
        actorUserId: userId,
        action: 'semantic_model.draft_requested',
        targetType: 'semantic_model',
        targetId: modelId,
        meta: meta as Prisma.InputJsonValue,
      },
    });
  }
}

const notConsidered = (datasets: string[]): Dropped[] => datasets.map((what) => ({ what, reason: DROP_REASONS.notConsidered }));
