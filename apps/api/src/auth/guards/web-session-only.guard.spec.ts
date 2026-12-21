import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { WebSessionOnlyGuard, WEB_SESSION_REQUIRED } from './web-session-only.guard';

const contextFor = (request: any) =>
  ({ switchToHttp: () => ({ getRequest: () => request }) }) as unknown as ExecutionContext;

describe('WebSessionOnlyGuard', () => {
  const guard = new WebSessionOnlyGuard();

  it('lets a web session through', () => {
    expect(guard.canActivate(contextFor({ user: { id: 'u1' } }))).toBe(true);
  });

  it('refuses a personal access token with 403 WEB_SESSION_REQUIRED', () => {
    try {
      guard.canActivate(contextFor({ user: { id: 'u1' }, authCredential: { kind: 'pat', tokenId: 't1' } }));
      fail('expected a ForbiddenException');
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({ code: WEB_SESSION_REQUIRED });
    }
  });
});
