/**
 * In-process events of ontologies (emitted with @nestjs/event-emitter's
 * EventEmitter2). The Ontology Doctor listens to them; its module imports
 * OntologiesModule, so OntologiesService cannot call it.
 */
import { Logger } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';

/** The graph was rebuilt and the ontology is `ready`. */
export const ONTOLOGY_REBUILT_EVENT = 'ontology.rebuilt';

export interface OntologyRebuiltEvent {
  ontologyId: string;
  userId: string;
}

/** The ontology is being deleted (#747): whoever works on it ends that work. Listeners are awaited. */
export const ONTOLOGY_DELETION_STARTED_EVENT = 'ontology.deletion_started';

export interface OntologyDeletionStartedEvent {
  ontologyId: string;
}

const logger = new Logger('OntologyEvents');

/** Never throws and waits for no listener: the rebuild it follows is done. */
export function announceRebuild(events: EventEmitter2 | undefined, ontologyId: string, userId: string): void {
  try {
    events?.emit(ONTOLOGY_REBUILT_EVENT, { ontologyId, userId } satisfies OntologyRebuiltEvent);
  } catch (error) {
    logger.warn(`Could not announce the rebuild of ontology ${ontologyId} (${error instanceof Error ? error.name : 'unknown'})`);
  }
}

/** Never throws; resolves when every listener has ended its work. */
export async function announceDeletion(events: EventEmitter2 | undefined, ontologyId: string): Promise<void> {
  try {
    await events?.emitAsync(ONTOLOGY_DELETION_STARTED_EVENT, { ontologyId } satisfies OntologyDeletionStartedEvent);
  } catch (error) {
    logger.warn(`Could not announce the deletion of ontology ${ontologyId} (${error instanceof Error ? error.name : 'unknown'})`);
  }
}
