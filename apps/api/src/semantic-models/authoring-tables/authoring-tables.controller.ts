import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { AvailableTablesQueryDto, DatasetFromTableDto } from '../dto/authoring-tables.dto';
import { AuthoringTablesService } from './authoring-tables.service';

/** SMA.3 (#621): add a dataset from a table of the connection, without a model call. */
@ApiTags('Semantic Models')
@Controller('semantic-models/:id')
export class AuthoringTablesController {
  constructor(private readonly service: AuthoringTablesService) {}

  @Get('tables/available')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'List the tables of the connection that are not in the semantic model',
    description:
      'Reads the live catalog of the model\'s database, one schema at a time: `schemas` has every schema and whether the model uses it, `items` the tables and views of `schema` that no dataset has as its source. ' +
      '50 per page, at most 100. Requires `semantic_models:write`; 60 per user per minute; not audited.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'schema', required: false, type: String, description: 'Default: the first schema the model uses' })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Text in the table name' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description: '{ schemas: [{ name, inModel }], schema, items: [{ schema, table, type: TABLE|VIEW, rowCountEstimate? }], total }',
  })
  @ApiResponse({ status: 400, description: 'Invalid query, or a connection type without schema discovery' })
  @ApiResponse({ status: 404, description: 'Model not found, or SCHEMA_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'MODEL_EMPTY' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' })
  @ApiResponse({ status: 503, description: 'CATALOG_UNAVAILABLE' })
  async available(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: AvailableTablesQueryDto,
    @CurrentUser('id') userId: string,
  ) {
    this.service.checkRateLimit('list', userId);
    return this.service.listAvailable(id, query as any);
  }

  @Post('elements/from-table')
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE] })
  @ApiOperation({
    summary: 'Build the dataset of a table from the catalog',
    description:
      'Body { table: "schema.table" }. One field per column with its data type, time flag and comment; keys and the table comment from the catalog. The name is the table name, with the schema in front when it is taken. ' +
      '`relationships` holds the declared foreign keys, in both directions, whose other table is a dataset of the model and whose columns are all fields. ' +
      'Writes nothing, calls no model and reads no row; save the fragment with `POST elements`. Something that could not be read is in `warnings` (`table_comment_unreadable`, `unique_keys_unreadable`, `foreign_keys_unreadable`). ' +
      'Requires `semantic_models:write`; 60 per user per minute; not audited.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({
    status: 200,
    description: '{ fragment, warnings: [{ code, message }], relationships: [{ fragment, source: "foreign_key" }] }',
  })
  @ApiResponse({ status: 400, description: 'Invalid body, or a connection type without schema discovery' })
  @ApiResponse({ status: 404, description: 'Model not found, or TABLE_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'TABLE_IN_MODEL or MODEL_EMPTY' })
  @ApiResponse({ status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' })
  @ApiResponse({ status: 503, description: 'CATALOG_UNAVAILABLE' })
  async fromTable(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DatasetFromTableDto,
    @CurrentUser('id') userId: string,
  ) {
    this.service.checkRateLimit('fromTable', userId);
    return this.service.datasetFromTable(id, body.table);
  }
}
