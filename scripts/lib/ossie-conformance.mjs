/**
 * The parts of `scripts/ossie-conformance.mjs` that decide something: which
 * validator arguments a file gets, and what its output means. Pure.
 */

/** The `commit` of `OSSIE_03_SCHEMA_SOURCE` (apps/api): the one pin of the schemas, the examples and the validator. */
export function pinnedCommit(schemaValidatorSource) {
  const commit = /commit: '([0-9a-f]{40})'/.exec(schemaValidatorSource)?.[1];
  if (!commit) throw new Error('No pinned commit in ossie-03/schema-validator.ts');
  return commit;
}

/** `<name>.<part>.yaml`, where part is semantic_model, ontology or mapping. */
export function validatorArgs(fileName) {
  const part = /\.(ontology|mapping)\.(yaml|json)$/.exec(fileName)?.[1];
  return part ? ['--schema', `ontology/${part}.json`] : ['--report'];
}

/**
 * What the validator said of one file. Exit code 0 is needed and not enough:
 * a skipped cross-document check proves nothing about a mapping, and neither
 * does a report without its counts. `gold`: every expression must be portable.
 */
export function judge({ fileName, code, output, gold = false }) {
  const problems = [];
  if (code !== 0) problems.push('the official validator refuses it');
  if (!/Validation PASSED/.test(output) && code === 0) problems.push('the validator did not say PASSED');
  if (/cross-document checks .*skipped/.test(output)) problems.push('its cross-document checks were skipped');
  if (gold && code === 0 && validatorArgs(fileName).includes('--report')) {
    for (const kind of ['Fields', 'Metrics']) {
      const only = new RegExp(`${kind}: .*nonportable_dialects only (\\d+)`).exec(output)?.[1];
      if (only === undefined) problems.push(`the portability report has no count for ${kind}`);
      else if (only !== '0') problems.push(`${only} of its ${kind.toLowerCase()} are not portable SQL`);
    }
  }
  return problems;
}
