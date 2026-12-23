import { Body, Controller, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { CheckElementDto, CreateElementDto, ReplaceElementDto } from '../dto/elements.dto';
import { SourceChoice, assertMayNameConnection } from '../sources/source-choice';
import { ElementAuthoringService } from './element-authoring.service';
import { ElementCheckService } from './element-check.service';
import { parseModelVersion } from './semantic-model-elements.service';

const namesConnection = (body: { datasetSource?: SourceChoice }) => !!body.datasetSource && 'connectionId' in body.datasetSource;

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
      '`datasetSource` says where the table of a dataset is: `{ sourceKey }`, or `{ connectionId, database }`, which also needs connections:read. ' +
      'A connection or database the model does not have becomes a source of it in the same write; the connection must have been tested successfully and be able to list its tables. ' +
      'The new rows have origin `user`, `needs_review` and `not_checked`, also when a rejected element had the same key. No statement runs on the data source: check again after the save. ' +
      '422 carries `details.problems` with pointers inside the fragment (`/relationships/<i>` for a relationship of the dataset) and `details.documentProblems` with pointers into the model. ' +
      'Requires `semantic_models:write`; audited `semantic_model.element_created` (ids, kind, key and counts).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader(IF_MATCH)
  @ApiResponse({ status: 201, description: '{ modelVersion, element, fields, relationships }; the lists only for a dataset' })
  @ApiResponse({ status: 400, description: 'Invalid body, METRIC_SCOPE_NOT_SUPPORTED or UNKNOWN_SOURCE (details.keys)' })
  @ApiResponse({ status: 403, description: 'Missing semantic_models:write, or connections:read when datasetSource names a connection' })
  @ApiResponse({ status: 404, description: 'Model not found, DATASET_NOT_FOUND, or a new connection that does not exist' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, MODEL_EMPTY, or ELEMENT_EXISTS: the name is taken, or a dataset already uses the table' })
  @ApiResponse({ status: 422, description: 'MODEL_INVALID, OSSIE_SCHEMA_INVALID, SOURCE_REQUIRED (details.dataset) or SOURCE_NOT_DISCOVERABLE (details: { connectionId, reason })' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async create(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    assertMayNameConnection(user, namesConnection(body));
    return this.authoring.create(id, body, parseModelVersion(ifMatch), user.id);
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
      'It runs on the connection of the dataset; `datasetSource` names it for a dataset that is not stored yet (the `fragment` of a new dataset, or the `datasetFragment` of a relationship), as in the create body, and stores nothing. ' +
      'A relationship between two connections is proven on a sample of keys. A metric over two connections is `not_checked`. ' +
      '`warnings` (`plain_aggregate`, `rows_without_match`) never change the status. Nothing is stored. ' +
      'Requires `semantic_models:write`; 30 per user per minute; audited `semantic_model.candidate_checked` (ids, kind and outcome).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'The model version; 409 MODEL_VERSION_STALE when it is no longer current.' })
  @ApiResponse({ status: 200, description: '{ valid, problems, documentProblems, warnings, check: { status, reasonCode, evidence } | null }' })
  @ApiResponse({ status: 400, description: 'Invalid body (also datasetSource without an unsaved dataset) or UNKNOWN_SOURCE (details.keys)' })
  @ApiResponse({ status: 403, description: 'Missing semantic_models:write, or connections:read when datasetSource names a connection' })
  @ApiResponse({ status: 404, description: 'Model not found, ELEMENT_NOT_FOUND, DATASET_NOT_FOUND, or a new connection that does not exist' })
  @ApiResponse({ status: 422, description: 'SOURCE_REQUIRED (details.dataset): the unsaved dataset names a source the model does not have, or none can be told, and there is no datasetSource; or SOURCE_NOT_DISCOVERABLE (details: { connectionId, reason })' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, MODEL_EMPTY or ELEMENT_NOT_IN_MODEL' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS' })
  async check(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CheckElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    assertMayNameConnection(user, namesConnection(body));
    return this.checks.check(id, body, parseModelVersion(ifMatch), user.id);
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
  @ApiResponse({ status: 422, description: 'MODEL_INVALID, OSSIE_SCHEMA_INVALID, FIELDS_REMOVED, or SOURCE_REQUIRED for a source_key the model does not have' })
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
