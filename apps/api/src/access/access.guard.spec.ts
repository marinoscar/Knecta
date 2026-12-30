import 'reflect-metadata';
import { ExecutionContext, ForbiddenException, InternalServerErrorException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { ZodValidationException } from 'nestjs-zod';
import { Auth } from '../auth/decorators/auth.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../auth/guards/permissions.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { WebSessionOnlyGuard } from '../auth/guards/web-session-only.guard';
import { AccessGuard, DeclareAccess, type AccessDeclaration } from './access.guard';
import { itemNotFound } from './access-items';
import type { AccessService } from './access.service';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const RULE: AccessDeclaration = { type: 'ontology', level: 'edit', param: 'id' };
const USER = { id: 'u1', email: 'u@example.com', isActive: true, userRoles: [{ role: { name: 'contributor', rolePermissions: [] } }] };

function run(rule: AccessDeclaration | undefined, request: Record<string, any>, assert = jest.fn().mockResolvedValue('owner'), onClass = false) {
  class Controller {
    handler() {}
  }
  if (rule) DeclareAccess(rule)(...((onClass ? [Controller] : [Controller.prototype, 'handler', Object.getOwnPropertyDescriptor(Controller.prototype, 'handler')!]) as [any, any, any]));
  const context = {
    getHandler: () => Controller.prototype.handler,
    getClass: () => Controller,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  const guard = new AccessGuard(new Reflector(), { assert } as unknown as AccessService);
  return { result: guard.canActivate(context), assert, request };
}

describe('AccessGuard', () => {
  it('asks for the declared level on the id of the path and keeps what it found', async () => {
    for (const onClass of [false, true]) {
      const { result, assert, request } = run(RULE, { params: { id: ID }, user: USER }, undefined, onClass);
      await expect(result).resolves.toBe(true);
      expect(assert).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1', roles: ['contributor'] }), 'ontology', ID, 'edit');
      expect(request.itemAccess).toEqual({ type: 'ontology', id: ID, level: 'owner' });
    }
  });

  it("lets 'in-service' pass without looking at anything", async () => {
    const { result, assert, request } = run('in-service', {});
    await expect(result).resolves.toBe(true);
    expect(assert).not.toHaveBeenCalled();
    expect(request.itemAccess).toBeUndefined();
  });

  it.each<[string, AccessDeclaration | undefined, Record<string, any>, any]>([
    ['the parameter is missing in the route', RULE, { params: { other: ID }, user: USER }, InternalServerErrorException],
    ['there are no parameters', RULE, { user: USER }, InternalServerErrorException],
    ['nothing is declared', undefined, { params: { id: ID }, user: USER }, InternalServerErrorException],
    ['the parameter is missing, even without a user', RULE, { params: {} }, InternalServerErrorException],
    ['there is no user', RULE, { params: { id: ID } }, ForbiddenException],
    ['the id is malformed', RULE, { params: { id: 'nope' }, user: USER }, ZodValidationException],
  ])('refuses when %s, without reading the item', async (_name, rule, request, error) => {
    const { result, assert } = run(rule, request);
    await expect(result).rejects.toBeInstanceOf(error);
    expect(assert).not.toHaveBeenCalled();
    expect(request.itemAccess).toBeUndefined();
  });

  it('passes the refusal on and keeps nothing', async () => {
    const refusal = itemNotFound('ontology', ID);
    const { result, request } = run(RULE, { params: { id: ID }, user: USER }, jest.fn().mockRejectedValue(refusal));
    await expect(result).rejects.toBe(refusal);
    expect(request.itemAccess).toBeUndefined();
  });

  it.each<[boolean, AccessDeclaration, unknown[]]>([
    [false, RULE, [JwtAuthGuard, RolesGuard, PermissionsGuard, AccessGuard]],
    [true, RULE, [JwtAuthGuard, WebSessionOnlyGuard, RolesGuard, PermissionsGuard, AccessGuard]],
    [false, 'in-service', [JwtAuthGuard, RolesGuard, PermissionsGuard]],
  ])('@Auth() runs it last, after the permissions (web session %s, %j)', (webSessionOnly, access, guards) => {
    class Controller {
      @Auth({ webSessionOnly, access })
      handler() {}
    }
    expect(Reflect.getMetadata(GUARDS_METADATA, Controller.prototype.handler)).toEqual(guards);
  });
});
