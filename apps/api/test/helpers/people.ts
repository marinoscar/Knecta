import type { PersonActor } from '../../src/access/access-actor';

/** An administrator, for the specs that are not about access: they reach every item. */
export const asAdmin = (id = 'admin-1'): PersonActor => ({ id, roles: ['admin'] });
