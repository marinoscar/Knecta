import { Body, Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { AcceptsLargeBody, LARGE_BODY_413, LARGE_BODY_DESCRIPTION } from '../../common/body-limit/large-body';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { BulkSynonymSuggestionsDto, SuggestionsRequestDto } from '../dto/suggestions.dto';
import { SemanticModelElementsService } from '../elements/semantic-model-elements.service';
import { SuggestionsService } from './suggestions.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { BulkSynonymsSchema, TextSuggestionsSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

/**
 * SMS.2 (#461): AI suggestions of synonyms and descriptions for one dataset
 * or field (SMA.4, #622: also a relationship or metric); SMS.4 (#463): synonyms for many fields in one request.
 */
@ApiTag('MODEL_SUGGESTIONS')
@Controller('semantic-models/:id')
export class SuggestionsController {
  constructor(
    private readonly service: SuggestionsService,
    private readonly elements: SemanticModelElementsService,
  ) {}

  @Post('elements/:elementId/suggestions')
  @RequestBudget()
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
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
  @ApiResponse({ status: 422, description: 'CONTEXT_EXCEEDS_MODEL_WINDOW: the context does not fit the configured model (details.contextTokens, promptTokens, modelWindowTokens, phase, model)' })
  @ApiResponse({ status: 429, description: 'Over 30 requests per minute (details.retryAfterSeconds)' })
  @ApiResponse({ status: 502, description: 'SUGGESTIONS_FAILED (model call failed) or SUGGESTIONS_INVALID_RESPONSE' })
  async suggest(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @Body() body: SuggestionsRequestDto,
    @CurrentUser('id') userId: string,
  ) {
    this.service.checkRateLimit(userId);
    return this.service.suggestForElement(id, elementId, body, userId);
  }

  @Post('suggestions/synonyms')
  @RequestBudget()
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Suggest synonyms for many fields',
    description:
      'Body { elementIds?: uuid[] (1-200 field elements, with or without synonyms), datasets?: string[] (only fields of these datasets), ' +
      'mode: grounded|creative (default grounded), context? (any length, this request only, "" for none), ' +
      'countPerField? (1-8, default 5) }. Without elementIds: every field that is in the model, not rejected and has no synonym. At most 200 fields ' +
      '(`truncated` true when more matched). Fields are grouped by dataset and sent in batches of at most min(40, ' +
      'semanticModel.describe.columnsPerCall), two batches at a time, one model call each on the `suggest` phase, each traced in llm_traces ' +
      '(`traceIds`). Same dedupe and conflict rules as one element. A failed batch lists its fields in `skipped` (llm_error or ' +
      'invalid_response) and the others go on; 502 SUGGESTIONS_FAILED only when every batch failed. Unknown, non-field, rejected or ' +
      'out-of-model element ids and unknown datasets are listed in `skipped` too. Never changes the model or an element. 5 requests per user ' +
      'per minute (separate from the 30 of one element). One audit entry semantic_model.suggestions_requested with bulk: true, ids, counts and ' +
      'outcome only; the batches add none. ' +
      LARGE_BODY_DESCRIPTION,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(BulkSynonymsSchema, { description: '{ items: [{ elementId, dataset, field, suggestions: [{ text, kind, reason, conflict? }] }], skipped: [{ elementId?, dataset, field?, ' +
      'reason: not_found|not_a_field|not_in_model|dataset_not_found|llm_error|invalid_response }], contextUsed, traceIds, truncated, batches, fieldCount }' })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'MODEL_EMPTY' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({ status: 422, description: 'CONTEXT_EXCEEDS_MODEL_WINDOW: the context does not fit the configured model (details.contextTokens, promptTokens, modelWindowTokens, phase, model)' })
  @ApiResponse({ status: 429, description: 'Over 5 bulk requests per minute (details.retryAfterSeconds)' })
  @ApiResponse({ status: 502, description: 'SUGGESTIONS_FAILED: every batch failed' })
  async suggestSynonymsBulk(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: BulkSynonymSuggestionsDto,
    @CurrentUser('id') userId: string,
  ) {
    this.service.checkBulkRateLimit(userId);
    // A model saved before element rows existed gets them now (ids in the answer)
    await this.elements.ensureRows(id);
    return this.service.suggestSynonymsBulk(id, body as any, userId);
  }
}
