import type { ForeignKeyInfo } from '../../../connections/drivers/driver.interface';
import {
  MAX_COLUMNS_PER_TABLE,
  catalogText,
  changedLines,
  nearestTable,
  rankTables,
  requestWords,
  shortTableBlock,
  tableBlock,
  tableNamesIn,
  type DraftCatalogTable,
} from '../dataset-query-draft.catalog';

const col = (name: string, dataType = 'text', extra: Record<string, unknown> = {}) => ({ name, dataType, isNullable: true, isPrimaryKey: false, ...extra });
const table = (name: string, columns: string[], schema = 'public'): DraftCatalogTable => ({
  schema,
  table: name,
  type: 'TABLE',
  columns: columns.map((c) => col(c)),
});
const fk = (fromTable: string, fromColumn: string, toTable: string, toColumn = 'id'): ForeignKeyInfo => ({
  constraintName: `${fromTable}_${fromColumn}_fkey`,
  fromSchema: 'public',
  fromTable,
  fromColumns: [fromColumn],
  toSchema: 'public',
  toTable,
  toColumns: [toColumn],
});

const TABLES = [
  table('audit_log', ['id', 'happened_at']),
  table('customers', ['id', 'name', 'account_manager_id']),
  table('employees', ['id', 'name']),
  table('orders', ['id', 'customer_id', 'total']),
  table('products', ['id', 'name']),
  table('warehouses', ['id', 'city']),
];
const KEYS = [fk('orders', 'customer_id', 'customers'), fk('customers', 'account_manager_id', 'employees')];
const names = (ranked: ReturnType<typeof rankTables>) => ranked.map((r) => `${r.table.table}:${r.reason}`);

describe('dataset query draft catalog (QDS.5)', () => {
  describe('requestWords', () => {
    it('keeps the words that can name a table, without plural endings or filler', () => {
      expect(requestWords('Show all the Customers with their open orders, per account_manager')).toEqual([
        'customer',
        'open',
        'order',
        'account',
        'manager',
      ]);
    });

    it('reads every text it is given, each word once', () => {
      expect(requestWords('customers', null, 'Customer categories')).toEqual(['customer', 'category']);
    });
  });

  describe('rankTables', () => {
    it('puts the tables of the current query first, then matches, then tables one foreign key away, then the rest', () => {
      const ranked = rankTables({
        tables: TABLES,
        queryTables: new Set(['public.products']),
        words: requestWords('orders'),
        foreignKeys: KEYS,
      });
      expect(names(ranked)).toEqual([
        'products:current_query',
        'orders:request',
        'customers:foreign_key',
        'audit_log:catalog',
        'employees:catalog',
        'warehouses:catalog',
      ]);
    });

    it('matches a column name, and ranks a table name above it', () => {
      const ranked = rankTables({ tables: TABLES, queryTables: new Set(), words: requestWords('customer totals'), foreignKeys: [] });
      // `customers` by its name; `orders` by its columns customer_id and total
      expect(names(ranked).slice(0, 2)).toEqual(['customers:request', 'orders:request']);
    });

    it('follows a foreign key in both directions', () => {
      const ranked = rankTables({ tables: TABLES, queryTables: new Set(), words: ['warehouse', 'employee'], foreignKeys: KEYS });
      expect(names(ranked).slice(0, 3)).toEqual(['employees:request', 'warehouses:request', 'customers:foreign_key']);
    });

    it('puts the tables of the model first among the rest', () => {
      const ranked = rankTables({ tables: TABLES, queryTables: new Set(), words: [], foreignKeys: [], modelTables: new Set(['public.warehouses']) });
      expect(ranked[0].table.table).toBe('warehouses');
      expect(ranked).toHaveLength(TABLES.length);
    });

    it('gives the same order for the same input', () => {
      const input = { tables: TABLES, queryTables: new Set<string>(), words: requestWords('names of customers and products'), foreignKeys: KEYS };
      expect(names(rankTables(input))).toEqual(names(rankTables(input)));
    });
  });

  describe('tableBlock', () => {
    it('shows names, types, keys, foreign keys and comments', () => {
      const block = tableBlock(
        {
          schema: 'public',
          table: 'customers',
          type: 'TABLE',
          comment: 'One row per\ncustomer',
          columns: [col('id', 'integer', { isNullable: false, isPrimaryKey: true }), col('email', 'character varying', { comment: 'Sign-in address' })],
          uniqueKeys: [['email']],
        },
        KEYS,
      );
      expect(block).toBe(
        [
          'public.customers (table): One row per customer',
          '  primary key: (id)',
          '  unique: (email)',
          '  referenced by: public.orders (customer_id) -> (id)',
          '  foreign key: (account_manager_id) -> public.employees (id)',
          '  columns:',
          '    id integer not null',
          '    email character varying -- Sign-in address',
        ].join('\n'),
      );
    });

    it('counts the columns past the limit instead of listing them', () => {
      const wide = table('wide', Array.from({ length: MAX_COLUMNS_PER_TABLE + 7 }, (_, i) => `c${i}`));
      const block = tableBlock(wide);
      expect(block).toContain('(7 more columns not listed)');
      expect(block).not.toContain(`c${MAX_COLUMNS_PER_TABLE} `);
    });
  });

  describe('catalogText', () => {
    const ranked = rankTables({ tables: TABLES, queryTables: new Set(), words: [], foreignKeys: [] });

    it('holds every table when they fit', () => {
      const text = catalogText(ranked);
      expect(text.considered).toEqual(TABLES.map((t) => `public.${t.table}`));
      expect(text.omitted).toBe(0);
    });

    it('stops at the table limit and counts the rest', () => {
      const text = catalogText(ranked, [], { maxTables: 2 });
      expect(text.considered).toEqual(['public.audit_log', 'public.customers']);
      expect(text.omitted).toBe(4);
      expect(text.text).not.toContain('public.employees');
    });

    it('leaves out a table that does not fit the size, and one whose columns were not read', () => {
      const big = table('big', Array.from({ length: 100 }, (_, i) => `a_long_column_name_${i}`));
      const unread: DraftCatalogTable = { schema: 'public', table: 'unread', type: 'TABLE' };
      const input = rankTables({ tables: [big, unread, ...TABLES], queryTables: new Set(), words: [], foreignKeys: [] });
      const text = catalogText(input, [], { tokenBudget: 200 });
      expect(text.considered).not.toContain('public.big');
      expect(text.considered).not.toContain('public.unread');
      expect(text.considered).toContain('public.audit_log');
      expect(text.omitted).toBe(input.length - text.considered.length);
    });

    it('keeps a table of the current query over the size', () => {
      const big = table('big', Array.from({ length: 100 }, (_, i) => `a_long_column_name_${i}`));
      const input = rankTables({ tables: [big, ...TABLES], queryTables: new Set(['public.big']), words: [], foreignKeys: [] });
      expect(catalogText(input, [], { tokenBudget: 200 }).considered).toEqual(['public.big']);
    });
  });

  describe('catalogText when no table fits whole', () => {
    const wide = (name: string) => table(name, Array.from({ length: 100 }, (_, i) => `a_long_column_name_${i}`));

    it('shows the first tables by column name and type, with the rest of their columns counted', () => {
      const input = rankTables({ tables: [wide('big'), wide('bigger')], queryTables: new Set(), words: [], foreignKeys: [] });
      const text = catalogText(input, [], { tokenBudget: 200 });
      expect(text.considered[0]).toBe('public.big');
      expect(text.shortened).toBe(text.considered.length);
      expect(text.omitted).toBe(input.length - text.considered.length);
      expect(text.text.length).toBeLessThanOrEqual(200 * 4);
      expect(text.text).toContain('columns (names and types only):');
      expect(text.text).toMatch(/\(\d+ more columns not listed\)/);
    });

    it('shortens nothing while one table fits whole', () => {
      const input = rankTables({ tables: [wide('big'), ...TABLES], queryTables: new Set(), words: [], foreignKeys: [] });
      expect(catalogText(input, [], { tokenBudget: 200 }).shortened).toBe(0);
    });

    it('a shortened block leaves comments and nullability out, and is null when three columns do not fit', () => {
      const t: DraftCatalogTable = {
        schema: 'public',
        table: 'notes',
        type: 'VIEW',
        comment: 'A comment',
        columns: [col('id', 'integer', { isPrimaryKey: true, isNullable: false, comment: 'The key' }), col('body'), col('author'), col('created'), col('updated')],
      };
      expect(shortTableBlock(t, [], 1000)).toBe(
        ['public.notes (view)', '  primary key: (id)', '  columns (names and types only):', '    id integer', '    body text', '    author text', '    created text', '    updated text'].join('\n'),
      );
      const cut = shortTableBlock(t, [], 150)!;
      expect(cut.length).toBeLessThanOrEqual(150);
      expect(cut.endsWith('    author text\n    (2 more columns not listed)')).toBe(true);
      expect(shortTableBlock(t, [], 149)).toBeNull();
    });
  });

  describe('tableNamesIn', () => {
    it('finds dotted names in a text no grammar reads, quoted or not', () => {
      const names = tableNamesIn('SELEC a.id FROM "public"."Orders" a JOIN shop.sales.[order items] x ON ((').map((n) => `${n.schema}.${n.table}`);
      expect(names).toEqual(expect.arrayContaining(['public.Orders', 'shop.sales', 'a.id']));
      expect(tableNamesIn('SELECT 1')).toEqual([]);
    });
  });

  describe('nearestTable', () => {
    const all = [...TABLES, table('customers_archive', ['id'], 'history')];

    it('finds the same table in another schema', () => {
      expect(nearestTable({ schema: 'sales', table: 'Orders' }, all)).toBe('public.orders');
    });

    it('finds the closest spelling', () => {
      expect(nearestTable({ schema: 'public', table: 'custmers' }, all)).toBe('public.customers');
    });

    it('suggests nothing for a name that is far from every table', () => {
      expect(nearestTable({ schema: 'public', table: 'invoices' }, all)).toBeUndefined();
    });
  });

  describe('changedLines', () => {
    const before = ['SELECT c.id,', '       c.name', 'FROM public.customers c'].join('\n');

    it('reports the lines of the new text that the old one lacks', () => {
      const after = [
        'SELECT c.id,',
        '       c.name,',
        '       e.name AS account_manager',
        'FROM public.customers c',
        'JOIN public.employees e ON e.id = c.account_manager_id',
      ].join('\n');
      expect(changedLines(before, after)).toEqual([{ line: 2 }, { line: 3 }, { line: 5 }]);
    });

    it('reports nothing for the same text, whatever the line ends', () => {
      expect(changedLines(before, before.replace(/\n/g, '  \r\n'))).toEqual([]);
    });

    it('reports no line for a removal alone', () => {
      expect(changedLines(before, ['SELECT c.id,', 'FROM public.customers c'].join('\n'))).toEqual([]);
    });
  });
});
