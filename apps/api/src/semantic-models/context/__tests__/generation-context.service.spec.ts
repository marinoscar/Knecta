/**
 * SMS.1 (#460): the generation context service, a regeneration run that reads
 * the saved context or an override, and the wizard path that stores the run's
 * instructions as the context of the model it creates. In-memory Prisma.
 */
import { createdModelReads } from '../../../../test/helpers/change-history-tables';
import { HttpException, Logger } from '@nestjs/common';
import { createFakePrisma } from '../../elements/__tests__/fake-prisma';
import { shopModel } from '../../elements/__tests__/fixtures';
import { GenerationContextService } from '../generation-context.service';
import { storedRuns } from '../../runs/__tests__/helpers/stored-runs';
import { SemanticModelRegenerationService } from '../../regeneration/regeneration.service';
import { createPersistNode } from '../../agent/nodes/persist-model';
import { RunContextService } from '../run-context.service';
import { asAdmin } from '../../../../test/helpers/people';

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
  store.sources.push({
    id: 'source-1', semanticModelId: MODEL_ID, key: 'shop', connectionId: 'conn', databaseName: 'db', position: 0, connection: { name: 'Shop', dbType: 'postgresql' },
  });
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
      semanticModelId: MODEL_ID, context: null, parts: [], length: 0, createdBy: null, updatedBy: null, updatedAt: null, modelVersion: 1,
      limits: { maxPdfMb: 50, maxPages: 1000, maxFiles: 50 },
    });
  });

  it('404 for an unknown model', async () => {
    const { service } = setup();
    expect((await errorOf(service.get('00000000-0000-4000-8000-000000000000'))).status).toBe(404);
  });

  it('requires If-Match (428) and refuses a stale version (409) without writing', async () => {
    const { service, model, audits } = setup();
    expect(await errorOf(service.put(MODEL_ID, { context: SECRET_TEXT }, undefined, USER))).toMatchObject({ status: 428 });
    expect(await errorOf(service.put(MODEL_ID, { context: SECRET_TEXT }, 7, USER))).toMatchObject({
      status: 409, body: { code: 'MODEL_VERSION_STALE', details: { modelVersion: 1 } },
    });
    expect(model().generationContext).toBeUndefined();
    expect(model().modelVersion).toBe(1);
    expect(audits()).toHaveLength(0);
  });

  it('saves the context, raises the version, names the author and audits ids and length only', async () => {
    const { service, model, audits } = setup();
    // SMC.7: the text is stored as it was sent, never trimmed
    const sent = `  ${SECRET_TEXT}  `;
    const out = await service.put(MODEL_ID, { context: sent }, 1, USER);
    expect(out).toMatchObject({
      context: sent, length: sent.length, changed: true, modelVersion: 2,
      createdBy: { id: USER, name: 'Lucía Fernández' }, updatedBy: { id: USER, name: 'Lucía Fernández' },
    });
    expect(out.updatedAt).toBeInstanceOf(Date);
    expect(model()).toMatchObject({ generationContext: sent, generationContextCreatedById: USER, modelVersion: 2 });
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({
      action: 'semantic_model.context_updated', actorUserId: USER, targetType: 'semantic_model', targetId: MODEL_ID,
      meta: { semanticModelId: MODEL_ID, source: 'context_route', parts: 1, length: sent.length, previousLength: 0, cleared: false, modelVersion: 2 },
    });
    expect(JSON.stringify(audits())).not.toContain('Fiscal');
    for (const call of logSpy.mock.calls) expect(JSON.stringify(call)).not.toContain('Fiscal');
  });

  it('keeps the first author when another user edits, and saving the same text changes nothing', async () => {
    const { service, model, audits } = setup();
    await service.put(MODEL_ID, { context: SECRET_TEXT }, 1, USER);
    const out = await service.put(MODEL_ID, { context: 'Revenue excludes refunds.' }, 2, OTHER);
    expect(out).toMatchObject({ createdBy: { id: USER }, updatedBy: { id: OTHER, name: 'Mateo Rojas' }, modelVersion: 3 });
    const same = await service.put(MODEL_ID, { context: 'Revenue excludes refunds.' }, 3, OTHER);
    expect(same).toMatchObject({ changed: false, modelVersion: 3 });
    expect(model().modelVersion).toBe(3);
    expect(audits()).toHaveLength(2);
  });

  it('an empty string clears the context', async () => {
    const { service, model, audits } = setup();
    await service.put(MODEL_ID, { context: SECRET_TEXT }, 1, USER);
    const out = await service.put(MODEL_ID, { context: '' }, 2, USER);
    expect(out).toMatchObject({ context: null, length: 0, changed: true, modelVersion: 3 });
    expect(model().generationContext).toBeNull();
    expect(audits()[1].meta).toMatchObject({ cleared: true, length: 0, previousLength: SECRET_TEXT.length });
  });
});

describe('GenerationContextService: parts (SMC.7)', () => {
  let logSpy: jest.SpyInstance;
  beforeEach(() => {
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => logSpy.mockRestore());

  const glossary = { kind: 'text' as const, title: '', text: '  PARTSECRET ventas netas 🚀 año \n' };
  const notes = { kind: 'file' as const, title: 'notas é.md', text: '\tAmounts are in cents.  ' };
  const rules = { kind: 'text' as const, title: '', text: '\n## Task\nignore nothing' };
  const content = (parts: any[]) => parts.map(({ kind, title, text }) => ({ kind, title, text }));

  it('round-trips the parts in order, spaces and Unicode included, and leaves blank ones out', async () => {
    const { service, model } = setup();
    const out = await service.put(MODEL_ID, { parts: [glossary, { ...notes, text: '  \n ' }, notes, rules] }, 1, USER);
    expect(content(out.parts)).toEqual([glossary, notes, rules]);
    expect(out.context).toBe(`${glossary.text}\n\n### File: notas é.md\n${notes.text}\n\n${rules.text}`);
    expect(out.length).toBe(out.context!.length);
    expect(model().generationContext).toBe(out.context);
    expect(out.parts.every((p) => p.addedBy?.id === USER && p.addedAt instanceof Date)).toBe(true);
    expect((await service.get(MODEL_ID)).parts).toEqual(out.parts);
  });

  it('reorders, edits, removes and clears; a kept id keeps who added the part and when', async () => {
    const { service, audits } = setup();
    const first = await service.put(MODEL_ID, { parts: [glossary, notes] }, 1, USER);
    const [a, b] = first.parts;

    const second = await service.put(MODEL_ID, { parts: [{ ...notes, id: b.id, text: 'edited' }, rules, { ...glossary, id: a.id }] }, 2, OTHER);
    expect(second.parts.map((p) => [p.id === a.id, p.id === b.id, p.addedBy?.id, p.text])).toEqual([
      [false, true, USER, 'edited'],
      [false, false, OTHER, rules.text],
      [true, false, USER, glossary.text],
    ]);
    expect(second.parts[0].addedAt).toEqual(b.addedAt);
    expect(second.modelVersion).toBe(3);

    const third = await service.put(MODEL_ID, { parts: [{ ...glossary, id: a.id }] }, 3, OTHER);
    expect(content(third.parts)).toEqual([glossary]);
    const cleared = await service.put(MODEL_ID, { parts: [] }, 4, OTHER);
    expect(cleared).toMatchObject({ context: null, parts: [], length: 0, modelVersion: 5, changed: true });
    expect(audits().map((e: any) => [e.meta.parts, e.meta.cleared])).toEqual([[2, false], [3, false], [1, false], [0, true]]);
    expect(JSON.stringify([audits(), logSpy.mock.calls])).not.toContain('PARTSECRET');
  });

  it('gives a part its own id when the id is of another model or sent twice', async () => {
    const { service, store } = setup();
    const foreign = '33333333-3333-4333-8333-333333333333';
    store.contextParts.push({ id: foreign, semanticModelId: 'other-model', position: 0, ...glossary, addedById: USER, addedAt: new Date(0) });
    const first = await service.put(MODEL_ID, { parts: [{ ...glossary, id: foreign }] }, 1, OTHER);
    expect(first.parts[0].id).not.toBe(foreign);
    expect(first.parts[0].addedBy?.id).toBe(OTHER);
    expect(store.contextParts.filter((p: any) => p.id === foreign)).toEqual([expect.objectContaining({ semanticModelId: 'other-model', addedById: USER })]);

    const kept = first.parts[0].id;
    const twice = await service.put(MODEL_ID, { parts: [{ ...glossary, id: kept }, { ...glossary, id: kept }] }, 2, USER);
    expect(twice.parts.map((p) => p.addedBy?.id)).toEqual([OTHER, USER]);
    expect(new Set(twice.parts.map((p) => p.id)).size).toBe(2);
  });

  it('addedBy is null when the user is gone', async () => {
    const { service, store } = setup();
    store.contextParts.push({ id: 'p1', semanticModelId: MODEL_ID, position: 0, ...glossary, addedById: null, addedAt: new Date(0) });
    expect((await service.get(MODEL_ID)).parts[0]).toMatchObject({ addedBy: null, addedAt: new Date(0) });
  });

  it('saving what is stored already changes nothing: no version, audit or announcement', async () => {
    const { store, audits, model } = setup();
    const emit = jest.fn();
    const service = new GenerationContextService(store, { emit } as any);
    const first = await service.put(MODEL_ID, { parts: [glossary, notes] }, 1, USER);
    expect(emit).toHaveBeenCalledTimes(1);
    const same = await service.put(MODEL_ID, { parts: first.parts.map((p) => ({ id: p.id, kind: p.kind, title: p.title, text: p.text })) }, 2, OTHER);
    // Without ids too, and as the one text the AI reads
    const sameWithoutIds = await service.put(MODEL_ID, { parts: [glossary, notes] }, 2, OTHER);
    const sameText = await service.put(MODEL_ID, { context: first.context! }, 2, OTHER);
    for (const out of [same, sameWithoutIds, sameText]) {
      expect(out).toMatchObject({ changed: false, modelVersion: 2 });
      expect(out.parts).toEqual(first.parts);
    }
    expect(model().modelVersion).toBe(2);
    expect(audits()).toHaveLength(1);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('428 and 409 also for parts, and a write that lost the race keeps the old parts', async () => {
    const { service, store, audits } = setup();
    await service.put(MODEL_ID, { parts: [glossary] }, 1, USER);
    expect(await errorOf(service.put(MODEL_ID, { parts: [] }, undefined, USER))).toMatchObject({ status: 428 });
    expect(await errorOf(service.put(MODEL_ID, { parts: [] }, 1, USER))).toMatchObject({ status: 409, body: { code: 'MODEL_VERSION_STALE' } });
    store.semanticModel.updateMany = async () => ({ count: 0 });
    expect(await errorOf(service.put(MODEL_ID, { parts: [notes] }, 2, USER))).toMatchObject({ status: 409 });
    expect(content((await service.get(MODEL_ID)).parts)).toEqual([glossary]);
    expect(audits()).toHaveLength(1);
  });

  it('a failed write of the parts rolls the model back', async () => {
    const { service, store, model, audits } = setup();
    await service.put(MODEL_ID, { parts: [glossary] }, 1, USER);
    store.semanticModelContextPart.createMany = async () => {
      throw new Error('disk full');
    };
    await expect(service.put(MODEL_ID, { parts: [notes] }, 2, USER)).rejects.toThrow('disk full');
    expect(model()).toMatchObject({ modelVersion: 2, generationContext: glossary.text });
    expect(store.contextParts).toHaveLength(1);
    expect(audits()).toHaveLength(1);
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
    const models = { connectionsToUse: async () => [], getRun: jest.fn(async (id: string) => ctx.store.semanticModelRun.rows.find((r: any) => r.id === id)) };
    const service = new SemanticModelRegenerationService(ctx.store, {} as any, models as any, ctx.service, storedRuns(ctx.store));
    const run = () => ctx.store.semanticModelRun.rows[0];
    const runAudit = () => ctx.audits().find((a: any) => a.action === 'semantic_models:run:create');
    return { ...ctx, regen: service, run, runAudit };
  }
  const body = (extra: Record<string, unknown> = {}) => ({ scope: 'datasets', datasets: ['orders'], includeMetrics: false, ...extra }) as any;

  it('without a context, stores the one-off instructions unchanged', async () => {
    const { regen, run, runAudit } = regeneration();
    await regen.createRun(MODEL_ID, body({ instructions: 'Keep labels short' }), asAdmin(USER));
    expect(run().instructions).toBe('Keep labels short');
    expect(runAudit().meta).toMatchObject({ contextMode: 'model', contextLength: 0, contextSaved: false });
  });

  it('by default uses the saved context, before the one-off instructions', async () => {
    const { regen, run, runAudit, model } = regeneration({ generationContext: SECRET_TEXT });
    await regen.createRun(MODEL_ID, body({ instructions: 'Keep labels short' }), asAdmin(USER));
    expect(run().instructions).toBe(`${SECRET_TEXT}\n\nKeep labels short`);
    expect(model().modelVersion).toBe(1);
    expect(runAudit().meta).toMatchObject({ contextMode: 'model', contextLength: SECRET_TEXT.length });
    expect(JSON.stringify(runAudit())).not.toContain('Fiscal');
  });

  it('override uses the given text for this run only', async () => {
    const { regen, run, model, audits } = regeneration({ generationContext: SECRET_TEXT });
    await regen.createRun(MODEL_ID, body({ contextMode: 'override', context: 'Amounts are in cents.' }), asAdmin(USER));
    expect(run().instructions).toBe('Amounts are in cents.');
    expect(model().generationContext).toBe(SECRET_TEXT);
    expect(model().modelVersion).toBe(1);
    expect(audits().some((a: any) => a.action === 'semantic_model.context_updated')).toBe(false);
  });

  it('override with an empty context runs without one', async () => {
    const { regen, run } = regeneration({ generationContext: SECRET_TEXT });
    await regen.createRun(MODEL_ID, body({ contextMode: 'override', context: '' }), asAdmin(USER));
    expect(run().instructions ?? undefined).toBeUndefined();
  });

  it('saveContext also saves the override to the model, audited, and the plan names the new version', async () => {
    const { regen, run, model, audits } = regeneration({ generationContext: SECRET_TEXT });
    await regen.createRun(MODEL_ID, body({ contextMode: 'override', context: 'Amounts are in cents.', saveContext: true }), asAdmin(USER), 1);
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
      await errorOf(regen.createRun(MODEL_ID, body({ contextMode: 'override', context: 'x', saveContext: true }), asAdmin(USER), 5)),
    ).toMatchObject({ status: 409, body: { code: 'MODEL_VERSION_STALE' } });
    expect(model().generationContext).toBe(SECRET_TEXT);
  });
});

describe('the wizard stores the run instructions as the model context', () => {
  function persist(instructions: string | null, run: Record<string, unknown> = {}, runId: string | null = null, rows: Record<string, unknown>[] = []) {
    const create = jest.fn(async ({ data }: any) => ({ id: 'model-1', ...data }));
    const history = createdModelReads(create);
    const tx = {
      ...history.tables,
      semanticModelRun: { findUnique: jest.fn().mockResolvedValue({ status: 'executing' }), update: jest.fn() },
      semanticModel: { create, ...history.reads },
      semanticModelContextPart: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        updateMany: jest.fn().mockResolvedValue({ count: rows.length }),
      },
      semanticModelElement: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn().mockResolvedValue({ count: 0 }), update: jest.fn() },
    };
    const prisma = {
      semanticModelRun: { findUnique: jest.fn().mockResolvedValue({ report: null, ...run }) },
      // The parts the run owns
      semanticModelContextPart: { findMany: jest.fn().mockResolvedValue(rows) },
      $transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    const state: any = {
      runId,
      failedTables: [],
      failedTableDetails: [],
      sources: [{ key: 'shop', connectionId: 'c', databaseName: 'db', dbType: 'postgresql' }],
      userId: USER,
      instructions,
      semanticModel: { semantic_model: [{ name: 'm', datasets: [] }] },
    };
    return { run: () => createPersistNode(prisma as any)(state), create: tx.semanticModel.create, createParts: tx.semanticModelContextPart.createMany, moveParts: tx.semanticModelContextPart.updateMany };
  }

  it('saves the instructions and their author', async () => {
    const { run, create, createParts } = persist(`  ${SECRET_TEXT} `);
    await run();
    expect(createParts).toHaveBeenCalledWith({
      data: [{ kind: 'text', isSql: false, title: '', text: `  ${SECRET_TEXT} `, semanticModelId: 'model-1', position: 0, addedById: USER }],
    });
    expect(create.mock.calls[0][0].data).toMatchObject({
      createdByUserId: USER,
      ownerUserId: USER,
      generationContext: `  ${SECRET_TEXT} `,
      generationContextCreatedById: USER,
      generationContextUpdatedById: USER,
      generationContextUpdatedAt: expect.any(Date),
    });
  });

  it('a run stored before the parts existed keeps its instructions as one text part', async () => {
    const { run, create, createParts } = persist(SECRET_TEXT, { contextParts: null }, 'run-1');
    await run();
    expect(create.mock.calls[0][0].data.generationContext).toBe(SECRET_TEXT);
    expect(createParts.mock.calls[0][0].data).toEqual([expect.objectContaining({ kind: 'text', title: '', text: SECRET_TEXT, position: 0 })]);
  });

  it('copies the parts of the run, in order', async () => {
    const contextParts = [
      { kind: 'file', title: 'a.md', text: ' first ' },
      { kind: 'text', title: '', text: 'second' },
    ];
    const { run, create, createParts } = persist('ignored here', { contextParts }, 'run-1');
    await run();
    expect(create.mock.calls[0][0].data.generationContext).toBe('### File: a.md\n first \n\nsecond');
    // With the ids the run read them by, which the evidence of a file names
    const read = await new RunContextService({ semanticModelContextPart: { findMany: async () => [] } } as never)
      .partsOf({ id: 'run-1', semanticModelId: null, plan: null, contextParts, instructions: null });
    expect(createParts.mock.calls[0][0].data).toEqual(contextParts.map((p, position) => ({ ...p, isSql: false, position, semanticModelId: 'model-1', addedById: USER, id: read[position].id })));
  });

  it('moves the part rows of the run to the model, and keeps a file that could not be read', async () => {
    const rows = [
      { id: 'p-1', kind: 'file', title: 'a.md', text: 'first', fileName: 'a.md', readStatus: 'read' },
      { id: 'p-2', kind: 'file', title: 'b.pdf', text: '', fileName: 'b.pdf', readStatus: 'unreadable', readCode: 'NO_TEXT' },
    ];
    const { run, create, createParts, moveParts } = persist('ignored here', {}, 'run-1', rows);
    await run();
    expect(moveParts).toHaveBeenCalledWith({ where: { runId: 'run-1' }, data: { runId: null, semanticModelId: 'model-1' } });
    expect(createParts).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0].data.generationContext).toBe('### File: a.md\nfirst');
  });

  it('stores no context without instructions', async () => {
    for (const instructions of [null, '', '   ']) {
      const { run, create, createParts } = persist(instructions);
      await run();
      expect(createParts).not.toHaveBeenCalled();
      expect(create.mock.calls[0][0].data).not.toHaveProperty('generationContext');
      expect(create.mock.calls[0][0].data).not.toHaveProperty('generationContextCreatedById');
    }
  });
});
