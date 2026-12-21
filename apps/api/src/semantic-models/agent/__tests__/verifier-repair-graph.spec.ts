/**
 * SMQ.9 (#317): the whole generation graph with a stubbed chat model and a
 * stubbed discovery service (no warehouse, no paid call): verify_model, the
 * single repair_model pass, and what reaches the run report, the element rows
 * and the logs.
 */
import { Logger } from '@nestjs/common';
import { runGeneration } from './helpers/generation-stubs';
import type { SemanticModelRunReport } from '../report/run-report';
import { routeAfterVerify } from '../graph';

const REL_CONTEXT = { source: 'database_constraint', confidence: 'high' };
const NEW_DESCRIPTION = 'Order lifecycle status: REPAIR-SENTINEL-41c7';
const REVIEW_MESSAGE = 'The status description does not say what the values mean';

function reportOf(prisma: any): SemanticModelRunReport & Record<string, any> {
  const calls = prisma.semanticModelRun.update.mock.calls;
  return calls[calls.length - 1][0].data.report;
}

function elementRows(prisma: any): any[] {
  return prisma.semanticModelElement.createMany.mock.calls.flatMap((c: any[]) => c[0].data);
}

function storedModel(prisma: any): any {
  return prisma.semanticModel.create.mock.calls[0][0].data.model;
}

function statusField(model: any): any {
  const orders = model.semantic_model[0].datasets.find((d: any) => d.name === 'orders');
  return orders.fields.find((f: any) => f.name === 'status');
}

const statusFinding = (suggestedFix: string | null = 'Say what each status value means') => ({
  elementKey: 'orders.status',
  kind: 'wrong_description',
  message: REVIEW_MESSAGE,
  suggestedFix,
});

describe('verify_model and repair_model (SMQ.9)', () => {
  let logged: string[];
  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(((message: any) => {
        logged.push(String(message));
      }) as any);
    }
  });
  afterEach(() => jest.restoreAllMocks());

  it('no findings: one verify pass, no repair, a clean report', async () => {
    const { prisma, llm, final } = await runGeneration(REL_CONTEXT);
    const report = reportOf(prisma);

    expect(llm.counts).toEqual({ verify_model: 1, repair_model: 0 });
    expect(final.semanticModelId).toBe('model-1');
    expect(report.outcome).toBe('completed');
    expect(report.review).toMatchObject({ ran: true, findings: [] });
    expect(report.review.passes).toEqual([
      expect.objectContaining({ pass: 1, reviewer: 'ran', calls: 1, groups: 1, reviewerFindings: 0, consistencyFindings: 0 }),
    ]);
    expect(report.repairs).toBeUndefined();
    expect(report.phases.filter((p) => ['verify_model', 'repair_model'].includes(p.name)).map((p) => [p.name, p.status])).toEqual([
      ['verify_model', 'done'],
    ]);
    // The reviewer reads element keys, never a sample value
    expect(llm.prompts.verify_model[0]).toContain('"key":"orders.status"');
    expect(llm.prompts.verify_model[0]).not.toContain('sample_data');
  });

  it('findings with one successful repair: the fix is applied in code and verified again', async () => {
    const { prisma, llm } = await runGeneration(REL_CONTEXT, {
      verify: {
        verifier: [
          { findings: [statusFinding(), { elementKey: 'no_such_table', kind: 'other', message: 'x', suggestedFix: null }] },
          { findings: [] },
        ],
        repair: [{ edits: [{ elementKey: 'orders.status', description: NEW_DESCRIPTION, label: null, synonyms: ['state'], instructions: null, is_time: null }] }],
      },
    });
    const report = reportOf(prisma);

    expect(llm.counts).toEqual({ verify_model: 2, repair_model: 1 });
    // The repair prompt carries the finding and the suggested fix
    expect(llm.prompts.repair_model[0]).toContain('orders.status');
    expect(llm.prompts.repair_model[0]).toContain('Say what each status value means');

    const field = statusField(storedModel(prisma));
    expect(field.description).toBe(NEW_DESCRIPTION);
    expect(field.ai_context.synonyms).toEqual(['state']);
    expect(field.expression.dialects[0].expression).toBe('status');

    expect(report.outcome).toBe('completed');
    expect(report.repairs).toEqual({
      attempted: true,
      ran: true,
      applied: 1,
      notApplied: 0,
      dropped: 0,
      items: [{ elementKey: 'orders.status', elementKind: 'field', status: 'applied', fields: ['description', 'synonyms'] }],
    });
    expect(report.review.findings).toEqual([
      expect.objectContaining({ elementKey: 'orders.status', source: 'reviewer', status: 'repaired', pass: 1, hasSuggestedFix: true }),
    ]);
    // The suggested fix text never reaches the report
    expect(JSON.stringify(report)).not.toContain('Say what each status value means');
    expect(report.review.passes!.map((p) => [p.pass, p.reviewer, p.droppedFindings])).toEqual([
      [1, 'ran', 1],
      [2, 'ran', 0],
    ]);
    expect(report.phases.filter((p) => ['verify_model', 'repair_model'].includes(p.name)).map((p) => [p.name, p.status])).toEqual([
      ['verify_model', 'done'],
      ['repair_model', 'done'],
      ['verify_model', 'done'],
    ]);

    const row = elementRows(prisma).find((r) => r.kind === 'field' && r.key === 'orders.status');
    expect(row.reviewStatus).toBe('needs_review');
    expect(row.evidence.repair).toEqual({ applied: true, fields: ['description', 'synonyms'] });
    expect(row.evidence.review.findings).toEqual([
      { source: 'reviewer', kind: 'wrong_description', message: REVIEW_MESSAGE, status: 'repaired', pass: 1 },
    ]);
    expect(row.reasonCode).toBeNull();
  });

  it('findings left open: an edit outside the whitelist is not applied and no second verify runs', async () => {
    const { prisma, llm } = await runGeneration(REL_CONTEXT, {
      verify: {
        verifier: [{ findings: [statusFinding()] }],
        repair: [{ edits: [{ elementKey: 'orders.status', description: NEW_DESCRIPTION, expression: 'lower(status)', name: 'state' }] }],
      },
    });
    const report = reportOf(prisma);

    expect(llm.counts).toEqual({ verify_model: 1, repair_model: 1 });
    const field = statusField(storedModel(prisma));
    expect(field.name).toBe('status');
    expect(field.description).not.toBe(NEW_DESCRIPTION);
    expect(field.expression.dialects[0].expression).toBe('status');

    expect(report.repairs).toMatchObject({ attempted: true, ran: true, applied: 0, notApplied: 1 });
    expect(report.repairs!.items).toEqual([
      expect.objectContaining({ elementKey: 'orders.status', status: 'not_applied', reason: 'forbidden_property' }),
    ]);
    expect(report.review.findings).toEqual([expect.objectContaining({ elementKey: 'orders.status', status: 'open' })]);
    expect(report.phases.find((p) => p.name === 'repair_model')?.status).toBe('partial');

    const row = elementRows(prisma).find((r) => r.kind === 'field' && r.key === 'orders.status');
    expect(row.reviewStatus).toBe('needs_review');
    expect(row.reasonCode).toBe('review_wrong_description');
    expect(row.evidence.repair).toEqual({ applied: false, fields: ['description', 'expression', 'name'], reason: 'forbidden_property' });
  });

  it('the second verify never triggers a second repair', async () => {
    const { prisma, llm } = await runGeneration(REL_CONTEXT, {
      verify: {
        verifier: [
          { findings: [statusFinding()] },
          { findings: [{ elementKey: 'customers.name', kind: 'ambiguous_name', message: 'Unclear', suggestedFix: 'Rename the label' }] },
        ],
        repair: [{ edits: [{ elementKey: 'orders.status', description: NEW_DESCRIPTION, label: null, synonyms: null, instructions: null, is_time: null }] }],
      },
    });
    const report = reportOf(prisma);

    expect(llm.counts).toEqual({ verify_model: 2, repair_model: 1 });
    expect(report.review.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ elementKey: 'customers.name', status: 'open', pass: 2, hasSuggestedFix: true }),
        expect.objectContaining({ elementKey: 'orders.status', status: 'repaired', pass: 1 }),
      ]),
    );
    expect(report.repairs!.applied).toBe(1);
    const row = elementRows(prisma).find((r) => r.kind === 'field' && r.key === 'customers.name');
    expect(row.reviewStatus).toBe('needs_review');
    expect(row.reasonCode).toBe('review_ambiguous_name');
  });

  it('a reviewer error is recorded as skipped and the model is still saved', async () => {
    const { prisma, llm, final } = await runGeneration(REL_CONTEXT, {
      verify: { verifier: [new Error('provider down')] },
    });
    const report = reportOf(prisma);

    expect(final.semanticModelId).toBe('model-1');
    expect(llm.counts.repair_model).toBe(0);
    expect(report.outcome).toBe('completed_with_warnings');
    expect(report.review).toMatchObject({ ran: false, skippedReason: 'review_error', findings: [] });
    expect(report.review.passes![0]).toMatchObject({ reviewer: 'skipped', skippedReason: 'review_error', calls: 1, failedCalls: 1 });
    expect(report.phases.find((p) => p.name === 'verify_model')?.status).toBe('partial');
  });

  it('a repair error leaves the findings open and records the reason', async () => {
    const { prisma, llm } = await runGeneration(REL_CONTEXT, {
      verify: { verifier: [{ findings: [statusFinding()] }], repair: [new Error('timeout')] },
    });
    const report = reportOf(prisma);
    expect(llm.counts).toEqual({ verify_model: 1, repair_model: 1 });
    expect(report.repairs).toMatchObject({ attempted: true, ran: false, skippedReason: 'repair_error', applied: 0, notApplied: 1 });
    expect(report.review.findings).toEqual([expect.objectContaining({ elementKey: 'orders.status', status: 'open' })]);
    expect(report.phases.find((p) => p.name === 'repair_model')?.status).toBe('failed');
  });

  it('a model over the token budget skips the reviewer with the reason, without a call', async () => {
    const { prisma, llm } = await runGeneration(REL_CONTEXT, {
      generationSettings: { verifierTokenBudget: 10 },
      verify: { verifier: [{ findings: [statusFinding()] }] },
    });
    const report = reportOf(prisma);
    expect(llm.counts).toEqual({ verify_model: 0, repair_model: 0 });
    expect(report.review).toMatchObject({ ran: false, skippedReason: 'model_too_large' });
    expect(report.review.passes![0]).toMatchObject({ reviewer: 'skipped', calls: 0, groups: 1, groupsSkipped: 1 });
    expect(report.outcome).toBe('completed_with_warnings');
  });

  it('with the switch off only the structural and Ossie checks run', async () => {
    const { prisma, llm, final } = await runGeneration(REL_CONTEXT, {
      generationSettings: { verifierEnabled: false },
      verify: { verifier: [{ findings: [statusFinding()] }] },
    });
    const report = reportOf(prisma);
    expect(final.semanticModelId).toBe('model-1');
    expect(llm.counts).toEqual({ verify_model: 0, repair_model: 0 });
    expect(report.review).toEqual({ ran: false, skippedReason: 'verifier_disabled', findings: [] });
    expect(report.outcome).toBe('completed');
    expect(report.repairs).toBeUndefined();
    expect(report.phases.find((p) => p.name === 'verify_model')?.status).toBe('skipped');
    expect(elementRows(prisma).every((r) => !r.evidence?.review)).toBe(true);
  });

  it('logs hold keys and counts, never a description, a reviewer message or a suggested fix', async () => {
    await runGeneration(REL_CONTEXT, {
      verify: {
        verifier: [{ findings: [statusFinding()] }, { findings: [] }],
        repair: [{ edits: [{ elementKey: 'orders.status', description: NEW_DESCRIPTION, label: null, synonyms: null, instructions: null, is_time: null }] }],
      },
    });
    const text = logged.join('\n');
    expect(text).toMatch(/Repair of run run-1: 1 applied/);
    expect(text).not.toContain('REPAIR-SENTINEL');
    expect(text).not.toContain(REVIEW_MESSAGE);
    expect(text).not.toContain('Say what each status value means');
    expect(text).not.toContain('status column');
  });
});

describe('routeAfterVerify (SMQ.9)', () => {
  const open: any = { elementKey: 'orders.status', elementKind: 'field', source: 'reviewer', kind: 'other', message: 'm', suggestedFix: 'f', status: 'open', pass: 1 };
  const base: any = { semanticModel: {}, validation: { fatal: [], warnings: [], autoFixes: [] } };

  it('repairs once, on the first pass only, and only findings with a fix on a repairable element', () => {
    expect(routeAfterVerify({ ...base, verifyPasses: 1, repairAttempted: false, verifyFindings: [open] })).toBe('repair_model');
    expect(routeAfterVerify({ ...base, verifyPasses: 2, repairAttempted: true, verifyFindings: [open] })).toBe('persist_model');
    expect(routeAfterVerify({ ...base, verifyPasses: 2, repairAttempted: false, verifyFindings: [open] })).toBe('persist_model');
    expect(routeAfterVerify({ ...base, verifyPasses: 1, repairAttempted: true, verifyFindings: [open] })).toBe('persist_model');
    expect(routeAfterVerify({ ...base, verifyPasses: 1, verifyFindings: [{ ...open, suggestedFix: undefined }] })).toBe('persist_model');
    expect(routeAfterVerify({ ...base, verifyPasses: 1, verifyFindings: [{ ...open, elementKind: 'relationship' }] })).toBe('persist_model');
    expect(routeAfterVerify({ ...base, validation: { fatal: ['x'], warnings: [], autoFixes: [] }, verifyPasses: 1, verifyFindings: [open] })).toBe('fail_run');
  });
});
