import { knectaValue } from '../agent/osi/knecta-extensions';
import { statedSourceKeys } from '../sources/dataset-source';
import { DocElement, ElementKind, elementId, extractElements, stableJson } from './element-document';

/**
 * SMQ.5: the one function that keeps the element rows in step with the Ossie
 * document after a write. Pure: it reads the previous and next documents and
 * the stored rows, and returns what to change. The caller applies the plan
 * (`applyReconcilePlan` in element-sync.ts).
 *
 * Rules:
 * - An element of the document without a row gets one (`create`).
 * - A row whose element left the document is dropped (`remove`), unless it is
 *   out of the model (`inModel` false: a rejected proposal, or a child of one).
 * - A rename is a removed key and an added key of the same kind that share one
 *   identity (source, expression or columns; see `DocElement.signature`); the
 *   row keeps its id, state and evidence and only its key changes (`rename`).
 *   Without a previous document no rename can be told apart from a delete and
 *   an add. Datasets with the same query over other sources are two datasets,
 *   and so are the elements on them (#1325): the state of one says nothing
 *   about the other.
 * - A rename the caller knows about (`renames`, #620) needs no such pairing:
 *   the row is kept even when the source, expression or join changed in the
 *   same write, and it is marked as a change under the same key would be. An
 *   out-of-model row that holds the new key is dropped.
 * - An out-of-model row whose key is in the document again (someone put the
 *   element back by editing the document) is back in the model (`reinstate`).
 * - With `markEdits`, a row whose element changed content (or name) is
 *   `edited`: a person changed it.
 * - With `markEdits`, a relationship whose join changed (datasets, columns or
 *   cardinality) is also `joinEdited` (SMQ.13): its proof no longer applies,
 *   so it reads `not_checked` until the proof is run again.
 * - With `markEdits`, a metric whose formula changed, or that came back into
 *   the document by an edit, is also `formulaEdited` (#563): its checks no
 *   longer apply, so it reads `not_checked` until they run again.
 */

export interface ReconcileRow {
  id: string;
  kind: ElementKind;
  key: string;
  inModel: boolean;
}

export interface ReconcilePlan {
  create: { kind: ElementKind; key: string }[];
  remove: string[];
  rename: { id: string; from: string; to: string }[];
  reinstate: string[];
  edited: string[];
  /** Relationship rows whose join changed: their proof no longer applies. */
  joinEdited: string[];
  /** Metric rows whose formula changed or was put back by an edit: their checks no longer apply. */
  formulaEdited: string[];
}

/** What a relationship joins: datasets, columns and cardinality. */
function joinOf(e: DocElement): string {
  return `${e.signature}|${String(knectaValue(e.fragment, 'cardinality') ?? '')}`;
}

/** The formula of a metric in every dialect. */
const formulaOf = (e: DocElement): string => stableJson(e.fragment.expression ?? null);

/** The sources that the query datasets of a document name, by dataset. */
function querySourcesOf(elements: readonly DocElement[]): Map<string, string> {
  return new Map(elements.flatMap((e) => {
    const keys = e.kind === 'dataset' ? statedSourceKeys(e.fragment) : [];
    return keys.length > 0 ? [[e.key, [...keys].sort().join('\u0000')] as const] : [];
  }));
}

const datasetsOfElement = (e: DocElement): unknown[] => (e.kind === 'relationship' ? [e.fragment.from, e.fragment.to] : [e.dataset]);

/** #620: this row's element has a new key in the next document. */
export interface RenameHint {
  elementId: string;
  newKey: string;
}

export interface ReconcileInput {
  previous: unknown | null;
  next: unknown;
  rows: ReconcileRow[];
  markEdits?: boolean;
  renames?: readonly RenameHint[];
}

export function planReconcile({ previous, next, rows, markEdits = false, renames = [] }: ReconcileInput): ReconcilePlan {
  const plan: ReconcilePlan = { create: [], remove: [], rename: [], reinstate: [], edited: [], joinEdited: [], formulaEdited: [] };
  const nextEls = extractElements(next);
  const prevEls = previous ? extractElements(previous) : [];
  const nextById = new Map(nextEls.map((e) => [elementId(e.kind, e.key), e]));
  const prevById = new Map(prevEls.map((e) => [elementId(e.kind, e.key), e]));
  const rowById = new Map(rows.map((r) => [elementId(r.kind, r.key), r]));

  const renamedRows = new Set<string>();
  const renamedTo = new Set<string>();
  /** Out-of-model rows whose key a hinted rename takes. */
  const displaced = new Set<string>();
  const byRowId = new Map(rows.map((r) => [r.id, r]));
  for (const hint of renames) {
    const row = byRowId.get(hint.elementId);
    const now = row && nextById.get(elementId(row.kind, hint.newKey));
    if (!row || !now || !row.inModel || row.key === hint.newKey) continue;
    plan.rename.push({ id: row.id, from: row.key, to: hint.newKey });
    renamedRows.add(row.id);
    renamedTo.add(elementId(row.kind, hint.newKey));
    const holder = rowById.get(elementId(row.kind, hint.newKey));
    if (holder && !holder.inModel) {
      displaced.add(holder.id);
      plan.remove.push(holder.id);
    }
    if (!markEdits) continue;
    plan.edited.push(row.id);
    const before = prevById.get(elementId(row.kind, row.key));
    if (before && row.kind === 'relationship' && joinOf(before) !== joinOf(now)) plan.joinEdited.push(row.id);
    if (before && row.kind === 'metric' && formulaOf(before) !== formulaOf(now)) plan.formulaEdited.push(row.id);
  }

  // Keys that left the document and keys that are new to it.
  const gone = rows.filter((r) => r.inModel && !renamedRows.has(r.id) && !nextById.has(elementId(r.kind, r.key)));
  const added = nextEls.filter((e) => !rowById.has(elementId(e.kind, e.key)) && !renamedTo.has(elementId(e.kind, e.key)));

  // Pair the other renames by identity, one to one, within a kind.
  if (previous) {
    const bySig = (els: DocElement[]) => {
      const m = new Map<string, DocElement[]>();
      for (const e of els) {
        const k = `${e.kind}|${e.signature}`;
        m.set(k, [...(m.get(k) ?? []), e]);
      }
      return m;
    };
    const addedBySig = bySig(added);
    const goneEls = gone.map((r) => prevById.get(elementId(r.kind, r.key))).filter((e): e is DocElement => !!e);
    const goneBySig = bySig(goneEls);
    const [sourcesBefore, sourcesNow] = [querySourcesOf(prevEls), querySourcesOf(nextEls)];
    /** Not when both name the sources of their query and those differ. */
    const maySame = (old: DocElement, now: DocElement) => {
      const datasets = datasetsOfElement(now);
      return datasetsOfElement(old).every((name, i) => {
        const [before, after] = [sourcesBefore.get(name as string), sourcesNow.get(datasets[i] as string)];
        return !before || !after || before === after;
      });
    };
    // Datasets first, so that a field under a renamed dataset pairs by the same source.
    const order: ElementKind[] = ['dataset', 'field', 'relationship', 'metric'];
    for (const kind of order) {
      for (const [sig, olds] of goneBySig) {
        if (!sig.startsWith(`${kind}|`)) continue;
        const candidates = addedBySig.get(sig) ?? [];
        for (const old of olds) {
          const news = candidates.filter((e) => maySame(old, e));
          if (news.length !== 1 || olds.filter((o) => maySame(o, news[0])).length !== 1) continue;
          const row = rowById.get(elementId(old.kind, old.key))!;
          plan.rename.push({ id: row.id, from: old.key, to: news[0].key });
          renamedRows.add(row.id);
          renamedTo.add(elementId(news[0].kind, news[0].key));
          if (markEdits) plan.edited.push(row.id);
          // A rename pairs on the formula in lower case: a literal can still differ
          if (markEdits && kind === 'metric' && formulaOf(old) !== formulaOf(news[0])) plan.formulaEdited.push(row.id);
        }
      }
    }
  }

  for (const r of gone) if (!renamedRows.has(r.id)) plan.remove.push(r.id);
  for (const e of added) if (!renamedTo.has(elementId(e.kind, e.key))) plan.create.push({ kind: e.kind, key: e.key });

  for (const r of rows) {
    if (displaced.has(r.id) || renamedRows.has(r.id)) continue;
    const id = elementId(r.kind, r.key);
    const now = nextById.get(id);
    if (!now) continue;
    if (!r.inModel) {
      plan.reinstate.push(r.id);
      if (markEdits && r.kind === 'metric') plan.formulaEdited.push(r.id);
      continue;
    }
    if (markEdits && previous) {
      const before = prevById.get(id);
      if (before && before.content !== now.content) plan.edited.push(r.id);
      if (before && r.kind === 'relationship' && joinOf(before) !== joinOf(now)) plan.joinEdited.push(r.id);
      if (before && r.kind === 'metric' && formulaOf(before) !== formulaOf(now)) plan.formulaEdited.push(r.id);
    }
  }
  return plan;
}

export function isEmptyPlan(p: ReconcilePlan): boolean {
  return !p.create.length && !p.remove.length && !p.rename.length && !p.reinstate.length && !p.edited.length && !p.joinEdited.length && !p.formulaEdited.length;
}
