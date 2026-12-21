import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isPasswordSignInEnabled } from './password-config';

/**
 * Every password route answers 404 while `AUTH_PASSWORD_ENABLED` is off
 * (epic #381 section 4). A guard, so it runs before body validation.
 */
@Injectable()
export class PasswordEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(): boolean {
    if (!isPasswordSignInEnabled(this.config)) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found' });
    }
    return true;
  }
}
