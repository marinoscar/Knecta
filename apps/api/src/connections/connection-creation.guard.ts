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
