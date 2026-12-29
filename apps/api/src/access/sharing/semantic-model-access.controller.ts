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
import { SetGrantDto, SetOwnerDto } from './sharing.dto';

@ApiTag('SEMANTIC_MODELS')
@Controller('semantic-models/:id/access')
export class SemanticModelAccessController {
  constructor(private readonly sharing: AccessSharingService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_READ], access: { type: 'semantic_model', level: 'use', param: 'id' } })
  @ApiOperation({ summary: 'Get who can reach a semantic model', description: 'With a level below `owner`: only `owner`, `myLevel` and `canShare`.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ItemSharingSchema, { description: 'Its owner, your level and, for its owner, whom it is shared with' })
  async get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser) {
    return this.sharing.view(user, 'semantic_model', id);
  }

  @Put()
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], webSessionOnly: true, access: { type: 'semantic_model', level: 'owner', param: 'id' } })
  @ApiOperation({
    summary: 'Set the access of someone to a semantic model',
    description:
      'With everyone who can sign in, one person or one group: adds the grant, or changes the level of the one there is. The same level again changes nothing. ' +
      'Audited as access.granted or access.changed, ids and levels only.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ItemSharingSchema, { description: 'Shared; who can reach it now' })
  @ApiResponse({ status: 409, description: 'SEMANTIC_MODEL_DELETING: it is being deleted' })
  @ApiResponse({
    status: 422,
    description: 'SUBJECT_NOT_FOUND: no active user or no group has the id. SUBJECT_IS_OWNER: the person owns it',
  })
  async share(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetGrantDto, @CurrentUser() user: RequestUser) {
    return this.sharing.setGrant(user, 'semantic_model', id, dto);
  }

  @Put('owner')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], webSessionOnly: true, access: { type: 'semantic_model', level: 'owner', param: 'id' } })
  @ApiOperation({
    summary: 'Change the owner of a semantic model',
    description:
      'For administrators only: 403 for anyone else, its owner included. A grant the new owner had is removed; the other grants stay, and the previous owner keeps ' +
      'no access of their own. Audited as access.owner_changed.',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiData(ItemSharingSchema, { description: 'Owner changed; who can reach it now' })
  @ApiResponse({ status: 409, description: 'SEMANTIC_MODEL_DELETING: it is being deleted' })
  @ApiResponse({ status: 422, description: 'OWNER_NOT_ALLOWED: the new owner is not an active user whose role may change a semantic model' })
  async changeOwner(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetOwnerDto, @CurrentUser() user: RequestUser) {
    return this.sharing.setOwner(user, 'semantic_model', id, dto.userId);
  }

  @Delete(':grantId')
  @Auth({ permissions: [PERMISSIONS.SEMANTIC_MODELS_WRITE], webSessionOnly: true, access: { type: 'semantic_model', level: 'owner', param: 'id' } })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Stop sharing a semantic model with someone', description: 'Removes one grant, that to everyone included. Audited as access.revoked.' })
  @ApiParam({ name: 'id', type: String, format: 'uuid' })
  @ApiParam({ name: 'grantId', type: String, format: 'uuid' })
  @ApiResponse({ status: 204, description: 'No longer shared by this grant' })
  @ApiResponse({ status: 404, description: 'Not found, no access to it, or GRANT_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'SEMANTIC_MODEL_DELETING: it is being deleted' })
  async unshare(@Param('id', ParseUUIDPipe) id: string, @Param('grantId', ParseUUIDPipe) grantId: string, @CurrentUser() user: RequestUser) {
    await this.sharing.removeGrant(user, 'semantic_model', id, grantId);
  }
}
