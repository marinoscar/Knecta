/**
 * ACC.6 (#1380): what the access rules of ontologies do beyond the check on a
 * route (`access-ontology-routes`): the list, the semantic model an ontology is
 * built on and who may see it named, the grant statements of the Doctor and the
 * check-ups that run without a person. Real HTTP application and PostgreSQL;
 * the graph stores nothing. Opt-in: ACCESS_CONTROL_IT=1.
 */
import { randomUUID } from 'crypto';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { shopModel } from '../src/semantic-models/elements/__tests__/fixtures';
import { describeAccessPg, dropDatabase } from './helpers/access-pg.helper';
import { bootOntologyAccess, type OntologyAccessApp, type Person } from './helpers/access-ontologies.helper';

const DB = 'knecta_access_ontologies';
/** Neither may be in an answer to a person who may not use the model. The first is the row, the second the document. */
const MODEL_NAME = 'Cordillera reservada';
const DOCUMENT_NAME = 'libro_cordillera';
const HIDDEN = { hidden: true };

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

describeAccessPg('Ontologies and who may see them (#1380)', () => {
  jest.setTimeout(60_000);
  let app: OntologyAccessApp;
  let admin: Person;
  /** Owns the ontologies; no access to any semantic model unless a test gives it. */
  let owner: Person;
  /** `edit` on the ontologies of the tests below, never anything on a semantic model. */
  let editor: Person;
  /** Owns the connection and the semantic models. */
  let modeller: Person;
  let connectionId: string;

  beforeAll(async () => {
    app = await bootOntologyAccess(DB);
    admin = await app.person('Ada Admin', 'admin');
    owner = await app.person('Olga Owner');
    editor = await app.person('Elena Edita');
    modeller = await app.person('Mateo Modela');
    ({ id: connectionId } = await app.prisma.dataConnection.create({
      data: { name: 'closed', dbType: 'postgresql', host: '127.0.0.1', port: 1, databaseName: 'shop', username: 'lectora_andina', ownerUserId: modeller.id },
    }));
  }, 180_000);

  afterAll(async () => {
    await app?.real.close();
    await dropDatabase(DB);
  });

  const call = (who: Person, method: Method, path: string, body?: object) => app.api.send(method, `/api${path}`, { token: who.token, body });
  const ok = async (who: Person, method: Method, path: string, body?: object) => {
    const res = await call(who, method, path, body);
    expect([path, res.status < 300 ? 'ok' : res.text]).toEqual([path, 'ok']);
    return res;
  };

  async function model(): Promise<string> {
    const raw = shopModel();
    raw.semantic_model[0].name = DOCUMENT_NAME;
    validateAndFixModel(raw);
    const { id } = await app.prisma.semanticModel.create({
      data: {
        name: `${MODEL_NAME} ${randomUUID()}`,
        status: 'ready',
        ownerUserId: modeller.id,
        connectionId,
        databaseName: 'shop',
        sources: { create: { key: 'main', connectionId, databaseName: 'shop', position: 0 } },
        model: checkOssieDocument(raw).document as any,
      },
    });
    return id;
  }

  const grant = (item: { ontologyId: string } | { semanticModelId: string } | { connectionId: string }, person: Person, level: 'use' | 'edit' = 'use') =>
    app.prisma.accessGrant.create({ data: { ...item, subject: 'user', userId: person.id, level } });

  async function ontology(data: { name?: string; semanticModelId?: string; ownerUserId?: string } = {}): Promise<string> {
    const { id } = await app.prisma.ontology.create({ data: { name: randomUUID(), status: 'ready', ownerUserId: owner.id, ...data } });
    return id;
  }

  async function until<T>(what: string, look: () => Promise<T | false | null | undefined>): Promise<T> {
    for (const end = Date.now() + 20_000; ; await new Promise((resolve) => setTimeout(resolve, 50))) {
      const found = await look();
      if (found) return found;
      if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    }
  }

  // Runs first: a tick examines every ontology with a model, so there is none yet but these
  describe('a check-up without a person', () => {
    const runsOf = (ontologyId: string) =>
      app.prisma.ontologyDoctorRun.findMany({ where: { ontologyId }, select: { trigger: true, status: true, startedByUserId: true } });
    const ended = (ontologyId: string) =>
      until('the run to end', async () => {
        const runs = await runsOf(ontologyId);
        return runs.length > 0 && runs.every((run) => !['queued', 'running'].includes(run.status)) && runs;
      });
    const provider = <T = any>(path: string, name: string): T => app.real.module.get(require(path)[name], { strict: false });

    it('examines a private ontology on schedule, and after a change of its model', async () => {
      const semanticModelId = await model();
      const scheduled = await ontology({ semanticModelId });
      expect(await app.prisma.accessGrant.count()).toBe(0);

      expect(await provider('../src/ontologies/doctor/doctor-schedule.task', 'DoctorScheduleTask').tick()).toEqual({ status: 'done', started: 1 });
      expect(await ended(scheduled)).toEqual([{ trigger: 'schedule', status: 'completed', startedByUserId: null }]);

      const triggered = await ontology({ semanticModelId });
      await provider('../src/ontologies/doctor/doctor-trigger.service', 'DoctorTriggerService').onModelChanged({ semanticModelId, userId: null });
      expect(await ended(triggered)).toEqual([{ trigger: 'model_change', status: 'completed', startedByUserId: null }]);
    });
  });

  describe('the list', () => {
    const names = async (who: Person, query: string) => {
      const { data } = (await ok(who, 'get', `/ontologies?search=Lista&sortBy=createdAt&sortOrder=asc${query}`)).body;
      return { names: data.items.map((item: any) => item.name), total: data.total, totalPages: data.totalPages };
    };
    const page = (items: string[], total = items.length, totalPages = 1) => ({ names: items, total, totalPages });

    it('holds and counts only what the person may see, and a change of access shows at once', async () => {
      const reader = await app.person('Rita Lee');
      const groupId = (await app.prisma.userGroup.create({ data: { name: 'Lectoras', members: { create: { userId: reader.id } } } })).id;
      const [, direct, grouped, open, hidden] = [
        await ontology({ name: 'Lista propia', ownerUserId: reader.id }),
        await ontology({ name: 'Lista directa' }),
        await ontology({ name: 'Lista de grupo' }),
        await ontology({ name: 'Lista abierta' }),
        await ontology({ name: 'Lista ajena' }),
      ];
      expect(await names(reader, '')).toEqual(page(['Lista propia']));

      const share = async (item: string, subject: object) =>
        (await ok(owner, 'put', `/ontologies/${item}/access`, { subject, level: 'use' })).body.data;
      await share(direct, { kind: 'user', id: reader.id });
      await share(grouped, { kind: 'group', id: groupId });
      await share(open, { kind: 'everyone' });
      const visible = ['Lista propia', 'Lista directa', 'Lista de grupo', 'Lista abierta'];
      expect(await names(reader, '')).toEqual(page(visible));
      for (let at = 1; at <= visible.length; at++) {
        expect(await names(reader, `&pageSize=1&page=${at}`)).toEqual(page([visible[at - 1]], 4, 4));
      }
      expect(await names(reader, `&pageSize=1&page=5`)).toEqual(page([], 4, 4));
      expect((await names(admin, '')).total).toBe(5);
      expect((await names(owner, '')).names).not.toContain('Lista propia');

      const grantOf = async (where: object) => (await app.prisma.accessGrant.findFirstOrThrow({ where })).id;
      await ok(owner, 'delete', `/ontologies/${direct}/access/${await grantOf({ ontologyId: direct })}`);
      expect(await names(reader, '')).toEqual(page(['Lista propia', 'Lista de grupo', 'Lista abierta']));
      await app.prisma.userGroupMember.deleteMany({ where: { groupId, userId: reader.id } });
      expect(await names(reader, '')).toEqual(page(['Lista propia', 'Lista abierta']));
      await ok(owner, 'delete', `/ontologies/${open}/access/${await grantOf({ ontologyId: open })}`);
      expect(await names(reader, '')).toEqual(page(['Lista propia']));
      expect((await call(reader, 'get', `/ontologies/${open}`)).status).toBe(404);
      expect((await call(reader, 'get', `/ontologies/${hidden}`)).status).toBe(404);
    });
  });

  describe('building on a semantic model', () => {
    const comparable = (res: { status: number; body: unknown }, id: string) => ({
      status: res.status,
      body: JSON.parse(JSON.stringify({ ...(res.body as object), timestamp: '-', path: '-' }).split(id).join('<id>')),
    });

    it('answers for a model without access as for an unknown one, before the token budget is looked at', async () => {
      const person = await app.person('Carla Cupo');
      await app.prisma.user.update({ where: { id: person.id }, data: { dailyTokenCap: 1000 } });
      await app.prisma.aiUsageEvent.create({
        data: { userId: person.id, usageDate: new Date(new Date().toISOString().slice(0, 10)), feature: 'data_agent', kind: 'chat', provider: 'openai', model: 'm', inputTokens: 5000, totalTokens: 5000, countsTowardCap: true },
      });
      const [foreign, usable, unknown] = [await model(), await model(), randomUUID()];
      await grant({ semanticModelId: usable }, person);
      const own = await ontology({ ownerUserId: person.id });
      const requests: [Method, string, (semanticModelId: string) => object][] = [
        ['post', '/ontologies', (semanticModelId) => ({ name: 'Ventas', semanticModelId })],
        ['put', `/ontologies/${own}/semantic-model`, (semanticModelId) => ({ semanticModelId })],
      ];
      const before = await app.prisma.ontology.count();

      for (const [method, path, body] of requests) {
        const refused = comparable(await call(person, method, path, body(foreign)), foreign);
        expect([path, refused.status]).toEqual([path, 404]);
        expect(refused).toEqual(comparable(await call(person, method, path, body(unknown)), unknown));
        expect(refused.body.message).toBe('Semantic model with ID <id> not found');
        // The budget is spent: only the model the person may use gets that far
        const spent = await call(person, method, path, body(usable));
        expect([path, spent.status, spent.body.code]).toEqual([path, 429, 'TOKEN_BUDGET_EXCEEDED']);
      }
      expect(await app.prisma.ontology.count()).toBe(before);
      expect((await app.prisma.ontology.findUniqueOrThrow({ where: { id: own } })).semanticModelId).toBeNull();
    });
  });

  describe('a semantic model the person may not use', () => {
    let semanticModelId: string;
    let id: string;

    const ready = () => until('the ontology to be ready', async () => (await app.prisma.ontology.findUniqueOrThrow({ where: { id } })).status === 'ready');
    const noTrace = (text: string) => {
      for (const secret of [semanticModelId, MODEL_NAME, DOCUMENT_NAME]) expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
    };
    const isHidden = (view: any) => {
      expect(view.semanticModel).toEqual(HIDDEN);
      expect(view).not.toHaveProperty('semanticModelId');
    };

    beforeAll(async () => {
      semanticModelId = await model();
      const modelGrant = await grant({ semanticModelId }, owner);
      id = (await ok(owner, 'post', '/ontologies', { name: 'Con modelo oculto' })).body.data.id;
      await ok(owner, 'post', `/ontologies/${id}/business/concepts`, { name: 'Cliente', type: 'EntityType' });
      // Written in capitals, as a client may
      await ok(owner, 'put', `/ontologies/${id}/semantic-model`, { semanticModelId: semanticModelId.toUpperCase() });
      await ready();
      await ok(owner, 'post', `/ontologies/${id}/business/concepts`, { name: 'Pedido', type: 'EntityType' });
      await grant({ ontologyId: id }, editor, 'edit');
      await app.prisma.accessGrant.delete({ where: { id: modelGrant.id } });
    }, 60_000);

    it('was connected by the id in capitals, and is stored in lower case', async () => {
      expect((await app.prisma.ontology.findUniqueOrThrow({ where: { id } })).semanticModelId).toBe(semanticModelId);
      const version = await app.prisma.changeVersion.findFirstOrThrow({ where: { ontologyId: id, action: 'data_connected' } });
      expect((version.summary as any).semanticModel.id).toBe(semanticModelId);
      // The owner of the model sees it named there
      const seen = (await ok(admin, 'get', `/ontologies/${id}/business/history/${version.version}`)).body.data;
      expect(seen.semanticModel).toMatchObject({ id: semanticModelId });
    });

    it('is named neither in the list, the detail nor the availability switch', async () => {
      for (const who of [owner, editor]) {
        const list = await ok(who, 'get', '/ontologies?search=Con modelo oculto');
        const detail = await ok(who, 'get', `/ontologies/${id}`);
        const patched = await ok(who, 'patch', `/ontologies/${id}`, { dataAgentEnabled: true });
        for (const [res, view] of [[list, list.body.data.items[0]], [detail, detail.body.data], [patched, patched.body.data]]) {
          isHidden(view);
          noTrace(res.text);
        }
      }
      const named = (await ok(admin, 'get', `/ontologies/${id}`)).body.data;
      expect([named.semanticModelId, named.semanticModel.id]).toEqual([semanticModelId, semanticModelId]);
    });

    it('costs the list one query for the page, and none without a model', async () => {
      const { AccessService } = require('../src/access/access.service');
      const levelsOf = jest.spyOn(app.real.module.get(AccessService, { strict: false }) as any, 'levelsOf');
      const askedForModels = () => levelsOf.mock.calls.filter(([, type]) => type === 'semantic_model');
      try {
        for (const semanticModel of [await model(), await model()]) await ontology({ name: 'Pagina con modelo', semanticModelId: semanticModel });
        await ontology({ name: 'Pagina sin modelo' });
        levelsOf.mockClear();
        const page = (await ok(owner, 'get', '/ontologies?search=Pagina')).body.data.items;
        expect(page.map((item: any) => item.semanticModel)).toEqual(expect.arrayContaining([HIDDEN, HIDDEN, null]));
        expect(askedForModels()).toHaveLength(1);
        expect(askedForModels()[0][2]).toHaveLength(2);

        levelsOf.mockClear();
        const without = (await ok(owner, 'get', '/ontologies?search=Pagina sin')).body.data.items;
        expect(without).toMatchObject([{ semanticModel: null, semanticModelId: null }]);
        expect(askedForModels()).toHaveLength(0);
        expect((await ok(owner, 'get', `/ontologies/${without[0].id}`)).body.data).toMatchObject({ semanticModel: null, semanticModelId: null });
      } finally {
        levelsOf.mockRestore();
      }
    });

    it('is not named in the history, the exports or the restore preview', async () => {
      const business = `/ontologies/${id}/business`;
      const list = await ok(editor, 'get', `${business}/history`);
      const connected = list.body.data.items.find((item: any) => item.action === 'data_connected');
      expect(connected.semanticModel).toEqual(HIDDEN);
      noTrace(list.text);

      const version = await ok(editor, 'get', `${business}/history/${connected.version}`);
      expect(version.body.data.semanticModel).toEqual(HIDDEN);
      noTrace(version.text);
      noTrace((await ok(editor, 'get', `${business}/history/compare?from=1&to=${list.body.data.currentVersion}`)).text);

      const restore = await ok(editor, 'post', `${business}/history/1/restore`, { dryRun: true });
      expect(restore.body.data.undone.map((v: any) => v.semanticModel)).toContainEqual(HIDDEN);
      noTrace(restore.text);

      for (const part of ['mapping', 'ontology']) noTrace((await ok(editor, 'get', `${business}/export?part=${part}&format=json`)).text);
      const mapping = JSON.parse((await ok(editor, 'get', `${business}/export?part=mapping&format=json`)).text);
      // As without a model: the reference is the name of the ontology, with no iri
      expect(mapping.semantic_model_ref).toEqual({ name: 'Con modelo oculto' });
      const named = JSON.parse((await ok(admin, 'get', `${business}/export?part=mapping&format=json`)).text);
      expect(named.semantic_model_ref.name).toBe(DOCUMENT_NAME);
    });

    it('is not named by a rebuild, which takes the model all the same, nor by a retry', async () => {
      const { NeoOntologyService } = require('../src/ontologies/neo-ontology.service');
      const neo = app.real.module.get(NeoOntologyService, { strict: false });
      const rebuilt = await ok(editor, 'post', `/ontologies/${id}/rebuild`);
      isHidden(rebuilt.body.data);
      noTrace(rebuilt.text);
      await ready();

      const failing = jest.spyOn(neo, 'loadGraph').mockRejectedValueOnce(new Error('no graph'));
      await ok(editor, 'post', `/ontologies/${id}/rebuild`);
      await until('the build to fail', async () => (await app.prisma.ontology.findUniqueOrThrow({ where: { id } })).status === 'failed');
      failing.mockRestore();

      const retried = await ok(editor, 'post', `/ontologies/${id}/build/retry`);
      isHidden(retried.body.data);
      noTrace(retried.text);
      await ready();
    });

    it('is not named by the deletion and its preview', async () => {
      const preview = await ok(owner, 'get', `/ontologies/${id}/deletion/preview`);
      expect(preview.body.data.semanticModel).toEqual(HIDDEN);
      noTrace(preview.text);
      expect((await ok(admin, 'get', `/ontologies/${id}/deletion/preview`)).body.data.semanticModel.id).toBe(semanticModelId);

      const deleted = await ok(owner, 'delete', `/ontologies/${id}`);
      isHidden(deleted.body.data);
      noTrace(deleted.text);
    });
  });

  describe('the grant statement of a finding', () => {
    it('names the login of the connection only to its owner', async () => {
      const semanticModelId = await model();
      const id = await ontology({ semanticModelId });
      // `use` on the connection is not ownership of it
      await grant({ connectionId }, owner);
      await grant({ ontologyId: id }, editor);
      await grant({ ontologyId: id }, modeller);
      const run = await app.prisma.ontologyDoctorRun.create({ data: { ontologyId: id, tier: 'quick', trigger: 'manual', status: 'completed', verdict: 'needs_treatment', finishedAt: new Date() } });
      const finding = await app.prisma.ontologyDoctorFinding.create({
        data: {
          runId: run.id,
          ontologyId: id,
          fingerprint: 'f'.repeat(64),
          code: 'table_unreadable',
          severity: 'breaking',
          layer: 'warehouse',
          subject: { kind: 'table', key: 'db.public.customers', source: 'db.public.customers' },
          affects: { fields: [], relationships: [], metrics: [], concepts: [], verifiedQueries: [], valueIndexFields: [] },
          evidence: { sourceKey: 'main', reason: 'permission_denied' },
          treatment: { action: 'grant_read_access', params: { source: 'db.public.customers', statement: 'GRANT SELECT ON "public"."customers" TO <role>;' }, alternatives: [] },
          firstSeenAt: new Date(),
        },
      });
      const path = `/ontologies/${id}/doctor/runs/${run.id}`;
      const read = async (who: Person) => [
        await ok(who, 'get', `${path}/findings`),
        await ok(who, 'get', `${path}/findings/${finding.id}`),
        await ok(who, 'get', `${path}/export?format=json`),
      ];

      for (const who of [modeller, admin]) {
        const [list, detail, exported] = await read(who);
        for (const res of [list, detail]) expect(res.text).toContain('lectora_andina');
        // A file is shared: it keeps the placeholder whoever downloads it
        expect(exported.text).not.toContain('lectora_andina');
      }
      for (const who of [owner, editor]) {
        const [list, detail, exported] = await read(who);
        for (const res of [list, detail, exported]) expect(res.text).not.toContain('lectora_andina');
        for (const res of [list, detail]) expect(res.text).toContain('TO <role>;');
      }
    });
  });
});
