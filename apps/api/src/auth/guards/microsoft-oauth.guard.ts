import {
  ExecutionContext,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import { isOAuthProviderEnabled } from '../sign-in-methods';

/**
 * Microsoft OAuth guard for Fastify
 *
 * Initiates the Microsoft OIDC flow when applied to a route.
 * Used on both the initial OAuth endpoint and the callback endpoint.
 *
 * Note: Passport OAuth strategies expect Express-style request/response objects.
 * This guard overrides getRequest/getResponse to return raw Node.js http objects
 * that Passport can work with. After authentication, it copies the user back
 * to the Fastify request so controllers can access req.user normally.
 *
 * When Microsoft sign-in is off (client id or secret not set) its strategy is not
 * registered and the route answers 404 NOT_FOUND instead of reaching Passport.
 */
@Injectable()
export class MicrosoftOAuthGuard extends AuthGuard('microsoft') {
  // The passport module options are property-injected by the AuthGuard mixin.
  constructor(private readonly configService: ConfigService) {
    super();
  }

  canActivate(context: ExecutionContext) {
    if (!isOAuthProviderEnabled(this.configService, 'microsoft')) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Microsoft sign-in is not enabled.',
      });
    }
    return super.canActivate(context);
  }

  getRequest(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest();
    // Return the raw Node.js IncomingMessage for Passport compatibility
    return request.raw || request;
  }

  getResponse(context: ExecutionContext) {
    const response = context.switchToHttp().getResponse();
    // Return the raw Node.js ServerResponse for Passport compatibility
    return response.raw || response;
  }

  handleRequest<TUser = unknown>(
    err: Error | null,
    user: TUser | false,
    _info: unknown,
    context: ExecutionContext,
  ): TUser {
    if (err || !user) {
      throw err || new Error('Authentication failed');
    }

    // Copy user from raw request to Fastify request so controllers can access it
    const fastifyRequest = context.switchToHttp().getRequest();
    fastifyRequest.user = user;

    return user;
  }
}
