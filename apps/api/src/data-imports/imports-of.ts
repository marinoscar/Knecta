import { isAdministrator, type PersonActor } from '../access/access-actor';

/**
 * The imports a person may see and change (#1378): their own, and for an
 * administrator all. An import has no grants; other people reach its data by a
 * grant on its connection. Every read takes it, so another person's
 * import is as one that does not exist.
 */
export const importsOf = (person: PersonActor): { createdByUserId?: string } => {
  if (isAdministrator(person)) return {};
  // Prisma leaves `undefined` out of a filter: without an id it would match every import
  if (!person.id) throw new Error('Data imports were asked for a person without an id');
  return { createdByUserId: person.id };
};
