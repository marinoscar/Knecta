import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { isAdministrator, type PersonActor } from '../access/access-actor';
import { toRequestUser, type AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';

export const CONNECTION_CREATION_RESTRICTED = 'CONNECTION_CREATION_RESTRICTED';

/**
 * Who may make Knecta open a connection to an address of their choice: create
 * a connection, or test parameters that are not saved (#1378). Administrators
 * only; ACC.8 (#1382) adds the switch that lets others do it, here.
 */
export async function mayCreateConnections(person: PersonActor): Promise<boolean> {
  return isAdministrator(person);
}

/**
 * Who may change where, or as whom, a connection signs in (#1378): whoever may
 * create one, as a changed host is a new address. A connection that a data
 * import made signs in to Knecta's own storage: only an administrator changes
 * it. That is asked first and not through `mayCreateConnections`, so the switch
 * of ACC.8 does not apply to it.
 */
export async function mayChangeConnectionSettings(
  person: PersonActor,
  connection: { madeByImport: boolean },
  /** Given by tests, to stand for the switch. */
  mayCreate: (person: PersonActor) => Promise<boolean> = mayCreateConnections,
): Promise<boolean> {
  if (connection.madeByImport) return isAdministrator(person);
  return mayCreate(person);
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
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const user = context.switchToHttp().getRequest().user as AuthenticatedUser | undefined;
    if (user && (await mayCreateConnections(toRequestUser(user)))) return true;
    throw new ForbiddenException({
      code: CONNECTION_CREATION_RESTRICTED,
      message: 'Only an administrator can create a connection or test new connection settings',
    });
  }
}
