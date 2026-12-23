import { DoctorLayer, DoctorLayerStatus, DoctorLayerSummary, DoctorSeverity } from '../doctor.types';
import { countAffectedConcepts, countFindings, emptyCounts, hasGap, layerResults, verdictOf } from '../verdict';

const counts = (over: Partial<Record<DoctorSeverity, number>> = {}) => ({ ...emptyCounts(), ...over });
const layer = (name: DoctorLayer, status: DoctorLayerStatus): DoctorLayerSummary => ({ layer: name, status, checked: 1 });
const of = (severity: DoctorSeverity, name: DoctorLayer = 'warehouse') => ({ severity, layer: name });

describe('verdict and counts (OD.6)', () => {
  it('counts findings by severity', () => {
    expect(countFindings([of('breaking'), of('degraded'), of('degraded'), of('info')])).toEqual({
      breaking: 1,
      degraded: 2,
      inconclusive: 0,
      info: 1,
    });
    expect(countFindings([])).toEqual(emptyCounts());
  });

  it('returns a new zero object each time', () => {
    emptyCounts().breaking += 1;

    expect(emptyCounts().breaking).toBe(0);
  });

  it.each<[string, Partial<Record<DoctorSeverity, number>>, string, string]>([
    ['nothing', {}, 'healthy', 'needs_attention'],
    ['info only', { info: 3 }, 'healthy', 'needs_attention'],
    ['a degraded finding', { degraded: 1 }, 'needs_attention', 'needs_attention'],
    ['a breaking finding with others', { breaking: 1, degraded: 2, inconclusive: 3, info: 4 }, 'needs_treatment', 'needs_treatment'],
  ])('judges %s, without and with a gap', (_name, over, without, withGap) => {
    expect(verdictOf(counts(over), false)).toBe(without);
    expect(verdictOf(counts(over), true)).toBe(withGap);
  });

  it.each<DoctorLayerStatus>(['inconclusive', 'skipped'])('has a gap for a layer with status %s, whatever its findings', (status) => {
    const layers = [layer('verified_queries', status), layer('warehouse', 'ok')];

    expect(hasGap(layers, [])).toBe(true);
    expect(hasGap(layers, [of('info', 'verified_queries')])).toBe(true);
    expect(hasGap(layers, [of('inconclusive', 'verified_queries')])).toBe(true);
  });

  it.each<DoctorLayerStatus>(['ok', 'issues'])('has a gap for status %s only with an inconclusive finding', (status) => {
    const layers = [layer('warehouse', status)];

    expect(hasGap(layers, [])).toBe(false);
    expect(hasGap(layers, [of('breaking'), of('degraded'), of('info')])).toBe(false);
    expect(hasGap(layers, [of('breaking'), of('inconclusive')])).toBe(true);
  });

  it('judges stale full results by whether they held known failures (#614)', () => {
    const noted = (note: string) => hasGap([{ ...layer('semantic_model', 'ok'), notes: [note] }], []);

    expect(noted('full_results_stale')).toBe(false);
    expect(noted('full_results_stale:2')).toBe(true);
    expect(verdictOf(emptyCounts(), noted('full_results_stale'))).toBe('healthy');
    expect(verdictOf(emptyCounts(), noted('full_results_stale:1'))).toBe('needs_attention');
  });

  it('takes the count of never checked elements for information (#627)', () => {
    const noted = (...notes: string[]) => hasGap([{ ...layer('semantic_model', 'ok'), notes }], []);

    expect(noted('stored_checks_not_run:12')).toBe(false);
    expect(noted('stored_checks_not_run:12', 'full_results_stale')).toBe(false);
    expect(noted('stored_checks_not_run:12', 'full_results_stale:2')).toBe(true);
    expect(noted('stored_checks_not_run_too:12')).toBe(true);
  });

  it('gives each layer the counts of its own open findings', () => {
    const results = layerResults(
      [{ ...layer('warehouse', 'issues'), notes: ['types_not_compared:2'] }, layer('semantic_model', 'ok')],
      [of('breaking'), of('breaking'), of('info', 'semantic_model')],
    );

    expect(results).toEqual([
      { layer: 'warehouse', status: 'issues', checked: 1, notes: ['types_not_compared:2'], openFindings: counts({ breaking: 2 }) },
      { layer: 'semantic_model', status: 'ok', checked: 1, openFindings: counts({ info: 1 }) },
    ]);
  });

  it('counts each affected concept once', () => {
    expect(countAffectedConcepts([{ concepts: ['Order', 'Store'] }, { concepts: ['Order'] }, { concepts: [] }])).toBe(2);
  });
});
