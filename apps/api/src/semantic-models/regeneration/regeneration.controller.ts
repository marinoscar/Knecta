import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { AcceptsLargeBody, LARGE_BODY_413, LARGE_BODY_DESCRIPTION } from '../../common/body-limit/large-body';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { CreateRegenerationRunDto } from '../dto/create-regeneration-run.dto';
import { parseModelVersion } from '../elements/semantic-model-elements.service';
import { SemanticModelRegenerationService } from './regeneration.service';

/** SMQ.16 (#324): regenerate part of a semantic model, and its schema drift. */
@ApiTags('Semantic Models')
@Controller('semantic-models')
export class SemanticModelRegenerationController {
  constructor(private readonly service: SemanticModelRegenerationService) {}

  @Post(':id/runs')
  @AcceptsLargeBody()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_GENERATE] })
  @ApiOperation({
    summary: 'Regenerate part of a semantic model (semantic_models:generate)',
    description:
      'Creates a pending run bound to the model; `POST /semantic-models/runs/:runId/stream` executes it. ' +
      'Body `{ scope: datasets | failed_tables | new_tables, datasets?, tables?, instructions?, includeMetrics?, contextMode?, context?, saveContext? }`. ' +
      'contextMode `model` (default) runs with the model generation context; `override` runs with `context` (required, ' +
      'may be empty) for this run only, and `saveContext: true` also saves it to the model (audited semantic_model.context_updated, raises the ' +
      'model version). The run stores the context and the one-off instructions together in `instructions` (context first). ' +
      'The run regenerates only the tables in scope and merges the result into the model: accepted or edited elements ' +
      'are kept (the new version becomes a proposal), rejected elements stay rejected, elements of other datasets are ' +
      'not touched. Audited `semantic_models:run:create` (ids and counts). ' +
      LARGE_BODY_DESCRIPTION,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'Optional model version; 409 MODEL_VERSION_STALE when it is no longer current' })
  @ApiResponse({ status: 201, description: 'The pending run (with `plan`: the scope)' })
  @ApiResponse({ status: 400, description: 'Invalid body, UNKNOWN_DATASETS, DATASET_WITHOUT_TABLE or NOT_FAILED_TABLES (details.keys)' })
  @ApiResponse({ status: 413, description: LARGE_BODY_413 })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({
    status: 409,
    description: 'MODEL_VERSION_STALE, MODEL_EMPTY, RUN_IN_PROGRESS (details.runId), NO_FAILED_TABLES or TABLES_IN_MODEL (details.keys)',
  })
  async createRun(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateRegenerationRunDto,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
  ) {
    return this.service.createRun(id, body as any, userId, parseModelVersion(ifMatch));
  }

  @Get(':id/drift')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ] })
  @ApiOperation({
    summary: 'Compare a semantic model with the live catalog (semantic_models:read)',
    description:
      'New tables in the model schemas, removed tables, new columns, removed columns and changed column types. ' +
      'Read-only catalog listings, no model call. A listing that fails is reported inconclusive with a reason code.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'The drift report' })
  @ApiResponse({ status: 404, description: 'Model not found' })
  @ApiResponse({ status: 409, description: 'MODEL_EMPTY' })
  async drift(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.drift(id);
  }
}
