/**
 * OD.5 (#573): the business ontology layer of a check-up, from the stored
 * ontology row, the concept mappings, the projection flag and the value-index
 * outcomes. Pure: `DoctorInputsService` did the reading, and nothing is
 * changed. Names and codes only. Design record:
 * docs/research/ontology-doctor.md, 6.3.
 */
import { indexSemanticModel } from '../../business/business-expressions';
import { findMappingGaps } from '../../business/business-seed';
import type { ConceptMapping } from '../../business/business.types';
import type { ValueSkipReason } from '../../value-index/value-index.types';
import { isOutOfDate } from '../../../semantic-models/utils/semantic-model-hash';
import type { DependencyIndex } from '../dependency-index';
import {
  DoctorCheckResult,
  DoctorEvidence,
  DoctorFindingCode,
  DoctorSubject,
  FINDING_CATALOGUE,
  RawFinding,
  doctorSubject,
  emptyAffects,
} from '../doctor.types';
import { checkResult, sortedNames } from './check-helpers';

/** The outcome of one field in the last value-index build; never a value. */
export interface ValueIndexFieldStat {
  dataset: string;
  field: string;
  indexed: boolean;
  reasonSkipped: string | null;
  /** How many different values it had; null or absent when that was not counted. */
  distinctCount?: number | null;
}

export interface OntologyCheckInput {
  ontology: {
    /** `creating`, `ready` or `failed`. */
    status: string;
    /** Hash of the model the graph was last built from; null when it was not recorded. */
    sourceModelHash: string | null;
  };
  /** The stored document; never changed. */
  model: unknown;
  /** Every stored concept mapping, in the Ossie shape. */
  conceptMappings: readonly ConceptMapping[];
  projectionStale: boolean;
  valueIndexStats: readonly ValueIndexFieldStat[];
  index: DependencyIndex;
}

const FAILED_READS: ReadonlySet<string> = new Set<ValueSkipReason>(['stats_failed', 'values_failed', 'source_unavailable', 'source_unresolved']);

export function runOntologyChecks(input: OntologyCheckInput): DoctorCheckResult {
  const { ontology, model, conceptMappings, projectionStale, valueIndexStats, index } = input;
  const findings: RawFinding[] = [];
  const notes: string[] = [];
  const add = (code: DoctorFindingCode, subject: DoctorSubject, evidence: DoctorEvidence = {}) =>
    findings.push({
      code,
      severity: FINDING_CATALOGUE[code].defaultSeverity,
      layer: 'business_ontology',
      subject,
      concepts: index.conceptsOf(subject),
      affects: emptyAffects(),
      evidence,
    });

  if (ontology.status === 'failed') add('ontology_not_ready', doctorSubject.ontology());
  if (ontology.status === 'creating' || ontology.status === 'deleting') {
    // The build under way replaces the recorded hash; a deletion that began during the check-up ends it
    notes.push('ontology_building');
  } else if (isOutOfDate(ontology.sourceModelHash, model)) {
    add('ontology_out_of_date', doctorSubject.ontology());
  } else if (!ontology.sourceModelHash && ontology.status !== 'failed') {
    // An ontology built before hashes were recorded
    notes.push('build_state_unknown');
  }
  if (projectionStale) add('projection_stale', doctorSubject.ontology());

  // Without readable datasets every mapping would look broken
  const comparable = conceptMappings.length === 0 || indexSemanticModel(model) !== null;
  if (comparable) {
    // The missing names behind the `unknown_dataset` and `unknown_field` reasons of `deriveStatus`: both read the same references
    for (const gap of findMappingGaps([...conceptMappings], model)) {
      add('concept_mapping_broken', doctorSubject.concept(gap.concept), {
        missingDatasets: sortedNames(gap.missingDatasets),
        missingFields: sortedNames(gap.missingFields),
      });
    }
  } else {
    notes.push(`mappings_not_checked:${conceptMappings.length}`);
  }

  for (const s of valueIndexStats) {
    if (!s.indexed && s.reasonSkipped && FAILED_READS.has(s.reasonSkipped)) {
      add('value_index_field_failed', doctorSubject.field(s.dataset, s.field), { reason: s.reasonSkipped });
    }
  }

  return checkResult('business_ontology', findings, {
    checked: comparable ? conceptMappings.length : 0,
    incomplete: notes.length > 0,
    notes,
  });
}
