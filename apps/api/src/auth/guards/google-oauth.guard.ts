import {
  ExecutionContext,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuthGuard } from '@nestjs/passport';
import { refuseOnOAuthCallback } from '../oauth-callback-refusal';
import { isOAuthProviderEnabled } from '../sign-in-methods';
import { prepareOAuthStateCookies } from '../strategies/oauth-state-cookies';
import { GOOGLE_STATE_COOKIE_PATH } from '../strategies/google.strategy';

/**
 * Google OAuth guard for Fastify
 *
 * Initiates the Google OAuth flow when applied to a route.
 * Used on both the initial OAuth endpoint and the callback endpoint.
 *
 * Note: Passport OAuth strategies expect Express-style request/response objects.
 * This guard overrides getRequest/getResponse to return raw Node.js http objects
 * that Passport can work with. After authentication, it copies the user back
 * to the Fastify request so controllers can access req.user normally.
 *
 * When Google sign-in is off (client id or secret not set) its strategy is not
 * registered and the route answers 404 NOT_FOUND instead of reaching Passport.
 *
 * On the callback route a refused sign-in is an OAuthSignInRefusedException,
 * answered with a redirect to the web app (`oauth-callback-refusal.ts`).
 */
@Injectable()
export class GoogleOAuthGuard extends AuthGuard('google') {
  // The passport module options are property-injected by the AuthGuard mixin.
  constructor(private readonly configService: ConfigService) {
    super();
  }

  canActivate(context: ExecutionContext) {
    if (!isOAuthProviderEnabled(this.configService, 'google')) {
      throw new NotFoundException({
        code: 'NOT_FOUND',
        message: 'Google sign-in is not enabled.',
      });
    }
    return refuseOnOAuthCallback(
      'google',
      context,
      this.getRequest(context),
      () => super.canActivate(context) as Promise<boolean>,
    );
  }

  /**
   * The strategy keeps the `state` of the sign-in in a cookie, because the API
   * has no server session. Passport works on the raw Node objects, which have
   * no cookie support: this gives the strategy what it needs (issue #783).
   */
  getAuthenticateOptions(context: ExecutionContext) {
    const reply = context.switchToHttp().getResponse();
    return {
      response: prepareOAuthStateCookies(this.getRequest(context), this.getResponse(context), reply, {
        path: GOOGLE_STATE_COOKIE_PATH,
        secure: this.configService.get<string>('nodeEnv') === 'production',
      }),
    };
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
