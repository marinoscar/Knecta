import {
  Controller,
  Get,
  HttpException,
  Logger,
  NotFoundException,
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
import { catalogCallError } from '../semantic-models/catalog/catalog-listing';
import { OutsideLakeFolderError } from '../connections/drivers/lake-path';
import { classifyWarehouseError } from '../connections/drivers/warehouse-error';
import { ColumnInfoSchema, DatabaseInfoSchema, SchemaInfoSchema, TableInfoSchema } from '../connections/connections.responses';
import { RequestBudget } from '../common/decorators/request-budget.decorator';

const NOT_DISCOVERABLE = { status: 422, description: 'SOURCE_NOT_DISCOVERABLE (details: { connectionId, reason: unity_catalog_required })' };
const UNAVAILABLE = { status: 503, description: 'CATALOG_UNAVAILABLE (details.reason: permission_denied, discovery_failed or no_warehouse)' };

@ApiTag('SCHEMA_DISCOVERY')
@Controller('connections')
export class DiscoveryController {
  private readonly logger = new Logger(DiscoveryController.name);

  constructor(private readonly discoveryService: DiscoveryService) {}

  @Get(':id/databases')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: { type: 'connection', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'List the databases of a connection' })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Connection ID' })
  @ApiBareData(DatabaseInfoSchema.array(), { description: 'List of databases' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({ status: 400, description: 'Schema discovery not supported for this database type' })
  @ApiResponse(NOT_DISCOVERABLE)
  @ApiResponse(UNAVAILABLE)
  async listDatabases(
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.read(id, () => this.discoveryService.listDatabases(id));
  }

  @Get(':id/databases/:database/schemas')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: { type: 'connection', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'List the schemas of a database' })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Connection ID' })
  @ApiParam({ name: 'database', type: String, description: 'Database name' })
  @ApiBareData(SchemaInfoSchema.array(), { description: 'List of schemas' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({ status: 400, description: 'Schema discovery not supported for this database type' })
  @ApiResponse(NOT_DISCOVERABLE)
  @ApiResponse(UNAVAILABLE)
  async listSchemas(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('database') database: string,
  ) {
    return this.read(id, () => this.discoveryService.listSchemas(id, database));
  }

  @Get(':id/databases/:database/schemas/:schema/tables')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: { type: 'connection', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'List the tables of a schema' })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Connection ID' })
  @ApiParam({ name: 'database', type: String, description: 'Database name' })
  @ApiParam({ name: 'schema', type: String, description: 'Schema name' })
  @ApiBareData(TableInfoSchema.array(), { description: 'List of tables' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({ status: 400, description: 'Schema discovery not supported for this database type' })
  @ApiResponse(NOT_DISCOVERABLE)
  @ApiResponse(UNAVAILABLE)
  async listTables(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('database') database: string,
    @Param('schema') schema: string,
  ) {
    return this.read(id, () => this.discoveryService.listTables(id, database, schema));
  }

  @Get(':id/databases/:database/schemas/:schema/tables/:table/columns')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: { type: 'connection', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'List the columns of a table' })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Connection ID' })
  @ApiParam({ name: 'database', type: String, description: 'Database name' })
  @ApiParam({ name: 'schema', type: String, description: 'Schema name' })
  @ApiParam({ name: 'table', type: String, description: 'Table name' })
  @ApiBareData(ColumnInfoSchema.array(), { description: 'List of columns with metadata' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({ status: 400, description: 'Schema discovery not supported for this database type' })
  @ApiResponse(NOT_DISCOVERABLE)
  @ApiResponse(UNAVAILABLE)
  async listColumns(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('database') database: string,
    @Param('schema') schema: string,
    @Param('table') table: string,
  ) {
    return this.read(id, () => this.discoveryService.listColumns(id, database, schema, table));
  }

  /**
   * A catalog call. A data source that fails is answered as the catalog routes
   * answer it, whoever asks: the driver's text can name the host and the login,
   * so it is neither sent nor logged. An owner sees it with "Test connection".
   */
  private async read<T>(connectionId: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof OutsideLakeFolderError) throw new NotFoundException(error.message);
      if (error instanceof HttpException) throw error;
      const answer = catalogCallError(connectionId, error);
      const { reason } = (answer.getResponse() as { details: { reason: string } }).details;
      const { class: kind, engineCode } = classifyWarehouseError(error);
      this.logger.warn(`The catalog of connection ${connectionId} could not be read: ${reason} (${kind}${engineCode ? `, ${engineCode}` : ''})`);
      throw answer;
    }
  }
}
