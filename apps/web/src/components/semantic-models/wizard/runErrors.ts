import { ApiError } from '../../../services/api';
import { CONTEXT_FILE_READING, DRAFT_CHANGED, DRAFT_INCOMPLETE, DRAFT_NOT_FOUND, SEMANTIC_MODEL_NAME_TAKEN, accessSentence } from '../../../services/errorCodes';
import type { WizardStepKey } from '../../../services/semanticModelDrafts';
import { providerFaultText } from '../../../utils/providerFault';
import { contextSizeMessage } from '../../../services/semanticModelSuggestions';

/** Said wherever a draft turns out to be gone. */
export const DRAFT_GONE = 'This draft no longer exists. It started a run, was deleted, or was not changed for 7 days.';

export interface RunError {
  message: string;
  /** The step that can solve it, and the words of the button that goes there. */
  fix?: { step: WizardStepKey; label: string };
  /** The connection a test can solve it for. */
  testConnectionId?: string;
}

const TABLES = { step: 'tables', label: 'Change tables' } as const;
const CONNECTIONS = { step: 'connections', label: 'Change connections' } as const;

/** Words for a run that could not be created. `canOpenProviders`: `useCanOpenLlmProviders()`. */
export function runErrorMessage(err: unknown, nameOf: (connectionId: string) => string, canOpenProviders = false): RunError {
  const tooLarge = contextSizeMessage(err);
  if (tooLarge) return { message: tooLarge, fix: { step: 'context', label: 'Change the context' } };
  if (err instanceof ApiError) {
    const details = (err.details ?? {}) as { connectionId?: string; reason?: string; limit?: string; max?: number; missing?: string[] };
    const provider = providerFaultText(err.code, canOpenProviders);
    if (provider) return { message: provider };
    if (err.code === DRAFT_NOT_FOUND) return { message: DRAFT_GONE };
    if (err.code === CONTEXT_FILE_READING) return { message: 'A file is still being read. Start again when it is done, or remove it.', fix: { step: 'context', label: 'See the files' } };
    if (err.code === DRAFT_CHANGED) return { message: 'This draft is being changed in another tab. Reload the page to see the changes, then start again.' };
    if (err.code === DRAFT_INCOMPLETE) {
      return details.missing?.includes('name')
        ? { message: 'The model has no name. Give it one, then start again.', fix: { step: 'name', label: 'Add a name' } }
        : { message: 'No tables are chosen. Choose some, then start again.', fix: TABLES };
    }
    if (err.code === 'SOURCE_NOT_DISCOVERABLE') {
      const name = details.connectionId ? nameOf(details.connectionId) : 'A connection';
      if (details.reason === 'unity_catalog_required') {
        return { message: `Knecta reads Databricks tables only from Unity Catalog, and those chosen from ${name} are not in it. Choose tables that are, or another connection.`, fix: TABLES };
      }
      return details.reason === 'not_tested'
        ? { message: `${name} was never tested successfully. Test it, then start again.`, fix: CONNECTIONS, testConnectionId: details.connectionId }
        : { message: `Knecta cannot list the tables of ${name} yet. Choose tables from other connections.`, fix: CONNECTIONS };
    }
    if (err.code === 'SELECTION_TOO_LARGE') {
      const limit = typeof details.max === 'number' ? `${details.max.toLocaleString('en-US')} ${details.limit === 'connections' ? 'connections' : 'tables'}` : 'fewer tables';
      return { message: `A model takes at most ${limit}. Remove some to go on.`, fix: details.limit === 'connections' ? CONNECTIONS : TABLES };
    }
    if (err.code === SEMANTIC_MODEL_NAME_TAKEN) return { message: 'A semantic model already has this name. Choose another one, then start again.', fix: { step: 'name', label: 'Change the name' } };
    if (err.status === 404) return { message: 'A connection of the selection was deleted, or you have no access to it any more. Take it out, then start again.', fix: CONNECTIONS };
    if (err.status === 403) return { message: accessSentence(err.code) ?? 'You do not have permission to generate a model from these connections.' };
  }
  return { message: err instanceof Error && err.message ? err.message : 'Failed to start agent' };
}
