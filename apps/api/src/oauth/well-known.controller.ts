import { Controller, Get, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { FastifyReply } from 'fastify';
import { OAuthService } from './oauth.service';
import { SCOPES_SUPPORTED, mcpResourceUri } from './oauth.constants';
import { CLIENT_ASSERTION_ALGORITHMS } from './client-assertion.service';
import { ApiTag } from '../openapi/api-tags';
import { ApiRawJson } from '../openapi/response-schema';
import { AuthorizationServerMetadataSchema, ProtectedResourceMetadataSchema } from './oauth.responses';

/**
 * OAuth discovery (MCP.1, #93). nginx maps `/.well-known/*` to
 * `/api/oauth/.well-known/*`, so `<APP_URL>/.well-known/oauth-authorization-server`
 * lands on `oauth-authorization-server` here.
 *
 * Responses are the raw RFC 8414 / RFC 9728 JSON documents (no `{ data }` envelope).
 */
@ApiTag('OAUTH_DISCOVERY')
@Controller('oauth/.well-known')
export class WellKnownController {
  constructor(private readonly oauthService: OAuthService) {}

  // ---------------------------------------------------------------------------
  // Protected resource metadata (RFC 9728)
  // ---------------------------------------------------------------------------

  @Get('oauth-protected-resource/api/data-agent/mcp')
  @ApiOperation({ summary: 'Get the metadata of the MCP endpoint (RFC 9728)', description: 'The same metadata as the root address, at the path of the MCP endpoint.' })
  @ApiRawJson(ProtectedResourceMetadataSchema, { description: 'Protected resource metadata' })
  async protectedResourceForMcp(@Res() res: FastifyReply) {
    return this.send(res, this.protectedResourceMetadata());
  }

  @Get('oauth-protected-resource')
  @ApiOperation({ summary: 'Get the protected resource metadata (RFC 9728)' })
  @ApiRawJson(ProtectedResourceMetadataSchema, { description: 'Protected resource metadata' })
  async protectedResource(@Res() res: FastifyReply) {
    return this.send(res, this.protectedResourceMetadata());
  }

  /** Legacy path, kept for existing clients. */
  @Get('protected-resource')
  @ApiOperation({ summary: 'Get the protected resource metadata (legacy path)' })
  @ApiRawJson(ProtectedResourceMetadataSchema, { description: 'Protected resource metadata' })
  async protectedResourceLegacy(@Res() res: FastifyReply) {
    return this.send(res, this.protectedResourceMetadata());
  }

  // ---------------------------------------------------------------------------
  // Authorization server metadata (RFC 8414 / OIDC discovery)
  // ---------------------------------------------------------------------------

  @Get('oauth-authorization-server')
  @ApiOperation({ summary: 'Get the authorization server metadata (RFC 8414)' })
  @ApiRawJson(AuthorizationServerMetadataSchema, { description: 'Authorization server metadata' })
  async authorizationServer(@Res() res: FastifyReply) {
    return this.send(res, await this.authorizationServerMetadata());
  }

  @Get('openid-configuration')
  @ApiOperation({ summary: 'Get the authorization server metadata (OpenID path)' })
  @ApiRawJson(AuthorizationServerMetadataSchema, { description: 'Authorization server metadata' })
  async openidConfiguration(@Res() res: FastifyReply) {
    return this.send(res, await this.authorizationServerMetadata());
  }

  /** Legacy path, kept for existing clients. */
  @Get('authorization-server')
  @ApiOperation({ summary: 'Get the authorization server metadata (legacy path)' })
  @ApiRawJson(AuthorizationServerMetadataSchema, { description: 'Authorization server metadata' })
  async authorizationServerLegacy(@Res() res: FastifyReply) {
    return this.send(res, await this.authorizationServerMetadata());
  }

  // ---------------------------------------------------------------------------

  private protectedResourceMetadata() {
    const appUrl = this.oauthService.appUrl;
    return {
      resource: mcpResourceUri(appUrl),
      authorization_servers: [appUrl],
      scopes_supported: [...SCOPES_SUPPORTED],
      bearer_methods_supported: ['header'],
      resource_name: 'Knecta',
    };
  }

  private async authorizationServerMetadata() {
    const appUrl = this.oauthService.appUrl;
    const settings = await this.oauthService.getMcpSettings();
    const registration = settings.enabled && settings.allowDynamicRegistration;
    const documents = settings.acceptClientMetadataDocuments;
    // private_key_jwt is for metadata-document clients only (contract §10.3).
    const authMethods = ['none', 'client_secret_post', 'client_secret_basic'];
    if (documents) authMethods.push('private_key_jwt');

    return {
      issuer: appUrl,
      authorization_endpoint: `${appUrl}/api/oauth/authorize`,
      token_endpoint: `${appUrl}/api/oauth/token`,
      ...(registration ? { registration_endpoint: `${appUrl}/api/oauth/register` } : {}),
      revocation_endpoint: `${appUrl}/api/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: [...SCOPES_SUPPORTED],
      token_endpoint_auth_methods_supported: authMethods,
      ...(documents
        ? { token_endpoint_auth_signing_alg_values_supported: [...CLIENT_ASSERTION_ALGORITHMS] }
        : {}),
      revocation_endpoint_auth_methods_supported: authMethods,
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: documents,
    };
  }

  private send(res: FastifyReply, body: unknown) {
    res.header('Cache-Control', 'public, max-age=300');
    return res.status(200).send(body);
  }
}
