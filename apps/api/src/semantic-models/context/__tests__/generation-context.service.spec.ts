/**
 * SMS.1 (#460): the generation context service, a regeneration run that reads
 * the saved context or an override, and the wizard path that stores the run's
 * instructions as the context of the model it creates. In-memory Prisma.
 */
import { HttpException, Logger } from '@nestjs/common';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { shopModel } from '../../elements/__tests__/fixtures';
import { GenerationContextService } from '../generation-context.service';
import { SemanticModelRegenerationService } from '../../regeneration/regeneration.service';
import { createPersistNode } from '../../agent/nodes/persist-model';

const MODEL_ID = '123e4567-e89b-12d3-a456-4266141740aa';
const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SECRET_TEXT = 'Fiscal year starts in July; revenue excludes refunds.';

async function errorOf(p: Promise<unknown>): Promise<{ status: number; body: any }> {
  try {
    await p;
  } catch (e) {
    if (e instanceof HttpException) return { status: e.getStatus(), body: e.getResponse() };
    throw e;
  }
  throw new Error('expected an error');
}

function setup(extra: Record<string, unknown> = {}) {
  const store: any = createFakePrisma();
  store.user = {
    findMany: jest.fn(async ({ where }: any) =>
      [
        { id: USER, displayName: 'Lucía Fernández', providerDisplayName: null, email: 'lucia@example.test' },
        { id: OTHER, displayName: null, providerDisplayName: 'Mateo Rojas', email: 'mateo@example.test' },
      ].filter((u) => where.id.in.includes(u.id)),
    ),
  };
  store.semanticModel.rows.push({ id: MODEL_ID, name: 'shop', connectionId: 'conn', databaseName: 'db', model: shopModel(), modelVersion: 1, ...extra });
  const service = new GenerationContextService(store);
  return { store, service, model: () => store.semanticModel.rows[0], audits: () => store.auditEvent.rows };
}

describe('GenerationContextService', () => {
  let logSpy: jest.SpyInstance;
  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => logSpy.mockRestore());

  it('reads an empty context', async () => {
    const { service } = setup();
    expect(await service.get(MODEL_ID)).toEqual({
      semanticModelId: MODEL_ID, context: null, length: 0, createdBy: null, updatedBy: null, updatedAt: null, modelVersion: 1,
    });
  });

  it('404 for an unknown model', async () => {
    const { service } = setup();
    expect((await errorOf(service.get('00000000-0000-4000-8000-000000000000'))).status).toBe(404);
  });

  it('requires If-Match (428) and refuses a stale version (409) without writing', async () => {
    const { service, model, audits } = setup();
    expect(await errorOf(service.put(MODEL_ID, SECRET_TEXT, undefined, USER))).toMatchObject({ status: 428 });
    expect(await errorOf(service.put(MODEL_ID, SECRET_TEXT, 7, USER))).toMatchObject({
      status: 409, body: { code: 'MODEL_VERSION_STALE', details: { modelVersion: 1 } },
    });
    expect(model().generationContext).toBeUndefined();
    expect(model().modelVersion).toBe(1);
    expect(audits()).toHaveLength(0);
  });

  it('saves the context, raises the version, names the author and audits ids and length only', async () => {
    const { service, model, audits } = setup();
    const out = await service.put(MODEL_ID, `  ${SECRET_TEXT}  `, 1, USER);
    expect(out).toMatchObject({
      context: SECRET_TEXT, length: SECRET_TEXT.length, changed: true, modelVersion: 2,
      createdBy: { id: USER, name: 'Lucía Fernández' }, updatedBy: { id: USER, name: 'Lucía Fernández' },
    });
    expect(out.updatedAt).toBeInstanceOf(Date);
    expect(model()).toMatchObject({ generationContext: SECRET_TEXT, generationContextCreatedById: USER, modelVersion: 2 });
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({
      action: 'semantic_model.context_updated', actorUserId: USER, targetType: 'semantic_model', targetId: MODEL_ID,
      meta: { semanticModelId: MODEL_ID, source: 'context_route', length: SECRET_TEXT.length, previousLength: 0, cleared: false, modelVersion: 2 },
    });
    expect(JSON.stringify(audits())).not.toContain('Fiscal');
    for (const call of logSpy.mock.calls) expect(JSON.stringify(call)).not.toContain('Fiscal');
  });

  it('keeps the first author when another user edits, and saving the same text changes nothing', async () => {
    const { service, model, audits } = setup();
    await service.put(MODEL_ID, SECRET_TEXT, 1, USER);
    const out = await service.put(MODEL_ID, 'Revenue excludes refunds.', 2, OTHER);
    expect(out).toMatchObject({ createdBy: { id: USER }, updatedBy: { id: OTHER, name: 'Mateo Rojas' }, modelVersion: 3 });
    const same = await service.put(MODEL_ID, 'Revenue excludes refunds.', 3, OTHER);
    expect(same).toMatchObject({ changed: false, modelVersion: 3 });
    expect(model().modelVersion).toBe(3);
    expect(audits()).toHaveLength(2);
  });

  it('an empty string clears the context', async () => {
    const { service, model, audits } = setup();
    await service.put(MODEL_ID, SECRET_TEXT, 1, USER);
    const out = await service.put(MODEL_ID, '', 2, USER);
    expect(out).toMatchObject({ context: null, length: 0, changed: true, modelVersion: 3 });
    expect(model().generationContext).toBeNull();
    expect(audits()[1].meta).toMatchObject({ cleared: true, length: 0, previousLength: SECRET_TEXT.length });
  });
});

describe('regeneration runs read the generation context', () => {
  let logSpy: jest.SpyInstance;
  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => logSpy.mockRestore());

  function regeneration(extra: Record<string, unknown> = {}) {
    const ctx = setup(extra);
    const models = { getRun: jest.fn(async (id: string) => ctx.store.semanticModelRun.rows.find((r: any) => r.id === id)) };
    const service = new SemanticModelRegenerationService(ctx.store, {} as any, models as any, ctx.service);
    const run = () => ctx.store.semanticModelRun.rows[0];
    const runAudit = () => ctx.audits().find((a: any) => a.action === 'semantic_models:run:create');
    return { ...ctx, regen: service, run, runAudit };
  }
  const body = (extra: Record<string, unknown> = {}) => ({ scope: 'datasets', datasets: ['orders'], includeMetrics: false, ...extra }) as any;

  it('without a context, stores the one-off instructions unchanged', async () => {
    const { regen, run, runAudit } = regeneration();
    await regen.createRun(MODEL_ID, body({ instructions: 'Keep labels short' }), USER);
    expect(run().instructions).toBe('Keep labels short');
    expect(runAudit().meta).toMatchObject({ contextMode: 'model', contextLength: 0, contextSaved: false });
  });

  it('by default uses the saved context, before the one-off instructions', async () => {
    const { regen, run, runAudit, model } = regeneration({ generationContext: SECRET_TEXT });
    await regen.createRun(MODEL_ID, body({ instructions: 'Keep labels short' }), USER);
    expect(run().instructions).toBe(`${SECRET_TEXT}\n\nKeep labels short`);
    expect(model().modelVersion).toBe(1);
    expect(runAudit().meta).toMatchObject({ contextMode: 'model', contextLength: SECRET_TEXT.length });
    expect(JSON.stringify(runAudit())).not.toContain('Fiscal');
  });

  it('override uses the given text for this run only', async () => {
    const { regen, run, model, audits } = regeneration({ generationContext: SECRET_TEXT });
    await regen.createRun(MODEL_ID, body({ contextMode: 'override', context: 'Amounts are in cents.' }), USER);
    expect(run().instructions).toBe('Amounts are in cents.');
    expect(model().generationContext).toBe(SECRET_TEXT);
    expect(model().modelVersion).toBe(1);
    expect(audits().some((a: any) => a.action === 'semantic_model.context_updated')).toBe(false);
  });

  it('override with an empty context runs without one', async () => {
    const { regen, run } = regeneration({ generationContext: SECRET_TEXT });
    await regen.createRun(MODEL_ID, body({ contextMode: 'override', context: '' }), USER);
    expect(run().instructions ?? undefined).toBeUndefined();
  });

  it('saveContext also saves the override to the model, audited, and the plan names the new version', async () => {
    const { regen, run, model, audits } = regeneration({ generationContext: SECRET_TEXT });
    await regen.createRun(MODEL_ID, body({ contextMode: 'override', context: 'Amounts are in cents.', saveContext: true }), USER, 1);
    expect(run().instructions).toBe('Amounts are in cents.');
    expect(model()).toMatchObject({ generationContext: 'Amounts are in cents.', generationContextUpdatedById: USER, modelVersion: 2 });
    expect(run().plan.baseModelVersion).toBe(2);
    const contextAudit = audits().find((a: any) => a.action === 'semantic_model.context_updated');
    expect(contextAudit.meta).toMatchObject({ source: 'regeneration_run', length: 'Amounts are in cents.'.length });
    expect(JSON.stringify(audits())).not.toContain('cents');
  });

  it('a stale If-Match saves nothing', async () => {
    const { regen, model } = regeneration({ generationContext: SECRET_TEXT });
    expect(
      await errorOf(regen.createRun(MODEL_ID, body({ contextMode: 'override', context: 'x', saveContext: true }), USER, 5)),
    ).toMatchObject({ status: 409, body: { code: 'MODEL_VERSION_STALE' } });
    expect(model().generationContext).toBe(SECRET_TEXT);
  });
});

describe('the wizard stores the run instructions as the model context', () => {
  function persist(instructions: string | null) {
    const tx = {
      dataConnection: { findMany: jest.fn().mockResolvedValue([{ id: 'c', name: 'Shop' }]) },
      semanticModelRun: { findUnique: jest.fn().mockResolvedValue({ status: 'executing' }), update: jest.fn() },
      semanticModel: { create: jest.fn(async ({ data }: any) => ({ id: 'model-1', ...data })) },
      semanticModelElement: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn().mockResolvedValue({ count: 0 }), update: jest.fn() },
    };
    const prisma = {
      semanticModelRun: { findUnique: jest.fn().mockResolvedValue({ report: null }) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const state: any = {
      runId: null,
      connectionId: 'c',
      databaseName: 'db',
      userId: USER,
      instructions,
      semanticModel: { semantic_model: [{ name: 'm', datasets: [] }] },
    };
    return { run: () => createPersistNode(prisma as any)(state), create: tx.semanticModel.create };
  }

  it('saves the instructions and their author', async () => {
    const { run, create } = persist(`  ${SECRET_TEXT} `);
    await run();
    expect(create.mock.calls[0][0].data).toMatchObject({
      generationContext: SECRET_TEXT,
      generationContextCreatedById: USER,
      generationContextUpdatedById: USER,
      generationContextUpdatedAt: expect.any(Date),
    });
  });

  it('stores no context without instructions', async () => {
    for (const instructions of [null, '', '   ']) {
      const { run, create } = persist(instructions);
      await run();
      expect(create.mock.calls[0][0].data).not.toHaveProperty('generationContext');
      expect(create.mock.calls[0][0].data).not.toHaveProperty('generationContextCreatedById');
    }
  });
});
