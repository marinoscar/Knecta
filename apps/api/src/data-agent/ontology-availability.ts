import { ConflictException } from '@nestjs/common';

/**
 * "Available in the Data Agent" (BM.2, docs/specs/BENCHMARKS.md §6).
 *
 * The one rule for whether the Data Agent may answer on an ontology. It is
 * applied by `DataAgentService.assertOntologyAvailableForAgent` (chat
 * creation, message creation, the stream endpoint) and by the MCP tools.
 *
 * `allowDisabled` lets the benchmark runner answer on a switched-off
 * ontology. Only code under `apps/api/src/benchmarks/` may pass it;
 * `test/architecture/ontology-availability.spec.ts` enforces that.
 */
export interface OntologyAvailabilityOptions {
  allowDisabled?: boolean;
}

export const ONTOLOGY_NOT_AVAILABLE = 'ONTOLOGY_NOT_AVAILABLE';

/** 409 with body code ONTOLOGY_NOT_AVAILABLE */
export class OntologyNotAvailableException extends ConflictException {
  constructor() {
    super({
      code: ONTOLOGY_NOT_AVAILABLE,
      message: 'This ontology is not available in the Data Agent',
    });
  }
}

/** True when the Data Agent may use the ontology under these options */
export function isOntologyAvailableForAgent(
  ontology: { dataAgentEnabled: boolean; status?: string },
  options: OntologyAvailabilityOptions = {},
): boolean {
  // Being deleted (#747): its chats and its graph are going, for every caller
  if (ontology.status === 'deleting') return false;
  return ontology.dataAgentEnabled !== false || options.allowDisabled === true;
}
