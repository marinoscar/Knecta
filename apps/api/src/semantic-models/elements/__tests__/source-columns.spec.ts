/** OD.16 (#584): the source column behind a field name. */
import type { OSIDataset } from '../../agent/osi/types';
import { referencesTo } from '../element-document';
import { metricCheckContext } from '../metric-recheck';
import { proposalFromFragment } from '../relationship-recheck';
import { plainColumn, sourceColumnOf, sourceColumnsOf, withSourceColumns } from '../source-columns';

const field = (name: string, expression?: string, dialect = 'ANSI_SQL') =>
  ({ name, ...(expression === undefined ? {} : { expression: { dialects: [{ dialect, expression }] } }) }) as any;

const dataset = (fields: any[], extra: Record<string, unknown> = {}) =>
  ({ name: 'regions', source: 'db.public.regions', fields, ...extra }) as unknown as OSIDataset;

describe('plainColumn', () => {
  it.each([
    ['sales_region', 'sales_region'],
    ['  sales_region  ', 'sales_region'],
    ['"Sales Region"', 'Sales Region'],
    ['"a ""b"""', 'a "b"'],
    ['`Sales Region`', 'Sales Region'],
    ['[Sales Region]', 'Sales Region'],
  ])('reads %s as the column %s', (expression, column) => {
    expect(plainColumn(expression, 'f')).toBe(column);
  });

  it('takes the field name when there is no expression, or it is the name itself (also one that needs quotes)', () => {
    expect(plainColumn('', 'f')).toBe('f');
    expect(plainColumn(undefined, 'f')).toBe('f');
    expect(plainColumn('Region Label', 'Region Label')).toBe('Region Label');
  });

  it.each(['amount * 0.9', 'UPPER(region)', 'orders.amount', "'x'", 'a || b'])('says %s computes something', (expression) => {
    expect(plainColumn(expression, 'f')).toBeNull();
  });
});

describe('sourceColumnOf', () => {
  it('reads the ANSI SQL expression, else the first dialect', () => {
    const both = {
      name: 'f',
      expression: {
        dialects: [
          { dialect: 'SNOWFLAKE', expression: '"SNOW"' },
          { dialect: 'ANSI_SQL', expression: 'ansi' },
        ],
      },
    };
    expect(sourceColumnOf(both)).toBe('ansi');
    expect(sourceColumnOf(field('f', '"SNOW"', 'SNOWFLAKE'))).toBe('SNOW');
    expect(sourceColumnOf({ name: 'f' })).toBe('f');
  });

  it('is null for a computed field and for something that is no field', () => {
    expect(sourceColumnOf(field('net', 'amount * 0.9'))).toBeNull();
    expect(sourceColumnOf(null)).toBeNull();
    expect(sourceColumnOf({})).toBeNull();
  });
});

describe('sourceColumnsOf', () => {
  const ds = dataset([field('region_code', 'sales_region'), field('plain', 'plain'), field('net', 'a + b'), field('Cased', 'cased')]);

  it('gives the column of a renamed field, matching the name without letter case', () => {
    expect(sourceColumnsOf(ds, ['region_code', 'REGION_CODE'])).toEqual(['sales_region', 'sales_region']);
  });

  it('leaves a name of no field, a computed field, and a case-only difference as written', () => {
    expect(sourceColumnsOf(ds, ['unknown', 'net', 'plain', 'Cased'])).toEqual(['unknown', 'net', 'plain', 'Cased']);
  });

  it('leaves the names when there is no dataset or no fields', () => {
    expect(sourceColumnsOf(undefined, ['a'])).toEqual(['a']);
    expect(sourceColumnsOf({ fields: undefined as any }, ['a'])).toEqual(['a']);
  });
});

describe('withSourceColumns', () => {
  it('returns the very same object when every field is named like its column', () => {
    const same = dataset([field('id', 'id'), field('name'), field('net', 'a * 2')], { primary_key: ['id'], unique_keys: [['name']] });
    expect(withSourceColumns(same)).toBe(same);
  });

  it('names fields, the primary key and unique keys by their columns, without changing the input', () => {
    const input = dataset([field('region_key', 'region_id'), field('region_code', '"Sales Region"'), field('n')], {
      primary_key: ['region_key'],
      unique_keys: [['region_code'], ['region_key', 'n']],
    });
    const before = JSON.stringify(input);

    const out = withSourceColumns(input);

    expect(out.fields!.map((f) => f.name)).toEqual(['region_id', 'Sales Region', 'n']);
    expect(out.primary_key).toEqual(['region_id']);
    expect(out.unique_keys).toEqual([['Sales Region'], ['region_id', 'n']]);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe('readers of a document that turn names into SQL or look for them in formulas (OD.16)', () => {
  const doc = () => ({
    semantic_model: [
      {
        name: 'm',
        datasets: [
          { name: 'orders', source: 'db.public.orders', fields: [field('region_id', 'region_ref'), field('amount', 'amount_total')] },
          { name: 'regions', source: 'db.public.regions', primary_key: ['region_key'], fields: [field('region_key', 'region_id')] },
        ],
        relationships: [{ name: 'r', from: 'orders', to: 'regions', from_columns: ['region_id'], to_columns: ['region_key'] }],
        metrics: [{ name: 'total', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(orders.amount_total)' }] } }],
      },
    ],
  });

  it('the metric check sees fields, keys and join columns under their columns', () => {
    const context = metricCheckContext(doc());

    expect(context.datasets.map((d) => d.fields!.map((f) => f.name))).toEqual([['region_ref', 'amount_total'], ['region_id']]);
    expect(context.datasets[1].primary_key).toEqual(['region_id']);
    expect(context.relationships).toEqual([expect.objectContaining({ from_columns: ['region_ref'], to_columns: ['region_id'] })]);
  });

  it('the relationship proof runs on the columns', () => {
    const d = doc().semantic_model[0];

    const proposal = proposalFromFragment('r', 'generated', d.relationships[0], d.datasets as unknown as OSIDataset[]);

    expect(proposal).toMatchObject({ fromColumns: ['region_ref'], toColumns: ['region_id'] });
  });

  it('a formula that names the column still refers to the field', () => {
    expect(referencesTo(doc(), 'field', 'orders.amount')).toEqual(['total']);
  });
});
