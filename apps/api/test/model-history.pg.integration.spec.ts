/**
 * CH.3 (#1164): every write of a semantic model stores a version, on a real
 * PostgreSQL. The routes are called over HTTP on the real application, which
 * reads its warehouse from the schema `ventas` of the same database; what no
 * route does (a generation run, a benchmark suite, the maintenance commands)
 * is called directly. After each write there is one new version for each
 * raise of `modelVersion`, and it rebuilds to what is stored. No model call.
 *
 * Runs only when CHANGE_HISTORY_IT_DATABASE names a throwaway database with
 * all migrations applied.
 */
import { randomUUID } from 'crypto';
import type { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { ApiClient, bootRealApp, openClient, pgSettings, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { createRegenerationPersistNode } from '../src/semantic-models/regeneration/persist-regeneration';
import { createPersistNode } from '../src/semantic-models/agent/nodes/persist-model';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { inlineKnectaDocument, setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { backfillSemanticModelExtensions } from '../src/semantic-models/utils/backfill-extensions';
import { stableJson } from '../src/semantic-models/elements/element-document';
import { ensureModelHistory, withModelHistory } from '../src/change-history/model-history';
import { getBlobs, loadState } from '../src/change-history/change-store';
import { blobHash, contextFromState, documentFromState, MODEL_ELEMENT_SELECT } from '../src/change-history/model-state';
import type { ChangeAction } from '../src/change-history/change-types';

const database = process.env.CHANGE_HISTORY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const expr = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
const field = (name: string, type: string, extra: Record<string, unknown> = {}) => {
  const out: Record<string, any> = { name, expression: expr(name), description: `The ${name}`, ...extra };
  setKnectaValues(out, { data_type: type });
  return out;
};

/** A document as the application stores it: normalised and valid. */
function salesModel(): any {
  const raw = {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'sales',
        description: 'Sales of the shop',
        datasets: [
          {
            name: 'customers',
            source: `${database}.ventas.customers`,
            primary_key: ['customer_id'],
            fields: [field('customer_id', 'integer'), field('name', 'text'), field('region', 'text')],
          },
          {
            name: 'orders',
            source: `${database}.ventas.orders`,
            primary_key: ['order_id'],
            fields: [field('order_id', 'integer'), field('customer_id', 'integer'), field('amount', 'integer')],
          },
        ],
        relationships: [{ name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['customer_id'] }],
        metrics: [
          { name: 'revenue', expression: expr('SUM(orders.amount)'), description: 'Revenue' },
          { name: 'order_count', expression: expr('COUNT(orders.order_id)'), description: 'Orders' },
        ],
      },
    ],
  };
  validateAndFixModel(raw as any);
  const checked = checkOssieDocument(raw);
  expect(checked.schema.problems).toEqual([]);
  return checked.document;
}

const WAREHOUSE = `
  DROP SCHEMA IF EXISTS ventas CASCADE;
  CREATE SCHEMA ventas;
  CREATE TABLE ventas.customers (customer_id INTEGER PRIMARY KEY, name TEXT, region TEXT);
  CREATE TABLE ventas.orders (order_id INTEGER PRIMARY KEY, customer_id INTEGER, amount INTEGER, net_amount INTEGER);
  INSERT INTO ventas.customers VALUES (1, 'Lucía Herrera', 'Heredia'), (2, 'Mateo Solano', 'Cartago');
  INSERT INTO ventas.orders VALUES (1, 1, 10, 9), (2, 1, 20, 18), (3, 2, 30, 27);`;

describeIfDb('History of semantic models (PostgreSQL integration, #1164)', () => {
  jest.setTimeout(180_000);
  let real: RealApp;
  let client: Client;
  let db: PrismaClient;
  let api: ReturnType<ApiClient['as']>;
  let http: ApiClient;
  let token: string;
  let userId: string;
  let connectionId: string;

  /** A provider of the application, whose modules are loaded after the environment is set. */
  const provider = (path: string, name: string) => real.module.get(require(path)[name], { strict: false });

  beforeAll(async () => {
    seedDatabase(database!);
    useEnvironment(database!, {});
    client = await openClient(database!);
    await client.query(WAREHOUSE);
    real = await bootRealApp();
    db = provider('../src/prisma/prisma.service', 'PrismaService');
    const role = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });
    const user = await db.user.create({
      data: { email: `ch1164-${randomUUID()}@example.test`, displayName: 'Lucía Herrera', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    userId = user.id;
    token = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;
    http = new ApiClient(real.app);
    api = http.as({ accessToken: token, cookie: '' });
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    connectionId = (
      await db.dataConnection.create({
        data: {
          name: `ch1164-${randomUUID()}`,
          dbType: 'postgresql',
          host: pgSettings.host,
          port: pgSettings.port,
          databaseName: database,
          username: pgSettings.user,
          encryptedCredential: encrypt(pgSettings.password, getEncryptionKey()),
          lastTestedAt: new Date(),
          lastTestResult: true,
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (db && connectionId) {
      await db.semanticModel.deleteMany({ where: { connectionId } });
      await db.semanticModelRun.deleteMany({ where: { createdByUserId: userId } });
      await db.dataConnection.deleteMany({ where: { id: connectionId } });
      await db.auditEvent.deleteMany({ where: { actorUserId: userId } });
      await db.user.deleteMany({ where: { id: userId } });
    }
    await real?.close();
    await client?.query('DROP SCHEMA IF EXISTS ventas CASCADE');
    await client?.end();
  });

  // ─── Helpers ────────────────────────────────────────────────────────────

  /** A model as a deployment has it from before change history: no version, and no element rows unless asked for. */
  async function olderModel(document: any = salesModel(), modelVersion = 4): Promise<string> {
    const { id } = await db.semanticModel.create({
      data: {
        name: `ch1164-${randomUUID()}`,
        connectionId,
        databaseName: database!,
        sources: { create: { connectionId, databaseName: database!, key: 'shop', position: 0 } },
        status: 'ready',
        model: document,
        modelVersion,
        createdByUserId: userId,
      },
    });
    return id;
  }

  const stored = (id: string) => db.semanticModel.findUniqueOrThrow({ where: { id } });
  const versions = (semanticModelId: string) => db.changeVersion.findMany({ where: { semanticModelId }, orderBy: { version: 'asc' }, include: { items: true } });
  const row = (semanticModelId: string, kind: string, key: string) =>
    db.semanticModelElement.findUniqueOrThrow({ where: { semanticModelId_kind_key: { semanticModelId, kind: kind as any, key } } });

  /** What is stored now, and what the latest version rebuilds to, in one shape. */
  async function snapshots(id: string, version: number) {
    const model = await stored(id);
    const rows = await db.semanticModelElement.findMany({ where: { semanticModelId: id }, select: MODEL_ELEMENT_SELECT });
    const parts = await db.semanticModelContextPart.findMany({ where: { semanticModelId: id }, orderBy: { position: 'asc' } });
    const state = await loadState(db, { semanticModelId: id }, version);
    const context = contextFromState(state);
    const texts = await getBlobs(db, id, context.map((c) => c.blob));
    const plain = (value: unknown) => JSON.parse(stableJson(JSON.parse(JSON.stringify(value))));
    const byKey = (a: any, b: any) => (`${a.kind}:${a.key}` < `${b.kind}:${b.key}` ? -1 : 1);
    return {
      now: plain({
        model: model.model,
        rows: rows.sort(byKey),
        context: parts.map(({ kind, title, text }) => ({ kind, title, text })),
      }),
      rebuilt: plain({
        model: documentFromState(state),
        rows: [...state.items.values()]
          .filter((i) => i.side.row)
          .map((i) => ({ id: i.elementId, kind: i.kind, key: i.key, ...i.side.row }))
          .sort(byKey),
        context: context.map(({ kind, title, blob }) => ({ kind, title, text: texts.get(blob) })),
      }),
    };
  }

  async function expectRebuilds(id: string): Promise<void> {
    const { now, rebuilt } = await snapshots(id, (await stored(id)).modelVersion);
    expect(rebuilt).toEqual(now);
  }

  /** Runs one write: `versionsMade` new versions, one for each number, the last with `action`; it rebuilds to what is stored. */
  async function expectOneVersion(id: string, action: ChangeAction, write: (version: number) => Promise<unknown>, extra: Record<string, unknown> = {}) {
    const before = await stored(id);
    const known = (await versions(id)).map((v) => v.version);
    await write(before.modelVersion);
    const after = await stored(id);
    expect(after.modelVersion).toBe(before.modelVersion + 1);
    const added = (await versions(id)).filter((v) => !known.includes(v.version));
    expect(added.map((v) => v.version)).toEqual([after.modelVersion]);
    expect(added[0]).toMatchObject({ action, actorUserId: userId, runId: null, fileName: null, untrackedBefore: false, ...extra });
    await expectRebuilds(id);
    return added[0];
  }

  /** One request with `If-Match`; the answer must have the status given. */
  async function send(method: 'post' | 'put' | 'patch', path: string, version: number | null, body: unknown, status = 200) {
    const res = await http.send(method, `/api/semantic-models/${path}`, { token, body, headers: version === null ? {} : { 'If-Match': String(version) } });
    if (res.status !== status) throw new Error(`${method} ${path} answered ${res.status}: ${res.text}`);
    return res.body.data ?? res.body;
  }

  /** What a regeneration of `customers` hands to its persist node. */
  async function regenerationState(id: string, change: (definition: any) => void) {
    const model = await stored(id);
    const generated = JSON.parse(JSON.stringify(model.model));
    change(generated.semantic_model[0]);
    const { id: runId } = await db.semanticModelRun.create({
      data: { semanticModelId: id, status: 'executing', selectedSchemas: ['ventas'], selectedTables: ['ventas.customers'], createdByUserId: userId },
    });
    return {
      runId,
      userId,
      semanticModel: generated,
      regenerationGenerated: generated,
      regenerationOwned: [],
      regeneration: {
        kind: 'regeneration',
        semanticModelId: id,
        scope: 'datasets',
        datasets: ['customers'],
        tables: ['ventas.customers'],
        includeMetrics: false,
        baseModelVersion: model.modelVersion,
        base: inlineKnectaDocument(model.model as any),
        baseRows: [],
      },
      sources: [],
      tables: [],
      tableProfiles: [],
      datasets: [],
      failedTables: [],
      failedTableDetails: [],
      llmCalls: 0,
      phases: {},
      warnings: [],
      autoFixes: [],
      relationshipCandidates: [],
      relationshipOutcomes: [],
      metricOutcomes: [],
      verifyFindings: [],
      selectedTables: ['ventas.customers'],
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
    } as any;
  }

  // ─── Each writer ────────────────────────────────────────────────────────

  it('each route that writes a model stores one version, and each version rebuilds', async () => {
    const id = await olderModel();
    // Reading creates the element rows of an older model, before it has any history
    expect((await api.get(`/api/semantic-models/${id}/elements`)).status).toBe(200);
    expect(await versions(id)).toEqual([]);

    // The first write also stores the baseline, at the version the model had
    const metric = await row(id, 'metric', 'order_count');
    await send('patch', `${id}/elements/${metric.id}`, 4, { reviewStatus: 'accepted' });
    const first = await versions(id);
    expect(first.map((v) => [v.version, v.action, v.actorUserId, v.untrackedBefore])).toEqual([
      [4, 'baseline', null, false],
      [5, 'element_reviewed', userId, false],
    ]);
    expect(first[1].items.map((i) => i.key)).toEqual(['order_count']);
    await expectRebuilds(id);

    const rebuiltAt = new Map<number, unknown>([[5, (await snapshots(id, 5)).now]]);
    const step = async (action: ChangeAction, write: (version: number) => Promise<unknown>, extra?: Record<string, unknown>) => {
      const version = await expectOneVersion(id, action, write, extra);
      rebuiltAt.set(version.version, (await snapshots(id, version.version)).now);
      return version;
    };
    const ids = async (kind: string, ...keys: string[]) => Promise.all(keys.map(async (key) => (await row(id, kind, key)).id));

    await step('bulk_reviewed', async (v) => send('post', `${id}/elements/bulk`, v, { action: 'accept', ids: await ids('field', 'customers.name', 'customers.region') }));
    await step('bulk_reviewed', async (v) => send('post', `${id}/elements/bulk`, v, { action: 'reject', ids: await ids('metric', 'revenue') }));
    await step('rejected_deleted', (v) => send('post', `${id}/elements/bulk`, v, { action: 'delete_rejected' }));
    await step('synonyms_added', async (v) =>
      send('post', `${id}/elements/bulk`, v, { action: 'add_synonyms', items: [{ elementId: (await ids('field', 'orders.amount'))[0], synonyms: ['importe'] }] }),
    );
    await step('element_added', (v) =>
      send('post', `${id}/elements`, v, { kind: 'metric', fragment: { name: 'revenue', expression: expr('SUM(orders.amount)'), description: 'Revenue' } }, 201),
    );
    await step('element_added', (v) =>
      send('post', `${id}/elements/from-query`, v, { name: 'big_orders', sql: 'SELECT order_id, amount FROM ventas.orders WHERE amount > 10', primaryKey: ['order_id'] }, 201),
    );
    const renamed = await step('element_edited', async (v) =>
      send('put', `${id}/elements/${(await ids('metric', 'order_count'))[0]}`, v, {
        fragment: { name: 'orders_placed', expression: expr('COUNT(orders.order_id)'), description: 'Orders placed' },
      }),
    );
    expect(renamed.items).toMatchObject([{ key: 'orders_placed', previousKey: 'order_count' }]);
    await step('field_remapped', async (v) => send('post', `${id}/elements/${(await ids('field', 'orders.amount'))[0]}/remap`, v, { toColumn: 'net_amount' }));
    await step('metric_checked', async (v) => send('post', `${id}/elements/${(await ids('metric', 'orders_placed'))[0]}/recheck`, v, {}));
    await step('relationship_checked', async (v) => send('post', `${id}/elements/${(await ids('relationship', 'orders_to_customers'))[0]}/recheck`, v, {}));
    await step('domains_changed', (v) =>
      send('put', `${id}/domains`, v, { domains: [{ name: 'Sales' }], assignments: [{ dataset: 'orders', domain: 'Sales' }] }),
    );
    await step('context_updated', (v) => send('put', `${id}/context`, v, { parts: [{ kind: 'text', title: 'Notes', text: 'Amounts are net.' }] }));
    await step('model_edited', async (v) => {
      const document = (await stored(id)).model as any;
      document.semantic_model[0].description = 'Sales of the shops';
      await send('patch', id, v, { model: document });
    });
    const imported = await step(
      'imported',
      async (v) => {
        const document = (await stored(id)).model as any;
        document.semantic_model[0].datasets[0].description = 'People who buy';
        await send('post', `${id}/import`, v, { document, mode: 'replace', fileName: 'ventas.yaml' });
      },
      { fileName: 'ventas.yaml' },
    );
    expect((await versions(id)).find((v) => v.version === imported.version - 1)).toMatchObject({ beforeImport: true });

    // Two regeneration runs offer a new version of an accepted field; a person applies one and dismisses the other
    for (const [action, description] of [['dismiss', 'First'], ['apply', 'Second']] as const) {
      const state = await regenerationState(id, (m) => (m.datasets[0].fields[1].description = description));
      await step('regenerated', () => createRegenerationPersistNode(db as any)(state), { runId: state.runId });
      await step(action === 'apply' ? 'proposal_applied' : 'proposal_dismissed', async (v) =>
        send('post', `${id}/elements/${(await ids('field', 'customers.name'))[0]}/proposal`, v, { action }),
      );
    }
    const contexts = provider('../src/semantic-models/context/generation-context.service', 'GenerationContextService');
    await step('context_updated', () => contexts.saveFromRun(id, 'Amounts are in colones.', userId));

    // Later versions change nothing about what the earlier ones hold
    for (const [version, state] of rebuiltAt) expect((await snapshots(id, version)).rebuilt).toEqual(state);

    // The file name and the texts are in the history only
    const audits = JSON.stringify(await db.auditEvent.findMany({ where: { targetId: id } }));
    for (const text of ['ventas.yaml', 'People who buy', 'Amounts are', 'SUM(', 'SELECT']) {
      expect(audits).not.toContain(text);
      expect(real.output.text).not.toContain(text);
    }
  });

  it('clearing wrong time flags is recorded, by no person', async () => {
    const document = salesModel();
    document.semantic_model[0].datasets[1].fields[2].dimension = { is_time: true };
    const id = await olderModel(document);
    const elements = provider('../src/semantic-models/elements/semantic-model-elements.service', 'SemanticModelElementsService');
    await elements.clearTimeFlags(id, ['orders.amount'], 4, { kept: 0, left: 0 });
    expect((await versions(id)).map((v) => [v.version, v.action, v.actorUserId])).toEqual([
      [4, 'baseline', null],
      [5, 'maintenance', null],
    ]);
    await expectRebuilds(id);
  });

  it('a new model starts with one version: from a file, and from a generation run', async () => {
    const name = `ch1164-${randomUUID()}`;
    const document = salesModel();
    const sourceMap = { [database!]: { connectionId, database } };
    await send('post', 'import', null, { name, document, sourceMap, dryRun: true, fileName: 'ventas.json' });
    expect(await db.semanticModel.count({ where: { name } })).toBe(0);
    await send('post', 'import', null, { name, document, sourceMap, fileName: 'ventas.json' }, 201);
    const fromFile = await db.semanticModel.findFirstOrThrow({ where: { name } });

    const { id: runId } = await db.semanticModelRun.create({
      data: { status: 'executing', selectedSchemas: ['ventas'], selectedTables: ['ventas.orders'], createdByUserId: userId, contextParts: [{ kind: 'text', title: 'Notes', text: 'Amounts are net.' }] },
    });
    const { semanticModelId } = (await createPersistNode(db as any)({
      ...(await regenerationState(fromFile.id, () => undefined)),
      runId,
      modelName: `ch1164-${randomUUID()}`,
      sources: [{ key: 'shop', connectionId, databaseName: database }],
    } as any)) as { semanticModelId: string };

    for (const [id, extra] of [[fromFile.id, { fileName: 'ventas.json', runId: null }], [semanticModelId, { fileName: null, runId }]] as const) {
      const all = await versions(id);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ version: (await stored(id)).modelVersion, action: 'created', actorUserId: userId, untrackedBefore: false, ...extra });
      expect(all[0].items.every((i) => i.change === 'added')).toBe(true);
      expect(all[0].items.length).toBeGreaterThanOrEqual(11);
      await expectRebuilds(id);
    }
  });

  it('the gold model of a benchmark suite: created, then put back', async () => {
    const suites = provider('../src/benchmarks/suites/suite-install.service', 'SuiteInstallService');
    const suite = { manifest: { key: 'ch1164', title: `ch1164-${randomUUID()}`, buildSemanticModel: salesModel } };
    const { id: rowId } = await db.benchmarkSuiteInstall.create({ data: { suiteKey: `ch1164-${randomUUID()}`, suiteVersion: '1', status: 'ready' } });
    const ensure = () => suites.ensureGoldModel(suite, rowId, [{ connectionId, databaseName: database }], userId, userId);
    try {
      const id = await ensure();
      expect(await versions(id)).toMatchObject([{ version: 1, action: 'created', actorUserId: userId, untrackedBefore: false }]);
      await expectRebuilds(id);
      await db.benchmarkSuiteInstall.update({ where: { id: rowId }, data: { semanticModelId: id } });
      await expectOneVersion(id, 'model_edited', async (v) => {
        const document = (await stored(id)).model as any;
        document.semantic_model[0].metrics.pop();
        await send('patch', id, v, { model: document });
      });
      await expectOneVersion(id, 'suite_reinstalled', ensure);
      const states = await Promise.all([1, 3].map((v) => loadState(db, { semanticModelId: id }, v)));
      expect(stableJson(documentFromState(states[1]))).toBe(stableJson(documentFromState(states[0])));
    } finally {
      await db.benchmarkSuiteInstall.delete({ where: { id: rowId } });
    }
  });

  it('the backfill raises the version, and records it, only for a document it changes', async () => {
    const old = inlineKnectaDocument(salesModel()) as any;
    delete old.version;
    const [changed, same] = [await olderModel(old), await olderModel()];
    await backfillSemanticModelExtensions(db);
    expect((await versions(changed)).map((v) => [v.version, v.action, v.actorUserId])).toEqual([
      [4, 'baseline', null],
      [5, 'maintenance', null],
    ]);
    await expectRebuilds(changed);
    expect((await stored(same)).modelVersion).toBe(4);
    expect(await versions(same)).toEqual([]);
  });

  // ─── What stores nothing ────────────────────────────────────────────────

  it('a write that is refused or changes nothing stores no version', async () => {
    const id = await olderModel();
    const accept = { action: 'accept', filter: { kind: ['field'] } };
    await send('post', `${id}/elements/bulk`, 4, accept);
    const before = await versions(id);
    expect(before.map((v) => v.version)).toEqual([4, 5]);
    const document = (await stored(id)).model as any;
    const broken = JSON.parse(JSON.stringify(document));
    broken.semantic_model[0].metrics.push({ name: 'broken' });
    const metric = await row(id, 'metric', 'revenue');

    // Stale If-Match, on each kind of write
    await send('patch', id, 4, { model: document }, 409);
    await send('patch', `${id}/elements/${metric.id}`, 4, { reviewStatus: 'needs_review' }, 409);
    await send('post', `${id}/elements/bulk`, 4, { ...accept, filter: { kind: ['dataset'] } }, 409);
    await send('put', `${id}/domains`, 4, { domains: [{ name: 'Sales' }], assignments: [] }, 409);
    await send('put', `${id}/context`, 4, { context: 'Amounts are net.' }, 409);
    await send('post', `${id}/import`, 4, { document, mode: 'replace' }, 409);
    await send('post', `${id}/elements/${metric.id}/recheck`, 4, {}, 409);
    // Not valid
    await send('patch', id, 5, { model: broken }, 422);
    await send('post', `${id}/import`, 5, { document: broken, mode: 'replace' }, 422);
    await send('post', `${id}/elements`, 5, { kind: 'metric', fragment: { name: 'broken' } }, 422);
    // Nothing to change, or only a look
    await send('patch', id, null, { name: `ch1164-${randomUUID()}`, description: 'Another text' });
    await send('post', `${id}/elements/bulk`, 5, accept);
    await send('post', `${id}/import`, 5, { document: { ...document, semantic_model: [{ ...document.semantic_model[0], description: 'New' }] }, mode: 'replace', dryRun: true });
    await send('post', `${id}/validate`, null, {});

    expect((await stored(id)).modelVersion).toBe(5);
    expect(await versions(id)).toEqual(before);
    await expectRebuilds(id);
  });

  it('a write that fails after it changed the model leaves neither the change nor a version', async () => {
    const id = await olderModel();
    const failed = db.$transaction((tx) =>
      withModelHistory(tx, id, { action: 'model_edited', actorUserId: userId, guard: 'system' }, async () => {
        await tx.semanticModel.update({ where: { id }, data: { modelVersion: { increment: 1 } } });
        throw new Error('stopped');
      }),
    );
    await expect(failed).rejects.toThrow('stopped');
    expect((await stored(id)).modelVersion).toBe(4);
    expect(await versions(id)).toEqual([]);
  });

  it('a merge that is tried again records once', async () => {
    const id = await olderModel();
    const state = await regenerationState(id, (m) => (m.datasets[0].description = 'Generated again'));
    // The first attempt finds the model changed, after the baseline was written in its transaction
    let attempts = 0;
    const flaky = new Proxy(db, {
      get(target, name) {
        if (name !== '$transaction') return (target as any)[name];
        return (work: (tx: any) => Promise<unknown>, options: any) =>
          target.$transaction((tx: any) => {
            attempts += 1;
            const semanticModel = attempts > 1 ? tx.semanticModel : { ...delegate(tx.semanticModel), updateMany: async () => ({ count: 0 }) };
            return work(new Proxy(tx, { get: (t, n) => (n === 'semanticModel' ? semanticModel : t[n]) }));
          }, options);
      },
    });
    const delegate = (d: any) => ({ findUnique: d.findUnique.bind(d), update: d.update.bind(d) });
    await createRegenerationPersistNode(flaky as any)(state);
    expect(attempts).toBe(2);
    expect((await versions(id)).map((v) => [v.version, v.action, v.runId])).toEqual([
      [4, 'baseline', null],
      [5, 'regenerated', state.runId],
    ]);
    await expectRebuilds(id);
  });

  // ─── Around the helper ──────────────────────────────────────────────────

  it('a write outside the helper is said on the next version', async () => {
    const id = await olderModel();
    const patch = async (text: string) => {
      const document = (await stored(id)).model as any;
      document.semantic_model[0].description = text;
      await send('patch', id, null, { model: document });
    };
    await patch('First');
    // A read that finds nothing to create is no such write
    await api.get(`/api/semantic-models/${id}/elements`);
    await patch('Second');
    const document = (await stored(id)).model as any;
    document.semantic_model[0].metrics.pop();
    await db.semanticModel.update({ where: { id }, data: { model: document, modelVersion: { increment: 1 } } });
    await patch('Third');
    expect((await versions(id)).map((v) => [v.version, v.untrackedBefore])).toEqual([
      [4, false],
      [5, false],
      [6, false],
      [8, true],
    ]);
    await expectRebuilds(id);
  });

  it('a change that does not raise the version is refused', async () => {
    const id = await olderModel();
    const write = db.$transaction((tx) =>
      withModelHistory(tx, id, { action: 'model_edited', actorUserId: userId, guard: 'system' }, () =>
        tx.semanticModelElement.updateMany({ where: { semanticModelId: id, kind: 'metric' }, data: { reviewStatus: 'accepted' } }),
      ),
    );
    await expect(write).rejects.toThrow(/without raising its version/);
    expect(await versions(id)).toEqual([]);
    expect(await db.semanticModelElement.count({ where: { semanticModelId: id, reviewStatus: 'accepted' } })).toBe(0);
  });

  it('two edits at once without If-Match get a number each', async () => {
    const id = await olderModel();
    const edited = (text: string) => {
      const document = salesModel();
      document.semantic_model[0].description = text;
      return send('patch', id, null, { model: document });
    };
    await Promise.all([edited('One'), edited('Two'), edited('Three')]);
    expect((await stored(id)).modelVersion).toBe(7);
    expect((await versions(id)).map((v) => [v.version, v.untrackedBefore])).toEqual([4, 5, 6, 7].map((v) => [v, false]));
    await expectRebuilds(id);
  });

  it('gives a model its baseline on request, once, and leaves the others alone', async () => {
    const ensure = (id: string) => db.$transaction((tx) => ensureModelHistory(tx, id));
    const id = await olderModel();
    // Two at once: the second waits for the first, and finds it done
    await Promise.all([ensure(id), ensure(id)]);
    expect(await versions(id)).toMatchObject([{ version: 4, action: 'baseline', actorUserId: null, untrackedBefore: false, items: [] }]);
    expect(await db.semanticModelElement.count({ where: { semanticModelId: id } })).toBe(11);
    await expectRebuilds(id);

    const metric = await row(id, 'metric', 'revenue');
    await expectOneVersion(id, 'element_reviewed', (v) => send('patch', `${id}/elements/${metric.id}`, v, { reviewStatus: 'accepted' }));
    const before = await versions(id);
    await ensure(id);
    expect(await versions(id)).toEqual(before);

    await ensure(randomUUID());
    const leaving = await olderModel();
    await db.semanticModel.update({ where: { id: leaving }, data: { status: 'deleting' } });
    await ensure(leaving);
    expect(await versions(leaving)).toEqual([]);
    expect(await db.semanticModelElement.count({ where: { semanticModelId: leaving } })).toBe(0);
  });
});
