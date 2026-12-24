/**
 * #649: an answer over several connections in a diagnostic bundle, at level
 * full and shareable: the connections, the parts and the counts of the join
 * stay; a value of either connection does not.
 */
import { DiagnosticBundleSchema, isRedacted } from './bundle.types';
import { buildBundle } from './build-bundle';
import { redactBundle } from './redact';
import { renderBundleMarkdown } from './render-markdown';
import { PLANTED, SENSITIVE, inputFor, standardInput, standardMetadata } from './__fixtures__/bundle.fixtures';

const LINK = { relationship: 'tickets_to_customers', from: 'tickets', to: 'customers', fromKeys: 3, toKeys: 4, matchedKeys: 2, unmatchedRows: 1 };
const COMBINE = {
  inputs: [
    { stepId: 2, sourceKey: 'ops', datasets: ['tickets'], rowCount: 3 },
    { stepId: 3, sourceKey: 'erp', datasets: ['customers'], rowCount: 4 },
  ],
  links: [LINK],
};

function combined() {
  const meta = standardMetadata() as any;
  const [answer] = meta.stepResults;
  meta.stepResults = [
    { ...answer, stepId: 2, partOf: 1, sourceKey: 'ops' },
    { ...answer, stepId: 3, partOf: 1, sourceKey: 'erp' },
    { ...answer, combine: { ...COMBINE, links: [{ ...LINK, sampleKey: PLANTED.resultName }] } },
  ];
  const [query] = meta.executedQueries;
  meta.executedQueries = [
    { ...query, id: 'q1', stepId: 2, sourceKey: 'ops' },
    { ...query, id: 'q2', stepId: 3, sourceKey: 'erp' },
    { ...query, id: 'q3', kind: 'combine', engine: 'duckdb', dialect: 'duckdb', sql: `SELECT * FROM step_2 WHERE x = '${PLANTED.sqlLiteral}'` },
  ];
  meta.sourcesUsed = [{ sourceKey: 'ops', label: 'Ops' }, { sourceKey: 'erp', label: 'ERP' }];
  meta.crossSource = true;
  return inputFor(meta);
}

const LEVELS: Array<[string, (input: ReturnType<typeof combined>) => ReturnType<typeof buildBundle>]> = [
  ['full', (input) => buildBundle(input)],
  ['shareable', (input) => redactBundle(buildBundle(input), { sensitiveValues: SENSITIVE })],
];

describe('diagnostic bundle: several connections (#649)', () => {
  it.each(LEVELS)('%s: names the connections, the parts and the counts of the join', (_level, make) => {
    const bundle = make(combined());
    expect(DiagnosticBundleSchema.safeParse(bundle).success).toBe(true);
    expect(JSON.stringify(bundle)).toContain('"sourceKeys":["ops","erp"],"crossSource":true');
    expect(bundle.steps.map((s) => [s.stepId, s.sourceKey, s.partOf])).toEqual([[2, 'ops', 1], [3, 'erp', 1], [1, undefined, undefined]]);
    // Copied key by key: anything else on a link is left out
    expect(bundle.steps[2].combine).toEqual(COMBINE);
    expect(bundle.queries.map((q) => [q.engine, q.sourceKey])).toEqual([['warehouse', 'ops'], ['warehouse', 'erp'], ['duckdb', undefined]]);
    expect(renderBundleMarkdown(bundle)).toContain('warehouse/postgresql, ops');
  });

  it('shareable holds no planted value', () => {
    const bundle = LEVELS[1][1](combined());
    const all = `${JSON.stringify(bundle)}\n${renderBundleMarkdown(bundle)}`.toLowerCase();
    for (const planted of Object.values(PLANTED)) expect(all).not.toContain(planted.toLowerCase());
  });

  it.each(['input_truncated', 'combine_failed', 'connection_link_not_checked'])('keeps the refusal %s and its connections, not its text', (reason) => {
    const meta = standardMetadata();
    meta.cannotAnswer = { reason, detail: `The part from ops ${PLANTED.errorValue}`, sourceKeys: ['ops', 'erp'] };
    const bundle = LEVELS[1][1](inputFor(meta));
    expect(bundle.outcome.cannotAnswer).toMatchObject({ reason, sourceKeys: ['ops', 'erp'] });
    expect(isRedacted(bundle.outcome.cannotAnswer!.detail!)).toBe(true);
  });

  it('an answer on a model of one connection has none of the keys', () => {
    const text = JSON.stringify(buildBundle(standardInput()));
    for (const key of ['sourceKey', 'crossSource', 'partOf', '"combine"']) expect(text).not.toContain(key);
  });
});
