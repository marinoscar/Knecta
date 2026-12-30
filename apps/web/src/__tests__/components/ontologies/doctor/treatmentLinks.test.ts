import { describe, it, expect } from 'vitest';
import { DOCTOR_FINDING_CODES, type DoctorFinding, type DoctorFindingCode, type TreatmentAction, type TreatmentOption } from '../../../../services/ontologyDoctor';
import { SAME_RESULT } from '../../../../components/ontologies/doctor/doctorFeatures';
import { doctorPath, treatmentTarget, type TreatmentContext } from '../../../../components/ontologies/doctor/treatmentLinks';
import { addTablesLink, MAX_LINKED_TABLES, regenerateLink } from '../../../../components/semantic-models/regeneration/regenerationLinks';
import { finding, noAffects } from './fixtures';

/** The API's codes of the full tier (`FINDING_CATALOGUE`). */
const FULL: DoctorFindingCode[] = [
  'relationship_proof_failed',
  'relationship_orphan_rows',
  'relationship_proof_inconclusive',
  'metric_dry_run_failed',
  'metric_dry_run_inconclusive',
  'metric_null_for_groups',
  'verified_query_dry_run_failed',
  'verified_query_dry_run_inconclusive',
  'query_key_not_unique',
  'query_key_inconclusive',
  'examination_incomplete',
];

const ctx = (over: Partial<TreatmentContext> = {}): TreatmentContext => ({
  ontologyId: 'onto-1',
  semanticModelId: 'sm-1',
  hasPermission: () => true,
  ...over,
});

const column = finding({
  id: 'f-9',
  code: 'column_removed',
  subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt' },
  affects: { ...noAffects(), fields: [{ kind: 'field', key: 'orders.amount', name: 'amount' }] },
});

type Case = {
  params: TreatmentOption['params'];
  finding?: DoctorFinding;
  expected: { kind: 'link'; label: string; to: string } | { kind: 'action'; label: string; action: string } | { kind: 'copy'; label: string; text: string } | null;
  /** The permission it needs, in words. */
  needs?: string;
};

// A new action without a row here fails typecheck.
const CASES: Record<TreatmentAction, Case> = {
  remap_field: { params: {}, expected: { kind: 'link', label: 'See impact and treatment', to: '/ontologies/onto-1?section=doctor&finding=f-9' } },
  remove_field: { params: { dataset: 'orders', field: 'amount' }, expected: { kind: 'link', label: 'Open the field', to: '/semantic-models/sm-1/datasets?dataset=orders&field=orders.amount' }, needs: 'edit semantic models' },
  edit_field: { params: {}, expected: { kind: 'link', label: 'Open the field', to: '/semantic-models/sm-1/datasets?dataset=orders&field=orders.amount' }, needs: 'edit semantic models' },
  remove_dataset: { params: { dataset: 'orders' }, expected: { kind: 'link', label: 'Open the dataset', to: '/semantic-models/sm-1/datasets?dataset=orders' }, needs: 'edit semantic models' },
  edit_metric: { params: { metric: 'orders::net' }, expected: { kind: 'link', label: 'Edit net', to: '/semantic-models/sm-1/metrics?element=orders%3A%3Anet' }, needs: 'edit semantic models' },
  edit_model: { params: {}, expected: { kind: 'link', label: 'Edit the semantic model', to: '/semantic-models/sm-1/yaml' }, needs: 'edit semantic models' },
  regenerate_datasets: { params: { datasets: ['orders', 'clients'] }, expected: { kind: 'link', label: 'Regenerate orders and clients', to: '/semantic-models/sm-1/datasets?regenerate=orders&regenerate=clients' }, needs: 'generate semantic models' },
  add_tables: { params: { tables: ['public.a'] }, expected: { kind: 'link', label: 'Add the new table', to: '/semantic-models/sm-1?addTables=public.a' }, needs: 'generate semantic models' },
  review_relationship: { params: { relationship: 'o_to_c' }, expected: { kind: 'link', label: 'Review relationship', to: '/semantic-models/sm-1/relationships?element=o_to_c' }, needs: 'edit semantic models' },
  rebuild_ontology: { params: {}, expected: { kind: 'action', label: 'Rebuild ontology', action: 'rebuild_ontology' }, needs: 'edit ontologies' },
  open_concept_mapping: { params: { concept: 'Sales Order' }, expected: { kind: 'link', label: 'Open concept mapping', to: '/ontologies/onto-1?concept=Sales+Order&tab=data' }, needs: 'edit ontologies' },
  edit_verified_query: { params: { queryId: 'q-1' }, expected: { kind: 'link', label: 'Edit verified query', to: '/ontologies/onto-1?section=verified&query=q-1&edit=1' }, needs: 'edit ontologies' },
  revalidate_verified_query: { params: { queryId: 'q-1' }, expected: { kind: 'link', label: 'Open verified query', to: '/ontologies/onto-1?section=verified&query=q-1' }, needs: 'edit ontologies' },
  refresh_value_index: { params: {}, expected: { kind: 'action', label: 'Refresh stored values', action: 'refresh_value_index' }, needs: 'edit ontologies' },
  grant_read_access: { params: { statement: 'GRANT SELECT ON t TO <role>;' }, expected: { kind: 'copy', label: 'Copy the grant statement', text: 'GRANT SELECT ON t TO <role>;' } },
  // #676: done in the warehouse or in the query editor; without a dataset in its params there is nowhere to send the person
  change_query_input: { params: { reason: 'input_too_large', table: 'crm.accounts' }, expected: null },
  test_connection: { params: {}, expected: { kind: 'link', label: 'Open connections', to: '/connections' }, needs: 'test connections' },
  open_model_validation: { params: {}, expected: { kind: 'link', label: 'Open the semantic model', to: '/semantic-models/sm-1' }, needs: 'edit semantic models' },
  rerun_checkup: { params: {}, expected: { kind: 'action', label: 'Run check-up', action: 'rerun_checkup' }, needs: 'edit ontologies' },
  none: { params: {}, expected: null },
};

describe('treatmentTarget', () => {
  it.each(Object.entries(CASES) as [TreatmentAction, Case][])('%s has its label and address, and needs its permission', (action, c) => {
    const f = c.finding ?? column;
    expect(treatmentTarget({ action, params: c.params }, f, ctx())).toEqual({ button: c.expected, missing: null });
    expect(treatmentTarget({ action, params: c.params }, f, ctx({ hasPermission: () => false }))).toEqual(
      c.needs ? { button: null, missing: c.needs } : { button: c.expected, missing: null },
    );
  });

  it('opens the metric that is empty for some groups in its editor, and is confirmed by a full examination (#883)', () => {
    const f = finding({ code: 'metric_null_for_groups', severity: 'info', layer: 'semantic_model', subject: { kind: 'metric', key: 'orders::net' } });
    const option = { action: 'edit_metric' as const, params: { metric: 'orders::net' } };
    expect(treatmentTarget(option, f, ctx())).toEqual({
      button: { kind: 'link', label: 'Edit net', to: '/semantic-models/sm-1/metrics?element=orders%3A%3Anet' },
      missing: null,
    });
    expect(treatmentTarget(option, f, ctx({ hasPermission: () => false }))).toEqual({ button: null, missing: 'edit semantic models' });
  });

  it('never prints undefined when the params and evidence are missing', () => {
    const bare = finding({ subject: { kind: 'ontology', key: 'ontology' }, evidence: {} });
    for (const action of Object.keys(CASES) as TreatmentAction[]) {
      const { button } = treatmentTarget({ action, params: {} }, bare, ctx());
      expect(JSON.stringify(button)).not.toMatch(/undefined|"null"|=null/);
    }
  });

  it('leads from a query input to change to the dataset that has the query, when the treatment names it (#677)', () => {
    const option = { action: 'change_query_input' as const, params: { reason: 'input_type_not_supported', dataset: 'customer_support', table: 'dbo.support_tickets', column: 'location' } };
    expect(treatmentTarget(option, column, ctx())).toEqual({
      button: { kind: 'link', label: 'Open the dataset', to: '/semantic-models/sm-1/datasets?dataset=customer_support' },
      missing: null,
    });
    expect(treatmentTarget(option, column, ctx({ hasPermission: () => false }))).toEqual({ button: null, missing: 'edit semantic models' });
    // The dataset of the finding's subject is not the treatment's: no dataset in the params, no button
    expect(treatmentTarget({ ...option, params: { reason: 'input_too_large' } }, column, ctx()).button).toBeNull();
  });

  it('opens the remap dialog from the finding page, with the write permission', () => {
    const on = ctx({ onFindingPage: true });
    expect(treatmentTarget({ action: 'remap_field', params: { dataset: 'orders', field: 'amount', toColumn: 'total' } }, column, on).button).toEqual({
      kind: 'remap',
      label: 'Review and apply remap',
      remap: { fieldKey: 'orders.amount', column: 'amt', toColumn: 'total' },
    });
    // Two fields cannot be pointed at the same column.
    expect(treatmentTarget({ action: 'remap_field', params: { dataset: 'orders', fields: ['amount', 'net'], toColumn: 'total' } }, column, on).button).toEqual({
      kind: 'link',
      label: 'Open the dataset',
      to: '/semantic-models/sm-1/datasets?dataset=orders',
    });
    expect(treatmentTarget({ action: 'remap_field', params: {} }, column, { ...on, hasPermission: () => false }).missing).toBe('edit semantic models');
  });

  it('never opens the remap dialog from a past check-up: its button leads to the field', () => {
    const option = { action: 'remap_field' as const, params: { dataset: 'orders', field: 'amount', toColumn: 'total' } };
    const past = ctx({ onFindingPage: true, runId: 'run-0' });
    expect(treatmentTarget(option, column, past)).toEqual({
      button: { kind: 'link', label: 'Open the field', to: '/semantic-models/sm-1/datasets?dataset=orders&field=orders.amount' },
      missing: null,
    });
    expect(treatmentTarget(option, column, { ...past, hasPermission: () => false })).toEqual({ button: null, missing: 'edit semantic models' });
  });

  it('keeps the past check-up and the filter in "See impact and treatment"', () => {
    expect(treatmentTarget({ action: 'remap_field', params: {} }, column, ctx({ runId: 'run-0', severity: 'breaking' })).button).toEqual({
      kind: 'link',
      label: 'See impact and treatment',
      to: '/ontologies/onto-1?section=doctor&severity=breaking&run=run-0&finding=f-9',
    });
  });

  it('labels a data lake request as a request, and shows no button without a statement', () => {
    expect(treatmentTarget({ action: 'grant_read_access', params: { statement: 'Ask for read access.' } }, column, ctx()).button?.label).toBe('Copy the request');
    expect(treatmentTarget({ action: 'grant_read_access', params: {} }, column, ctx()).button).toBeNull();
  });

  it('keeps the addresses of regeneration links short', () => {
    const many = Array.from({ length: MAX_LINKED_TABLES + 1 }, (_, i) => `public.t${i}`);
    expect(addTablesLink('sm-1', many)).toBe('/semantic-models/sm-1?changes=1');
    expect(addTablesLink('sm-1', [])).toBe('/semantic-models/sm-1?changes=1');
    expect(regenerateLink('sm-1', [])).toBe('/semantic-models/sm-1/datasets');
    expect(doctorPath('o', { view: null, severity: 'info' })).toBe('/ontologies/o?section=doctor&severity=info');
  });
});

describe('treatmentTarget: a semantic model the reader has no access to (#1380)', () => {
  const hidden = (over: Partial<TreatmentContext> = {}) => ctx({ semanticModelId: undefined, ...over });
  const all = Object.entries(CASES) as [TreatmentAction, Case][];

  it.each(all)('%s leads to no model and names no permission the person may well hold', (action, c) => {
    const f = c.finding ?? column;
    for (const on of [hidden(), hidden({ onFindingPage: true }), hidden({ onFindingPage: true, runId: 'run-0' })]) {
      const target = treatmentTarget({ action, params: c.params }, f, on);
      expect(JSON.stringify(target)).not.toMatch(/semantic-models|undefined|semantic models/);
      expect(target.button?.kind).not.toBe('remap');
    }
  });

  it('keeps what belongs to the ontology or the connection', () => {
    expect(treatmentTarget({ action: 'rebuild_ontology', params: {} }, column, hidden()).button).toMatchObject({ action: 'rebuild_ontology' });
    expect(treatmentTarget({ action: 'open_concept_mapping', params: { concept: 'Order' } }, column, hidden()).button).toMatchObject({ kind: 'link' });
    expect(treatmentTarget({ action: 'test_connection', params: {} }, column, hidden()).button).toMatchObject({ to: '/connections' });
    expect(treatmentTarget({ action: 'rebuild_ontology', params: {} }, column, hidden({ hasPermission: () => false })).missing).toBe('edit ontologies');
  });
});

describe('treatmentTarget: add_tables of a model with several connections (#648)', () => {
  const link = (over: Partial<DoctorFinding>) => {
    const found = finding({ code: 'new_table', subject: { kind: 'table', key: 'sales.*', source: 'sales.*' }, ...over });
    const { button } = treatmentTarget({ action: 'add_tables', params: { tables: ['sales.returns', 'sales.targets'] } }, found, ctx());
    return button?.kind === 'link' ? button.to : null;
  };
  const PLAIN = '/semantic-models/sm-1?addTables=sales.returns&addTables=sales.targets';

  it('names no connection when the finding names none', () => {
    expect(link({ evidence: { count: 2 } })).toBe(PLAIN);
  });

  it('carries the connection of the finding', () => {
    expect(link({ subject: { kind: 'table', key: 'ops:sales.*', source: 'sales.*' }, evidence: { sourceKey: 'ops' } })).toBe(`${PLAIN}&source=ops`);
  });

  it('carries the database when the connection covers several, whatever its name holds', () => {
    const at = (database: string) => link({ subject: { kind: 'table', key: `lake/${database}:sales.*`, source: 'sales.*' }, evidence: { sourceKey: 'lake' } });
    expect(at('files')).toBe(`${PLAIN}&source=lake&database=files`);
    expect(new URLSearchParams(at('a/b:c')!.split('?')[1]).get('database')).toBe('a/b:c');
  });
});

describe('treatmentTarget: rerun_checkup by the tier that tests the finding', () => {
  const rerun = { action: 'rerun_checkup' as const, params: {} };
  const full = DOCTOR_FINDING_CODES.filter((code) => FULL.includes(code));

  it.each(full)('%s runs the full examination', (code) => {
    expect(treatmentTarget(rerun, finding({ code }), ctx())).toEqual({
      button: { kind: 'action', label: 'Run full examination', action: 'full_examination' },
      missing: null,
    });
    expect(treatmentTarget(rerun, finding({ code }), ctx({ hasPermission: () => false }))).toEqual({ button: null, missing: 'edit ontologies' });
  });

  it.each(DOCTOR_FINDING_CODES.filter((code) => !FULL.includes(code)))('%s runs the quick check-up', (code) => {
    expect(treatmentTarget(rerun, finding({ code }), ctx()).button).toEqual({ kind: 'action', label: 'Run check-up', action: 'rerun_checkup' });
  });

  it.each(Object.entries(SAME_RESULT).flatMap(([code, texts]) => Object.keys(texts).map((reason) => [code as DoctorFindingCode, reason] as const)))(
    '%s with %s offers no examination, which would end the same way',
    (code, reason) => {
      const f = finding({ code, evidence: { reason } });
      expect(treatmentTarget(rerun, f, ctx())).toEqual({ button: null, missing: null });
      expect(treatmentTarget(rerun, f, ctx({ hasPermission: () => false }))).toEqual({ button: null, missing: null });
      // With a reason that another run can change, the check-up that tests the code is offered
      expect(treatmentTarget(rerun, finding({ code, evidence: { reason: 'timeout' } }), ctx()).button).toMatchObject({
        action: FULL.includes(code) ? 'full_examination' : 'rerun_checkup',
      });
    },
  );

  it('knows every code of the full tier', () => {
    expect(full).toHaveLength(FULL.length);
  });
});

describe('a finding that names a connection (#648)', () => {
  const f = finding({ code: 'connection_unavailable', subject: { kind: 'ontology', key: 'ontology' }, evidence: { sourceKey: 'billing' } });
  const test = { action: 'test_connection' as const, params: {} };

  it('opens that connection, and the list while it is not known', () => {
    expect(treatmentTarget(test, f, ctx({ connection: { id: 'c 2', name: 'Billing lake', sourceKey: 'billing' } })).button).toEqual({
      kind: 'link',
      label: 'Open connection Billing lake',
      to: '/connections?connection=c+2',
    });
    expect(treatmentTarget(test, f, ctx({ connection: null })).button).toEqual({ kind: 'link', label: 'Open connections', to: '/connections' });
  });
});
