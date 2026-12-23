/**
 * The proof of a relationship between two sources of the model, as the full
 * examination calls it (#648). Nothing proves one yet: the comparison across
 * connections is built in #645, and `OntologyDoctorModule` then provides it
 * here in place of `CrossSourceProverUnavailable`.
 */
import { Injectable } from '@nestjs/common';
import type { OSIDataset } from '../../../../semantic-models/agent/osi/types';
import type { ProposedRelationship } from '../../../../semantic-models/agent/relationships/relationship-proposals';
import type { DoctorEvidence, DoctorSeverity } from '../../doctor.types';
import type { ExaminationWarehouse } from './examination';

/** One end of the relationship, and where its table is. */
export interface CrossSourceEnd {
  dataset: OSIDataset;
  warehouse: ExaminationWarehouse;
}

export interface CrossSourceProofRequest {
  relationship: ProposedRelationship;
  from: CrossSourceEnd;
  to: CrossSourceEnd;
  /** Aborted when the examination has to stop. */
  signal: AbortSignal;
}

/** `reason` is a code of `doctor-export.ts`; `evidence` holds counts and codes only, never a value. */
export type CrossSourceVerdict =
  | { status: 'passed' }
  /** It ran and speaks against the join. */
  | { status: 'failed'; severity: DoctorSeverity; reason: string; evidence?: DoctorEvidence }
  | { status: 'inconclusive'; reason: string; evidence?: DoctorEvidence };

/** Also the injection token. An implementation reads only, and never throws for what a warehouse answers. */
export abstract class CrossSourceRelationshipProver {
  abstract prove(request: CrossSourceProofRequest): Promise<CrossSourceVerdict>;
}

@Injectable()
export class CrossSourceProverUnavailable extends CrossSourceRelationshipProver {
  async prove(): Promise<CrossSourceVerdict> {
    return { status: 'inconclusive', reason: 'cross_source_not_available' };
  }
}
