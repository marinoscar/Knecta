/**
 * SMA.3 (#621): the pure functions behind "add a dataset from a table", and
 * `buildDataset` without an AI answer.
 */
import { columnKind } from '../../../discovery/table-profile-sql';
import type { ColumnInfo, ForeignKeyInfo } from '../../../connections/drivers/driver.interface';
import { ALL_EMPTY_DESCRIPTION, buildDataset, DatasetTable } from '../../agent/describe/describe-output';
import type { OSIDataset } from '../../agent/osi/types';
import { datasetFromCatalog, relationshipsFromForeignKeys } from '../table-dataset';
import { datasetNameFor } from '../../sources/dataset-source';

const col = (name: string, dataType = 'integer', extra: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  dataType,
  nativeType: dataType,
  isNullable: true,
  isPrimaryKey: false,
  ...extra,
});

const knecta = (element: any): any => {
  const ext = (element.custom_extensions ?? []).find((e: any) => e.vendor_name === 'COMMON');
  return ext ? JSON.parse(ext.data).knecta : undefined;
};

const ds = (name: string, source: string, fields: (string | [string, string])[]): OSIDataset =>
  ({
    name,
    source,
    fields: fields.map((f) => {
      const [field, expression] = typeof f === 'string' ? [f, f] : f;
      return { name: field, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } };
    }),
  }) as OSIDataset;

const fk = (from: string, fromColumns: string[], to: string, toColumns: string[]): ForeignKeyInfo => {
  const [fromSchema, fromTable] = from.split('.');
  const [toSchema, toTable] = to.split('.');
  return { constraintName: `${fromTable}_fk`, fromSchema, fromTable, fromColumns, toSchema, toTable, toColumns };
};

describe('datasetNameFor', () => {
  it('is the table name when no dataset has it', () => {
    expect(datasetNameFor({ schema: 'sales', table: 'orders' }, ['customers'])).toBe('orders');
  });

  it('puts the schema in front when the name is taken, ignoring letter case', () => {
    expect(datasetNameFor({ schema: 'sales', table: 'Orders' }, ['ORDERS'])).toBe('sales_Orders');
  });

  it('adds a number when the prefixed name is taken too', () => {
    expect(datasetNameFor({ schema: 'sales', table: 'orders' }, ['orders', 'Sales_Orders'])).toBe('sales_orders_2');
    expect(datasetNameFor({ schema: 'sales', table: 'orders' }, ['orders', 'sales_orders', 'sales_orders_2'])).toBe('sales_orders_3');
  });
});

describe('datasetFromCatalog', () => {
  const source = {
    schema: 'public',
    table: 'returns',
    comment: 'Items sent back',
    uniqueKeys: [['code'], ['region', 'day'], ['not_a_column'], []],
    columns: [
      col('return_id', 'integer', { isPrimaryKey: true }),
      col('order_id', 'integer', { comment: 'Order of the return' }),
      col('code', 'character varying'),
      col('region', 'text'),
      col('day', 'date'),
      col('returned_at', 'timestamp with time zone'),
    ],
  };
  const dataset: any = datasetFromCatalog(source, 'shop', 'sales_returns');

  it('names the dataset as asked and points its source at database.schema.table', () => {
    expect(dataset.name).toBe('sales_returns');
    expect(dataset.source).toBe('shop.public.returns');
    expect(dataset.description).toBe('Items sent back');
  });

  it('has one field per column, in order, reading the column', () => {
    expect(dataset.fields.map((f: any) => [f.name, f.expression.dialects[0].expression])).toEqual(
      source.columns.map((c) => [c.name, c.name]),
    );
  });

  it('takes the keys from the catalog and drops a unique key that is empty or names no column', () => {
    expect(dataset.primary_key).toEqual(['return_id']);
    expect(dataset.unique_keys).toEqual([['code'], ['region', 'day']]);
  });

  it('flags date and timestamp columns as time and no other', () => {
    expect(dataset.fields.filter((f: any) => f.dimension?.is_time).map((f: any) => f.name)).toEqual(['day', 'returned_at']);
  });

  it('describes a field with its column comment only', () => {
    expect(dataset.fields[1].description).toBe('Order of the return');
    expect('description' in dataset.fields[0]).toBe(false);
  });

  it('keeps data types and the dataset label in the Knecta extension, not in ai_context', () => {
    expect(knecta(dataset.fields[4])).toMatchObject({ data_type: 'date' });
    expect(knecta(dataset.fields[0])).toMatchObject({ data_type: 'integer', is_primary_key: true });
    expect(dataset.fields[0].ai_context?.data_type).toBeUndefined();
    expect('label' in dataset).toBe(false);
    expect(knecta(dataset)).toMatchObject({ label: 'Sales Returns' });
  });

  it('carries no sample values', () => {
    expect(JSON.stringify(dataset)).not.toContain('sample_data');
  });
});

describe('relationshipsFromForeignKeys', () => {
  const orders = ds('orders', 'shop.public.Orders', [['order_key', 'order_id'], 'customer_id', ['total', 'a + b']]);
  const notes = ds('notes', 'shop.sales.notes', ['note_id', 'return_id']);
  const added = ds('returns', 'shop.public.returns', ['return_id', 'order_id', 'order_id_2', 'parent_id']);
  const model = [orders, notes];
  const run = (keys: ForeignKeyInfo[], taken: string[] = []) => relationshipsFromForeignKeys(keys, added, model, taken);
  const shape = (rels: any[]) => rels.map((r) => [r.name, r.from, r.from_columns, r.to, r.to_columns]);

  it('builds keys in both directions, naming fields rather than columns', () => {
    const rels = run([
      fk('public.returns', ['order_id'], 'public.orders', ['order_id']),
      fk('sales.notes', ['return_id'], 'public.returns', ['return_id']),
    ]);
    expect(shape(rels)).toEqual([
      ['returns_to_orders', 'returns', ['order_id'], 'orders', ['order_key']],
      ['notes_to_returns', 'notes', ['return_id'], 'returns', ['return_id']],
    ]);
    expect(knecta(rels[0])).toEqual({ source: 'database_constraint' });
  });

  it('keeps the order of a composite key', () => {
    const [rel] = run([fk('public.returns', ['order_id_2', 'order_id'], 'public.orders', ['customer_id', 'order_id'])]);
    expect([rel.from_columns, rel.to_columns]).toEqual([
      ['order_id_2', 'order_id'],
      ['customer_id', 'order_key'],
    ]);
  });

  it('leaves out a key to a table outside the model, to the new table itself, or between two model datasets', () => {
    expect(
      run([
        fk('public.returns', ['order_id'], 'public.outside', ['id']),
        fk('public.returns', ['parent_id'], 'public.returns', ['return_id']),
        fk('sales.notes', ['note_id'], 'public.orders', ['order_id']),
      ]),
    ).toEqual([]);
  });

  it('leaves out a key with a column that no field reads, such as one behind a computed field', () => {
    expect(run([fk('public.returns', ['order_id'], 'public.orders', ['missing'])])).toEqual([]);
    expect(run([fk('public.returns', ['order_id'], 'public.orders', ['total'])])).toEqual([]);
    expect(run([fk('public.returns', ['order_id', 'nope'], 'public.orders', ['order_id', 'customer_id'])])).toEqual([]);
  });

  it('keeps names apart from the model relationships and from each other', () => {
    const rels = run(
      [
        fk('public.returns', ['order_id'], 'public.orders', ['order_id']),
        fk('public.returns', ['order_id_2'], 'public.orders', ['order_id']),
      ],
      ['returns_to_orders'],
    );
    expect(rels.map((r) => r.name)).toEqual(['returns_order_id_to_orders', 'returns_order_id_2_to_orders']);
  });
});

describe('buildDataset without an answer', () => {
  const table: DatasetTable = {
    name: 'order_lines',
    schema: 'public',
    table: 'public.order_lines',
    comment: '  Lines of an order  ',
    declaredUniqueKeys: [],
    uniqueKeyCandidates: [],
    columns: [
      { name: 'line_id', kind: columnKind('integer'), isPrimaryKey: true, comment: null, dateFormat: null, allEmpty: null },
      { name: 'note', kind: columnKind('text'), isPrimaryKey: false, comment: '   ', dateFormat: null, allEmpty: null },
      { name: 'shippedOn', kind: columnKind('date'), isPrimaryKey: false, comment: 'Day it left', dateFormat: null, allEmpty: null },
      { name: 'code', kind: columnKind('text'), isPrimaryKey: false, comment: 'Ignored', dateFormat: null, allEmpty: true },
    ],
  };
  const { dataset, needsReview } = buildDataset(table, 'shop');
  const fields = dataset.fields as any[];

  it('uses the catalog comments as descriptions and omits blank ones', () => {
    expect(dataset.description).toBe('Lines of an order');
    expect(fields.map((f) => f.description)).toEqual([undefined, undefined, 'Day it left', ALL_EMPTY_DESCRIPTION]);
  });

  it('labels from the names, with no synonyms or instructions', () => {
    expect((dataset as any).label).toBe('Order Lines');
    expect(fields.map((f) => f.label)).toEqual(['Line Id', 'Note', 'Shipped On', 'Code']);
    expect(dataset.ai_context).toEqual({ synonyms: [] });
    expect(fields.every((f) => f.ai_context.synonyms.length === 0)).toBe(true);
  });

  it('lists an all-empty column for review, never a column as not described', () => {
    expect(needsReview).toEqual([{ elementKey: 'order_lines.code', reasonCode: 'all_empty' }]);
  });
});
