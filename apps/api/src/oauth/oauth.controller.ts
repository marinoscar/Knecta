import {
  Controller,
  Get,
  Post,
  Delete,
  Query,
  Body,
  Param,
  Res,
  Req,
  HttpCode,
  HttpStatus,
  Logger,
  ForbiddenException,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiQuery,
  ApiBody,
  ApiConsumes,
  ApiParam,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiForbiddenResponse,
} from '@nestjs/swagger';
import { FastifyRequest, FastifyReply } from 'fastify';
import { OAuthService } from './oauth.service';
import { OAuthGrantsService } from './oauth-grants.service';
import { OAuthError } from './oauth-errors';
import { Auth } from '../auth/decorators/auth.decorator';
import { ApiWebSession } from '../openapi/api-credentials';
import { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ConsentDecisionDto } from './dto/consent-decision.dto';
import { REVOKE_BODY, TOKEN_BODY } from './oauth-openapi';
import { ApiTag } from '../openapi/api-tags';
import { z } from 'zod';
import { ApiData, ApiRawJson } from '../openapi/response-schema';
import { ConnectedAppSchema, ConsentRequestSchema, ConsentResultSchema, McpInfoSchema, OAuthTokensSchema } from './oauth.responses';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';

type AuthedRequest = FastifyRequest & { user: AuthenticatedUser };

/**
 * OAuth 2.1 authorization server for MCP hosted clients.
 *
 * The RFC endpoints (`authorize`, `token`, `revoke`) answer in their RFC
 * formats (raw JSON or redirects), not in the `{ data }` envelope. The web
 * endpoints (`requests`, `grants`, `mcp-info`) use the usual envelope.
 */
@ApiTag('OAUTH')
@Controller('oauth')
export class OAuthController {
  private readonly logger = new Logger(OAuthController.name);

  constructor(
    private readonly oauthService: OAuthService,
    private readonly grantsService: OAuthGrantsService,
  ) {}

  // ===========================================================================
  // Authorization endpoint (public, browser)
  // ===========================================================================

  @Get('authorize')
  @ApiOperation({
    summary: 'Start an authorization (OAuth 2.1, PKCE S256)',
    description:
      'Validates the client and its exact return address, then redirects the browser to the consent page. ' +
      'An unknown client or return address never redirects to the client: it goes to /oauth/error.',
  })
  @ApiQuery({ name: 'response_type', enum: ['code'] })
  @ApiQuery({ name: 'client_id', type: String })
  @ApiQuery({ name: 'redirect_uri', type: String })
  @ApiQuery({ name: 'code_challenge', type: String })
  @ApiQuery({ name: 'code_challenge_method', enum: ['S256'] })
  @ApiQuery({ name: 'scope', type: String, required: false })
  @ApiQuery({ name: 'state', type: String, required: false })
  @ApiQuery({ name: 'resource', type: String, required: false })
  @ApiResponse({ status: 302, description: 'Redirect to /oauth/consent, /oauth/error or the client' })
  async authorize(@Query() query: Record<string, unknown>, @Res() res: FastifyReply) {
    const appUrl = this.oauthService.appUrl;
    let location: string;
    try {
      const outcome = await this.oauthService.authorize(query ?? {});
      if (outcome.kind === 'error_page') {
        location = `${appUrl}/oauth/error?code=${encodeURIComponent(outcome.code)}`;
      } else if (outcome.kind === 'client_error') {
        location = this.clientRedirect(outcome.redirectUri, {
          error: outcome.error,
          error_description: outcome.description,
          ...(outcome.state !== undefined ? { state: outcome.state } : {}),
        });
      } else {
        location = `${appUrl}/oauth/consent?request=${encodeURIComponent(outcome.requestId)}`;
      }
    } catch (error) {
      this.logger.error(
        `authorize failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      location = `${appUrl}/oauth/error?code=server_error`;
    }
    res.header('Cache-Control', 'no-store');
    return res.status(302).redirect(location);
  }

  // ===========================================================================
  // Consent API (web JWT, Bearer header only)
  // ===========================================================================

  @Get('requests/:id')
  @Auth()
  @ApiOperation({ summary: 'Get an authorization request for the consent page' })
  @ApiParam({ name: 'id', description: 'Pending authorization id' })
  @ApiData(ConsentRequestSchema, { description: 'Client, account and scopes to show' })
  @ApiNotFoundResponse({ description: 'Unknown, expired or already used request' })
  async getRequest(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    return this.oauthService.getConsentRequest(id, req.user);
  }

  @Post('requests/:id/decision')
  @ApiWebSession()
  @Auth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Approve or deny an authorization request',
    description:
      'Approve issues a single-use code for the approved scopes only (a non-empty subset of the requested ones). ' +
      'Returns the address the browser must go to next.',
  })
  @ApiParam({ name: 'id', description: 'Pending authorization id' })
  @ApiBody({ type: ConsentDecisionDto })
  @ApiData(ConsentResultSchema, { description: '{ redirectTo }' })
  @ApiNotFoundResponse({ description: 'Unknown, expired or already used request' })
  @ApiForbiddenResponse({ description: 'A personal access token cannot approve consent; use the web session' })
  async decide(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ConsentDecisionDto,
    @Req() req: AuthedRequest,
  ) {
    // Consent stays with the signed-in user's web session: a personal access
    // token (a script, CLI or CI credential) can never create or widen a grant.
    if (req.authCredential?.kind === 'pat') {
      throw new ForbiddenException('A personal access token cannot approve OAuth consent');
    }
    const result = await this.oauthService.decide(id, req.user.id, body.approve, body.scopes);
    return { redirectTo: this.clientRedirect(result.redirectUri, result.params) };
  }

  // ===========================================================================
  // Token and revocation endpoints (public, RFC 6749 / RFC 7009)
  // ===========================================================================

  @Post('token')
  @ApiOperation({
    summary: 'Exchange a code or refresh token for tokens',
    description:
      'Accepts application/x-www-form-urlencoded or JSON. Grants: authorization_code (PKCE) and refresh_token ' +
      '(rotated on every use; reuse revokes the grant). Client auth: none, client_secret_basic, client_secret_post.',
  })
  @ApiConsumes('application/x-www-form-urlencoded', 'application/json')
  @ApiBody(TOKEN_BODY)
  @ApiRawJson(OAuthTokensSchema, { description: 'Tokens (raw RFC 6749 JSON, Cache-Control: no-store)' })
  @ApiResponse({ status: 400, description: '{ error, error_description }' })
  @ApiResponse({ status: 401, description: '{ error: "invalid_client" }' })
  async token(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    res.header('Cache-Control', 'no-store');
    res.header('Pragma', 'no-cache');
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const tokens = await this.oauthService.token(body, req.headers.authorization);
      return res.status(200).send(tokens);
    } catch (error) {
      return this.sendOAuthError(res, error);
    }
  }

  @Post('revoke')
  @ApiOperation({
    summary: 'Revoke a refresh token (RFC 7009)',
    description: 'token_type_hint=grant revokes the whole grant. Always answers 200 for a well-formed request.',
  })
  @ApiConsumes('application/x-www-form-urlencoded', 'application/json')
  @ApiBody(REVOKE_BODY)
  @ApiRawJson(z.object({}), { description: 'Revoked (or nothing to revoke): an empty object' })
  @ApiResponse({ status: 400, description: 'invalid_request' })
  async revoke(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    res.header('Cache-Control', 'no-store');
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      await this.oauthService.revoke(body, req.headers.authorization);
    } catch (error) {
      if (error instanceof OAuthError && error.error === 'invalid_request') {
        return this.sendOAuthError(res, error);
      }
      if (!(error instanceof OAuthError)) {
        this.logger.warn(`revoke failed: ${error instanceof Error ? error.message : 'unknown'}`);
      }
    }
    return res.status(200).send({});
  }

  // ===========================================================================
  // Connected apps (web JWT)
  // ===========================================================================

  @Get('grants')
  @ApiTag('CONNECTED_APPS')
  @Auth()
  @ApiOperation({ summary: 'List your connected apps', description: 'Your active grants, one per app.' })
  @ApiData(ConnectedAppSchema.array(), { description: 'Your active grants, most recent first' })
  async listGrants(@Req() req: AuthedRequest) {
    return this.grantsService.listForUser(req.user.id);
  }

  @Delete('grants/:id')
  @ApiTag('CONNECTED_APPS')
  @Auth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Disconnect an app', description: 'Revokes the grant, its tokens and its MCP sessions.' })
  @ApiParam({ name: 'id', description: 'Grant id' })
  @ApiNoContentResponse({ description: 'Revoked' })
  @ApiNotFoundResponse({ description: 'Not one of your active grants' })
  async revokeGrant(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) {
    await this.grantsService.revokeOwn(req.user.id, id);
  }

  @Get('mcp-info')
  @ApiTag('CONNECTED_APPS')
  @Auth()
  @ApiOperation({ summary: 'Get the MCP address, scopes and registration settings' })
  @ApiData(McpInfoSchema, { description: 'MCP address, scopes and registration settings' })
  async mcpInfo() {
    return this.oauthService.mcpInfo();
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /** Redirect back to the client; always carries `iss` (RFC 9207). */
  private clientRedirect(redirectUri: string, params: Record<string, string>): string {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    url.searchParams.set('iss', this.oauthService.appUrl);
    return url.toString();
  }

  private sendOAuthError(res: FastifyReply, error: unknown) {
    if (error instanceof OAuthError) {
      if (error.error === 'invalid_client') {
        res.header('WWW-Authenticate', 'Basic realm="oauth"');
      }
      return res.status(error.status).send(error.toJSON());
    }
    this.logger.error(
      `token endpoint failed: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
    return res.status(500).send({ error: 'server_error', error_description: 'Unexpected error' });
  }
}
