/**
 * OD.11 (#579, epic #565): a run judged without its acknowledged findings. An
 * acknowledgement takes a finding out of the counts; it never turns something
 * that was not examined into healthy.
 */
import { DoctorLayer, DoctorLayerStatus, DoctorLayerSummary, DoctorSeverity } from '../doctor.types';
import { emptyCounts, hasGap, judgeRun } from '../verdict';

const counts = (over: Partial<Record<DoctorSeverity, number>> = {}) => ({ ...emptyCounts(), ...over });
const layer = (name: DoctorLayer, status: DoctorLayerStatus, notes?: string[]): DoctorLayerSummary => ({
  layer: name,
  status,
  checked: 1,
  ...(notes ? { notes } : {}),
});
const finding = (
  fingerprint: string,
  severity: DoctorSeverity,
  over: Partial<{ layer: DoctorLayer; concepts: string[]; causedBy: string | null }> = {},
) => ({ fingerprint, severity, layer: 'warehouse' as DoctorLayer, concepts: [] as string[], causedBy: null, ...over });
const acked =
  (...fingerprints: string[]) =>
  (fingerprint: string) =>
    fingerprints.includes(fingerprint);

describe('judging a run with acknowledgements (OD.11)', () => {
  const layers = [layer('warehouse', 'issues'), layer('semantic_model', 'issues')];
  const findings = [
    finding('break', 'breaking', { concepts: ['Order', 'Store'] }),
    finding('slow', 'degraded', { layer: 'semantic_model', concepts: ['Order'] }),
    finding('folded', 'breaking', { layer: 'semantic_model', concepts: ['Product'], causedBy: 'break' }),
  ];

  it('counts every root finding without an acknowledgement', () => {
    const judged = judgeRun(layers, findings);

    expect(judged).toMatchObject({ verdict: 'needs_treatment', counts: counts({ breaking: 1, degraded: 1 }), affectedConcepts: 2 });
    expect(judged.layers.map((l) => l.openFindings)).toEqual([counts({ breaking: 1 }), counts({ degraded: 1 })]);
  });

  it('leaves an acknowledged finding out of the verdict, the counts, the concepts and its layer', () => {
    const judged = judgeRun(layers, findings, acked('break'));

    expect(judged).toMatchObject({ verdict: 'needs_attention', counts: counts({ degraded: 1 }), affectedConcepts: 1 });
    expect(judged.layers.map((l) => l.openFindings)).toEqual([counts(), counts({ degraded: 1 })]);
    // The status of the layer is what was examined, not what is acknowledged
    expect(judged.layers.map((l) => l.status)).toEqual(['issues', 'issues']);
  });

  it('is healthy once every root is acknowledged; what they explain stays folded', () => {
    const judged = judgeRun(layers, findings, acked('break', 'slow'));

    expect(judged).toMatchObject({ verdict: 'healthy', counts: counts(), affectedConcepts: 0 });
  });

  it('changes nothing for a folded finding that is acknowledged on its own', () => {
    expect(judgeRun(layers, findings, acked('folded'))).toEqual(judgeRun(layers, findings));
  });

  it('changes neither its input nor the next judgement', () => {
    const before = JSON.parse(JSON.stringify({ layers, findings }));

    judgeRun(layers, findings, acked('break', 'slow'));

    expect({ layers, findings }).toEqual(before);
  });

  it('is healthy when only a breaking finding is acknowledged and everything was checked', () => {
    const judged = judgeRun([layer('warehouse', 'issues')], [finding('break', 'breaking')], acked('break'));

    expect(judged).toMatchObject({ verdict: 'healthy', counts: counts() });
  });

  it.each<[string, DoctorLayerStatus]>([
    ['connection_unavailable', 'inconclusive'],
    ['table_unreadable', 'inconclusive'],
    // A layer that also has a breaking or degraded finding
    ['table_unreadable', 'issues'],
    ['connection_unavailable', 'skipped'],
  ])('needs attention with an acknowledged %s in a layer with status %s, and counts nothing', (code, status) => {
    const judged = judgeRun([layer('warehouse', status)], [finding(code, 'inconclusive', { concepts: ['Order'] })], acked(code));

    expect(judged).toMatchObject({ verdict: 'needs_attention', counts: counts(), affectedConcepts: 0 });
    expect(judged.layers[0]).toMatchObject({ status, openFindings: counts() });
  });

  it('needs attention with an inconclusive finding folded under an acknowledged breaking root', () => {
    const all = [finding('break', 'breaking'), finding('unread', 'inconclusive', { layer: 'semantic_model', causedBy: 'break' })];
    const examined = [layer('warehouse', 'issues'), layer('semantic_model', 'issues')];

    expect(judgeRun(examined, all).verdict).toBe('needs_treatment');
    expect(judgeRun(examined, all, acked('break'))).toMatchObject({ verdict: 'needs_attention', counts: counts() });
    expect(judgeRun(examined, all, acked('break', 'unread')).verdict).toBe('needs_attention');
  });

  it.each<DoctorLayerStatus>(['ok', 'issues', 'inconclusive', 'skipped'])(
    'never becomes healthy over a gap note of a layer with status %s, however much is acknowledged',
    (status) => {
      const withGap = [layer('warehouse', status, ['types_not_compared:2'])];
      const all = [finding('break', 'breaking')];

      expect(hasGap(withGap, all)).toBe(true);
      expect(judgeRun(withGap, all, acked('break'))).toMatchObject({ verdict: 'needs_attention', counts: counts() });
    },
  );

  it('keeps needs_attention for an inconclusive layer that no finding reports', () => {
    const judged = judgeRun(
      [layer('warehouse', 'issues'), layer('verified_queries', 'inconclusive')],
      [finding('break', 'breaking')],
      acked('break'),
    );

    expect(judged.verdict).toBe('needs_attention');
  });

  it('reads the note full_results_stale as informative', () => {
    const note = 'full_results_stale';
    expect(hasGap([layer('warehouse', 'issues', [note])], [])).toBe(false);
    expect(judgeRun([layer('warehouse', 'issues', [note])], [finding('break', 'breaking')], acked('break')).verdict).toBe('healthy');
  });

  it.each([
    'schemas_not_listed',
    'dataset_without_table',
    'types_not_compared',
    'computed_fields_not_compared',
    'ontology_building',
    'build_state_unknown',
    'mappings_not_checked',
    'graph_check_skipped',
    'queries_catalog_unread',
    'queries_sql_unread',
    'queries_not_compared',
    'a_note_added_later',
    'full_results_stale_too',
    'full_results_stale:3',
  ])('reads the note %s as a gap, with and without a count', (note) => {
    expect(hasGap([layer('warehouse', 'ok', [note])], [])).toBe(true);
    expect(hasGap([layer('warehouse', 'ok', [`${note}:1`])], [])).toBe(true);
    expect(hasGap([layer('warehouse', 'ok', ['full_results_stale', note])], [])).toBe(true);
  });
});
