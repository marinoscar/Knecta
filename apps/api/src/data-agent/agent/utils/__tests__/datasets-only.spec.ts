/** #736: the outcome of the datasets-only guard in metadata, caveats, a benchmark trial and a diagnostics bundle. */
import { guardOutcomes } from '../../../../benchmarks/trials/trial-metrics';
import { DiagnosticBundleSchema } from '../../../diagnostics/bundle.types';
import { buildBundle } from '../../../diagnostics/build-bundle';
import { redactBundle } from '../../../diagnostics/redact';
import { renderBundleMarkdown } from '../../../diagnostics/render-markdown';
import { SENSITIVE, inputFor, standardInput, standardMetadata } from '../../../diagnostics/__fixtures__/bundle.fixtures';
import { datasetsOnlyRecorder } from '../datasets-only';
import { datasetsOnlyCaveats } from '../result-caveats';

const outcomeOf = (...events: Array<['passed' | 'inconclusive' | 'refused', string[]?]>) => {
  const recorder = datasetsOnlyRecorder();
  for (const [status, relations] of events) recorder.record({ status, relations: relations ?? [] });
  return recorder.outcome();
};

describe('datasets-only guard outcome', () => {
  it('is null when no statement was looked at', () => {
    expect(outcomeOf()).toBeNull();
    expect(datasetsOnlyCaveats(null)).toEqual([]);
  });

  it('a pass has no caveat', () => {
    const outcome = outcomeOf(['passed'], ['passed']);
    expect(outcome).toEqual({ checked: true, statements: 2, refusedStatements: 0, refused: [], inconclusive: 0 });
    expect(datasetsOnlyCaveats(outcome)).toEqual([]);
  });

  it('names what was refused once, and says when a query was read one way only', () => {
    const outcome = outcomeOf(['refused', ['hr.salaries']], ['refused', ['hr.salaries', 'hr.pay']], ['inconclusive']);
    expect(outcome).toEqual({ checked: false, statements: 3, refusedStatements: 2, refused: ['hr.salaries', 'hr.pay'], inconclusive: 1 });
    expect(datasetsOnlyCaveats(outcome)).toEqual([
      'A query was not run because it read something that is not a dataset of this ontology: hr.salaries, hr.pay.',
      expect.stringContaining('checked by name only'),
    ]);
  });

  it('a refusal with no name to give still has a caveat; names are capped', () => {
    expect(datasetsOnlyCaveats(outcomeOf(['refused']))).toEqual([expect.stringContaining('could not be told for certain')]);
    expect(outcomeOf(['refused', Array.from({ length: 50 }, (_, i) => `t${i}`)])!.refused).toHaveLength(20);
  });

  it('in a benchmark trial: fired when a statement was refused, absent when off', () => {
    expect(guardOutcomes({ guards: { datasetsOnly: outcomeOf(['refused', ['hr.salaries']]) } }).datasetsOnly).toEqual({ fired: true, checked: true, refused: 1 });
    expect(guardOutcomes({ guards: { datasetsOnly: outcomeOf(['inconclusive']) } }).datasetsOnly).toEqual({ fired: false, checked: false, refused: 0 });
    expect(guardOutcomes({})).not.toHaveProperty('datasetsOnly');
  });

  it('in a diagnostics bundle: counts and signals, never a name, at both levels', () => {
    const meta = standardMetadata();
    meta.guards = { datasetsOnly: outcomeOf(['refused', ['hr.planted_name']], ['inconclusive']) };
    const full = buildBundle(inputFor(meta));
    for (const bundle of [full, redactBundle(full, { sensitiveValues: SENSITIVE })]) {
      expect(DiagnosticBundleSchema.safeParse(bundle).success).toBe(true);
      expect(bundle.checks.guards.datasetsOnly).toEqual({ checked: false, statements: 2, refusedStatements: 1, inconclusive: 1 });
      expect(JSON.stringify(bundle.checks)).not.toContain('planted_name');
      expect(renderBundleMarkdown(bundle)).toContain('datasetsOnly');
    }
    expect(buildBundle(standardInput()).checks.guards).not.toHaveProperty('datasetsOnly');
  });
});
