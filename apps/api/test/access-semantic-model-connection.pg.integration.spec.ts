/**
 * ACC.5 (#1379; docs/specs/ACCESS-CONTROL.md, "The connection rule"): "Can
 * edit" on a semantic model never opens its connection. Through the real HTTP
 * application on a real PostgreSQL: an editor without the connection may change
 * texts, rename and review, and nothing else, by every path that writes a
 * model; nothing of theirs reaches the data source, which here is a socket that
 * counts who connects. Also runs, hidden names and removed grants. Opt-in:
 * ACCESS_CONTROL_IT=1 (access-pg.helper.ts).
 */
import { randomUUID } from 'crypto';
import request from 'supertest';
import { LlmService } from '../src/llm/llm.service';
import { DiscoveryService } from '../src/discovery/discovery.service';
import { AgentService } from '../src/semantic-models/agent/agent.service';
import { setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { authoringDocument, returnsDataset, returnsToOrders, typed } from '../src/semantic-models/elements/__tests__/authoring-fixtures';
import { expr } from '../src/semantic-models/elements/__tests__/fixtures';
import { fakeSuggestLlm } from '../src/semantic-models/suggestions/__tests__/fake-suggest-llm';
import { describeAccessPg, dropDatabase } from './helpers/access-pg.helper';
import { bootModelAccess, type ModelAccessApp, type Person } from './helpers/access-semantic-models.helper';
import { binary, Book } from './helpers/workbook-pg.helper';

const DB = 'knecta_access_sm_connection';

describeAccessPg('The connection rule of semantic models (#1379)', () => {
  let app: ModelAccessApp;
  let owner: Person;
  /** `edit` on the models, no access to their connection. */
  let editor: Person;
  /** `edit` on the models and `use` on the connection: the positive control. */
  let trusted: Person;
  let stranger: Person;
  let connection: string;

  beforeAll(async () => {
    app = await bootModelAccess(DB);
    owner = await app.person('Olga Dueña');
    editor = await app.person('Elena Edita');
    trusted = await app.person('Ernesto Conexión');
    stranger = await app.person('Nora Nadie');
    connection = await app.connection(owner, [trusted]);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    await dropDatabase(DB);
  }, 120_000);

  // Exports, checks and imports of workbooks are limited per person and minute: every test starts anew
  beforeEach(async () => {
    await app.prisma.rateLimitWindow.deleteMany();
  });

  // ─── Helpers ──────────────────────────────────────────────────────────────

  const model = (document: unknown = authoringDocument(), grants: [Person, 'use' | 'edit'][] = [[editor, 'edit'], [trusted, 'edit']]) =>
    app.model(owner, [['shop', connection]], grants, document);

  const path = (id: string, rest = '') => `/api/semantic-models/${id}${rest}`;
  const get = (who: Person, id: string, rest = '') => app.api.send('get', path(id, rest), { token: who.token });

  /** A request still to be sent: `ApiClient` sends at once, and a file needs more than it sets. */
  const raw = (who: Person, method: 'get' | 'post', url: string) =>
    request(app.real.app.getHttpServer())[method](url).set('Authorization', `Bearer ${who.token}`);

  const versionOf = async (id: string) => (await app.prisma.semanticModel.findUniqueOrThrow({ where: { id } })).modelVersion;
  const documentOf = async (id: string) => (await app.prisma.semanticModel.findUniqueOrThrow({ where: { id } })).model as any;

  /** A write with the current model version. */
  const write = async (who: Person, method: 'post' | 'put' | 'patch', id: string, rest: string, body: unknown, api = app.api) =>
    api.send(method, path(id, rest), { token: who.token, body, headers: { 'If-Match': String(await versionOf(id)) } });

  /** The document, the element rows and the history: what a refused write leaves as it was. */
  const stateOf = async (id: string) => ({
    model: await app.prisma.semanticModel.findUniqueOrThrow({ where: { id }, select: { model: true, modelVersion: true } }),
    elements: await app.prisma.semanticModelElement.findMany({ where: { semanticModelId: id }, orderBy: [{ kind: 'asc' }, { key: 'asc' }] }),
    versions: await app.prisma.changeVersion.count({ where: { semanticModelId: id } }),
    sources: await app.prisma.semanticModelSource.count({ where: { semanticModelId: id } }),
  });

  /** The element rows of a model, made on the first read. */
  const rowOf = async (id: string, kind: string, key: string) => {
    await get(owner, id, '/elements');
    return app.prisma.semanticModelElement.findFirstOrThrow({ where: { semanticModelId: id, kind: kind as never, key } });
  };

  const REFUSED = { code: 'CONNECTION_ACCESS_REQUIRED', details: { sourceKeys: ['shop'] } };

  /** 403 `CONNECTION_ACCESS_REQUIRED`, the model as before and nothing sent to the data source. */
  async function refused(id: string, send: () => PromiseLike<{ status: number; body: any; text: string }>, details: object = REFUSED) {
    const before = await stateOf(id);
    const opened = app.trap.opened;
    const res = await send();
    expect([res.status, res.text]).toEqual([403, res.text]);
    expect(res.body).toMatchObject(details);
    expect(app.trap.opened).toBe(opened);
    expect(await stateOf(id)).toEqual(before);
  }

  const dataset = (document: any, name: string) => document.semantic_model[0].datasets.find((d: any) => d.name === name);
  const fieldOf = (document: any, ds: string, name: string) => dataset(document, ds).fields.find((f: any) => f.name === name);
  const changed = async (id: string, change: (definition: any, document: any) => void) => {
    const document = structuredClone(await documentOf(id));
    change(document.semantic_model[0], document);
    return document;
  };
  const addColumn = (id: string) => changed(id, (_, document) => dataset(document, 'orders').fields.push(typed('secret_column', 'text')));

  /** A scripted chat model for the draft route, with a usable answer of each kind; counts the calls. */
  function scriptedDrafts() {
    const llm = fakeSuggestLlm((prompt) =>
      prompt.includes('You describe one database table')
        ? { dataset: { name: 'orders', label: 'Orders', description: 'One row per order.', synonyms: [], instructions: null }, fields: [] }
        : prompt.includes('You propose relationships')
          ? { relationships: [] }
          : { metrics: [{ name: 'paid_total', expression: 'SUM(orders.amount)', description: 'Paid.', question: 'What was paid?', datasets: ['orders'], synonyms: [], label: 'Paid' }] },
    );
    const service = <T>(type: new (...args: any[]) => T) => app.real.module.get(type, { strict: false }) as any;
    beforeAll(() => {
      jest.spyOn(service(AgentService), 'resolveAgentConfig').mockResolvedValue({ provider: 'openai' } as never);
      jest.spyOn(service(LlmService), 'resolveProviderType').mockResolvedValue('openai' as never);
      jest.spyOn(service(LlmService), 'resolveModelName').mockResolvedValue('scripted' as never);
      jest.spyOn(service(LlmService), 'getChatModel').mockResolvedValue(llm.llm as never);
    });
    afterAll(() => jest.restoreAllMocks());
    return llm;
  }

  const draft = (who: Person, id: string, body: object) => app.api.send('post', path(id, '/elements/draft'), { token: who.token, body });

  // ─── What the model answers about itself ──────────────────────────────────

  it('says who may read the warehouse, and names the missing connection to an editor without an email', async () => {
    const id = await model();
    const theirs = await get(editor, id);
    expect(theirs.status).toBe(200);
    expect(theirs.body.data.access).toMatchObject({
      level: 'edit',
      canReadWarehouse: false,
      missingSources: [{ sourceKey: 'shop', ownerName: 'Olga Dueña' }],
    });
    expect(JSON.stringify(theirs.body.data.access)).not.toContain('@');
    expect((await get(trusted, id)).body.data.access).toMatchObject({ canReadWarehouse: true, missingSources: [] });
  });

  // ─── A column cannot be added, by any path ────────────────────────────────

  describe('a column an editor without the connection tries to add', () => {
    it('by PATCH', async () => {
      const id = await model();
      const document = await addColumn(id);
      await refused(id, () => write(editor, 'patch', id, '', { model: document }));
      expect((await write(trusted, 'patch', id, '', { model: document })).status).toBe(200);
    });

    it('by creating an element', async () => {
      const id = await model();
      await rowOf(id, 'dataset', 'orders');
      const body = { kind: 'field', dataset: 'orders', fragment: typed('secret_column', 'text') };
      await refused(id, () => write(editor, 'post', id, '/elements', body));
    });

    it('by replacing a field, and by replacing a dataset', async () => {
      const id = await model();
      const field = await rowOf(id, 'field', 'orders.amount');
      const orders = await rowOf(id, 'dataset', 'orders');
      const document = await documentOf(id);
      const elsewhere = { ...fieldOf(document, 'orders', 'amount'), expression: expr('secret_column') };
      await refused(id, () => write(editor, 'put', id, `/elements/${field.id}`, { fragment: elsewhere }));
      await refused(id, () => write(editor, 'put', id, `/elements/${field.id}`, { fragment: elsewhere, dryRun: true }));
      const wider = structuredClone(dataset(document, 'orders'));
      wider.fields.push(typed('secret_column', 'text'));
      await refused(id, () => write(editor, 'put', id, `/elements/${orders.id}`, { fragment: wider }));
    });

    it('by importing YAML or JSON, a dry run included', async () => {
      const id = await model();
      const document = JSON.stringify(await addColumn(id));
      for (const mode of ['merge', 'replace']) {
        for (const dryRun of [true, false]) {
          await refused(id, () => write(editor, 'post', id, '/import', { document, format: 'json', mode, dryRun }));
        }
      }
    });

    it('by restoring one element or the whole model to when the column was there', async () => {
      const id = await model(await (async () => {
        const document = authoringDocument();
        dataset(document, 'notes').fields.push(typed('secret_column', 'text'));
        return document;
      })());
      // The first read of the history stores version 1; the owner then removes the column
      const first = (await get(owner, id, '/history')).body.data.items[0].version;
      const without = await changed(id, (_, document) => {
        const notes = dataset(document, 'notes');
        notes.fields = notes.fields.filter((f: any) => f.name !== 'secret_column');
      });
      expect((await write(owner, 'patch', id, '', { model: without })).status).toBe(200);
      const removal = (await get(owner, id, '/history')).body.data.items[0].version;
      const items = (await get(owner, id, `/history/${removal}`)).body.data.items;
      const lineageId = items.find((i: any) => i.kind === 'field' && i.key === 'notes.secret_column').lineageId;

      for (const rest of [`/history/${first}/elements/${lineageId}/restore`, `/history/${first}/restore`]) {
        const before = await stateOf(id);
        const opened = app.trap.opened;
        const preview = await write(editor, 'post', id, rest, { dryRun: true });
        // A preview says so without writing: refused outright, or a refusal in the answer
        if (preview.status === 200) {
          expect(preview.body.data).toMatchObject({ canRestore: false });
          expect(preview.body.data.refusals.map((r: any) => r.code)).toContain('CONNECTION_ACCESS_REQUIRED');
        } else {
          expect([preview.status, preview.body.code]).toEqual([403, 'CONNECTION_ACCESS_REQUIRED']);
        }
        expect(app.trap.opened).toBe(opened);
        expect(await stateOf(id)).toEqual(before);
        await refused(id, () => write(editor, 'post', id, rest, {}), { code: 'CONNECTION_ACCESS_REQUIRED' });
      }
    });

    it('by applying a regenerated version', async () => {
      const id = await model();
      const row = await rowOf(id, 'field', 'orders.amount');
      const fragment = { ...fieldOf(await documentOf(id), 'orders', 'amount'), expression: expr('secret_column') };
      await app.prisma.semanticModelElement.update({
        where: { id: row.id },
        data: { reviewStatus: 'accepted', proposal: { kind: 'field', key: 'orders.amount', fragment, source: 'regeneration', runId: randomUUID() } },
      });
      await refused(id, () => write(editor, 'post', id, `/elements/${row.id}/proposal`, { action: 'apply' }));
      // Dismissing is a review, not a change of the model
      expect((await write(editor, 'post', id, `/elements/${row.id}/proposal`, { action: 'dismiss' })).status).toBeLessThan(300);
    });
  });

  // ─── Workbooks ────────────────────────────────────────────────────────────

  async function job(who: Person, id: string, jobId: string) {
    for (let i = 0; i < 400; i++) {
      const res = await get(who, id, `/excel/jobs/${jobId}`);
      expect(res.status).toBe(200);
      if (res.body.data.progress.status !== 'running') return res.body.data;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('the job did not end');
  }

  async function exported(who: Person, id: string): Promise<Buffer> {
    const started = await app.api.send('post', path(id, '/excel/export'), { token: who.token });
    expect(started.status).toBe(202);
    await job(who, id, started.body.data.jobId);
    const file = await raw(who, 'get', path(id, `/excel/jobs/${started.body.data.jobId}/file`)).buffer(true).parse(binary);
    return file.body as Buffer;
  }

  async function checkedFile(who: Person, id: string, bytes: Buffer) {
    const res = await raw(who, 'post', path(id, '/excel/check'))
      .field('mode', 'merge')
      .attach('file', bytes, 'model.xlsx');
    expect(res.status).toBe(202);
    const done = await job(who, id, res.body.data.jobId);
    return { jobId: res.body.data.jobId as string, done };
  }

  const apply = (who: Person, id: string, checkJobId: string) => app.api.send('post', path(id, '/excel/import'), { token: who.token, body: { checkJobId } });

  const withNewRow = (bytes: Buffer) =>
    new Book(bytes).append('Fields', 'Field', [{ Dataset: 'orders', Field: 'secret_column', 'Data type': 'text', Expression: 'secret_column' }]).bytes();
  const withNewText = (bytes: Buffer) => new Book(bytes).edit('Fields', 'Field', 'amount', 'Description', 'The amount of the order.').bytes();

  describe('a workbook of an editor without the connection', () => {
    it('cannot add a column: the check says so and there is nothing to import', async () => {
      const id = await model();
      const bytes = withNewRow(await exported(editor, id));
      const before = await stateOf(id);
      const opened = app.trap.opened;
      const { jobId, done } = await checkedFile(editor, id, bytes);
      expect(done.report.valid).toBe(false);
      expect(done.report.problems.map((p: any) => p.code)).toContain('CONNECTION_ACCESS_REQUIRED');
      const res = await apply(editor, id, jobId);
      expect([res.status, res.body.code]).toEqual([409, 'CHECK_HAS_PROBLEMS']);
      expect(app.trap.opened).toBe(opened);
      expect((await stateOf(id)).model).toEqual(before.model);
    });

    it('changes a text', async () => {
      const id = await model();
      const { jobId, done } = await checkedFile(editor, id, withNewText(await exported(editor, id)));
      expect(done.report).toMatchObject({ valid: true, changesTotal: 1 });
      const started = await apply(editor, id, jobId);
      expect(started.status).toBe(202);
      expect((await job(editor, id, started.body.data.jobId)).progress.status).toBe('completed');
      expect(fieldOf(await documentOf(id), 'orders', 'amount').description).toBe('The amount of the order.');
    });

    it('is not applied when the grant on the connection went between the check and the import', async () => {
      const leaving = await app.person('Lola Antes');
      const id = await model(authoringDocument(), [[leaving, 'edit']]);
      const grant = await app.prisma.accessGrant.create({ data: { connectionId: connection, subject: 'user', level: 'use', userId: leaving.id } });
      const { jobId, done } = await checkedFile(leaving, id, withNewRow(await exported(leaving, id)));
      expect(done.report.valid).toBe(true);
      await app.prisma.accessGrant.delete({ where: { id: grant.id } });

      const before = await stateOf(id);
      const opened = app.trap.opened;
      const res = await apply(leaving, id, jobId);
      if (res.status === 202) expect((await job(leaving, id, res.body.data.jobId)).progress.status).toBe('failed');
      else expect([403, 409]).toContain(res.status);
      expect((await stateOf(id)).model).toEqual(before.model);
      expect(app.trap.opened).toBe(opened);
    });

    it('is not applied when the grant on the model went between the check and the import', async () => {
      const leaving = await app.person('Luis Antes');
      const id = await model(authoringDocument(), [[leaving, 'edit']]);
      const { jobId } = await checkedFile(leaving, id, withNewText(await exported(leaving, id)));
      await app.prisma.accessGrant.deleteMany({ where: { semanticModelId: id, userId: leaving.id } });
      const res = await apply(leaving, id, jobId);
      expect(res.status).toBe(404);
      expect(fieldOf(await documentOf(id), 'orders', 'amount').description).toBeUndefined();
    });
  });

  // ─── Texts change by each path ────────────────────────────────────────────

  describe('a text an editor without the connection changes', () => {
    const TEXT = 'What was paid.';

    async function ok(id: string, send: () => PromiseLike<{ status: number; text: string }>) {
      const opened = app.trap.opened;
      const res = await send();
      expect([res.status < 300, res.text]).toEqual([true, res.text]);
      expect(app.trap.opened).toBe(opened);
      expect(fieldOf(await documentOf(id), 'orders', 'amount').description).toBe(TEXT);
    }
    const described = (id: string) => changed(id, (_, document) => (fieldOf(document, 'orders', 'amount').description = TEXT));

    it('by PATCH', async () => {
      const id = await model();
      const document = await described(id);
      await ok(id, () => write(editor, 'patch', id, '', { model: document }));
    });

    it('by replacing the element', async () => {
      const id = await model();
      const row = await rowOf(id, 'field', 'orders.amount');
      const fragment = { ...fieldOf(await documentOf(id), 'orders', 'amount'), description: TEXT };
      await ok(id, () => write(editor, 'put', id, `/elements/${row.id}`, { fragment }));
    });

    it('by importing JSON', async () => {
      const id = await model();
      const document = JSON.stringify(await described(id));
      await ok(id, () => write(editor, 'post', id, '/import', { document, format: 'json', mode: 'merge' }));
    });

    it('by importing the Ossie 0.3 export with one text changed', async () => {
      const id = await model();
      const exportedDocument = await raw(editor, 'get', path(id, '/export?format=json&spec=0.3')).buffer(true).parse(binary);
      expect(exportedDocument.status).toBe(200);
      const document = JSON.parse((exportedDocument.body as Buffer).toString('utf8'));
      const definition = document.semantic_model ? document.semantic_model[0] : document;
      definition.datasets.find((d: any) => d.name === 'orders').fields.find((f: any) => f.name === 'amount').description = TEXT;
      await ok(id, () => write(editor, 'post', id, '/import', { document: JSON.stringify(document), format: 'json', mode: 'replace' }));
    });

    it('by restoring an element, and the whole model, to an older text', async () => {
      const id = await model(
        (() => {
          const document = authoringDocument();
          fieldOf(document, 'orders', 'amount').description = TEXT;
          return document;
        })(),
      );
      const first = (await get(owner, id, '/history')).body.data.items[0].version;
      const redescribe = async () => {
        const document = await changed(id, (_, d) => (fieldOf(d, 'orders', 'amount').description = 'Something else.'));
        expect((await write(owner, 'patch', id, '', { model: document })).status).toBe(200);
        return (await get(owner, id, '/history')).body.data.items[0].version as number;
      };
      const later = await redescribe();
      const items = (await get(owner, id, `/history/${later}`)).body.data.items;
      const lineageId = items.find((i: any) => i.key === 'orders.amount').lineageId;
      await ok(id, () => write(editor, 'post', id, `/history/${first}/elements/${lineageId}/restore`, {}));
      await redescribe();
      await ok(id, () => write(editor, 'post', id, `/history/${first}/restore`, {}));
    });

    it('by applying a regenerated version', async () => {
      const id = await model();
      const row = await rowOf(id, 'field', 'orders.amount');
      const fragment = { ...fieldOf(await documentOf(id), 'orders', 'amount'), description: TEXT };
      await app.prisma.semanticModelElement.update({
        where: { id: row.id },
        data: { reviewStatus: 'accepted', proposal: { kind: 'field', key: 'orders.amount', fragment, source: 'regeneration', runId: randomUUID() } },
      });
      await ok(id, () => write(editor, 'post', id, `/elements/${row.id}/proposal`, { action: 'apply' }));
    });
  });

  // ─── Routes that read the connection ──────────────────────────────────────

  describe('a route that reads the connection', () => {
    let id: string;
    const rows: Record<string, string> = {};

    beforeAll(async () => {
      id = await model();
      for (const [name, kind, key] of [
        ['dataset', 'dataset', 'orders'],
        ['field', 'field', 'orders.amount'],
        ['relationship', 'relationship', 'orders_to_customers'],
        ['metric', 'metric', 'total_revenue'],
      ]) {
        rows[name] = (await rowOf(id, kind, key)).id;
      }
    });

    const ROUTES: [string, 'get' | 'post', () => string, unknown?][] = [
      ['recheck of a relationship', 'post', () => `/elements/${rows.relationship}/recheck`, {}],
      ['recheck of a metric', 'post', () => `/elements/${rows.metric}/recheck`, {}],
      ['columns of a dataset', 'get', () => `/elements/${rows.dataset}/columns`, undefined],
      ['remap of a field', 'post', () => `/elements/${rows.field}/remap`, { toColumn: 'customer_id' }],
      ['remap preview', 'post', () => `/elements/${rows.field}/remap`, { toColumn: 'customer_id', dryRun: true }],
      ['tables not in the model', 'get', () => '/tables/available', undefined],
      ['dataset from a table', 'post', () => '/elements/from-table', { table: 'public.returns' }],
      ['dataset from a query', 'post', () => '/elements/from-query', { sql: 'SELECT 1 AS a', name: 'uno', primaryKey: ['a'] }],
      ['query test', 'post', () => '/dataset-queries/test', { sql: 'SELECT * FROM public.orders' }],
      ['query draft', 'post', () => '/dataset-queries/draft', { request: 'orders of this year' }],
      ['check of a new dataset', 'post', () => '/elements/check', { kind: 'dataset', fragment: returnsDataset(), run: true }],
      ['check of a metric', 'post', () => '/elements/check', { kind: 'metric', fragment: { name: 'm', expression: expr('SUM(orders.amount)') }, run: true }],
      ['drift', 'get', () => '/drift', undefined],
      ['regeneration', 'post', () => '/runs', { scope: 'datasets', datasets: ['orders'] }],
      ['regeneration after a change of the context', 'post', () => '/runs', { scope: 'context_change', datasets: ['orders'] }],
    ];

    it.each(ROUTES)('%s: refused to an editor without it before anything is opened', async (_name, method, rest, body) => {
      await refused(id, () => write(editor, method as 'post', id, rest(), body));
    });

    it('reaches the data source for a person with the connection, so the trap is wired', async () => {
      const opened = app.trap.opened;
      await get(trusted, id, `/elements/${rows.dataset}/columns`);
      expect(app.trap.opened).toBeGreaterThan(opened);
    });

    it('a regeneration is let past the connections for a person with them', async () => {
      const res = await write(trusted, 'post', id, '/runs', { scope: 'context_change', datasets: ['orders'] });
      expect([res.status, res.body.code]).toEqual([409, 'LLM_NOT_CONFIGURED']);
    });

    it('drift is refused to a reader without it, and the stored model is still read', async () => {
      const reader = await app.person('Rita Lee');
      await app.prisma.accessGrant.create({ data: { semanticModelId: id, subject: 'user', level: 'use', userId: reader.id } });
      await refused(id, () => get(reader, id, '/drift'));
      expect((await get(reader, id, '/yaml')).status).toBe(200);
    });
  });

  describe('an AI draft', () => {
    const llm = scriptedDrafts();
    let id: string;
    const rows: Record<string, string> = {};

    beforeAll(async () => {
      id = await model();
      rows.dataset = (await rowOf(id, 'dataset', 'orders')).id;
      rows.relationship = (await rowOf(id, 'relationship', 'orders_to_customers')).id;
      rows.metric = (await rowOf(id, 'metric', 'total_revenue')).id;
    });

    const STRUCTURE: [string, () => object][] = [
      ['a relationship between two datasets', () => ({ kind: 'relationship', from: 'orders', to: 'customers' })],
      ['a relationship of one dataset', () => ({ kind: 'relationship', dataset: 'orders' })],
      ['a stored relationship', () => ({ kind: 'relationship', elementId: rows.relationship })],
      ['a new metric', () => ({ kind: 'metric', request: 'what was paid' })],
      ['a new metric of one dataset', () => ({ kind: 'metric', request: 'what was paid', dataset: 'orders' })],
      ['a stored metric', () => ({ kind: 'metric', elementId: rows.metric })],
    ];

    it.each(STRUCTURE)('of %s needs the connection, and without it no model is asked', async (_name, body) => {
      const before = llm.prompts.length;
      await refused(id, () => draft(editor, id, body()));
      expect(llm.prompts.length).toBe(before);

      const allowed = await draft(trusted, id, body());
      expect([allowed.status, allowed.text]).toEqual([200, allowed.text]);
      expect(llm.prompts.length).toBeGreaterThan(before);
    });

    it('of the texts of a dataset needs no connection, and reads nothing from the data source', async () => {
      const before = llm.prompts.length;
      const opened = app.trap.opened;
      const res = await draft(editor, id, { kind: 'dataset', elementId: rows.dataset });
      expect([res.status, res.text]).toEqual([200, res.text]);
      expect(llm.prompts.length).toBeGreaterThan(before);
      expect(app.trap.opened).toBe(opened);
    });
  });

  describe('the generation context without the connection', () => {
    const TEXT = 'Orders are billed at the end of each month.';
    let id: string;
    let reader: Person;

    beforeAll(async () => {
      reader = await app.person('Rosa Lectora');
      id = await model(authoringDocument(), [[editor, 'edit'], [trusted, 'edit'], [reader, 'use']]);
      const saved = await write(editor, 'put', id, '/context', { parts: [{ kind: 'text', title: 'Notas', text: TEXT }] });
      expect([saved.status, saved.text]).toEqual([200, saved.text]);
    });

    it('a section is read with the model it belongs to, and with no other', async () => {
      const section = await app.prisma.semanticModelContextSection.findFirstOrThrow({ where: { part: { semanticModelId: id } } });
      const rest = `/context/sections/${section.id}`;
      const read = await get(reader, id, rest);
      expect([read.status, read.body.data?.text]).toEqual([200, TEXT]);
      const others = await get(stranger, id, rest);
      expect([others.status, others.text.includes('SECTION')]).toEqual([404, false]);
      const elsewhere = await get(editor, await model(), rest);
      expect([elsewhere.status, elsewhere.body.code]).toEqual([404, 'CONTEXT_SECTION_NOT_FOUND']);
    });

    it('its impact is told to an editor, who asks nothing of the data source', async () => {
      const before = await stateOf(id);
      const opened = app.trap.opened;
      const parts = [{ kind: 'text', title: 'Notas', text: 'The table public.returns holds what came back.' }];
      const res = await app.api.send('post', path(id, '/context/impact'), { token: editor.token, body: { parts } });
      expect([res.status, res.text]).toEqual([200, res.text]);
      expect(res.body.data.changes.length).toBeGreaterThan(0);
      expect(app.trap.opened).toBe(opened);
      expect(await stateOf(id)).toEqual(before);
    });
  });

  // ─── Ways around the rule ─────────────────────────────────────────────────

  describe('an editor without the connection does not get structure in by', () => {
    const attempts: [string, (definition: any, document: any) => void][] = [
      ['swapping the names of two fields', (_, document) => {
        const amount = fieldOf(document, 'orders', 'amount');
        const date = fieldOf(document, 'orders', 'order_date');
        [amount.name, date.name] = ['order_date', 'amount'];
      }],
      ['swapping the columns of two fields', (_, document) => {
        const amount = fieldOf(document, 'orders', 'amount');
        const date = fieldOf(document, 'orders', 'order_date');
        [amount.expression, date.expression] = [date.expression, amount.expression];
      }],
      ['a column that differs in case only', (_, document) => (fieldOf(document, 'orders', 'amount').expression = expr('Amount'))],
      ['a quoted column that differs in case only', (_, document) => (fieldOf(document, 'orders', 'amount').expression = expr('"AMOUNT"'))],
      ['a table that differs in quoting and case', (_, document) => (dataset(document, 'orders').source = 'db.public."Orders"')],
      ['a primary key', (_, document) => (dataset(document, 'orders').primary_key = ['customer_id'])],
      ['the data type of a field', (_, document) => setKnectaValues(fieldOf(document, 'orders', 'amount'), { data_type: 'text' })],
      ['a key nothing knows', (_, document) => (fieldOf(document, 'orders', 'amount').filter = 'secret_column > 0')],
      ['a key nothing knows under ai_context', (_, document) => (fieldOf(document, 'orders', 'amount').ai_context.expression = 'secret_column')],
      ['an extension of another vendor', (_, document) => (dataset(document, 'orders').custom_extensions = [{ vendor_name: 'DBT', data: '{"sql":"SELECT secret_column"}' }])],
      ['a second semantic model', (_, document) => document.semantic_model.push({ name: 'other', datasets: [returnsDataset()] })],
      ['a second field of the same name', (_, document) => dataset(document, 'orders').fields.push({ name: 'amount', expression: expr('secret_column') })],
      ['a field without a name', (_, document) => dataset(document, 'orders').fields.push({ expression: expr('secret_column') })],
      ['a metric on a dataset', (_, document) => (dataset(document, 'orders').metrics = [{ name: 'hidden', expression: expr('SUM(secret_column)') }])],
      ['a new join', (d) => d.relationships.push({ name: 'x', from: 'orders', to: 'customers', from_columns: ['order_id'], to_columns: ['customer_id'] })],
      ['another join', (d) => (d.relationships[0].from_columns = ['order_id'])],
    ];

    it.each(attempts)('%s', async (name, change) => {
      const id = await model();
      const document = await changed(id, change);
      const before = await stateOf(id);
      const opened = app.trap.opened;
      const res = await write(editor, 'patch', id, '', { model: document });
      // Refused by the rule, or by the schema before it
      expect([name, res.status === 403 || res.status === 422 || res.status === 400, res.text]).toEqual([name, true, res.text]);
      expect((await stateOf(id)).model).toEqual(before.model);
      expect(app.trap.opened).toBe(opened);
    });

    // A rename to a name a formula already uses is structure: that formula would read the element from now on
    describe('renaming a field to a name a formula already reads', () => {
      const ghost = { name: 'dangling', expression: expr('SUM(orders.ghost)') };
      const withFormula = () => {
        const stored = authoringDocument();
        stored.semantic_model[0].metrics.push(ghost);
        return stored;
      };
      const renamed = async (id: string) => ({ ...fieldOf(await documentOf(id), 'orders', 'order_date'), name: 'ghost' });

      it('by PATCH', async () => {
        const id = await model(withFormula());
        const document = await changed(id, (_, d) => (fieldOf(d, 'orders', 'order_date').name = 'ghost'));
        await refused(id, () => write(editor, 'patch', id, '', { model: document }));
      });

      it('by replacing the field', async () => {
        const id = await model(withFormula());
        const row = await rowOf(id, 'field', 'orders.order_date');
        const fragment = await renamed(id);
        await refused(id, () => write(editor, 'put', id, `/elements/${row.id}`, { fragment }));
      });

      it('when the formula is one of a rejected metric, which can be accepted again', async () => {
        const id = await model(withFormula());
        const metric = await rowOf(id, 'metric', 'dangling');
        expect((await write(owner, 'patch', id, `/elements/${metric.id}`, { reviewStatus: 'rejected' })).status).toBe(200);
        const row = await rowOf(id, 'field', 'orders.order_date');
        const fragment = await renamed(id);
        await refused(id, () => write(editor, 'put', id, `/elements/${row.id}`, { fragment }));
      });
    });

    it('but renames a field to a free name', async () => {
      const id = await model();
      const row = await rowOf(id, 'field', 'orders.amount');
      const fragment = { ...fieldOf(await documentOf(id), 'orders', 'amount'), name: 'paid' };
      // The field keeps reading its column
      const res = await write(editor, 'put', id, `/elements/${row.id}`, { fragment });
      expect([res.status, res.text]).toEqual([200, res.text]);
      expect(fieldOf(await documentOf(id), 'orders', 'paid').expression.dialects[0].expression).toBe('amount');
    });

    it('rejecting a metric, changing it and accepting it again', async () => {
      const id = await model();
      const original = await documentOf(id);
      const row = await rowOf(id, 'metric', 'total_revenue');
      expect((await write(editor, 'patch', id, `/elements/${row.id}`, { reviewStatus: 'rejected' })).status).toBe(200);

      const forged = { name: 'total_revenue', expression: expr('SUM(orders.order_id)') };
      const before = await stateOf(id);
      const replaced = await write(editor, 'put', id, `/elements/${row.id}`, { fragment: forged });
      expect([403, 409]).toContain(replaced.status);
      await refused(id, () => write(editor, 'post', id, '/elements', { kind: 'metric', fragment: forged }));
      const document = await changed(id, (d) => d.metrics.push(forged));
      await refused(id, () => write(editor, 'patch', id, '', { model: document }));
      await refused(id, () => write(editor, 'post', id, '/import', { document: JSON.stringify(document), format: 'json', mode: 'merge' }));
      expect(await stateOf(id)).toEqual(before);

      expect((await write(editor, 'patch', id, `/elements/${row.id}`, { reviewStatus: 'accepted' })).status).toBe(200);
      const metric = (d: any) => d.semantic_model[0].metrics.find((m: any) => m.name === 'total_revenue').expression;
      expect(metric(await documentOf(id))).toEqual(metric(original));
    });
  });

  // ─── Two sources ──────────────────────────────────────────────────────────

  describe('a model of two connections, of which the editor has one', () => {
    let support: string;
    let half: Person;

    beforeAll(async () => {
      half = await app.person('Hugo Mitad');
      support = await app.connection(owner);
      await app.prisma.accessGrant.create({ data: { connectionId: connection, subject: 'user', level: 'use', userId: half.id } });
    });

    const twoSources = async () => {
      const document = authoringDocument();
      for (const name of ['customers', 'orders', 'notes']) setKnectaValues(dataset(document, name), { source_key: 'shop' });
      const tickets = { name: 'tickets', source: 'support.public.tickets', fields: [typed('ticket_id'), typed('order_id')] };
      setKnectaValues(tickets, { source_key: 'support' });
      document.semantic_model[0].datasets.push(tickets);
      return app.model(owner, [['shop', connection], ['support', support]], [[half, 'edit']], document);
    };
    const SUPPORT = { code: 'CONNECTION_ACCESS_REQUIRED', details: { sourceKeys: ['support'] } };
    const own = () => {
      const added: any = returnsDataset();
      setKnectaValues(added, { source_key: 'shop' });
      return added;
    };

    describe('an AI draft', () => {
      const llm = scriptedDrafts();

      it('of a relationship or a metric needs the connections of the datasets it is about, all when it names none or one end of a relationship', async () => {
        const id = await twoSources();
        const tickets = (await rowOf(id, 'dataset', 'tickets')).id;
        for (const body of [
          { kind: 'metric', request: 'what was paid', dataset: 'orders' },
          { kind: 'relationship', from: 'orders', to: 'customers' },
          { kind: 'dataset', elementId: tickets },
        ]) {
          const res = await draft(half, id, body);
          expect([body, res.status, res.text]).toEqual([body, 200, res.text]);
        }
        const before = llm.prompts.length;
        for (const body of [
          { kind: 'metric', request: 'tickets so far', dataset: 'tickets' },
          { kind: 'metric', request: 'tickets so far' },
          { kind: 'relationship', from: 'tickets', to: 'orders' },
          { kind: 'relationship', dataset: 'tickets' },
          { kind: 'relationship', dataset: 'orders' },
          { kind: 'relationship', from: 'orders' },
        ]) {
          await refused(id, () => draft(half, id, body), SUPPORT);
        }
        expect(llm.prompts.length).toBe(before);
      });

      it('of a metric also needs the connections of the datasets joined to the one it names', async () => {
        const id = await twoSources();
        const metric = { kind: 'metric', request: 'what was paid', dataset: 'orders' };
        const alone = await draft(half, id, metric);
        expect([alone.status, alone.text]).toEqual([200, alone.text]);
        expect(llm.prompts.at(-1)).not.toContain('ticket_id');

        const joined = await changed(id, (d) => d.relationships.push(returnsToOrders('tickets_to_orders', { from: 'tickets' })));
        expect((await write(owner, 'patch', id, '', { model: joined })).status).toBe(200);
        const row = (await rowOf(id, 'metric', 'total_revenue')).id;
        const before = llm.prompts.length;
        await refused(id, () => draft(half, id, metric), SUPPORT);
        await refused(id, () => draft(half, id, { kind: 'metric', elementId: row, dataset: 'orders' }), SUPPORT);
        // A stored metric without a named dataset is drafted over all of them
        await refused(id, () => draft(half, id, { kind: 'metric', elementId: row }), SUPPORT);
        expect(llm.prompts.length).toBe(before);
        // `notes` is joined to nothing
        const other = await draft(half, id, { ...metric, dataset: 'notes' });
        expect([other.status, other.text]).toEqual([200, other.text]);
      });
    });

    it('takes a dataset from their own connection', async () => {
      const id = await twoSources();
      const document = await changed(id, (d) => d.datasets.push(own()));
      const res = await write(half, 'patch', id, '', { model: document });
      expect([res.status, res.text]).toEqual([200, res.text]);
    });

    it('refuses the same dataset pointed at the connection they lack', async () => {
      const id = await twoSources();
      const moved = own();
      setKnectaValues(moved, { source_key: 'support' });
      moved.source = 'support.public.returns';
      const document = await changed(id, (d) => d.datasets.push(moved));
      await refused(id, () => write(half, 'patch', id, '', { model: document }), SUPPORT);
    });

    it('refuses to move a dataset to or from the connection they lack', async () => {
      const id = await twoSources();
      for (const [name, key] of [['notes', 'support'], ['tickets', 'shop']]) {
        const document = await changed(id, (_, d) => setKnectaValues(dataset(d, name), { source_key: key }));
        await refused(id, () => write(half, 'patch', id, '', { model: document }), SUPPORT);
      }
    });

    it('refuses a relationship and a metric that span both', async () => {
      const id = await twoSources();
      const join = returnsToOrders('tickets_to_orders', { from: 'tickets' });
      const joined = await changed(id, (d) => d.relationships.push(join));
      await refused(id, () => write(half, 'patch', id, '', { model: joined }), SUPPORT);
      const metric = { name: 'tickets_per_order', expression: expr('COUNT(tickets.ticket_id) / COUNT(orders.order_id)') };
      const measured = await changed(id, (d) => d.metrics.push(metric));
      await refused(id, () => write(half, 'patch', id, '', { model: measured }), SUPPORT);
    });

    it('takes a metric on their own connection, and hides nothing of the other behind a subquery', async () => {
      const id = await twoSources();
      const mine = await changed(id, (d) => d.metrics.push({ name: 'paid', expression: expr('MAX(orders.amount)') }));
      expect((await write(half, 'patch', id, '', { model: mine })).status).toBe(200);
      const hidden = await changed(id, (d) =>
        d.metrics.push({ name: 'sneaky', expression: expr('MAX(orders.amount) + (SELECT COUNT(*) FROM support.public.tickets)') }),
      );
      await refused(id, () => write(half, 'patch', id, '', { model: hidden }), SUPPORT);
    });
  });

  // ─── Runs ─────────────────────────────────────────────────────────────────

  describe('runs of another person', () => {
    let id: string;
    let ofModel: string;
    let without: string;
    let admin: Person;

    beforeAll(async () => {
      admin = await app.person('Ada Admin', 'admin');
      id = await model(authoringDocument(), [[editor, 'edit']]);
      const base = { connectionId: connection, databaseName: 'db', status: 'failed' as const, createdByUserId: owner.id };
      ofModel = (await app.prisma.semanticModelRun.create({ data: { ...base, semanticModelId: id } })).id;
      without = (await app.prisma.semanticModelRun.create({ data: { ...base, name: 'Sin modelo' } })).id;
    });

    const listed = async (who: Person) => {
      const res = await app.api.send('get', '/api/semantic-models/runs?pageSize=100', { token: who.token });
      expect(res.status).toBe(200);
      return { total: res.body.data.total as number, ids: res.body.data.items.map((r: any) => r.id) as string[] };
    };
    const run = (who: Person, runId: string) => app.api.send('get', `/api/semantic-models/runs/${runId}`, { token: who.token });

    it('are read with the model they belong to; one without a model only by its starter and administrators', async () => {
      expect((await run(editor, ofModel)).status).toBe(200);
      expect((await run(editor, without)).status).toBe(404);
      expect((await run(stranger, ofModel)).status).toBe(404);
      expect((await run(stranger, without)).status).toBe(404);
      expect((await run(owner, without)).status).toBe(200);
      expect((await run(admin, without)).status).toBe(200);
    });

    it('are neither listed nor counted for a person who does not reach them', async () => {
      expect(await listed(stranger)).toEqual({ total: 0, ids: [] });
      const theirs = await listed(editor);
      expect(theirs.ids).toContain(ofModel);
      expect(theirs.ids).not.toContain(without);
      expect(theirs.total).toBe(theirs.ids.length);
    });

    it('name a connection that the model does not have only to those who may use it', async () => {
      const other = await app.connection(stranger, [owner]);
      const added = { connectionId: other, databaseName: 'db', status: 'failed' as const, createdByUserId: owner.id, semanticModelId: id };
      const runId = (await app.prisma.semanticModelRun.create({ data: added })).id;
      const { name } = await app.prisma.dataConnection.findUniqueOrThrow({ where: { id: other } });
      for (const [who, expected] of [[editor, null], [owner, name], [admin, name]] as [Person, string | null][]) {
        const one = await run(who, runId);
        const ofTheModel = await get(who, id, '/runs');
        const all = await app.api.send('get', '/api/semantic-models/runs?pageSize=100', { token: who.token });
        const found = [one.body.data, ...[ofTheModel.body.data, all.body.data.items].map((list) => list.find((r: any) => r.id === runId))];
        expect([who.name, ...found.map((r) => r.sources[0].connectionName)]).toEqual([who.name, expected, expected, expected]);
      }
      // The connection of the model itself is named to everyone who reads the model
      expect((await run(editor, ofModel)).body.data.sources[0].connectionName).toEqual(expect.any(String));
    });

    it.each(['/traces', '/cancel', ''])('a run without a model is unknown to others on %s', async (rest) => {
      const method = rest === '/traces' ? 'get' : rest === '/cancel' ? 'post' : 'delete';
      const res = await app.api.send(method, `/api/semantic-models/runs/${without}${rest}`, { token: editor.token });
      expect(res.status).toBe(404);
      expect(await app.prisma.semanticModelRun.count({ where: { id: without } })).toBe(1);
    });

    it('cannot be copied into a draft through fromRunId by a person who does not reach them', async () => {
      for (const [who, runId] of [[stranger, ofModel], [stranger, without], [editor, without]] as [Person, string][]) {
        const res = await app.api.send('post', '/api/semantic-models/drafts', { token: who.token, body: { fromRunId: runId } });
        expect([who.name, res.status]).toEqual([who.name, 404]);
        expect(JSON.stringify(res.body)).not.toContain('Sin modelo');
      }
      expect(await app.prisma.semanticModelDraft.count()).toBe(0);
    });
  });

  // ─── Names of what a person does not reach ────────────────────────────────

  describe('ontologies of another person on a shared model', () => {
    it('are counted and not named when the model cannot be deleted, and when it falls behind', async () => {
      const id = await model();
      const theirs = await app.prisma.ontology.create({
        data: { name: 'Ontología secreta', semanticModelId: id, status: 'ready', ownerUserId: stranger.id, createdByUserId: stranger.id, sourceModelHash: 'old', sourceModelVersion: 1 },
      });
      const document = await changed(id, (_, d) => (fieldOf(d, 'orders', 'amount').description = 'Paid.'));
      const patched = await write(editor, 'patch', id, '', { model: document });
      expect(patched.status).toBe(200);
      expect(patched.body.data).toMatchObject({ ontologiesOutOfDate: [], ontologiesOutOfDateHidden: 1 });
      expect(patched.text).not.toContain('Ontología secreta');
      expect(patched.text).not.toContain(theirs.id);

      const deleted = await app.api.send('delete', path(id), { token: owner.token });
      expect([deleted.status, deleted.body.code]).toEqual([409, 'SEMANTIC_MODEL_IN_USE']);
      expect(deleted.body.details).toEqual({ ontologies: [], hidden: 1 });
      expect(deleted.text).not.toContain('Ontología secreta');
    });
  });

  // ─── What a restore and a remap say about ontologies ──────────────────────

  describe('what a change touches in ontologies', () => {
    let admin: Person;
    let built: string[] = [];

    beforeAll(async () => {
      admin = await app.person('Alma Admin', 'admin');
    });

    // The applied change starts a check-up of each ontology on the model, which connects to the data source:
    // it ends before another test counts the connections
    afterEach(async () => {
      const ids = built;
      built = [];
      const deadline = Date.now() + 30_000;
      for (;;) {
        const ended = await app.prisma.ontologyDoctorRun.findMany({ where: { ontologyId: { in: ids }, status: { notIn: ['queued', 'running'] } }, distinct: ['ontologyId'], select: { ontologyId: true } });
        if (ended.length === ids.length) return;
        if (Date.now() > deadline) throw new Error(`${ids.length - ended.length} of ${ids.length} check-ups did not end`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }, 40_000);

    /** An ontology of `who` on the model, behind it, with a concept and a verified query over `amount` and `tip` of orders. */
    async function ontologyOn(semanticModelId: string, who: Person, tag: string) {
      const ontology = await app.prisma.ontology.create({
        data: { name: `Ontology ${tag}`, semanticModelId, status: 'ready', ownerUserId: who.id, createdByUserId: who.id, sourceModelHash: 'old', sourceModelVersion: 1 },
      });
      built.push(ontology.id);
      const concept = await app.prisma.ontologyConcept.create({ data: { ontologyId: ontology.id, name: `Concept${tag}`, type: 'entity' } });
      await app.prisma.ontologyConceptMapping.create({
        data: { ontologyId: ontology.id, conceptId: concept.id, objectMappings: [{ expression: 'orders.amount' }, { expression: 'orders.tip' }] },
      });
      const query = await app.prisma.dataAgentVerifiedQuery.create({
        data: { ontologyId: ontology.id, question: `Question ${tag}`, sql: 'SELECT SUM(o.amount), SUM(o.tip) FROM public.orders o' },
      });
      return { id: ontology.id, concept: concept.name, question: query.question, queryId: query.id, name: ontology.name };
    }

    /** A model that gained `orders.tip` and a text on `orders.amount` after version 1, with an ontology of the caller and one of another person. */
    async function scene(caller: Person) {
      const id = await model();
      const first = (await get(owner, id, '/history')).body.data.items[0].version as number;
      const later = await changed(id, (_, d) => {
        dataset(d, 'orders').fields.push(typed('tip', 'numeric'));
        fieldOf(d, 'orders', 'amount').description = 'Changed since.';
      });
      expect((await write(owner, 'patch', id, '', { model: later })).status).toBe(200);
      const mine = await ontologyOn(id, caller, `Mine${randomUUID().slice(0, 8)}`);
      const theirs = await ontologyOn(id, stranger, `Theirs${randomUUID().slice(0, 8)}`);
      return { id, first, mine, theirs };
    }

    type Ontology = Awaited<ReturnType<typeof ontologyOn>>;

    const notNamed = (text: string, hidden: Ontology) => {
      for (const value of [hidden.id, hidden.name, hidden.concept, hidden.question, hidden.queryId]) expect(text).not.toContain(value);
    };

    function onlyMine(res: { status: number; text: string; body: any }, mine: Ontology, theirs: Ontology) {
      expect([res.status < 300, res.text]).toEqual([true, res.text]);
      const { impact } = res.body.data;
      expect(impact.verifiedQueries.map((q: any) => q.id)).toEqual([mine.queryId]);
      expect(impact.concepts.map((c: any) => c.name)).toEqual([mine.concept]);
      expect(impact.ontologiesOutOfDate.map((o: any) => o.id)).toEqual([mine.id]);
      expect(impact.hidden).toEqual({ verifiedQueries: 1, concepts: 1, ontologiesOutOfDate: 1 });
      notNamed(res.text, theirs);
    }

    /** The control: an administrator reaches both, so both are there to be named. */
    function both(res: { body: any }) {
      const { impact } = res.body.data;
      expect([impact.verifiedQueries.length, impact.concepts.length, impact.ontologiesOutOfDate.length]).toEqual([2, 2, 2]);
      expect(impact.hidden).toEqual({ verifiedQueries: 0, concepts: 0, ontologiesOutOfDate: 0 });
    }

    it('a restore of one element lists those the caller reaches and counts the others, in the preview and when applied', async () => {
      const { id, first, mine, theirs } = await scene(editor);
      const latest = (await get(owner, id, '/history')).body.data.items[0].version;
      const lineageId = (await get(owner, id, `/history/${latest}`)).body.data.items.find((i: any) => i.key === 'orders.amount').lineageId;
      const rest = `/history/${first}/elements/${lineageId}/restore`;

      both(await write(admin, 'post', id, rest, { dryRun: true }));
      onlyMine(await write(editor, 'post', id, rest, { dryRun: true }), mine, theirs);
      onlyMine(await write(editor, 'post', id, rest, {}), mine, theirs);
    });

    it('a restore of the whole model lists those the caller reaches and counts the others, in the preview and when applied', async () => {
      const { id, first, mine, theirs } = await scene(trusted);
      const rest = `/history/${first}/restore`;

      both(await write(admin, 'post', id, rest, { dryRun: true }));
      onlyMine(await write(trusted, 'post', id, rest, { dryRun: true }), mine, theirs);
      onlyMine(await write(trusted, 'post', id, rest, {}), mine, theirs);
    });

    describe('a remap of a field', () => {
      beforeAll(() => {
        const discovery = app.real.module.get(DiscoveryService, { strict: false });
        const column = (name: string) => ({ name, dataType: 'numeric', nativeType: 'numeric', isNullable: true, isPrimaryKey: false });
        jest.spyOn(discovery, 'supportsCatalog').mockResolvedValue(true);
        jest.spyOn(discovery, 'listColumns').mockResolvedValue({ data: ['amount', 'tip', 'amount_total'].map(column) });
      });
      afterAll(() => jest.restoreAllMocks());

      it('lists the verified queries and concepts the caller reaches and counts all, in the preview and when applied', async () => {
        const { id, mine, theirs } = await scene(trusted);
        const rest = `/elements/${(await rowOf(id, 'field', 'orders.amount')).id}/remap`;
        const remap = (who: Person, dryRun: boolean) => write(who, 'post', id, rest, { toColumn: 'amount_total', dryRun });
        const counts = { verifiedQueryCount: 2, conceptCount: 2 };

        const all = await remap(admin, true);
        expect([all.status, all.body.data?.dependents.verifiedQueries.length, all.body.data?.dependents.concepts.length]).toEqual([200, 2, 2]);
        for (const dryRun of [true, false]) {
          const res = await remap(trusted, dryRun);
          expect([res.status, res.text]).toEqual([200, res.text]);
          expect(res.body.data.dependents).toMatchObject(counts);
          expect(res.body.data.dependents.verifiedQueries.map((q: any) => q.id)).toEqual([mine.queryId]);
          expect(res.body.data.dependents.concepts.map((c: any) => c.name)).toEqual([mine.concept]);
          notNamed(res.text, theirs);
        }
      });
    });
  });

  // ─── Removed grants, also on a second server ──────────────────────────────

  describe('a removed grant', () => {
    it('works at the next request on both servers over the same database', async () => {
      const other = await app.second();
      const passing = await app.person('Pía Pasa');
      const id = await model(authoringDocument(), [[passing, 'edit']]);
      const onConnection = await app.prisma.accessGrant.create({ data: { connectionId: connection, subject: 'user', level: 'use', userId: passing.id } });
      const both = [app.api, other.api];
      const answers = () => Promise.all(both.map(async (api) => (await api.send('get', path(id), { token: passing.token })).body.data?.access));

      expect(await answers()).toEqual([expect.objectContaining({ canReadWarehouse: true }), expect.objectContaining({ canReadWarehouse: true })]);
      await app.prisma.accessGrant.delete({ where: { id: onConnection.id } });
      expect(await answers()).toEqual([expect.objectContaining({ canReadWarehouse: false }), expect.objectContaining({ canReadWarehouse: false })]);
      const document = await addColumn(id);
      for (const api of both) await refused(id, () => write(passing, 'patch', id, '', { model: document }, api));

      // Removed through the Share API on one server, gone on the other
      const grant = await app.prisma.accessGrant.findFirstOrThrow({ where: { semanticModelId: id, userId: passing.id } });
      expect((await app.api.send('delete', path(id, `/access/${grant.id}`), { token: owner.token })).status).toBe(204);
      for (const api of both) expect((await api.send('get', path(id), { token: passing.token })).status).toBe(404);
    });
  });
});
