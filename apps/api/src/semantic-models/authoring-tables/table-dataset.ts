/**
 * SMA.3 (#621): the dataset of a table, and its relationships to the model,
 * from the catalog alone (docs/research/semantic-model-authoring.md, section
 * 5.5). No model call and no warehouse value. Pure functions.
 */
import type { ColumnInfo, ForeignKeyInfo } from '../../connections/drivers/driver.interface';
import { columnKind } from '../../discovery/table-profile-sql';
import { buildDataset } from '../agent/describe/describe-output';
import { moveKnectaDataToExtensions } from '../agent/osi/knecta-extensions';
import type { OSIDataset, OSIRelationship } from '../agent/osi/types';
import { relationshipFragment, relationshipName } from '../agent/relationships/relationship-proposals';
import { injectFieldDataTypes } from '../agent/utils/inject-field-data-types';
import { sourceColumnOf } from '../elements/source-columns';
import { schemaTableOf } from '../regeneration/regeneration-types';

export interface CatalogTable {
  schema: string;
  table: string;
  columns: ColumnInfo[];
  comment: string | null;
  uniqueKeys: string[][];
}

const lc = (s: string) => s.trim().toLowerCase();

/** The table name, with its schema in front when the model has a dataset of that name, then a number. Letter case is ignored. */
export function datasetNameFor(schema: string, table: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map(lc));
  if (!used.has(lc(table))) return table;
  const stem = `${schema}_${table}`;
  let name = stem;
  for (let n = 2; used.has(lc(name)); n++) name = `${stem}_${n}`;
  return name;
}

/** The Ossie 0.1.1 fragment of a table: built like a generated dataset, in the shape a model is stored in. */
export function datasetFromCatalog(source: CatalogTable, databaseName: string, name: string): OSIDataset {
  const known = new Set(source.columns.map((c) => c.name));
  const { dataset } = buildDataset(
    {
      name,
      table: `${source.schema}.${source.table}`,
      comment: source.comment,
      declaredUniqueKeys: source.uniqueKeys.filter((key) => key.length > 0 && key.every((c) => known.has(c))),
      uniqueKeyCandidates: [],
      columns: source.columns.map((c) => ({
        name: c.name,
        kind: columnKind(c.dataType),
        isPrimaryKey: !!c.isPrimaryKey,
        comment: c.comment ?? null,
        dateFormat: null,
        allEmpty: null,
      })),
    },
    databaseName,
  );
  injectFieldDataTypes(dataset, source.columns);
  // The 0.1.1 schema has no place for the data types and the dataset label but the extension
  moveKnectaDataToExtensions({ semantic_model: [{ datasets: [dataset] }] });
  return dataset;
}

/**
 * The declared foreign keys between the new dataset and the model's, in both
 * directions. A relationship names fields, so each column must be the source
 * of one: a key with a column that is no field is left out, and so is a key
 * to a table outside the model or to the new table itself.
 */
export function relationshipsFromForeignKeys(
  foreignKeys: readonly ForeignKeyInfo[],
  dataset: OSIDataset,
  modelDatasets: readonly OSIDataset[],
  takenNames: Iterable<string>,
): OSIRelationship[] {
  const newTable = schemaTableOf(dataset.source);
  const datasetOf = (schema: string, table: string): OSIDataset | undefined => {
    const key = schemaTableOf(`${schema}.${table}`);
    return key === newTable ? dataset : modelDatasets.find((d) => schemaTableOf(d.source) === key);
  };
  const used = new Set(takenNames);
  const out: OSIRelationship[] = [];
  for (const fk of foreignKeys) {
    const from = datasetOf(fk.fromSchema, fk.fromTable);
    const to = datasetOf(fk.toSchema, fk.toTable);
    if (!from || !to || (from === dataset) === (to === dataset)) continue;
    const fromColumns = fieldsOfColumns(from, fk.fromColumns);
    const toColumns = fieldsOfColumns(to, fk.toColumns);
    if (!fromColumns || !toColumns || fromColumns.length === 0 || fromColumns.length !== toColumns.length) continue;
    out.push(
      relationshipFragment({
        id: `fk${out.length + 1}`,
        name: relationshipName(from.name, to.name, fromColumns, used),
        from: from.name,
        to: to.name,
        fromColumns,
        toColumns,
        fromSchema: fk.fromSchema,
        fromTable: fk.fromTable,
        toSchema: fk.toSchema,
        toTable: fk.toTable,
        origin: 'declared',
        candidateSource: 'database_constraint',
        nameEvidence: true,
      }),
    );
  }
  return out;
}

/** The field that reads each column, or null when one has none (rejected, removed or computed). */
function fieldsOfColumns(dataset: OSIDataset, columns: readonly string[]): string[] | null {
  const fields = (Array.isArray(dataset.fields) ? dataset.fields : []).map((f) => ({ name: f?.name, column: sourceColumnOf(f) }));
  const names = columns.map(
    (c) => (fields.find((f) => f.column === c) ?? fields.find((f) => f.column !== null && lc(f.column) === lc(c)))?.name,
  );
  return names.every((n): n is string => typeof n === 'string') ? names : null;
}
