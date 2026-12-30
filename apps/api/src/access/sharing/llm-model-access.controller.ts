import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Put } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiResponse } from '@nestjs/swagger';
import { Auth } from '../../auth/decorators/auth.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';
import { ParseUUIDPipe } from '../../common/pipes/parse-uuid.pipe';
import { ApiTag } from '../../openapi/api-tags';
import { ApiData } from '../../openapi/response-schema';
import { ItemSharingSchema } from '../access.responses';
import { AccessSharingService } from './access-sharing.service';
import { SetGrantDto } from './sharing.dto';

/** An LLM model has no owner (#1392), so there is no route for one: the role `admin` manages it. */
@ApiTag('LLM_PROVIDERS')
@Controller('llm/models/:id/access')
export class LlmModelAccessController {
  constructor(private readonly sharing: AccessSharingService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE], access: { type: 'ai_model', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get who can use an LLM model', description: 'With `isDefault` true everyone may use it, whatever its grants say. Administrators can always use every model that is on.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ItemSharingSchema, { description: 'Your level, whether it is the default model, and whom it is shared with' })
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.sharing.view(user, 'ai_model', id);
  }

  @Put()
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE], webSessionOnly: true, access: { type: 'ai_model', level: 'owner', param: 'id' } })
  @ApiOperation({
    summary: 'Set the access of someone to an LLM model',
    description:
      'With everyone who can sign in, one person or one group: adds the grant. The same one again changes nothing. A grant on the default model, or on one that is off, is stored and has no effect as long as it is. ' +
      'Audited as access.granted, ids and levels only.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ItemSharingSchema, { description: 'Shared; who can use it now' })
  @ApiResponse({
    status: 422,
    description: 'LEVEL_NOT_ALLOWED: a model is shared with `use` only. SUBJECT_NOT_FOUND: no active user or no group has the id',
  })
  async share(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetGrantDto, @CurrentUser() user: RequestUser) {
    return this.sharing.setGrant(user, 'ai_model', id, dto);
  }

  @Delete(':grantId')
  @Auth({ permissions: [PERMISSIONS.LLM_PROVIDERS_WRITE], webSessionOnly: true, access: { type: 'ai_model', level: 'owner', param: 'id' } })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Stop sharing an LLM model with someone', description: 'Removes one grant, that to everyone included. Audited as access.revoked.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'grantId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'No longer shared by this grant' })
  @ApiResponse({ status: 404, description: 'Not found, no access to it, or GRANT_NOT_FOUND' })
  async unshare(@Param('id', ParseUUIDPipe) id: string, @Param('grantId', ParseUUIDPipe) grantId: string, @CurrentUser() user: RequestUser) {
    await this.sharing.removeGrant(user, 'ai_model', id, grantId);
  }
}
