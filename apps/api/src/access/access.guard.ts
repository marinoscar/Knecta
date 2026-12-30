import { CanActivate, ExecutionContext, ForbiddenException, Injectable, InternalServerErrorException, SetMetadata, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { toRequestUser, type AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ParseUUIDPipe } from '../common/pipes/parse-uuid.pipe';
import type { AccessItemType, AccessLevel } from './access-items';
import { AccessService } from './access.service';

/** What a route on one item needs. `param`: the path parameter with the id of the item. */
export interface RequiredAccess {
  type: AccessItemType;
  level: AccessLevel;
  param: string;
}

/**
 * What a route says about access (`@Auth({ access })`). `in-service`: the item
 * is not in the path, or there are many, and the handler asks `AccessService`
 * itself; `test/architecture/access-control.spec.ts` checks that it does.
 */
export type AccessDeclaration = RequiredAccess | 'in-service';

export const ACCESS_KEY = 'access';
export const DeclareAccess = (access: AccessDeclaration) => SetMetadata(ACCESS_KEY, access);

/** What `AccessGuard` found, for the handler of the same request. */
export interface CheckedAccess {
  type: AccessItemType;
  id: string;
  level: AccessLevel;
}

declare module 'fastify' {
  interface FastifyRequest {
    itemAccess?: CheckedAccess;
  }
}

/**
 * Checks the item in the path (ACC.3, #1377). `@Auth()` puts it last: a person
 * without the permission is refused before the item is looked at. A malformed
 * id gets the 400 of `ParseUUIDPipe`.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  private readonly uuid = new ParseUUIDPipe();

  constructor(
    private readonly reflector: Reflector,
    private readonly access: AccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<AccessDeclaration | undefined>(ACCESS_KEY, [context.getHandler(), context.getClass()]);
    if (rule === 'in-service') return true;
    const request = context.switchToHttp().getRequest();
    const id: unknown = rule && request.params?.[rule.param];
    // A mistake in the declaration never opens the route
    if (!rule || typeof id !== 'string') throw new InternalServerErrorException('The access declaration of this route does not fit its path');
    if (!request.user) throw new ForbiddenException('No user in request');

    await this.uuid.transform(id, { type: 'param', data: rule.param });
    const level = await this.access.assert(toRequestUser(request.user as AuthenticatedUser), rule.type, id, rule.level);
    request.itemAccess = { type: rule.type, id, level } satisfies CheckedAccess;
    return true;
  }
}

/** The level `AccessGuard` found on the item in the path. Only on a route that declares it. */
export const ItemLevel = createParamDecorator((_: unknown, context: ExecutionContext): AccessLevel => {
  const checked = context.switchToHttp().getRequest().itemAccess as CheckedAccess | undefined;
  if (!checked) throw new InternalServerErrorException('This route does not check the access to an item');
  return checked.level;
});
