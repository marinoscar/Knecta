/**
 * #638: creating a generation run from a `selection` of tables or from the
 * older one-connection body, and running it. The application runs with a
 * mocked Prisma; no warehouse and no model call.
 */
import { BadRequestException } from '@nestjs/common';
import request from 'supertest';
import { randomBytes, randomUUID } from 'crypto';
import { TestContext, createTestApp, closeTestApp } from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import { createMockContributorUser, authHeader } from '../helpers/auth-mock.helper';
import { createMockUserWithRelations } from '../fixtures/test-data.factory';
import { AgentService } from '../../src/semantic-models/agent/agent.service';
import { LlmService } from '../../src/llm/llm.service';

interface FakeConnection {
  id: string;
  name?: string;
  dbType: string;
  lastTestResult: boolean | null;
}

describe('Semantic model runs over sources (#638)', () => {
  let context: TestContext;
  let token: string;
  let userId: string;
  let connections: Map<string, FakeConnection>;
  let runs: Map<string, any>;
  /** The context part rows of the runs (#1340). */
  let parts: any[];

  const connection = (over: Partial<FakeConnection> = {}): string => {
    const value = { id: randomUUID(), dbType: 'postgresql', lastTestResult: true, ...over };
    connections.set(value.id, value);
    return value.id;
  };
  const ref = (connectionId: string, database: string, table = 'orders', schema = 'public') => ({ connectionId, database, schema, table });
  const legacy = (connectionId: string, selectedTables = ['public.orders', 'public.customers']) => ({
    connectionId,
    databaseName: 'ventas',
    selectedSchemas: ['public'],
    selectedTables,
    name: 'Ventas',
  });
  const post = (body: object) =>
    request(context.app.getHttpServer()).post('/api/semantic-models/runs').set(authHeader(token)).send(body);
  const stream = (id: string) =>
    request(context.app.getHttpServer()).post(`/api/semantic-models/runs/${id}/stream`).set(authHeader(token));
  const storedRows = () => context.prismaMock.semanticModelRun.create.mock.calls.map((c: any[]) => c[0].data);

  beforeAll(async () => {
    // A run starts only with a provider (#1370); no model is called
    process.env.OPENAI_API_KEY = randomBytes(32).toString('base64');
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  let working: jest.SpyInstance;
  afterEach(() => working.mockRestore());

  beforeEach(async () => {
    // A run starts with its request; here it works on until the test says otherwise
    working = jest.spyOn(AgentService.prototype, 'createAgentGraph').mockReturnValue(new Promise(() => undefined) as never);
    resetPrismaMock();
    setupBaseMocks();
    connections = new Map();
    runs = new Map();
    parts = [];
    const user = await createMockContributorUser(context);
    token = user.accessToken;
    userId = user.id;
    const prisma = context.prismaMock;
    prisma.dataConnection.findUnique.mockImplementation(async ({ where }: any) => connections.get(where.id) ?? null);
    prisma.dataConnection.findMany.mockImplementation(async ({ where, select }: any) =>
      [...connections.values()]
        .filter((c) => (where.AND ? where.AND[0] : where).id.in.includes(c.id))
        .map((c: any) => Object.fromEntries(Object.keys(select).map((column) => [column, c[column]]))),
    );
    prisma.semanticModelSource.findMany.mockResolvedValue([]);
    prisma.dataImport.findFirst.mockResolvedValue(null);
    prisma.auditEvent.create.mockResolvedValue({});
    prisma.semanticModelContextPart.createMany.mockImplementation(async ({ data }: any) => {
      parts.push(...data.map((part: any) => ({ id: randomUUID(), ...part })));
      return { count: data.length };
    });
    prisma.semanticModelContextPart.findMany.mockImplementation(async ({ where }: any) => parts.filter((p) => p.runId === where.runId));
    // The sections of the parts (#1338) are no matter of this spec
    prisma.semanticModelContextPart.updateMany.mockResolvedValue({ count: 0 });
    prisma.semanticModelRun.create.mockImplementation(async ({ data }: any) => {
      const run = { id: randomUUID(), semanticModelId: null, createdAt: new Date(), updatedAt: new Date(), ...data };
      runs.set(run.id, run);
      return run;
    });
    prisma.semanticModelRun.findMany.mockResolvedValue([]);
    prisma.semanticModelRun.findUnique.mockImplementation(async ({ where }: any) => runs.get(where.id) ?? null);
    prisma.semanticModelRun.updateMany.mockImplementation(async ({ where, data }: any) => {
      const run = runs.get(where.id);
      const at = where.status?.in ?? [where.status];
      if (!run || !at.includes(run.status)) return { count: 0 };
      Object.assign(run, data);
      return { count: 1 };
    });
    prisma.semanticModelRun.update.mockImplementation(async ({ where, data }: any) => Object.assign(runs.get(where.id), data));
  });

  describe('POST /api/semantic-models/runs', () => {
    it('409 LLM_NOT_CONFIGURED without an AI provider, and writes nothing (#1370)', async () => {
      const id = connection();
      jest
        .spyOn(context.module.get(LlmService, { strict: false }), 'getSemanticModelPhaseModels')
        .mockRejectedValueOnce(new BadRequestException('OpenAI API key not configured'));
      const refused = await post(legacy(id)).expect(409);
      expect(refused.body.code).toBe('LLM_NOT_CONFIGURED');
      expect(context.prismaMock.semanticModelRun.create).not.toHaveBeenCalled();
      expect(context.prismaMock.auditEvent.create.mock.calls.filter((c: any[]) => c[0].data.action === 'semantic_models:run:create')).toEqual([]);
      expect(parts).toEqual([]);
    });

    it('stores the same row for the old body and for a selection naming one connection', async () => {
      const id = connection();
      await post(legacy(id)).expect(201);
      const response = await post({
        name: 'Ventas',
        selection: [ref(id, 'ventas'), ref(id, 'ventas', 'customers')],
      }).expect(201);

      const [fromOld, fromSelection] = storedRows();
      const { selection: oldSelection, ...oldRow } = fromOld;
      const { selection, ...row } = fromSelection;
      const worker = { startedAt: expect.any(Date), heartbeatAt: expect.any(Date), claimToken: expect.any(String) };
      expect(row).toEqual({ ...oldRow, ...worker });
      expect(selection).toEqual(oldSelection);
      expect(row).toEqual({
        connectionId: id,
        databaseName: 'ventas',
        selectedSchemas: ['public'],
        selectedTables: ['public.orders', 'public.customers'],
        name: 'Ventas',
        instructions: null,
        status: 'executing',
        ...worker,
        progress: expect.objectContaining({ completedTables: 0, totalTables: 2 }),
        createdByUserId: userId,
      });
      expect(response.body.data).toMatchObject({ connectionId: id, databaseName: 'ventas', selection, description: null });
    });

    it('splits a table name with dots at the first one, and keeps each table once', async () => {
      const id = connection();
      await post(legacy(id, ['main.sales.2026.csv', 'main.sales.2026.csv'])).expect(201);
      expect(storedRows()[0].selection).toEqual([ref(id, 'ventas', 'sales.2026.csv', 'main')]);
      expect(storedRows()[0].selectedTables).toEqual(['main.sales.2026.csv']);
      expect(storedRows()[0].selectedSchemas).toEqual(['main']);
    });

    it('stores an upper-case connection id in lower case, once', async () => {
      const id = connection();
      await post({ name: 'n', selection: [ref(id.toUpperCase(), 'ventas'), ref(id, 'ventas')] }).expect(201);
      expect(storedRows()[0].selection).toEqual([ref(id, 'ventas')]);
      expect(storedRows()[0].connectionId).toBe(id);
    });

    it('stores a given description in the plan', async () => {
      const id = connection();
      const response = await post({ name: 'n', description: '  Sales of the group  ', selection: [ref(id, 'ventas')] }).expect(201);
      expect(storedRows()[0].plan).toEqual({ kind: 'generation', description: 'Sales of the group' });
      expect(response.body.data.description).toBe('Sales of the group');
    });

    it('takes two databases of one connection as two sources', async () => {
      const id = connection();
      await post({ name: 'n', selection: [ref(id, 'one'), ref(id, 'two')] }).expect(201);
      expect(context.prismaMock.auditEvent.create.mock.calls[0][0].data.meta).toEqual({
        connectionId: id,
        databaseName: 'one',
        sources: [
          { connectionId: id, databaseName: 'one' },
          { connectionId: id, databaseName: 'two' },
        ],
        contextParts: 0,
        contextLength: 0,
      });
    });

    it.each([
      ['two connections', () => [ref(connection(), 'a'), ref(connection(), 'b')]],
      ['two databases', () => {
        const id = connection();
        return [ref(id, 'one'), ref(id, 'two')];
      }],
    ])('stores a selection over %s together with its context parts, both whole', async (_label, tables) => {
      const selection = tables();
      const contextParts = [
        { kind: 'file', title: 'glossary.md', text: `  # Glossary\n${'x'.repeat(200_000)} \n` },
        { kind: 'text', title: '', text: 'Ventas netas excluyen devoluciones.' },
      ];
      await post({ name: 'n', selection, contextParts }).expect(201);

      const [row] = storedRows();
      expect(row.selection).toEqual(selection);
      expect(row).not.toHaveProperty('contextParts');
      expect(parts).toEqual(contextParts.map((part, position) => expect.objectContaining({ ...part, position, addedById: userId })));
      expect(row.instructions).toBe(`### File: glossary.md\n${contextParts[0].text}\n\n${contextParts[1].text}`);
    });

    it.each([
      ['contextParts and context', { contextParts: [{ kind: 'text', title: '', text: 'a' }], context: 'b' }],
      ['contextParts and instructions', { contextParts: [{ kind: 'text', title: '', text: 'a' }], instructions: 'b' }],
      ['context and instructions', { context: 'a', instructions: 'b' }],
    ])('answers 400 for a selection with %s', async (_label, forms) => {
      await post({ name: 'n', selection: [ref(connection(), 'a')], ...forms }).expect(400);
      expect(context.prismaMock.semanticModelRun.create).not.toHaveBeenCalled();
    });

    it.each([
      ['both forms', (id: string) => ({ ...legacy(id), selection: [ref(id, 'ventas')] })],
      ['a selection and one old field', (id: string) => ({ name: 'n', selection: [ref(id, 'ventas')], connectionId: id })],
      ['neither form', () => ({ name: 'n' })],
      ['half of the old form', (id: string) => ({ name: 'n', connectionId: id, databaseName: 'ventas' })],
      ['an empty selection', () => ({ name: 'n', selection: [] })],
      ['an empty list of tables', (id: string) => legacy(id, [])],
      ['a table without a dot', (id: string) => legacy(id, ['orders'])],
      ['a reference without a schema', (id: string) => ({ name: 'n', selection: [ref(id, 'ventas', 't', '')] })],
      ['a connection id that is no UUID', () => ({ name: 'n', selection: [ref('nope', 'ventas')] })],
    ])('answers 400 for %s', async (_label, body) => {
      await post(body(connection())).expect(400);
      expect(context.prismaMock.semanticModelRun.create).not.toHaveBeenCalled();
    });

    describe('the name (#643)', () => {
      const named = (...names: string[]) =>
        context.prismaMock.semanticModel.findMany.mockResolvedValue(names.map((name) => ({ name })));
      const body = (name: string) => ({ name, selection: [ref(connection(), 'ventas')] });

      it.each([['Ventas', 'Ventas'], ['  vENTAS ', 'Ventas'], ['Ventas', ' VENTAS  ']])(
        'answers 409 for %p while a model is named %p, and creates nothing',
        async (name, existing) => {
          named('Otras ventas', existing);
          const response = await post(body(name)).expect(409);
          expect(response.body.code).toBe('SEMANTIC_MODEL_NAME_TAKEN');
          expect(context.prismaMock.semanticModelRun.create).not.toHaveBeenCalled();
          expect(context.prismaMock.auditEvent.create).not.toHaveBeenCalled();
        },
      );

      it('takes a name that is only part of another one', async () => {
        named('Ventas 2026', 'Otras ventas');
        await post(body('Ventas')).expect(201);
      });

      it('reports an unusable connection before the name', async () => {
        named('Ventas');
        await post({ name: 'Ventas', selection: [ref(randomUUID(), 'ventas')] }).expect(404);
        await post({ name: 'Ventas', selection: [ref(connection({ lastTestResult: null }), 'ventas')] }).expect(422);
      });
    });

    it('answers the context parts when one run is read, and nowhere else', async () => {
      const contextParts = [
        { kind: 'file', title: 'glossary.md', text: '  # Glossary\n' },
        { kind: 'text', title: '', text: 'Ventas netas excluyen devoluciones.' },
      ];
      const get = (path: string) => request(context.app.getHttpServer()).get(`/api/semantic-models/${path}`).set(authHeader(token));
      const selection = [ref(connection(), 'ventas')];

      const created = (await post({ name: 'n', selection, contextParts }).expect(201)).body.data;
      expect(created).not.toHaveProperty('contextParts');
      expect((await get(`runs/${created.id}`).expect(200)).body.data.contextParts).toEqual(
        contextParts.map((part) => expect.objectContaining({ ...part, id: expect.any(String) })),
      );

      const plain = (await post({ name: 'n', selection }).expect(201)).body.data;
      expect((await get(`runs/${plain.id}`).expect(200)).body.data.contextParts).toBeNull();
      await get(`runs/${randomUUID()}`).expect(404);

      const modelId = randomUUID();
      context.prismaMock.semanticModel.findUnique.mockResolvedValue({ id: modelId });
      context.prismaMock.semanticModelRun.findMany.mockResolvedValue([...runs.values()]);
      context.prismaMock.semanticModelRun.count.mockResolvedValue(2);
      context.prismaMock.$queryRaw.mockResolvedValue([]);
      for (const path of [`${modelId}/runs`, 'runs']) {
        const text = (await get(path).expect(200)).text;
        expect(text).toContain(created.id);
        expect(text).not.toContain('"contextParts"');
      }
      for (const [args] of context.prismaMock.semanticModelRun.findMany.mock.calls) {
        expect(args.select).not.toHaveProperty('contextParts');
      }
    });

    describe('the sources and the context size of a run (#646)', () => {
      const modelId = randomUUID();
      const get = async (path: string) =>
        (await request(context.app.getHttpServer()).get(`/api/semantic-models/${path}`).set(authHeader(token)).expect(200)).body.data;
      /** The three reads of one stored run; the lists get what they select, the counts come from the database. */
      const readings = async (id: string, counts: object[]) => {
        const prisma = context.prismaMock;
        prisma.semanticModel.findUnique.mockResolvedValue({ id: modelId });
        prisma.semanticModelRun.findMany.mockImplementation(async ({ select }: any) =>
          [...runs.values()].map((run) => Object.fromEntries(Object.entries(run).filter(([column]) => column in select))),
        );
        prisma.semanticModelRun.count.mockResolvedValue(runs.size);
        prisma.$queryRaw.mockResolvedValue(counts);
        const all = await get('runs');
        const ofModel = await get(`${modelId}/runs`);
        return [await get(`runs/${id}`), all.runs.find((r: any) => r.id === id), ofModel.find((r: any) => r.id === id)];
      };

      it('are in all three reads, in the order of the tables, with one query for the names of a page', async () => {
        const [ventas, almacen] = [connection({ name: 'Ventas' }), connection({ name: 'Almacén', dbType: 'snowflake' })];
        const contextParts = [
          { kind: 'file', title: 'glossary.md', text: 'CONTEXTSECRET one' },
          { kind: 'text', title: '', text: 'CONTEXTSECRET two' },
        ];
        const selection = [ref(almacen, 'stock'), ref(ventas, 'shop'), ref(almacen, 'stock', 'items')];
        const created = (await post({ name: 'n', selection, contextParts }).expect(201)).body.data;
        for (let i = 0; i < 5; i++) await post({ name: `n${i}`, selection: [ref(ventas, 'shop')] }).expect(201);
        context.prismaMock.dataConnection.findMany.mockClear();

        const read = await readings(created.id, [{ id: created.id, parts: 2, files: 1 }]);

        for (const run of read) {
          expect(run.sources).toEqual([
            { key: null, connectionId: almacen, connectionName: 'Almacén', dbType: 'snowflake', databaseName: 'stock' },
            { key: null, connectionId: ventas, connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'shop' },
          ]);
          expect(run.contextSummary).toEqual({ parts: 2, files: 1, characters: created.instructions.length });
          expect(JSON.stringify(run.contextSummary)).not.toContain('CONTEXTSECRET');
        }
        expect(read[1]).not.toHaveProperty('contextParts');
        expect(read[2]).not.toHaveProperty('contextParts');
        // One per request
        expect(context.prismaMock.dataConnection.findMany).toHaveBeenCalledTimes(3);
      });

      it('name the keys of the sources of the model, and are told for a run from before the selection', async () => {
        const id = connection({ name: 'Ventas' });
        const created = (await post(legacy(id)).expect(201)).body.data;
        Object.assign(runs.get(created.id), { selection: null, semanticModelId: modelId, instructions: 'one old text' });
        context.prismaMock.semanticModelSource.findMany.mockResolvedValue([
          { semanticModelId: modelId, key: 'ventas', connectionId: id, databaseName: null },
        ]);

        for (const run of await readings(created.id, [])) {
          expect(run.sources).toEqual([{ key: 'ventas', connectionId: id, connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'ventas' }]);
          expect(run.contextSummary).toEqual({ parts: null, files: null, characters: 12 });
        }
      });

      it('leave every other field of a run over one connection as it was, and null the name of a deleted connection', async () => {
        const id = connection({ name: 'Ventas' });
        const created = (await post(legacy(id)).expect(201)).body.data;
        connections.delete(id);

        const [one, ...listed] = await readings(created.id, []);

        const added = {
          sources: [{ key: null, connectionId: id, connectionName: null, dbType: null, databaseName: 'ventas' }],
          contextSummary: { parts: 0, files: 0, characters: 0 },
        };
        expect(one).toEqual({ ...created, ...added, contextParts: null });
        // `semanticModel` is only in the list of all runs
        for (const run of listed) expect(run).toEqual({ ...created, ...added });
      });
    });

    it('answers 403 without connections:read', async () => {
      const id = connection();
      const user = createMockUserWithRelations({ roleName: 'contributor' });
      user.id = userId;
      const role: any = user.userRoles![0].role;
      expect(role.rolePermissions.some((p: any) => p.permission.name === 'connections:read')).toBe(true);
      role.rolePermissions = role.rolePermissions.filter((p: any) => p.permission.name !== 'connections:read');
      context.prismaMock.user.findUnique.mockResolvedValue(user);

      await post({ name: 'n', selection: [ref(id, 'ventas')] }).expect(403);
      expect(context.prismaMock.semanticModelRun.create).not.toHaveBeenCalled();
    });

    it('answers 404 when the second connection is unknown, and creates nothing', async () => {
      const unknown = randomUUID();
      const response = await post({ name: 'n', selection: [ref(connection(), 'a'), ref(unknown, 'b')] }).expect(404);
      expect(response.body.message).toContain(unknown);
      expect(context.prismaMock.semanticModelRun.create).not.toHaveBeenCalled();
    });

    it('takes 2,000 tables and refuses 2,001', async () => {
      const id = connection();
      const tables = (n: number) => Array.from({ length: n }, (_, i) => ref(id, 'ventas', `t${i}`));
      await post({ name: 'n', selection: tables(2000) }).expect(201);
      expect(storedRows()[0].selection).toHaveLength(2000);

      const response = await post({ name: 'n', selection: tables(2001) }).expect(422);
      expect(response.body.code).toBe('SELECTION_TOO_LARGE');
      expect(response.body.details).toEqual({ limit: 'tables', max: 2000 });
      expect(storedRows()).toHaveLength(1);
    });

    it('takes 20 connections and refuses 21', async () => {
      const ids = Array.from({ length: 21 }, () => connection());
      await post({ name: 'n', selection: ids.slice(0, 20).map((id) => ref(id, 'ventas')) }).expect(201);

      const response = await post({ name: 'n', selection: ids.map((id) => ref(id, 'ventas')) }).expect(422);
      expect(response.body.code).toBe('SELECTION_TOO_LARGE');
      expect(response.body.details).toEqual({ limit: 'connections', max: 20 });
      expect(storedRows()).toHaveLength(1);
    });

    it.each([null, false])('answers 422 not_tested when the last test result is %s, naming the connection', async (lastTestResult) => {
      const untested = connection({ lastTestResult });
      const response = await post({ name: 'n', selection: [ref(connection(), 'a'), ref(untested, 'b')] }).expect(422);
      expect(response.body.code).toBe('SOURCE_NOT_DISCOVERABLE');
      expect(response.body.details).toEqual({ connectionId: untested, reason: 'not_tested' });
      expect(context.prismaMock.semanticModelRun.create).not.toHaveBeenCalled();
    });

    // Databricks has a driver that is switched off (SCE.10)
    it.each(['mysql', 'databricks'])('answers 422 no_discovery for %s, whose tables cannot be listed', async (dbType) => {
      const id = connection({ dbType });
      const response = await post(legacy(id)).expect(422);
      expect(response.body.code).toBe('SOURCE_NOT_DISCOVERABLE');
      expect(response.body.details).toEqual({ connectionId: id, reason: 'no_discovery' });
      expect(context.prismaMock.semanticModelRun.create).not.toHaveBeenCalled();
    });
  });

  describe('data import connections', () => {
    const importOf = (connectionId: string) => ({ id: randomUUID(), status: 'ready', connectionId });

    it('accepts the untested connection of an import without dataImportId', async () => {
      const id = connection({ lastTestResult: null });
      context.prismaMock.dataImport.findFirst.mockImplementation(async ({ where }: any) =>
        where.connectionId === id ? { id: randomUUID() } : null,
      );
      await post(legacy(id)).expect(201);
    });

    it('accepts it with dataImportId, also as a second source', async () => {
      const first = connection();
      const id = connection({ lastTestResult: null });
      const dataImport = importOf(id);
      context.prismaMock.dataImport.findUnique.mockResolvedValue(dataImport);
      await post({ name: 'n', dataImportId: dataImport.id, selection: [ref(first, 'a'), ref(id, 'b')] }).expect(201);
    });

    it('answers 400 when the selection lacks the connection of dataImportId', async () => {
      const dataImport = importOf(connection());
      context.prismaMock.dataImport.findUnique.mockResolvedValue(dataImport);
      await post({ name: 'n', dataImportId: dataImport.id, selection: [ref(connection(), 'a')] }).expect(400);
      expect(context.prismaMock.semanticModelRun.create).not.toHaveBeenCalled();
    });
  });

  describe('running it', () => {
    let createAgentGraph: jest.SpyInstance;

    beforeEach(() => {
      createAgentGraph = jest.spyOn(AgentService.prototype, 'createAgentGraph').mockRejectedValue(new Error('stop here'));
      jest.spyOn(AgentService.prototype, 'describeLlm').mockResolvedValue({ provider: 'anthropic', model: 'test-model' } as any);
    });

    afterEach(() => jest.restoreAllMocks());

    it('hands a run over two sources to the agent with its whole selection (#644), once, with no stream', async () => {
      const selection = [ref(connection(), 'a'), ref(connection(), 'b')];
      const created = await post({ name: 'n', selection }).expect(201);
      const id = created.body.data.id;
      expect(createAgentGraph.mock.calls[0].slice(0, 3)).toEqual([selection, userId, id]);

      // Any number of readers, and none of them starts it again
      for (let i = 0; i < 2; i++) {
        const response = await stream(id).expect(200);
        expect(response.headers['content-type']).toContain('text/event-stream');
        expect(response.text).toContain('"type":"run_error"');
      }
      expect(createAgentGraph).toHaveBeenCalledTimes(1);
    });

    it('runs one source of the older body from its connection and database', async () => {
      const id = connection();
      const created = await post(legacy(id)).expect(201);
      expect(createAgentGraph).toHaveBeenCalledTimes(1);
      expect(createAgentGraph.mock.calls[0].slice(0, 3)).toEqual([
        [ref(id, 'ventas', 'orders'), ref(id, 'ventas', 'customers')],
        userId,
        created.body.data.id,
      ]);
    });
  });
});
