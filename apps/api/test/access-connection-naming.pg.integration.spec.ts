/**
 * Every way to name a connection when a semantic model is made or changed
 * (ACC.4, #1378), over real HTTP on a real PostgreSQL: a connection without
 * access is answered as one that does not exist, nothing is made by a refused
 * request, and the same request with access gets past the check. Drafts that
 * lost a connection, and a workbook whose connection is taken away between the
 * check and the import.
 *
 * Opt-in: runs only with ACCESS_CONTROL_IT=1. The connection to PostgreSQL
 * comes from the AUTH_E2E_PG_* variables (default postgres/postgres on
 * 127.0.0.1:5432); the user needs CREATEDB.
 */
import { randomUUID } from 'crypto';
import request from 'supertest';
import { describeAccessPg } from './helpers/access-pg.helper';
import { bootConnectionsApp, comparable, connectionNotFound, dropDatabases, prepareDatabase, type ConnectionsApp, type Person } from './helpers/access-connections.helper';
import { binary } from './helpers/workbook-pg.helper';

const DB = 'knecta_access_naming';

jest.setTimeout(60_000);

interface Named {
  connectionId: string;
  database: string;
}

interface Way {
  way: string;
  /** Sends the request that names `target` for a new dataset or model, as `person`. */
  send(person: Person, target: Named, model: string): PromiseLike<{ status: number; body: any }>;
  /** The status once the person may use the connection: not the 404. */
  allowed: number;
}

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });

describeAccessPg('Naming a connection for a semantic model, under access control, on PostgreSQL', () => {
  let app: ConnectionsApp;
  let other: Person;
  let template: Buffer;

  beforeAll(async () => {
    await prepareDatabase(DB);
    app = await bootConnectionsApp(DB);
    other = await app.person('Santiago Peralta');
    const author = await app.person('Valentina Cisneros', 'admin');
    template = (await http().get('/api/semantic-models/excel/template').set('Authorization', `Bearer ${author.token}`).buffer(true).parse(binary).expect(200)).body as Buffer;
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await dropDatabases(DB);
  }, 60_000);

  const http = () => request(app.real.app.getHttpServer());
  const source = (table = 'pedidos') => `${app.warehouse}.public.${table}`;
  const dataset = () => ({ name: 'pedidos', source: source(), primary_key: ['id'], fields: [field('id'), field('total')] });

  /** A ready model on a connection of the person, to which a second connection may be added. */
  async function modelOf(person: Person): Promise<{ model: string; own: string }> {
    const own = await app.connection(person);
    const model = randomUUID();
    await app.prisma.semanticModel.create({
      data: {
        id: model,
        name: `Ventas-${model}`,
        connectionId: own,
        databaseName: app.warehouse,
        status: 'ready',
        ownerUserId: person.id,
        sources: { create: { connectionId: own, databaseName: app.warehouse, key: 'propia', position: 0 } },
        model: {
          version: '0.1.1',
          semantic_model: [{ name: 'ventas', datasets: [{ name: 'clientes', source: source('clientes'), primary_key: ['id'], fields: [field('id'), field('region')] }], relationships: [], metrics: [] }],
        },
      } as never,
    });
    // The rows of the model's own elements, which a first read or write would otherwise make during a refused request
    expect((await app.api.send('get', `/api/semantic-models/${model}/elements`, { token: person.token })).status).toBe(200);
    return { model, own };
  }

  const post = (person: Person, path: string, body: unknown, headers: Record<string, string> = {}) => app.api.send('post', `/api/${path}`, { token: person.token, body, headers });
  const elements = (model: string) => `semantic-models/${model}/elements`;
  const IF_MATCH = { 'If-Match': '1' };
  const table = (t: Named) => ({ connectionId: t.connectionId, database: t.database, schema: 'public', table: 'pedidos' });
  const document = () =>
    JSON.stringify({ version: '0.1.1', semantic_model: [{ name: 'compras', datasets: [dataset()], relationships: [], metrics: [] }] });
  const place = (t: Named) => ({ [t.database]: { connectionId: t.connectionId, database: t.database } });
  const workbookCheck = (person: Person, fields: Record<string, unknown>) => {
    const req = http().post('/api/semantic-models/excel/check').set('Authorization', `Bearer ${person.token}`).field('name', `Libro-${randomUUID()}`);
    for (const [name, value] of Object.entries(fields)) req.field(name, JSON.stringify(value));
    return req.attach('file', template, 'modelo.xlsx');
  };
  const draftOf = (person: Person, body: Record<string, unknown> = {}) => post(person, 'semantic-models/drafts', body);

  const WAYS: Way[] = [
    { way: 'a generation run: selection', allowed: 409, send: (p, t) => post(p, 'semantic-models/runs', { name: `Corrida-${randomUUID()}`, selection: [table(t)] }) },
    {
      way: 'a generation run: the older connectionId body',
      allowed: 409,
      send: (p, t) => post(p, 'semantic-models/runs', { name: `Corrida-${randomUUID()}`, connectionId: t.connectionId, databaseName: t.database, selectedSchemas: ['public'], selectedTables: ['public.pedidos'] }),
    },
    { way: 'a generation run: a draft', allowed: 409, send: async (p, t) => post(p, 'semantic-models/runs', { draftId: (await draftNaming(p, t)).id }) },
    { way: 'a regeneration: new tables', allowed: 409, send: (p, t, m) => post(p, `semantic-models/${m}/runs`, { scope: 'new_tables', tables: [table(t)] }) },
    { way: 'a new dataset: datasetSource', allowed: 201, send: (p, t, m) => post(p, elements(m), { kind: 'dataset', fragment: dataset(), datasetSource: t }, IF_MATCH) },
    { way: 'checking a dataset: datasetSource', allowed: 200, send: (p, t, m) => post(p, `${elements(m)}/check`, { kind: 'dataset', fragment: dataset(), datasetSource: t }) },
    {
      way: 'a dataset from a query: datasetSource',
      allowed: 201,
      send: (p, t, m) => post(p, `${elements(m)}/from-query`, { sql: 'SELECT id, total FROM public.pedidos', name: 'grandes', primaryKey: ['id'], datasetSource: t }, IF_MATCH),
    },
    { way: 'testing a dataset query: datasetSource', allowed: 200, send: (p, t, m) => post(p, `semantic-models/${m}/dataset-queries/test`, { sql: 'SELECT id FROM public.pedidos', datasetSource: t }) },
    { way: 'drafting a dataset query: datasetSource', allowed: 409, send: (p, t, m) => post(p, `semantic-models/${m}/dataset-queries/draft`, { request: 'Pedidos grandes', datasetSource: t }) },
    {
      way: 'the tables that can be added',
      allowed: 200,
      send: (p, t, m) => app.api.send('get', `/api/semantic-models/${m}/tables/available?connectionId=${t.connectionId}&database=${t.database}`, { token: p.token }),
    },
    { way: 'a dataset from a table', allowed: 200, send: (p, t, m) => post(p, `${elements(m)}/from-table`, { table: 'public.pedidos', connectionId: t.connectionId, database: t.database }) },
    { way: 'a model from a file: sourceMap', allowed: 201, send: (p, t) => post(p, 'semantic-models/import', { name: `Archivo-${randomUUID()}`, document: document(), sourceMap: place(t) }) },
    { way: 'a model from a file: a dry run', allowed: 200, send: (p, t) => post(p, 'semantic-models/import', { name: `Archivo-${randomUUID()}`, document: document(), sourceMap: place(t), dryRun: true }) },
    {
      way: 'a model from a file: defaultSource',
      allowed: 201,
      send: (p, t) =>
        post(p, 'semantic-models/import', {
          name: `Archivo-${randomUUID()}`,
          document: JSON.stringify({ version: '0.1.1', semantic_model: [{ name: 'compras', datasets: [{ ...dataset(), source: 'public.pedidos' }], relationships: [], metrics: [] }] }),
          defaultSource: { connectionId: t.connectionId, database: t.database },
        }),
    },
    { way: 'a model from a workbook: sourceMap', allowed: 202, send: (p, t) => workbookCheck(p, { sourceMap: { adventureworks: { connectionId: t.connectionId, database: t.database } } }) },
    { way: 'a model from a workbook: defaultSource', allowed: 202, send: (p, t) => workbookCheck(p, { defaultSource: { connectionId: t.connectionId, database: t.database } }) },
  ];

  /**
   * A draft that names the target. A draft takes no connection the person cannot
   * use, so it is written as it would be left by access that was taken away.
   */
  async function draftNaming(person: Person, t: Named) {
    return app.prisma.semanticModelDraft.create({
      data: { ownerId: person.id, name: `Borrador-${randomUUID()}`, connectionIds: [t.connectionId], selection: [table(t)] as never },
    });
  }

  /** Everything a request above could make. */
  const made = async () => ({
    models: await app.prisma.semanticModel.count(),
    sources: await app.prisma.semanticModelSource.count(),
    elements: await app.prisma.semanticModelElement.count(),
    runs: await app.prisma.semanticModelRun.count(),
    versions: await app.prisma.changeVersion.count(),
    jobs: await app.prisma.excelJob.count(),
  });

  describe.each(WAYS)('$way', ({ send, allowed }) => {
    it('answers a connection without access as one that does not exist, and makes nothing', async () => {
      const person = await app.person('Ximena Robledo');
      const { model } = await modelOf(person);
      const hidden = await app.connection(other, `Nomina-${randomUUID()}`);
      const unknown = randomUUID();
      const before = await made();

      const refused = await send(person, { connectionId: hidden, database: app.warehouse }, model);
      const missing = await send(person, { connectionId: unknown, database: app.warehouse }, model);

      expect([refused.status, refused.body.message]).toEqual([404, connectionNotFound(hidden)]);
      expect(comparable(refused, hidden)).toEqual(comparable(missing, unknown));
      expect(await made()).toEqual(before);
    });

    it('gets past the check once the connection is shared with the person', async () => {
      const person = await app.person('Joaquín Ibáñez');
      const { model } = await modelOf(person);
      const shared = await app.connection(other, `Bodega-${randomUUID()}`);
      await app.grant(shared, { kind: 'user', id: person.id });

      const res = await send(person, { connectionId: shared, database: app.warehouse }, model);

      expect([res.status, res.body.message ?? null]).toEqual([allowed, res.body.message ?? null]);
      // 409 here is the next rule: there is no model provider
      if (allowed === 409) expect(res.body.code).toBe('LLM_NOT_CONFIGURED');
    });
  });

  it('asks access for a connection named for a model that already reads it', async () => {
    const owner = await app.person('Renata Olmedo');
    const { model, own } = await modelOf(owner);
    const editor = await app.person('Emiliano Zárate');
    await app.prisma.accessGrant.create({ data: { semanticModelId: model, subject: 'user', level: 'edit', userId: editor.id } });
    const res = await post(editor, `${elements(model)}/from-table`, { table: 'public.pedidos', connectionId: own, database: app.warehouse });
    expect([res.status, res.body.message]).toEqual([404, connectionNotFound(own)]);
  });

  it('refuses a selection over two connections for the one without access, and starts no run', async () => {
    const person = await app.person('Regina Salcedo');
    const own = await app.connection(person);
    const hidden = await app.connection(other);
    const before = await made();
    const res = await post(person, 'semantic-models/runs', { name: `Corrida-${randomUUID()}`, selection: [table({ connectionId: own, database: app.warehouse }), table({ connectionId: hidden, database: app.warehouse })] });
    expect([res.status, res.body.message]).toEqual([404, connectionNotFound(hidden)]);
    expect(await made()).toEqual(before);
  });

  describe('drafts', () => {
    const view = async (person: Person, id: string) => {
      const res = await app.api.send('get', `/api/semantic-models/drafts/${id}`, { token: person.token });
      expect(res.status).toBe(200);
      return res.body.data ?? res.body;
    };

    it('count a connection that was taken away, without its id, name or tables, and cannot be run', async () => {
      const person = await app.person('Camila Ordóñez');
      const connection = await app.connection(other, 'Tesorería reservada');
      const grant = await app.grant(connection, { kind: 'user', id: person.id });
      const target = { connectionId: connection, database: app.warehouse };
      const created = await draftOf(person, { name: 'Flujo de caja', connectionIds: [connection], selection: [table(target)] });
      expect(created.status).toBe(201);
      const { id } = created.body.data ?? created.body;
      expect(await view(person, id)).toMatchObject({ connectionIds: [connection], unavailableConnections: 0 });

      await app.prisma.accessGrant.delete({ where: { id: grant } });

      const after = await view(person, id);
      expect(after).toMatchObject({ connectionIds: [], selection: [], unavailableConnections: 1 });
      expect(JSON.stringify(after)).not.toContain(connection);
      expect(JSON.stringify(after)).not.toContain('Tesorería');
      const list = await app.api.send('get', '/api/semantic-models/drafts', { token: person.token });
      expect((list.body.data ?? list.body).items).toEqual([expect.objectContaining({ id, tables: 0, unavailableConnections: 1 })]);
      expect(JSON.stringify(list.body)).not.toContain('Tesorería');
      const run = await post(person, 'semantic-models/runs', { draftId: id });
      expect([run.status, run.body.message]).toEqual([404, connectionNotFound(connection)]);
    });

    it('answer the same for a connection without access as for one that does not exist', async () => {
      const person = await app.person('Fernanda Lizárraga');
      const hidden = await app.connection(other);
      const answers = [];
      for (const connectionId of [hidden, randomUUID()]) {
        const res = await draftOf(person, { connectionIds: [connectionId], selection: [table({ connectionId, database: app.warehouse })] });
        const { id, createdAt, updatedAt, expiresAt, ...rest } = res.body.data ?? res.body;
        answers.push([res.status, rest]);
      }
      expect(answers[0]).toEqual(answers[1]);
      expect(answers[0]).toEqual([201, expect.objectContaining({ connectionIds: [], selection: [], unavailableConnections: 1 })]);
    });
  });

  describe('a draft that is changed, or whose documents are searched', () => {
    const patch = (person: Person, id: string, body: unknown) => app.api.send('patch', `/api/semantic-models/drafts/${id}`, { token: person.token, body });
    const stable = ({ id, createdAt, updatedAt, expiresAt, ...rest }: Record<string, unknown>) => rest;

    it('takes a connection without access as one that does not exist, and keeps the reachable one', async () => {
      const person = await app.person('Ximena Robledo');
      const own = await app.connection(person);
      const hidden = await app.connection(other, 'Cartera reservada');

      const answers = [];
      for (const connectionId of [hidden, randomUUID()]) {
        const { id } = (await draftOf(person, { connectionIds: [own] })).body.data;
        const res = await patch(person, id, { connectionIds: [own, connectionId], selection: [table({ connectionId: own, database: app.warehouse })] });
        expect(res.status).toBe(200);
        const view = res.body.data;
        expect(view.connectionIds).toEqual([own]);
        expect(JSON.stringify(res.body)).not.toContain(connectionId);
        expect(JSON.stringify(res.body)).not.toContain('Cartera');
        answers.push({ ...stable(view), name: null });
      }
      expect(answers[0]).toEqual(answers[1]);
    });

    it('takes no table of a connection without access, refused as for one that does not exist, and stores nothing of it', async () => {
      const person = await app.person('Joaquín Ibáñez');
      const own = await app.connection(person);
      const hidden = await app.connection(other);
      const { id } = (await draftOf(person, { connectionIds: [own] })).body.data;
      const before = await app.prisma.semanticModelDraft.findUniqueOrThrow({ where: { id } });
      const unknown = randomUUID();
      const send = (connectionId: string) => patch(person, id, { selection: [table({ connectionId, database: app.warehouse })] });

      const refused = await send(hidden);
      const missing = await send(unknown);

      expect(comparable(refused, hidden)).toEqual(comparable(missing, unknown));
      const stored = await app.prisma.semanticModelDraft.findUniqueOrThrow({ where: { id } });
      expect(stored.selection).toEqual(before.selection);
      expect(stored.connectionIds).toEqual(before.connectionIds);
    });

    it('names tables of the connections the person still reaches, and nothing of one they no longer do', async () => {
      const person = await app.person('Renata Olmedo');
      const own = await app.connection(person, `Propia-${randomUUID()}`);
      const lent = await app.connection(other, 'Almacen-prestado-secreto');
      const grant = await app.grant(lent, { kind: 'user', id: person.id });
      const { id } = (await draftOf(person, { connectionIds: [own, lent] })).body.data;
      const written = await app.api.send('put', `/api/semantic-models/drafts/${id}/context`, {
        token: person.token,
        body: { parts: [{ kind: 'text', title: 'Notas', text: 'Las ventas están en public.pedidos y public.clientes.' }] },
      });
      expect(written.status).toBe(200);
      const found = async () => {
        const res = await app.api.send('get', `/api/semantic-models/drafts/${id}/tables-in-documents`, { token: person.token });
        expect(res.status).toBe(200);
        const page = res.body.data;
        return { body: JSON.stringify(res.body), page, connections: [...new Set<string>(page.items.map((i: { connectionId: string }) => i.connectionId))].sort() };
      };

      const both = await found();
      expect(both.connections).toEqual([own, lent].sort());
      expect(both.page.total).toBe(4);

      await app.prisma.accessGrant.delete({ where: { id: grant } });

      const after = await found();
      expect(after.connections).toEqual([own]);
      expect(after.page).toMatchObject({ total: 2, partial: [] });
      expect(after.body).not.toContain(lent);
      expect(after.body).not.toContain('Almacen-prestado-secreto');

      await app.prisma.dataConnection.update({ where: { id: own }, data: { ownerUserId: other.id } });
      const none = await found();
      expect(none.page).toMatchObject({ items: [], total: 0, partial: [] });
      expect(none.body).not.toContain(own);
    });
  });

  describe('a workbook whose connection is taken away between the check and the import', () => {
    const jobOf = async (person: Person, id: string) => {
      for (let i = 0; i < 600; i++) {
        const res = await app.api.send('get', `/api/semantic-models/excel/jobs/${id}`, { token: person.token });
        const job = res.body.data ?? res.body;
        if (job.progress.status !== 'running') return job;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('The job did not end');
    };

    it('makes no model when access is taken away while the import job waits', async () => {
      const person = await app.person('Fernanda Lizárraga');
      const connection = await app.connection(other, `Bodega-${randomUUID()}`);
      const grant = await app.grant(connection, { kind: 'user', id: person.id });
      const started = await workbookCheck(person, { sourceMap: { adventureworks: { connectionId: connection, database: app.warehouse } } });
      const checkJobId = started.body.data.jobId as string;
      expect((await jobOf(person, checkJobId)).report.valid).toBe(true);
      const before = await made();

      // The import job is held where it reads the stored file, until access is gone
      /* eslint-disable-next-line @typescript-eslint/no-var-requires */
      const { WorkbookProcess } = require('../src/common/excel/workbook-process');
      const read = WorkbookProcess.prototype.read;
      let release!: () => void;
      let held!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      const reached = new Promise<void>((resolve) => (held = resolve));
      jest.spyOn(WorkbookProcess.prototype, 'read').mockImplementation(async function (this: unknown, ...args: unknown[]) {
        held();
        await released;
        return read.apply(this, args);
      });
      try {
        const imported = await post(person, 'semantic-models/excel/import', { checkJobId });
        expect(imported.status).toBe(202);
        await reached;
        await app.prisma.accessGrant.delete({ where: { id: grant } });
        release();

        const job = await jobOf(person, imported.body.data.jobId);
        expect([job.progress.status, job.progress.errorCode, job.semanticModelId ?? null]).toEqual(['failed', 'import_refused', null]);
        expect(await made()).toEqual({ ...before, jobs: before.jobs + 1 });
      } finally {
        release();
        jest.restoreAllMocks();
      }
    });

    it('is not imported, as for a connection that does not exist, and makes no model', async () => {
      const person = await app.person('Ivanna Quiroga');
      const connection = await app.connection(other, `Bodega-${randomUUID()}`);
      const grant = await app.grant(connection, { kind: 'user', id: person.id });
      const started = await workbookCheck(person, { sourceMap: { adventureworks: { connectionId: connection, database: app.warehouse } } });
      expect(started.status).toBe(202);
      const checkJobId = started.body.data.jobId as string;
      const check = await jobOf(person, checkJobId);
      expect([check.progress.status, check.report.valid]).toEqual(['completed', true]);
      const before = await made();

      await app.prisma.accessGrant.delete({ where: { id: grant } });

      const imported = await post(person, 'semantic-models/excel/import', { checkJobId });
      expect([imported.status, imported.body.message]).toEqual([404, connectionNotFound(connection)]);
      const again = await app.api.send('post', '/api/semantic-models/excel/import', { token: person.token, body: { checkJobId, sourceMap: { adventureworks: { connectionId: connection, database: app.warehouse } } } });
      expect(again.status).toBe(404);
      expect(await made()).toEqual(before);
    });
  });

  it('writes no connection name to the log or the audit of a refused or an accepted naming', async () => {
    const person = await app.person('Matías Arriaga');
    const { model } = await modelOf(person);
    const connection = await app.connection(other, 'Nombre-Que-No-Se-Registra');
    const target = { connectionId: connection, database: app.warehouse };
    app.real.output.stop();
    app.real.output.start();
    await post(person, elements(model), { kind: 'dataset', fragment: dataset(), datasetSource: target }, IF_MATCH);
    await app.grant(connection, { kind: 'user', id: person.id });
    const accepted = await post(person, elements(model), { kind: 'dataset', fragment: dataset(), datasetSource: target }, IF_MATCH);
    app.real.output.stop();

    expect(accepted.status).toBe(201);
    expect(app.real.output.textWithoutTimings).not.toContain('Nombre-Que-No-Se-Registra');
    expect(JSON.stringify(await app.prisma.auditEvent.findMany({ where: { actorUserId: person.id } }))).not.toContain('Nombre-Que-No-Se-Registra');
  });
});
