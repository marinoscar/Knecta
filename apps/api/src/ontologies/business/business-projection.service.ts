import { Injectable } from '@nestjs/common';

/**
 * The Neo4j projection of the business layer (epic #202, 4.4).
 *
 * BO.4 calls it after every committed write; BO.6 implements it. Until then
 * both methods do nothing. A projection is derived data: a failure here never
 * undoes a write (the caller logs it), and the projection is rebuilt from
 * Postgres, never edited in place.
 */
@Injectable()
export class BusinessProjectionService {
  /**
   * Re-project the named concepts (and, in BO.6, every concept that
   * references them). Names may include concepts that no longer exist
   * (deleted, or the old name of a rename): their nodes are removed.
   * Without names, the whole ontology.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async refresh(ontologyId: string, conceptNames?: string[]): Promise<void> {
    // BO.6
  }

  /** Remove the whole business projection of an ontology. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async removeAll(ontologyId: string): Promise<void> {
    // BO.6
  }
}
