import {
  Controller,
  Get,
  Param,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiParam,
  ApiResponse,
} from '@nestjs/swagger';

import { DiscoveryService } from './discovery.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../openapi/api-tags';
import { ApiBareData } from '../openapi/response-schema';
import { ColumnInfoSchema, DatabaseInfoSchema, SchemaInfoSchema, TableInfoSchema } from '../connections/connections.responses';
import { RequestBudget } from '../common/decorators/request-budget.decorator';

@ApiTag('SCHEMA_DISCOVERY')
@Controller('connections')
export class DiscoveryController {
  constructor(private readonly discoveryService: DiscoveryService) {}

  @Get(':id/databases')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({ summary: 'List the databases of a connection' })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Connection ID' })
  @ApiBareData(DatabaseInfoSchema.array(), { description: 'List of databases' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({ status: 400, description: 'Schema discovery not supported for this database type' })
  async listDatabases(
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.discoveryService.listDatabases(id);
  }

  @Get(':id/databases/:database/schemas')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({ summary: 'List the schemas of a database' })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Connection ID' })
  @ApiParam({ name: 'database', type: String, description: 'Database name' })
  @ApiBareData(SchemaInfoSchema.array(), { description: 'List of schemas' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({ status: 400, description: 'Schema discovery not supported for this database type' })
  async listSchemas(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('database') database: string,
  ) {
    return this.discoveryService.listSchemas(id, database);
  }

  @Get(':id/databases/:database/schemas/:schema/tables')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({ summary: 'List the tables of a schema' })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Connection ID' })
  @ApiParam({ name: 'database', type: String, description: 'Database name' })
  @ApiParam({ name: 'schema', type: String, description: 'Schema name' })
  @ApiBareData(TableInfoSchema.array(), { description: 'List of tables' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({ status: 400, description: 'Schema discovery not supported for this database type' })
  async listTables(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('database') database: string,
    @Param('schema') schema: string,
  ) {
    return this.discoveryService.listTables(id, database, schema);
  }

  @Get(':id/databases/:database/schemas/:schema/tables/:table/columns')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({ summary: 'List the columns of a table' })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Connection ID' })
  @ApiParam({ name: 'database', type: String, description: 'Database name' })
  @ApiParam({ name: 'schema', type: String, description: 'Schema name' })
  @ApiParam({ name: 'table', type: String, description: 'Table name' })
  @ApiBareData(ColumnInfoSchema.array(), { description: 'List of columns with metadata' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({ status: 400, description: 'Schema discovery not supported for this database type' })
  async listColumns(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('database') database: string,
    @Param('schema') schema: string,
    @Param('table') table: string,
  ) {
    return this.discoveryService.listColumns(id, database, schema, table);
  }
}
