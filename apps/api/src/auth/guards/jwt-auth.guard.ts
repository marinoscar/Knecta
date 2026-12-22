import {
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { ALLOW_DURING_PASSWORD_CHANGE_KEY } from '../decorators/password-change.decorator';
import { PatService } from '../../pat/pat.service';
import { AuthCredential, PAT_TOKEN_PREFIX } from '../../pat/pat.types';
import { CredentialService } from '../password/credential.service';
import { PasswordSignInService } from '../password/password-sign-in.service';

declare module 'fastify' {
  interface FastifyRequest {
    /** How the request was authenticated, when not a web session JWT. */
    authCredential?: AuthCredential;
  }
}

const PAT_BEARER_PREFIX = `bearer ${PAT_TOKEN_PREFIX}`;

export const PASSWORD_CHANGE_REQUIRED_MESSAGE =
  'Choose a new password before doing anything else.';

/** The 403 every other route answers while the password must change (AUTH.6). */
export function passwordChangeRequired(): ForbiddenException {
  return new ForbiddenException({
    code: 'PASSWORD_CHANGE_REQUIRED',
    message: PASSWORD_CHANGE_REQUIRED_MESSAGE,
  });
}

/**
 * JWT authentication guard
 *
 * Validates JWT tokens on protected routes.
 * Routes marked with @Public() decorator are skipped.
 *
 * `Authorization: Bearer pat_…` is resolved as a personal access token: the
 * request user is the token owner (same shape the JWT strategy returns) and
 * `request.authCredential` is `{ kind: 'pat', tokenId }`.
 *
 * Forced password change (AUTH.6): a web session whose access token carries
 * `pcr: true` reaches only the routes marked `@AllowDuringPasswordChange()`
 * (`GET /auth/me`, `POST /auth/logout`, `POST /auth/password/change`; the
 * public `/auth/refresh` and `/auth/providers` are not guarded). Every other
 * route is 403 PASSWORD_CHANGE_REQUIRED. A personal access token is refused
 * with the same 403 on every route while its owner's password must change
 * (one credential lookup per PAT request).
 *
 * While email and password sign-in is effectively off (#477), "must change"
 * is ignored: the change route answers 404, so blocking would strand the user.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  private readonly logger = new Logger(JwtAuthGuard.name);
  private credentialService: CredentialService | null | undefined;
  private passwordSignIn: PasswordSignInService | null | undefined;

  constructor(
    private reflector: Reflector,
    // Optional so a testing module without PatModule still compiles; without
    // it a PAT falls through to the JWT strategy and is rejected (fail closed).
    @Optional() private readonly patService?: PatService,
    // The guard is instantiated in every module's scope; the credential
    // service lives in AuthModule, so it is looked up lazily, non-strict.
    @Optional() private readonly moduleRef?: ModuleRef,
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

    const result = super.canActivate(context);
    if (result instanceof Promise) {
      return result.then(async (ok) => {
        if (ok) await this.enforcePasswordChange(context, request);
        return ok;
      });
    }
    // Synchronous (tests stub Passport): check what the request carries.
    if (result === true) {
      const check = this.enforcePasswordChange(context, request);
      if (check instanceof Promise) return check.then(() => true);
    }
    return result;
  }

  /**
   * 403 PASSWORD_CHANGE_REQUIRED on any route not marked as allowed, unless
   * password sign-in is effectively off (#477).
   */
  private enforcePasswordChange(context: ExecutionContext, request: any): void | Promise<void> {
    if (request?.user?.passwordChangeRequired !== true) return;
    const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_DURING_PASSWORD_CHANGE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowed) return;
    const passwordSignIn = this.getPasswordSignIn();
    if (!passwordSignIn) throw passwordChangeRequired();
    return passwordSignIn.isEnabled().then((enabled) => {
      if (enabled) throw passwordChangeRequired();
      // Ignored while passwords are off: drop the mark for this request.
      request.user = { ...request.user, passwordChangeRequired: false };
    });
  }

  private async authenticatePat(request: any, rawToken: string): Promise<boolean> {
    const resolved = await this.patService!.resolveToken(rawToken);
    if (!resolved) {
      throw new UnauthorizedException('Invalid or expired personal access token');
    }
    // A personal access token never carries `pcr`; while the owner must
    // choose a new password, it is refused outright.
    const credentials = this.getCredentialService();
    if (credentials && (await credentials.mustChange(resolved.user.id))) {
      const passwordSignIn = this.getPasswordSignIn();
      if (!passwordSignIn || (await passwordSignIn.isEnabled())) throw passwordChangeRequired();
    }
    request.user = resolved.user;
    request.authCredential = { kind: 'pat', tokenId: resolved.tokenId };
    return true;
  }

  private getCredentialService(): CredentialService | null {
    if (this.credentialService === undefined) {
      try {
        this.credentialService = this.moduleRef?.get(CredentialService, { strict: false }) ?? null;
      } catch {
        // Only in testing modules without AuthModule.
        this.logger.debug('CredentialService not available; PAT forced-change check skipped');
        this.credentialService = null;
      }
    }
    return this.credentialService;
  }

  private getPasswordSignIn(): PasswordSignInService | null {
    if (this.passwordSignIn === undefined) {
      try {
        this.passwordSignIn = this.moduleRef?.get(PasswordSignInService, { strict: false }) ?? null;
      } catch {
        // Only in testing modules without AuthModule: "must change" is enforced.
        this.passwordSignIn = null;
      }
    }
    return this.passwordSignIn;
  }
}
