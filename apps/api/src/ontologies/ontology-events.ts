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

const logger = new Logger('OntologyEvents');

/** Never throws and waits for no listener: the rebuild it follows is done. */
export function announceRebuild(events: EventEmitter2 | undefined, ontologyId: string, userId: string): void {
  try {
    events?.emit(ONTOLOGY_REBUILT_EVENT, { ontologyId, userId } satisfies OntologyRebuiltEvent);
  } catch (error) {
    logger.warn(`Could not announce the rebuild of ontology ${ontologyId} (${error instanceof Error ? error.name : 'unknown'})`);
  }
}
