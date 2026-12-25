import { Body, Controller, Get, Headers, Param, Put } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { AcceptsLargeBody, LARGE_BODY_413, LARGE_BODY_DESCRIPTION } from '../../common/body-limit/large-body';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { UpdateGenerationContextDto } from '../dto/generation-context.dto';
import { parseModelVersion } from '../elements/semantic-model-elements.service';
import { GenerationContextService } from './generation-context.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { GenerationContextSchema, GenerationContextUpdatedSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

const VIEW_DESCRIPTION =
  '{ semanticModelId, context (the joined text of the parts, or null), parts: [{ id, kind: text|file, title, text, addedBy: { id, name } | null, addedAt }], length, createdBy: { id, name } | null, updatedBy: { id, name } | null, updatedAt, modelVersion }';

/** SMS.1 (#460): the generation context every AI run on a semantic model reads. */
@ApiTag('MODEL_CONTEXT')
@Controller('semantic-models/:id/context')
export class GenerationContextController {
  constructor(private readonly service: GenerationContextService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({
    summary: 'Get the generation context',
    description:
      'What every AI step on the model reads, whole and first in its prompt: an ordered list of parts, each a text or the text of a file. ' +
      '`context` is the text the AI gets: the parts separated by a blank line, a file preceded by a line with its name. Null when the model has none.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(GenerationContextSchema, { description: VIEW_DESCRIPTION })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }

  @Put()
  @RequestBudget()
  @AcceptsLargeBody()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Replace the generation context',
    description:
      'Body { parts: [{ id?, kind: text|file, title, text }] } (the whole list, in order), or { context } (one text). An empty list or text ' +
      'clears the context. A part with the id of a stored part keeps who added it and when. A text is stored as it is sent; a part with ' +
      `only white space is left out. ${LARGE_BODY_DESCRIPTION} ` +
      'A change raises the model version; saving the same context changes nothing. ' +
      'Audited semantic_model.context_updated with ids and lengths only, never the text.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The model version (`modelVersion`) the change is based on. 409 MODEL_VERSION_STALE when it is no longer current, 428 when absent.',
  })
  @ApiData(GenerationContextUpdatedSchema, { description: `${VIEW_DESCRIPTION} plus changed (false when the context was already stored)` })
  @ApiResponse({ status: 400, description: 'Invalid body (neither or both of parts and context, or a text that cannot be stored), or an If-Match that is not a version' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 503, description: 'BULK_TIMEOUT: the write took too long and nothing was changed' })
  async put(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateGenerationContextDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.put(id, body, parseModelVersion(ifMatch), userId);
  }
}
