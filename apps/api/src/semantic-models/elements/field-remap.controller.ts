import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { RemapFieldDto } from '../dto/elements.dto';
import { DatasetQueryCheckService } from '../dataset-queries/dataset-query-check.service';
import { DatasetColumnsService } from './dataset-columns.service';
import { FieldRemapService } from './field-remap.service';
import { parseModelVersion } from './semantic-model-elements.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { DatasetColumnsSchema, FieldRemapResultSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

/** OD.16 (#584): follow a renamed column without generating the dataset again. */
@ApiTag('MODEL_ELEMENTS')
@Controller('semantic-models/:id/elements')
export class FieldRemapController {
  constructor(
    private readonly service: FieldRemapService,
    private readonly columns: DatasetColumnsService,
    private readonly queryChecks: DatasetQueryCheckService,
  ) {}

  @Get(':elementId/columns')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'List the columns behind a dataset',
    description:
      'For "Add from columns" and the remap of a field. A table dataset answers the live columns of its table, read from the catalog. ' +
      'A dataset whose `source` is a query (`sourceKind: "query"`) answers the columns and types of the result of its query, by a run of zero rows in the read-only session: no row is read. ' +
      'That answer is remembered per model version (`cached: true` on a later read; at most 10 minutes), so only a read that runs the query counts toward the 20 query tests per user per minute (429 RATE_LIMITED). ' +
      'While datasets from a query are switched off a query dataset is refused with 403 QUERY_DATASETS_DISABLED, a remembered answer included; a table dataset is still read. ' +
      'Names and types only, never a value. Requires `semantic_models:write`; not audited.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid', description: 'A dataset element' })
  @ApiData(DatasetColumnsSchema, { description: '{ modelVersion, dataset, sourceKind: table|query, columns: [{ name, dataType }], cached }' })
  @ApiResponse({ status: 400, description: 'NOT_A_DATASET' })
  @ApiResponse({ status: 403, description: 'QUERY_DATASETS_DISABLED, for a query dataset while datasets from a query are switched off; or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): you may not use a connection it needs' })
  @ApiResponse({ status: 404, description: 'Model not found, or ELEMENT_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'ELEMENT_NOT_IN_MODEL' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED' })
  @ApiResponse({ status: 503, description: 'CATALOG_UNAVAILABLE with `details.reason`: the columns could not be read (for a query dataset, the reason code of its check)' })
  async datasetColumns(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.columns.ofElement(id, elementId, user, () => this.queryChecks.checkRateLimit(user.id));
  }

  @Post(':elementId/remap')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Point a field at another column of its table',
    description:
      'Reads the live columns of the table (names and types, never a value), then changes the source column and the stored type of the field; its name, label, description, synonyms and review status stay, and it is marked edited. ' +
      'Relationships and concept mappings name the field, so they follow. A metric names the column in its formula, so the formula is rewritten in the same write; one that cannot be rewritten safely is left as it is, with `needsEdit: true`. The relationships and metrics go back to `not_checked`. ' +
      'Computed fields that use this field are listed in `dependents.fields` and not changed. Verified queries hold literal SQL: they are listed and not changed (`unread: true` when the SQL could not be read with certainty and holds the column name). ' +
      'Rejected elements and regenerated versions waiting for a decision keep the old column. ' +
      '`concepts` and `verifiedQueries` come from every ontology on the model and are empty without `ontologies:read`; `conceptCount` and `verifiedQueryCount` are always given. ' +
      '`dryRun: true` returns the same and writes nothing; If-Match is then optional, but a stale one is 409. ' +
      'Requires `semantic_models:write`; audited `semantic_model.field_remapped` (ids and dataset, field and column names).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiHeader({
    name: 'If-Match',
    required: false,
    description: 'The model version (`modelVersion`) the change is based on. 409 MODEL_VERSION_STALE when it is no longer current; 428 when absent, except on a dry run.',
  })
  @ApiData(FieldRemapResultSchema, { description: '{ modelVersion, field, from, to, typeFrom, typeTo, typeChange, dependents: { relationships, metrics, fields, concepts, conceptCount, verifiedQueries, verifiedQueryCount } }' })
  @ApiResponse({ status: 400, description: 'Invalid body, NOT_A_FIELD, COMPUTED_FIELD or COLUMN_UNCHANGED' })
  @ApiResponse({ status: 404, description: 'Model not found, or ELEMENT_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, ELEMENT_NOT_IN_MODEL, COLUMN_NOT_FOUND or COLUMN_IN_USE' })
  @ApiResponse({ status: 422, description: 'TYPE_INCOMPATIBLE, or the document would not be valid' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 503, description: 'CATALOG_UNAVAILABLE: the columns could not be read, or BULK_TIMEOUT: the write took too long; nothing was changed' })
  async remap(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @Body() body: RemapFieldDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    return this.service.remap(id, elementId, body as any, parseModelVersion(ifMatch), {
      id: user.id,
      roles: user.roles,
      canReadOntologies: user.permissions.includes(PERMISSIONS.ONTOLOGIES_READ),
    });
  }
}
