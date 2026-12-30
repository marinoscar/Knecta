import { Body, Controller, Headers, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { DatasetQueryCheckService } from '../dataset-queries/dataset-query-check.service';
import { CheckElementDto, CreateElementDto, DatasetFromQueryDto, ReplaceElementDto } from '../dto/elements.dto';
import { assertMayNameConnection, namesConnection } from '../sources/source-choice';
import { ElementAuthoringService } from './element-authoring.service';
import { ElementCheckService } from './element-check.service';
import { parseModelVersion } from './semantic-model-elements.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { CreatedElementSchema, CreatedQueryDatasetSchema, ElementCheckResultSchema, ReplacedElementSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

const IF_MATCH = {
  name: 'If-Match',
  required: true,
  description: 'The model version (`modelVersion`) the change is based on. 409 MODEL_VERSION_STALE when it is no longer current; 428 when absent.',
};

/** SMA.2 (#620): add, replace and check one element of a semantic model. */
@ApiTag('MODEL_ELEMENTS')
@Controller('semantic-models/:id/elements')
export class ElementAuthoringController {
  constructor(
    private readonly authoring: ElementAuthoringService,
    private readonly checks: ElementCheckService,
    private readonly queryChecks: DatasetQueryCheckService,
  ) {}

  @Post()
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Add a dataset, field, relationship or metric',
    description:
      '`fragment` is the Ossie 0.1.1 object of the element. `dataset` names the dataset of a field; a metric belongs to the model (400 METRIC_SCOPE_NOT_SUPPORTED with a `dataset`). ' +
      'A dataset can bring up to 20 `relationships`, each with the new dataset as `from` or `to`: all are stored in one write, or none. ' +
      '`datasetSource` says where the table of a dataset is: `{ sourceKey }`, or `{ connectionId, database }`, which also needs connections:read. ' +
      'A connection or database the model does not have becomes a source of it in the same write; the connection must have been tested successfully and be able to list its tables. ' +
      'The new rows have origin `user`, `needs_review` and `not_checked`, also when a rejected element had the same key. No statement runs on the data source: check again after the save. ' +
      '422 carries `details.problems` with pointers inside the fragment (`/relationships/<i>` for a relationship of the dataset) and `details.documentProblems` with pointers into the model. ' +
      'A dataset whose `source` is a query is taken when the read-only rules pass and it has a `primary_key` (no connection is opened): 422 QUERY_NOT_READ_ONLY or QUERY_TABLE_NOT_FOUND with `details.problems`, PRIMARY_KEY_REQUIRED; 403 QUERY_DATASETS_DISABLED. ' +
      'For such a dataset `datasetSource` may be `{ sourceKey }` of a source the model has, which is the one source its query reads (as `source_keys: [key]` in the fragment); a connection, or a fragment that states another source, is 422 QUERY_DATASET_SOURCE_NOT_ALLOWED: ' +
      '`POST elements/from-query` takes a connection, since it runs the query there before it stores the dataset. ' +
      'Requires `semantic_models:write`; audited `semantic_model.element_created` (ids, kind, key and counts; `sourceKind: "query"` for a query dataset, never the query).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader(IF_MATCH)
  @ApiData(CreatedElementSchema, { status: 201, description: '{ modelVersion, element, fields, relationships }; the lists only for a dataset' })
  @ApiResponse({ status: 400, description: 'Invalid body, METRIC_SCOPE_NOT_SUPPORTED or UNKNOWN_SOURCE (details.keys)' })
  @ApiResponse({ status: 403, description: 'Missing semantic_models:write, or connections:read when datasetSource names a connection; or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): it changes more than texts of a dataset whose connection you may not use' })
  @ApiResponse({ status: 404, description: 'Model not found, DATASET_NOT_FOUND, or a connection of datasetSource that does not exist or that you have no access to' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, MODEL_EMPTY, or ELEMENT_EXISTS: the name is taken, or a dataset already uses the table, or the same query on the same source' })
  @ApiResponse({
    status: 422,
    description:
      'MODEL_INVALID, OSSIE_SCHEMA_INVALID, SOURCE_REQUIRED (details.dataset) or SOURCE_NOT_DISCOVERABLE (details: { connectionId, reason }); ' +
      'for a query dataset QUERY_NOT_READ_ONLY, QUERY_TABLE_NOT_FOUND or PRIMARY_KEY_REQUIRED',
  })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async create(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    assertMayNameConnection(user, namesConnection(body));
    return this.authoring.create(id, body, parseModelVersion(ifMatch), user);
  }

  @Post('from-query')
  @RequestBudget()
  @ApiTag('DATASET_QUERIES')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Add a dataset whose source is a query',
    description:
      'Body { sql, name, sourceKeys?, datasetSource?, primaryKey }. ' +
      '`datasetSource` instead of `sourceKeys` names the one source of the query: `{ sourceKey }`, or `{ connectionId, database }`, which also needs `connections:read` and may be a connection the model does not have yet: it is then stored as a source in the same write as the dataset, with the keys of the other datasets, or nothing is. A pair the model already reads is that source. ' +
      'Where the model reads every database of that connection, the query names the database asked for in front of every table (`database.schema.table`): one that names none is 503 CONNECTION_UNAVAILABLE (`database_unknown`), one of another database 422 QUERY_TABLE_NOT_FOUND. ' +
      'The dataset holds the query and `source_keys`, never a connection. The query test (`POST dataset-queries/test`) runs here, on the server: a result the client holds is never taken. ' +
      'When it passes, one dataset is stored: a field per result column (name, data type, the column as its expression), the query as its `source`, the Knecta extension values `source_kind: "query"` and `source_keys`, ' +
      'origin `user` and `needs_review`. A query declares no key, so `primaryKey` (result columns) is required. ' +
      'The new dataset is then checked (every column, the key unique and not null, one row read each, read-only) and the row is stored with that outcome: ' +
      'a key that is not unique does not stop the create (`check.reasonCode` KEY_NOT_UNIQUE or KEY_HAS_NULLS, also in `warnings`), and the row keeps and shows that result. Nothing here stops a person from accepting the dataset on its own; ' +
      'a filtered bulk accept leaves out a dataset whose check failed unless `includeFailedChecks` is set. ' +
      'Requires `semantic_models:write`; counts toward the 20 query tests per user per minute; audited `semantic_model.dataset_query_tested` and `semantic_model.element_created` with `sourceKind: "query"` (and `sourcesAdded` with a new source), never the query.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader(IF_MATCH)
  @ApiData(CreatedQueryDatasetSchema, { status: 201, description: '{ modelVersion, element, fields, relationships: [], fragment, warnings: [{ code, message }], check: { status, reasonCode, evidence } }' })
  @ApiResponse({ status: 400, description: 'Invalid body (also `sourceKeys` and `datasetSource` together), or UNKNOWN_SOURCE (details.keys): `datasetSource` names a key the model does not have' })
  @ApiResponse({ status: 403, description: 'QUERY_DATASETS_DISABLED, no `semantic_models:write`, or no `connections:read` when `datasetSource` names a connection; or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): you may not use a connection it needs' })
  @ApiResponse({ status: 404, description: 'Model not found, or a connection of datasetSource that does not exist or that you have no access to' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, MODEL_EMPTY, MODEL_SOURCE_MISSING (the model has datasets and no source), or ELEMENT_EXISTS: the name is taken, or a query dataset has the same query on the same source (comments and white space aside; the same query on another connection is another dataset)' })
  @ApiResponse({
    status: 422,
    description:
      'PRIMARY_KEY_REQUIRED (none given, or a name that is no result column); QUERY_NOT_READ_ONLY, QUERY_TABLE_NOT_FOUND or QUERY_FAILS with `details.problems` (the test was blocked or failed); ' +
      'QUERY_TOO_LONG, SOURCE_REQUIRED, SOURCE_NOT_FOUND, SOURCE_NOT_DISCOVERABLE; MODEL_INVALID or OSSIE_SCHEMA_INVALID',
  })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED (details.retryAfterSeconds)' })
  @ApiResponse({ status: 503, description: 'CONNECTION_UNAVAILABLE: the test was inconclusive, nothing is created' })
  async createFromQuery(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DatasetFromQueryDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    assertMayNameConnection(user, namesConnection(body));
    await this.queryChecks.checkRateLimit(user.id);
    return this.authoring.createFromQuery(id, body, parseModelVersion(ifMatch), user);
  }

  @Post('check')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Check an element before it is saved',
    description:
      'Puts the fragment into a copy of the model (`elementId` when it replaces a stored element) and returns its problems, as 200 with `valid: false`. ' +
      'When it is valid and `run` is not false, the read-only check of its kind runs: the table and columns of a dataset or field in the live catalog, the proof of a relationship ' +
      '(`datasetFragment` gives a side that is not saved yet), or the checks and dry run of a metric. A check that cannot run is `inconclusive`. ' +
      'After a dry run that passed, rows are counted: a join that repeats rows of the dataset the metric measures is `failed` with `fan_out`, and a text the formula filters on that its column does not hold is `inconclusive` with `filter_value_unknown`. ' +
      'It runs on the connection of the dataset; `datasetSource` names it for a dataset that is not stored yet (the `fragment` of a new dataset, or the `datasetFragment` of a relationship), as in the create body, and stores nothing. ' +
      'For a query dataset it is the one source its query reads, also a connection the model does not have yet; a fragment that states another in `source_keys` is 422 QUERY_DATASET_SOURCE_NOT_ALLOWED. ' +
      'Where the model reads every database of that connection, the query names the database asked for in front of every table (`database.schema.table`): otherwise the check, or the proof of the relationship, is not run on it (`database_unknown`, QUERY_TABLE_NOT_FOUND). ' +
      'A relationship between two connections is proven on a sample of keys. A metric over two connections is `not_checked`. ' +
      '`warnings` (`plain_aggregate`, `rows_without_match`) never change the status. Nothing is stored. ' +
      'A dataset whose `source` is a query is checked against the query instead of the catalog: the read-only rules (a refused query is `valid: false` with `check.reasonCode` QUERY_NOT_READ_ONLY, and no connection is opened), ' +
      'the tables (QUERY_TABLE_NOT_FOUND), a zero-row run (QUERY_FAILS), every field\'s column in the result (QUERY_COLUMN_MISSING) with a type that fits (QUERY_TYPE_MISMATCH), ' +
      'and the primary key without a duplicate (KEY_NOT_UNIQUE) and without a null (KEY_HAS_NULLS). ' +
      'A relationship with a query dataset at either end is proved over the query in place of a table, and the dry run of a metric reads it the same way, with the same measures and reason codes, in the read-only session. ' +
      'When the stored query no longer passes the read-only rules nothing is sent: `inconclusive` with QUERY_NOT_READ_ONLY. A query dataset over several sources is read in DuckDB: each of its tables on its own connection, at most `dataAgent.research.intermediateRowCap` rows (a table over that is `inconclusive` with `input_too_large`, nothing is joined); a relationship with such a dataset is proven on sampled keys, as one between connections. A metric that mixes such a dataset with a table of a connection is `inconclusive` with QUERY_DATASET_NOT_SUPPORTED_YET. ' +
      'Requires `semantic_models:write`; 30 per user per minute; audited `semantic_model.candidate_checked` (ids, kind and outcome).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiHeader({ name: 'If-Match', required: false, description: 'The model version; 409 MODEL_VERSION_STALE when it is no longer current.' })
  @ApiData(ElementCheckResultSchema, { description: '{ valid, problems, documentProblems, warnings, check: { status, reasonCode, evidence } | null }' })
  @ApiResponse({ status: 400, description: 'Invalid body (also datasetSource without an unsaved dataset) or UNKNOWN_SOURCE (details.keys)' })
  @ApiResponse({ status: 403, description: 'QUERY_DATASETS_DISABLED for a query dataset, missing semantic_models:write, or connections:read when datasetSource names a connection; or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): you may not use a connection it needs' })
  @ApiResponse({ status: 404, description: 'Model not found, ELEMENT_NOT_FOUND, DATASET_NOT_FOUND, or a connection of datasetSource that does not exist or that you have no access to' })
  @ApiResponse({ status: 422, description: 'SOURCE_REQUIRED (details.dataset): the unsaved dataset names a source the model does not have, or none can be told, and there is no datasetSource; SOURCE_NOT_DISCOVERABLE (details: { connectionId, reason }); or QUERY_DATASET_SOURCE_NOT_ALLOWED' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, MODEL_EMPTY or ELEMENT_NOT_IN_MODEL' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS' })
  async check(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CheckElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    assertMayNameConnection(user, namesConnection(body));
    return this.checks.check(id, body, parseModelVersion(ifMatch), user);
  }

  @Put(':elementId')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Replace one element, its name included',
    description:
      'The row, its id and its review status stay. A new dataset name is followed in the relationships, a new field name in keys and relationship columns, and both, with a new source column, in the metric formulas ' +
      'that name them without doubt; a formula in doubt is left as it is and listed with `needsEdit: true`. ' +
      '`dependents[].change` is `rewritten`, `check_reset` (the check goes back to `not_checked`) or `none`. A changed join or formula has to be checked again. ' +
      'Business concept mappings and verified queries are not changed. A stored field missing from a dataset is 422 FIELDS_REMOVED: reject the field instead. ' +
      '`dryRun: true` returns the same with the current version and writes nothing. ' +
      'A dataset whose `source` is a query follows the rules of a create. When its query changes, the columns of the new result are read first (a zero-row run, read-only): a field whose column is gone is 409 QUERY_DROPS_FIELDS ' +
      '(`details.fields`, `details.dependents`), unless the fragment leaves that field out; a query that fails is 422 QUERY_FAILS or QUERY_TABLE_NOT_FOUND, and one that cannot be run 503 CONNECTION_UNAVAILABLE. Also on a dry run. ' +
      'A replace that runs this counts toward the 20 query tests per user per minute (429 RATE_LIMITED); one that keeps the query runs nothing and is not counted. ' +
      'A changed query or primary key sets the stored check of the dataset back to `not_checked` (the key is not proven again here: check the dataset); a replace that changes neither keeps it. ' +
      'Requires `semantic_models:write`; audited `semantic_model.element_replaced` (ids, kind, old and new key; `sourceKind: "query"` for a query dataset).',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'elementId', type: String, format: 'uuid' })
  @ApiHeader(IF_MATCH)
  @ApiData(ReplacedElementSchema, { description: '{ modelVersion, element, dependents: [{ kind, key, change, needsEdit }] }' })
  @ApiResponse({ status: 400, description: 'Invalid body' })
  @ApiResponse({ status: 404, description: 'Model not found, or ELEMENT_NOT_FOUND' })
  @ApiResponse({ status: 403, description: 'QUERY_DATASETS_DISABLED for a query dataset, or no `semantic_models:write`; or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): it changes more than texts of a dataset whose connection you may not use' })
  @ApiResponse({ status: 409, description: 'MODEL_VERSION_STALE, MODEL_EMPTY, ELEMENT_NOT_IN_MODEL, ELEMENT_EXISTS or QUERY_DROPS_FIELDS' })
  @ApiResponse({
    status: 422,
    description:
      'MODEL_INVALID, OSSIE_SCHEMA_INVALID, FIELDS_REMOVED, or SOURCE_REQUIRED for a source_key the model does not have; ' +
      'for a query dataset QUERY_NOT_READ_ONLY, QUERY_TABLE_NOT_FOUND, QUERY_FAILS or PRIMARY_KEY_REQUIRED',
  })
  @ApiResponse({ status: 503, description: 'CONNECTION_UNAVAILABLE: the new query could not be run, nothing is written' })
  @ApiResponse({ status: 428, description: 'If-Match missing' })
  async replace(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('elementId', ParseUUIDPipe) elementId: string,
    @Body() body: ReplaceElementDto,
    @Headers('if-match') ifMatch: string | undefined,
    @CurrentUser() user: RequestUser,
  ) {
    return this.authoring.replace(id, elementId, body, parseModelVersion(ifMatch), user);
  }
}
