/**
 * The semantic model workbook (XL.4, #1261; `docs/specs/EXCEL-WORKBOOKS.md`
 * section 2.2). Pure: no database, no logging.
 *
 * `modelRows` is the one function that turns an element into cells. The export
 * writes its result and the import compares a file with it, so a second version
 * of it would report changes nobody made.
 */
import { joinList } from '../../common/excel/cell-list';
import type { CellText, ColumnSpec, SheetRow, SheetSpec, WorkbookInput } from '../../common/excel/workbook.types';
import { datasetLabel, knectaValue, readKnectaExtension } from '../agent/osi/knecta-extensions';
import { NUMBER_FORMAT_VALUE, StoredNumberFormatSchema, type StoredNumberFormat } from '../agent/osi/number-format-value';
import { readDomains, writeDomains } from '../domains/domain-document';
import { definitionOf, elementId, firstExpression, metricLabel, relationshipNote } from '../elements/element-document';
import { sourceOfDataset, type SourceRef } from '../sources/dataset-source';
import { formatToCell } from './number-format-cell';

export const MODEL_FORMAT = 'knecta.semantic-model.xlsx/v1';

/** A source of the model, first source first (`ModelSource` fits). */
export type SourceInfo = SourceRef;

export const MODEL_SHEET_KEYS = ['datasets', 'fields', 'relationships', 'metrics', 'domains'] as const;
export type ModelSheetKey = (typeof MODEL_SHEET_KEYS)[number];

/**
 * The rows of each sheet, in document order. `cells` is by column key, with the
 * stored text as it is, or null. `sourceKey` is a key of a dataset's cells only
 * when the model has two sources or more.
 */
export type ModelRows = Record<ModelSheetKey, SheetRow[]>;

export interface ModelWorkbookInput {
  modelId: string;
  modelName: string;
  /** Null: the description of the document. */
  description: string | null;
  version: number;
  exportedAt: Date;
  document: unknown;
  /** The row id of each element, by `elementId(kind, key)`: `field:orders.order_date`. */
  ids: ReadonlyMap<string, string>;
  sources: SourceInfo[];
  /** Names of its connections, and how many ontologies use it: facts of "Start here". */
  connections?: string[];
  ontologies?: number;
}

export const DATA_TYPES = ['text', 'integer', 'bigint', 'numeric', 'boolean', 'date', 'timestamp'];
export const YES_NO = ['Yes', 'No'];

/** Offered in the Number format column; other formats can be typed. */
const COMMON_FORMATS: StoredNumberFormat[] = [
  { kind: 'year' },
  { kind: 'code' },
  { kind: 'count' },
  { kind: 'amount', decimals: 2 },
  { kind: 'amount', decimals: 2, currency: 'USD' },
  { kind: 'percent', decimals: 1, percent_scale: 'fraction' },
  { kind: 'percent', decimals: 1, percent_scale: 'percent' },
  { kind: 'number', decimals: 0 },
  { kind: 'number', decimals: 2 },
];
export const NUMBER_FORMATS = COMMON_FORMATS.map((format) => formatToCell(format)!);

const NUMBER_FORMAT_HELP = `How its numbers are shown: Year, Code, Count, Amount; 2 decimals; USD. Empty: automatic.`;

const CARDINALITY: Record<string, string> = { many_to_one: 'Many to one', one_to_one: 'One to one' };

// ─── Elements as cells ───────────────────────────────────────────────────────

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The elements of a list that have a name, as `extractElements` takes them. */
const named = (list: unknown): Array<Obj & { name: string }> =>
  Array.isArray(list) ? list.filter((e): e is Obj & { name: string } => isObj(e) && typeof e.name === 'string' && e.name !== '') : [];

const text = (value: unknown): CellText => (typeof value === 'string' && value.trim() !== '' ? value : null);

const list = (value: unknown): CellText =>
  Array.isArray(value) ? text(joinList(value.filter((v): v is string => typeof v === 'string'))) : null;

const context = (element: Obj): Obj => (isObj(element.ai_context) ? element.ai_context : {});

/** A dataset's note for AI: its `instructions`, or an `ai_context` that is one text. */
const instructions = (dataset: Obj): CellText =>
  text(typeof dataset.ai_context === 'string' ? dataset.ai_context : context(dataset).instructions);

/** The stored number format of a field or metric; empty when it has none that is valid. */
function numberFormat(element: Obj): CellText {
  const stored = StoredNumberFormatSchema.safeParse(readKnectaExtension(element)[NUMBER_FORMAT_VALUE]);
  return stored.success ? formatToCell(stored.data) : null;
}

export function modelRows(document: unknown, ids: ReadonlyMap<string, string>, sources: SourceInfo[]): ModelRows {
  const def = definitionOf(document) ?? {};
  const { domains, assignments } = readDomains(document);
  const rows: ModelRows = { datasets: [], fields: [], relationships: [], metrics: [], domains: [] };
  const idOf = (...element: Parameters<typeof elementId>) => ids.get(elementId(...element)) ?? null;

  for (const dataset of named(def.datasets)) {
    rows.datasets.push({
      id: idOf('dataset', dataset.name),
      cells: {
        name: dataset.name,
        label: text(datasetLabel(dataset)),
        domain: text(assignments[dataset.name]?.domain),
        description: text(dataset.description),
        synonyms: list(context(dataset).synonyms),
        instructions: instructions(dataset),
        ...(sources.length > 1 ? { sourceKey: text(sourceOfDataset(dataset, sources)?.key) } : {}),
        source: text(dataset.source),
        primaryKey: list(dataset.primary_key),
      },
    });
    for (const field of named(dataset.fields)) {
      rows.fields.push({
        id: idOf('field', `${dataset.name}.${field.name}`),
        cells: {
          dataset: dataset.name,
          field: field.name,
          label: text(field.label),
          description: text(field.description),
          synonyms: list(context(field).synonyms),
          dataType: text(knectaValue(field, 'data_type')),
          numberFormat: numberFormat(field),
          timeField: isObj(field.dimension) && field.dimension.is_time === true ? 'Yes' : 'No',
          expression: text(firstExpression(field.expression)),
        },
      });
    }
  }
  for (const relationship of named(def.relationships)) {
    const cardinality = knectaValue(relationship, 'cardinality');
    rows.relationships.push({
      id: idOf('relationship', relationship.name),
      cells: {
        name: relationship.name,
        from: text(relationship.from),
        fromColumns: list(relationship.from_columns),
        to: text(relationship.to),
        toColumns: list(relationship.to_columns),
        cardinality: typeof cardinality === 'string' ? (CARDINALITY[cardinality] ?? null) : null,
        instructions: text(relationshipNote(relationship.ai_context)),
      },
    });
  }
  // Metrics of a dataset are not shown; they are kept
  for (const metric of named(def.metrics)) {
    rows.metrics.push({
      id: idOf('metric', metric.name),
      cells: {
        name: metric.name,
        label: text(metricLabel(metric)),
        description: text(metric.description),
        synonyms: list(context(metric).synonyms),
        examples: list(context(metric).examples),
        formula: text(firstExpression(metric.expression)),
        numberFormat: numberFormat(metric),
      },
    });
  }
  // The id of a domain is its name: a changed one is a rename
  rows.domains = domains.map(({ name, description }) => ({ id: name, cells: { name, description: text(description) } }));
  return rows;
}

// ─── The sheets ──────────────────────────────────────────────────────────────

const required = (key: string, header: string, width: number, help: string, more: Partial<ColumnSpec> = {}): ColumnSpec => ({
  key,
  header,
  width,
  help,
  kind: 'required',
  ...more,
});
const optional = (key: string, header: string, width: number, help: string, more: Partial<ColumnSpec> = {}): ColumnSpec =>
  required(key, header, width, help, { kind: 'optional', ...more });

const strict = (name: string) => ({ list: { name, strict: true } });

const cell = (table: string, header: string) => `${table}[[#This Row],[${header}]]`;

const missing = (table: string, header: string, message = `${header} is missing`) => ({
  when: `${cell(table, header)}=""`,
  message,
});

/** `COUNTIF` is for names only: it reads wildcards and compares 255 characters. */
const twice = (table: string, header: string) => ({
  when: `COUNTIF(${table}[${header}],${cell(table, header)})>1`,
  message: 'Name is used twice',
});

const unknown = (table: string, header: string, inTable: string, message: string) => ({
  when: `AND(${cell(table, header)}<>"",COUNTIF(${inTable}[Name],${cell(table, header)})=0)`,
  message,
});

const semicolons = (reference: string) => `LEN(${reference})-LEN(SUBSTITUTE(${reference},";",""))`;

/** The sheets; the reader takes them with the Source key column, which is then optional to find. */
export function modelSheetSpecs(withSourceKey = true): Record<ModelSheetKey, SheetSpec> {
  const datasets: SheetSpec = {
    key: 'datasets',
    name: 'Datasets',
    title: 'Datasets',
    subtitle: 'One row per table or query of the model',
    table: 'tblDatasets',
    frozenColumns: 1,
    columns: [
      required('name', 'Name', 28, 'The technical name of the dataset.'),
      optional('label', 'Label', 26, 'The name people see.'),
      optional('domain', 'Domain', 18, 'A name from the Domains sheet.', strict('DomainNames')),
      optional('description', 'Description', 60, 'What one row of the dataset is.'),
      optional('synonyms', 'Synonyms', 34, 'Other words for it, separated with a semicolon.'),
      optional('instructions', 'Instructions', 40, 'A note for the Data Agent.'),
      ...(withSourceKey ? [optional('sourceKey', 'Source key', 18, 'The source of the model it reads.', strict('SourceKeys'))] : []),
      required('source', 'Source', 44, 'database.schema.table, or a query.', { code: true }),
      optional('primaryKey', 'Primary key', 22, 'Columns, separated with a semicolon.', { code: true }),
    ],
    check: [
      missing('tblDatasets', 'Name'),
      twice('tblDatasets', 'Name'),
      missing('tblDatasets', 'Source'),
      unknown('tblDatasets', 'Domain', 'tblDomains', 'Unknown domain'),
    ],
  };
  const fields: SheetSpec = {
    key: 'fields',
    name: 'Fields',
    title: 'Fields',
    subtitle: 'One row per column of a dataset',
    table: 'tblFields',
    frozenColumns: 2,
    columns: [
      required('dataset', 'Dataset', 26, 'A name from the Datasets sheet.', strict('DatasetNames')),
      required('field', 'Field', 26, 'The technical name of the field.'),
      optional('label', 'Label', 26, 'The name people see.'),
      optional('description', 'Description', 60, 'What the value means.'),
      optional('synonyms', 'Synonyms', 34, 'Other words for it, separated with a semicolon.'),
      optional('dataType', 'Data type', 14, 'The type of the values.', { list: { name: 'DataTypes', strict: false } }),
      optional('numberFormat', 'Number format', 30, NUMBER_FORMAT_HELP, { list: { name: 'NumberFormats', strict: false } }),
      optional('timeField', 'Time field', 11, 'Yes when questions about periods use it.', strict('YesNo')),
      required('expression', 'Expression', 34, 'A column, or SQL over the columns of the dataset.', { code: true }),
    ],
    check: [
      missing('tblFields', 'Dataset'),
      missing('tblFields', 'Field'),
      unknown('tblFields', 'Dataset', 'tblDatasets', 'Unknown dataset'),
      {
        when: `COUNTIFS(tblFields[Dataset],${cell('tblFields', 'Dataset')},tblFields[Field],${cell('tblFields', 'Field')})>1`,
        message: 'Field is there twice',
      },
      missing('tblFields', 'Expression'),
    ],
  };
  const from = cell('tblRelationships', 'From columns');
  const to = cell('tblRelationships', 'To columns');
  const relationships: SheetSpec = {
    key: 'relationships',
    name: 'Relationships',
    title: 'Relationships',
    subtitle: 'One row per join between two datasets',
    table: 'tblRelationships',
    frozenColumns: 1,
    columns: [
      required('name', 'Name', 34, 'The name of the relationship.'),
      required('from', 'From dataset', 24, 'The dataset that holds the reference.', strict('DatasetNames')),
      required('fromColumns', 'From columns', 24, 'Columns, separated with a semicolon.', { code: true }),
      required('to', 'To dataset', 24, 'The dataset that is referenced.', strict('DatasetNames')),
      required('toColumns', 'To columns', 24, 'Columns, in the order of the From columns.', { code: true }),
      { key: 'cardinality', header: 'Cardinality', width: 16, kind: 'information', help: 'Found by Knecta from the data.' },
      optional('instructions', 'Instructions', 50, 'What the join means. The Data Agent reads it.'),
    ],
    check: [
      missing('tblRelationships', 'Name'),
      twice('tblRelationships', 'Name'),
      unknown('tblRelationships', 'From dataset', 'tblDatasets', 'Unknown From dataset'),
      unknown('tblRelationships', 'To dataset', 'tblDatasets', 'Unknown To dataset'),
      { when: `OR(${from}="",${to}="")`, message: 'Join columns missing' },
      { when: `${semicolons(from)}<>${semicolons(to)}`, message: 'Column counts differ' },
    ],
  };
  const metrics: SheetSpec = {
    key: 'metrics',
    name: 'Metrics',
    title: 'Metrics',
    subtitle: 'One row per measure of the business',
    table: 'tblMetrics',
    frozenColumns: 1,
    columns: [
      required('name', 'Name', 30, 'The technical name of the metric.'),
      optional('label', 'Label', 26, 'The name people see.'),
      optional('description', 'Description', 56, 'What it measures.'),
      optional('synonyms', 'Synonyms', 30, 'Other words for it, separated with a semicolon.'),
      optional('examples', 'Example questions', 46, 'Questions it answers, separated with a semicolon.'),
      required('formula', 'Formula', 56, 'An SQL aggregate over dataset.field names.', { code: true }),
      optional('numberFormat', 'Number format', 30, NUMBER_FORMAT_HELP, { list: { name: 'NumberFormats', strict: false } }),
    ],
    check: [missing('tblMetrics', 'Name'), twice('tblMetrics', 'Name'), missing('tblMetrics', 'Formula')],
  };
  const domains: SheetSpec = {
    key: 'domains',
    name: 'Domains',
    title: 'Domains',
    subtitle: 'One row per group of datasets',
    table: 'tblDomains',
    frozenColumns: 1,
    columns: [
      required('name', 'Name', 28, 'At most 60 characters.'),
      optional('description', 'Description', 70, 'At most 300 characters.'),
    ],
    check: [
      missing('tblDomains', 'Name'),
      twice('tblDomains', 'Name'),
      { when: `LEN(${cell('tblDomains', 'Name')})>60`, message: 'Name is too long' },
    ],
  };
  return { datasets, fields, relationships, metrics, domains };
}

// ─── The workbook ────────────────────────────────────────────────────────────

const HOLDS: Record<ModelSheetKey, string> = {
  datasets: 'The tables and queries of the model',
  fields: 'The columns of the datasets',
  relationships: 'How the datasets join',
  metrics: 'The measures of the business',
  domains: 'The groups of the datasets',
};

const STEPS: [string, string][] = [
  ['Edit or add rows', 'Change the white cells. Type a new row right under a table. Leave Check and Knecta ID alone.'],
  ['Look at Check', 'Every row says OK, or what to fix in it.'],
  ['Import into Knecta', 'Choose this file under Import on the semantic model. You see every change before it is saved.'],
  ['Removing something', 'A deleted row removes nothing in Merge. Choose Replace to remove what the file leaves out.'],
];

const META_NOTE = 'Do not edit this sheet or the other hidden sheet: Knecta reads them when you import.';

const SUBTITLE = 'Semantic model workbook';

/** What a model workbook and the template share: the sheets and their lists. */
function sheetsAndLists(rows: ModelRows, sources: SourceInfo[]): Pick<WorkbookInput, 'sheets' | 'lists'> {
  const withSourceKey = sources.length > 1;
  const specs = modelSheetSpecs(withSourceKey);
  return {
    sheets: MODEL_SHEET_KEYS.map((key) => ({
      spec: specs[key],
      description: HOLDS[key],
      countColumn: key === 'fields' ? 'field' : 'name',
      rows: rows[key],
    })),
    lists: {
      DatasetNames: { sheet: 'datasets', column: 'name' },
      DomainNames: { sheet: 'domains', column: 'name' },
      DataTypes: DATA_TYPES,
      NumberFormats: NUMBER_FORMATS,
      YesNo: YES_NO,
      ...(withSourceKey ? { SourceKeys: sources.map((source) => source.key) } : {}),
    },
  };
}

export function modelWorkbook(input: ModelWorkbookInput): WorkbookInput {
  const exportedAt = input.exportedAt.toISOString();
  const description = input.description ?? text(definitionOf(input.document)?.description) ?? '';
  return {
    format: MODEL_FORMAT,
    meta: {
      semantic_model_id: input.modelId,
      model_version: String(input.version),
      exported_at: exportedAt,
      other_sheets_note: META_NOTE,
    },
    start: {
      title: input.modelName,
      subtitle: SUBTITLE,
      steps: STEPS,
      facts: [
        ['Model', input.modelName],
        ['Description', description],
        ['Exported (UTC)', exportedAt.slice(0, 16).replace('T', ' ')],
        ['Version', String(input.version)],
        ...(input.connections ? [['Connections', input.connections.join(', ') || 'None'] as [string, string]] : []),
        ...(input.ontologies === undefined ? [] : [['Used by', `${input.ontologies} ${input.ontologies === 1 ? 'ontology' : 'ontologies'}`] as [string, string]]),
        ['Kept but not shown', 'Anything Knecta stores that has no column here stays as it is.'],
      ],
    },
    ...sheetsAndLists(modelRows(input.document, input.ids, input.sources), input.sources),
  };
}

// ─── The template ────────────────────────────────────────────────────────────

const sql = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });

function exampleField(
  name: string,
  label: string,
  dataType: string,
  description: string,
  synonyms: string[] = [],
  format?: StoredNumberFormat,
) {
  return {
    name,
    label,
    description,
    ...(synonyms.length > 0 ? { ai_context: { synonyms } } : {}),
    expression: sql(name),
    ...(dataType === 'date' ? { dimension: { is_time: true } } : {}),
    custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: dataType, number_format: format } }) }],
  };
}

/** A small consistent part of the Adventure Works example. */
function exampleDocument(): unknown {
  const document = {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'Example',
        datasets: [
          {
            name: 'salesorderheader',
            label: 'Sales order',
            description: 'One row per sales order.',
            ai_context: { synonyms: ['order', 'sale'] },
            source: 'adventureworks.main.salesorderheader',
            primary_key: ['salesorderid'],
            fields: [
              exampleField('salesorderid', 'Order number', 'integer', 'Identifies one sales order.', ['order ID']),
              exampleField('orderdate', 'Order date', 'date', 'Day the customer placed the order.', ['date of order']),
              exampleField('shipdate', 'Ship date', 'date', 'Day the order was shipped.', ['shipped on']),
              exampleField('freight', 'Freight', 'numeric', 'Shipping cost of the order.', ['shipping cost'], {
                kind: 'amount',
                decimals: 2,
                currency: 'USD',
              }),
            ],
          },
          {
            name: 'salesorderdetail',
            label: 'Sales order line',
            description: 'One row per product on a sales order.',
            ai_context: { synonyms: ['order line'] },
            source: 'adventureworks.main.salesorderdetail',
            primary_key: ['salesorderdetailid'],
            fields: [
              exampleField('salesorderdetailid', 'Line number', 'integer', 'Identifies one order line.'),
              exampleField('salesorderid', 'Order number', 'integer', 'The order the line belongs to.'),
              exampleField('orderqty', 'Quantity', 'integer', 'Units ordered.', ['units']),
              exampleField('unitprice', 'Unit price', 'numeric', 'Price of one unit before discounts.', ['price']),
            ],
          },
        ],
        relationships: [
          {
            name: 'salesorderdetail_to_salesorderheader',
            from: 'salesorderdetail',
            from_columns: ['salesorderid'],
            to: 'salesorderheader',
            to_columns: ['salesorderid'],
            ai_context: { instructions: 'Each line belongs to one order.' },
            custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { cardinality: 'many_to_one' } }) }],
          },
        ],
        metrics: [
          {
            name: 'sales_amount',
            description: 'Quantity times unit price, before discounts, tax and freight.',
            ai_context: { synonyms: ['sales'], examples: ['How much did we sell last month?'] },
            expression: sql('SUM(salesorderdetail.orderqty * salesorderdetail.unitprice)'),
          },
        ],
      },
    ],
  };
  return writeDomains(
    document,
    [{ name: 'Sales', description: 'Orders and what was sold.', origin: 'user', status: 'edited' }],
    { salesorderheader: { domain: 'Sales' }, salesorderdetail: { domain: 'Sales' } },
  );
}

export function templateWorkbook(): WorkbookInput {
  const rows = modelRows(exampleDocument(), new Map(), []);
  // No ids: every row is new
  rows.domains = rows.domains.map((row) => ({ ...row, id: null }));
  return {
    format: MODEL_FORMAT,
    meta: { other_sheets_note: META_NOTE },
    start: {
      title: 'Semantic model template',
      subtitle: SUBTITLE,
      steps: STEPS,
      facts: [['Example rows', 'Example rows: replace them with yours.']],
    },
    ...sheetsAndLists(rows, []),
  };
}
