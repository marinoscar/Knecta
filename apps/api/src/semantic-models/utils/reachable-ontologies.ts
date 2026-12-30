import type { PersonActor } from '../../access/access-actor';
import type { AccessService } from '../../access/access.service';

/** Who reads an answer that names ontologies. */
export interface OntologyReader {
  person: PersonActor;
  access: AccessService;
}

/** The rows of ontologies the person reaches, in lists that each say which ontology a row is of. One query. */
export async function onlyOfReachableOntologies<T extends { ontologyId: string }[][]>(access: AccessService, person: PersonActor, lists: readonly [...T]): Promise<T> {
  const ids = [...new Set(lists.flatMap((rows) => rows.map((row) => row.ontologyId)))];
  const reached = await access.levelsOf(person, 'ontology', ids);
  return lists.map((rows) => rows.filter((row) => reached.has(row.ontologyId))) as T;
}
