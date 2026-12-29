import { ApiError } from '../../../services/api';
import { contextSizeMessage } from '../../../services/semanticModelSuggestions';

export interface RunError {
  message: string;
  /** Choosing other tables can solve it. */
  aboutTables: boolean;
  /** The step before can solve it: the words of the button that goes there. */
  changeLabel?: string;
  /** The connection a test can solve it for. */
  testConnectionId?: string;
}

/** Words for a run that could not be created. */
export function runErrorMessage(err: unknown, nameOf: (connectionId: string) => string): RunError {
  const tooLarge = contextSizeMessage(err);
  if (tooLarge) return { message: tooLarge, aboutTables: false, changeLabel: 'Change the context' };
  if (err instanceof ApiError) {
    const details = (err.details ?? {}) as { connectionId?: string; reason?: string; limit?: string; max?: number };
    if (err.code === 'SOURCE_NOT_DISCOVERABLE') {
      const name = details.connectionId ? nameOf(details.connectionId) : 'A connection';
      if (details.reason === 'unity_catalog_required') {
        return { message: `Knecta reads Databricks tables only from Unity Catalog, and those chosen from ${name} are not in it. Choose tables that are, or another connection.`, aboutTables: true };
      }
      return details.reason === 'not_tested'
        ? { message: `${name} was never tested successfully. Test it, then start again.`, aboutTables: true, testConnectionId: details.connectionId }
        : { message: `Knecta cannot list the tables of ${name} yet. Choose tables from other connections.`, aboutTables: true };
    }
    if (err.code === 'SELECTION_TOO_LARGE') {
      const limit = typeof details.max === 'number' ? `${details.max.toLocaleString('en-US')} ${details.limit === 'connections' ? 'connections' : 'tables'}` : 'fewer tables';
      return { message: `A model takes at most ${limit}. Remove some to go on.`, aboutTables: true };
    }
    if (err.code === 'SEMANTIC_MODEL_NAME_TAKEN') return { message: 'A semantic model already has this name. Choose another one, then start again.', aboutTables: false, changeLabel: 'Change the name' };
    if (err.status === 404) return { message: 'A connection of the selection no longer exists. Remove its tables, then start again.', aboutTables: true };
    if (err.status === 403) return { message: 'You do not have permission to generate a model from these connections.', aboutTables: false };
  }
  return { message: err instanceof Error && err.message ? err.message : 'Failed to start agent', aboutTables: false };
}
