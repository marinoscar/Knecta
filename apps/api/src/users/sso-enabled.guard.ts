import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isAnySsoProviderEnabled } from '../auth/password/password-config';

/**
 * Invitations exist only for single sign-on (AUTH.5): the route answers 404
 * while neither Google nor Microsoft is configured. Independent of the
 * password switch.
 */
@Injectable()
export class SsoEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(): boolean {
    if (!isAnySsoProviderEnabled(this.config)) {
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found' });
    }
    return true;
  }
}
