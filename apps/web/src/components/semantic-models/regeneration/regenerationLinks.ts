/**
 * Links that open the semantic model page with a regeneration ready to
 * confirm (used by the Ontology Doctor, OD.8): `?regenerate=<dataset>`
 * (repeated) opens the regenerate dialog for those datasets,
 * `?addTables=<schema.table>` (repeated) the dialog that adds tables, and
 * `?changes=1` the Schema changes dialog. `?addDataset=1` opens "Add dataset"
 * (#623). A link only opens the dialog: a run
 * starts when the user confirms it there. The params are dropped once read, so
 * a reload or Back does not open the dialog again.
 */
import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { RegenerationTarget } from './RegenerateDialog';

/** Past this many tables the link opens "Schema changes", where the user picks them, and stays short. */
export const MAX_LINKED_TABLES = 20;

const withList = (path: string, key: string, values: string[]) =>
  values.length > 0 ? `${path}?${new URLSearchParams(values.map((v) => [key, v])).toString()}` : path;

export function regenerateLink(modelId: string, datasets: string[]): string {
  return withList(`/semantic-models/${modelId}/datasets`, 'regenerate', datasets);
}

export function addTablesLink(modelId: string, tables: string[]): string {
  const path = `/semantic-models/${modelId}`;
  return tables.length === 0 || tables.length > MAX_LINKED_TABLES ? `${path}?changes=1` : withList(path, 'addTables', tables);
}

export interface RegenerationLinkOptions {
  /** The model is loaded. */
  ready: boolean;
  /** `semantic_models:generate`: without it only `changes` opens. */
  canGenerate: boolean;
  /** `semantic_models:write`: "Add dataset". */
  canWrite: boolean;
  start: (target: RegenerationTarget) => void;
  openChanges: () => void;
  openAddDataset: () => void;
  /** The link asks for a generation the reader may not start. */
  onRefused: (message: string) => void;
}

/** Opens the dialog the address asks for, once. */
export function useRegenerationLink({ ready, canGenerate, canWrite, start, openChanges, openAddDataset, onRefused }: RegenerationLinkOptions): void {
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (!ready) return;
    const datasets = params.getAll('regenerate').filter(Boolean);
    const tables = params.getAll('addTables').filter(Boolean);
    const changes = params.has('changes');
    const add = params.has('addDataset');
    if (datasets.length === 0 && tables.length === 0 && !changes && !add) return;
    if (canGenerate && datasets.length > 0) start({ scope: 'datasets', datasets });
    else if (canGenerate && tables.length > 0) start({ scope: 'new_tables', tables });
    else if (changes) openChanges();
    else if (add && canWrite) openAddDataset();
    else if (add) onRefused('Adding a dataset needs the semantic model write permission.');
    else onRefused('Regenerating datasets or adding tables needs someone who may generate semantic models.');
    setParams(
      (cur) => {
        const next = new URLSearchParams(cur);
        for (const key of ['regenerate', 'addTables', 'changes', 'addDataset']) next.delete(key);
        return next;
      },
      { replace: true },
    );
  }, [ready, canGenerate, canWrite, params, setParams, start, openChanges, openAddDataset, onRefused]);
}
