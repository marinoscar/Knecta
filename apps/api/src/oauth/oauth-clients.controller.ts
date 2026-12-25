import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiNotFoundResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { FastifyRequest } from 'fastify';
import { Auth } from '../auth/decorators/auth.decorator';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import { OAuthAdminClientsService } from './oauth-admin-clients.service';
import {
  CreateOAuthClientDto,
  ListOAuthClientsQueryDto,
  UpdateOAuthClientDto,
} from './dto/oauth-client.dto';
import { ApiTag } from '../openapi/api-tags';
import { ApiData } from '../openapi/response-schema';
import { CreatedOAuthClientSchema, OAuthClientSchema, RotatedClientSecretSchema } from './oauth.responses';

type AuthedRequest = FastifyRequest & { user: AuthenticatedUser };

/**
 * Admin API for OAuth clients (MCP.6 #98, MCP.9 #101). Web JWT plus
 * `oauth_clients:read` / `oauth_clients:write`. Responses use the usual
 * `{ data }` envelope.
 */
@ApiTag('OAUTH_CLIENTS')
@Controller('oauth/clients')
export class OAuthClientsController {
  constructor(private readonly clients: OAuthAdminClientsService) {}

  @Get()
  @Auth({ permissions: [PERMISSIONS.OAUTH_CLIENTS_READ] })
  @ApiOperation({
    summary: 'List OAuth clients',
    description: 'Each client carries activeGrantCount (grants not revoked). Disabled clients are hidden unless includeDisabled=true.',
  })
  @ApiQuery({ name: 'source', required: false, enum: ['admin', 'dynamic', 'metadata_document'] })
  @ApiQuery({ name: 'includeDisabled', required: false, type: Boolean })
  @ApiData(OAuthClientSchema.array(), { description: 'Clients' })
  async list(@Query() query: ListOAuthClientsQueryDto) {
    return this.clients.list({ source: query.source, includeDisabled: query.includeDisabled });
  }

  @Post()
  @Auth({ permissions: [PERMISSIONS.OAUTH_CLIENTS_WRITE] })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create an OAuth client',
    description:
      'A confidential client gets a secret, returned once as clientSecret and stored only as a hash. ' +
      'clientId is kn_ + 24 base62 characters.',
  })
  @ApiBody({ type: CreateOAuthClientDto })
  @ApiData(CreatedOAuthClientSchema, { status: 201, description: '{ client, clientSecret? }' })
  async create(@Body() body: CreateOAuthClientDto, @Req() req: AuthedRequest) {
    return this.clients.create(body, req.user.id);
  }

  @Patch(':id')
  @Auth({ permissions: [PERMISSIONS.OAUTH_CLIENTS_WRITE] })
  @ApiOperation({
    summary: 'Update an OAuth client',
    description:
      'disabled=true revokes every active grant of the client, its refresh tokens and its MCP sessions.',
  })
  @ApiParam({ name: 'id', description: 'OAuth client row id (uuid)' })
  @ApiBody({ type: UpdateOAuthClientDto })
  @ApiNotFoundResponse({ description: 'Unknown client' })
  @ApiData(OAuthClientSchema, { description: 'The updated client' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateOAuthClientDto,
    @Req() req: AuthedRequest,
  ) {
    return this.clients.update(id, body, req.user.id);
  }

  @Post(':id/rotate-secret')
  @Auth({ permissions: [PERMISSIONS.OAUTH_CLIENTS_WRITE] })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rotate the secret of an OAuth client',
    description: 'The old secret stops working at once. The new one is returned once.',
  })
  @ApiParam({ name: 'id', description: 'OAuth client row id (uuid)' })
  @ApiData(RotatedClientSecretSchema, { description: '{ clientSecret }' })
  @ApiNotFoundResponse({ description: 'Unknown client' })
  @ApiBadRequestResponse({ description: 'The client has no secret to rotate' })
  async rotateSecret(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    return this.clients.rotateSecret(id, req.user.id);
  }
}
