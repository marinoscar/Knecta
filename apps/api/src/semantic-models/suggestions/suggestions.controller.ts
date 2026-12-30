import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { TOKEN_BUDGET_429 } from '../../ai-usage/token-budget.exception';
import { Auth } from '../../auth/decorators/auth.decorator';
import { AcceptsLargeBody, LARGE_BODY_413, LARGE_BODY_DESCRIPTION } from '../../common/body-limit/large-body';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { BulkSynonymSuggestionsDto, SuggestionsRequestDto } from '../dto/suggestions.dto';
import { SemanticModelElementsService } from '../elements/semantic-model-elements.service';
import { SuggestionsService } from './suggestions.service';
import { SynonymJobsService } from './synonym-jobs.service';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';
import { SynonymJobSchema, SynonymJobStateSchema, TextSuggestionsSchema } from '../semantic-models.responses';

const SYNONYM_JOB_DESCRIPTION =
  'The job. `result` of one that was cancelled or cut short: what was answered until then. Steps: read_fields, ask_model (fields), ' +
  'check_suggestions. Codes: suggestions_failed (every model call failed), llm_timeout (every one took too long), ' +
  'context_exceeds_model_window, TOKEN_BUDGET_EXCEEDED (the daily AI budget was used up during the job), interrupted, internal';

/**
 * SMS.2 (#461): AI suggestions of synonyms and descriptions for one dataset
 * or field (SMA.4, #622: also a relationship or metric); SMS.4 (#463): synonyms for many fields, in a background job (#827).
 */
@ApiTag('MODEL_SUGGESTIONS')
@Controller('semantic-models/:id')
export class SuggestionsController {
  constructor(
    private readonly service: SuggestionsService,
    private readonly elements: SemanticModelElementsService,
    private readonly jobs: SynonymJobsService,
  ) {}

  @Post('elements/:elementId/suggestions')
  @RequestBudget()
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Suggest synonyms or descriptions for one element',
    description:
      'Body { target: synonyms|description, mode: grounded|creative (default grounded), context? (any length; ' +
      'used instead of the saved generation context for this request only, "" for none), count? (synonyms 1-8, default 8; descriptions at most 3) }. ' +
      'One model call on the `suggest` phase of agentConfigs.semanticModel, with what the model already stores (names, labels, type, description, ' +
      'synonyms, profile counts, at most semanticModel.profiling.maxSampleValues sample values, neighbouring field names) and the context; ' +
      'the warehouse is not queried. Creative mode adds plausible business terms (kind creative) to the grounded ones. Code drops duplicates of the ' +
      'existing synonyms, the raw name and each other, and flags a synonym that another field (or dataset, or metric) already uses as its name, label or synonym ' +
      '(`conflict`). A relationship takes the target description only (stored as its ai_context.instructions). Never changes the model or the element. 30 per user per minute. The call is traced in llm_traces (traceId); audited ' +
      'semantic_model.suggestions_requested with ids, target, mode, counts and contextUsed only. ' +
      LARGE_BODY_DESCRIPTION,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiData(TextSuggestionsSchema, { description: '{ suggestions: [{ text, kind: grounded|creative, reason, conflict?: { kind: dataset|field|metric, name, matchedOn: name|label|synonym } }], ' +
      'contextUsed: model|override|none, traceId }' })
  @ApiResponse({ status: 400, description: 'Invalid body, or SUGGESTIONS_NOT_SUPPORTED for synonyms of a relationship' })
  @ApiResponse({ status: 404, description: 'Model or element not found' })
  @ApiResponse({ status: 409, description: 'ELEMENT_NOT_IN_MODEL (a rejected element) or MODEL_EMPTY' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({ status: 422, description: 'CONTEXT_EXCEEDS_MODEL_WINDOW: what a call reads of the context does not fit the configured model (details.contextTokens, promptTokens, modelWindowTokens, phase, model), or the typed text and the sections of the files that name no table are too large for every call (details.generalTokens, budgetTokens, window)' })
  @ApiResponse({ status: 429, description: `Over 30 requests per minute (details.retryAfterSeconds). ${TOKEN_BUDGET_429}` })
  @ApiResponse({ status: 502, description: 'SUGGESTIONS_FAILED (model call failed) or SUGGESTIONS_INVALID_RESPONSE' })
  async suggest(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @Body() body: SuggestionsRequestDto,
    @CurrentUser() user: RequestUser,
  ) {
    await this.service.checkRateLimit(user.id);
    return this.service.suggestForElement(id, elementId, body, user);
  }

  @Post('suggestions/synonyms')
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Suggest synonyms for many fields',
    description:
      'Runs in the background: answers at once with the job, which goes on without the client; poll GET suggestions/synonyms/{jobId}. ' +
      'Body { elementIds?: uuid[] (1-200 field elements, with or without synonyms), datasets?: string[] (only fields of these datasets), ' +
      'mode: grounded|creative (default grounded), context? (any length, this request only, "" for none), ' +
      'countPerField? (1-8, default 5) }. Without elementIds: every field that is in the model, not rejected and has no synonym. At most 200 fields ' +
      '(`truncated` true when more matched). Fields are grouped by dataset and sent in batches of at most min(40, ' +
      'semanticModel.describe.columnsPerCall), two batches at a time, one model call each on the `suggest` phase, each traced in llm_traces ' +
      '(`traceIds`) and ended after semanticModel.llm.callTimeoutSeconds. Same dedupe and conflict rules as one element. A failed batch lists its ' +
      'fields in `skipped` (llm_error, llm_timeout or invalid_response) and the others go on; the job fails only when every batch failed. Unknown, ' +
      'non-field, rejected or out-of-model element ids and unknown datasets are listed in `skipped` too. Never changes the model or an element: ' +
      'save with elements/bulk add_synonyms. One running job per user and model. 5 requests per user per minute (separate from the 30 of one ' +
      'element). One audit entry semantic_model.suggestions_requested with bulk: true, ids, counts and outcome only, when the job ends. ' +
      LARGE_BODY_DESCRIPTION,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SynonymJobStateSchema, { status: 202, description: 'The job, which has started' })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'MODEL_EMPTY, or SUGGESTIONS_RUNNING: a job of yours on this model runs (details.jobId)' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({ status: 422, description: 'CONTEXT_EXCEEDS_MODEL_WINDOW: what a call reads of the context does not fit the configured model (details.contextTokens, promptTokens, modelWindowTokens, phase, model), or the typed text and the sections of the files that name no table are too large for every call (details.generalTokens, budgetTokens, window). A refusal by the provider ends the job with context_exceeds_model_window' })
  @ApiResponse({ status: 429, description: `Over 5 bulk requests per minute (details.retryAfterSeconds). ${TOKEN_BUDGET_429}` })
  async suggestSynonymsBulk(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: BulkSynonymSuggestionsDto,
    @CurrentUser() user: RequestUser,
  ) {
    await this.service.checkBulkRateLimit(user.id);
    // A model saved before element rows existed gets them now (ids in the answer)
    await this.elements.ensureRows(id);
    return this.jobs.start(id, body as any, user);
  }

  // Before `:jobId`, which would take it
  @Get('suggestions/synonyms/latest')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get your latest synonym suggestions',
    description: 'Your own latest job on the model, running or ended: the same answer as by its id. A job is deleted 24 hours after it ended.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(SynonymJobSchema, { description: SYNONYM_JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: 'SUGGESTIONS_NOT_FOUND: you have no job on this model' })
  async latestSynonymJob(@Param('id', ParseUUIDPipe) id: string, @CurrentUser('id') userId: string) {
    return this.jobs.latest(id, userId);
  }

  @Get('suggestions/synonyms/:jobId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get synonym suggestions',
    description:
      'The progress of a job of POST suggestions/synonyms, and its suggestions once it has ended. For whoever started it, and for users with ' +
      'semantic_models:write and the access level "edit" on the model. A job is deleted 24 hours after it ended.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(SynonymJobSchema, { description: SYNONYM_JOB_DESCRIPTION })
  @ApiResponse({ status: 404, description: 'SUGGESTIONS_NOT_FOUND: no such job on this model, or it is not yours to read' })
  async synonymJob(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser() user: RequestUser) {
    return this.jobs.get(id, jobId, user);
  }

  @Post('suggestions/synonyms/:jobId/cancel')
  @HttpCode(HttpStatus.ACCEPTED)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Stop synonym suggestions',
    description:
      'The job ends as cancelled shortly after; the batches answered until then stay in its result. For whoever started it, and for users with ' +
      'semantic_models:write and the access level "edit" on the model.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'jobId', type: String, format: 'uuid' })
  @ApiData(SynonymJobStateSchema, { status: 202, description: 'The job, which is stopping (`canCancel` is false)' })
  @ApiResponse({ status: 404, description: 'SUGGESTIONS_NOT_FOUND: no such job on this model, or it is not yours to stop' })
  @ApiResponse({ status: 409, description: 'SUGGESTIONS_NOT_RUNNING: the job has already ended' })
  async cancelSynonymJob(@Param('id', ParseUUIDPipe) id: string, @Param('jobId', ParseUUIDPipe) jobId: string, @CurrentUser() user: RequestUser) {
    return this.jobs.cancel(id, jobId, user);
  }
}
