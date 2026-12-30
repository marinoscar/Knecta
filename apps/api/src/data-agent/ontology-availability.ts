import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { AccessLevel } from '../access/access-items';
import type { OntologyAccess } from './data-agent.responses';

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

export const ONTOLOGY_ACCESS_REMOVED = 'ONTOLOGY_ACCESS_REMOVED';

/** 403 on a chat of the person whose ontology they no longer have access to (ACC.7, #1381). The chat itself stays readable. */
export class OntologyAccessRemovedException extends ForbiddenException {
  constructor() {
    super({
      code: ONTOLOGY_ACCESS_REMOVED,
      message: 'You no longer have access to the ontology of this chat',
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

/** Whether the owner of a chat can ask in it, from their level on its ontology (`docs/specs/ACCESS-CONTROL.md` §9). */
export function ontologyAccessOf(
  level: AccessLevel | null | undefined,
  ontology: { dataAgentEnabled: boolean; status?: string } | null | undefined,
): OntologyAccess {
  if (!level || !ontology) return 'none';
  return isOntologyAvailableForAgent(ontology) ? 'ok' : 'off';
}
