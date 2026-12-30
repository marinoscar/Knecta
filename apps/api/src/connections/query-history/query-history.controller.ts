import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { ItemLevel } from '../../access/access.guard';
import type { AccessLevel } from '../../access/access-items';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { RequestBudget } from '../../common/decorators/request-budget.decorator';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { UpdateQueryHistoryDto } from './query-history.dto';
import { ConnectionQueryHistorySchema } from './query-history.responses';
import { QueryHistoryService } from './query-history.service';

/** #1349: what people queried on a connection, as evidence for a semantic model. No text of a query is in any answer. */
@ApiTag('CONNECTIONS')
@Controller('connections/:id/query-history')
export class QueryHistoryController {
  constructor(private readonly service: QueryHistoryService) {}

  @Get()
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_READ], access: { type: 'connection', level: 'use', param: 'id' } })
  @ApiOperation({
    summary: 'Get the query history switch of a connection',
    description: 'Whether a run may learn from what people queried on this data source, and whether its login can read that. A data source that does not answer gives `access: unknown`, never an error. No query is read.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ConnectionQueryHistorySchema, { description: 'The switch, the access and, when it is on, counts' })
  async getQueryHistory(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser, @ItemLevel() level: AccessLevel) {
    return this.service.view(id, level === 'owner' && user.permissions.includes(PERMISSIONS.CONNECTIONS_WRITE));
  }

  @Put()
  @RequestBudget()
  @Auth({ permissions: [PERMISSIONS.CONNECTIONS_WRITE], webSessionOnly: true, access: { type: 'connection', level: 'owner', param: 'id' } })
  @ApiOperation({
    summary: 'Switch the query history of a connection',
    description: 'Replaces all three values. Audited with the days and the number of logins left out, never their names.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ConnectionQueryHistorySchema, { description: 'As `GET` answers it' })
  @ApiResponse({ status: 400, description: 'Invalid request data' })
  @ApiResponse({ status: 409, description: 'QUERY_HISTORY_DISABLED: an administrator has it off for all connections; it can still be switched off' })
  @ApiResponse({ status: 422, description: 'QUERY_HISTORY_NOT_SUPPORTED: not for this type of connection' })
  async updateQueryHistory(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateQueryHistoryDto, @CurrentUser('id') userId: string) {
    return this.service.update(id, dto, userId);
  }
}
