import { createRegenerationRunSchema } from '../../dto/create-regeneration-run.dto';
import { MAX_RUN_TABLES } from '../../sources/run-selection';

const parse = (body: unknown) => createRegenerationRunSchema.safeParse(body);
const pathsOf = (body: unknown) => {
  const out = parse(body);
  return out.success ? [] : out.error.issues.map((i) => i.path.join('.'));
};
const names = (n: number) => Array.from({ length: n }, (_, i) => `d${i}`);

describe('the run scope context_change (SCE.7, #1341)', () => {
  it('takes dataset names and proposes metrics unless told not to', () => {
    expect(parse({ scope: 'context_change', datasets: ['orders'] })).toMatchObject({ success: true, data: { includeMetrics: true } });
    expect(parse({ scope: 'context_change', datasets: ['orders'], includeMetrics: false })).toMatchObject({ success: true, data: { includeMetrics: false } });
  });

  it('leaves metrics off by default for the other scopes', () => {
    expect(parse({ scope: 'datasets', datasets: ['orders'] })).toMatchObject({ success: true, data: { includeMetrics: false } });
    expect(parse({ scope: 'failed_tables' })).toMatchObject({ success: true, data: { includeMetrics: false } });
  });

  it('refuses it without dataset names, or with tables', () => {
    expect(pathsOf({ scope: 'context_change' })).toEqual(['datasets']);
    expect(pathsOf({ scope: 'context_change', datasets: [] })).toEqual(['datasets']);
    expect(pathsOf({ scope: 'context_change', datasets: ['orders'], tables: ['public.orders'] })).toEqual(['tables']);
  });

  it(`takes ${MAX_RUN_TABLES} dataset names and not one more`, () => {
    expect(MAX_RUN_TABLES).toBe(2000);
    expect(parse({ scope: 'context_change', datasets: names(MAX_RUN_TABLES) }).success).toBe(true);
    expect(parse({ scope: 'datasets', datasets: names(MAX_RUN_TABLES) }).success).toBe(true);
    expect(pathsOf({ scope: 'context_change', datasets: names(MAX_RUN_TABLES + 1) })).toContain('datasets');
  });
});
