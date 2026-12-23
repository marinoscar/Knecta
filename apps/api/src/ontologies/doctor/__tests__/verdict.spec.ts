import { DoctorLayer, DoctorLayerStatus, DoctorLayerSummary, DoctorSeverity } from '../doctor.types';
import { countAffectedConcepts, countFindings, emptyCounts, hasUnreportedGap, layerResults, verdictOf } from '../verdict';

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

  it.each<[string, Partial<Record<DoctorSeverity, number>>, string]>([
    ['nothing', {}, 'healthy'],
    ['info only', { info: 3 }, 'healthy'],
    ['an inconclusive finding', { inconclusive: 1 }, 'needs_attention'],
    ['a degraded finding', { degraded: 1 }, 'needs_attention'],
    ['a breaking finding with others', { breaking: 1, degraded: 2, inconclusive: 3, info: 4 }, 'needs_treatment'],
  ])('judges %s', (_name, over, verdict) => {
    expect(verdictOf(counts(over))).toBe(verdict);
  });

  it('is never healthy with an unreported gap', () => {
    expect(verdictOf(counts(), true)).toBe('needs_attention');
    expect(verdictOf(counts({ info: 1 }), true)).toBe('needs_attention');
    expect(verdictOf(counts({ breaking: 1 }), true)).toBe('needs_treatment');
  });

  it.each<DoctorLayerStatus>(['inconclusive', 'skipped'])('reports a gap for status %s that no finding of the layer explains', (status) => {
    const layers = [layer('verified_queries', status), layer('warehouse', 'ok')];

    expect(hasUnreportedGap(layers, [])).toBe(true);
    // An inconclusive finding of another layer does not speak for this one
    expect(hasUnreportedGap(layers, [of('inconclusive', 'warehouse')])).toBe(true);
    expect(hasUnreportedGap(layers, [of('info', 'verified_queries')])).toBe(true);
    expect(hasUnreportedGap(layers, [of('inconclusive', 'verified_queries')])).toBe(false);
  });

  it.each<DoctorLayerStatus>(['ok', 'issues'])('reports no gap for status %s', (status) => {
    expect(hasUnreportedGap([layer('warehouse', status)], [])).toBe(false);
  });

  it('turns an unreported gap into needs_attention when nothing is open', () => {
    const layers = [layer('verified_queries', 'inconclusive')];

    expect(verdictOf(countFindings([]), hasUnreportedGap(layers, []))).toBe('needs_attention');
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
