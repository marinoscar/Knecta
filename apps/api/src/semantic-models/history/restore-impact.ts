import type { PersonActor } from '../../access/access-actor';
import type { AccessService } from '../../access/access.service';
import type { ElementUsers } from '../../ontologies/field-dependents';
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
