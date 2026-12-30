import {
  mergeSemanticModelSettings,
  resolveSemanticModelSettings,
  semanticModelSettingsPatchSchema,
  semanticModelSettingsSchema,
  systemSettingsSchema,
} from './settings.schema';

const QUERY_HISTORY_DEFAULTS = { enabled: false, defaultDays: 90, maxStatements: 50000 };
const QUERY_DATASETS_DEFAULTS = { enabled: true, maxQueryLength: 20000, testRowLimit: 50, testTimeoutSeconds: 30, ai: { enabled: true } };

describe('semanticModel settings block (SMQ.6)', () => {
  it('defaults profiling and describe settings', () => {
    expect(resolveSemanticModelSettings(undefined)).toEqual({
      profiling: { sampleRows: 1000, maxSampleValues: 5, randomSample: true },
      describe: { columnsPerCall: 40 },
      proveRelationships: { enabled: true },
      metrics: { maxPerModel: 15, dryRun: { enabled: true } },
      verifier: { enabled: true, tokenBudget: 30000 },
      domains: { enabled: true, max: 12 },
      queryDatasets: QUERY_DATASETS_DEFAULTS,
      crossSource: { enabled: true, sampleKeys: 5000, maxCandidates: 40 },
      traces: { retentionDays: 90 },
      llm: { callTimeoutSeconds: 120, maxOutputTokens: 16000 },
      context: { wholeShare: 0.25, callShare: 0.4, files: { maxPdfMb: 50, maxPages: 1000 } },
      evidence: { enabled: true, views: { enabled: true }, minFingerprints: 3, queryHistory: QUERY_HISTORY_DEFAULTS },
    });
    expect(resolveSemanticModelSettings({ profiling: { sampleRows: 200 } }).profiling).toEqual({ sampleRows: 200, maxSampleValues: 5, randomSample: true });
  });

  it('falls back to the defaults for an invalid stored block', () => {
    expect(resolveSemanticModelSettings({ profiling: { sampleRows: -1 } })).toEqual(semanticModelSettingsSchema.parse({}));
  });

  it('validates bounds', () => {
    expect(semanticModelSettingsSchema.safeParse({ profiling: { sampleRows: 5 } }).success).toBe(false);
    expect(semanticModelSettingsSchema.safeParse({ profiling: { maxSampleValues: 21 } }).success).toBe(false);
    expect(semanticModelSettingsSchema.safeParse({ describe: { columnsPerCall: 4 } }).success).toBe(false);
    expect(semanticModelSettingsSchema.safeParse({ profiling: { maxSampleValues: 0 } }).success).toBe(true);
  });

  it('merges a patch per sub-block', () => {
    const current = resolveSemanticModelSettings({ profiling: { sampleRows: 500, maxSampleValues: 3 } });
    const patch = semanticModelSettingsPatchSchema.parse({ profiling: { maxSampleValues: 0 } });
    expect(mergeSemanticModelSettings(current, patch)).toEqual({
      profiling: { sampleRows: 500, maxSampleValues: 0, randomSample: true },
      describe: { columnsPerCall: 40 },
      proveRelationships: { enabled: true },
      metrics: { maxPerModel: 15, dryRun: { enabled: true } },
      verifier: { enabled: true, tokenBudget: 30000 },
      domains: { enabled: true, max: 12 },
      queryDatasets: QUERY_DATASETS_DEFAULTS,
      crossSource: { enabled: true, sampleKeys: 5000, maxCandidates: 40 },
      traces: { retentionDays: 90 },
      llm: { callTimeoutSeconds: 120, maxOutputTokens: 16000 },
      context: { wholeShare: 0.25, callShare: 0.4, files: { maxPdfMb: 50, maxPages: 1000 } },
      evidence: { enabled: true, views: { enabled: true }, minFingerprints: 3, queryHistory: QUERY_HISTORY_DEFAULTS },
    });
  });

  it('switches evidence from SQL and its views apart, each keeping the other (#1347)', () => {
    const parse = (patch: unknown) => semanticModelSettingsPatchSchema.parse(patch);
    const noViews = mergeSemanticModelSettings(resolveSemanticModelSettings(undefined), parse({ evidence: { views: { enabled: false } } }));
    expect(noViews.evidence).toEqual({ enabled: true, views: { enabled: false }, minFingerprints: 3, queryHistory: QUERY_HISTORY_DEFAULTS });
    expect(mergeSemanticModelSettings(noViews, parse({ evidence: { enabled: false } })).evidence).toEqual({ enabled: false, views: { enabled: false }, minFingerprints: 3, queryHistory: QUERY_HISTORY_DEFAULTS });
    expect(semanticModelSettingsPatchSchema.safeParse({ evidence: { enabled: 'no' } }).success).toBe(false);
  });

  it('bounds the statements a query history needs before a join is tried (#1348): 3 by default, 1 to 100', () => {
    expect(resolveSemanticModelSettings({ evidence: { enabled: false } }).evidence.minFingerprints).toBe(3);
    for (const [minFingerprints, ok] of [[1, true], [100, true], [0, false], [101, false], [2.5, false], ['3', false]] as const) {
      expect(semanticModelSettingsSchema.safeParse({ evidence: { minFingerprints } }).success).toBe(ok);
      expect(semanticModelSettingsPatchSchema.safeParse({ evidence: { minFingerprints } }).success).toBe(ok);
    }
    const parse = (patch: unknown) => semanticModelSettingsPatchSchema.parse(patch);
    const five = mergeSemanticModelSettings(resolveSemanticModelSettings(undefined), parse({ evidence: { minFingerprints: 5 } }));
    expect(five.evidence).toEqual({ enabled: true, views: { enabled: true }, minFingerprints: 5, queryHistory: QUERY_HISTORY_DEFAULTS });
    // Neither a patch of another key of the block nor of another block brings the default back
    expect(mergeSemanticModelSettings(five, parse({ evidence: { views: { enabled: false } } })).evidence.minFingerprints).toBe(5);
    expect(mergeSemanticModelSettings(five, parse({ domains: { max: 5 } })).evidence.minFingerprints).toBe(5);
  });

  it('keeps query history off until switched on, bounds it, and merges one of its keys without losing the others (#1349)', () => {
    expect(resolveSemanticModelSettings({ evidence: { enabled: true } }).evidence.queryHistory).toEqual(QUERY_HISTORY_DEFAULTS);
    const bounds = { defaultDays: [7, 365, 6, 366, 7.5], maxStatements: [1000, 500000, 999, 500001, 1000.5] } as const;
    for (const [key, [low, high, ...outside]] of Object.entries(bounds)) {
      for (const [value, ok] of [[low, true], [high, true], ...outside.map((v) => [v, false] as const)] as const) {
        const block = { evidence: { queryHistory: { [key]: value } } };
        expect(semanticModelSettingsSchema.safeParse(block).success).toBe(ok);
        expect(semanticModelSettingsPatchSchema.safeParse(block).success).toBe(ok);
      }
    }
    const parse = (patch: unknown) => semanticModelSettingsPatchSchema.parse(patch);
    const on = mergeSemanticModelSettings(resolveSemanticModelSettings(undefined), parse({ evidence: { queryHistory: { enabled: true, defaultDays: 30 } } }));
    expect(on.evidence.queryHistory).toEqual({ enabled: true, defaultDays: 30, maxStatements: 50000 });
    // A patch of another key of either block brings no default back
    const more = mergeSemanticModelSettings(on, parse({ evidence: { queryHistory: { maxStatements: 2000 } } }));
    expect(more.evidence.queryHistory).toEqual({ enabled: true, defaultDays: 30, maxStatements: 2000 });
    expect(mergeSemanticModelSettings(more, parse({ evidence: { views: { enabled: false } } })).evidence.queryHistory).toEqual(more.evidence.queryHistory);
  });

  it('turns the random sample off and keeps that through other patches (#1345)', () => {
    const off = mergeSemanticModelSettings(resolveSemanticModelSettings(undefined), semanticModelSettingsPatchSchema.parse({ profiling: { randomSample: false } }));
    expect(off.profiling).toEqual({ sampleRows: 1000, maxSampleValues: 5, randomSample: false });
    expect(mergeSemanticModelSettings(off, semanticModelSettingsPatchSchema.parse({ profiling: { sampleRows: 200 } })).profiling.randomSample).toBe(false);
    expect(semanticModelSettingsPatchSchema.safeParse({ profiling: { randomSample: 'no' } }).success).toBe(false);
  });

  it('bounds the context file limits and merges one without losing the other (#1337)', () => {
    for (const files of [{ maxPdfMb: 0 }, { maxPdfMb: 51 }, { maxPages: 9 }, { maxPages: 5001 }, { maxPages: 10.5 }]) {
      expect(semanticModelSettingsSchema.safeParse({ context: { files } }).success).toBe(false);
      expect(semanticModelSettingsPatchSchema.safeParse({ context: { files } }).success).toBe(false);
    }
    const current = resolveSemanticModelSettings({ context: { files: { maxPdfMb: 10, maxPages: 200 } } });
    const merged = (patch: unknown) => mergeSemanticModelSettings(current, semanticModelSettingsPatchSchema.parse(patch)).context;

    expect(merged({ context: { files: { maxPages: 300 } } })).toEqual({ wholeShare: 0.25, callShare: 0.4, files: { maxPdfMb: 10, maxPages: 300 } });
    expect(merged({ context: { files: { maxPdfMb: 5 } } })).toEqual({ wholeShare: 0.25, callShare: 0.4, files: { maxPdfMb: 5, maxPages: 200 } });
    expect(merged({ context: {} })).toEqual(current.context);
    expect(merged({ llm: { callTimeoutSeconds: 60 } })).toEqual(current.context);
  });

  it('is an optional block of the system settings', () => {
    const base = { ui: { allowUserThemeOverride: true }, features: {} };
    expect(systemSettingsSchema.safeParse(base).success).toBe(true);
    const parsed = systemSettingsSchema.parse({ ...base, semanticModel: { describe: { columnsPerCall: 20 } } });
    expect(parsed.semanticModel).toEqual({
      profiling: { sampleRows: 1000, maxSampleValues: 5, randomSample: true },
      describe: { columnsPerCall: 20 },
      proveRelationships: { enabled: true },
      metrics: { maxPerModel: 15, dryRun: { enabled: true } },
      verifier: { enabled: true, tokenBudget: 30000 },
      domains: { enabled: true, max: 12 },
      queryDatasets: QUERY_DATASETS_DEFAULTS,
      crossSource: { enabled: true, sampleKeys: 5000, maxCandidates: 40 },
      traces: { retentionDays: 90 },
      llm: { callTimeoutSeconds: 120, maxOutputTokens: 16000 },
      context: { wholeShare: 0.25, callShare: 0.4, files: { maxPdfMb: 50, maxPages: 1000 } },
      evidence: { enabled: true, views: { enabled: true }, minFingerprints: 3, queryHistory: QUERY_HISTORY_DEFAULTS },
    });
  });

  it('defaults, bounds and merges the trace retention (#741): 0, or 7 to 3650 days', () => {
    expect(resolveSemanticModelSettings({ domains: { max: 5 } }).traces).toEqual({ retentionDays: 90 });
    for (const [retentionDays, ok] of [[0, true], [7, true], [3650, true], [1, false], [6, false], [3651, false], [7.5, false], ['90', false]] as const) {
      expect(semanticModelSettingsSchema.safeParse({ traces: { retentionDays } }).success).toBe(ok);
      expect(semanticModelSettingsPatchSchema.safeParse({ traces: { retentionDays } }).success).toBe(ok);
    }
    const kept = mergeSemanticModelSettings(resolveSemanticModelSettings(undefined), semanticModelSettingsPatchSchema.parse({ traces: { retentionDays: 0 } }));
    expect(kept.traces).toEqual({ retentionDays: 0 });
    // A patch of another sub-block does not bring the default back
    expect(mergeSemanticModelSettings(kept, semanticModelSettingsPatchSchema.parse({ domains: { max: 5 } })).traces).toEqual({ retentionDays: 0 });
    expect(semanticModelSettingsPatchSchema.parse({ traces: {} }).traces).toEqual({});
  });

  it('defaults, bounds and merges the time limit of a model call (#828): 0, or 10 to 1800 seconds', () => {
    for (const [callTimeoutSeconds, ok] of [[0, true], [10, true], [1800, true], [1, false], [9, false], [1801, false], [10.5, false]] as const) {
      expect(semanticModelSettingsSchema.safeParse({ llm: { callTimeoutSeconds } }).success).toBe(ok);
      expect(semanticModelSettingsPatchSchema.safeParse({ llm: { callTimeoutSeconds } }).success).toBe(ok);
    }
    const off = mergeSemanticModelSettings(resolveSemanticModelSettings(undefined), semanticModelSettingsPatchSchema.parse({ llm: { callTimeoutSeconds: 0 } }));
    expect(mergeSemanticModelSettings(off, semanticModelSettingsPatchSchema.parse({ llm: {}, domains: { max: 5 } })).llm).toEqual({ callTimeoutSeconds: 0, maxOutputTokens: 16000 });
  });

  it('defaults, bounds and merges the output-token limit (DA6.1, #845): 0, or 1,000 to 128,000', () => {
    for (const [maxOutputTokens, ok] of [[0, true], [1000, true], [128000, true], [500, false], [200000, false]] as const) {
      expect(semanticModelSettingsSchema.safeParse({ llm: { maxOutputTokens } }).success).toBe(ok);
      expect(semanticModelSettingsPatchSchema.safeParse({ llm: { maxOutputTokens } }).success).toBe(ok);
    }
    const kept = mergeSemanticModelSettings(resolveSemanticModelSettings(undefined), semanticModelSettingsPatchSchema.parse({ llm: { maxOutputTokens: 0 } }));
    expect(mergeSemanticModelSettings(kept, semanticModelSettingsPatchSchema.parse({ domains: { max: 5 } })).llm).toEqual({ callTimeoutSeconds: 120, maxOutputTokens: 0 });
  });

  it('switches the relationship proof (SMQ.7): default on, patchable', () => {
    const current = resolveSemanticModelSettings(undefined);
    expect(current.proveRelationships.enabled).toBe(true);
    const patch = semanticModelSettingsPatchSchema.parse({ proveRelationships: { enabled: false } });
    expect(mergeSemanticModelSettings(current, patch).proveRelationships).toEqual({ enabled: false });
    expect(semanticModelSettingsSchema.safeParse({ proveRelationships: { enabled: 'yes' } }).success).toBe(false);
  });

  it('defaults, bounds and merges the metrics block (SMQ.8)', () => {
    expect(semanticModelSettingsSchema.safeParse({ metrics: { maxPerModel: 51 } }).success).toBe(false);
    expect(semanticModelSettingsSchema.safeParse({ metrics: { maxPerModel: 0 } }).success).toBe(true);
    expect(resolveSemanticModelSettings({ metrics: { dryRun: { enabled: false } } }).metrics).toEqual({
      maxPerModel: 15,
      dryRun: { enabled: false },
    });
    const current = resolveSemanticModelSettings(undefined);
    const patch = semanticModelSettingsPatchSchema.parse({ metrics: { dryRun: { enabled: false } } });
    expect(mergeSemanticModelSettings(current, patch).metrics).toEqual({ maxPerModel: 15, dryRun: { enabled: false } });
    const limit = semanticModelSettingsPatchSchema.parse({ metrics: { maxPerModel: 5 } });
    expect(mergeSemanticModelSettings(current, limit).metrics).toEqual({ maxPerModel: 5, dryRun: { enabled: true } });
  });

  it('switches the verifier (SMQ.9): default on with a 30000-token budget, patchable', () => {
    const current = resolveSemanticModelSettings(undefined);
    expect(current.verifier).toEqual({ enabled: true, tokenBudget: 30000 });
    const off = semanticModelSettingsPatchSchema.parse({ verifier: { enabled: false } });
    expect(mergeSemanticModelSettings(current, off).verifier).toEqual({ enabled: false, tokenBudget: 30000 });
    const budget = semanticModelSettingsPatchSchema.parse({ verifier: { tokenBudget: 8000 } });
    expect(mergeSemanticModelSettings(current, budget).verifier).toEqual({ enabled: true, tokenBudget: 8000 });
    expect(semanticModelSettingsSchema.safeParse({ verifier: { tokenBudget: 999 } }).success).toBe(false);
    expect(semanticModelSettingsSchema.safeParse({ verifier: { enabled: 'yes' } }).success).toBe(false);
  });

  it('defaults, bounds and merges the query datasets block (QDS.2, #668)', () => {
    const current = resolveSemanticModelSettings(undefined);
    expect(current.queryDatasets).toEqual(QUERY_DATASETS_DEFAULTS);
    for (const [key, low, high] of [
      ['maxQueryLength', 1000, 100000],
      ['testRowLimit', 1, 200],
      ['testTimeoutSeconds', 5, 300],
    ] as const) {
      for (const [value, valid] of [[low - 1, false], [low, true], [high, true], [high + 1, false], [low + 0.5, false]] as const) {
        expect(semanticModelSettingsSchema.safeParse({ queryDatasets: { [key]: value } }).success).toBe(valid);
        expect(semanticModelSettingsPatchSchema.safeParse({ queryDatasets: { [key]: value } }).success).toBe(valid);
      }
    }
    expect(semanticModelSettingsSchema.safeParse({ queryDatasets: { enabled: 'yes' } }).success).toBe(false);
    const off = semanticModelSettingsPatchSchema.parse({ queryDatasets: { enabled: false } });
    expect(mergeSemanticModelSettings(current, off).queryDatasets).toEqual({ ...QUERY_DATASETS_DEFAULTS, enabled: false });
    const ai = semanticModelSettingsPatchSchema.parse({ queryDatasets: { ai: { enabled: false }, testRowLimit: 10 } });
    expect(mergeSemanticModelSettings(current, ai).queryDatasets).toEqual({ ...QUERY_DATASETS_DEFAULTS, testRowLimit: 10, ai: { enabled: false } });
    // A patch leaves the other blocks alone, and a row stored before the block reads with the defaults
    expect(mergeSemanticModelSettings(current, off).domains).toEqual({ enabled: true, max: 12 });
    expect(resolveSemanticModelSettings({ domains: { max: 5 } }).queryDatasets).toEqual(QUERY_DATASETS_DEFAULTS);
  });

  it('bounds the shares of the context, and never lets a call get less than a whole context (SCE.5, #1339)', () => {
    for (const [context, ok] of [
      [{ wholeShare: 0.05 }, true], [{ wholeShare: 0.04 }, false], [{ wholeShare: 0.9 }, true], [{ wholeShare: 0.91 }, false],
      [{ callShare: 0.1 }, true], [{ callShare: 0.09 }, false], [{ callShare: 0.9 }, true], [{ callShare: 0.91 }, false],
    ] as const) {
      expect([context, semanticModelSettingsPatchSchema.safeParse({ context }).success]).toEqual([context, ok]);
    }
    // The stored block has both, so the pair is checked there
    expect(semanticModelSettingsSchema.safeParse({ context: { wholeShare: 0.4, callShare: 0.4 } }).success).toBe(true);
    for (const context of [{ wholeShare: 0.5, callShare: 0.4 }, { wholeShare: 0.41 }, { callShare: 0.2 }]) {
      const parsed = semanticModelSettingsSchema.safeParse({ context });
      expect([context, parsed.success]).toEqual([context, false]);
      expect(parsed.error!.issues).toEqual([expect.objectContaining({ path: ['context', 'callShare'] })]);
    }
    // A patch holds one of the two at times: it is checked once merged
    expect(semanticModelSettingsPatchSchema.safeParse({ context: { wholeShare: 0.8 } }).success).toBe(true);
    const current = resolveSemanticModelSettings({ context: { wholeShare: 0.3, callShare: 0.5 } });
    const patch = semanticModelSettingsPatchSchema.parse({ context: { callShare: 0.6 } });
    expect(mergeSemanticModelSettings(current, patch).context).toEqual({ wholeShare: 0.3, callShare: 0.6, files: { maxPdfMb: 50, maxPages: 1000 } });
    // An invalid stored pair reads as the defaults
    expect(resolveSemanticModelSettings({ context: { wholeShare: 0.8, callShare: 0.2 } }).context).toMatchObject({ wholeShare: 0.25, callShare: 0.4 });
  });
});
