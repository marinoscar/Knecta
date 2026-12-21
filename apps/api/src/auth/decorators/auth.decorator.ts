import { applyDecorators, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiUnauthorizedResponse, ApiForbiddenResponse } from '@nestjs/swagger';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { PermissionsGuard } from '../guards/permissions.guard';
import { WebSessionOnlyGuard } from '../guards/web-session-only.guard';
import { Roles } from './roles.decorator';
import { Permissions } from './permissions.decorator';
import { RoleName, PermissionName } from '../../common/constants/roles.constants';

interface AuthOptions {
  roles?: RoleName[];
  permissions?: PermissionName[];
  /**
   * Refuse a personal access token with 403 (`WebSessionOnlyGuard`, right
   * after `JwtAuthGuard`): the route needs the user's web session.
   */
  webSessionOnly?: boolean;
}

/**
 * Combined auth decorator that applies JWT, roles, and permissions guards
 *
 * @example
 * // Just authentication
 * @Auth()
 *
 * // With roles (user needs ANY of the roles)
 * @Auth({ roles: [ROLES.ADMIN] })
 *
 * // With permissions (user needs ALL permissions)
 * @Auth({ permissions: [PERMISSIONS.USERS_READ] })
 *
 * // Combined
 * @Auth({ roles: [ROLES.ADMIN], permissions: [PERMISSIONS.SYSTEM_SETTINGS_WRITE] })
 *
 * // Web session only: a personal access token gets 403
 * @Auth({ permissions: [PERMISSIONS.USERS_WRITE], webSessionOnly: true })
 */
export function Auth(options: AuthOptions = {}) {
  const guards = options.webSessionOnly
    ? [JwtAuthGuard, WebSessionOnlyGuard, RolesGuard, PermissionsGuard]
    : [JwtAuthGuard, RolesGuard, PermissionsGuard];
  const decorators = [
    UseGuards(...guards),
    ApiBearerAuth('JWT-auth'),
    ApiUnauthorizedResponse({ description: 'Unauthorized - Invalid or missing token' }),
    ApiForbiddenResponse({ description: 'Forbidden - Insufficient permissions' }),
  ];

  if (options.roles && options.roles.length > 0) {
    decorators.push(Roles(...options.roles));
  }

  if (options.permissions && options.permissions.length > 0) {
    decorators.push(Permissions(...options.permissions));
  }

  return applyDecorators(...decorators);
}
