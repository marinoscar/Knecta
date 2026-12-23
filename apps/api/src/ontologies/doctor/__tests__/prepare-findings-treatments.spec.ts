/** OD.7 (#575): the treatment `prepareFindings` gives to each finding of a run. */
import { buildDependencyIndex, type DependencyInput } from '../dependency-index';
import { doctorSubject, emptyAffects, type RawFinding } from '../doctor.types';
import { NO_TREATMENT, prepareFindings } from '../prepare-findings';
import { buildTreatment, type TreatmentContext } from '../treatments';

const NOW = new Date('2026-12-21T10:00:00Z');
const BEFORE = new Date('2026-11-01T08:00:00Z');

const input: DependencyInput = {
  model: {
    semantic_model: [
      {
        name: 'm',
        datasets: [
          {
            name: 'customers',
            source: 'warehouse.crm.customers',
            fields: [{ name: 'region_code', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'region_code' }] } }],
          },
        ],
      },
    ],
  },
  dialect: 'postgresql',
  conceptMappings: [],
  verifiedQueries: [],
  valueIndexFields: [],
};

const context = (): TreatmentContext => ({ index: buildDependencyIndex(input), connection: { dbType: 'postgresql' } });

const removedColumn = (): RawFinding => ({
  code: 'column_removed',
  severity: 'breaking',
  layer: 'warehouse',
  subject: doctorSubject.column('customers', 'region_code', 'warehouse.crm.customers'),
  concepts: [],
  affects: { ...emptyAffects(), relationships: [{ kind: 'relationship', key: 'orders_to_regions', name: 'orders_to_regions' }] },
  evidence: { renameCandidates: ['sales_region'] },
});

const brokenRelationship = (): RawFinding => ({
  code: 'relationship_check_failed',
  severity: 'degraded',
  layer: 'semantic_model',
  subject: doctorSubject.relationship('orders_to_regions'),
  concepts: [],
  affects: emptyAffects(),
  evidence: { reason: 'join_empty' },
});

const unreadable = (reason: string): RawFinding => ({
  code: 'table_unreadable',
  severity: 'inconclusive',
  layer: 'warehouse',
  subject: doctorSubject.table('warehouse.crm.customers', 'customers'),
  concepts: [],
  affects: emptyAffects(),
  evidence: { reason, datasets: ['customers'] },
});

const prepare = (findings: RawFinding[], treatment: TreatmentContext | null, firstSeen = new Map<string, Date>()) =>
  prepareFindings({ findings, firstSeen, now: NOW, treatment });

describe('prepareFindings: treatments (OD.7)', () => {
  it('gives an unfolded finding the treatment of buildTreatment', () => {
    const [out] = prepare([removedColumn()], context());

    expect(out.causedBy).toBeNull();
    expect(out.treatment).toEqual(buildTreatment(removedColumn(), context()));
    expect(out.treatment).toMatchObject({ action: 'remap_field', params: { field: 'region_code', toColumn: 'sales_region' } });
    expect(out.treatment.alternatives.map((a) => a.action)).toEqual(['remove_field']);
  });

  it('gives a folded finding none, with its own empty objects, and treats only the cause', () => {
    const [cause, folded] = prepare([removedColumn(), brokenRelationship()], context());

    expect(folded.causedBy).toBe(cause.fingerprint);
    expect(folded.treatment).toEqual({ action: 'none', params: {}, alternatives: [] });
    expect(folded.treatment).not.toBe(NO_TREATMENT);
    expect(folded.treatment.params).not.toBe(NO_TREATMENT.params);
    expect(folded.treatment.alternatives).not.toBe(NO_TREATMENT.alternatives);
    expect(cause.treatment.action).toBe('remap_field');
  });

  it('treats the same finding on its own when nothing folds it', () => {
    const [out] = prepare([brokenRelationship()], context());

    expect(out.causedBy).toBeNull();
    expect(out.treatment).toEqual({ action: 'review_relationship', params: { relationship: 'orders_to_regions' }, alternatives: [] });
  });

  it('gives every finding none without a context, and still folds, identifies and dates them', () => {
    const first = prepare([removedColumn(), brokenRelationship()], null);
    const [cause, folded] = prepare([removedColumn(), brokenRelationship()], null, new Map([[first[0].fingerprint, BEFORE]]));

    for (const f of [cause, folded]) expect(f.treatment).toEqual({ action: 'none', params: {}, alternatives: [] });
    expect(cause.treatment.params).not.toBe(folded.treatment.params);
    expect(folded.causedBy).toBe(cause.fingerprint);
    expect(cause.firstSeenAt).toEqual(BEFORE);
    expect(folded.firstSeenAt).toEqual(NOW);
  });

  it('decides the treatment from the reason code, not from a message after it', () => {
    const [out] = prepare([unreadable('permission_denied: for relation customers')], context());

    expect(out.evidence.reason).toBe('permission_denied');
    expect(out.treatment.action).toBe('grant_read_access');
    expect(JSON.stringify(out.treatment)).not.toContain('for relation');
  });

  it('stores the role placeholder even when the context carries a user and a role', () => {
    const ctx = context();
    const connection = { dbType: 'postgresql', userName: 'lector_marta', role: 'ANALISTA' };

    const [out] = prepare([unreadable('permission_denied')], { ...ctx, connection });

    expect(out.treatment.params.statement).toContain('TO <role>;');
    expect(JSON.stringify(out.treatment)).not.toMatch(/lector_marta|ANALISTA/);
  });
});
