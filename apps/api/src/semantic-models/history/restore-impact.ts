import type { PersonActor } from '../../access/access-actor';
import type { AccessService } from '../../access/access.service';
import { readUsersOfChange, type ElementUsers } from '../../ontologies/field-dependents';
import type { PrismaService } from '../../prisma/prisma.service';
import { ontologiesOutOfDate } from '../utils/ontologies-out-of-date';
import { onlyOfReachableOntologies } from '../utils/reachable-ontologies';

/** How much of an impact is about ontologies the person does not reach: a number each, never a name. */
export interface HiddenImpact {
  verifiedQueries: number;
  concepts: number;
  ontologiesOutOfDate: number;
}

export const NONE_HIDDEN: Readonly<HiddenImpact> = { verifiedQueries: 0, concepts: 0, ontologiesOutOfDate: 0 };

/** The verified queries and concepts of ontologies the person reaches, and the number of the others. */
export async function visibleUsers(
  access: AccessService,
  person: PersonActor,
  { verifiedQueries, concepts }: ElementUsers,
): Promise<ElementUsers & { hidden: Pick<HiddenImpact, 'verifiedQueries' | 'concepts'> }> {
  const [queries, named] = await onlyOfReachableOntologies(access, person, [verifiedQueries, concepts]);
  return {
    verifiedQueries: queries,
    concepts: named,
    hidden: { verifiedQueries: verifiedQueries.length - queries.length, concepts: concepts.length - named.length },
  };
}

// What an import needs of the same read: it goes through here (OSL.9, #1512)
export { mappableNames, type LostMapping } from '../../ontologies/field-dependents';

/**
 * What a model that becomes `after` takes from its ontologies: who of them
 * loses something (all, and those the person reaches) and which ontologies
 * then need a rebuild. Reads only. Used by the restore of a whole model and by
 * an import (OSL.9, #1512).
 */
export async function readImpactOfChange(
  prisma: PrismaService,
  access: AccessService,
  person: PersonActor,
  target: Parameters<typeof readUsersOfChange>[1],
  change: Parameters<typeof readUsersOfChange>[2],
) {
  const [users, outOfDate] = await Promise.all([
    readUsersOfChange(prisma, target, change),
    ontologiesOutOfDate(prisma, target.semanticModelId, change.after, { person, access }),
  ]);
  return { users, visible: await visibleUsers(access, person, users), outOfDate };
}
