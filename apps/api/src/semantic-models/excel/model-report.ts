/**
 * The report of a check or an import of a semantic model workbook (XL.5,
 * #1262; `docs/specs/EXCEL-WORKBOOKS.md` section 8). Pure. A report holds
 * content: it is kept with the job only.
 */
import type { RowChange, RowProblem } from '../../common/excel/row-types';
import { elementAtPointer, type LocatedProblem } from '../interchange/import-document';
import type { SourceTarget } from '../interchange/file-sources';
import type { SourceCheck } from '../interchange/import-checks';
import { definitionOf, elementId } from '../elements/element-document';
import type { ModelSource } from '../sources/source-rows';
import type { ModelChangeKind, ModelOverlayResult } from './model-overlay';
import { modelRows, modelSheetSpecs, type ModelSheetKey } from './model-workbook';
import type { Outdated } from './workbook-outdated';

/** Most changes and most problems a report lists. */
export const MAX_REPORTED = 500;

export const CHANGE_KINDS = ['dataset', 'field', 'relationship', 'metric', 'domain'] as const;

export type ReportChange = RowChange<ModelChangeKind> & { changedSince: boolean };

export interface KindCounts {
  added: number;
  changed: number;
  renamed: number;
  removed: number;
  unchanged: number;
}

export interface ModelWorkbookReport {
  kind: 'semantic_model';
  mode: 'merge' | 'replace';
  valid: boolean;
  file: { name: string; exportedAt: string | null; version: number | null; sameSubject: boolean; rows: number };
  outdated: Outdated | null;
  counts: Record<ModelChangeKind, KindCounts>;
  changes: ReportChange[];
  changesTotal: number;
  problems: RowProblem[];
  problemsTotal: number;
  sources: SourceCheck;
  /** Of an `import` job: the version of the model after it. */
  modelVersion?: number;
  /** Of an `import` job: how many new elements wait for a review. */
  needsReview?: number;

  // ─── A new model only (#1263) ──────────────────────────────────────────────

  /** What the check was asked, which the import takes when its body gives nothing else. */
  choices?: NewModelChoices;
  /** The sources of the file that have no connection yet: none of them is a problem. `key` is '' for datasets that name none. */
  unmapped?: { key: string; datasets: string[]; databases: string[] }[];
  /** Names that stand for several databases and were given one. */
  severalDatabases?: { key: string; databases: string[] }[];
  /** The sources of the model to be, and the source each dataset goes to. */
  modelSources?: ModelSource[];
  sourceMapping?: { dataset: string; sourceKey: string }[];
  databasesChanged?: { from: string; to: string; datasets: number }[];
}

export interface NewModelChoices {
  name: string;
  sourceMap?: Record<string, SourceTarget>;
  defaultSource?: SourceTarget;
}

const SHEET: Record<ModelChangeKind, ModelSheetKey> = {
  dataset: 'datasets',
  field: 'fields',
  relationship: 'relationships',
  metric: 'metrics',
  domain: 'domains',
};
const KIND_LABEL = { dataset: 'Dataset', field: 'Field', relationship: 'Relationship', metric: 'Metric' } as const;

/** By kind: how many of what the workbook shows of the stored model this file leaves as it is, with the rest. */
export function countChanges(stored: unknown, changes: readonly ReportChange[]): Record<ModelChangeKind, KindCounts> {
  const shown = modelRows(stored, new Map(), []);
  return Object.fromEntries(
    CHANGE_KINDS.map((kind) => {
      const own = changes.filter((c) => c.kind === kind);
      const of = (change: ReportChange['change']) => own.filter((c) => c.change === change).length;
      // A metric of a dataset is on no sheet; it shows only when its dataset is removed
      const touched = own.filter((c) => c.change !== 'added' && !c.key.includes('::')).length;
      const counts: KindCounts = {
        added: of('added'),
        changed: of('changed'),
        renamed: of('renamed'),
        removed: of('removed'),
        unchanged: Math.max(0, shown[SHEET[kind]].length - touched),
      };
      return [kind, counts];
    }),
  ) as Record<ModelChangeKind, KindCounts>;
}

/** Removals first, then what was also changed in Knecta, then the rest, each in the order of the sheets. */
export function orderChanges(changes: readonly ReportChange[]): ReportChange[] {
  const rank = (c: ReportChange) => (c.change === 'removed' ? 0 : c.changedSince ? 1 : 2);
  return [...changes].sort((a, b) => rank(a) - rank(b));
}

/** Errors first. */
export const orderProblems = (problems: readonly RowProblem[]): RowProblem[] =>
  [...problems].sort((a, b) => Number(a.severity !== 'error') - Number(b.severity !== 'error'));

/**
 * The problems of the import checks, which point into the document, at the
 * sheet and row of their element. One without a row names the element in its
 * message. A row that already has a problem of its own gets no second one.
 */
export function placeProblems(
  problems: readonly LocatedProblem[],
  overlay: Pick<ModelOverlayResult, 'document' | 'origin' | 'problems'>,
): RowProblem[] {
  const taken = new Set(overlay.problems.filter((p) => p.severity === 'error' && p.row !== null).map((p) => `${p.sheet}:${p.row}`));
  const names = modelSheetSpecs();
  const out: RowProblem[] = [];
  const seen = new Set<string>();
  for (const problem of problems) {
    const element = problem.element ?? elementAtPointer(overlay.document, problem.pointer);
    const at = element ? overlay.origin.get(elementId(element.kind, element.key)) : undefined;
    if (at && problem.severity === 'error' && taken.has(`${at.sheet}:${at.row}`)) continue;
    // `Dataset[0] "orders".fields[2] "a": text`: the place is told by sheet and row, or by the name
    const text = problem.message.replace(/^(Dataset|Relationship|Metric)\[\d+\][^:]*: /, '');
    const named = !element || text.includes(element.key) ? text : `${KIND_LABEL[element.kind]} “${element.key}”: ${text}`;
    const found: RowProblem = {
      severity: problem.severity,
      code: problem.code ?? (problem.source === 'ossie' ? 'SCHEMA_INVALID' : 'MODEL_INVALID'),
      sheet: at?.sheet ?? (element ? names[SHEET[element.kind]].name : null),
      row: at?.row ?? null,
      column: null,
      message: at ? text : named,
    };
    const key = JSON.stringify(found);
    if (!seen.has(key)) out.push(found);
    seen.add(key);
  }
  return out;
}

/** The name the model definition has, for a model with no document yet. */
export const modelDocumentOr = (model: unknown, name: string): unknown =>
  definitionOf(model) ? model : { version: '0.1.1', semantic_model: [{ name, datasets: [] }] };
