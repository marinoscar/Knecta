import * as yaml from 'js-yaml';
import { estimateTokens, trimDatasetYaml, trimToBudget } from './trim';

function datasetYaml(name: string, fieldCount: number, extra: Record<string, unknown> = {}): string {
  const fields = Array.from({ length: fieldCount }, (_, i) => ({
    name: `${name}_col_${i}`,
    expression: { dialects: [{ dialect: 'ANSI_SQL', expression: `${name}_col_${i}` }] },
    description: `Column ${i} of ${name}, with a description long enough to cost tokens.`,
  }));
  return yaml.dump({ name, source: `s.${name}`, primary_key: [`${name}_col_0`], fields, ...extra });
}

const fieldNames = (text: string): string[] =>
  ((yaml.load(text) as any).fields as any[]).map((f) => f.name);

describe('trimDatasetYaml', () => {
  it('keeps matched fields, the primary key, unique keys and time fields', () => {
    const doc = yaml.load(datasetYaml('orders', 10)) as any;
    doc.unique_keys = [['orders_col_5']];
    doc.fields[7].dimension = { is_time: true };
    const trimmed = trimDatasetYaml(yaml.dump(doc), ['orders_col_3', 'ORDERS_COL_9'])!;

    expect(trimmed.startsWith('# Trimmed to fit the prompt: 5 of 10 fields shown')).toBe(true);
    expect(fieldNames(trimmed)).toEqual(['orders_col_0', 'orders_col_3', 'orders_col_5', 'orders_col_7', 'orders_col_9']);
    expect((yaml.load(trimmed) as any).source).toBe('s.orders');
  });

  it('returns null when nothing would be removed or the YAML is unusable', () => {
    expect(trimDatasetYaml(datasetYaml('t', 1), [])).toBeNull();
    expect(trimDatasetYaml('not: [valid', [])).toBeNull();
    expect(trimDatasetYaml('name: x', [])).toBeNull();
  });
});

describe('trimToBudget', () => {
  const big = (name: string, score: number, role: 'candidate' | 'bridge' = 'candidate', keepFields: string[] = []) => ({
    name,
    yaml: datasetYaml(name, 40),
    score,
    role,
    keepFields,
  });

  it('does nothing under the budget', () => {
    const ds = [big('a', 1), big('b', 0.5)];
    const { yamlByName, trimming } = trimToBudget(ds, 1_000_000);
    expect(yamlByName.size).toBe(0);
    expect(trimming).toEqual({
      applied: false,
      budgetTokens: 1_000_000,
      estimatedTokensBefore: estimateTokens(ds[0].yaml) + estimateTokens(ds[1].yaml),
      estimatedTokensAfter: estimateTokens(ds[0].yaml) + estimateTokens(ds[1].yaml),
      trimmedDatasets: [],
    });
  });

  it('trims the lowest-scored datasets first (bridges before candidates on a tie) until it fits', () => {
    const ds = [big('top', 0.9), big('mid', 0.5), big('bridge', 0, 'bridge'), big('low', 0)];
    const one = estimateTokens(ds[0].yaml);
    // room for two full datasets and two trimmed ones
    const { yamlByName, trimming } = trimToBudget(ds, Math.floor(one * 2.5));

    expect(trimming.applied).toBe(true);
    expect(trimming.trimmedDatasets.slice(0, 2)).toEqual(['bridge', 'low']);
    expect(trimming.trimmedDatasets).not.toContain('top');
    expect(trimming.estimatedTokensAfter).toBeLessThanOrEqual(trimming.budgetTokens);
    expect(trimming.estimatedTokensAfter).toBeLessThan(trimming.estimatedTokensBefore);
    expect(fieldNames(yamlByName.get('low')!)).toEqual(['low_col_0']);
  });

  it('keeps matched fields and join columns of a trimmed dataset', () => {
    const ds = [big('orders', 0.1, 'candidate', ['orders_col_12', 'orders_col_30'])];
    const { yamlByName } = trimToBudget(ds, 10);
    expect(fieldNames(yamlByName.get('orders')!)).toEqual(['orders_col_0', 'orders_col_12', 'orders_col_30']);
  });

  it('records the result honestly when trimming every dataset is still not enough', () => {
    const { trimming } = trimToBudget([big('a', 1), big('b', 1)], 1);
    expect(trimming.applied).toBe(true);
    expect(trimming.trimmedDatasets.sort()).toEqual(['a', 'b']);
    expect(trimming.estimatedTokensAfter).toBeGreaterThan(1);
  });
});

describe('trimDatasetYaml: fields kept by source column (OD.16, #584)', () => {
  // Join columns reach the trimmer as source columns; a remapped field has another name
  const field = (name: string, expression = name) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression }] } });
  const text = yaml.dump({
    name: 'customers',
    fields: [field('region_code', 'sales_region'), field('note'), field('net', 'a + b')],
  });
  const names = (trimmed: string) => (yaml.load(trimmed) as any).fields.map((f: any) => f.name);

  it('keeps a remapped field asked for by its column, in any letter case, or by its name', () => {
    expect(names(trimDatasetYaml(text, ['SALES_REGION'])!)).toEqual(['region_code']);
    expect(names(trimDatasetYaml(text, ['region_code'])!)).toEqual(['region_code']);
  });

  it('does not keep a computed field by a column it merely uses', () => {
    expect(names(trimDatasetYaml(text, ['a', 'note'])!)).toEqual(['note']);
  });
});
