import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { judge, pinnedCommit, validatorArgs } from './ossie-conformance.mjs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const REPORT = 'Validation PASSED: a\n  Fields: 66, sql 66, nonportable_dialects only 0\n  Metrics: 7, sql 7, nonportable_dialects only 0\n';
const model = { fileName: 'a.semantic_model.yaml', code: 0, output: REPORT, gold: true };

test('schemas, examples and validator are pinned to one commit', () => {
  const commit = pinnedCommit(read('apps/api/src/semantic-models/agent/osi/ossie-03/schema-validator.ts'));
  for (const path of [
    'apps/api/src/semantic-models/agent/osi/schema/README.md',
    'apps/api/src/ontologies/business/spec/README.md',
    'apps/api/test/fixtures/ossie/README.md',
  ]) assert.ok(read(path).includes(commit), `${path} names another commit`);
  assert.throws(() => pinnedCommit("commit: 'main'"));
});

test('each document gets its own schema', () => {
  assert.deepEqual(validatorArgs('a.semantic_model.yaml'), ['--report']);
  assert.deepEqual(validatorArgs('a.ontology.yaml'), ['--schema', 'ontology/ontology.json']);
  assert.deepEqual(validatorArgs('a.mapping.json'), ['--schema', 'ontology/mapping.json']);
});

test('a file passes only when the validator says so', () => {
  assert.deepEqual(judge(model), []);
  assert.equal(judge({ ...model, code: 1 }).length, 1);
  assert.equal(judge({ ...model, output: '' }).length, 3);
});

test('a skipped cross-document check fails a mapping', () => {
  const output = "Warning: ontology_ref 'a' has no iri, so only a catalog can resolve it: cross-document checks for ontology_ref skipped\nValidation PASSED: a";
  assert.equal(judge({ fileName: 'a.mapping.yaml', code: 0, output }).length, 1);
});

test('a gold model may hold no expression that is not portable; another model may', () => {
  const output = REPORT.replace('sql 7, nonportable_dialects only 0', 'sql 6, nonportable_dialects only 1');
  assert.deepEqual(judge({ ...model, output }), ['1 of its metrics are not portable SQL']);
  assert.deepEqual(judge({ ...model, output, gold: false }), []);
});
