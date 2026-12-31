/**
 * The report of a check or an import of a YAML or JSON semantic model document
 * (OSL.14), in the shape of the workbook's, so that one screen shows both. The
 * changes are the diff an import answers, with the titles and the columns a
 * workbook would show. Pure; a report holds content and is kept with the job only.
 */
import { MAX_REPORTED, orderChanges, orderProblems } from '../../common/excel/report';
import type { RowProblem } from '../../common/excel/row-types';
import { datasetLabel } from '../agent/osi/knecta-extensions';
import { readDomains } from '../domains/domain-document';
import { ELEMENT_KINDS, definitionOf, elementId, extractElements, metricLabel, type ElementKind } from '../elements/element-document';
import { diffDocuments, type LocatedProblem } from '../interchange/import-document';
import { NO_IMPACT } from '../interchange/import-impact';
import { skippedSources } from '../interchange/import-checks';
import { countChanges, modelDocumentOr, type ModelWorkbookReport, type ReportChange } from '../excel/model-report';
import { modelRows, modelSheetSpecs, type ModelSheetKey } from '../excel/model-workbook';

/** What of an element has no column of its own. */
export const OTHER_DETAILS = 'Other details';

const SHEET: Record<ElementKind, ModelSheetKey> = { dataset: 'datasets', field: 'fields', relationship: 'relationships', metric: 'metrics' };

/** The cells and the title of every element the workbook shows, by `elementId`. */
function shownElements(document: unknown) {
  const rows = modelRows(document, new Map(), []);
  const cells = new Map<string, Record<string, unknown>>();
  for (const kind of ELEMENT_KINDS) {
    for (const { cells: row } of rows[SHEET[kind]]) {
      cells.set(elementId(kind, kind === 'field' ? `${row.dataset}.${row.field}` : String(row.name)), row);
    }
  }
  const elements = extractElements(document);
  const label = (kind: ElementKind, fragment: Record<string, any>, name: string): string => {
    const own = kind === 'dataset' ? datasetLabel(fragment) : kind === 'metric' ? metricLabel(fragment) : kind === 'field' ? fragment.label : undefined;
    return typeof own === 'string' && own.trim() !== '' ? own : name;
  };
  const datasets = new Map(elements.flatMap((e) => (e.kind === 'dataset' ? [[e.key, label('dataset', e.fragment, e.name)] as const] : [])));
  const titles = new Map(
    elements.map((e) => {
      const own = label(e.kind, e.fragment, e.name);
      return [elementId(e.kind, e.key), e.kind === 'field' ? `${datasets.get(e.dataset!)} › ${own}` : own] as const;
    }),
  );
  return { cells, titles };
}

/** What turns `before` into `after`, one entry per element of the import's diff and per domain. */
export function documentChanges(before: unknown, after: unknown): ReportChange[] {
  const specs = modelSheetSpecs(false);
  const was = shownElements(before);
  const is = shownElements(after);
  const { diff } = diffDocuments(before, after);
  const changes: ReportChange[] = [];
  for (const kind of ELEMENT_KINDS) {
    const sheet = specs[SHEET[kind]];
    for (const change of ['added', 'changed', 'removed'] as const) {
      for (const key of diff[kind][change]) {
        const id = elementId(kind, key);
        const a = was.cells.get(id);
        const b = is.cells.get(id);
        const fields =
          change === 'changed'
            ? sheet.columns.filter((c) => c.kind !== 'information' && (a?.[c.key] ?? null) !== (b?.[c.key] ?? null)).map((c) => c.header)
            : [];
        changes.push({
          kind,
          key,
          change,
          fields: change === 'changed' && fields.length === 0 ? [OTHER_DETAILS] : fields,
          sheet: sheet.name,
          row: null,
          title: (change === 'removed' ? was : is).titles.get(id) ?? key,
          changedSince: false,
        });
      }
    }
  }

  const old = new Map(readDomains(before).domains.map((d) => [d.name, d.description ?? null]));
  const now = new Map(readDomains(after).domains.map((d) => [d.name, d.description ?? null]));
  const domain = (name: string, change: ReportChange['change'], fields: string[] = []) =>
    changes.push({ kind: 'domain', key: name, change, fields, sheet: specs.domains.name, row: null, title: name, changedSince: false });
  for (const [name, description] of now) {
    if (!old.has(name)) domain(name, 'added');
    else if (old.get(name) !== description) domain(name, 'changed', ['Description']);
  }
  for (const name of old.keys()) if (!now.has(name)) domain(name, 'removed');
  return changes;
}

export type DocumentProblem = RowProblem & Partial<Pick<LocatedProblem, 'pointer' | 'element' | 'document' | 'source' | 'rule'>>;

/** A problem of the import as one of a report: the same words, pointer and element, with no sheet or row. */
export function reportProblem({ severity, code, source, pointer, message, element, document, rule }: LocatedProblem): DocumentProblem {
  return {
    severity,
    code: code ?? (source === 'ossie' ? 'SCHEMA_INVALID' : 'MODEL_INVALID'),
    sheet: null,
    row: null,
    column: null,
    message,
    source,
    pointer,
    element,
    ...(document ? { document } : {}),
    ...(rule ? { rule } : {}),
  };
}

export interface DocumentReportInput {
  mode: 'merge' | 'replace';
  fileName: string;
  modelName: string;
  /** The stored document; null for a new model. */
  before: unknown;
  /** The document that would be or was stored; null when the file cannot be imported. */
  after: unknown;
  problems: readonly DocumentProblem[];
}

export function documentReport({ mode, fileName, modelName, before, after, problems: found }: DocumentReportInput): ModelWorkbookReport {
  const stored = modelDocumentOr(before, modelName);
  const changes = after ? documentChanges(stored, after) : [];
  const problems = orderProblems(found);
  const datasets = definitionOf(after)?.datasets;
  return {
    kind: 'semantic_model',
    mode,
    valid: !problems.some((p) => p.severity === 'error'),
    file: { name: fileName, exportedAt: null, version: null, sameSubject: false, rows: Array.isArray(datasets) ? datasets.length : 0 },
    outdated: null,
    counts: countChanges(stored, changes),
    changes: orderChanges(changes).slice(0, MAX_REPORTED),
    changesTotal: changes.length,
    problems: problems.slice(0, MAX_REPORTED),
    problemsTotal: problems.length,
    sources: skippedSources(),
    impact: NO_IMPACT,
  };
}
