/**
 * #674, adversarial: what the diagnostics of an answer hold when a database
 * error that quotes a dataset's query was recorded with the answer (see the
 * database error cases in `agent/__tests__/query-datasets-adversarial.spec.ts`).
 * `shareable` must hold no part of a query (docs/research/datasets-from-a-query.md,
 * section 18); `full` copies stored texts as they are.
 */
import { buildBundle } from './build-bundle';
import { redactBundle } from './redact';
import { renderBundleMarkdown } from './render-markdown';
import { inputFor, standardMetadata } from './__fixtures__/bundle.fixtures';

const MARKER = 'QDS_MARKER_diag';
const ERRORS = [
  `invalid input syntax for type integer: "${MARKER}"`,
  `column c.${MARKER} does not exist`,
  `Binder Error: Table "c" does not have a column named "x"\nLINE 2: SELECT c.id FROM sales.customers_raw c WHERE c.x <> '${MARKER}'\n^`,
];

describe.each(ERRORS)('a recorded database error that quotes a dataset query (%#)', (error) => {
  const bundle = () => {
    const meta = standardMetadata();
    meta.stepResults[0].error = error;
    meta.executedQueries[0].error = error;
    meta.executedQueries[0].ok = false;
    return buildBundle(inputFor(meta, { traces: [] }));
  };

  it('is not in the shareable bundle, as JSON or Markdown', () => {
    const shared = redactBundle(bundle(), { sensitiveValues: [] });
    expect(JSON.stringify(shared)).not.toContain(MARKER);
    expect(renderBundleMarkdown(shared)).not.toContain(MARKER);
  });

  // Documents what `full` does today: it is for use inside the deployment and copies the stored error
  it('is in the full bundle as stored', () => {
    expect(JSON.stringify(bundle())).toContain(MARKER);
  });
});
