import { ROLES } from '../common/constants/roles.constants';

const SYSTEM = Symbol('system actor');

/** Work that no person started. Not a user: it has no id, and no request can carry one. */
export interface SystemActor {
  readonly [SYSTEM]: true;
}

const SYSTEM_ACTOR: SystemActor = Object.freeze({ [SYSTEM]: true as const });

/** Who asks. `RequestUser`, and what MCP and jobs know of their user, fit it. */
export interface PersonActor {
  readonly id: string;
  readonly roles: readonly string[];
}

export type AccessActor = PersonActor | SystemActor;

/**
 * The actor of scheduled check-ups, retention and projections. It passes every
 * check, so only the files listed in `test/architecture/access-control.spec.ts`
 * use it. Never for work a person started: pass that person.
 */
export const systemActor = (): SystemActor => SYSTEM_ACTOR;

export const isSystemActor = (actor: AccessActor): actor is SystemActor => actor === SYSTEM_ACTOR;

/** The role `admin`: owner of everything. */
export const isAdministrator = (person: PersonActor): boolean => person.roles.includes(ROLES.ADMIN);
