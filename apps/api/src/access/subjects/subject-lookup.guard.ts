import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { toRequestUser, type AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../../common/constants/roles.constants';

/** One of these is enough: who can own an item can look up whom to share it with. */
export const SUBJECT_LOOKUP_PERMISSIONS: readonly string[] = [
  PERMISSIONS.CONNECTIONS_WRITE,
  PERMISSIONS.SEMANTIC_MODELS_WRITE,
  PERMISSIONS.ONTOLOGIES_WRITE,
];

/** `@Auth({ permissions })` asks for all of its permissions. Goes above `@Auth()`, whose guard signs the user in first. */
@Injectable()
export class SubjectLookupGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const user = context.switchToHttp().getRequest().user as AuthenticatedUser | undefined;
    if (user && toRequestUser(user).permissions.some((p) => SUBJECT_LOOKUP_PERMISSIONS.includes(p))) return true;
    throw new ForbiddenException(`Needs one of these permissions: ${SUBJECT_LOOKUP_PERMISSIONS.join(', ')}`);
  }
}
