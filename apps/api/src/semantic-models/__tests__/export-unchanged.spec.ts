/**
 * #639: single-source models export as before, byte for byte, and keep their
 * model hash (so no ontology built from them turns "out of date"). The files in
 * `fixtures/export-0.1.1` were written by the code of the commit before #639;
 * they are never regenerated from the current code to make this pass.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import { hashSemanticModel } from '../utils/semantic-model-hash';
import { singleSourceModels } from './fixtures/single-source-models';
import { exportBody } from './fixtures/export-model';

const dir = join(__dirname, 'fixtures/export-0.1.1');
const expected = (file: string) => readFileSync(join(dir, file), 'utf8');
const models = singleSourceModels();
const hashes = JSON.parse(expected('model-hashes.json'));

describe('single-source models after #639', () => {
  it('covers every stored expectation', () => {
    expect(Object.keys(models).sort()).toEqual(Object.keys(hashes).sort());
    expect(Object.keys(models).length).toBeGreaterThanOrEqual(5);
  });

  describe.each(Object.keys(models))('%s', (name) => {
    it.each(['yaml', 'json'] as const)('exports the same 0.1.1 %s, byte for byte', async (format) => {
      expect(await exportBody(models[name], format)).toBe(expected(`${name}.${format}`));
    });

    it('keeps its model hash', () => {
      expect(hashSemanticModel(models[name])).toBe(hashes[name]);
    });
  });

  it.each(Object.keys(models))('the 0.3 export of %s differs from before only in the dataset sources', async (name) => {
    const before = JSON.parse(expected(`${name}.0.3.json`));
    const after = JSON.parse(await exportBody(models[name], 'json', '0.3'));
    const rest = (doc: any) => ({ ...doc, datasets: doc.datasets.map(({ source: _, ...d }: any) => d) });
    expect(rest(after)).toEqual(rest(before));
  });

  it('the 0.3 export names each table by identifier list', async () => {
    const doc: any = load(await exportBody(models['odd-sources'], 'yaml', '0.3'));
    expect(Object.fromEntries(doc.datasets.map((d: any) => [d.name, d.source]))).toEqual({
      two: { kind: 'table', identifier: ['db', 'public', 'orders'] },
      // A source that names no table stays the text it is
      one: 'orders',
      quoted: { kind: 'table', identifier: ['My DB', 'Sales', 'Order Lines'] },
      brackets: { kind: 'table', identifier: ['db', 'dbo', 't'] },
      query: 'SELECT a.b FROM x.y.z',
      // Stored before names were quoted: read by the database of the source
      dotted: { kind: 'table', identifier: ['db', 'public', 'order.items'] },
      spaces: { kind: 'table', identifier: ['db', 'public', 'Order Lines'] },
    });
  });
});
