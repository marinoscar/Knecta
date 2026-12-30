import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { CatalogService } from './catalog.service';
import {
  CATALOG_TABLE_TYPES,
  CatalogColumnsQueryDto,
  CatalogConnectionsQueryDto,
  CatalogTablesQueryDto,
  CatalogTreeQueryDto,
  ResolveTablesDto,
} from './dto/catalog.dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { CatalogConnectionItemSchema, CatalogTablesPageSchema, CatalogTreeSchema, ResolvedTablesSchema } from './catalog.responses';
import { ColumnInfoSchema } from '../connections/connections.responses';
import { RequestBudget } from '../common/decorators/request-budget.decorator';

const COMMON = 'Requires `connections:read`; 120 catalog requests per user per minute; not audited.';
const TOO_MANY = { status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' };
const UNKNOWN = { status: 404, description: 'Connection not found, or DATABASE_NOT_FOUND' };
const NOT_DISCOVERABLE = { status: 422, description: 'SOURCE_NOT_DISCOVERABLE (details.connectionId, details.reason)' };
const UNAVAILABLE = { status: 503, description: 'CATALOG_UNAVAILABLE (details.reason: permission_denied, discovery_failed or timeout)' };

/** #640: browse and search the tables of every connection. Read-only; never a data value. */
@ApiTag('CATALOG')
@Controller('catalog')
export class CatalogController {
  constructor(private readonly service: CatalogService) {}

  @Get('connections')
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({
    summary: 'List the connections tables can be picked from',
    description:
      'By name. `capabilities.discovery` false: Knecta cannot list the tables of this type. `tableCountEstimate` is there only when the whole connection was listed in the last 5 minutes: this route reads no data source. ' +
      COMMON,
  })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Text in the connection name' })
  @ApiQuery({ name: 'kind', required: false, enum: ['warehouse', 'files'] })
  @ApiData(CatalogConnectionItemSchema.array(), { description: '[{ id, name, dbType, kind: warehouse|files, databaseName, capabilities: { discovery }, lastTestedAt, tableCountEstimate? }]' })
  @ApiResponse(TOO_MANY)
  async connections(@Query() query: CatalogConnectionsQueryDto, @CurrentUser('id') userId: string) {
    await this.service.checkRateLimit(userId);
    return this.service.listConnections(query as any);
  }

  @Get('connections/:id/tree')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({
    summary: 'List the databases of a connection, or the schemas of one database',
    description:
      'Without `database`: every database the login can read, with `default: true` on the one saved on the connection. When they cannot be listed, a connection with a saved database answers that one alone (`listing.status: saved_only`, with the reason). With `database`, saved or not: its schemas with their number of tables and views; `tableCount` is null, with `reason`, for a schema that could not be listed within 8 seconds. ' +
      COMMON,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'database', required: false, type: String })
  @ApiQuery({ name: 'refresh', required: false, type: Boolean, description: 'Read again what is in memory (5 minutes)' })
  @ApiData(CatalogTreeSchema, { description: '{ databases: [{ name, default? }], listing: { status: complete|saved_only, reason? } }, or { database, schemas: [{ name, tableCount, reason? }] }' })
  @ApiResponse(UNKNOWN)
  @ApiResponse(NOT_DISCOVERABLE)
  @ApiResponse(TOO_MANY)
  @ApiResponse(UNAVAILABLE)
  async tree(@Param('id', ParseUUIDPipe) id: string, @Query() query: CatalogTreeQueryDto, @CurrentUser('id') userId: string) {
    await this.service.checkRateLimit(userId);
    return this.service.tree(id, query as any);
  }

  @Get('tables')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({
    summary: 'Search the tables of one or more connections',
    description:
      'One sorted, paged list over all connections named. Needs `q`, `database` or `schema`. Without `database`, a connection with a saved database is searched in that one only; with it, in any database its login can read (404 when no connection has it). Each connection has 8 seconds: one that fails or runs out of time is in `partial`, and `items` holds what was read of it. ' +
      'Listings are kept in memory for 5 minutes. ' +
      COMMON,
  })
  @ApiQuery({ name: 'connectionIds', type: String, isArray: true, required: true, description: 'Repeat for several (at most 20)' })
  @ApiQuery({ name: 'database', required: false, type: String })
  @ApiQuery({ name: 'schema', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Text in the table name' })
  @ApiQuery({ name: 'type', required: false, enum: CATALOG_TABLE_TYPES })
  @ApiQuery({ name: 'sort', required: false, enum: ['name', 'rows'], description: '`rows`: most first, unknown last' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: 'Default 50, at most 100' })
  @ApiQuery({ name: 'refresh', required: false, type: Boolean, description: 'Read again what is in memory' })
  @ApiData(CatalogTablesPageSchema, { description: '{ items: [{ connectionId, connectionName, dbType, database, schema, name, type: table|view|files, rowCountEstimate?, columnCount?, comment? }], total, page, pageSize, totalPages, partial: [{ connectionId, reason: timeout|permission_denied|discovery_failed }] }' })
  @ApiResponse({ status: 400, description: 'Invalid query, or none of `q`, `database` and `schema`' })
  @ApiResponse(UNKNOWN)
  @ApiResponse(NOT_DISCOVERABLE)
  @ApiResponse(TOO_MANY)
  async tables(@Query() query: CatalogTablesQueryDto, @CurrentUser('id') userId: string) {
    await this.service.checkRateLimit(userId);
    return this.service.listTables(query as any);
  }

  @Post('tables/resolve')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({
    summary: 'List every table a filter matches',
    description:
      'For "Select all": body { filter: { connectionIds, database?, schema?, q?, type? } }, the filter of `GET /catalog/tables`. At most 2,000 tables. Writes nothing. ' + COMMON,
  })
  @ApiBody({ type: ResolveTablesDto })
  @ApiData(ResolvedTablesSchema, { description: '{ items: [{ connectionId, database, schema, table, type, rowCountEstimate?, columnCount? }], total, partial }' })
  @ApiResponse({ status: 400, description: 'Invalid filter' })
  @ApiResponse(UNKNOWN)
  @ApiResponse({ status: 422, description: 'SELECTION_TOO_LARGE (details.total, details.max) or SOURCE_NOT_DISCOVERABLE' })
  @ApiResponse(TOO_MANY)
  async resolve(@Body() body: ResolveTablesDto, @CurrentUser('id') userId: string) {
    await this.service.checkRateLimit(userId);
    return this.service.resolveTables(body.filter as any);
  }

  @Get('tables/columns')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({ summary: 'List the columns of a table', description: `The database is any the login can read, saved on the connection or not. Schema and table are matched exactly. ${COMMON}` })
  @ApiQuery({ name: 'connectionId', type: String, format: 'uuid', required: true })
  @ApiQuery({ name: 'database', type: String, required: true })
  @ApiQuery({ name: 'schema', type: String, required: true })
  @ApiQuery({ name: 'table', type: String, required: true })
  @ApiData(ColumnInfoSchema.array(), { description: 'The columns, as `GET /connections/{id}/databases/{db}/schemas/{schema}/tables/{table}/columns` gives them' })
  @ApiResponse({ status: 400, description: 'Invalid query' })
  @ApiResponse(UNKNOWN)
  @ApiResponse(NOT_DISCOVERABLE)
  @ApiResponse(TOO_MANY)
  @ApiResponse(UNAVAILABLE)
  async columns(@Query() query: CatalogColumnsQueryDto, @CurrentUser('id') userId: string) {
    await this.service.checkRateLimit(userId);
    return this.service.listColumns(query as any);
  }
}
