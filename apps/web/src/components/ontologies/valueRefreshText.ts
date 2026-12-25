// The words of a refresh of the value index (#825): how far it is, and what
// its error codes mean. Counts only: the API never returns a value.
import type { JobProgressView } from '../../types/jobProgress';
import { CATCHES_UP } from '../../ui';

/** After "Connection lost." while a refresh is followed. */
export const VALUES_CONNECTION_LOST = `This does not stop the indexing of the values. ${CATCHES_UP}`;

const INTERNAL = 'Something went wrong on the server: try again, and tell your administrator if it happens again.';

const ERROR_SENTENCE: Record<string, string> = {
  interrupted: 'The server restarted while the values were being indexed: try again to finish it.',
  model_source_missing: 'The semantic model has no connection to read the values from: check its connections, then try again.',
  internal: INTERNAL,
};

/** One sentence with a next action, never the code. */
export const refreshErrorText = (code: string | null): string =>
  code && Object.prototype.hasOwnProperty.call(ERROR_SENTENCE, code) ? ERROR_SENTENCE[code] : INTERNAL;

/** Its one step; null until the fields are counted. */
const countedFields = (refresh: JobProgressView) => {
  const step = refresh.steps[0];
  return step && step.done !== null && step.total !== null ? { done: step.done, total: step.total } : null;
};

/** "Indexing values · 3 of 20 fields" */
export function refreshLine(refresh: JobProgressView): string {
  const fields = countedFields(refresh);
  return fields ? `Indexing values · ${fields.done} of ${fields.total} ${fields.total === 1 ? 'field' : 'fields'}` : 'Indexing values · counting the fields';
}

/** Null while its share is not known. */
export const refreshPercent = (refresh: JobProgressView): number | null => (countedFields(refresh) ? refresh.percent : null);
