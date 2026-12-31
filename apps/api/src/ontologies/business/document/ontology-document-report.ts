/**
 * The report of a check or an import of a YAML or JSON ontology document
 * (OSL.8), in the shape of the workbook's, so that one screen shows both. The
 * changes are told from the rows a workbook of the layer before and after
 * would have. Pure; a report holds content and is kept with the job only.
 */
import { MAX_REPORTED, orderChanges, orderProblems } from '../../../common/excel/report';
import { conceptDomain } from '../business-domains';
import type { BusinessLayer } from '../business-ontology-read.service';
import type { ConceptDocument, ConceptMapping, OntologyDocument } from '../business.types';
import type { BusinessProblem } from '../business-edit';
import { countChanges, type OntologyChangedSince, type OntologyReportChange, type OntologyWorkbookReport } from '../excel/ontology-report';
import type { OntologyChangeKind, OntologyRowProblem } from '../excel/ontology-overlay';
import { ontologyRows, ontologySheetSpecs, type OntologyRows, type OntologySheetKey } from '../excel/ontology-workbook';
import type { DataLinkReport } from '../data-links';

const KINDS: Record<OntologySheetKey, OntologyChangeKind> = {
  domains: 'domain',
  concepts: 'concept',
  attributes: 'attribute',
  relationships: 'relationship',
};

/** What of a concept has no row of its own. */
export const OTHER_DETAILS = 'Other details';

export interface DocumentChangesInput {
  before: Pick<BusinessLayer, 'ontology' | 'document' | 'mappings'>;
  after: { ontology: OntologyDocument; mappings: ConceptMapping[] };
  /** Names of the concepts the write changes, rules and annotations included. */
  changed: readonly string[];
  hidden: boolean;
}

/** The rows of a layer with every concept identified by its technical name. */
function rowsOf(
  ontology: BusinessLayer['ontology'],
  document: OntologyDocument,
  mappings: ConceptMapping[],
  hidden: boolean,
): OntologyRows {
  const mappingOf = new Map(mappings.map((m) => [m.concept, m]));
  return ontologyRows(
    {
      ontology,
      document,
      concepts: document.concepts.map((c) => ({ id: c.name, document: c, mapping: mappingOf.get(c.name) ?? null })),
    } as Parameters<typeof ontologyRows>[0],
    { hideData: hidden },
  );
}

export function documentChanges({ before, after, changed, hidden }: DocumentChangesInput): {
  changes: OntologyReportChange[];
  stored: Record<OntologyChangeKind, number>;
} {
  const specs = ontologySheetSpecs();
  const was = rowsOf(before.ontology, before.document, before.mappings, hidden);
  const is = rowsOf(before.ontology, after.ontology, after.mappings, hidden);
  const changes: OntologyReportChange[] = [];
  const stored = { domain: 0, concept: 0, attribute: 0, relationship: 0 };
  const documents = new Map<string, ConceptDocument>(
    [...before.document.concepts, ...after.ontology.concepts].map((c) => [c.name, c]),
  );

  for (const sheet of Object.keys(KINDS) as OntologySheetKey[]) {
    const kind = KINDS[sheet];
    // The status column follows from the data columns, and a count from the concepts
    const columns = specs[sheet].columns.filter((c) => c.kind !== 'information');
    const byId = (rows: OntologyRows) => new Map(rows[sheet].map((r) => [r.id!, r]));
    const old = byId(was);
    const now = byId(is);
    stored[kind] = old.size;
    for (const id of new Set([...old.keys(), ...now.keys()])) {
      const a = old.get(id);
      const b = now.get(id);
      const cells = (b ?? a)!.cells;
      const key = sheet === 'domains' ? String(cells.domain) : id;
      const concept = sheet === 'domains' ? '' : String(cells.concept ?? '');
      const own = sheet === 'concepts' ? '' : sheet === 'attributes' ? String(cells.attribute) : `${cells.verb} ${cells.related}`;
      const title = sheet === 'domains' ? key : sheet === 'concepts' ? concept : `${concept} › ${own}`;
      const entry = { kind, key, concept, sheet: specs[sheet].name, row: null, title, changedSince: false };
      const about = {
        ...(sheet === 'domains' && b && !a ? { description: b.cells.description } : {}),
        ...(sheet === 'concepts' && b && !a ? { domain: conceptDomain(documents.get(id) as ConceptDocument) } : {}),
        ...(sheet === 'attributes' ? { valueKind: String(cells.valueKind) } : {}),
        ...(sheet === 'relationships' ? { verb: String(cells.verb) } : {}),
      };
      if (!a || !b) {
        changes.push({ ...entry, ...about, change: a ? 'removed' : 'added', fields: [] });
        continue;
      }
      const fields = columns.filter((c) => (a.cells[c.key] ?? null) !== (b.cells[c.key] ?? null)).map((c) => c.header);
      if (fields.length > 0) changes.push({ ...entry, ...about, change: 'changed', fields });
    }
  }

  // A concept whose rules or other details change, with no column of the workbook
  const told = new Set(changes.map((c) => (c.kind === 'domain' ? '' : c.key.split('/')[0])));
  for (const row of is.concepts) {
    if (!changed.includes(row.id!) || told.has(row.id!)) continue;
    const title = String(row.cells.concept);
    changes.push({
      kind: 'concept',
      key: row.id!,
      concept: title,
      sheet: specs.concepts.name,
      row: null,
      title,
      change: 'changed',
      fields: [OTHER_DETAILS],
      changedSince: false,
    });
  }
  return { changes, stored };
}

export function documentReport(input: {
  mode: 'merge' | 'replace';
  file: OntologyWorkbookReport['file'];
  foreign: boolean;
  changes: DocumentChangesInput;
  problems: readonly BusinessProblem[];
  valid: boolean;
  since: OntologyChangedSince | null;
  dataLinks: DataLinkReport;
  losingData: string[];
}): OntologyWorkbookReport {
  const { since } = input;
  const found = documentChanges(input.changes);
  const changes = found.changes.map((c) => ({ ...c, changedSince: since?.touches(c) ?? false }));
  const problems = orderProblems<OntologyRowProblem>([
    ...(input.foreign
      ? [
          {
            severity: 'warning' as const,
            code: 'FROM_ANOTHER_MODEL' as never,
            sheet: null,
            row: null,
            column: null,
            message: 'This file was exported from another ontology. Its concepts are matched by name.',
          },
        ]
      : []),
    ...input.problems.map((p) => ({
      severity: p.severity,
      code: p.code === 'already_connected' ? ('ALREADY_CONNECTED' as const) : ('ONTOLOGY_INVALID' as const),
      sheet: null,
      row: null,
      column: null,
      message: p.concept && !p.message.includes(p.concept) ? `${p.concept}: ${p.message}` : p.message,
      ...(p.code === 'already_connected' ? { concept: p.concept, conceptKey: p.concept } : {}),
    })),
  ]);
  return {
    kind: 'ontology',
    mode: input.mode,
    valid: input.valid,
    file: input.file,
    outdated: since?.outdated ?? null,
    counts: countChanges(found.stored, changes),
    changes: orderChanges(changes).slice(0, MAX_REPORTED),
    changesTotal: changes.length,
    problems: problems.slice(0, MAX_REPORTED),
    problemsTotal: problems.length,
    dataLinks: input.dataLinks,
    losingData: input.losingData.slice(0, MAX_REPORTED),
  };
}
