import {
  Affects,
  DoctorFindingCode,
  DoctorLayer,
  DoctorSeverity,
  DoctorSubject,
  RawFinding,
  Ref,
  doctorSubject,
  emptyAffects,
} from '../doctor.types';
import { findingFingerprint } from '../fingerprint';
import { foldFindings } from '../fold-findings';

type Finding = RawFinding & { fingerprint: string };

const ref = (key: string): Ref => ({ kind: 'field', key, name: key });
const affecting = (over: Partial<Record<keyof Affects, string[]>>): Affects => {
  const affects = emptyAffects();
  for (const [list, keys] of Object.entries(over)) affects[list as keyof Affects] = keys!.map(ref);
  return affects;
};

function finding(
  code: DoctorFindingCode,
  subject: DoctorSubject,
  over: { severity?: DoctorSeverity; layer?: DoctorLayer; affects?: Affects; datasets?: string[] } = {},
): Finding {
  return {
    code,
    subject,
    severity: over.severity ?? 'breaking',
    layer: over.layer ?? 'warehouse',
    concepts: [],
    affects: over.affects ?? emptyAffects(),
    evidence: over.datasets ? { datasets: over.datasets } : {},
    fingerprint: findingFingerprint({ code, subject }),
  };
}

const causedBy = (findings: Finding[]) => foldFindings(findings).map((f) => f.causedBy);

const removed = (column: string, affects: Affects) => finding('column_removed', doctorSubject.column('orders', column), { affects });

describe('foldFindings (OD.6)', () => {
  it.each<[string, keyof Affects, DoctorSubject]>([
    ['field', 'fields', doctorSubject.field('orders', 'total')],
    ['value index field', 'valueIndexFields', doctorSubject.field('orders', 'status')],
    ['relationship', 'relationships', doctorSubject.relationship('orders_to_stores')],
    ['metric', 'metrics', doctorSubject.metric('revenue')],
    ['concept', 'concepts', doctorSubject.concept('Order')],
    ['verified query', 'verifiedQueries', doctorSubject.verifiedQuery('q1')],
  ])('folds a %s that the root affects', (_name, list, subject) => {
    const root = removed('store_id', affecting({ [list]: [subject.key] }));
    const child = finding('metric_check_failed', subject, { severity: 'degraded', layer: 'semantic_model' });

    expect(causedBy([child, root])).toEqual([root.fingerprint, null]);
  });

  it('matches the affects list of the subject kind, not any list with the same key', () => {
    const root = removed('store_id', affecting({ metrics: ['same_name'] }));
    const relationship = finding('relationship_check_failed', doctorSubject.relationship('same_name'), {
      severity: 'degraded',
      layer: 'semantic_model',
    });

    expect(causedBy([root, relationship])).toEqual([null, null]);
  });

  it('keeps the input order and does not change the input', () => {
    const root = removed('store_id', affecting({ relationships: ['r'] }));
    const child = finding('relationship_check_failed', doctorSubject.relationship('r'), { severity: 'degraded' });
    const input = [child, root];

    const out = foldFindings(input);

    expect(out.map((f) => f.code)).toEqual(['relationship_check_failed', 'column_removed']);
    expect(input[0]).not.toHaveProperty('causedBy');
  });

  it.each<DoctorSeverity>(['degraded', 'inconclusive', 'info'])('takes no %s finding as a cause', (severity) => {
    const root = finding('column_type_changed', doctorSubject.column('orders', 'x'), { severity, affects: affecting({ metrics: ['m'] }) });
    const child = finding('metric_check_failed', doctorSubject.metric('m'), { severity: 'degraded' });

    expect(causedBy([root, child])).toEqual([null, null]);
  });

  it('folds what is reported on a dataset of a removed table', () => {
    const table = finding('table_removed', doctorSubject.table('bench.orders', 'orders'), { datasets: ['orders', 'orders_copy'] });
    const children = [
      finding('computed_field_unresolved', doctorSubject.field('orders', 'f'), { layer: 'semantic_model' }),
      finding('model_rule_broken', doctorSubject.dataset('orders_copy'), { layer: 'semantic_model' }),
      finding('model_rule_broken', doctorSubject.dataset('stores'), { layer: 'semantic_model' }),
    ];

    expect(causedBy([table, ...children])).toEqual([null, table.fingerprint, table.fingerprint, null]);
  });

  it('never folds a breaking warehouse finding', () => {
    const table = finding('table_removed', doctorSubject.table('bench.orders', 'orders'), { datasets: ['orders'] });
    const column = finding('column_removed', doctorSubject.column('orders', 'store_id'));

    expect(causedBy([table, column])).toEqual([null, null]);
  });

  it('prefers a removed table, then a removed column, a changed type, another code, then the subject key', () => {
    const metric = finding('metric_unresolved', doctorSubject.metric('m'), { layer: 'semantic_model' });
    const affects = affecting({ metrics: ['m'] });
    const table = finding('table_removed', doctorSubject.table('z.z'), { affects });
    const columnB = removed('b', affects);
    const columnA = removed('a', affects);
    const type = finding('column_type_changed', doctorSubject.column('orders', 'a'), { affects });
    const other = finding('model_rule_broken', doctorSubject.dataset('a'), { layer: 'semantic_model', affects });
    const causeOfMetric = (causes: Finding[]) => foldFindings([metric, ...causes])[0].causedBy;

    expect(causeOfMetric([other, type, columnA, table])).toBe(table.fingerprint);
    expect(causeOfMetric([other, type, columnB, columnA])).toBe(columnA.fingerprint);
    expect(causeOfMetric([other, type])).toBe(type.fingerprint);
    expect(causeOfMetric([other])).toBe(other.fingerprint);
  });

  it('names only a root that is not folded itself', () => {
    const root = removed('store_id', affecting({ fields: ['orders.f'] }));
    const middle = finding('computed_field_unresolved', doctorSubject.field('orders', 'f'), {
      layer: 'semantic_model',
      affects: affecting({ metrics: ['m'] }),
    });
    const leaf = finding('metric_check_failed', doctorSubject.metric('m'), { severity: 'degraded', layer: 'semantic_model' });

    // The root does not affect the metric, and the finding that does is folded: the metric stands alone
    expect(causedBy([root, middle, leaf])).toEqual([null, root.fingerprint, null]);
  });

  it('ends a circle with the preferred finding as the root, whatever the order', () => {
    const a = finding('computed_field_unresolved', doctorSubject.field('d', 'a'), {
      layer: 'semantic_model',
      affects: affecting({ fields: ['d.b'] }),
    });
    const b = finding('computed_field_unresolved', doctorSubject.field('d', 'b'), {
      layer: 'semantic_model',
      affects: affecting({ fields: ['d.a'] }),
    });

    expect(causedBy([a, b])).toEqual([null, a.fingerprint]);
    expect(causedBy([b, a])).toEqual([a.fingerprint, null]);
  });

  it('never folds a finding under itself', () => {
    const self = finding('computed_field_unresolved', doctorSubject.field('d', 'a'), {
      layer: 'semantic_model',
      affects: affecting({ fields: ['d.a'] }),
    });

    expect(causedBy([self])).toEqual([null]);
  });
});
