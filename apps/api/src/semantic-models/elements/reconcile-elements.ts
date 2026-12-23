import { knectaValue } from '../agent/osi/knecta-extensions';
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
 *   an add.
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

export interface ReconcileInput {
  previous: unknown | null;
  next: unknown;
  rows: ReconcileRow[];
  markEdits?: boolean;
}

export function planReconcile({ previous, next, rows, markEdits = false }: ReconcileInput): ReconcilePlan {
  const plan: ReconcilePlan = { create: [], remove: [], rename: [], reinstate: [], edited: [], joinEdited: [], formulaEdited: [] };
  const nextEls = extractElements(next);
  const prevEls = previous ? extractElements(previous) : [];
  const nextById = new Map(nextEls.map((e) => [elementId(e.kind, e.key), e]));
  const prevById = new Map(prevEls.map((e) => [elementId(e.kind, e.key), e]));
  const rowById = new Map(rows.map((r) => [elementId(r.kind, r.key), r]));

  // Keys that left the document and keys that are new to it.
  const gone = rows.filter((r) => r.inModel && !nextById.has(elementId(r.kind, r.key)));
  const added = nextEls.filter((e) => !rowById.has(elementId(e.kind, e.key)));

  // Pair renames by identity, one to one, within a kind.
  const renamedRows = new Set<string>();
  const renamedTo = new Set<string>();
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
    // Datasets first, so that a field under a renamed dataset pairs by the same source.
    const order: ElementKind[] = ['dataset', 'field', 'relationship', 'metric'];
    for (const kind of order) {
      for (const [sig, olds] of goneBySig) {
        if (!sig.startsWith(`${kind}|`)) continue;
        const news = addedBySig.get(sig) ?? [];
        if (olds.length !== 1 || news.length !== 1) continue;
        const row = rowById.get(elementId(olds[0].kind, olds[0].key))!;
        plan.rename.push({ id: row.id, from: olds[0].key, to: news[0].key });
        renamedRows.add(row.id);
        renamedTo.add(elementId(news[0].kind, news[0].key));
        if (markEdits) plan.edited.push(row.id);
        // A rename pairs on the formula in lower case: a literal can still differ
        if (markEdits && kind === 'metric' && formulaOf(olds[0]) !== formulaOf(news[0])) plan.formulaEdited.push(row.id);
      }
    }
  }

  for (const r of gone) if (!renamedRows.has(r.id)) plan.remove.push(r.id);
  for (const e of added) if (!renamedTo.has(elementId(e.kind, e.key))) plan.create.push({ kind: e.kind, key: e.key });

  for (const r of rows) {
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
