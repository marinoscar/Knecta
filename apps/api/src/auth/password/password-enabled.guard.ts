import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { PasswordSignInService } from './password-sign-in.service';

/**
 * Every password route answers 404 while email and password sign-in is
 * effectively off (epic #381 section 4; #477: the `auth.password.enabled`
 * setting, forced on without single sign-on). A guard, so it runs before body
 * validation.
 */
@Injectable()
export class PasswordEnabledGuard implements CanActivate {
  constructor(private readonly passwordSignIn: PasswordSignInService) {}

  async canActivate(): Promise<boolean> {
    if (!(await this.passwordSignIn.isEnabled())) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found' });
    }
    return true;
  }
}
