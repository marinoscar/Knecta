import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { AvailableTablesQueryDto, DatasetFromTableDto } from '../dto/authoring-tables.dto';
import { assertMayNameConnection } from '../sources/source-choice';
import { AuthoringTablesService } from './authoring-tables.service';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { AvailableTablesSchema, DatasetFromTableSchema } from '../semantic-models.responses';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';

/** SMA.3 (#621): add a dataset from a table of the connection, without a model call. */
@ApiTag('MODEL_ELEMENTS')
@Controller('semantic-models/:id')
export class AuthoringTablesController {
  constructor(private readonly service: AuthoringTablesService) {}

  @Get('tables/available')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'List the tables that are not in the semantic model',
    description:
      'Reads the live catalog of one source of the model (`sourceKey`, default the first), or of a connection and database the model may not have yet, one schema at a time: `schemas` has every schema and whether the model uses it, `items` the tables and views of `schema` that no dataset has as its source. ' +
      '50 per page, at most 100. Requires `semantic_models:write`; 60 per user per minute; not audited.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'sourceKey', required: false, type: String, description: 'A source of the model' })
  @ApiQuery({ name: 'connectionId', required: false, type: String, description: 'Instead of sourceKey, with database; needs connections:read' })
  @ApiQuery({ name: 'database', required: false, type: String })
  @ApiQuery({ name: 'schema', required: false, type: String, description: 'Default: the first schema the model uses' })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Text in the table name' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiData(AvailableTablesSchema, { description: '{ schemas: [{ name, inModel }], schema, items: [{ schema, table, type: TABLE|VIEW, rowCountEstimate? }], total, page, pageSize, totalPages, database, databaseFixed }' })
  @ApiResponse({ status: 400, description: 'Invalid query, UNKNOWN_SOURCE (details.keys), or a connection type without schema discovery' })
  @ApiResponse({ status: 403, description: 'Missing semantic_models:write, or connections:read with connectionId; or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): you may not use a connection it needs' })
  @ApiResponse({ status: 422, description: 'SOURCE_NOT_DISCOVERABLE (details: { connectionId, reason }) for a connection the model does not have' })
  @ApiResponse({ status: 404, description: 'Model not found, SCHEMA_NOT_FOUND, or a connectionId that does not exist or that you have no access to' })
  @ApiResponse({ status: 409, description: 'MODEL_EMPTY' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' })
  @ApiResponse({ status: 503, description: 'CATALOG_UNAVAILABLE' })
  async available(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AvailableTablesQueryDto,
    @CurrentUser() user: RequestUser,
  ) {
    assertMayNameConnection(user, !!query.connectionId);
    await this.service.checkRateLimit('list', user.id);
    return this.service.listAvailable(id, query as any, user);
  }

  @Post('elements/from-table')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], access: { type: 'semantic_model', level: 'edit', param: 'id' } })
  @ApiOperation({
    summary: 'Build the dataset of a table without saving it',
    description:
      'Body { table: "schema.table", sourceKey? | connectionId? + database? }; without a source, the first one of the model. In a model with several sources the fragment names its `source_key`; send the same source as `datasetSource` when you save it. One field per column with its data type, time flag and comment; keys and the table comment from the catalog. The name is the table name, with the schema in front when it is taken. ' +
      '`relationships` holds the declared foreign keys, in both directions, whose other table is a dataset of the model and whose columns are all fields. ' +
      'Writes nothing, calls no model and reads no row; save the fragment with `POST elements`. Something that could not be read is in `warnings` (`table_comment_unreadable`, `unique_keys_unreadable`, `foreign_keys_unreadable`). ' +
      'Requires `semantic_models:write`; 60 per user per minute; not audited.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(DatasetFromTableSchema, { description: '{ fragment, warnings: [{ code, message }], relationships: [{ fragment, source: "foreign_key" }] }' })
  @ApiResponse({ status: 400, description: 'Invalid body, UNKNOWN_SOURCE (details.keys), or a connection type without schema discovery' })
  @ApiResponse({ status: 403, description: 'Missing semantic_models:write, or connections:read with connectionId; or CONNECTION_ACCESS_REQUIRED (details.sourceKeys): you may not use a connection it needs' })
  @ApiResponse({ status: 422, description: 'SOURCE_NOT_DISCOVERABLE (details: { connectionId, reason }) for a connection the model does not have' })
  @ApiResponse({ status: 404, description: 'Model not found, TABLE_NOT_FOUND, or a connectionId that does not exist or that you have no access to' })
  @ApiResponse({ status: 409, description: 'TABLE_IN_MODEL or MODEL_EMPTY' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' })
  @ApiResponse({ status: 503, description: 'CATALOG_UNAVAILABLE' })
  async fromTable(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DatasetFromTableDto,
    @CurrentUser() user: RequestUser,
  ) {
    assertMayNameConnection(user, !!body.connectionId);
    await this.service.checkRateLimit('fromTable', user.id);
    return this.service.datasetFromTable(id, body, user);
  }
}
