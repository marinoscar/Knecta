import {
  ExecutionContext,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { PatService } from '../../pat/pat.service';
import { AuthCredential, PAT_TOKEN_PREFIX } from '../../pat/pat.types';

declare module 'fastify' {
  interface FastifyRequest {
    /** How the request was authenticated, when not a web session JWT. */
    authCredential?: AuthCredential;
  }
}

const PAT_BEARER_PREFIX = `bearer ${PAT_TOKEN_PREFIX}`;

/**
 * JWT authentication guard
 *
 * Validates JWT tokens on protected routes.
 * Routes marked with @Public() decorator are skipped.
 *
 * `Authorization: Bearer pat_…` is resolved as a personal access token: the
 * request user is the token owner (same shape the JWT strategy returns) and
 * `request.authCredential` is `{ kind: 'pat', tokenId }`.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(
    private reflector: Reflector,
    // Optional so a testing module without PatModule still compiles; without
    // it a PAT falls through to the JWT strategy and is rejected (fail closed).
    @Optional() private readonly patService?: PatService,
  ) {
    super();
  }

  /**
   * Determines if the route requires authentication
   * Skips authentication for routes marked with @Public()
   */
  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const authorization = request?.headers?.authorization;
    if (
      this.patService &&
      typeof authorization === 'string' &&
      authorization.toLowerCase().startsWith(PAT_BEARER_PREFIX)
    ) {
      return this.authenticatePat(request, authorization.slice('bearer '.length).trim());
    }

    return super.canActivate(context);
  }

  private async authenticatePat(request: any, rawToken: string): Promise<boolean> {
    const resolved = await this.patService!.resolveToken(rawToken);
    if (!resolved) {
      throw new UnauthorizedException('Invalid or expired personal access token');
    }
    request.user = resolved.user;
    request.authCredential = { kind: 'pat', tokenId: resolved.tokenId };
    return true;
  }
}
