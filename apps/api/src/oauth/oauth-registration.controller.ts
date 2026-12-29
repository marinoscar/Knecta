import { Controller, Logger, Post, Req, Res } from '@nestjs/common';
import { ApiBody, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { FastifyReply, FastifyRequest } from 'fastify';
import { REGISTRATION_BODY } from './oauth-openapi';
import { OAuthService } from './oauth.service';
import { OAuthRegistrationService, RegistrationError } from './oauth-registration.service';
import { RateLimiter, clientIpOf } from './rate-limiter';
import { ApiTag } from '../openapi/api-tags';
import { ApiRawJson } from '../openapi/response-schema';
import { RegisteredClientSchema } from './oauth.responses';

export const REGISTRATION_RATE_LIMIT = 20;
export const REGISTRATION_RATE_WINDOW_MS = 60 * 60 * 1000;

/**
 * Dynamic client registration endpoint (RFC 7591, MCP.5 #97). Public (no
 * auth). Answers raw RFC 7591 JSON, not the `{ data }` envelope.
 */
@ApiTag('OAUTH')
@Controller('oauth')
export class OAuthRegistrationController {
  private readonly logger = new Logger(OAuthRegistrationController.name);
  /** 20 registrations per IP per hour, counted over all API processes. */
  readonly limiter = new RateLimiter('oauth.registration', REGISTRATION_RATE_LIMIT, REGISTRATION_RATE_WINDOW_MS);

  constructor(
    private readonly oauthService: OAuthService,
    private readonly registration: OAuthRegistrationService,
  ) {}

  @Post('register')
  @ApiOperation({
    summary: 'Register a client dynamically (RFC 7591)',
    description:
      'token_endpoint_auth_method none (or absent) creates a public client; client_secret_post or ' +
      'client_secret_basic creates a confidential client whose client_secret is returned once. ' +
      'Return addresses must be https (or loopback http) and pass the admin host allowlist. ' +
      '20 registrations per IP per hour. 404 when dynamic registration or MCP is off.',
  })
  @ApiBody(REGISTRATION_BODY)
  @ApiRawJson(RegisteredClientSchema, { status: 201, description: 'Registered client (RFC 7591 §3.2.1)' })
  @ApiResponse({ status: 400, description: '{ error: invalid_redirect_uri | invalid_client_metadata }' })
  @ApiResponse({ status: 404, description: 'Dynamic registration is off' })
  @ApiResponse({ status: 429, description: 'Too many registrations from this address' })
  async register(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    res.header('Cache-Control', 'no-store');
    res.header('Pragma', 'no-cache');

    const settings = await this.oauthService.getMcpSettings();
    if (!settings.enabled || !settings.allowDynamicRegistration) {
      return res.status(404).send({ error: 'not_found', error_description: 'Dynamic registration is off' });
    }

    const limit = await this.limiter.hit(clientIpOf(req as any));
    if (!limit.allowed) {
      res.header('Retry-After', String(limit.retryAfterSeconds));
      return res
        .status(429)
        .send({ error: 'too_many_requests', error_description: 'Too many registrations; try again later' });
    }

    try {
      const client = await this.registration.register(req.body, settings);
      return res.status(201).send(client);
    } catch (error) {
      if (error instanceof RegistrationError) {
        return res.status(400).send(error.toJSON());
      }
      this.logger.error(`registration failed: ${error instanceof Error ? error.message : 'unknown'}`);
      return res.status(500).send({ error: 'server_error', error_description: 'Unexpected error' });
    }
  }
}
