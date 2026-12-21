import { Body, Controller, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { SuggestionsRequestDto } from '../dto/suggestions.dto';
import { GENERATION_CONTEXT_MAX_LENGTH } from '../context/generation-context';
import { SuggestionsService } from './suggestions.service';

/** SMS.2 (#461): AI suggestions of synonyms and descriptions for one dataset or field. */
@ApiTags('Semantic Models')
@Controller('semantic-models/:id/elements')
export class SuggestionsController {
  constructor(private readonly service: SuggestionsService) {}

  @Post(':elementId/suggestions')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Suggest synonyms or descriptions for a dataset or field (semantic_models:write)',
    description:
      `Body { target: synonyms|description, mode: grounded|creative (default grounded), context? (at most ${GENERATION_CONTEXT_MAX_LENGTH} characters; ` +
      'used instead of the saved generation context for this request only, "" for none), count? (synonyms 1-8, default 8; descriptions at most 3) }. ' +
      'One model call on the `suggest` phase of agentConfigs.semanticModel, with what the model already stores (names, labels, type, description, ' +
      'synonyms, profile counts, at most semanticModel.profiling.maxSampleValues sample values, neighbouring field names) and the context; ' +
      'the warehouse is not queried. Creative mode adds plausible business terms (kind creative) to the grounded ones. Code drops duplicates of the ' +
      'existing synonyms, the raw name and each other, and flags a synonym that another field (or dataset) already uses as its name, label or synonym ' +
      '(`conflict`). Never changes the model or the element. 30 per user per minute. The call is traced in llm_traces (traceId); audited ' +
      'semantic_model.suggestions_requested with ids, target, mode, counts and contextUsed only.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiResponse({
    status: 200,
    description:
      '{ suggestions: [{ text, kind: grounded|creative, reason, conflict?: { kind: dataset|field, name, matchedOn: name|label|synonym } }], ' +
      'contextUsed: model|override|none, traceId }',
  })
  @ApiResponse({ status: 400, description: 'Invalid body, or SUGGESTIONS_NOT_SUPPORTED for a relationship or metric' })
  @ApiResponse({ status: 404, description: 'Model or element not found' })
  @ApiResponse({ status: 409, description: 'ELEMENT_NOT_IN_MODEL (a rejected element) or MODEL_EMPTY' })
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
}
