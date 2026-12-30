/**
 * SMC.7 (#642): the three forms of the context of a run body, as the joined
 * text of the run and its context part rows (#1340), and nothing of the text in the audit row or the log.
 */
import { Logger } from '@nestjs/common';
import { storedRuns } from '../runs/__tests__/helpers/stored-runs';
import { SemanticModelsService } from '../semantic-models.service';
import { asAdmin } from '../../../test/helpers/people';

const CONNECTION = '5a1b2c3d-0000-4000-8000-000000000001';
const body = { connectionId: CONNECTION, databaseName: 'db', selectedSchemas: ['s'], selectedTables: ['s.t'], name: 'n' };

function setup() {
  const create = jest.fn(async ({ data }: any) => ({ id: 'run-1', ...data }));
  const audit = jest.fn(async (_args: any) => ({}));
  const createParts = jest.fn(async (_args: any) => ({ count: 1 }));
  const prisma = {
    dataConnection: { findMany: jest.fn(async () => [{ id: CONNECTION, dbType: 'postgresql', lastTestResult: true }]) },
    semanticModel: { findMany: jest.fn(async () => []) },
    semanticModelRun: { create },
    semanticModelContextPart: { createMany: createParts, findMany: jest.fn(async () => []) },
    auditEvent: { create: audit },
  };
  return {
    service: new SemanticModelsService(prisma as any, undefined, undefined, undefined, storedRuns(prisma)),
    stored: () => create.mock.calls[0][0].data,
    audited: () => audit.mock.calls[0][0].data,
    createParts,
    /** The parts of the run, as its own rows (#1340). */
    parts: () => createParts.mock.calls[0][0].data,
  };
}

describe('the context of a new run (SMC.7)', () => {
  let log: jest.SpyInstance;
  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const long = `  RUNSECRET 🚀 ${'x'.repeat(200_000)} \n`;
  const clean = (audited: unknown) => {
    expect(JSON.stringify([audited, log.mock.calls])).not.toMatch(/RUNSECRET|xxxxxxxx/);
  };

  it('contextParts: blank ones left out, stored with the joined text the agent reads', async () => {
    const t = setup();
    const parts = [
      { kind: 'file' as const, title: 'a.md', text: long },
      { kind: 'text' as const, title: '', text: '   ' },
      { kind: 'text' as const, title: '', text: 'RUNSECRET two' },
    ];
    await t.service.createRun({ ...body, contextParts: parts }, asAdmin('u-1'));
    const joined = `### File: a.md\n${long}\n\nRUNSECRET two`;
    expect(t.parts()).toEqual([parts[0], parts[2]].map((p, position) => ({ ...p, isSql: false, position, runId: 'run-1', addedById: 'u-1' })));
    expect(t.stored()).not.toHaveProperty('contextParts');
    expect(t.stored().instructions).toBe(joined);
    expect(t.audited().meta).toMatchObject({ contextParts: 2, contextLength: joined.length });
    clean(t.audited());
  });

  it.each(['context', 'instructions'] as const)('%s: one text part, kept whole', async (key) => {
    const t = setup();
    await t.service.createRun({ ...body, [key]: long }, asAdmin('u-1'));
    expect(t.stored().instructions).toBe(long);
    expect(t.parts()).toEqual([{ kind: 'text', isSql: false, title: '', text: long, position: 0, runId: 'run-1', addedById: 'u-1' }]);
    expect(t.audited().meta).toMatchObject({ contextParts: 1, contextLength: long.length });
    clean(t.audited());
  });

  it.each([{}, { context: '  \n ' }, { contextParts: [] }])('without a context (%p) no parts are stored', async (extra) => {
    const t = setup();
    await t.service.createRun({ ...body, ...extra }, asAdmin('u-1'));
    expect(t.stored().instructions).toBeNull();
    expect(t.stored()).not.toHaveProperty('contextParts');
    expect(t.createParts).not.toHaveBeenCalled();
    expect(t.audited().meta).toMatchObject({ contextParts: 0, contextLength: 0 });
  });
});
