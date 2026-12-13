import { Injectable, Logger } from '@nestjs/common';

/**
 * Why an ontology's Neo4j graph changed.
 * - `created`: a new graph was written for a new ontology
 * - `rebuilt`: the graph was deleted and reloaded from the semantic model
 *   (sent after the rebuild finishes, whether it succeeded or failed)
 * - `deleted`: the graph and the ontology were deleted
 */
export type OntologyGraphChangeReason = 'created' | 'rebuilt' | 'deleted';

export interface OntologyGraphChange {
  ontologyId: string;
  reason: OntologyGraphChangeReason;
}

export type OntologyGraphChangeListener = (change: OntologyGraphChange) => void | Promise<void>;

/**
 * A small callback registry for "ontology graph changed" notifications.
 *
 * Services that cache anything derived from an ontology's graph (for example
 * the join path resolver) register a listener and drop their cache for that
 * ontology when it fires:
 *
 * ```ts
 * constructor(graphEvents: OntologyGraphEventsService) {
 *   graphEvents.onGraphChanged(({ ontologyId }) => this.cache.delete(ontologyId));
 * }
 * ```
 *
 * `OntologiesService` calls `notifyGraphChanged` after create, rebuild and
 * delete. A listener that throws or rejects is logged and never breaks the
 * operation or the other listeners.
 */
@Injectable()
export class OntologyGraphEventsService {
  private readonly logger = new Logger(OntologyGraphEventsService.name);
  private readonly listeners = new Set<OntologyGraphChangeListener>();

  /**
   * Register a listener. Returns a function that unregisters it.
   */
  onGraphChanged(listener: OntologyGraphChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Notify every listener. Resolves once all listeners have settled.
   */
  async notifyGraphChanged(ontologyId: string, reason: OntologyGraphChangeReason): Promise<void> {
    const change: OntologyGraphChange = { ontologyId, reason };
    await Promise.all(
      [...this.listeners].map(async (listener) => {
        try {
          await listener(change);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.logger.warn(`Ontology graph change listener failed (${reason} ${ontologyId}): ${message}`);
        }
      }),
    );
  }
}
