import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';

import { CONNECTION_CREATION_RESTRICTED, CONNECTION_PASSWORD_REQUIRED } from './connection-settings';
import { ConnectionsService } from './connections.service';
import { AccessService } from '../access/access.service';
import { Auth } from '../auth/decorators/auth.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { CreateConnectionDto } from './dto/create-connection.dto';
import { UpdateConnectionDto } from './dto/update-connection.dto';
import { ConnectionQueryDto } from './dto/connection-query.dto';
import { TestConnectionDto } from './dto/test-connection.dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { ConnectionPageSchema, ConnectionSchema, ConnectionTestResultSchema } from './connections.responses';
import { RequestBudget } from '../common/decorators/request-budget.decorator';

@ApiTag('CONNECTIONS')
@Controller('connections')
export class ConnectionsController {
  constructor(
    private readonly connectionsService: ConnectionsService,
    private readonly access: AccessService,
  ) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({ summary: 'List connections' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'dbType', required: false, enum: ['postgresql', 'mysql', 'sqlserver', 'databricks', 'snowflake', 's3', 'azure_blob'] })
  @ApiQuery({ name: 'sortBy', required: false, enum: ['name', 'dbType', 'createdAt', 'lastTestedAt'] })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'] })
  @ApiData(ConnectionPageSchema, { description: 'Paginated list of connections. `capabilities.discovery`: whether Knecta can list the databases, schemas and tables of this type' })
  async list(@Query() query: ConnectionQueryDto, @CurrentUser() user: RequestUser) {
    return this.access.withAccessPage(user, 'connection', await this.connectionsService.list(query));
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ] })
  @ApiOperation({ summary: 'Get a connection' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ConnectionSchema, { description: 'Connection found, with `capabilities.discovery`' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  async getById(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.access.withAccess(user, 'connection', await this.connectionsService.getById(id));
  }

  @Post()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_WRITE] })
  @ApiOperation({ summary: 'Create a connection' })
  @ApiData(ConnectionSchema, { status: 201, description: 'Connection created' })
  @ApiResponse({ status: 400, description: 'Invalid request data' })
  async create(
    @Body() dto: CreateConnectionDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.access.withAccess(user, 'connection', await this.connectionsService.create(dto, user.id));
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_WRITE] })
  @ApiOperation({
    summary: 'Update a connection',
    description:
      'An absent field keeps its value. `null` or a blank string clears `description`, `databaseName` and `username`. ' +
      'A setting is every field but `name` and `description`; one sent with its stored value is no change.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ConnectionSchema, { description: 'Connection updated' })
  @ApiResponse({ status: 403, description: `${CONNECTION_CREATION_RESTRICTED}: only an administrator can change a setting of a connection that a data import made. Nothing is changed` })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({ status: 400, description: `Invalid request data. ${CONNECTION_PASSWORD_REQUIRED}: the stored password is not used with another type, host, port, TLS setting or option; send it again. Administrators need not` })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateConnectionDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.access.withAccess(user, 'connection', await this.connectionsService.update(id, dto, user));
  }

  @Delete(':id')
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_DELETE] })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a connection',
    description: 'Refused while a semantic model uses the connection. Ended generation runs left by deleted models go with it.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'Connection deleted' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({
    status: 409,
    description:
      'CONNECTION_IN_USE: nothing is deleted. `details.semanticModels` lists the models (`id`, `name`); `details.activeRuns` counts live runs without a model',
  })
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    await this.connectionsService.delete(id, userId);
  }

  @Post('test')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_TEST] })
  @ApiOperation({ summary: 'Test connection settings without saving them' })
  @ApiData(ConnectionTestResultSchema, { status: 201, description: 'Test result: `success`, `message`, `latencyMs` and, for PostgreSQL, the `database` it opened' })
  @ApiResponse({ status: 400, description: 'Invalid request data' })
  async testNew(@Body() dto: TestConnectionDto) {
    return this.connectionsService.testNew(dto);
  }

  @Post(':id/test')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_TEST] })
  @ApiOperation({ summary: 'Test a saved connection' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ConnectionTestResultSchema, { status: 201, description: 'Test result: `success`, `message`, `latencyMs` and, for PostgreSQL, the `database` it opened' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  async testExisting(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.connectionsService.testExisting(id, userId);
  }
}
