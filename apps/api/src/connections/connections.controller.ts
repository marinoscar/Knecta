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

import { CONNECTION_CREATION_RESTRICTED, ConnectionCreationGuard } from './connection-creation.guard';
import { CONNECTION_PASSWORD_REQUIRED } from './connection-settings';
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

const FOR_USE =
  'With access level `use`, only the name, type, database, description and capabilities. ' +
  'The connection of a data import shows its host, account and options to administrators only.';
const RESTRICTED = { status: 403, description: `${CONNECTION_CREATION_RESTRICTED}: only an administrator can create a connection or test new settings, or a Contributor while \`access.contributorsCreateConnections\` is on` };

@ApiTag('CONNECTIONS')
@Controller('connections')
export class ConnectionsController {
  constructor(
    private readonly connectionsService: ConnectionsService,
    private readonly access: AccessService,
  ) {}

  /** One connection with the access of the person, as they may see it. */
  private async seenBy(user: RequestUser, connection: Awaited<ReturnType<ConnectionsService['getById']>>) {
    const [seen] = await this.connectionsService.asSeenBy(user, [await this.access.withAccess(user, 'connection', connection)]);
    return seen;
  }

  @Get()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: 'in-service' })
  @ApiOperation({ summary: 'List connections', description: `Those you have access to. \`canCreate\`: whether you can create a connection now. ${FOR_USE}` })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'pageSize', required: false, type: Number })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'dbType', required: false, enum: ['postgresql', 'mysql', 'sqlserver', 'databricks', 'snowflake', 's3', 'azure_blob'] })
  @ApiQuery({ name: 'sortBy', required: false, enum: ['name', 'dbType', 'createdAt', 'lastTestedAt'] })
  @ApiQuery({ name: 'sortOrder', required: false, enum: ['asc', 'desc'] })
  @ApiData(ConnectionPageSchema, { description: 'Paginated list of connections. `capabilities.discovery`: whether Knecta can list the databases, schemas and tables of this type' })
  async list(@Query() query: ConnectionQueryDto, @CurrentUser() user: RequestUser) {
    const page = await this.access.withAccessPage(user, 'connection', await this.connectionsService.list(query, user));
    return { ...page, items: await this.connectionsService.asSeenBy(user, page.items), canCreate: await this.connectionsService.canCreate(user) };
  }

  @Get(':id')
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: { type: 'connection', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get a connection', description: FOR_USE })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ConnectionSchema, { description: 'Connection found, with `capabilities.discovery`' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  async getById(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.seenBy(user, await this.connectionsService.getById(id));
  }

  @Post()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_WRITE], guards: [ConnectionCreationGuard] })
  @ApiOperation({ summary: 'Create a connection', description: 'For administrators, and for Contributors while an administrator allows it. You are its owner, and it is private until you share it.' })
  @ApiResponse(RESTRICTED)
  @ApiData(ConnectionSchema, { status: 201, description: 'Connection created' })
  @ApiResponse({ status: 400, description: 'Invalid request data' })
  async create(
    @Body() dto: CreateConnectionDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.seenBy(user, await this.connectionsService.create(dto, user.id));
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_WRITE], access: { type: 'connection', level: 'owner', param: 'id' } })
  @ApiOperation({
    summary: 'Update a connection',
    description:
      'An absent field keeps its value. `null` or a blank string clears `description`, `databaseName` and `username`. ' +
      'Every field but `name` and `description` is a setting: its owner changes one only while they may also create connections. One sent with its stored value is no change.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ConnectionSchema, { description: 'Connection updated' })
  @ApiResponse({ status: 403, description: `${CONNECTION_CREATION_RESTRICTED}: you may not change a setting. That of a connection made by a data import is for administrators only. Nothing is changed` })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  @ApiResponse({ status: 400, description: `Invalid request data. ${CONNECTION_PASSWORD_REQUIRED}: the stored password is not used with another type, host, port, TLS setting or option; send it again` })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateConnectionDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.seenBy(user, await this.connectionsService.update(id, dto, user));
  }

  @Delete(':id')
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_DELETE], access: { type: 'connection', level: 'owner', param: 'id' } })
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
      'CONNECTION_IN_USE: nothing is deleted. `details.semanticModels` lists the models you have access to (`id`, `name`), `details.hidden` counts the others; `details.activeRuns` counts live runs without a model',
  })
  async delete(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    await this.connectionsService.delete(id, user.id, user);
  }

  @Post('test')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_TEST], guards: [ConnectionCreationGuard] })
  @ApiOperation({ summary: 'Test connection settings without saving them', description: 'For administrators, and for Contributors while an administrator allows it.' })
  @ApiResponse(RESTRICTED)
  @ApiData(ConnectionTestResultSchema, { status: 201, description: 'Test result: `success`, `message`, `latencyMs` and, for PostgreSQL, the `database` it opened' })
  @ApiResponse({ status: 400, description: 'Invalid request data' })
  async testNew(@Body() dto: TestConnectionDto) {
    return this.connectionsService.testNew(dto);
  }

  @Post(':id/test')
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_TEST], access: { type: 'connection', level: 'owner', param: 'id' } })
  @ApiOperation({ summary: 'Test a saved connection' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ConnectionTestResultSchema, { status: 201, description: 'Test result: `success`, `message`, `latencyMs` and, for PostgreSQL, the `database` it opened' })
  @ApiResponse({ status: 404, description: 'Connection not found' })
  async testExisting(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.connectionsService.testExisting(id, user);
  }
}
