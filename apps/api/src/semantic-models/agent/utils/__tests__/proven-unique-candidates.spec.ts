import type { OSIDataset } from '../../osi/types';
import type { TableProfile } from '../../profile/table-profile';
import { MAX_PROVEN_UNIQUE_CANDIDATES_PER_TABLE, provenKeyNameScore, provenUniqueCandidates } from '../proven-unique-candidates';

interface Table {
  name: string;
  /** `column:type`; the type is integer when left out. */
  columns: string[];
  proven?: string[];
  primaryKey?: string;
  declaredUnique?: string[][];
  sourceKey?: string;
}

const ext = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];
const columnsOf = (t: Table) => t.columns.map((c) => c.split(':')).map(([name, type = 'integer']) => ({ name, type }));

function candidates(tables: Table[]) {
  const datasets = tables.map(
    (t) =>
      ({
        name: t.name,
        source: `db.sales.${t.name}`,
        fields: columnsOf(t).map((c) => ({
          name: c.name,
          expression: { dialects: [{ dialect: 'ANSI_SQL', expression: c.name }] },
          custom_extensions: ext({ data_type: c.type }),
        })),
        ...(t.sourceKey ? { custom_extensions: ext({ source_key: t.sourceKey }) } : {}),
      }) as unknown as OSIDataset,
  );
  const profiles = tables.map(
    (t) =>
      ({
        table: `sales.${t.name}`,
        schema: 'sales',
        name: t.name,
        ...(t.sourceKey ? { sourceKey: t.sourceKey } : {}),
        columns: columnsOf(t).map((c) => ({ name: c.name, dataType: c.type, isPrimaryKey: c.name === t.primaryKey })),
        declaredUniqueKeys: t.declaredUnique ?? [],
        ...(t.proven ? { provenUniqueColumns: t.proven } : {}),
      }) as unknown as TableProfile,
  );
  return provenUniqueCandidates(datasets, profiles);
}

const pairs = (tables: Table[]) => candidates(tables).map((c) => `${c.fromTable}.${c.fromColumns[0]} -> ${c.toTable}.${c.toColumns[0]}`);

describe('provenUniqueCandidates (#1345)', () => {
  it('pairs columns with the same words, however they are written', () => {
    const found = candidates([
      { name: 'invoices', columns: ['account_no'] },
      { name: 'CustomerAccounts', columns: ['AccountNo'], proven: ['AccountNo'] },
    ]);
    expect(found).toEqual([
      expect.objectContaining({
        fromSchema: 'sales', fromTable: 'invoices', fromColumns: ['account_no'],
        toSchema: 'sales', toTable: 'CustomerAccounts', toColumns: ['AccountNo'],
        source: 'proven_unique_column', confidence: 'medium',
      }),
    ]);
  });

  it('pairs a column that names the table in front of a bare key word, and one behind a role', () => {
    expect(
      pairs([
        { name: 'employees', columns: ['region_code:text'] },
        { name: 'shipments', columns: ['origin_location_id', 'destination_location_id'] },
        { name: 'regions', columns: ['code:text'], proven: ['code'] },
        { name: 'locations', columns: ['location_id'], proven: ['location_id'] },
      ]),
    ).toEqual([
      'employees.region_code -> regions.code',
      'shipments.origin_location_id -> locations.location_id',
      'shipments.destination_location_id -> locations.location_id',
    ]);
  });

  it('pairs nothing on a bare key word, a name that is no key, or a name that says something else', () => {
    expect(
      pairs([
        { name: 'shipments', columns: ['code:text', 'email:text', 'bill_to:text', 'id'] },
        { name: 'carriers', columns: ['code:text', 'email:text', 'account_no:text', 'id'], proven: ['code', 'email', 'account_no', 'id'] },
      ]),
    ).toEqual([]);
    expect(provenKeyNameScore('code', 'carriers', 'code')).toBe(0);
    expect(provenKeyNameScore('email', 'carriers', 'email')).toBe(0);
  });

  it('takes only the best named target of a column', () => {
    expect(
      pairs([
        { name: 'employees', columns: ['region_code:text'] },
        { name: 'regions', columns: ['code:text'], proven: ['code'] },
        { name: 'zones', columns: ['region_code:text'], proven: ['region_code'] },
      ]),
    ).toEqual([
      'employees.region_code -> regions.code',
      // The key of `zones` is named after `regions`, so it refers there too
      'zones.region_code -> regions.code',
    ]);
  });

  it('leaves out a target whose type does not fit, one that is not proven and one in a table with a declared key', () => {
    const from = { name: 'orders', columns: ['customer_id:text'] };
    const target = { name: 'customers', columns: ['customer_id:text'], proven: ['customer_id'] };
    expect(pairs([from, target])).toEqual(['orders.customer_id -> customers.customer_id']);
    expect(pairs([from, { ...target, columns: ['customer_id:date'] }])).toEqual([]);
    expect(pairs([from, { ...target, proven: [] }])).toEqual([]);
    expect(pairs([from, { ...target, columns: ['customer_id:text', 'n'], primaryKey: 'n' }])).toEqual([]);
    expect(pairs([from, { ...target, declaredUnique: [['customer_id']] }])).toEqual([]);
  });

  it('never pairs tables of two sources', () => {
    const tables = (other: string): Table[] => [
      { name: 'orders', columns: ['customer_id'], sourceKey: 'main' },
      { name: 'customers', columns: ['customer_id'], proven: ['customer_id'], sourceKey: other },
    ];
    expect(pairs(tables('main'))).toEqual(['orders.customer_id -> customers.customer_id']);
    expect(pairs(tables('crm'))).toEqual([]);
  });

  it('lets the key of a table refer only to the table it is named after', () => {
    expect(
      pairs([
        { name: 'customers', columns: ['customer_id'], proven: ['customer_id'] },
        { name: 'customer_profiles', columns: ['customer_id'], proven: ['customer_id'] },
      ]),
    ).toEqual(['customer_profiles.customer_id -> customers.customer_id']);
  });

  it.each(['orders_old', 'orders_2024', 'orders_backup', 'orders_2024_01_31', 'OrdersArchive'])(
    'leaves the copy %s out, as the one that refers and as the target',
    (copy) => {
      const found = pairs([
        { name: 'orders', columns: ['order_no', 'customer_id'], proven: ['order_no'] },
        { name: copy, columns: ['order_no', 'customer_id'], proven: ['order_no'] },
        { name: 'customers', columns: ['customer_id'], proven: ['customer_id'] },
        { name: 'returns', columns: ['order_no'] },
      ]);
      expect(found).toEqual(['orders.customer_id -> customers.customer_id', 'returns.order_no -> orders.order_no']);
    },
  );

  it('keeps a table with such a suffix whose columns are its own, and a history table', () => {
    const found = pairs([
      { name: 'orders', columns: ['order_no', 'total'] },
      { name: 'orders_2024', columns: ['customer_id', 'target', 'quota'] },
      { name: 'orders_history', columns: ['order_no', 'total', 'customer_id'] },
      { name: 'customers', columns: ['customer_id'], proven: ['customer_id'] },
    ]);
    expect(found).toEqual(['orders_2024.customer_id -> customers.customer_id', 'orders_history.customer_id -> customers.customer_id']);
  });

  it(`keeps at most ${MAX_PROVEN_UNIQUE_CANDIDATES_PER_TABLE} candidates of one table, the best names first`, () => {
    // Words no rule shortens or reads as another one
    const words = Array.from({ length: 24 }, (_, i) => `zq${'abcdefgh'[Math.floor(i / 8)]}${'bdfgjkmp'[i % 8]}`);
    const targets: Table[] = words.map((w) => ({ name: w, columns: ['code'], proven: ['code'] }));
    // A role in front scores lower than the plain name, and comes first in the table
    const found = candidates([{ name: 'facts', columns: [`origin_${words[0]}_code`, ...words.slice(1).map((w) => `${w}_code`)] }, ...targets]);
    expect(found).toHaveLength(MAX_PROVEN_UNIQUE_CANDIDATES_PER_TABLE);
    expect(found.map((c) => c.fromColumns[0])).not.toContain(`origin_${words[0]}_code`);
  });
});
