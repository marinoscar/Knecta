/**
 * Ossie 0.3 conformance check (SMQ.17, #325). Runs in CI with the API unit
 * tests (`npm test` in the `api` job of `.github/workflows/ci.yml`).
 *
 * - The vendored 0.3 schema is the pinned file (SHA-256).
 * - The official 0.3 examples of the same commit validate against it.
 * - The built-in suites' gold models (knecta-fixture, knecta-scale) and a
 *   replayed generated model export to 0.3 and validate against it.
 * - A deliberately broken document fails it, so a schema error fails the job.
 *
 * Updating the pin is a deliberate PR: see `../schema/README.md`.
 */
import { createHash } from 'crypto';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import { buildOsiModel } from '../../../../benchmarks/packs/knecta-fixture/osi-model';
import { scalePack } from '../../../../benchmarks/packs/knecta-scale/pack';
import {
  OSSIE_03_SCHEMA_PATH,
  OSSIE_03_SCHEMA_SOURCE,
  OSSIE_03_SPEC_VERSION,
  exportToOssie03,
  validateOssie03Document,
} from '../ossie-03';
import { replayGeneratedModel } from './helpers/replay-generation';

const EXAMPLES_DIR = join(__dirname, 'fixtures', 'ossie-0.3');

/** SHA-256 of each vendored official example at the pinned commit (see `../schema/README.md`). */
const EXAMPLE_SHA256: Record<string, string> = {
  'dataset_sources.yaml': '46863638ecf3d8177558f70b61c9d51793db1a1b3259f540ea53fbd1cfce3a0d',
  'flights.semantic_model.yaml': '5f50e53809f1ecd3983ae43a38ecdf85a9a8f7703cdcf2794e57dd121b153d45',
  'minimal.json': '12e298bff7e11297c033941262a5c407c86103e0559e7a086672ba1f9e16a3e6',
  'minimal.yaml': '97faa1c7e96ddd320b8441a0cbf7814228d75cefbc98ce0564bc4b1a6bc68617',
  'people.semantic_model.yaml': 'c95288185ded0cbbd3f680da429c6b0310403289e9e26d744704dc04529cf55f',
  'renamed_fields.yaml': '4ca24988af8bd7a0b7a6e1eaa6140eff7a32a74ce981118a460816606394809c',
  'sap_business_partner.semantic_model.yaml': 'f745165b68d1870c272bdd72909f7711c243f1866641b42167267555fd0ebe65',
  'tpcds_semantic_model.yaml': '3a07eb62533e66853f39f299025ab2c7f8d0fb4352fcb816098ab6c1a94e82d0',
};

const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

function expectConforms(stored: unknown) {
  const { document } = exportToOssie03(stored);
  const result = validateOssie03Document(document);
  // The problems are in the message, so a CI failure says what broke.
  expect(result.problems).toEqual([]);
  expect(result.valid).toBe(true);
  expect(document.version).toBe(OSSIE_03_SPEC_VERSION);
  return document;
}

describe('Ossie 0.3 conformance (SMQ.17)', () => {
  it('the vendored schema is the pinned file', () => {
    expect(sha256(OSSIE_03_SCHEMA_PATH)).toBe(OSSIE_03_SCHEMA_SOURCE.sha256);
    const schema = JSON.parse(readFileSync(OSSIE_03_SCHEMA_PATH, 'utf8'));
    expect(schema.properties.version.const).toBe(OSSIE_03_SPEC_VERSION);
    expect(OSSIE_03_SCHEMA_SOURCE.url).toContain(OSSIE_03_SCHEMA_SOURCE.commit);
  });

  it('the README records the commit and checksum of the pin', () => {
    const readme = readFileSync(join(__dirname, '..', 'schema', 'README.md'), 'utf8');
    expect(readme).toContain(OSSIE_03_SCHEMA_SOURCE.commit);
    expect(readme).toContain(OSSIE_03_SCHEMA_SOURCE.sha256);
  });

  describe('official 0.3 examples of the pinned commit', () => {
    const files = readdirSync(EXAMPLES_DIR).sort();

    it('are the vendored files, unchanged', () => {
      expect(files).toEqual(Object.keys(EXAMPLE_SHA256).sort());
      for (const f of files) expect([f, sha256(join(EXAMPLES_DIR, f))]).toEqual([f, EXAMPLE_SHA256[f]]);
    });

    it.each(files)('%s validates', (file) => {
      const doc = load(readFileSync(join(EXAMPLES_DIR, file), 'utf8'));
      const result = validateOssie03Document(doc);
      expect(result.problems).toEqual([]);
      expect(result.valid).toBe(true);
    });
  });

  it('the knecta-fixture gold model exports to 0.3 and passes the pinned schema', () => {
    const doc = expectConforms(buildOsiModel());
    expect(doc).not.toHaveProperty('semantic_model');
    expect(doc.name).toBe('knecta_benchmark_retail');
  });

  it('the knecta-scale gold model exports to 0.3 and passes the pinned schema', () => {
    expectConforms(scalePack().model);
  });

  it('the replayed generated model exports to 0.3 and passes the pinned schema', async () => {
    const stored = await replayGeneratedModel();
    const doc = expectConforms(stored);
    const orders = (doc.datasets as any[]).find((d) => d.name === 'orders');
    expect(orders.fields.find((f: any) => f.name === 'id').datatype).toBe('Integer');
  });

  it('a deliberately broken document fails the pinned schema', () => {
    const { document } = exportToOssie03(buildOsiModel());
    const broken = JSON.parse(JSON.stringify(document));
    broken.datasets[0].fields[0].datatype = 'Money';
    broken.datasets[0].colour = 'red';
    broken.relationships[0].cardinality = 'ManyToMany';
    const result = validateOssie03Document(broken);
    expect(result.valid).toBe(false);
    expect(result.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ pointer: '/datasets/0/fields/0/datatype' }),
        { pointer: '/datasets/0/colour', message: 'unknown property "colour" (not in the Ossie 0.3.0.dev0 schema)' },
        expect.objectContaining({ pointer: '/relationships/0/cardinality' }),
      ]),
    );
  });

  it('the stored 0.1.1 shape itself fails the 0.3 schema (the wrapper is rejected)', () => {
    const result = validateOssie03Document({ version: '0.1.1', ...buildOsiModel() });
    expect(result.valid).toBe(false);
    expect(result.problems.map((p) => p.pointer)).toEqual(expect.arrayContaining(['/semantic_model', '/version']));
  });
});
