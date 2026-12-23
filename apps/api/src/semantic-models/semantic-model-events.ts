/**
 * In-process events of semantic models (emitted with @nestjs/event-emitter's
 * EventEmitter2). A service that raises `modelVersion` announces it here, once,
 * after its transaction has committed, and knows nothing of who listens.
 *
 * Subscribe with:
 *   @OnEvent(SEMANTIC_MODEL_CHANGED_EVENT)
 *   handle(event: SemanticModelChangedEvent) { ... }
 *
 * The Ontology Doctor listens to it to check the ontologies built on the model.
 */
import { Logger } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';

export const SEMANTIC_MODEL_CHANGED_EVENT = 'semantic_model.changed';

export interface SemanticModelChangedEvent {
  semanticModelId: string;
  /** Null when no person made the change. */
  userId: string | null;
}

const logger = new Logger('SemanticModelEvents');

/** Never throws and waits for no listener: the write it follows is done. */
export function announceModelChange(events: EventEmitter2 | undefined, semanticModelId: string, userId: string | null): void {
  try {
    events?.emit(SEMANTIC_MODEL_CHANGED_EVENT, { semanticModelId, userId } satisfies SemanticModelChangedEvent);
  } catch (error) {
    logger.warn(`Could not announce the change of semantic model ${semanticModelId} (${error instanceof Error ? error.name : 'unknown'})`);
  }
}
