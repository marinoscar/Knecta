import { applyDecorators, UseGuards, type CanActivate, type Type } from '@nestjs/common';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { RolesGuard } from '../guards/roles.guard';
import { PermissionsGuard } from '../guards/permissions.guard';
import { WEB_SESSION_REQUIRED, WebSessionOnlyGuard } from '../guards/web-session-only.guard';
import { Roles } from './roles.decorator';
import { Permissions } from './permissions.decorator';
import { AccessGuard, DeclareAccess, type AccessDeclaration } from '../../access/access.guard';
import { ApiDefaultText, ApiRequiredAccess, ApiRequiredPermissions, ApiSignedIn, ApiWebSession } from '../../openapi/api-credentials';
import { RoleName, PermissionName } from '../../common/constants/roles.constants';

interface AuthOptions {
  roles?: RoleName[];
  permissions?: PermissionName[];
  /**
   * Refuse a personal access token with 403 (`WebSessionOnlyGuard`, right
   * after `JwtAuthGuard`): the route needs the user's web session.
   */
  webSessionOnly?: boolean;
  /**
   * Guards of the feature, such as a switch that answers 404 while it is off.
   * They run after the permissions and before the access check, so that their
   * answer never depends on the item.
   */
  guards?: Type<CanActivate>[];
  /**
   * What the route needs on a connection, a semantic model, an ontology or an
   * LLM model (docs/specs/ACCESS-CONTROL.md): checked by `AccessGuard` on the id in the
   * path, after the permissions, or `'in-service'`, when the handler asks
   * `AccessService` itself.
   */
  access?: AccessDeclaration;
}

/**
 * Combined auth decorator that applies JWT, roles, and permissions guards, and
 * documents the credentials and permissions the route needs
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
 *
 * // With an access level on the item in the path: 404 without access, 403 with a lower level
 * @Auth({ permissions: [PERMISSIONS.ONTOLOGIES_READ], access: { type: 'ontology', level: 'use', param: 'id' } })
 */
export function Auth(options: AuthOptions = {}) {
  const checked = typeof options.access === 'object' ? options.access : undefined;
  const guards = [
    JwtAuthGuard,
    ...(options.webSessionOnly ? [WebSessionOnlyGuard] : []),
    RolesGuard,
    PermissionsGuard,
    ...(options.guards ?? []),
    ...(checked ? [AccessGuard] : []),
  ];
  const decorators = [
    UseGuards(...guards),
    options.webSessionOnly ? ApiWebSession() : ApiSignedIn(),
    ApiRequiredPermissions(options.permissions),
    ApiDefaultText(401, 'Unauthorized - Invalid or missing token'),
    ApiDefaultText(
      403,
      options.webSessionOnly
        ? `${WEB_SESSION_REQUIRED}: a personal access token was used; or insufficient permissions`
        : 'Forbidden - Insufficient permissions',
    ),
  ];

  if (options.roles && options.roles.length > 0) {
    decorators.push(Roles(...options.roles));
  }

  if (options.permissions && options.permissions.length > 0) {
    decorators.push(Permissions(...options.permissions));
  }

  if (options.access) {
    decorators.push(DeclareAccess(options.access));
  }

  if (checked) {
    decorators.push(ApiRequiredAccess(checked));
  }

  return applyDecorators(...decorators);
}
