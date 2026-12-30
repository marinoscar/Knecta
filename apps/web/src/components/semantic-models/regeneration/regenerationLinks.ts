/**
 * Links that open the semantic model page with a regeneration ready to
 * confirm (used by the Ontology Doctor, OD.8): `?regenerate=<dataset>`
 * (repeated) opens the regenerate dialog for those datasets,
 * `?addTables=<schema.table>` (repeated) the dialog that adds tables, with
 * `&source=<key>` in a model with several connections and `&database=<name>`
 * in one that covers several databases (#648), and `?changes=1` the Schema changes dialog. `?addDataset=1` opens "Add dataset"
 * (#623); `&forOntology=<id>&forConcept=<name>` with it say which concept
 * needs the table (OSL.3). A link only opens the dialog: a run
 * starts when the user confirms it there. The params are dropped once read, so
 * a reload or Back does not open the dialog again.
 */
import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { SemanticModelSource, TableRequest } from '../../../types';
import { databasesOfSource, tableRequest, type TableScope } from '../modelSources';
import { READ_ONLY_MODEL } from '../../access/useItemAccess';
import type { RegenerationTarget } from './RegenerateDialog';

/** Past this many tables the link opens "Schema changes", where the user picks them, and stays short. */
export const MAX_LINKED_TABLES = 20;

const withList = (path: string, key: string, values: string[], more: string[][] = []) =>
  values.length > 0 ? `${path}?${new URLSearchParams([...values.map((v) => [key, v]), ...more]).toString()}` : path;

/** #673: the Datasets tab with the editor of one dataset open on its query (`?edit=query`; `?edit=1` opens the editor alone). */
export function editDatasetLink(modelId: string, dataset: string): string {
  return `/semantic-models/${modelId}/datasets?${new URLSearchParams([['dataset', dataset], ['edit', 'query']]).toString()}`;
}

/** The concept a table is added for, as the address says it: ids to read by, never text to show. */
export interface ConceptOrigin {
  ontologyId: string;
  concept: string;
}

/** OSL.3: "Add dataset" for a concept of an ontology that found no table. */
export function addDatasetForConceptLink(modelId: string, ontologyId: string, concept: string): string {
  return `/semantic-models/${modelId}?${new URLSearchParams([['addDataset', '1'], ['forOntology', ontologyId], ['forConcept', concept]]).toString()}`;
}

export function regenerateLink(modelId: string, datasets: string[]): string {
  return withList(`/semantic-models/${modelId}/datasets`, 'regenerate', datasets);
}

/** Where all tables of a link are; empty for a model with one connection. */
export type LinkedPlace = Omit<TableScope, 'table'>;

export function addTablesLink(modelId: string, tables: string[], { sourceKey, database }: LinkedPlace = {}): string {
  const path = `/semantic-models/${modelId}`;
  if (tables.length === 0 || tables.length > MAX_LINKED_TABLES) return `${path}?changes=1`;
  return withList(path, 'addTables', tables, [...(sourceKey ? [['source', sourceKey]] : []), ...(database ? [['database', database]] : [])]);
}

/**
 * The tables of a link as a run names them. A link without a source is one of
 * a model with one connection. Null when the model does not have the source,
 * or its database cannot be told: no other one is taken in its place.
 */
export function linkedTables(
  tables: string[],
  place: LinkedPlace,
  sources: readonly SemanticModelSource[] | undefined,
  document: unknown,
): TableRequest[] | null {
  if (!place.sourceKey) return tables;
  const source = sources?.find((s) => s.key === place.sourceKey);
  if (!source) return null;
  let { database } = place;
  if (source.databaseName) {
    if (database && database.trim().toLowerCase() !== source.databaseName.trim().toLowerCase()) return null;
  } else if (!database) {
    const known = databasesOfSource(document, source.key, sources);
    if (known.length !== 1) return null;
    [database] = known;
  }
  return tables.map((table) => tableRequest({ table, sourceKey: source.key, database }, sources));
}

export interface RegenerationLinkOptions {
  /** The model is loaded. */
  ready: boolean;
  /** `semantic_models:generate`: without it only `changes` opens. */
  canGenerate: boolean;
  /** `semantic_models:write`: "Add dataset". */
  canWrite: boolean;
  /** The connections of the model and its document: they place the tables of `addTables`. */
  sources?: readonly SemanticModelSource[];
  document?: unknown;
  start: (target: RegenerationTarget) => void;
  openChanges: () => void;
  openAddDataset: (from?: ConceptOrigin) => void;
  /** Why nothing of this can be done now: said instead of opening anything. */
  refusal?: string;
  /** The link asks for a generation the reader may not start. */
  onRefused: (message: string) => void;
}

/** Opens the dialog the address asks for, once. */
export function useRegenerationLink({ ready, canGenerate, canWrite, sources, document, start, openChanges, openAddDataset, refusal, onRefused }: RegenerationLinkOptions): void {
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    if (!ready) return;
    const datasets = params.getAll('regenerate').filter(Boolean);
    const tables = params.getAll('addTables').filter(Boolean);
    const changes = params.has('changes');
    const add = params.has('addDataset');
    if (datasets.length === 0 && tables.length === 0 && !changes && !add) return;
    if (refusal) onRefused(refusal);
    else if (canGenerate && datasets.length > 0) start({ scope: 'datasets', datasets });
    else if (canGenerate && tables.length > 0) {
      const place = { sourceKey: params.get('source') ?? undefined, database: params.get('database') ?? undefined };
      const requests = linkedTables(tables, place, sources, document);
      // "Schema changes" lists the new tables of each connection as it is now
      if (requests) start({ scope: 'new_tables', tables: requests });
      else openChanges();
    } else if (changes) openChanges();
    else if (add && canWrite) {
      const ontologyId = params.get('forOntology');
      const concept = params.get('forConcept');
      if (ontologyId && concept) openAddDataset({ ontologyId, concept });
      else openAddDataset();
    }
    else if (add) onRefused(READ_ONLY_MODEL);
    else onRefused('Regenerating or adding tables needs someone who may generate semantic models.');
    setParams(
      (cur) => {
        const next = new URLSearchParams(cur);
        for (const key of ['regenerate', 'addTables', 'changes', 'addDataset', 'forOntology', 'forConcept', ...(tables.length > 0 ? ['source', 'database'] : [])]) next.delete(key);
        return next;
      },
      { replace: true },
    );
  }, [ready, canGenerate, canWrite, sources, document, params, setParams, start, openChanges, openAddDataset, refusal, onRefused]);
}
