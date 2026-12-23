/** The steps of a treatment for findings only a full examination tests (OD.10, #578). */
import { describe, it, expect } from 'vitest';
import { treatmentSteps } from '../../../../components/ontologies/doctor/treatmentSteps';
import { treatmentText } from '../../../../components/ontologies/doctor/findingText';
import { finding } from './fixtures';

const relationship = { kind: 'relationship' as const, key: 'orders_to_customers' };
const rerun = { action: 'rerun_checkup' as const, params: {}, alternatives: [] };

describe('treatmentSteps after a full examination', () => {
  it('asks for a full examination to confirm', () => {
    const steps = treatmentSteps(
      finding({ code: 'relationship_orphan_rows', subject: relationship, treatment: { action: 'review_relationship', params: {}, alternatives: [] } }),
    );
    expect(steps.at(-1)).toMatchObject({ id: 'confirm', title: 'Run a full examination to confirm', body: expect.stringContaining('read-only queries on your warehouse') });
  });

  it('is one step, the full examination again, for what could not be checked', () => {
    const f = finding({ code: 'examination_incomplete', severity: 'inconclusive', subject: { kind: 'ontology', key: 'examination:semantic_model:over_limit' }, treatment: rerun });
    expect(treatmentSteps(f)).toEqual([expect.objectContaining({ title: 'Run the full examination again', body: expect.stringContaining('Only a full examination') })]);
    expect(treatmentText(rerun, f)).toBe('Run the full examination again.');
  });

  it('is still a quick check-up for a finding a quick one tests', () => {
    const f = finding({ code: 'table_unreadable', treatment: rerun });
    expect(treatmentSteps(f)).toEqual([expect.objectContaining({ title: 'Run the check-up again' })]);
    expect(treatmentText(rerun, f)).toBe('Run the check-up again.');
  });
});
