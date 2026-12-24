/**
 * Does a text column hold dates? (#561)
 *
 * The question the profile step answers during generation
 * (`agent/profile/table-profile.ts`), for one column: the same number of
 * values, the same detection (`detectDateFormat`) and the same deny patterns.
 * The query is the one for a single column (`getTopColumnValues`), whose sample
 * leaves out the empty rows. The profile step reads all columns of a table from
 * one sample, so in a mostly empty column this can find dates where that did
 * not. The values stay in this function: the result is a decision and a reason
 * code.
 */
import { DATE_FORMAT_PROBE_VALUES, type ProfileDiscovery, type ProfileSettings, detectDateFormat } from '../agent/profile/table-profile';
import { compileDenyPatterns } from '../../ontologies/value-index/deny-patterns';
import { resolveTimeFlag } from '../agent/utils/time-flag';
import type { PlannedTimeFlag, TimeFlagDecision, TimeFlagReason } from '../agent/utils/time-flag-plan';

export interface TimeFlagProbeResult {
  decision: TimeFlagDecision;
  reason: TimeFlagReason;
  /** Class name of the error when the query failed; never its message, which can quote a value. */
  error?: string;
}

export async function probeTimeFlag(
  discovery: Pick<ProfileDiscovery, 'getTopColumnValues'>,
  /** The connection of the field's dataset; null when it cannot be told, and nothing is read. */
  connection: { connectionId: string; databaseName: string } | null,
  planned: Pick<PlannedTimeFlag, 'field' | 'target'>,
  settings: ProfileSettings,
): Promise<TimeFlagProbeResult> {
  const { field, target } = planned;
  // No value of a deny-pattern column is read at all, whatever the field is called
  const names = [field, ...(target ? [target.column] : [])];
  if (names.some(compileDenyPatterns(settings.denyPatterns).name)) {
    return { decision: 'left', reason: 'deny_pattern' };
  }
  if (!target) return { decision: 'left', reason: 'probe_failed', error: 'NotAPlainColumn' };
  if (!connection) return { decision: 'left', reason: 'probe_failed', error: 'SourceUnknown' };

  let values: string[];
  try {
    const limit = Math.max(settings.maxSampleValues, DATE_FORMAT_PROBE_VALUES);
    values = (
      await discovery.getTopColumnValues(
        connection.connectionId,
        connection.databaseName,
        target.schema,
        target.table,
        target.column,
        settings.sampleRows,
        limit,
      )
    ).data;
  } catch (err) {
    return { decision: 'left', reason: 'probe_failed', error: err instanceof Error ? err.constructor.name : 'Error' };
  }
  if (values.length === 0) return { decision: 'clear', reason: 'empty_column' };
  return resolveTimeFlag(true, { temporalType: false, dateFormat: detectDateFormat(values) !== null })
    ? { decision: 'keep', reason: 'date_format' }
    : { decision: 'clear', reason: 'no_date_format' };
}
