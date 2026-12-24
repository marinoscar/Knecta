/**
 * OD.4 (#572): the semantic model layer of a check-up, from the stored model,
 * its element rows and the live catalog. Pure: no query, no model call, and
 * the stored document is never changed. Names, counts and codes only.
 */
import { checkOssieDocument } from '../../../semantic-models/agent/osi/ossie-document';
import { validateAndFixModel } from '../../../semantic-models/agent/validation/structural-validator';
import { definitionOf, extractElements, metricKey } from '../../../semantic-models/elements/element-document';
import { fieldColumn } from '../../../semantic-models/regeneration/merge-regeneration';
import { modelTables } from '../../../semantic-models/regeneration/schema-drift';
import { isHiddenColumn } from '../catalog-reader.service';
import { joinedSources, partOfDataset, type DoctorCatalog } from '../catalog-parts';
import type { DependencyIndex } from '../dependency-index';
import {
  Affects,
  DoctorCheckResult,
  DoctorEvidence,
  DoctorFindingCode,
  DoctorSeverity,
  DoctorSubject,
  RawFinding,
  doctorSubject,
  emptyAffects,
} from '../doctor.types';
import { checkResult, doctorReason, firstNames, sortedNames } from './check-helpers';

/** The columns of `semantic_model_elements` the checks read. */
export interface ModelElementRow {
  kind: string;
  key: string;
  checkStatus: string;
  reasonCode: string | null;
  reviewStatus: string;
  inModel: boolean;
}

/** Layer note `stored_checks_not_run:<n>`: relationships and metrics of the model that were not checked. Informative (`verdict.ts`). */
export const STORED_CHECKS_NOT_RUN = 'stored_checks_not_run';

export interface ModelCheckInput {
  /** The stored document; never changed. */
  model: unknown;
  /** Null when it was not read: computed fields are then not compared with it. */
  catalog: DoctorCatalog | null;
  index: DependencyIndex;
  elements: readonly ModelElementRow[];
}

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const named = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((o): o is Obj => isObj(o) && typeof o.name === 'string' && o.name !== '') : []);

/** The code of `code` or `code: explanation`: an explanation can quote the expression, so it never reaches evidence. */
const reasonCode = (reason: string): string => reason.split(':', 1)[0].trim();

/** `Dataset[2] "orders".fields[0] "id": ...`: the element by its place in the document, and the rest of the message. */
const ISSUE_LABEL = /^(Dataset|Relationship|Metric)\[(\d+)\](?: ".*?")?(?:\.fields\[(\d+)\](?: ".*?")?)?: /;

/** What a message of `validateAndFixModel` is about, and the message without its place in the document. */
function subjectOfIssue(def: Obj | null, issue: string): { subject: DoctorSubject; text: string } {
  const m = ISSUE_LABEL.exec(issue);
  if (!m || !def) return { subject: doctorSubject.ontology(), text: issue };
  const text = issue.slice(m[0].length);
  const nameAt = (list: unknown, i: string): string | null => {
    const name = Array.isArray(list) ? list[Number(i)]?.name : null;
    return typeof name === 'string' && name !== '' ? name : null;
  };
  const list = { Dataset: def.datasets, Relationship: def.relationships, Metric: def.metrics }[m[1] as 'Dataset' | 'Relationship' | 'Metric'];
  const name = nameAt(list, m[2]);
  if (!name) return { subject: doctorSubject.ontology(), text: `${m[1]} ${Number(m[2]) + 1}: ${text}` };
  if (m[1] === 'Relationship') return { subject: doctorSubject.relationship(name), text };
  if (m[1] === 'Metric') return { subject: doctorSubject.metric(name), text };
  if (m[3] === undefined) return { subject: doctorSubject.dataset(name), text };
  const field = nameAt(def.datasets[Number(m[2])].fields, m[3]);
  return field ? { subject: doctorSubject.field(name, field), text } : { subject: doctorSubject.dataset(name), text: `Field ${Number(m[3]) + 1}: ${text}` };
}

export function runModelChecks({ model, catalog, index, elements }: ModelCheckInput): DoctorCheckResult {
  const findings: RawFinding[] = [];
  const impactOf = (s: DoctorSubject): Affects => {
    if (s.kind === 'dataset') return index.impactOfDataset(s.key);
    if (s.kind === 'field' && s.dataset && s.field) return index.impactOfField(s.dataset, s.field);
    return emptyAffects();
  };
  const add = (code: DoctorFindingCode, severity: DoctorSeverity, subject: DoctorSubject, evidence: DoctorEvidence) =>
    findings.push({ code, severity, layer: 'semantic_model', subject, concepts: index.conceptsOf(subject), affects: impactOf(subject), evidence });

  const def = definitionOf(model);

  // The Ossie schema, as `POST /semantic-models/:id/validate` checks it (on a normalized copy)
  const { schema } = checkOssieDocument(model);
  if (!schema.valid) {
    add('model_schema_invalid', 'degraded', doctorSubject.ontology(), {
      count: schema.problems.length,
      truncated: schema.truncated,
      pointers: firstNames(schema.problems.map((p) => p.pointer || '/')),
    });
  }

  // Knecta's structural rules. The validator repairs what it is given, so it gets a copy
  try {
    const bySubject = new Map<string, { subject: DoctorSubject; issues: string[] }>();
    for (const issue of validateAndFixModel(structuredClone(model) as Record<string, unknown>).fatalIssues) {
      const { subject, text } = subjectOfIssue(def, issue);
      const key = `${subject.kind}\u0000${subject.key}`;
      const at = bySubject.get(key) ?? { subject, issues: [] };
      at.issues.push(text);
      bySubject.set(key, at);
    }
    for (const { subject, issues } of bySubject.values()) {
      add('model_rule_broken', 'breaking', subject, { count: issues.length, issues: firstNames(issues) });
    }
  } catch {
    // The document is too malformed for the validator to walk
    add('model_rule_broken', 'inconclusive', doctorSubject.ontology(), { reason: 'check_failed' });
  }

  // Expressions that could not be read: unknown, never "fine"
  for (const u of index.unresolved) {
    if (u.kind === 'metric') add('metric_unresolved', 'inconclusive', doctorSubject.metric(u.key), { reason: reasonCode(u.reason) });
    if (u.kind === 'computed_field') {
      const subject = computedFieldSubject(def, u.key);
      if (subject) add('computed_field_unresolved', 'inconclusive', subject, { reason: reasonCode(u.reason) });
    }
  }

  const datasets = named(def?.datasets);
  const metricKeys = [
    ...named(def?.metrics).map((m) => metricKey(m.name)),
    ...datasets.flatMap((ds) => named(ds.metrics).map((m) => metricKey(m.name, ds.name))),
  ];
  for (const key of new Set(metricKeys)) {
    const missing = index.referencesOfMetric(key)?.missing ?? [];
    if (missing.length > 0) add('metric_unresolved', 'breaking', doctorSubject.metric(key), { count: missing.length, missing: firstNames(missing) });
  }

  // Computed fields: the columns their expression names, against the live catalog
  const liveColumns = new Map<string, { live: Set<string>; isHidden: (column: string) => boolean }>();
  for (const { dataset, table } of modelTables(model)) {
    const read = catalog && partOfDataset(catalog, dataset)?.catalog;
    const columns = read?.tables.get(table);
    if (!read || !columns) continue;
    liveColumns.set(dataset, { live: new Set(columns.map((c) => c.name.toLowerCase())), isHidden: (column) => isHiddenColumn(read, table, column) });
  }
  let fields = 0;
  let notCompared = 0;
  for (const ds of datasets) {
    for (const f of named(ds.fields)) {
      fields += 1;
      if (fieldColumn(f)) continue;
      const refs = index.referencesOfComputedField(ds.name, f.name);
      if (!refs) continue; // in `unresolved`
      const missing = [...refs.missing];
      let unread = false;
      for (const c of refs.columns) {
        const at = liveColumns.get(c.dataset);
        const column = c.column.toLowerCase();
        if (!at || at.isHidden(column)) unread = true;
        else if (!at.live.has(column)) missing.push(`${c.dataset}.${c.column}`);
      }
      if (missing.length > 0) {
        const names = sortedNames(missing);
        add('computed_field_unresolved', 'breaking', doctorSubject.field(ds.name, f.name), { count: names.length, missing: firstNames(names) });
      } else if (unread) notCompared += 1;
    }
  }

  // Checks that ran before and did not pass; their result is stored on the element
  const reported = new Set(findings.map((f) => `${f.subject.kind}:${f.subject.key}`));
  const endsOf = new Map(named(def?.relationships).map((r) => [r.name, [String(r.from), String(r.to)]]));
  for (const e of elements) {
    if (!e.inModel || e.reviewStatus === 'rejected') continue;
    const sourceKeys = catalog && e.kind === 'relationship' ? joinedSources(catalog, endsOf.get(e.key) ?? []) : [];
    const evidence: DoctorEvidence = { ...(e.reasonCode ? { reason: doctorReason(e.reasonCode) } : {}), ...(sourceKeys.length > 0 ? { sourceKeys } : {}) };
    if (e.checkStatus === 'inconclusive') {
      // A finding above says more about the element than a check without a result
      if (reported.has(`${e.kind}:${e.key}`)) continue;
      if (e.kind === 'relationship') add('relationship_check_inconclusive', 'inconclusive', doctorSubject.relationship(e.key), evidence);
      if (e.kind === 'metric') add('metric_check_inconclusive', 'inconclusive', doctorSubject.metric(e.key), evidence);
    }
    if (e.checkStatus !== 'failed') continue;
    if (e.kind === 'relationship') add('relationship_check_failed', 'degraded', doctorSubject.relationship(e.key), evidence);
    if (e.kind === 'metric') add('metric_check_failed', 'degraded', doctorSubject.metric(e.key), evidence);
  }

  // Never checked: no element row, or one that was not checked since the element changed
  const rows = new Map(elements.map((e) => [`${e.kind}:${e.key}`, e]));
  const notRun = extractElements(model).filter(({ kind, key }) => {
    if (kind !== 'relationship' && kind !== 'metric') return false;
    const row = rows.get(`${kind}:${key}`);
    return !row || (row.checkStatus === 'not_checked' && row.inModel && row.reviewStatus !== 'rejected');
  }).length;

  const unread = index.unresolved.filter((u) => u.kind !== 'verified_query').length;
  return checkResult('semantic_model', findings, {
    checked: datasets.length + fields + named(def?.relationships).length + metricKeys.length - unread - notCompared,
    incomplete: notCompared > 0,
    notes: [
      ...(notCompared > 0 ? [`computed_fields_not_compared:${notCompared}`] : []),
      ...(notRun > 0 ? [`${STORED_CHECKS_NOT_RUN}:${notRun}`] : []),
    ],
  });
}

/** The field of an element key `dataset.field`; either name may hold a dot. */
function computedFieldSubject(def: Obj | null, key: string): DoctorSubject | null {
  for (const ds of named(def?.datasets)) {
    if (!key.startsWith(`${ds.name}.`)) continue;
    const name = key.slice(ds.name.length + 1);
    if (named(ds.fields).some((f) => f.name === name)) return doctorSubject.field(ds.name, name);
  }
  return null;
}
