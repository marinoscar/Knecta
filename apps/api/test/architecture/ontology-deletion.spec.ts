import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Epic #744: only a person with ontologies:delete starts or continues the
 * deletion of an ontology, through the ontology routes (a benchmark suite
 * removes its own). No MCP tool and no Data Agent code reaches one, and the
 * file that removes the rows of the business layer and the verified queries
 * can do nothing but delete them.
 */
const SRC = join(__dirname, '..', '..', 'src');

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });

const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const DIR = 'ontologies/deletion/';
const matching = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path).sort();

describe('deletion of an ontology (architecture)', () => {
  it('the rows file only counts, reads ids and deletes', () => {
    const { text } = files.find((f) => f.path === `${DIR}deletion-rows.ts`)!;
    expect(text).toMatch(/\.deleteMany\(/);
    expect(text).not.toMatch(/\.(create|createMany|update|updateMany|upsert)\(/);
    expect(text).not.toMatch(/\$(queryRaw|executeRaw)/);
  });

  it('only the deletion itself uses the rows file and the store, and only the ontologies service the deletion', () => {
    expect(matching(/\/deletion-rows['"]/)).toEqual([`${DIR}ontology-deletion.service.ts`]);
    expect(matching(/\/ontology-deletion\.store['"]/)).toEqual([`${DIR}ontology-deletion.service.ts`, 'ontologies/ontologies.module.ts']);
    expect(matching(/\/ontology-deletion\.service['"]/)).toEqual(['ontologies/ontologies.module.ts', 'ontologies/ontologies.service.ts']);
  });

  it('no MCP tool and no Data Agent code reaches a deletion', () => {
    const reaches = /ontologies\/deletion\/|continueDeletion|deleteAndWait|ontologyDeletion\b|\bontologies(Service)?\.delete\(/;
    // They write rows of an ontology, so they take the check that keeps every writer away from one being deleted (#1053, #1055, #1057)
    const writers = ['answer-usage.store.ts', 'usage-rebuild.service.ts', 'answer-suggestions.service.ts'].map((file) => `data-agent/usage/${file}`);
    const guard = "'../../ontologies/deletion/deletion-guard'";
    const textOf = (f: { path: string; text: string }) => (writers.includes(f.path) ? f.text.replace(guard, '') : f.text);
    const offending = files.filter((f) => /^(mcp|oauth|data-agent)\//.test(f.path) && reaches.test(textOf(f))).map((f) => f.path);
    expect(offending).toEqual([]);
  });

  it('only the removal of a benchmark suite or of the sample data waits for a deletion', () => {
    expect(matching(/\.deleteAndWait\(/)).toEqual(['benchmarks/suites/suite-install.service.ts', 'ontologies/ontologies.service.ts', 'sample-data/sample-data.service.ts']);
  });

  it('an ontology row is deleted in one place, the end of a deletion', () => {
    expect(matching(/\bontology\.(delete|deleteMany)\(/)).toEqual([`${DIR}ontology-deletion.store.ts`]);
  });
});
