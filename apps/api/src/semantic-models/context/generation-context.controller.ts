import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { UpdateGenerationContextDto } from '../dto/generation-context.dto';
import { parseModelVersion } from '../elements/semantic-model-elements.service';
import { GENERATION_CONTEXT_MAX_LENGTH } from './generation-context';
import { GenerationContextService } from './generation-context.service';

const VIEW_DESCRIPTION =
  '{ semanticModelId, context (string or null), length, createdBy: { id, name } | null, updatedBy: { id, name } | null, updatedAt, modelVersion }';

/** SMS.1 (#460): the generation context every AI run on a semantic model reads. */
@ApiTags('Semantic Models')
@Controller('semantic-models/:id/context')
export class GenerationContextController {
  constructor(private readonly service: GenerationContextService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({
    summary: 'Get the generation context of a semantic model (semantic_models:read)',
    description:
      'The text every AI run on the model reads with the run instructions (describe, relationships, metrics, verifier). ' +
      'Null when the model has none.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: VIEW_DESCRIPTION })
  @ApiResponse({ status: 404, description: 'Model not found' })
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }

  @Put()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Replace the generation context of a semantic model (semantic_models:write)',
    description:
      `Body { context } (at most ${GENERATION_CONTEXT_MAX_LENGTH} characters; trimmed; an empty string clears it). ` +
      'A change raises the model version; saving the same text changes nothing. ' +
      'Audited semantic_model.context_updated with ids and lengths only, never the text.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({
    name: 'If-Match',
    required: true,
    description: 'The model version (`modelVersion`) the change is based on. 409 MODEL_VERSION_STALE when it is no longer current, 428 when absent.',
  })
  @ApiResponse({ status: 200, description: `${VIEW_DESCRIPTION} plus changed (false when the text was already stored)` })
  @ApiResponse({ status: 400, description: 'Invalid body (context missing, not a string or too long), or an If-Match that is not a version' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async put(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateGenerationContextDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.put(id, body.context, parseModelVersion(ifMatch), userId);
  }
}
