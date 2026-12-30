import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { isAdministrator, type PersonActor } from '../access/access-actor';
import { toRequestUser, type AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS, ROLES } from '../common/constants/roles.constants';
import { SystemSettingsService, type SettingsReader } from '../settings/system-settings/system-settings.service';

export const CONNECTION_CREATION_RESTRICTED = 'CONNECTION_CREATION_RESTRICTED';

/** A person with the permissions of their roles; `RequestUser` fits it. */
export type ConnectionPerson = PersonActor & { readonly permissions?: readonly string[] };

/** Where the switch `access.contributorsCreateConnections` is read, past any cache. */
export type ConnectionSwitch = Pick<SystemSettingsService, 'getAccessSettings'>;

/**
 * Who may make Knecta open a connection to an address of their choice: create
 * a connection, or test parameters that are not saved (#1378). Administrators,
 * and Contributors while an administrator allows it (#1382): a role other than
 * Viewer that gives a permission to create or to test connections. A switch
 * that cannot be read rejects: nobody but an administrator goes on. `tx`: the
 * open transaction of the caller, in which the switch is then read.
 */
export async function mayCreateConnections(person: ConnectionPerson, settings: ConnectionSwitch, tx?: SettingsReader): Promise<boolean> {
  if (isAdministrator(person)) return true;
  const builder =
    person.roles.some((role) => role !== ROLES.VIEWER) &&
    [PERMISSIONS.CONNECTIONS_WRITE, PERMISSIONS.CONNECTIONS_TEST].some((permission) => person.permissions?.includes(permission));
  return builder && (await settings.getAccessSettings(tx)).contributorsCreateConnections;
}

/**
 * Who may change where, or as whom, a connection signs in (#1378): whoever may
 * create one, as a changed host is a new address. A connection that a data
 * import made signs in to Knecta's own storage: only an administrator changes
 * it. That is asked first and not through `mayCreateConnections`, so the switch
 * does not apply to it.
 */
export async function mayChangeConnectionSettings(
  person: ConnectionPerson,
  connection: { madeByImport: boolean },
  settings: ConnectionSwitch,
  tx?: SettingsReader,
): Promise<boolean> {
  if (connection.madeByImport) return isAdministrator(person);
  return mayCreateConnections(person, settings, tx);
}

export function connectionSettingsRestricted(): ForbiddenException {
  return new ForbiddenException({
    code: CONNECTION_CREATION_RESTRICTED,
    message: 'Only an administrator can change where or how this connection signs in. You can change its name and description',
  });
}

/** For `@Auth({ guards })`: after the permissions and before the body is read. */
@Injectable()
export class ConnectionCreationGuard implements CanActivate {
  constructor(private readonly settings: SystemSettingsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = context.switchToHttp().getRequest().user as AuthenticatedUser | undefined;
    if (user && (await mayCreateConnections(toRequestUser(user), this.settings))) return true;
    throw new ForbiddenException({
      code: CONNECTION_CREATION_RESTRICTED,
      message: 'Only an administrator can create a connection or test new connection settings',
    });
  }
}
