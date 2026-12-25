import { buildBundle } from './build-bundle';
import { DiagnosticBundleSchema } from './bundle.types';
import { redactBundle } from './redact';
import { renderBundleMarkdown } from './render-markdown';
import { PLANTED, SENSITIVE, inputFor, researchInput, standardInput, standardMetadata } from './__fixtures__/bundle.fixtures';

const DECISIONS = {
  datasets: [
    { name: 'orders', role: 'candidate', score: 0.03, reasons: ['retrieved', 'concept:Order'], matchedFields: ['amount'] },
    { name: 'regions', role: 'candidate', score: 0, reasons: ['value'], matchedFields: [] },
  ],
  omittedDatasets: [{ name: 'stores', score: 0.01, rank: 13, reason: 'over_dataset_cap' }],
  concepts: [
    { name: 'Order', score: 0.02, source: 'both', status: 'mapped', mapsTo: ['orders'], inPack: true },
    { name: 'Store', score: 0.01, source: 'vector', status: 'none', mapsTo: [], inPack: false },
  ],
  matchedConceptCount: 25,
  metrics: [{ name: 'revenue', score: 0.02, source: 'lexical' }],
  caps: { maxDatasets: 12, maxConcepts: 8, maxConceptDatasets: 4 },
  trimming: { applied: true, budgetTokens: 1000, estimatedTokensBefore: 1500, estimatedTokensAfter: 900, trimmedDatasets: ['regions'] },
};
const VERSIONS = {
  semanticModelId: 'sm-1',
  semanticModelVersion: 4,
  ontologySourceModelHash: 'sha256:abc',
  ontologyOutOfDate: true,
  businessLayerVersion: 7,
  graphVersion: 2,
};

function standard(decisions: unknown = DECISIONS) {
  const meta = standardMetadata() as any;
  return inputFor({
    ...meta,
    discovery: { ...(meta.discovery ?? {}), decisions },
    diagnostics: { ...meta.diagnostics, context: { ...meta.diagnostics?.context, versions: VERSIONS } },
  });
}
function research() {
  const input = researchInput();
  (input.message.metadata as any).research.located[0].decisions = DECISIONS;
  return input;
}
const share = (input: ReturnType<typeof standard>) => redactBundle(buildBundle(input), { sensitiveValues: SENSITIVE });

describe('grounding decisions and versions in the bundle (DIAG2.1, #543)', () => {
  it('both levels keep them, at schema version 1', () => {
    for (const bundle of [buildBundle(standard()), share(standard())]) {
      expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
      expect(bundle.header.schemaVersion).toBe(1);
      expect(bundle.grounding.decisions).toEqual(DECISIONS);
      expect(bundle.header.context).toMatchObject({ versions: VERSIONS });
    }
  });

  it('the second look of concept coverage: its reason code and counts, at both levels and in the Markdown (#852)', () => {
    const input = standard({ ...DECISIONS, datasets: [{ ...DECISIONS.datasets[0], reasons: ['coverage_retry'] }] });
    const meta = input.message.metadata as any;
    meta.routing = {
      ...meta.routing,
      escalated: true,
      escalationReason: 'coverage_retry',
      conceptCoverage: { checked: true, missing: [], unresolved: 2, reclassified: 1, retried: { phrases: 1, recovered: 1, words: [PLANTED] } },
    };
    for (const bundle of [buildBundle(input), share(input)]) {
      expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
      expect(bundle.grounding.decisions!.datasets[0].reasons).toEqual(['coverage_retry']);
      expect(bundle.checks.guards.conceptCoverage).toEqual({
        checked: true, missing: [], noDataYet: [], unresolved: 2, reclassified: 1, retried: { phrases: 1, recovered: 1, failed: false },
      });
      expect(bundle.outcome.escalationReason).toBe('coverage_retry');
      expect(renderBundleMarkdown(bundle)).toContain('second look: 1 of 1 found');
    }
  });

  it('the competing measures guard: names and codes only, at both levels and in the Markdown (#853)', () => {
    const input = standard();
    const meta = input.message.metadata as any;
    meta.routing = {
      ...meta.routing,
      competingMeasures: { checked: true, phrases: 1, candidates: [{ dataset: 'orders', field: 'amount', note: PLANTED }], resolvedBy: null, resolvedTo: [], clarified: false, assumed: 'orders' },
    };
    for (const bundle of [buildBundle(input), share(input)]) {
      expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
      expect(bundle.checks.guards.competingMeasures).toEqual({
        checked: true, reason: null, phrases: 1, candidates: ['orders.amount'], resolvedBy: null, resolvedTo: [], clarified: false, assumed: 'orders',
      });
      expect(renderBundleMarkdown(bundle)).toContain('candidates: orders.amount');
    }
    expect(buildBundle(standard()).checks.guards).not.toHaveProperty('competingMeasures');
  });

  it('keeps the count of time fields with a known date range, at both levels and in the Markdown (#854)', () => {
    for (const bundle of [buildBundle(standard({ ...DECISIONS, timeRangeCount: 2, timeRanges: ['2024-01-07'] })), share(standard({ ...DECISIONS, timeRangeCount: 2 }))]) {
      expect(bundle.grounding.decisions).toEqual({ ...DECISIONS, timeRangeCount: 2 });
      expect(renderBundleMarkdown(bundle)).toContain('Time fields with a known date range: 2');
    }
    expect(renderBundleMarkdown(buildBundle(standard()))).not.toContain('Time fields with a known date range');
  });

  it('a research bundle has them per sub-question, null where no pack was built', () => {
    for (const bundle of [buildBundle(research()), share(research())]) {
      expect(bundle.research!.subQuestions.map((s) => [s.id, s.decisions])).toEqual([['sq1', null], ['sq2', DECISIONS]]);
    }
  });

  it('a message stored before them still builds, with null', () => {
    const bundle = buildBundle(standardInput());
    expect(bundle.grounding.decisions).toBeNull();
    expect(() => DiagnosticBundleSchema.parse(bundle)).not.toThrow();
    expect(renderBundleMarkdown(bundle)).not.toContain('### Grounding decisions');
    expect(buildBundle(inputFor({ discovery: { decisions: 'broken' } })).grounding.decisions).toBeNull();
    expect(buildBundle(inputFor({ discovery: { decisions: {} } })).grounding.decisions).toMatchObject({ datasets: [], trimming: null });
  });

  it('copies known fields and codes only: a value, a definition or a phrase stored next to them never passes', () => {
    const planted = PLANTED.city;
    const dirty = {
      ...DECISIONS,
      question: planted,
      datasets: [{ ...DECISIONS.datasets[0], description: planted, reasons: ['retrieved', 'concept:Order', `value:${planted}`] }, DECISIONS.datasets[1]],
      omittedDatasets: [...DECISIONS.omittedDatasets, { name: 'x', reason: planted }],
      concepts: DECISIONS.concepts.map((c) => ({ ...c, description: planted, rules: [planted] })),
      trimming: { ...DECISIONS.trimming, note: planted },
    };
    expect(buildBundle(standard(dirty)).grounding.decisions).toEqual(DECISIONS);
    expect(share(standard(dirty)).grounding.decisions).toEqual(DECISIONS);
    // The redactor does not trust the bundle either
    const bundle = buildBundle(standard());
    (bundle.grounding.decisions as any).question = planted;
    expect(redactBundle(bundle, { sensitiveValues: SENSITIVE }).grounding.decisions).toEqual(DECISIONS);
  });

  it('renders the reasons, the omitted datasets, the concepts and the versions', () => {
    const md = renderBundleMarkdown(share(standard()));
    expect(md).toContain('### Grounding decisions');
    expect(md).toContain('| orders | candidate | 0.03 | retrieved, concept:Order | amount |');
    expect(md).toContain('| stores | 13 | 0.01 | over_dataset_cap |');
    expect(md).toContain('| Store | 0.01 | vector | none | — | false |');
    expect(md).toContain('Concepts matched: 25, the best 2 shown');
    expect(md).toContain('Limits: datasets 12, concepts 8, datasets added by concepts 4');
    expect(md).toContain('trimmed: regions');
    expect(md).toContain('| Semantic model | sm-1 (version 4) |');
    expect(md).toContain('| Ontology out of date | yes |');
    expect(md).toContain('| Business layer version | 7 |');
    expect(renderBundleMarkdown(buildBundle(research()))).toContain('### Grounding decisions of sq2');
  });
});
