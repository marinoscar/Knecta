/**
 * OD.4 (#572): the source warehouse layer of a check-up, from the live catalog
 * and the stored model. Pure: `CatalogReader` did the reading. Names, types,
 * counts and codes only. Design record: docs/research/ontology-doctor.md, 6.3,
 * 6.5 and 6.6.
 */
import type { ColumnInfo } from '../../../connections/drivers/driver.interface';
import { TypeChange, classifyTypeChange, columnTypeLabel, isSameType } from '../../../semantic-models/catalog/type-compatibility';
import { definitionOf } from '../../../semantic-models/elements/element-document';
import { knectaValue } from '../../../semantic-models/agent/osi/knecta-extensions';
import { fieldColumn } from '../../../semantic-models/regeneration/merge-regeneration';
import { datasetTable, tableKey } from '../../../semantic-models/sources/dataset-source';
import { computeSchemaDrift, modelTables } from '../../../semantic-models/regeneration/schema-drift';
import { CatalogResult, isHiddenColumn } from '../catalog-reader.service';
import { sharedTableNames, type DoctorCatalog, type ReadPart } from '../catalog-parts';
import type { DependencyIndex } from '../dependency-index';
import {
  DoctorCheckResult,
  DoctorEvidence,
  DoctorFindingCode,
  DoctorSeverity,
  DoctorSubject,
  Affects,
  RawFinding,
  doctorSubject,
  emptyAffects,
} from '../doctor.types';
import { modelColumnsByTable, renameCandidates } from '../rename-candidates';
import { checkResult, firstNames, mergeAffects, mergeCheckResults, sortedNames } from './check-helpers';

export interface WarehouseCheckInput {
  /** The stored document; never changed. */
  model: unknown;
  catalog: CatalogResult;
  index: DependencyIndex;
  /** The setting `ontologyDoctor.renameSuggestion.enabled`. */
  renameSuggestion: boolean;
  /** Names of the datasets whose source is a query (#675): they have no table to look up, and their query is checked instead. */
  queryDatasets?: ReadonlySet<string>;
  /**
   * Those of them whose query the warehouse refuses now because a column it names does not exist.
   * A removed column names such a dataset only when its query is known to name that column of
   * that table (`queryDatasetsOfColumn`): a query that fails for another reason, or names another
   * column, is not explained by the removed one and stays a finding of its own.
   */
  queryDatasetsMissingColumn?: ReadonlySet<string>;
  /** Set when the catalog is one of several: its findings name the source. */
  part?: Pick<ReadPart, 'scope' | 'sourceKey' | 'datasets'> & {
    /** Sources in lower case that datasets of another part write the same way. */
    sharedNames: ReadonlySet<string>;
  };
}

interface ModelTable {
  /** The source as the model writes it. */
  source: string;
  datasets: string[];
}

const SEVERITY_OF_CHANGE: Record<TypeChange, DoctorSeverity> = { breaking: 'breaking', unknown: 'degraded', compatible: 'info' };
/** The worst first, for a column that several fields read. */
const CHANGES: readonly TypeChange[] = ['breaking', 'unknown', 'compatible'];

/** The tables of the datasets that were read, by `schema.table` in lower case. */
function tablesOfModel(doc: unknown, notRead?: ReadonlySet<string>): Map<string, ModelTable> {
  const out = new Map<string, ModelTable>();
  const datasets: unknown = definitionOf(doc)?.datasets;
  for (const ds of Array.isArray(datasets) ? datasets : []) {
    const ref = datasetTable(ds);
    if (typeof ds?.name !== 'string' || !ref || notRead?.has(ds.name)) continue;
    const key = tableKey(ref);
    const table = out.get(key);
    if (table) table.datasets.push(ds.name);
    else out.set(key, { source: ds.source, datasets: [ds.name] });
  }
  return out;
}

/** A source column that a computed field's expression names. */
interface ComputedReference {
  /** The dataset and table the column belongs to; the field may stand in another dataset. */
  dataset: string;
  table: string;
  /** Lower case. */
  column: string;
  /** Key of the computed field. */
  field: string;
}

function computedReferences(doc: unknown, index: DependencyIndex, notRead?: ReadonlySet<string>): ComputedReference[] {
  const tables = modelTables(doc, notRead);
  const tableOf = new Map(tables.map((t) => [t.dataset, t.table]));
  const out: ComputedReference[] = [];
  for (const t of tables) {
    for (const f of t.fields) {
      if (fieldColumn(f)) continue;
      for (const c of index.referencesOfComputedField(t.dataset, String(f.name))?.columns ?? []) {
        const table = tableOf.get(c.dataset);
        if (table) out.push({ dataset: c.dataset, table, column: c.column.toLowerCase(), field: `${t.dataset}.${f.name}` });
      }
    }
  }
  return out;
}

/** Every source of the model, one after the other. With one part this is `runWarehouseChecks` over it. */
export function runSourceChecks(input: Omit<WarehouseCheckInput, 'catalog' | 'part'> & { catalog: DoctorCatalog }): DoctorCheckResult {
  const { parts, unresolved } = input.catalog;
  const sharedNames = sharedTableNames(input.model, input.catalog);
  const results = parts.map(({ catalog, ...part }) =>
    runWarehouseChecks({ ...input, catalog, ...(part.scope === null ? {} : { part: { ...part, sharedNames } }) }),
  );
  if (unresolved.length > 0) results.push(unresolvedDatasets(input, unresolved, sharedNames));
  if (results.length === 0) return checkResult('warehouse', [], { checked: 0, incomplete: false, notes: [] });
  return results.reduce(mergeCheckResults);
}

/** Datasets for which the model does not tell the source: nothing was read, and nothing is guessed. */
function unresolvedDatasets(
  { model, index, queryDatasets }: Pick<WarehouseCheckInput, 'model' | 'index' | 'queryDatasets'>,
  names: readonly string[],
  sharedNames: ReadonlySet<string>,
): DoctorCheckResult {
  const others = new Set<string>((definitionOf(model)?.datasets ?? []).map((d: { name: string }) => d?.name).filter((n: string) => !names.includes(n)));
  const tables = tablesOfModel(model, others);
  const findings = [...tables.values()].map(({ source, datasets }): RawFinding => {
    const table = doctorSubject.table(source, datasets[0]);
    return {
      code: 'table_unreadable',
      severity: 'inconclusive',
      layer: 'warehouse',
      subject: sharedNames.has(source.trim().toLowerCase()) ? { ...table, key: `unresolved:${source}` } : table,
      concepts: sortedNames(datasets.flatMap((d) => index.conceptsOf(doctorSubject.dataset(d)))),
      affects: mergeAffects(datasets.map((d) => index.impactOfDataset(d))),
      evidence: { reason: 'source_unresolved', datasets: sortedNames(datasets) },
    };
  });
  const withoutTable = names.filter((n) => !queryDatasets?.has(n)).length - [...tables.values()].reduce((n, t) => n + t.datasets.length, 0);
  return checkResult('warehouse', findings, {
    checked: 0,
    incomplete: true,
    notes: withoutTable > 0 ? [`dataset_without_table:${withoutTable}`] : [],
  });
}

export function runWarehouseChecks({ model, catalog, index, renameSuggestion, part, queryDatasets, queryDatasetsMissingColumn }: WarehouseCheckInput): DoctorCheckResult {
  const findings: RawFinding[] = [];
  const add = (
    code: DoctorFindingCode,
    severity: DoctorSeverity,
    subject: DoctorSubject,
    evidence: DoctorEvidence,
    affects: Affects = emptyAffects(),
    concepts: string[] = index.conceptsOf(subject),
  ) => findings.push({ code, severity, layer: 'warehouse', subject, concepts, affects, evidence: part ? { ...evidence, sourceKey: part.sourceKey } : evidence });
  /** Nothing of the source was read. With several, the finding is about this one and what stands on it. */
  const addUnread = (code: DoctorFindingCode, evidence: DoctorEvidence) => {
    if (!part) return add(code, 'inconclusive', doctorSubject.ontology(), evidence);
    const { datasets, scope } = part;
    add(
      code,
      'inconclusive',
      { kind: 'ontology', key: `source:${scope}` },
      { ...evidence, count: datasets.length, datasets: firstNames(datasets) },
      mergeAffects(datasets.map((d) => index.impactOfDataset(d))),
      sortedNames(datasets.flatMap((d) => index.conceptsOf(doctorSubject.dataset(d)))),
    );
  };

  if (!catalog.engineSupported) {
    addUnread('catalog_unsupported_engine', {});
    return checkResult('warehouse', findings, { checked: 0, incomplete: true, notes: [] });
  }
  if (!catalog.connectionAvailable) {
    addUnread('connection_unavailable', { reason: catalog.connectionReason ?? 'connection_failed' });
    return checkResult('warehouse', findings, { checked: 0, incomplete: true, notes: [] });
  }

  const { notRead } = catalog.drift;
  const tables = tablesOfModel(model, notRead);
  const usedColumns = modelColumnsByTable(model, notRead);
  const computed = computedReferences(model, index, notRead);
  const computedColumns = new Map<string, Set<string>>();
  for (const c of computed) computedColumns.set(c.table, (computedColumns.get(c.table) ?? new Set<string>()).add(c.column));
  const drift = computeSchemaDrift(model, catalog.drift);

  // Tables: one finding per table, also when several datasets read it
  const addTable = (code: DoctorFindingCode, severity: DoctorSeverity, key: string, evidence: DoctorEvidence, affects?: Affects) => {
    const table = tables.get(key);
    if (!table) return;
    const subject = doctorSubject.table(table.source, table.datasets[0]);
    // #675: the datasets whose query reads this table break with it
    const readBy = index.queryDatasetsOfTable(key, part?.sourceKey).filter((d) => !table.datasets.includes(d));
    add(
      code,
      severity,
      part?.sharedNames.has(table.source.trim().toLowerCase()) ? { ...subject, key: `${part.scope}:${table.source}` } : subject,
      { ...evidence, datasets: sortedNames(table.datasets), ...(readBy.length > 0 ? { queryDatasets: firstNames(readBy) } : {}) },
      affects ?? mergeAffects(table.datasets.map((d) => index.impactOfDataset(d))),
      sortedNames([...table.datasets, ...readBy].flatMap((d) => index.conceptsOf(doctorSubject.dataset(d)))),
    );
  };
  for (const key of catalog.missingTables) addTable('table_removed', 'breaking', key, { existenceConfirmed: catalog.missingIsCertain });
  for (const { source, reason } of catalog.unreadable) addTable('table_unreadable', 'inconclusive', source, { reason });

  // Columns that exist and the login may not read: not removed, not checked
  for (const [key, hidden] of catalog.hiddenColumns) {
    const used = hidden.filter((c) => usedColumns.get(key)?.has(c.toLowerCase()) || computedColumns.get(key)?.has(c.toLowerCase()));
    if (used.length === 0) continue;
    const datasets = tables.get(key)?.datasets ?? [];
    addTable(
      'table_unreadable',
      'inconclusive',
      key,
      { reason: 'permission_denied', partial: true, count: used.length, hiddenColumns: firstNames(used) },
      mergeAffects(datasets.flatMap((d) => used.map((c) => index.impactOfColumn(d, c)))),
    );
  }

  // Columns: one finding per dataset and column, also when several fields read it
  const sourceOf = (table: string) => tables.get(table)?.source ?? table;
  const candidatesOfTable = new Map<string, Set<string>>();

  const storedTypes = new Map<string, string | null>();
  let untyped = 0;
  for (const t of modelTables(model, notRead)) {
    const live = catalog.tables.get(t.table);
    if (!live) continue;
    const names = new Set(live.map((c) => c.name.toLowerCase()));
    for (const f of t.fields) {
      const column = fieldColumn(f);
      if (!column) continue;
      const stored = knectaValue(f, 'data_type');
      const type = typeof stored === 'string' && stored.trim() !== '' ? stored : null;
      const key = `${t.dataset}\u0000${column}`;
      storedTypes.set(key, storedTypes.get(key) ?? type);
      if (!type && names.has(column) && !isHiddenColumn(catalog, t.table, column)) untyped += 1;
    }
  }

  const removed = new Map<string, { dataset: string; table: string; column: string; fields: string[] }>();
  // The drift compares plain fields only; a column that just a computed field reads is a root cause too
  const liveNames = new Map([...catalog.tables].map(([table, columns]) => [table, new Set(columns.map((c) => c.name.toLowerCase()))]));
  const goneComputed = computed.filter((c) => liveNames.get(c.table)?.has(c.column) === false);
  for (const r of [...drift.removedColumns, ...goneComputed]) {
    if (isHiddenColumn(catalog, r.table, r.column)) continue;
    const key = `${r.dataset}\u0000${r.column}`;
    const at = removed.get(key);
    if (at) at.fields.push(r.field);
    else removed.set(key, { dataset: r.dataset, table: r.table, column: r.column, fields: [r.field] });
  }
  for (const [key, r] of removed) {
    const evidence: DoctorEvidence = { fields: sortedNames(r.fields) };
    const type = storedTypes.get(key);
    if (type) evidence.storedType = type.trim().toLowerCase();
    if (renameSuggestion) {
      const candidates = renameCandidates({ column: r.column, dataType: type }, catalog.tables.get(r.table) ?? [], usedColumns.get(r.table) ?? new Set());
      evidence.renameCandidates = candidates;
      const names = candidatesOfTable.get(r.table) ?? new Set<string>();
      candidates.forEach((c) => names.add(c));
      candidatesOfTable.set(r.table, names);
    }
    // #675: a query that names this column of this table, and that the warehouse refuses for a column that is gone
    const readBy = index.queryDatasetsOfColumn(r.table, r.column, part?.sourceKey).filter((d) => queryDatasetsMissingColumn?.has(d));
    if (readBy.length > 0) evidence.queryDatasets = firstNames(readBy);
    add(
      'column_removed',
      'breaking',
      doctorSubject.column(r.dataset, r.column, sourceOf(r.table)),
      evidence,
      mergeAffects([index.impactOfColumn(r.dataset, r.column), ...readBy.map((d) => index.impactOfDataset(d))]),
    );
  }

  const changed = new Map<string, { dataset: string; table: string; column: string; live: ColumnInfo; change: TypeChange; from: string; fields: string[] }>();
  for (const c of drift.changedTypes) {
    const live = catalog.tables.get(c.table)?.find((x) => x.name.toLowerCase() === c.column);
    if (!live) continue;
    const change = classifyTypeChange(c.modelType, live);
    if (isSameType(c.modelType, live)) continue;
    const key = `${c.dataset}\u0000${c.column}`;
    const at = changed.get(key);
    if (!at) {
      changed.set(key, { dataset: c.dataset, table: c.table, column: c.column, live, change, from: c.modelType, fields: [c.field] });
      continue;
    }
    at.fields.push(c.field);
    if (CHANGES.indexOf(change) < CHANGES.indexOf(at.change)) Object.assign(at, { change, from: c.modelType });
  }
  for (const c of changed.values()) {
    add(
      'column_type_changed',
      SEVERITY_OF_CHANGE[c.change],
      doctorSubject.column(c.dataset, c.column, sourceOf(c.table)),
      { fields: sortedNames(c.fields), storedType: c.from, liveType: columnTypeLabel(c.live), change: c.change },
      index.impactOfColumn(c.dataset, c.column),
    );
  }

  // New tables per schema and new columns per dataset: one finding each, with a count
  // The longest first: a schema name may hold a dot
  const schemas = [...catalog.drift.schemas.keys()].sort((a, b) => b.length - a.length);
  const newTables = new Map<string, string[]>();
  for (const t of drift.newTables) {
    // #675: a table a dataset query reads is in the model through that query
    if (index.queryDatasetsOfTable(t.table, part?.sourceKey).length > 0) continue;
    const schema = schemas.find((name) => t.table.startsWith(`${name}.`)) ?? '';
    const names = newTables.get(schema);
    if (names) names.push(t.table);
    else newTables.set(schema, [t.table]);
  }
  for (const [schema, names] of newTables) {
    const inSchema = doctorSubject.table(`${schema}.*`);
    add('new_table', 'info', part ? { ...inSchema, key: `${part.scope}:${inSchema.key}` } : inSchema, { count: names.length, tables: firstNames(names) }, emptyAffects(), []);
  }
  const newColumns = new Map<string, string[]>();
  for (const c of drift.newColumns) {
    const name = c.column.toLowerCase();
    // Known through another dataset or a computed field, or the likely new name of a removed column
    if (usedColumns.get(c.table)?.has(name) || computedColumns.get(c.table)?.has(name) || candidatesOfTable.get(c.table)?.has(c.column)) continue;
    const names = newColumns.get(c.dataset);
    if (names) names.push(c.column);
    else newColumns.set(c.dataset, [c.column]);
  }
  for (const [dataset, names] of newColumns) {
    add('new_column', 'info', doctorSubject.dataset(dataset), { count: names.length, columns: firstNames(names) });
  }

  const notes: string[] = [];
  const { unreadableSchemas } = catalog;
  const datasetsWithoutTable = catalog.datasetsWithoutTable.filter((d) => !queryDatasets?.has(d));
  if (unreadableSchemas.length > 0) notes.push(`schemas_not_listed:${unreadableSchemas.length}`);
  if (datasetsWithoutTable.length > 0) notes.push(`dataset_without_table:${datasetsWithoutTable.length}`);
  if (untyped > 0) notes.push(`types_not_compared:${untyped}`);
  return checkResult('warehouse', findings, {
    checked: catalog.tables.size + (catalog.missingIsCertain ? catalog.missingTables.length : 0),
    incomplete: unreadableSchemas.length > 0 || datasetsWithoutTable.length > 0 || untyped > 0,
    notes,
  });
}
