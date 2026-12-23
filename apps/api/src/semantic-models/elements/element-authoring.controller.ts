import { Body, Controller, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { CheckElementDto, CreateElementDto, ReplaceElementDto } from '../dto/elements.dto';
import { ElementAuthoringService } from './element-authoring.service';
import { ElementCheckService } from './element-check.service';
import { parseModelVersion } from './semantic-model-elements.service';

const IF_MATCH = {
  name: 'If-Match',
  required: true,
  description: 'The model version (`modelVersion`) the change is based on. 409 MODEL_VERSION_STALE when it is no longer current; 428 when absent.',
};

/** SMA.2 (#620): add, replace and check one element of a semantic model. */
@ApiTags('Semantic Models')
@Controller('semantic-models/:id/elements')
export class ElementAuthoringController {
  constructor(
    private readonly authoring: ElementAuthoringService,
    private readonly checks: ElementCheckService,
  ) {}

  @Post()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Add a dataset, field, relationship or metric',
    description:
      '`fragment` is the Ossie 0.1.1 object of the element. `dataset` names the dataset of a field; a metric belongs to the model (400 METRIC_SCOPE_NOT_SUPPORTED with a `dataset`). ' +
      'A dataset can bring up to 20 `relationships`, each with the new dataset as `from` or `to`: all are stored in one write, or none. ' +
      'The new rows have origin `user`, `needs_review` and `not_checked`, also when a rejected element had the same key. No statement runs on the data source: check again after the save. ' +
      '422 carries `details.problems` with pointers inside the fragment (`/relationships/<i>` for a relationship of the dataset) and `details.documentProblems` with pointers into the model. ' +
      'Requires `semantic_models:write`; audited `semantic_model.element_created` (ids, kind, key and counts).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader(IF_MATCH)
  @ApiResponse({ status: 201, description: '{ modelVersion, element, fields, relationships }; the lists only for a dataset' })
  @ApiResponse({ status: 400, description: 'Invalid body or METRIC_SCOPE_NOT_SUPPORTED' })
  @ApiResponse({ status: 404, description: 'Model not found, or DATASET_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, MODEL_EMPTY, or ELEMENT_EXISTS: the name is taken, or a dataset already uses the table' })
  @ApiResponse({ status: 422, description: 'MODEL_INVALID or OSSIE_SCHEMA_INVALID' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async create(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser('id') userId: string,
  ) {
    return this.authoring.create(id, body, parseModelVersion(ifMatch), userId);
  }

  @Post('check')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Check an element before it is saved',
    description:
      'Puts the fragment into a copy of the model (`elementId` when it replaces a stored element) and returns its problems, as 200 with `valid: false`. ' +
      'When it is valid and `run` is not false, the read-only check of its kind runs: the table and columns of a dataset or field in the live catalog, the proof of a relationship ' +
      '(`datasetFragment` gives a side that is not saved yet), or the checks and dry run of a metric. A check that cannot run is `inconclusive`. ' +
      '`warnings` (`plain_aggregate`, `rows_without_match`) never change the status. Nothing is stored. ' +
      'Requires `semantic_models:write`; 30 per user per minute; audited `semantic_model.candidate_checked` (ids, kind and outcome).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'The model version; 409 MODEL_VERSION_STALE when it is no longer current.' })
  @ApiResponse({ status: 200, description: '{ valid, problems, documentProblems, warnings, check: { status, reasonCode, evidence } | null }' })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 404, description: 'Model not found, ELEMENT_NOT_FOUND or DATASET_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, MODEL_EMPTY or ELEMENT_NOT_IN_MODEL' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS' })
  async check(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CheckElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser('id') userId: string,
  ) {
    return this.checks.check(id, body, parseModelVersion(ifMatch), userId);
  }

  @Put(':elementId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Replace one element, its name included',
    description:
      'The row, its id and its review status stay. A new dataset name is followed in the relationships, a new field name in keys and relationship columns, and both, with a new source column, in the metric formulas ' +
      'that name them without doubt; a formula in doubt is left as it is and listed with `needsEdit: true`. ' +
      '`dependents[].change` is `rewritten`, `check_reset` (the check goes back to `not_checked`) or `none`. A changed join or formula has to be checked again. ' +
      'Business concept mappings and verified queries are not changed. A stored field missing from a dataset is 422 FIELDS_REMOVED: reject the field instead. ' +
      '`dryRun: true` returns the same with the current version and writes nothing. ' +
      'Requires `semantic_models:write`; audited `semantic_model.element_replaced` (ids, kind, old and new key).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiHeader(IF_MATCH)
  @ApiResponse({ status: 200, description: '{ modelVersion, element, dependents: [{ kind, key, change, needsEdit }] }' })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 404, description: 'Model not found, or ELEMENT_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, MODEL_EMPTY, ELEMENT_NOT_IN_MODEL or ELEMENT_EXISTS' })
  @ApiResponse({ status: 422, description: 'MODEL_INVALID, OSSIE_SCHEMA_INVALID or FIELDS_REMOVED' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async replace(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @Body() body: ReplaceElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser('id') userId: string,
  ) {
    return this.authoring.replace(id, elementId, body, parseModelVersion(ifMatch), userId);
  }
}
