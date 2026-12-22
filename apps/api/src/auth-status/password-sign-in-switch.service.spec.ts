import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  NO_OTHER_SIGN_IN_METHOD,
  PasswordSignInSwitchService,
  WOULD_LOCK_OUT_SUPER_ADMIN,
} from './password-sign-in-switch.service';
import { SUPER_ADMIN_REQUIRED } from '../auth/super-admin';

const GOOGLE = { 'google.clientId': 'gid', 'google.clientSecret': 'gsecret' };
const SUPER = { id: 'u1', email: 'Carmen.Ruiz@example.com', isActive: true, roles: ['admin'] };

function build(values: Record<string, unknown>, ssoIdentities = 1) {
  const config = { get: (key: string) => ({ INITIAL_ADMIN_EMAIL: 'carmen.ruiz@example.com', ...values })[key] } as any;
  const prisma = { userIdentity: { count: jest.fn().mockResolvedValue(ssoIdentities) } };
  const passwordSignIn = {
    isForced: jest.fn(() => !(values['google.clientId'] && values['google.clientSecret'])),
    setSetting: jest.fn(async () => ({ previous: false, changed: true })),
  };
  return { service: new PasswordSignInSwitchService(config, prisma as any, passwordSignIn as any), prisma, passwordSignIn };
}

async function errorOf(promise: Promise<unknown>) {
  return promise.then(() => null, (e) => e);
}

describe('PasswordSignInSwitchService (#477)', () => {
  it('the super administrator switches it on', async () => {
    const { service, passwordSignIn } = build(GOOGLE);
    await expect(service.switch(SUPER, true)).resolves.toEqual({ enabled: true, effective: true, forced: false });
    expect(passwordSignIn.setSetting).toHaveBeenCalledWith(true, 'u1');
  });

  it('the super administrator with a single sign-on identity switches it off', async () => {
    const { service, prisma, passwordSignIn } = build(GOOGLE, 1);
    await expect(service.switch(SUPER, false)).resolves.toEqual({ enabled: false, effective: false, forced: false });
    expect(prisma.userIdentity.count).toHaveBeenCalledWith({ where: { userId: 'u1', provider: { not: 'local' } } });
    expect(passwordSignIn.setSetting).toHaveBeenCalledWith(false, 'u1');
  });

  it.each([
    ['another administrator', { ...SUPER, email: 'luis.perez@example.com' }],
    ['a contributor with the email', { ...SUPER, roles: ['contributor'] }],
    ['an inactive super administrator', { ...SUPER, isActive: false }],
  ])('%s gets 403 SUPER_ADMIN_REQUIRED', async (_label, caller) => {
    const { service, passwordSignIn } = build(GOOGLE);
    const error = await errorOf(service.switch(caller, true));
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.getResponse()).toMatchObject({ code: SUPER_ADMIN_REQUIRED });
    expect(passwordSignIn.setSetting).not.toHaveBeenCalled();
  });

  it('nobody can switch with INITIAL_ADMIN_EMAIL unset', async () => {
    const { service } = build({ ...GOOGLE, INITIAL_ADMIN_EMAIL: undefined });
    const error = await errorOf(service.switch(SUPER, true));
    expect(error.getResponse()).toMatchObject({ code: SUPER_ADMIN_REQUIRED });
  });

  it('turning off without single sign-on: 409 NO_OTHER_SIGN_IN_METHOD', async () => {
    const { service, passwordSignIn } = build({});
    const error = await errorOf(service.switch(SUPER, false));
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: NO_OTHER_SIGN_IN_METHOD });
    expect(passwordSignIn.setSetting).not.toHaveBeenCalled();
  });

  it('turning on without single sign-on stores the setting; effective and forced', async () => {
    const { service } = build({});
    await expect(service.switch(SUPER, true)).resolves.toEqual({ enabled: true, effective: true, forced: true });
  });

  it('turning off when the super administrator has no single sign-on identity: 409 WOULD_LOCK_OUT_SUPER_ADMIN', async () => {
    const { service, passwordSignIn } = build(GOOGLE, 0);
    const error = await errorOf(service.switch(SUPER, false));
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: WOULD_LOCK_OUT_SUPER_ADMIN });
    expect(passwordSignIn.setSetting).not.toHaveBeenCalled();
  });
});
