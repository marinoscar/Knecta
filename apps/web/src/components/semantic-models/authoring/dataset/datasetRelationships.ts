/**
 * The relationships of a dataset that is not stored yet (#623): draft rows
 * from a database key, from the AI or by hand. The ticked ones are checked
 * and saved with the dataset, in the order they are shown, so a problem at
 * `/relationships/<i>` is the i-th ticked row. Pure, but for `checkDataset`.
 *
 * A row remembers which side is the new dataset. The name on that side is
 * written when the row is sent, so renaming the dataset needs no rewrite.
 */
import { isStaleVersion, type CheckStatus } from '../../../../services/semanticModelElements';
import {
  MAX_DATASET_RELATIONSHIPS,
  checkElement,
  checkErrorMessage,
  type CheckElementResult,
  type Fragment,
} from '../../../../services/semanticModelAuthoring';
import type { SourceChoice } from '../../../../types';
import { proofSentence } from '../../review/relationshipEvidence';
import { relationshipIndex } from '../draftProblems';
import { nameOf } from './datasetDraft';

export type RowSource = 'foreign_key' | 'ai' | 'user';

export interface DraftRelationship {
  id: string;
  source: RowSource;
  ticked: boolean;
  /** The side (or sides, for a join of the dataset to itself) that is the new dataset. */
  own: { from: boolean; to: boolean };
  fragment: Fragment;
  /** Why the AI proposed it. */
  reason?: string;
}

let nextId = 0;

/** A row for a fragment made while the dataset was named `dataset`. */
export function draftRelationship(fragment: Fragment, source: RowSource, dataset: string, extra: { ticked: boolean; reason?: string }): DraftRelationship {
  nextId += 1;
  return { id: `rel-${nextId}`, source, own: { from: fragment.from === dataset, to: fragment.to === dataset }, fragment, ...extra };
}

/** Database keys start ticked, up to what one save takes. */
export function foreignKeyRows(fragments: Fragment[], dataset: string): DraftRelationship[] {
  return fragments.map((f, i) => draftRelationship(f, 'foreign_key', dataset, { ticked: i < MAX_DATASET_RELATIONSHIPS }));
}

/** The fragment as it is sent, with the dataset's current name. */
export function rowFragment(row: DraftRelationship, dataset: string): Fragment {
  return { ...row.fragment, ...(row.own.from ? { from: dataset } : {}), ...(row.own.to ? { to: dataset } : {}) };
}

export const tickedFragments = (rows: DraftRelationship[], dataset: string): Fragment[] => rows.filter((r) => r.ticked).map((r) => rowFragment(r, dataset));

/** A field of the new dataset was renamed: the joins follow. */
export function renameRowField(row: DraftRelationship, before: string, after: string): DraftRelationship {
  const rename = (columns: unknown) => (Array.isArray(columns) ? columns.map((c) => (c === before ? after : c)) : columns);
  return {
    ...row,
    fragment: {
      ...row.fragment,
      ...(row.own.from ? { from_columns: rename(row.fragment.from_columns) } : {}),
      ...(row.own.to ? { to_columns: rename(row.fragment.to_columns) } : {}),
    },
  };
}

// ------------------------------------------------------------------ check

export interface DatasetCheckResult extends CheckElementResult {
  /** The dataset's own result, without its relationships. */
  dataset?: CheckElementResult;
  /** By row id. */
  rows?: Record<string, CheckElementResult>;
}

/** Checks sent at the same time: each runs statements on the data source. */
const PARALLEL_CHECKS = 3;

/** The worst of the outcomes: one failed check fails the whole, one that could not run leaves it open. */
export function worstStatus(checks: (CheckElementResult['check'] | undefined)[]): 'passed' | 'failed' | 'inconclusive' {
  if (checks.some((c) => c?.status === 'failed')) return 'failed';
  return checks.every((c) => c?.status === 'passed') ? 'passed' : 'inconclusive';
}

/** A check of one row that could not be sent (the limit per minute, a lost connection): never a pass. */
function notRun(err: unknown): CheckElementResult {
  return {
    valid: true,
    problems: [],
    documentProblems: [],
    warnings: [],
    check: { status: 'inconclusive', reasonCode: 'not_run', evidence: { message: checkErrorMessage(err) } },
  };
}

/**
 * Check the dataset, then each ticked relationship against it. The answer is
 * one result: valid when all are, passed when all passed, problems of the
 * i-th relationship under `/relationships/<i>`.
 */
export async function checkDataset(
  modelId: string,
  fragment: Fragment,
  rows: DraftRelationship[],
  options: { run: boolean; modelVersion: number; datasetSource?: SourceChoice },
): Promise<DatasetCheckResult> {
  // Each request finds the table of the unsaved dataset on its own
  const at = options.datasetSource ? { datasetSource: options.datasetSource } : {};
  const dataset = await checkElement(modelId, { kind: 'dataset', fragment, run: options.run, ...at }, options.modelVersion);
  // Without a valid dataset every relationship would repeat its problems
  if (!options.run || !dataset.valid) return { ...dataset, dataset };
  const ticked = rows.filter((r) => r.ticked);
  const results: CheckElementResult[] = new Array(ticked.length);
  let next = 0;
  const worker = async () => {
    while (next < ticked.length) {
      const i = next;
      next += 1;
      try {
        results[i] = await checkElement(
          modelId,
          { kind: 'relationship', fragment: rowFragment(ticked[i], nameOf(fragment)), datasetFragment: fragment, run: true, ...at },
          options.modelVersion,
        );
      } catch (err) {
        if (isStaleVersion(err)) throw err;
        results[i] = notRun(err);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL_CHECKS, ticked.length) }, worker));
  const valid = results.every((r) => r.valid);
  return {
    valid,
    problems: results.flatMap((r, i) => r.problems.map((p) => ({ ...p, pointer: `/relationships/${i}${p.pointer}` }))),
    documentProblems: results.flatMap((r) => r.documentProblems),
    warnings: dataset.warnings,
    check: valid ? { status: worstStatus([dataset.check, ...results.map((r) => r.check)]), reasonCode: null, evidence: {} } : null,
    dataset,
    rows: Object.fromEntries(ticked.map((r, i) => [r.id, results[i]])),
  };
}

/** The chip and the words of one row. */
export interface RowCheckView {
  status: CheckStatus;
  /** Rows without a match, why it failed, or why it could not be checked. */
  note: string | null;
  tone: 'warning' | 'error' | 'muted';
}

/** What the last check says about a row; the problems of a refused save are read by the row's position. */
export function rowCheckView(result: DatasetCheckResult | null, rows: DraftRelationship[], row: DraftRelationship): RowCheckView {
  const position = row.ticked ? rows.filter((r) => r.ticked).indexOf(row) : -1;
  const problems = (result?.problems ?? []).filter((p) => position >= 0 && relationshipIndex(p.pointer) === position);
  if (problems.length > 0) return { status: 'failed', note: problems.map((p) => p.message).join(' '), tone: 'error' };
  const own = row.ticked ? result?.rows?.[row.id] : undefined;
  if (!own?.check) return { status: 'not_checked', note: null, tone: 'muted' };
  const { status, reasonCode, evidence } = own.check;
  if (status === 'passed') return { status, note: own.warnings.length > 0 ? own.warnings.map((w) => w.message).join(' ') : null, tone: 'warning' };
  if (reasonCode === 'not_run') return { status, note: String(evidence.message), tone: 'warning' };
  return { status, note: proofSentence({ checkStatus: status, reasonCode, evidence }), tone: status === 'failed' ? 'error' : 'warning' };
}
