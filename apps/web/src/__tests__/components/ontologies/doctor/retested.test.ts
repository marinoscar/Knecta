/** When a finding that a check-up no longer lists may be called treated. */
import { describe, it, expect } from 'vitest';
import { goneText, retestOf } from '../../../../components/ontologies/doctor/retested';
import type { DoctorRunSummary } from '../../../../services/ontologyDoctor';

const checkup = (over: Partial<DoctorRunSummary['layers'][number]>, tier: DoctorRunSummary['tier'] = 'quick') => ({
  tier,
  layers: [{ layer: 'warehouse' as const, status: 'ok' as const, checked: 1, ...over }],
});
const removed = { code: 'column_removed', layer: 'warehouse' } as const;
const typed = { code: 'column_type_changed', layer: 'warehouse' } as const;
const proof = { code: 'relationship_proof_failed', layer: 'semantic_model' } as const;
const dryRun = { code: 'verified_query_dry_run_failed', layer: 'verified_queries' } as const;

describe('retestOf', () => {
  it('is tested when the layer was examined, with or without other findings', () => {
    expect(retestOf(checkup({}), removed)).toBe('tested');
    expect(retestOf(checkup({ status: 'issues' }), removed)).toBe('tested');
  });

  it('reads "types not compared" for type changes only, unless the layer is inconclusive', () => {
    const notes = ['types_not_compared:3'];
    expect(retestOf(checkup({ status: 'issues', notes }), typed)).toBe('layer_incomplete');
    expect(retestOf(checkup({ status: 'issues', notes }), removed)).toBe('tested');
    expect(retestOf(checkup({ status: 'inconclusive', notes }), removed)).toBe('layer_incomplete');
  });

  it.each(['schemas_not_listed:1', 'dataset_without_table:2', 'a_note_of_later'])('is in doubt with the note %s', (note) => {
    expect(retestOf(checkup({ status: 'issues', notes: [note] }), removed)).toBe('layer_incomplete');
  });

  it('ignores stale full results for what a quick check-up tests', () => {
    const run = checkup({ layer: 'semantic_model', notes: ['full_results_stale'] });
    expect(retestOf(run, { code: 'metric_unresolved', layer: 'semantic_model' })).toBe('tested');
    expect(retestOf({ ...run, tier: 'full' }, proof)).toBe('layer_incomplete');
  });

  it('does not call a stored check treated while some elements have none', () => {
    const run = checkup({ layer: 'semantic_model', notes: ['stored_checks_not_run:2'] });
    for (const code of ['relationship_check_failed', 'metric_check_failed', 'relationship_check_inconclusive', 'metric_check_inconclusive'] as const) {
      expect(retestOf(run, { code, layer: 'semantic_model' })).toBe('not_checked');
      expect(retestOf(checkup({ layer: 'semantic_model' }), { code, layer: 'semantic_model' })).toBe('tested');
    }
    expect(retestOf(run, { code: 'metric_unresolved', layer: 'semantic_model' })).toBe('tested');
  });

  it('needs a full examination that finished for a full-examination finding', () => {
    expect(retestOf(checkup({ layer: 'semantic_model' }), proof)).toBe('needs_full');
    expect(retestOf(checkup({ layer: 'semantic_model' }, 'full'), proof)).toBe('tested');
    const unread = [{ code: 'examination_incomplete', layer: 'semantic_model' } as const];
    expect(retestOf(checkup({ layer: 'verified_queries' }, 'full'), dryRun, unread)).toBe('layer_incomplete');
  });
});

describe('goneText', () => {
  it('names the check-up that confirms it', () => {
    expect(goneText('tested', 'column_removed')).toContain('The treatment worked');
    expect(goneText('needs_full', 'relationship_proof_failed')).toContain('Only a full examination confirms it.');
    expect(goneText('not_checked', 'metric_check_failed')).toMatch(/not confirmed as treated.*A full examination tests them/);
    expect(goneText('layer_incomplete', 'relationship_proof_failed')).toContain('A full examination that examines the whole layer');
    expect(goneText('layer_incomplete', 'column_removed')).toContain('A check-up that examines the whole layer');
  });
});
