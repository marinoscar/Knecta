import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Prisma } from '@prisma/client';
import type { ZodTypeAny } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { LlmService, PhaseModelInfo } from '../../llm/llm.service';
import { SUGGEST_CREATIVE_TEMPERATURE_BOOST } from '../../llm/phase-defaults';
import { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { resolveDataAgentSettings, resolveSemanticModelSettings } from '../../common/schemas/settings.schema';
import { InMemoryRateLimiter } from '../../oauth/rate-limiter';
import { extractTextContent } from '../../data-agent/agent/utils/content-extractor';
import { AgentService } from '../agent/agent.service';
import { invokeStructured } from '../agent/nodes/verify-model';
import { extractTokenUsage } from '../agent/utils';
import { splitChildKey } from '../elements/element-document';
import { normalizeGenerationContext } from '../context/generation-context';
import { buildDatasetFacts, buildFieldFacts, fieldsOf, findDataset, ModelTermIndex, FieldFactsOptions } from './suggestion-input';
import { buildBulkSynonymPrompt, buildElementSuggestionPrompt } from './suggestion-prompt';
import {
  BulkSynonymOutputSchema,
  SuggestionOutputSchema,
  finalizeDescriptionSuggestions,
  finalizeSynonymSuggestions,
} from './suggestion-output';
import {
  BulkSynonymSuggestionsResult,
  ContextUsed,
  MAX_DESCRIPTION_SUGGESTIONS,
  MAX_SYNONYM_SUGGESTIONS,
  SUGGESTIONS_RATE_LIMIT,
  SUGGESTIONS_RATE_WINDOW_MS,
  SuggestionMode,
  SuggestionTarget,
  SuggestionsResponse,
} from './suggestion-types';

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

export interface BulkSynonymRequest {
  mode: SuggestionMode;
  /** Field names of the dataset (at most `MAX_BULK_FIELDS`). */
  fields: string[];
  context?: string;
  /** Per field; default `DEFAULT_BULK_SYNONYMS_PER_FIELD`, at most `MAX_SYNONYM_SUGGESTIONS`. */
  countPerField?: number;
}

interface LoadedModel {
  id: string;
  model: unknown;
  generationContext: string | null;
}

interface CallResult {
  candidate: unknown;
  traceId: string | null;
  error?: string;
}

/**
 * SMS.2 (#461): AI suggestions of synonyms and descriptions for a dataset or
 * a field of a semantic model, and (SMS.4, #463) of synonyms for many fields
 * of one dataset in one call.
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
  readonly limiter = new InMemoryRateLimiter(SUGGESTIONS_RATE_LIMIT, SUGGESTIONS_RATE_WINDOW_MS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly llmService: LlmService,
    private readonly agentService: AgentService,
    private readonly systemSettingsService: SystemSettingsService,
  ) {}

  /** Counts one request for the user; 429 (details.retryAfterSeconds) over 30 per minute. */
  checkRateLimit(userId: string): void {
    const hit = this.limiter.hit(userId);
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
  async suggestForElement(modelId: string, elementId: string, req: ElementSuggestionRequest, userId: string): Promise<SuggestionsResponse> {
    const model = await this.loadModel(modelId);
    const row = await this.prisma.semanticModelElement.findFirst({
      where: { id: elementId, semanticModelId: modelId },
      select: { id: true, kind: true, key: true, evidence: true },
    });
    if (!row) throw new NotFoundException(`Element ${elementId} not found in semantic model ${modelId}`);
    if (row.kind !== 'dataset' && row.kind !== 'field') {
      throw new BadRequestException({
        code: 'SUGGESTIONS_NOT_SUPPORTED',
        message: 'Suggestions are available for datasets and fields only',
      });
    }

    const datasetName = row.kind === 'dataset' ? row.key : splitChildKey('field', row.key).dataset;
    const fieldName = row.kind === 'field' ? splitChildKey('field', row.key).name : undefined;
    const dataset = findDataset(model.model, datasetName);
    const field = dataset && fieldName ? fieldsOf(dataset).find((f) => f.name === fieldName) : undefined;
    if (!dataset || (row.kind === 'field' && !field)) {
      throw new ConflictException({ code: 'ELEMENT_NOT_IN_MODEL', message: 'The element is not in the model document (rejected or removed)' });
    }

    const datasetEvidence =
      row.kind === 'dataset'
        ? row.evidence
        : (await this.prisma.semanticModelElement.findFirst({
            where: { semanticModelId: modelId, kind: 'dataset', key: datasetName },
            select: { evidence: true },
          }))?.evidence;
    const factsOpts = await this.factsOptions();
    const datasetFacts = buildDatasetFacts(dataset, datasetEvidence);
    const fieldFacts = field ? buildFieldFacts(datasetName, field, row.evidence, factsOpts) : undefined;
    const { context, contextUsed } = this.resolveContext(model, req.context);

    const max = req.target === 'synonyms' ? MAX_SYNONYM_SUGGESTIONS : MAX_DESCRIPTION_SUGGESTIONS;
    const count = Math.min(max, Math.max(1, Math.floor(req.count ?? max)));
    const prompt = buildElementSuggestionPrompt({
      target: req.target,
      mode: req.mode,
      count,
      dataset: datasetFacts,
      field: fieldFacts,
      neighbours: datasetFacts.fieldNames.filter((n) => n !== fieldName),
      context,
    });
    const purpose = `suggest_${req.target}`;
    const call = await this.callModel(modelId, req.mode, SuggestionOutputSchema, purpose, prompt);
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
            rawName: fieldFacts ? fieldFacts.name : datasetFacts.name,
            existing: fieldFacts ? fieldFacts.synonyms : datasetFacts.synonyms,
            index: new ModelTermIndex(model.model),
            own: { kind: row.kind, key: row.key },
          })
        : finalizeDescriptionSuggestions(items, {
            mode: req.mode,
            count,
            existing: fieldFacts ? fieldFacts.description : datasetFacts.description,
          });

    const conflicts = suggestions.filter((s) => s.conflict).length;
    await this.audit(userId, modelId, { ...auditBase, outcome: 'ok', count: suggestions.length, conflicts });
    this.logger.log(
      `Suggestions for element ${row.id} of model ${modelId}: ${req.target}, ${req.mode}, ${suggestions.length} returned ` +
        `(${items.length} proposed, ${conflicts} conflicting), context ${contextUsed}, by user ${userId}`,
    );
    return { suggestions, contextUsed, traceId: call.traceId };
  }

  /**
   * Synonym suggestions for several fields of one dataset in one model call
   * (SMS.4, #463 adds the route). Same rules as one field: code dedupes per
   * field and flags conflicts across the model. 400 for an empty or too long
   * list or an unknown field; 404 for an unknown dataset.
   */
  async suggestFieldSynonyms(modelId: string, datasetName: string, req: BulkSynonymRequest, userId: string): Promise<BulkSynonymSuggestionsResult> {
    const model = await this.loadModel(modelId);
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
    const factsOpts = await this.factsOptions();
    const datasetFacts = buildDatasetFacts(dataset, evidenceOf('dataset', datasetName));
    const fields = wanted.map((n) => buildFieldFacts(datasetName, byName.get(n)!, evidenceOf('field', `${datasetName}.${n}`), factsOpts));
    const { context, contextUsed } = this.resolveContext(model, req.context);
    const count = Math.min(MAX_SYNONYM_SUGGESTIONS, Math.max(1, Math.floor(req.countPerField ?? DEFAULT_BULK_SYNONYMS_PER_FIELD)));

    const prompt = buildBulkSynonymPrompt({ mode: req.mode, count, dataset: datasetFacts, fields, context });
    const purpose = 'suggest_synonyms_bulk';
    const call = await this.callModel(modelId, req.mode, BulkSynonymOutputSchema, purpose, prompt);
    const auditBase = {
      semanticModelId: modelId,
      dataset: datasetName,
      fieldCount: fields.length,
      target: 'synonyms',
      mode: req.mode,
      bulk: true,
      contextUsed,
      traceId: call.traceId,
    };
    const parsed = call.error ? null : BulkSynonymOutputSchema.safeParse(call.candidate);
    if (!parsed?.success) {
      await this.audit(userId, modelId, { ...auditBase, outcome: call.error ? 'llm_error' : 'invalid_response', count: 0 });
      this.fail(call, modelId, purpose);
    }

    const answers = new Map<string, (typeof parsed.data.fields)[number]['suggestions']>();
    for (const f of parsed!.data.fields) {
      const name = wanted.find((n) => n.toLowerCase() === f.name.trim().toLowerCase());
      if (name && !answers.has(name)) answers.set(name, f.suggestions);
    }
    const index = new ModelTermIndex(model.model);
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
    const total = out.reduce((n, f) => n + f.suggestions.length, 0);
    await this.audit(userId, modelId, { ...auditBase, outcome: 'ok', count: total });
    this.logger.log(
      `Bulk synonym suggestions for ${fields.length} fields of model ${modelId}: ${req.mode}, ${total} returned, context ${contextUsed}, by user ${userId}`,
    );
    return { dataset: datasetName, fields: out, contextUsed, traceId: call.traceId };
  }

  // ---------------------------------------------------------------------------

  private async loadModel(modelId: string): Promise<LoadedModel> {
    const model = (await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: { id: true, model: true, generationContext: true },
    })) as LoadedModel | null;
    if (!model) throw new NotFoundException(`Semantic model with ID ${modelId} not found`);
    if (!model.model) throw new ConflictException({ code: 'MODEL_EMPTY', message: 'The semantic model has no document' });
    return model;
  }

  /** The override when one is given (empty means none), else the saved context. */
  private resolveContext(model: LoadedModel, override: string | undefined): { context: string | null; contextUsed: ContextUsed } {
    if (override !== undefined) {
      const ctx = normalizeGenerationContext(override);
      return { context: ctx, contextUsed: ctx ? 'override' : 'none' };
    }
    const saved = normalizeGenerationContext(model.generationContext);
    return { context: saved, contextUsed: saved ? 'model' : 'none' };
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
  private async phaseModel(mode: SuggestionMode): Promise<{ llm: BaseChatModel; provider: string; info: PhaseModelInfo }> {
    const { provider, agentConfig } = await this.agentService.resolveAgentConfig();
    const { config, info } = await this.llmService.resolveSemanticModelPhaseConfig(provider, agentConfig, 'suggest', {
      temperatureBoost: mode === 'creative' ? SUGGEST_CREATIVE_TEMPERATURE_BOOST : 0,
    });
    const llm = await this.llmService.getChatModel(provider, config);
    return { llm, provider, info };
  }

  /** One structured call, traced in one `llm_traces` row linked to the model. */
  private async callModel(modelId: string, mode: SuggestionMode, schema: ZodTypeAny, purpose: string, prompt: string): Promise<CallResult> {
    const { llm, provider, info } = await this.phaseModel(mode);
    const startedAt = Date.now();
    let candidate: unknown = null;
    let raw: any = null;
    let error: string | undefined;
    try {
      ({ candidate, raw } = await invokeStructured(llm, schema, purpose, prompt));
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const completedAt = Date.now();
    const usage = extractTokenUsage(raw ?? {});
    const toolCalls =
      Array.isArray(raw?.tool_calls) && raw.tool_calls.length > 0
        ? raw.tool_calls.map((tc: any) => ({ name: tc.name, args: tc.args }))
        : undefined;
    const data: Prisma.LlmTraceUncheckedCreateInput = {
      semanticModelId: modelId,
      phase: 'suggest',
      callIndex: 0,
      purpose,
      provider: provider.slice(0, 30),
      model: (info.model ?? '').slice(0, 100),
      temperature: info.temperature ?? null,
      reasoningEffort: info.reasoningEffort,
      structuredOutput: true,
      promptMessages: [{ role: 'human', content: prompt }],
      responseContent: raw ? extractTextContent(raw.content) || '' : '',
      toolCalls: toolCalls as Prisma.InputJsonValue | undefined,
      promptTokens: usage.prompt,
      completionTokens: usage.completion,
      totalTokens: usage.total || usage.prompt + usage.completion,
      startedAt: new Date(startedAt),
      completedAt: new Date(completedAt),
      durationMs: completedAt - startedAt,
      error: error ?? null,
    };
    let traceId: string | null = null;
    try {
      traceId = (await this.prisma.llmTrace.create({ data, select: { id: true } }))?.id ?? null;
    } catch (err: any) {
      // Ids only: the row holds the prompt
      this.logger.warn(`Could not store the LLM trace of a suggestion call on model ${modelId}: ${err?.code ?? err?.name ?? 'error'}`);
    }
    return { candidate, traceId, ...(error ? { error } : {}) };
  }

  private fail(call: CallResult, modelId: string, purpose: string): never {
    if (call.error) {
      this.logger.warn(`Suggestion call ${purpose} on model ${modelId} failed (trace ${call.traceId ?? 'not stored'})`);
      throw new BadGatewayException({ code: 'SUGGESTIONS_FAILED', message: 'The model call failed; try again', details: { traceId: call.traceId } });
    }
    this.logger.warn(`Suggestion call ${purpose} on model ${modelId} answered outside the schema (trace ${call.traceId ?? 'not stored'})`);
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
