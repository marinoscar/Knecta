/** SMQ.2 (#310): run report helpers. */
import {
  buildErrorRunReport,
  buildRunReport,
  capList,
  deriveOutcome,
  mergeRunReport,
  summarizeStoredReport,
} from '../report/run-report';
import { parseQualityReview } from '../nodes/validate-model';
import { validateAndFixModel } from '../validation/structural-validator';
import { BUILT_IN_PACKS } from '../../../benchmarks/packs';

describe('deriveOutcome', () => {
  it('is failed with a fatal issue or no model', () => {
    expect(deriveOutcome({ fatal: 1, failedTables: 0, reviewRan: true, hasModel: true })).toBe('failed');
    expect(deriveOutcome({ fatal: 0, failedTables: 0, reviewRan: true, hasModel: false })).toBe('failed');
  });
  it('is completed_with_warnings with a failed table or a skipped review', () => {
    expect(deriveOutcome({ fatal: 0, failedTables: 1, reviewRan: true, hasModel: true })).toBe('completed_with_warnings');
    expect(deriveOutcome({ fatal: 0, failedTables: 0, reviewRan: false, hasModel: true })).toBe('completed_with_warnings');
  });
  it('is completed otherwise', () => {
    expect(deriveOutcome({ fatal: 0, failedTables: 0, reviewRan: true, hasModel: true })).toBe('completed');
  });
});

describe('buildRunReport', () => {
  const state: any = {
    selectedTables: ['public.a', 'public.b'],
    datasets: [{ name: 'a' }],
    failedTables: ['public.b'],
    failedTableDetails: [],
    rejectedRelationshipCandidates: 2,
    semanticModel: { semantic_model: [{ relationships: [{}], metrics: [{}, {}] }] },
    validation: { fatal: [], warnings: ['w'], autoFixes: ['f'] },
    review: { ran: false, skippedReason: 'model_too_large', findings: [] },
    phases: [],
    error: null,
  };

  it('counts what was kept and rejected, and falls back to plain failed table names', () => {
    const report = buildRunReport(state);
    expect(report).toMatchObject({
      version: 1,
      outcome: 'completed_with_warnings',
      datasets: { selected: 2, generated: 1, failed: [{ table: 'public.b', reasonCode: 'unknown_error' }] },
      relationships: { kept: 1, rejected: 2 },
      metrics: { kept: 2, rejected: 0 },
      validation: { fatal: [], warnings: ['w'], autoFixes: ['f'] },
      review: { ran: false, skippedReason: 'model_too_large', findings: [] },
    });
  });

  it('records the error as a fatal entry on a failed run without validation', () => {
    const report = buildRunReport({ ...state, validation: null, error: 'No semantic model to validate' }, { failed: true });
    expect(report.outcome).toBe('failed');
    expect(report.validation.fatal).toEqual(['No semantic model to validate']);
  });
});

describe('capList', () => {
  it('keeps short lists and counts the rest of long ones', () => {
    expect(capList(['a'], 2)).toEqual(['a']);
    expect(capList(['a', 'b', 'c', 'd'], 2, 'warnings')).toEqual(['a', 'b', '+2 more warnings not listed']);
  });
});

describe('mergeRunReport', () => {
  it('keeps fields a later version wrote and overwrites the known ones', () => {
    const next = buildErrorRunReport({ selectedTables: 1, errorMessage: 'boom' });
    const merged = mergeRunReport({ outcome: 'completed', repairs: [{ id: 1 }] }, next);
    expect(merged.repairs).toEqual([{ id: 1 }]);
    expect(merged.outcome).toBe('failed');
  });
  it('ignores a stored value that is not an object', () => {
    expect(mergeRunReport(null, buildErrorRunReport({ selectedTables: 0 }))).toMatchObject({ version: 1 });
  });
});

describe('summarizeStoredReport', () => {
  it('returns nulls for an old run without a report', () => {
    expect(summarizeStoredReport(null)).toEqual({ outcome: null, failedTables: [] });
  });
});

describe('parseQualityReview', () => {
  it('has no findings on QUALITY_OK', () => {
    expect(parseQualityReview('QUALITY_OK')).toEqual([]);
  });
  it('splits a numbered list into findings', () => {
    expect(parseQualityReview('QUALITY_ISSUES:\n1. First\n2) Second\n- Third')).toEqual([
      { message: 'First' },
      { message: 'Second' },
      { message: 'Third' },
    ]);
  });
});

describe('built-in pack gold models pass the SMQ.2 structural checks', () => {
  for (const pack of BUILT_IN_PACKS) {
    it(pack.key, () => {
      const model = JSON.parse(JSON.stringify(pack.buildSemanticModel()));
      const result = validateAndFixModel(model);
      expect(result.fatalIssues).toEqual([]);
    });
  }
});
