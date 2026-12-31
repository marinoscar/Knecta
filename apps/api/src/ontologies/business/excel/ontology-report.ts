/**
 * The report of a check or an import of an ontology workbook (XL.8, #1265;
 * `docs/specs/EXCEL-WORKBOOKS.md` section 8), with the field names of the
 * semantic model's. A report holds content: it is kept with the job only.
 */
import type { HistoryReadDb } from '../../../change-history/change-reads';
import { MAX_REPORTED, orderChanges, orderProblems, type KindCounts } from '../../../common/excel/report';
import type { RowChange, RowProblem } from '../../../common/excel/row-types';
import { outdatedSince, type Outdated } from '../../../excel-jobs/outdated';
import type { BusinessProblem } from '../business-edit';
import type { DataLinkReport } from '../data-links';
import type { OverlayLayer, OntologyChangeKind, OntologyOverlayResult, OntologyRowChange, OntologyRowProblem } from './ontology-overlay';

export type OntologyReportChange = OntologyRowChange & { changedSince: boolean };

export interface OntologyWorkbookReport {
  kind: 'ontology';
  mode: 'merge' | 'replace';
  valid: boolean;
  file: { name: string; exportedAt: string | null; version: number | null; sameSubject: boolean; rows: number };
  outdated: Outdated | null;
  counts: Record<OntologyChangeKind, KindCounts>;
  changes: OntologyReportChange[];
  changesTotal: number;
  problems: OntologyRowProblem[];
  problemsTotal: number;
  /** The data links of the file, counted whatever the choice. */
  dataLinks: DataLinkReport;
  /** With Replace: the removed concepts that have data here. */
  losingData: string[];
  /** Of an `import` job: the version of the business layer after it. */
  modelVersion?: number;
  /** Of an `import` job: imported concepts are reviewed, so none waits. */
  needsReview?: number;
}

export function countChanges(
  stored: Record<OntologyChangeKind, number>,
  changes: readonly RowChange<OntologyChangeKind>[],
): Record<OntologyChangeKind, KindCounts> {
  const of = (kind: OntologyChangeKind): KindCounts => {
    const counts = { added: 0, changed: 0, renamed: 0, removed: 0, unchanged: 0 };
    for (const c of changes) if (c.kind === kind) counts[c.change]++;
    counts.unchanged = Math.max(0, stored[kind] - counts.changed - counts.renamed - counts.removed);
    return counts;
  };
  return { domain: of('domain'), concept: of('concept'), attribute: of('attribute'), relationship: of('relationship') };
}

/**
 * The validator's problems of the resulting documents, at the row they come
 * from. A row that already has a problem of its own gets no second one.
 */
export function placeProblems(
  problems: readonly BusinessProblem[],
  overlay: Pick<OntologyOverlayResult, 'problems' | 'locate'>,
): RowProblem[] {
  const taken = new Set(overlay.problems.filter((p) => p.severity === 'error' && p.row !== null).map((p) => `${p.sheet}:${p.row}`));
  const out: RowProblem[] = [];
  const seen = new Set<string>();
  for (const problem of problems) {
    const at = overlay.locate(problem);
    if (at && problem.severity === 'error' && taken.has(`${at.sheet}:${at.row}`)) continue;
    const found: RowProblem = {
      severity: problem.severity,
      code: 'ONTOLOGY_INVALID',
      sheet: at?.sheet ?? null,
      row: at?.row ?? null,
      column: null,
      message: problem.message,
    };
    const key = JSON.stringify(found);
    if (!seen.has(key)) out.push(found);
    seen.add(key);
  }
  return out;
}

export interface OntologyChangedSince {
  outdated: Outdated;
  touches(change: RowChange<OntologyChangeKind>): boolean;
}

/** Who changed the business layer since the file's version, and whether a change of the file was made there too. */
export async function changedSince(
  db: HistoryReadDb,
  ontologyId: string,
  fileVersion: number,
  currentVersion: number,
  layer: Pick<OverlayLayer, 'concepts'>,
): Promise<OntologyChangedSince> {
  const nameOf = new Map(layer.concepts.map((c) => [c.id, c.name]));
  // Value types have no row: a change of one is a change of the attributes of its type
  const attributesOf = new Map<string, string[]>();
  const valueTypes = new Set(layer.concepts.filter((c) => c.document.type === 'ValueType').map((c) => c.name));
  for (const concept of layer.concepts) {
    for (const r of concept.document.relationships ?? []) {
      const type = r.roles?.[0]?.concept;
      if (type === undefined || !valueTypes.has(type)) continue;
      const keys = attributesOf.get(type) ?? [];
      keys.push(`attribute|${concept.name}/${r.name}`);
      attributesOf.set(type, keys);
    }
  }
  // By `<kind>|<key>`: the keys of now, and of the file's version for what was renamed
  const now = new Set<string>();
  const then = new Set<string>();
  // The root record holds the list of domains
  let rootChanged = false;
  const outdated = await outdatedSince(db, { ontologyId }, fileVersion, currentVersion, (item) => {
    if (item.kind === 'root') rootChanged = true;
    else if (item.kind === 'concept') {
      now.add(`concept|${item.key}`);
      for (const key of attributesOf.get(item.key) ?? []) now.add(key);
      if (item.previousKey) then.add(`concept|${item.previousKey}`);
    } else if (item.kind === 'concept_relationship') {
      const owner = item.parentLineageId === null ? undefined : nameOf.get(item.parentLineageId);
      if (owner === undefined) return;
      for (const kind of ['attribute', 'relationship']) {
        now.add(`${kind}|${owner}/${item.key}`);
        if (item.previousKey) then.add(`${kind}|${owner}/${item.previousKey}`);
      }
    } else if (item.kind === 'mapping') {
      now.add(`mapping|${item.key}`);
    }
  });

  return {
    outdated,
    touches(change) {
      if (!outdated.marked) return false;
      if (change.kind === 'domain') return rootChanged;
      // The key the element has in Knecta now
      const key = change.previousKey ?? change.key;
      if (now.has(`${change.kind}|${key}`)) return true;
      if (change.fields.some((f) => f === 'Data field' || f === 'Data relationship') && now.has(`mapping|${key.split('/')[0]}`)) return true;
      // An added row whose element was renamed or removed in Knecta since
      return change.change === 'added' && then.has(`${change.kind}|${change.key}`);
    },
  };
}

export function ontologyReport(input: {
  mode: 'merge' | 'replace';
  file: OntologyWorkbookReport['file'];
  foreign: boolean;
  overlay: OntologyOverlayResult;
  problems: readonly BusinessProblem[];
  since: OntologyChangedSince | null;
  dataLinks: DataLinkReport;
  losingData: string[];
}): OntologyWorkbookReport {
  const { mode, file, foreign, overlay, since } = input;
  const changes: OntologyReportChange[] = overlay.changes.map((c) => ({ ...c, changedSince: since?.touches(c) ?? false }));
  const problems = orderProblems<RowProblem>([
    ...(foreign
      ? [
          {
            severity: 'warning' as const,
            code: 'FROM_ANOTHER_MODEL',
            sheet: null,
            row: null,
            column: null,
            message: 'This file was exported from another ontology. Its rows are matched by name.',
          },
        ]
      : []),
    ...overlay.problems,
    ...placeProblems(input.problems, overlay),
  ]);
  return {
    kind: 'ontology',
    mode,
    valid: !problems.some((p) => p.severity === 'error'),
    file,
    outdated: since?.outdated ?? null,
    counts: countChanges(overlay.stored, changes),
    changes: orderChanges(changes).slice(0, MAX_REPORTED),
    changesTotal: changes.length,
    problems: problems.slice(0, MAX_REPORTED),
    problemsTotal: problems.length,
    dataLinks: input.dataLinks,
    losingData: input.losingData.slice(0, MAX_REPORTED),
  };
}
