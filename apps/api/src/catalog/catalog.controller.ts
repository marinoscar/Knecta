import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { CatalogService } from './catalog.service';
import { CatalogUsageService } from './catalog-usage.service';
import {
  CATALOG_TABLE_TYPES,
  CatalogColumnsQueryDto,
  CatalogConnectionsQueryDto,
  CatalogTablesQueryDto,
  CatalogTreeQueryDto,
  CatalogUsageQueryDto,
  ResolveTablesDto,
  ResolveTablesQueryDto,
} from './dto/catalog.dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { CatalogConnectionItemSchema, CatalogTablesPageSchema, CatalogTreeSchema, CatalogUsageSchema, ResolvedTablesSchema } from './catalog.responses';
import { ColumnInfoSchema } from '../connections/connections.responses';
import { RequestBudget } from '../common/decorators/request-budget.decorator';

const COMMON = 'Requires `connections:read`; 120 catalog requests per user per minute; not audited.';
const NOT_BEFORE = {
  name: 'notBefore',
  required: false,
  type: String,
  format: 'date-time',
  description: 'The `readAt` of an earlier answer: what is in memory from before it is read again. An instant in the future counts as now',
};
const TOO_MANY = { status: 429, description: 'TOO_MANY_REQUESTS (details.retryAfterSeconds)' };
const UNKNOWN = { status: 404, description: 'Connection not found, or you have no access to it; or DATABASE_NOT_FOUND' };
const NOT_DISCOVERABLE = { status: 422, description: 'SOURCE_NOT_DISCOVERABLE (details.connectionId, details.reason: no_discovery or unity_catalog_required)' };
const UNAVAILABLE = { status: 503, description: 'CATALOG_UNAVAILABLE (details.reason: permission_denied, discovery_failed, timeout or no_warehouse)' };

/** #640: browse and search the tables of every connection. Read-only; never a data value. */
@ApiTag('CATALOG')
@Controller('catalog')
export class CatalogController {
  constructor(
    private readonly service: CatalogService,
    private readonly usageService: CatalogUsageService,
  ) {}

  @Get('connections')
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'List the connections tables can be picked from',
    description:
      'Those you have access to, by name. `capabilities.discovery` false: Knecta cannot list the tables of this type. `tableCountEstimate` is there only when all its tables were counted or listed in the last 5 minutes: this route reads no data source. ' +
      COMMON,
  })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Text in the connection name' })
  @ApiQuery({ name: 'kind', required: false, enum: ['warehouse', 'files'] })
  @ApiData(CatalogConnectionItemSchema.array(), { description: '[{ id, name, dbType, kind: warehouse|files, databaseName, capabilities: { discovery }, lastTestedAt, tableCountEstimate? }]' })
  @ApiResponse(TOO_MANY)
  async connections(@Query() query: CatalogConnectionsQueryDto, @CurrentUser() user: RequestUser) {
    await this.service.checkRateLimit(user.id);
    return this.service.listConnections(query as any, user);
  }

  @Get('connections/:id/tree')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: { type: 'connection', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'List the databases of a connection, or the schemas of one database',
    description:
      'One page of names, 50 by default. Without `database`: every database the login can read, with `default: true` on the one saved on the connection. When they cannot be listed, a connection with a saved database answers that one alone (`listing.status: saved_only`, with the reason). With `database`, saved or not: its schemas with their number of tables and views; `tableCount` is null, with `reason`, when the tables could not be counted within 15 seconds, or not without a running warehouse (`no_warehouse`). ' +
      COMMON,
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiQuery({ name: 'database', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Text in the name of the database or schema' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: 'Default 50, at most 100' })
  @ApiQuery({ name: 'refresh', required: false, type: Boolean, description: 'Read again what is in memory (5 minutes)' })
  @ApiQuery(NOT_BEFORE)
  @ApiData(CatalogTreeSchema, { description: '{ items: [{ name, default? }], total, page, pageSize, totalPages, listing: { status: complete|saved_only, reason? }, readAt? }, or { database, items: [{ name, tableCount, reason? }], total, page, pageSize, totalPages, readAt? }' })
  @ApiResponse(UNKNOWN)
  @ApiResponse(NOT_DISCOVERABLE)
  @ApiResponse(TOO_MANY)
  @ApiResponse(UNAVAILABLE)
  async tree(@Param('id', ParseUUIDPipe) id: string, @Query() query: CatalogTreeQueryDto, @CurrentUser() user: RequestUser) {
    await this.service.checkRateLimit(user.id);
    return this.service.tree(id, query as any, user);
  }

  @Get('tables')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'Search the tables of one or more connections',
    description:
      'One sorted, paged list over all connections named. Needs `q`, `database` or `schema`. `q` is text in the name of a table, its schema or its database; the name of a database or schema the search is limited to is not searched. Without `database`, a Snowflake connection is searched in every database its login can read, any other with a saved database in that one only (`scope` says which); with it, in any database its login can read (404 when no connection has it). `total` and `totalPages` are null while the number of matches is not known; `hasMore` says whether there is another page. The search has 15 seconds: a connection that fails or runs out of time is in `partial`, and `items` holds what was read of it. `sort=rows` sorts at most 10,000 matches of a database. ' +
      'Listings are kept in memory for 5 minutes. ' +
      COMMON,
  })
  @ApiQuery({ name: 'connectionIds', type: String, isArray: true, required: true, description: 'Repeat for several (at most 20)' })
  @ApiQuery({ name: 'database', required: false, type: String })
  @ApiQuery({ name: 'schema', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, type: String, description: 'Text in the name of the table, its schema or its database' })
  @ApiQuery({ name: 'type', required: false, enum: CATALOG_TABLE_TYPES })
  @ApiQuery({ name: 'sort', required: false, enum: ['name', 'rows'], description: '`rows`: most first, unknown last' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number, description: 'Default 50, at most 100' })
  @ApiQuery({ name: 'refresh', required: false, type: Boolean, description: 'Read again what is in memory' })
  @ApiQuery(NOT_BEFORE)
  @ApiData(CatalogTablesPageSchema, { description: '{ items: [{ connectionId, connectionName, dbType, database, schema, name, type: table|view|files, rowCountEstimate?, columnCount?, comment? }], total, totalIsExact, page, pageSize, totalPages, hasMore, partial: [{ connectionId, reason: timeout|permission_denied|discovery_failed|too_many_matches }], scope: [{ connectionId, searched: account|database|saved_database }], readAt? }' })
  @ApiResponse({ status: 400, description: 'Invalid query, or none of `q`, `database` and `schema`' })
  @ApiResponse(UNKNOWN)
  @ApiResponse(NOT_DISCOVERABLE)
  @ApiResponse(TOO_MANY)
  async tables(@Query() query: CatalogTablesQueryDto, @CurrentUser() user: RequestUser) {
    await this.service.checkRateLimit(user.id);
    return this.service.listTables(query as any, user);
  }

  @Post('tables/resolve')
  @RequestBudget()
  @HttpCode(HttpStatus.OK)
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'List every table a filter matches',
    description:
      'For "Select all": body { filter: { connectionIds, database?, schema?, q?, type? } }, the filter of `GET /catalog/tables`. A schema without `q` is the whole schema. At most 2,000 tables. Writes nothing. ' + COMMON,
  })
  @ApiQuery(NOT_BEFORE)
  @ApiBody({ type: ResolveTablesDto })
  @ApiData(ResolvedTablesSchema, { description: '{ items: [{ connectionId, database, schema, table, type, rowCountEstimate?, columnCount? }], total, partial }' })
  @ApiResponse({ status: 400, description: 'Invalid filter' })
  @ApiResponse(UNKNOWN)
  @ApiResponse({ status: 422, description: 'SELECTION_TOO_LARGE (details.total, null when not known, and details.max) or SOURCE_NOT_DISCOVERABLE' })
  @ApiResponse(TOO_MANY)
  async resolve(@Body() body: ResolveTablesDto, @Query() query: ResolveTablesQueryDto, @CurrentUser() user: RequestUser) {
    await this.service.checkRateLimit(user.id);
    return this.service.resolveTables(body.filter as any, user, query as any);
  }

  @Get('tables/columns')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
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
  async columns(@Query() query: CatalogColumnsQueryDto, @CurrentUser() user: RequestUser) {
    await this.service.checkRateLimit(user.id);
    return this.service.listColumns(query as any, user);
  }

  @Get('usage')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({
    summary: 'List the tables of a connection that people query',
    description:
      'From the query history of the data source, for a connection that has it switched on: names of tables and counts, most queried first, never a query or a person. The newest 20,000 queries of the period are counted at most, and an answer is kept in memory for 15 minutes. Any status other than `ok` comes with no tables. 10 requests per user per minute; not audited.',
  })
  @ApiQuery({ name: 'connectionId', type: String, format: 'uuid', required: true })
  @ApiQuery({ name: 'days', required: false, type: Number, description: '7-365; the days of the connection when absent' })
  @ApiData(CatalogUsageSchema, { description: '{ status, days, tables: [{ database, schema, table, queries, people }], truncated }' })
  @ApiResponse({ status: 400, description: 'Invalid query' })
  @ApiResponse({ status: 404, description: 'Connection not found, or you have no access to it' })
  @ApiResponse(TOO_MANY)
  async usage(@Query() query: CatalogUsageQueryDto, @CurrentUser() user: RequestUser) {
    return this.usageService.usage(query.connectionId, user, query.days);
  }
}
