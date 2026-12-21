import {
  damerauLevenshtein,
  extractUnknownName,
  formatNameSuggestions,
  nameSimilarity,
  suggestNames,
  suggestRepairNames,
  yamlFieldNames,
} from '../name-suggestions';
import { buildExecutorRepairPrompt } from '../../prompts/executor.prompt';

/** DA3.5 (#172): closest real names for the repair call. */

describe('suggestNames', () => {
  it('suggests customer_name for cust_name', () => {
    expect(suggestNames('cust_name', ['order_id', 'customer_name', 'amount'])).toEqual(['customer_name']);
  });

  it('returns nothing when no candidate reaches a similarity of 0.6', () => {
    expect(suggestNames('shipping_cost', ['order_id', 'customer_name', 'state'])).toEqual([]);
    expect(nameSimilarity('xyz', 'order_id')).toBeLessThan(0.6);
  });

  it('ignores case, underscores and spaces when comparing', () => {
    expect(nameSimilarity('Customer Name', 'customer_name')).toBe(1);
    expect(suggestNames('ORDERDATE', ['order_date'])).toEqual(['order_date']);
  });

  it('counts an adjacent transposition as one edit', () => {
    expect(damerauLevenshtein('amuont', 'amount')).toBe(1);
    expect(suggestNames('amuont', ['amount', 'account'])[0]).toBe('amount');
  });

  it('breaks similarity ties by token overlap', () => {
    // Both are one edit from "custnm" once normalised; "cust_nmx" shares the "cust" token, "custnm_x" none.
    expect(nameSimilarity('cust_nm', 'custnm_x')).toBe(nameSimilarity('cust_nm', 'cust_nmx'));
    expect(suggestNames('cust_nm', ['custnm_x', 'cust_nmx'])).toEqual(['cust_nmx', 'custnm_x']);
  });

  it('keeps input order for full ties (stable) and de-duplicates case-insensitively', () => {
    expect(suggestNames('amount', ['amount_a', 'amount_b', 'AMOUNT_A'])).toEqual(['amount_a', 'amount_b']);
    expect(suggestNames('amount', ['amount_b', 'amount_a'])).toEqual(['amount_b', 'amount_a']);
  });

  it('returns at most `max` names, best first', () => {
    const out = suggestNames('total', ['totals', 'total_a', 'totl', 'tota', 'subtotal'], 2);
    expect(out).toHaveLength(2);
    expect(suggestNames('total', ['totals', 'total_a', 'totl'], 3)).toEqual(['total_a', 'totals', 'totl']);
  });
});

describe('extractUnknownName (per dialect)', () => {
  const cases: Array<[string, string, string, 'column' | 'table']> = [
    ['postgresql', 'column "cust_name" does not exist', 'cust_name', 'column'],
    ['postgresql', 'column o.cust_name does not exist', 'cust_name', 'column'],
    ['postgresql', 'relation "shop.ordrs" does not exist', 'shop.ordrs', 'table'],
    ['snowflake', "SQL compilation error: error line 1 at position 7\ninvalid identifier 'O.CUST_NAME'", 'CUST_NAME', 'column'],
    ['snowflake', "SQL compilation error:\nObject 'DB.SHOP.ORDRS' does not exist or not authorized.", 'DB.SHOP.ORDRS', 'table'],
    ['mysql', "Unknown column 'o.cust_name' in 'field list'", 'cust_name', 'column'],
    ['mysql', "Table 'shop.ordrs' doesn't exist", 'shop.ordrs', 'table'],
    ['sqlserver', "Invalid column name 'cust_name'.", 'cust_name', 'column'],
    ['sqlserver', "Invalid object name 'dbo.ordrs'.", 'dbo.ordrs', 'table'],
    [
      'databricks',
      '[UNRESOLVED_COLUMN.WITH_SUGGESTION] A column, variable, or function parameter with name `cust_name` cannot be resolved.',
      'cust_name',
      'column',
    ],
    ['databricks', "cannot resolve 'o.cust_name' given input columns: [o.customer_name]", 'cust_name', 'column'],
    ['databricks', '[TABLE_OR_VIEW_NOT_FOUND] The table or view `shop`.`ordrs` cannot be found.', 'shop.ordrs', 'table'],
    ['databricks', 'Table or view not found: shop.ordrs; line 1 pos 14', 'shop.ordrs', 'table'],
    ['s3', 'Binder Error: Referenced column "cust_name" not found in FROM clause!', 'cust_name', 'column'],
    ['azure_blob', 'Binder Error: Table "o" does not have a column named "cust_name"', 'cust_name', 'column'],
    ['s3', 'Catalog Error: Table with name ordrs does not exist!', 'ordrs', 'table'],
  ];

  it.each(cases)('%s: %s', (dialect, error, name, kind) => {
    expect(extractUnknownName(error, dialect)).toEqual({ name, kind });
  });

  it('matches another dialect pattern when the database type is unknown', () => {
    expect(extractUnknownName("Invalid column name 'cust_name'.", null)).toEqual({ name: 'cust_name', kind: 'column' });
  });

  it('returns null for an unrecognised error', () => {
    expect(extractUnknownName('syntax error at or near "GROUP"', 'postgresql')).toBeNull();
    expect(extractUnknownName('division by zero', 'snowflake')).toBeNull();
    expect(extractUnknownName('', 'mysql')).toBeNull();
  });
});

const DATASETS = [
  {
    name: 'orders',
    source: 'shop.orders',
    yaml: 'name: orders\nfields:\n  - name: order_id\n  - name: customer_id\n  - name: amount\n',
  },
  {
    name: 'customers',
    source: 'shop.customers',
    yaml: '# Trimmed to fit the prompt\nname: customers\nfields:\n  - name: customer_id\n  - name: customer_name\n  - name: amount_due\n',
  },
];

describe('suggestRepairNames', () => {
  it('reads field names from dataset YAML (trimmed YAML too)', () => {
    expect(yamlFieldNames(DATASETS[1].yaml)).toEqual(['customer_id', 'customer_name', 'amount_due']);
    expect(yamlFieldNames('not: [valid')).toEqual([]);
  });

  it("prefers the columns of the query's datasets", () => {
    const s = suggestRepairNames({
      error: 'column "amout" does not exist',
      databaseType: 'postgresql',
      datasets: DATASETS,
      datasetsUsed: ['orders'],
    });
    expect(s).toEqual({ unknown: 'amout', kind: 'column', suggestions: ['amount'] });
  });

  it("falls back to the whole pack when the query's datasets have no close name", () => {
    const s = suggestRepairNames({
      error: 'column "cust_name" does not exist',
      databaseType: 'postgresql',
      datasets: DATASETS,
      datasetsUsed: ['shop.orders'],
    });
    expect(s?.suggestions).toEqual(['customer_name']);
  });

  it('suggests tables (sources) and dataset names for an unknown table', () => {
    const s = suggestRepairNames({
      error: 'relation "shop.ordrs" does not exist',
      databaseType: 'postgresql',
      datasets: DATASETS,
    });
    expect(s).toEqual({ unknown: 'shop.ordrs', kind: 'table', suggestions: ['shop.orders', 'orders'] });
  });

  it('returns an empty list when no name is similar, and null for other errors', () => {
    expect(
      suggestRepairNames({ error: 'column "zzz_qqq" does not exist', databaseType: 'postgresql', datasets: DATASETS }),
    ).toEqual({ unknown: 'zzz_qqq', kind: 'column', suggestions: [] });
    expect(suggestRepairNames({ error: 'syntax error', databaseType: 'postgresql', datasets: DATASETS })).toBeNull();
  });
});

describe('repair prompt section', () => {
  it('lists the closest names', () => {
    expect(formatNameSuggestions({ unknown: 'cust_name', kind: 'column', suggestions: ['customer_name', 'customer_id'] })).toBe(
      'Unknown name: cust_name. Closest names in the ontology: customer_name, customer_id.',
    );
  });

  it('says no similar name exists and not to substitute an unrelated column', () => {
    const text = formatNameSuggestions({ unknown: 'zzz', kind: 'column', suggestions: [] });
    expect(text).toContain('Unknown name: zzz. No similar name exists in the ontology.');
    expect(text).toContain('Do not substitute an unrelated column');
  });

  it('leaves the executor repair prompt unchanged without a section', () => {
    const a = buildExecutorRepairPrompt('Step', 'SELECT 1', 'syntax error', 'postgresql', 'schemas');
    const b = buildExecutorRepairPrompt('Step', 'SELECT 1', 'syntax error', 'postgresql', 'schemas', undefined);
    expect(b).toBe(a);
    expect(a).not.toContain('Unknown name');
  });
});
