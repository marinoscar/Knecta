// What change history stores (epic #1146, docs/specs/CHANGE-HISTORY.md, "GET /change-history/stats").
import { api } from './api';

export interface ChangeHistoryStats {
  versions: number;
  /** Semantic models with a history. */
  semanticModels: number;
  /** Ontologies whose business layer has a history. */
  ontologies: number;
  /** Size of the history tables with their indexes. */
  bytes: number;
  pinnedVersions: number;
}

/** Counts only; `system_settings:read`. */
export function getChangeHistoryStats(): Promise<ChangeHistoryStats> {
  return api.get<ChangeHistoryStats>('/change-history/stats');
}
