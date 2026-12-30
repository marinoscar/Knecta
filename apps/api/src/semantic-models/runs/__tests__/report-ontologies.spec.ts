import { asAdmin } from '../../../../test/helpers/people';
import { withReachableReportOntologies } from '../report-ontologies';

const READER = { id: 'u-1', roles: ['contributor'] };
const VENTAS = { id: 'o-ventas', name: 'Ventas' };
const ZONAS = { id: 'o-zonas', name: 'Zonas' };

const access = (...reached: string[]) => ({ levelsOf: jest.fn(async () => new Map(reached.map((id) => [id, 'use' as const]))) });
const run = (id: string, outOfDateOntologies: unknown) => ({ id, report: { outcome: 'completed', regeneration: { scope: 'datasets', outOfDateOntologies } } });
const shown = (runs: { report?: any }[]) => runs.map(({ report }) => [report.regeneration.outOfDateOntologies, report.regeneration.outOfDateOntologiesHidden]);

describe('the ontologies of a run report (#1386)', () => {
  it('names those the reader reaches and counts the others, with one query for all runs', async () => {
    const reads = access(VENTAS.id);
    const stored = [run('r-1', [VENTAS, ZONAS]), run('r-2', [ZONAS]), run('r-3', [VENTAS]), run('r-4', [])];
    const before = JSON.stringify(stored);
    const seen = await withReachableReportOntologies(reads, READER, stored);
    expect(shown(seen)).toEqual([[[VENTAS], 1], [[], 1], [[VENTAS], 0], [[], 0]]);
    expect(seen[0]).toMatchObject({ id: 'r-1', report: { outcome: 'completed', regeneration: { scope: 'datasets' } } });
    expect(reads.levelsOf).toHaveBeenCalledTimes(1);
    expect(reads.levelsOf).toHaveBeenCalledWith(READER, 'ontology', [VENTAS.id, ZONAS.id]);
    expect(JSON.stringify(stored)).toBe(before);
  });

  it('names all to an administrator, without a query', async () => {
    const reads = access();
    expect(shown(await withReachableReportOntologies(reads, asAdmin(), [run('r-1', [VENTAS, ZONAS])]))).toEqual([[[VENTAS, ZONAS], 0]]);
    expect(reads.levelsOf).not.toHaveBeenCalled();
  });

  it('names none without a person', async () => {
    const reads = access(VENTAS.id);
    expect(shown(await withReachableReportOntologies(reads, null, [run('r-1', [VENTAS, ZONAS])]))).toEqual([[[], 2]]);
    expect(reads.levelsOf).not.toHaveBeenCalled();
  });

  it('names none when the access cannot be read', async () => {
    const error = new Error('no database');
    const onError = jest.fn();
    const reads = { levelsOf: jest.fn(async () => Promise.reject(error)) };
    expect(shown(await withReachableReportOntologies(reads, READER, [run('r-1', [VENTAS])], onError))).toEqual([[[], 1]]);
    expect(onError).toHaveBeenCalledWith(error);
  });

  it('counts an entry it cannot tell the ontology of', async () => {
    expect(shown(await withReachableReportOntologies(access(VENTAS.id), READER, [run('r-1', [VENTAS, 'Zonas', null, { name: 'Zonas' }])]))).toEqual([[[VENTAS], 3]]);
  });

  it('leaves a run without a regeneration as it is, without a query', async () => {
    const reads = access();
    const runs = [{ id: 'r-1', report: null }, { id: 'r-2' }, { id: 'r-3', report: { outcome: 'failed' } }];
    expect(await withReachableReportOntologies(reads, READER, runs)).toEqual(runs);
    expect(reads.levelsOf).not.toHaveBeenCalled();
  });
});
