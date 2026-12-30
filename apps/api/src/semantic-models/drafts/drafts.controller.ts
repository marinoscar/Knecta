import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { TOKEN_BUDGET_429 } from '../../ai-usage/token-budget.exception';
import { Auth } from '../../auth/decorators/auth.decorator';
import { AcceptsLargeBody, LARGE_BODY_413, LARGE_BODY_DESCRIPTION } from '../../common/body-limit/large-body';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { DraftRequestDto } from '../dto/drafts.dto';
import { DRAFTS_RATE_LIMIT, MAX_DRAFT_REQUEST_LENGTH, MAX_RELATIONSHIP_CANDIDATES } from './draft-types';
import { DraftsService } from './drafts.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { ElementDraftsSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

/**
 * SMA.4 (#622): AI drafts for the semantic model editors. `elements/draft` is
 * a fixed path: the router matches it before `elements/:elementId`, whichever
 * controller is registered first.
 */
@ApiTag('MODEL_SUGGESTIONS')
@Controller('semantic-models/:id')
export class DraftsController {
  constructor(private readonly service: DraftsService) {}

  @Post('elements/draft')
  @RequestBudget()
  @AcceptsLargeBody()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Draft dataset texts, a relationship or a metric',
    description:
      'Body { kind: dataset|relationship|metric, fragment? (the form state, may be partial), elementId? (a stored element), ' +
      `request? (the person's sentence, at most ${MAX_DRAFT_REQUEST_LENGTH} characters; required for a new metric), from?, to?, dataset?, ` +
      'datasetFragment? (a dataset that is not stored yet; its `source_key` and `source` say where it is, also for a connection the model does not have), exclude? (relationship fragments already in the editor), ' +
      'mode: grounded|creative (default grounded), context? (any length; used instead of the saved ' +
      'generation context for this request only, "" for none) }. Members that do not apply may be null. Dataset: descriptions, display names, ' +
      'synonyms and instructions of the dataset and its fields; its name, source, keys, expressions, data types and list of fields never change. ' +
      `Relationship: from and to give one draft; dataset or datasetFragment gives up to ${MAX_RELATIONSHIP_CANDIDATES} candidates that touch it. ` +
      'Metric: one draft; dataset narrows it. Code checks every draft: one that names a missing dataset, field or column, or repeats an existing ' +
      'or excluded relationship, is listed in `dropped`, and a taken name gets a suffix. Stores nothing and runs no warehouse statement: check a ' +
      'draft with elements/check. Runs on the describe, relationships or metrics phase of agentConfigs.semanticModel (creative adds 0.4 to the ' +
      `temperature). ${DRAFTS_RATE_LIMIT} per user per minute. Traced in llm_traces (traceId); audited semantic_model.draft_requested with ids, ` +
      `kind and counts only. ${LARGE_BODY_DESCRIPTION}`,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ElementDraftsSchema, { description: '{ drafts: [{ fragment, reason }], dropped: [{ what, reason }], contextUsed: model|override|none, traceId }' })
  @ApiResponse({ status: 400, description: 'Invalid body, or ELEMENT_KIND_MISMATCH when elementId is an element of another kind' })
  @ApiResponse({ status: 403, description: 'CONNECTION_ACCESS_REQUIRED (details.sourceKeys): a relationship or a metric needs access to the connections of its datasets; the texts of a dataset need none' })
  @ApiResponse({ status: 404, description: 'Model or element not found, or DATASET_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'LLM_NOT_CONFIGURED, MODEL_EMPTY, or ELEMENT_NOT_IN_MODEL (a rejected element without a fragment)' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({ status: 422, description: 'CONTEXT_EXCEEDS_MODEL_WINDOW: what a call reads of the context does not fit the configured model (details.contextTokens, promptTokens, modelWindowTokens, phase, model), or the typed text and the sections of the files that name no table are too large for every call (details.generalTokens, budgetTokens, window)' })
  @ApiResponse({ status: 429, description: `Over ${DRAFTS_RATE_LIMIT} requests per minute (details.retryAfterSeconds). ${TOKEN_BUDGET_429}` })
  @ApiResponse({ status: 502, description: 'DRAFT_FAILED (the model call failed) or DRAFT_INVALID_RESPONSE (the answer could not be read)' })
  async draft(@Param('id', ParseUUIDPipe) id: string, @Body() body: DraftRequestDto, @CurrentUser() user: RequestUser) {
    await this.service.checkRateLimit(user.id);
    return this.service.draft(id, body, user);
  }
}
