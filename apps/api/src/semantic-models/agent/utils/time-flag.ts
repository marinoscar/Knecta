/**
 * The one rule for `dimension.is_time` when a model proposes it (#511).
 *
 * A field is a time dimension when its column has a date or time data type,
 * or when it is text with a detected date format and the model says so.
 * Nothing else: a model cannot flag a number or plain text as time, and it
 * cannot unflag a date-typed column. `describe_datasets` (`buildDataset`)
 * and `repair_model` (`applyRepairEdits`) both decide through
 * `resolveTimeFlag`, so they cannot drift. The routes a person edits a model
 * through do not use it: a person may set the flag. Pure functions.
 */
import { columnKind } from '../../../discovery/table-profile-sql';

export interface TimeFlagEvidence {
  /** The column's data type is a date or time type. */
  temporalType: boolean;
  /** The profile detected a date format in the column's text values. */
  dateFormat: boolean;
}

/** Evidence from a profiled column and, when known, the data type the document records for the field. */
export function timeFlagEvidence(
  column: { dataType?: string | null; dateFormat?: string | null } | null | undefined,
  declaredDataType?: unknown,
): TimeFlagEvidence {
  return {
    temporalType:
      columnKind(column?.dataType) === 'temporal' ||
      (typeof declaredDataType === 'string' && columnKind(declaredDataType) === 'temporal'),
    dateFormat: !!column?.dateFormat,
  };
}

/** The value `is_time` takes given what the model proposed and the evidence. */
export function resolveTimeFlag(proposed: boolean | null | undefined, evidence: TimeFlagEvidence): boolean {
  if (evidence.temporalType) return true;
  return proposed === true && evidence.dateFormat;
}

/** Whether a proposed `is_time` value agrees with the evidence. */
export function timeFlagSupported(proposed: boolean, evidence: TimeFlagEvidence): boolean {
  return resolveTimeFlag(proposed, evidence) === proposed;
}
