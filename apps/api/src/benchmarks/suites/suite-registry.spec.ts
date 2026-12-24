import { NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { KNECTA_FIXTURE_PACK } from '../packs/knecta-fixture/pack';
import { KNECTA_SCALE_PACK } from '../packs/knecta-scale/pack';
import { CATEGORIES } from './questions';
import { SuiteRegistry, loadPack, packFilePath, readPackFile } from './suite-registry';
import type { BenchmarkPackManifest } from './suite.types';

describe('SuiteRegistry', () => {
  const registry = new SuiteRegistry();

  it('lists the built-in suites (knecta-fixture, knecta-scale, knecta-two-sources) with their manifest data', () => {
    const suites = registry.list();
    expect(suites.map((s) => s.key)).toEqual(['knecta-fixture', 'knecta-scale', 'knecta-two-sources']);
    const fixture = suites[0];
    expect(fixture).toMatchObject({
      key: 'knecta-fixture',
      kind: 'built_in',
      version: KNECTA_FIXTURE_PACK.version,
      title: KNECTA_FIXTURE_PACK.title,
    });
    expect(fixture.description.length).toBeGreaterThan(20);
    expect(registry.has('knecta-fixture')).toBe(true);
    expect(registry.has('nope')).toBe(false);
  });

  it('loads the pack: questions, categories, reference SQL, verified queries, value phrases and DDL', () => {
    const suite = registry.load('knecta-fixture');
    expect(suite.questions.length).toBe(KNECTA_FIXTURE_PACK.counts.questions);
    expect(Object.keys(suite.categories).sort()).toEqual([...CATEGORIES].sort());
    expect(Object.values(suite.categories).reduce((a, b) => a + b, 0)).toBe(suite.questions.length);
    expect(Object.values(suite.categories).filter((n) => n > 0)).toHaveLength(KNECTA_FIXTURE_PACK.counts.categories);

    const withSql = suite.questions.filter((q) => q.referenceSql);
    expect(Object.keys(suite.referenceSql).sort()).toEqual(withSql.map((q) => q.id).sort());
    // `expect: partial` (DA4.17) keeps reference SQL for the answered part
    for (const q of suite.questions.filter((x) => x.expect && x.expect !== 'partial')) expect(suite.referenceSql[q.id]).toBeUndefined();
    for (const q of suite.questions.filter((x) => x.expect === 'partial')) expect(suite.referenceSql[q.id]).toBeDefined();
    // DA4.17: the curated business layer is read and parsed
    expect(suite.businessLayer?.ontology.concepts.length).toBeGreaterThan(0);
    expect(suite.businessLayer?.mapping.concept_mappings.length).toBeGreaterThan(0);

    expect(suite.verifiedQueries).toHaveLength(KNECTA_FIXTURE_PACK.counts.verifiedQueries);
    expect(suite.valuePhrases).toHaveLength(KNECTA_FIXTURE_PACK.counts.valuePhrases);
    expect(suite.valuePhrases.length).toBeGreaterThanOrEqual(12);
    expect(suite.schemaSql).toContain(`CREATE SCHEMA ${KNECTA_FIXTURE_PACK.schemaName};`);
  });

  it('caches a loaded suite', () => {
    expect(registry.load('knecta-fixture')).toBe(registry.load('knecta-fixture'));
  });

  it('answers 404 for an unknown suite', () => {
    expect(() => registry.load('no-such-suite')).toThrow(NotFoundException);
    expect(() => registry.getManifest('no-such-suite')).toThrow(NotFoundException);
  });

  it.each(['knecta-fixture', 'knecta-scale', 'knecta-two-sources'])('manifest counts of %s match the pack content', (key) => {
    const suite = registry.load(key);
    const m = suite.manifest;
    const data = m.buildData();
    const model = m.buildSemanticModel().semantic_model[0];
    expect({
      tables: m.tableOrder.length,
      rows: m.tableOrder.reduce((n, t) => n + data[t].rows.length, 0),
      datasets: model.datasets.length,
      relationships: model.relationships?.length ?? 0,
      metrics: model.metrics?.length ?? 0,
    }).toEqual({
      tables: m.counts.tables,
      rows: m.counts.rows,
      datasets: m.counts.datasets,
      relationships: m.counts.relationships,
      metrics: m.counts.metrics,
    });
  });

  it('loads the generated scale pack from memory, with its counts', () => {
    const scale = registry.load('knecta-scale');
    expect(scale.manifest.buildFiles).toBeDefined();
    expect(scale.questions.length).toBe(KNECTA_SCALE_PACK.counts.questions);
    expect(scale.verifiedQueries).toHaveLength(KNECTA_SCALE_PACK.counts.verifiedQueries);
    expect(scale.valuePhrases).toHaveLength(KNECTA_SCALE_PACK.counts.valuePhrases);
    expect(scale.schemaSql).toContain(`CREATE SCHEMA ${KNECTA_SCALE_PACK.schemaName};`);
    expect(readPackFile(KNECTA_SCALE_PACK, 'schemaDump').text).toBe(scale.schemaDump);
    // Generated: nothing is read from the pack directory
    expect(fs.existsSync(packFilePath(KNECTA_SCALE_PACK, 'questions'))).toBe(false);
  });

  it('reads pack files relative to the pack directory', () => {
    expect(packFilePath(KNECTA_FIXTURE_PACK, 'questions')).toBe(path.join(KNECTA_FIXTURE_PACK.dir, 'questions.yaml'));
    for (const file of Object.keys(KNECTA_FIXTURE_PACK.files) as Array<keyof BenchmarkPackManifest['files']>) {
      expect(fs.existsSync(packFilePath(KNECTA_FIXTURE_PACK, file))).toBe(true);
    }
  });

  describe('with a broken pack', () => {
    let dir: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-pack-'));
      for (const f of [...Object.values(KNECTA_FIXTURE_PACK.files), ...Object.values(KNECTA_FIXTURE_PACK.businessLayer!)]) {
        fs.copyFileSync(path.join(KNECTA_FIXTURE_PACK.dir, f), path.join(dir, f));
      }
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const manifest = (): BenchmarkPackManifest => ({ ...KNECTA_FIXTURE_PACK, key: 'broken', dir });

    it('names the missing file', () => {
      fs.rmSync(path.join(dir, 'value-phrases.yaml'));
      expect(() => loadPack(manifest())).toThrow(/cannot read .*value-phrases\.yaml/);
    });

    it('names a missing business layer file (DA4.17)', () => {
      fs.rmSync(path.join(dir, 'business-mapping.yaml'));
      expect(() => loadPack(manifest())).toThrow(/cannot read .*business-mapping\.yaml/);
    });

    it('rejects questions that fail the question schema', () => {
      fs.writeFileSync(path.join(dir, 'questions.yaml'), 'questions:\n  - id: Bad-Id\n    question: x\n    category: nope\n');
      expect(() => loadPack(manifest())).toThrow(/Invalid questions file/);
    });

    it('can be registered in place of the built-in packs', () => {
      const custom = new SuiteRegistry([manifest()]);
      expect(custom.list().map((s) => s.key)).toEqual(['broken']);
      expect(custom.load('broken').questions.length).toBe(KNECTA_FIXTURE_PACK.counts.questions);
    });
  });
});
