import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';

/** Error code of a request refused because it used a personal access token. */
export const WEB_SESSION_REQUIRED = 'WEB_SESSION_REQUIRED';

/**
 * Refuses a request authenticated with a personal access token (`pat_…`)
 * with 403: the route needs the signed-in user's web session (epic #381:
 * account and password administration, like OAuth consent, stays with a
 * person in the browser, never a script or CI credential).
 *
 * Runs after `JwtAuthGuard`, which marks a PAT request with
 * `request.authCredential = { kind: 'pat' }`. Use it through
 * `@Auth({ webSessionOnly: true })`, which places it right after
 * `JwtAuthGuard`.
 */
@Injectable()
export class WebSessionOnlyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    if (request?.authCredential?.kind === 'pat') {
      throw new ForbiddenException({
        code: WEB_SESSION_REQUIRED,
        message: 'A personal access token cannot be used here; sign in to the web application.',
      });
    }
    return true;
  }
}
