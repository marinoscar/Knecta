/**
 * CH.6 (#1167): one element of a semantic model comes back from an older
 * version, on a real PostgreSQL. The route is called over HTTP on the real
 * application, which reads its warehouse from the schema `ventas` of the same
 * database. Every row of the decision, check and refusal tables of
 * docs/specs/CHANGE-HISTORY.md ("Restore of one element") is here; a dry run
 * and a refusal must leave the model as it was. No model call.
 *
 * Runs only when CHANGE_HISTORY_IT_DATABASE names a throwaway database with
 * all migrations applied.
 */
import { randomUUID } from 'crypto';
import type { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { ResponseSchemas } from './helpers/response-schema.helper';
import { ApiClient, bootRealApp, openClient, pgSettings, seedDatabase, useEnvironment, type RealApp } from './helpers/auth-pg.helper';
import { validateAndFixModel } from '../src/semantic-models/agent/validation/structural-validator';
import { checkOssieDocument } from '../src/semantic-models/agent/osi/ossie-document';
import { setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { statedSourceKeys } from '../src/semantic-models/sources/dataset-source';
import { hashSemanticModel, isOutOfDate } from '../src/semantic-models/utils/semantic-model-hash';
import { SEMANTIC_MODEL_CHANGED_EVENT } from '../src/semantic-models/semantic-model-events';
import { stableJson } from '../src/semantic-models/elements/element-document';
import { loadState } from '../src/change-history/change-store';
import { documentFromState } from '../src/change-history/model-state';

const database = process.env.CHANGE_HISTORY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const expr = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
const field = (name: string, type: string, extra: Record<string, unknown> = {}) => {
  const out: Record<string, any> = { name, expression: expr(name), description: `The ${name}`, ...extra };
  setKnectaValues(out, { data_type: type });
  return out;
};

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
            description: 'Who buys',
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

const START = 4;

describeIfDb('Restoring one element of a semantic model (PostgreSQL integration, #1167)', () => {
  jest.setTimeout(180_000);
  let real: RealApp;
  let client: Client;
  let db: PrismaClient;
  let http: ApiClient;
  let token: string;
  let userId: string;
  let connectionId: string;
  const editors: string[] = [];
  let reference: ResponseSchemas;

  const provider = (path: string, name: string) => real.module.get(require(path)[name], { strict: false });

  beforeAll(async () => {
    seedDatabase(database!);
    useEnvironment(database!, {});
    client = await openClient(database!);
    real = await bootRealApp();
    reference = new ResponseSchemas(require('../src/openapi/openapi-document').buildOpenApiDocument(real.app));
    db = provider('../src/prisma/prisma.service', 'PrismaService');
    const role = await db.role.findUniqueOrThrow({ where: { name: 'admin' } });
    const user = await db.user.create({
      data: { email: `ch1167-${randomUUID()}@example.test`, displayName: 'Lucía Herrera', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    userId = user.id;
    token = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;
    http = new ApiClient(real.app);
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    connectionId = (
      await db.dataConnection.create({
        data: {
          name: `ch1167-${randomUUID()}`,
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

  beforeEach(async () => {
    await client.query(WAREHOUSE);
    // The limit has a test of its own; the others together make more requests than it allows
    const service = provider('../src/semantic-models/history/element-restore.service', 'ElementRestoreService') as any;
    jest.spyOn(service.limiter, 'hit').mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    if (db && connectionId) {
      await db.ontology.deleteMany({ where: { semanticModel: { connectionId } } });
      await db.semanticModel.deleteMany({ where: { connectionId } });
      await db.dataConnection.deleteMany({ where: { id: connectionId } });
      await db.auditEvent.deleteMany({ where: { actorUserId: userId } });
      await db.user.deleteMany({ where: { id: { in: [userId, ...editors] } } });
    }
    await real?.close();
    await client?.query('DROP SCHEMA IF EXISTS ventas CASCADE');
    await client?.end();
  });

  // ─── Helpers ────────────────────────────────────────────────────────────

  /** A model with its first version stored, `START`. */
  async function newModel(document: any = salesModel()): Promise<string> {
    const { id } = await db.semanticModel.create({
      data: {
        name: `ch1167-${randomUUID()}`,
        connectionId,
        databaseName: database!,
        sources: { create: { connectionId, databaseName: database!, key: 'shop', position: 0 } },
        status: 'ready',
        model: document,
        modelVersion: START,
        createdByUserId: userId,
      },
    });
    const res = await http.send('get', `/api/semantic-models/${id}/history`, { token });
    expect(res.status).toBe(200);
    return id;
  }

  /** A contributor with `edit` on the model and no access to its connection (#1379). */
  async function editorOf(id: string): Promise<string> {
    const role = await db.role.findUniqueOrThrow({ where: { name: 'contributor' } });
    const user = await db.user.create({
      data: { email: `acc5-${randomUUID()}@example.test`, displayName: 'Elena Vargas', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    editors.push(user.id);
    await db.accessGrant.create({ data: { subject: 'user', userId: user.id, semanticModelId: id, level: 'edit' } });
    return (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;
  }

  const stored = (id: string) => db.semanticModel.findUniqueOrThrow({ where: { id } });
  const def = async (id: string) => ((await stored(id)).model as any).semantic_model[0];
  const version = async (id: string) => (await stored(id)).modelVersion;
  const row = (semanticModelId: string, kind: string, key: string) =>
    db.semanticModelElement.findUniqueOrThrow({ where: { semanticModelId_kind_key: { semanticModelId, kind: kind as any, key } } });

  async function call(method: 'post' | 'put' | 'patch', path: string, ifMatch: number | null, body: unknown) {
    return http.send(method, `/api/semantic-models/${path}`, { token, body, headers: ifMatch === null ? {} : { 'If-Match': String(ifMatch) } });
  }

  /** A write of another route, on the current version. */
  async function send(id: string, method: 'post' | 'put' | 'patch', path: string, body: unknown): Promise<any> {
    const res = await call(method, `${id}/${path}`, await version(id), body);
    if (res.status >= 300) throw new Error(`${method} ${path} answered ${res.status}: ${res.text}`);
    return res.body.data;
  }

  const review = async (id: string, kind: string, key: string, reviewStatus: string) =>
    send(id, 'patch', `elements/${(await row(id, kind, key)).id}`, { reviewStatus });
  const replace = async (id: string, kind: string, key: string, fragment: unknown) => send(id, 'put', `elements/${(await row(id, kind, key)).id}`, { fragment });
  /** Takes an element out of the model, and its row with it. */
  async function removeElement(id: string, kind: string, key: string) {
    await review(id, kind, key, 'rejected');
    await send(id, 'post', 'elements/bulk', { action: 'delete_rejected' });
  }

  async function lineage(id: string, at: number, kind: string, key?: string): Promise<string> {
    const { items } = await loadState(db, { semanticModelId: id }, at);
    const found = [...items].find(([, i]) => i.kind === kind && (key === undefined || i.key === key));
    if (!found) throw new Error(`No ${kind} ${key} in version ${at}`);
    return found[0];
  }

  /** Everything a restore could write. */
  async function everything(id: string) {
    return JSON.parse(
      stableJson(
        JSON.parse(
          JSON.stringify([
            await stored(id),
            await db.semanticModelElement.findMany({ where: { semanticModelId: id }, orderBy: { id: 'asc' } }),
            await db.semanticModelContextPart.findMany({ where: { semanticModelId: id }, orderBy: { position: 'asc' } }),
            await db.changeVersion.findMany({ where: { semanticModelId: id }, orderBy: { version: 'asc' } }),
            await db.auditEvent.count({ where: { targetId: id } }),
          ]),
        ),
      ),
    );
  }

  const path = (id: string, from: number, lineageId: string) => `${id}/history/${from}/elements/${lineageId}/restore`;

  /** The answer is what the API reference says. */
  const documented = (res: { status: number; body: unknown }) =>
    expect(reference.problems('post', '/api/semantic-models/{id}/history/{version}/elements/{lineageId}/restore', res.status, res.body)).toEqual([]);

  async function preview(id: string, from: number, lineageId: string): Promise<any> {
    const before = await everything(id);
    const res = await call('post', path(id, from, lineageId), await version(id), { dryRun: true });
    if (res.status !== 200) throw new Error(`The dry run answered ${res.status}: ${res.text}`);
    expect(await everything(id)).toEqual(before);
    documented(res);
    return res.body.data;
  }

  /** A dry run and then the restore: one new version that rebuilds to what is stored. */
  async function restore(id: string, from: number, lineageId: string, reason?: string) {
    const seen = await preview(id, from, lineageId);
    expect(seen).toMatchObject({ canRestore: true, refusals: [], fromVersion: from, nextVersion: (await version(id)) + 1, changesTotal: seen.changes.length });
    expect(seen.changes[0].lineageId).toBe(lineageId);
    const known = await db.changeVersion.count({ where: { semanticModelId: id } });
    const res = await call('post', path(id, from, lineageId), await version(id), reason === undefined ? {} : { reason });
    if (res.status !== 200) throw new Error(`The restore answered ${res.status}: ${res.text}`);
    documented(res);
    expect(res.body.data.version).toBe(seen.nextVersion);
    expect(await version(id)).toBe(seen.nextVersion);
    expect(await db.changeVersion.count({ where: { semanticModelId: id } })).toBe(known + 1);
    const made = await db.changeVersion.findFirstOrThrow({ where: { semanticModelId: id, version: seen.nextVersion }, include: { items: true } });
    expect(made).toMatchObject({ action: 'restored', actorUserId: userId, restoredFromVersion: from, reason: reason ?? null });
    // Every change shown is one that the version lists, told in the same way
    for (const change of seen.changes) {
      const item = made.items.find((i) => i.lineageId === change.lineageId);
      expect(item).toMatchObject({ kind: change.kind, key: change.key, parentLineageId: change.parentLineageId, previousKey: change.previousKey, change: change.change, fields: change.fields });
      expect([change.before === null, change.after === null]).toEqual([change.change === 'added', change.change === 'removed']);
    }
    const { element } = res.body.data;
    if (element) expect(element).toMatchObject({ lineageId, kind: seen.changes[0].kind, key: seen.changes[0].key });
    const state = await loadState(db, { semanticModelId: id }, seen.nextVersion);
    const plain = (value: unknown) => JSON.parse(stableJson(JSON.parse(JSON.stringify(value))));
    expect(plain(documentFromState(state))).toEqual(plain((await stored(id)).model));
    return { seen, answer: res.body.data, made, state };
  }

  /** Refused as `code`, by a dry run in its answer and by a restore with `status`; nothing is written. */
  async function refused(id: string, from: number, lineageId: string, code: string, status: number, details: Record<string, unknown> = {}) {
    const seen = await preview(id, from, lineageId);
    expect(seen.canRestore).toBe(false);
    expect(seen.refusals[0]).toMatchObject({ code, details });
    const before = await everything(id);
    const res = await call('post', path(id, from, lineageId), await version(id), {});
    expect({ status: res.status, body: res.body }).toMatchObject({ status, body: { code, details } });
    documented(res);
    expect(await everything(id)).toEqual(before);
    return seen;
  }

  // ─── What the restore does ──────────────────────────────────────────────

  it('an element in the model gets its older version back, under its older name, with its review status', async () => {
    const id = await newModel();
    const element = await lineage(id, START, 'metric', 'order_count');
    await review(id, 'metric', 'order_count', 'accepted');
    const from = await version(id);
    const rowId = (await row(id, 'metric', 'order_count')).id;
    await replace(id, 'metric', 'order_count', { name: 'orders_placed', expression: expr('COUNT(DISTINCT orders.customer_id)'), description: 'Changed' });
    await review(id, 'metric', 'orders_placed', 'needs_review');

    const announced = jest.spyOn(real.app.get(require('@nestjs/event-emitter').EventEmitter2), 'emit');
    const { seen, answer, made, state } = await restore(id, from, element, 'It counted customers');
    expect(announced.mock.calls.filter(([name]) => name === SEMANTIC_MODEL_CHANGED_EVENT)).toHaveLength(1);
    expect(seen.changes).toMatchObject([{ kind: 'metric', key: 'order_count', previousKey: 'orders_placed', before: { fragment: { name: 'orders_placed' } } }]);
    expect(seen.changes[0].fields).toEqual(expect.arrayContaining(['name', 'expression', 'description', 'review_status']));
    expect(seen.impact).toMatchObject({ check: { type: 'metric_dry_run', status: 'passed' }, warnings: [] });
    expect(answer.element).toMatchObject({ id: rowId, key: 'order_count', reviewStatus: 'accepted', checkStatus: 'passed', fragment: { description: 'Orders' } });
    expect(await row(id, 'metric', 'order_count')).toMatchObject({ id: rowId, reviewStatus: 'accepted', decidedByUserId: userId, checkStatus: 'passed' });
    expect(made.items.map((i) => [i.kind, i.key, i.lineageId])).toEqual([['metric', 'order_count', element]]);
    // The version before a restore is kept, whole
    const previous = await db.changeVersion.findFirstOrThrow({ where: { semanticModelId: id, version: made.version - 1 }, include: { snapshot: true } });
    expect(previous.beforeRestore).toBe(true);
    expect(previous.snapshot).not.toBeNull();
    expect(state.items.get(element)!.key).toBe('order_count');

    // Ids and codes only: never the reason, a formula or a description
    const audit = await db.auditEvent.findMany({ where: { targetId: id, action: 'semantic_model.restored' } });
    expect(audit.map((a) => a.meta)).toEqual([
      { semanticModelId: id, fromVersion: from, modelVersion: answer.version, elementIds: [rowId], kind: 'metric', checkStatus: 'passed' },
    ]);
    expect(await db.auditEvent.count({ where: { targetId: id, action: 'semantic_model.element_replaced', createdAt: { gte: audit[0].createdAt } } })).toBe(0);

    await refused(id, from, element, 'RESTORE_NOTHING_TO_CHANGE', 409);
  });

  it('a renamed dataset and a renamed field get their names back, and what names them follows', async () => {
    const id = await newModel();
    const dataset = await lineage(id, START, 'dataset', 'orders');
    const amount = await lineage(id, START, 'field', 'orders.amount');
    const orders = (await def(id)).datasets[1];
    await replace(id, 'dataset', 'orders', { ...orders, name: 'pedidos', description: 'Changed' });
    await replace(id, 'field', 'pedidos.amount', field('importe', 'integer', { expression: expr('amount') }));
    expect((await def(id)).relationships[0].from).toBe('pedidos');

    // The field keeps the dataset it is in, whatever that is named today
    const one = await restore(id, START, amount);
    expect(one.answer.element.key).toBe('pedidos.amount');
    const { seen } = await restore(id, START, dataset);
    expect(seen.impact.dependents).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'relationship', key: 'orders_to_customers' })]));
    const now = await def(id);
    expect(now.datasets[1]).toMatchObject({ name: 'orders', fields: [{ name: 'order_id' }, { name: 'customer_id' }, { name: 'amount' }] });
    expect(now.relationships[0].from).toBe('orders');
    expect(now.metrics[0].expression.dialects[0].expression).toBe('SUM(orders.amount)');
    expect(JSON.stringify(now)).not.toContain('pedidos');
  });

  it('a dataset gets its own properties back and keeps the fields it has now', async () => {
    const id = await newModel();
    const dataset = await lineage(id, START, 'dataset', 'orders');
    await send(id, 'post', 'elements', { kind: 'field', dataset: 'orders', fragment: field('net_amount', 'integer') });
    const orders = (await def(id)).datasets[1];
    await replace(id, 'dataset', 'orders', { ...orders, description: 'Changed' });
    const { made } = await restore(id, START, dataset);
    const now = (await def(id)).datasets[1];
    expect(now.fields.map((f: any) => f.name)).toEqual(['order_id', 'customer_id', 'amount', 'net_amount']);
    expect(now.description).not.toBe('Changed');
    expect(made.items.map((i) => i.key)).toEqual(['orders']);
  });

  it('a rejected element is put into the model again, with its row', async () => {
    const id = await newModel();
    await review(id, 'field', 'customers.region', 'accepted');
    const from = await version(id);
    const element = await lineage(id, from, 'field', 'customers.region');
    const { id: rowId } = await row(id, 'field', 'customers.region');
    await review(id, 'field', 'customers.region', 'rejected');
    const { seen, answer, made } = await restore(id, from, element);
    expect(seen.impact.check).toEqual({ type: 'catalog', status: 'passed', reasonCode: null });
    expect(answer.element).toMatchObject({ id: rowId, reviewStatus: 'accepted' });
    expect(await row(id, 'field', 'customers.region')).toMatchObject({ inModel: true, proposal: null, decidedByUserId: userId });
    expect(made.items.map((i) => [i.key, i.lineageId])).toEqual([['customers.region', element]]);
  });

  it('a removed element comes back with its history, also when it had another name when it was removed', async () => {
    const id = await newModel();
    const element = await lineage(id, START, 'metric', 'order_count');
    await replace(id, 'metric', 'order_count', { name: 'orders_placed', expression: expr('COUNT(orders.order_id)'), description: 'Orders' });
    await removeElement(id, 'metric', 'orders_placed');
    const { made, state } = await restore(id, START, element);
    expect(made.items.map((i) => [i.change, i.key, i.lineageId])).toEqual([['added', 'order_count', element]]);
    expect(state.items.get(element)!.key).toBe('order_count');
    expect((await def(id)).metrics.map((m: any) => m.name)).toEqual(['revenue', 'order_count']);
  });

  it('a removed dataset comes back with the fields it had, and their review state', async () => {
    const id = await newModel();
    // Nothing else may name the dataset, or it cannot be rejected
    for (const [kind, key] of [['relationship', 'orders_to_customers']]) await removeElement(id, kind, key);
    await review(id, 'field', 'customers.name', 'accepted');
    const from = await version(id);
    const dataset = await lineage(id, from, 'dataset', 'customers');
    const name = await lineage(id, from, 'field', 'customers.name');
    await review(id, 'field', 'customers.region', 'rejected');
    await removeElement(id, 'dataset', 'customers');
    expect(await db.semanticModelElement.count({ where: { semanticModelId: id, key: { startsWith: 'customers' } } })).toBe(0);

    const { seen, state } = await restore(id, from, dataset);
    expect(seen.changes.map((c: any) => c.key)).toEqual(['customers', 'customers.customer_id', 'customers.name', 'customers.region']);
    expect(seen.changes.map((c: any) => [c.change, c.parentLineageId])).toEqual([['added', null], ...Array(3).fill(['added', dataset])]);
    expect((await def(id)).datasets.at(-1).fields.map((f: any) => f.name)).toEqual(['customer_id', 'name', 'region']);
    expect(await row(id, 'field', 'customers.name')).toMatchObject({ reviewStatus: 'accepted', decidedByUserId: userId });
    expect(state.items.get(dataset)!.key).toBe('customers');
    expect(state.items.get(name)!.key).toBe('customers.name');
  });

  it('an element rejected in both versions gets back what was kept of it', async () => {
    const id = await newModel();
    const element = await lineage(id, START, 'metric', 'order_count');
    await review(id, 'metric', 'order_count', 'rejected');
    const from = await version(id);
    await review(id, 'metric', 'order_count', 'needs_review');
    await replace(id, 'metric', 'order_count', { name: 'order_count', expression: expr('COUNT(orders.order_id)'), description: 'Changed' });
    await review(id, 'metric', 'order_count', 'rejected');

    const { seen, answer } = await restore(id, from, element);
    expect(seen.impact.check).toBeNull();
    expect(answer.element).toMatchObject({ key: 'order_count', reviewStatus: 'rejected', inModel: false, fragment: { description: 'Orders' } });
    expect((await row(id, 'metric', 'order_count')).proposal).toMatchObject({ fragment: { description: 'Orders' } });
    expect((await def(id)).metrics.map((m: any) => m.name)).toEqual(['revenue']);
    await refused(id, from, element, 'RESTORE_NOTHING_TO_CHANGE', 409);
  });

  it('the properties of the model, its domains and its context come back whole', async () => {
    const id = await newModel();
    await send(id, 'put', 'domains', {
      domains: [{ name: 'Sales' }],
      assignments: [
        { dataset: 'orders', domain: 'Sales' },
        { dataset: 'customers', domain: 'Sales' },
      ],
    });
    await send(id, 'put', 'context', { parts: [{ kind: 'text', title: 'Notes', text: 'Amounts are net.' }, { kind: 'text', title: 'Rules', text: 'A year starts in October.' }] });
    const from = await version(id);
    const document = (await stored(id)).model as any;
    document.semantic_model[0].description = 'Changed';
    expect((await call('patch', id, null, { model: document })).status).toBe(200);
    await send(id, 'put', 'domains', { domains: [{ name: 'Shop' }], assignments: [{ dataset: 'orders', domain: 'Shop' }] });
    await send(id, 'put', 'context', { parts: [{ kind: 'text', title: 'Notes', text: 'Changed.' }] });
    await replace(id, 'dataset', 'orders', { ...(await def(id)).datasets[1], name: 'pedidos' });
    await removeElement(id, 'relationship', 'orders_to_customers');
    await removeElement(id, 'dataset', 'customers');

    const root = await restore(id, from, await lineage(id, from, 'model'));
    expect(root.answer.element).toBeNull();
    expect(root.made.items.map((i) => i.kind)).toEqual(['model']);
    expect((await def(id)).description).toBe('Sales of the shop');

    const domains = await restore(id, from, await lineage(id, from, 'domains'));
    expect(domains.seen.impact.warnings).toMatchObject([{ code: 'DATASET_GONE', details: { dataset: 'customers' } }]);
    const res = await http.send('get', `/api/semantic-models/${id}/domains`, { token });
    expect(res.body.data.domains).toMatchObject([{ name: 'Sales' }]);
    expect(JSON.stringify((await def(id)).datasets[0])).toContain('Sales');

    // The second part is gone today: any part of the older version brings the whole context
    const rules = await lineage(id, from, 'context', 'Rules');
    const context = await restore(id, from, rules);
    expect(context.seen.changes.find((c: any) => c.key === 'Rules').after.fragment.text).toBe('A year starts in October.');
    const parts = await db.semanticModelContextPart.findMany({ where: { semanticModelId: id }, orderBy: { position: 'asc' } });
    expect(parts.map((p) => [p.title, p.text])).toEqual([['Notes', 'Amounts are net.'], ['Rules', 'A year starts in October.']]);
    expect(context.state.items.has(rules)).toBe(true);
    await refused(id, from, rules, 'RESTORE_NOTHING_TO_CHANGE', 409);
    // A part added since then goes, after the one that was asked for
    await send(id, 'put', 'context', { parts: [{ kind: 'text', title: 'Later', text: 'Added since.' }] });
    const again = await restore(id, from, rules);
    expect(again.seen.changes.map((c: any) => [c.key, c.change]).sort()).toEqual([['Later', 'removed'], ['Notes', 'added'], ['Rules', 'added']]);
    // Before it had a context
    await refused(id, START, rules, 'RESTORE_ELEMENT_ABSENT', 409);

    const texts = JSON.stringify(await db.auditEvent.findMany({ where: { targetId: id, action: 'semantic_model.restored' } }));
    for (const text of ['Amounts are net', 'October', 'Sales of the shop']) expect(texts).not.toContain(text);
  });

  it('a restored context has its sections made again, matched with the datasets of now (#1338)', async () => {
    const id = await newModel();
    const text = '## Who\n\nOne row of customers per buyer.\n\n## Year\n\nIt starts in October.\n';
    await send(id, 'put', 'context', { parts: [{ kind: 'file', title: 'Manual.md', text }] });
    const from = await version(id);
    await send(id, 'put', 'context', { parts: [{ kind: 'text', title: 'Later', text: 'Changed.' }] });

    await restore(id, from, await lineage(id, from, 'context', 'Manual.md'));

    const view = (await http.send('get', `/api/semantic-models/${id}/context`, { token })).body.data;
    expect(view.parts.map((p: any) => p.sections)).toEqual([{ total: 2, general: 1, targeted: 1 }]);
    const rows = await db.semanticModelContextSection.findMany({ where: { part: { semanticModelId: id } }, orderBy: { position: 'asc' } });
    expect(rows.map((r) => r.text).join('')).toBe(text);
    expect(rows.map((r) => r.matchedAtModelVersion)).toEqual([view.modelVersion, view.modelVersion]);
    expect(rows[0].targets).toEqual([expect.objectContaining({ schema: 'ventas', table: 'customers' })]);
  });

  it('a context change has its counts in the list, the version and a comparison, and a restore has its own (#1341)', async () => {
    const id = await newModel();
    const read = async (path: string) => {
      const res = await http.send('get', `/api/semantic-models/${id}/history${path}`, { token });
      expect(res.status).toBe(200);
      return res.body.data;
    };
    const none = { notesAdded: 0, notesChanged: 0, notesRemoved: 0, filesAdded: 0, filesReplaced: 0, filesRemoved: 0 };
    await send(id, 'put', 'context', {
      parts: [
        { kind: 'text', title: 'Notes', text: 'Amounts are net.' },
        { kind: 'file', title: 'Manual.md', text: 'A year starts in October.' },
      ],
    });
    const from = await version(id);
    // The note changes, the file is uploaded again under its name, another one is new
    await send(id, 'put', 'context', {
      parts: [
        { kind: 'text', title: 'Notes', text: 'Amounts are gross.' },
        { kind: 'file', title: 'manual.md', text: 'A year starts in July.' },
        { kind: 'file', title: 'Extra.md', text: 'Refunds are excluded.' },
      ],
    });
    const changed = await version(id);
    const expected = { ...none, notesChanged: 1, filesReplaced: 1, filesAdded: 1 };
    const listed = (await read('')).items;
    expect(listed[0]).toMatchObject({ version: changed, contextChange: expected });
    expect(listed[1]).toMatchObject({ version: from, contextChange: { ...none, notesAdded: 1, filesAdded: 1 } });
    // A version that did not touch the context says nothing about it
    expect(listed.at(-1)).not.toHaveProperty('contextChange');
    expect((await read(`/${changed}`)).contextChange).toEqual(expected);
    expect((await read(`/compare?from=${from}&to=${changed}`)).contextChange).toEqual(expected);
    expect(await read(`/compare?from=${from}&to=${from}`)).not.toHaveProperty('contextChange');
    expect(JSON.stringify(listed.map((v: any) => v.contextChange ?? null))).not.toMatch(/Manual|Amounts|Refunds/);

    await restore(id, from, await lineage(id, from, 'context', 'Notes'));
    const restored = (await read('')).items[0];
    expect(restored).toMatchObject({ version: changed + 1, action: 'restored', contextChange: { ...none, notesChanged: 1, filesReplaced: 1, filesRemoved: 1 } });
    const view = (await http.send('get', `/api/semantic-models/${id}/context`, { token })).body.data;
    expect(view.parts.map((p: any) => [p.title, p.text])).toEqual([['Notes', 'Amounts are net.'], ['Manual.md', 'A year starts in October.']]);
  });

  // ─── The check of the older version ─────────────────────────────────────

  it('a relationship or metric whose check fails today comes back for review, never accepted', async () => {
    const id = await newModel();
    await send(id, 'post', `elements/${(await row(id, 'relationship', 'orders_to_customers')).id}/recheck`, {});
    await review(id, 'relationship', 'orders_to_customers', 'accepted');
    await review(id, 'metric', 'revenue', 'accepted');
    const from = await version(id);
    await review(id, 'relationship', 'orders_to_customers', 'rejected');
    await replace(id, 'metric', 'revenue', { name: 'revenue', expression: expr('SUM(orders.order_id)'), description: 'Changed' });
    // No order finds its customer any more, and no amount is left to add up
    await client.query('UPDATE ventas.orders SET customer_id = customer_id + 100, amount = NULL');

    for (const [kind, key, type] of [['relationship', 'orders_to_customers', 'relationship_proof'], ['metric', 'revenue', 'metric_dry_run']]) {
      const { seen, answer } = await restore(id, from, await lineage(id, from, kind, key));
      expect(seen.impact).toMatchObject({ check: { type, status: 'failed' }, warnings: expect.arrayContaining([expect.objectContaining({ code: 'CHECK_FAILED' })]) });
      expect(answer.element).toMatchObject({ reviewStatus: 'needs_review', checkStatus: 'failed' });
      expect(await row(id, kind, key)).toMatchObject({ inModel: true, reviewStatus: 'needs_review', checkStatus: 'failed', decidedByUserId: null, decidedAt: null });
    }
  });

  it('a check that cannot run is inconclusive, keeps the review status and is told', async () => {
    const id = await newModel();
    await review(id, 'relationship', 'orders_to_customers', 'accepted');
    const from = await version(id);
    await review(id, 'relationship', 'orders_to_customers', 'rejected');
    const discovery = provider('../src/discovery/discovery.service', 'DiscoveryService');
    jest.spyOn(discovery, 'runRelationshipProof').mockRejectedValue(new Error('connection refused'));
    const { seen } = await restore(id, from, await lineage(id, from, 'relationship', 'orders_to_customers'));
    expect(seen.impact).toMatchObject({ check: { status: 'inconclusive' }, warnings: [{ code: 'CHECK_NOT_RUN' }] });
    expect(await row(id, 'relationship', 'orders_to_customers')).toMatchObject({ reviewStatus: 'accepted', checkStatus: 'inconclusive' });

    // The same for the columns of a field
    const name = await lineage(id, from, 'field', 'customers.name');
    await review(id, 'field', 'customers.name', 'rejected');
    jest.spyOn(discovery, 'listColumns').mockRejectedValue(new Error('connection refused'));
    const field = await restore(id, from, name);
    expect(field.seen.impact).toMatchObject({ check: { type: 'catalog', status: 'inconclusive' }, warnings: [{ code: 'CHECK_NOT_RUN' }] });
  });

  it('a column or a table that is gone refuses the restore', async () => {
    const id = await newModel();
    const region = await lineage(id, START, 'field', 'customers.region');
    const customers = await lineage(id, START, 'dataset', 'customers');
    await review(id, 'field', 'customers.region', 'rejected');
    await client.query('ALTER TABLE ventas.customers DROP COLUMN region');
    await refused(id, START, region, 'RESTORE_COLUMN_MISSING', 409, { missing: ['region'] });

    await removeElement(id, 'relationship', 'orders_to_customers');
    await removeElement(id, 'dataset', 'customers');
    await refused(id, START, customers, 'RESTORE_COLUMN_MISSING', 409, { missing: ['region'] });
    await client.query('DROP TABLE ventas.customers');
    await refused(id, START, customers, 'RESTORE_COLUMN_MISSING', 409, { missing: [], reason: 'SOURCE_NOT_FOUND' });
  });

  // ─── Refusals ───────────────────────────────────────────────────────────

  it('an element that is in the model now and was not then is not removed', async () => {
    const id = await newModel();
    await review(id, 'metric', 'order_count', 'rejected');
    const rejectedAt = await version(id);
    const count = await lineage(id, START, 'metric', 'order_count');
    await review(id, 'metric', 'order_count', 'needs_review');
    await refused(id, rejectedAt, count, 'RESTORE_ELEMENT_ABSENT', 409);
    await send(id, 'post', 'elements', { kind: 'metric', fragment: { name: 'net_revenue', expression: expr('SUM(orders.amount) * 0.87'), description: 'Net' } });
    await refused(id, START, await lineage(id, await version(id), 'metric', 'net_revenue'), 'RESTORE_ELEMENT_ABSENT', 409);
  });

  it('what the older version belongs to or names must be in the model', async () => {
    const id = await newModel();
    const at = async (kind: string, key: string) => lineage(id, START, kind, key);
    const [region, join, count, amount] = [
      await at('field', 'customers.region'),
      await at('relationship', 'orders_to_customers'),
      await at('metric', 'revenue'),
      await at('field', 'orders.customer_id'),
    ];
    await removeElement(id, 'relationship', 'orders_to_customers');
    await removeElement(id, 'field', 'orders.customer_id');
    await refused(id, START, join, 'RESTORE_REFERENCE_MISSING', 409, { missing: ['orders.customer_id'] });
    await restore(id, START, amount);
    await removeElement(id, 'dataset', 'customers');
    await refused(id, START, region, 'RESTORE_PARENT_MISSING', 409, { missing: ['customers'] });
    await refused(id, START, join, 'RESTORE_PARENT_MISSING', 409, { missing: ['customers'] });

    await removeElement(id, 'metric', 'revenue');
    await removeElement(id, 'field', 'orders.amount');
    await refused(id, START, count, 'RESTORE_REFERENCE_MISSING', 409);
  });

  it('a name or a table that another element took refuses the restore', async () => {
    const id = await newModel();
    const count = await lineage(id, START, 'metric', 'order_count');
    await replace(id, 'metric', 'order_count', { name: 'orders_placed', expression: expr('COUNT(orders.order_id)'), description: 'Orders' });
    await send(id, 'post', 'elements', { kind: 'metric', fragment: { name: 'order_count', expression: expr('COUNT(DISTINCT orders.order_id) + 0'), description: 'Another' } });
    await refused(id, START, count, 'RESTORE_NAME_TAKEN', 409, { kind: 'metric', key: 'order_count' });
    // Also while it is only kept as a rejected one: it would lose its row
    await review(id, 'metric', 'order_count', 'rejected');
    await refused(id, START, count, 'RESTORE_NAME_TAKEN', 409, { kind: 'metric', key: 'order_count' });

    const customers = await lineage(id, START, 'dataset', 'customers');
    const fragment = (await def(id)).datasets[0];
    await removeElement(id, 'relationship', 'orders_to_customers');
    await removeElement(id, 'dataset', 'customers');
    await send(id, 'post', 'elements', { kind: 'dataset', fragment: { ...fragment, name: 'clientes' } });
    await refused(id, START, customers, 'RESTORE_NAME_TAKEN', 409, { kind: 'dataset', key: 'clientes', pointer: '/source' });
  });

  it('a dataset of a connection that the model no longer reads is refused', async () => {
    const document = salesModel();
    const id = await newModel(document);
    const customers = await lineage(id, START, 'dataset', 'customers');
    await removeElement(id, 'relationship', 'orders_to_customers');
    await removeElement(id, 'dataset', 'customers');
    // Two other sources, neither of which holds the table's database
    await db.semanticModelSource.deleteMany({ where: { semanticModelId: id } });
    await db.semanticModelSource.createMany({
      data: ['north', 'south'].map((key, position) => ({ semanticModelId: id, connectionId, databaseName: `ventas_${key}`, key, position })),
    });
    await refused(id, START, customers, 'RESTORE_SOURCE_MISSING', 422, { dataset: 'customers' });
  });

  it('an older version that would break the model is refused', async () => {
    const id = await newModel();
    const join = await lineage(id, START, 'relationship', 'orders_to_customers');
    await removeElement(id, 'relationship', 'orders_to_customers');
    // What the write answers for a version stored before a rule that the model has today
    const service = provider('../src/semantic-models/elements/element-authoring.service', 'ElementAuthoringService');
    const { UnprocessableEntityException } = require('@nestjs/common');
    jest.spyOn(service, 'createPrepared').mockRejectedValue(new UnprocessableEntityException({ code: 'MODEL_INVALID', message: 'Not valid', details: { problems: [{ pointer: '/from', message: 'x' }] } }));
    await refused(id, START, join, 'RESTORE_INVALID', 422, { problems: [{ pointer: '/from', message: 'x' }] });
  });

  it('a dataset from a query is checked by its rules, and comes back with its query', async () => {
    const id = await newModel();
    await send(id, 'post', 'elements/from-query', { name: 'big_orders', sql: 'SELECT order_id, amount FROM ventas.orders WHERE amount > 10', primaryKey: ['order_id'] });
    const from = await version(id);
    const element = await lineage(id, from, 'dataset', 'big_orders');
    await removeElement(id, 'dataset', 'big_orders');

    const settings = provider('../src/semantic-models/dataset-queries/dataset-query-check.service', 'DatasetQueryCheckService');
    const { ForbiddenException, UnprocessableEntityException } = require('@nestjs/common');
    const rules = jest.spyOn(settings, 'rules');
    rules.mockRejectedValue(new ForbiddenException({ code: 'QUERY_DATASETS_DISABLED', message: 'Off' }));
    await refused(id, from, element, 'QUERY_DATASETS_DISABLED', 403);
    rules.mockRejectedValue(new UnprocessableEntityException({ code: 'QUERY_TOO_LONG', message: 'Too long' }));
    await refused(id, from, element, 'QUERY_TOO_LONG', 422);
    for (const code of ['QUERY_NOT_READ_ONLY', 'QUERY_TABLE_NOT_FOUND']) {
      rules.mockResolvedValue({ ok: false, code, problems: [], sourceKeys: [] });
      await refused(id, from, element, code, 422);
    }
    rules.mockRestore();
    const authoring = provider('../src/semantic-models/elements/element-authoring.service', 'ElementAuthoringService');
    const create = jest.spyOn(authoring, 'createPrepared');
    for (const code of ['PRIMARY_KEY_REQUIRED', 'QUERY_FAILS']) {
      create.mockRejectedValue(new UnprocessableEntityException({ code, message: 'Refused' }));
      await refused(id, from, element, code, 422);
    }
    create.mockRestore();
    // The query is not in any answer of a refusal, and the check is that of its result
    const { seen, answer } = await restore(id, from, element);
    expect(seen.impact.check).toEqual({ type: 'dataset_query', status: 'passed', reasonCode: null });
    expect(answer.element.fragment.source).toContain('amount > 10');

    // In the model with another query: the older one is run first, and it may not lose a field the dataset has now
    const dataset = (await def(id)).datasets.at(-1);
    await replace(id, 'dataset', 'big_orders', { ...dataset, source: 'SELECT order_id, amount, net_amount FROM ventas.orders WHERE amount > 20' });
    const wider = await version(id);
    const back = await restore(id, from, element);
    expect(back.seen.changes).toMatchObject([{ kind: 'dataset', key: 'big_orders' }]);
    expect((await def(id)).datasets.at(-1).source).toContain('amount > 10');
    await restore(id, wider, element);
    await send(id, 'post', 'elements', { kind: 'field', dataset: 'big_orders', fragment: field('net_amount', 'integer') });
    await refused(id, from, element, 'RESTORE_COLUMN_MISSING', 409, { missing: ['net_amount'] });
  });

  it('a dataset from a query that never named its source comes back on the one the model had then (#1325)', async () => {
    const document = salesModel();
    const sql = 'SELECT order_id, amount FROM ventas.orders WHERE amount > 10';
    document.semantic_model[0].datasets.push({ name: 'big_orders', source: sql, primary_key: ['order_id'], fields: [field('order_id', 'integer'), field('amount', 'integer')] });
    const id = await newModel(document);
    const element = await lineage(id, START, 'dataset', 'big_orders');
    await removeElement(id, 'dataset', 'big_orders');
    const own = await db.dataConnection.findUniqueOrThrow({ where: { id: connectionId } });
    const { id: _id, createdAt: _c, updatedAt: _u, ...copy } = own;
    const second = await db.dataConnection.create({ data: { ...copy, name: `ch1325-${randomUUID()}` } as any });
    try {
      await send(id, 'post', 'elements/from-query', { name: 'second_orders', sql, primaryKey: ['order_id'], datasetSource: { connectionId: second.id, database } });
      const { seen } = await restore(id, START, element);
      expect(seen.impact.check).toMatchObject({ type: 'dataset_query', status: 'passed' });
      const keys = Object.fromEntries((await def(id)).datasets.map((d: any) => [d.name, statedSourceKeys(d)]));
      expect(keys.big_orders).toEqual(['shop']);
      expect(keys.second_orders).toHaveLength(1);
      expect(keys.second_orders).not.toEqual(['shop']);
    } finally {
      await db.semanticModel.delete({ where: { id } });
      await db.dataConnection.delete({ where: { id: second.id } });
    }
  });

  it('a version that cannot be read back is not restored', async () => {
    const id = await newModel();
    const element = await lineage(id, START, 'metric', 'order_count');
    await replace(id, 'metric', 'order_count', { name: 'order_count', expression: expr('COUNT(orders.order_id)'), description: 'Changed' });
    await db.changeVersion.updateMany({ where: { semanticModelId: id, version: START }, data: { stateHash: 'f'.repeat(64) } });
    const before = await everything(id);
    const res = await call('post', path(id, START, element), START + 1, {});
    expect([res.status, res.body.code]).toEqual([409, 'HISTORY_UNREADABLE']);
    expect(await everything(id)).toEqual(before);
  });

  it('asks for the version of the model, and knows neither other versions nor other elements', async () => {
    const id = await newModel();
    const element = await lineage(id, START, 'metric', 'order_count');
    await replace(id, 'metric', 'order_count', { name: 'order_count', expression: expr('COUNT(orders.order_id)'), description: 'Changed' });
    const before = await everything(id);
    const now = START + 1;
    const cases: [string, number | null, unknown, number, string | undefined][] = [
      [path(id, START, element), null, {}, 428, undefined],
      [path(id, START, element), START, {}, 409, 'MODEL_VERSION_STALE'],
      [path(id, START, element), START, { dryRun: true }, 409, 'MODEL_VERSION_STALE'],
      [path(id, 99, element), now, {}, 404, 'HISTORY_VERSION_NOT_FOUND'],
      [path(id, START, randomUUID()), now, {}, 404, 'HISTORY_ELEMENT_NOT_FOUND'],
      [path(randomUUID(), START, element), now, {}, 404, undefined],
      [path(id, START, element), now, { reason: 'x'.repeat(501) }, 400, undefined],
    ];
    for (const [to, ifMatch, body, status, code] of cases) {
      const res = await call('post', to, ifMatch, body);
      expect([to, res.status]).toEqual([to, status]);
      if (code) expect(res.body.code).toBe(code);
    }
    expect((await call('post', path(id, START, element), null, { dryRun: true })).status).toBe(200);
    await db.semanticModel.update({ where: { id }, data: { status: 'deleting' } });
    expect((await call('post', path(id, START, element), now, {})).body.code).toBe('SEMANTIC_MODEL_DELETING');
    await db.semanticModel.update({ where: { id }, data: { status: 'ready' } });
    expect(await everything(id)).toEqual([{ ...before[0], updatedAt: expect.anything() }, ...before.slice(1)]);
  });

  it('without use on the connection an editor brings back texts, never what the model reads (#1379)', async () => {
    const id = await newModel();
    const metric = (await def(id)).metrics.find((m: any) => m.name === 'revenue');
    const at = await lineage(id, START, 'metric', 'revenue');
    const editor = await editorOf(id);
    const restore = async (body: object = {}) =>
      http.send('post', `/api/semantic-models/${id}/history/${START}/elements/${at}/restore`, { token: editor, body, headers: { 'If-Match': String(await version(id)) } });

    await replace(id, 'metric', 'revenue', { ...metric, description: 'Money' });
    expect((await restore()).status).toBe(200);
    expect((await def(id)).metrics.find((m: any) => m.name === 'revenue').description).toBe('Revenue');

    await replace(id, 'metric', 'revenue', { ...metric, expression: expr('MAX(orders.amount)') });
    const before = await everything(id);
    const res = await restore();
    expect([res.status, res.body.code, res.body.details]).toEqual([403, 'CONNECTION_ACCESS_REQUIRED', { sourceKeys: ['shop'] }]);
    expect(await everything(id)).toEqual(before);
  });

  it('allows 30 requests per user per minute, dry runs included', async () => {
    jest.restoreAllMocks();
    const answers: number[] = [];
    const unknown = path(await newModel(), 99, randomUUID());
    for (let i = 0; i < 31; i++) answers.push((await call('post', unknown, START, { dryRun: true })).status);
    expect(answers.slice(0, 30)).toEqual(Array(30).fill(404));
    expect(answers[30]).toBe(429);
  });

  // ─── What it touches ────────────────────────────────────────────────────

  it('lists the ontologies, verified queries and concepts it affects, and changes none of them', async () => {
    const id = await newModel();
    const element = await lineage(id, START, 'field', 'orders.amount');
    await replace(id, 'field', 'orders.amount', field('amount', 'integer', { expression: expr('net_amount'), description: 'Changed' }));
    const built = (await stored(id)).model as any;
    const ontology = await db.ontology.create({
      data: { name: `ch1167-${randomUUID()}`, semanticModelId: id, status: 'ready', createdByUserId: userId, sourceModelHash: hashSemanticModel(built), sourceModelVersion: START + 1 },
    });
    await db.ontologyBusinessModel.create({ data: { ontologyId: ontology.id, name: 'Shop' } });
    const concept = await db.ontologyConcept.create({ data: { ontologyId: ontology.id, name: 'Order', type: 'entity' } });
    await db.ontologyConceptMapping.create({ data: { ontologyId: ontology.id, conceptId: concept.id, objectMappings: [{ expression: 'orders.amount' }] } });
    const query = await db.dataAgentVerifiedQuery.create({
      data: { ontologyId: ontology.id, question: 'Total by order', sql: 'SELECT SUM(o.net_amount) FROM ventas.orders o', status: 'active', createdByUserId: userId } as any,
    });
    const kept = async () => JSON.stringify([await db.dataAgentVerifiedQuery.findMany({ where: { ontologyId: ontology.id } }), await db.ontologyConcept.findMany({ where: { ontologyId: ontology.id } }), await db.ontologyConceptMapping.findMany({ where: { conceptId: concept.id } })]);
    const before = await kept();
    expect(isOutOfDate(ontology.sourceModelHash, (await stored(id)).model)).toBe(false);

    const { seen, answer } = await restore(id, START, element);
    expect(seen.impact).toMatchObject({
      verifiedQueries: [{ ontologyId: ontology.id, id: query.id, question: 'Total by order' }],
      concepts: [{ ontologyId: ontology.id, name: 'Order', effect: 'mapping_affected' }],
      ontologiesOutOfDate: [{ id: ontology.id, name: ontology.name, builtFromVersion: START + 1 }],
    });
    expect(answer.impact).toEqual(seen.impact);
    expect(await kept()).toBe(before);
    expect(isOutOfDate(ontology.sourceModelHash, (await stored(id)).model)).toBe(true);
  });

  it('sends only read-only statements to the data source on a dry run', async () => {
    const id = await newModel();
    const from = START;
    const elements = await Promise.all([lineage(id, from, 'metric', 'revenue'), lineage(id, from, 'relationship', 'orders_to_customers'), lineage(id, from, 'field', 'customers.region')]);
    await review(id, 'metric', 'revenue', 'rejected');
    await review(id, 'relationship', 'orders_to_customers', 'rejected');
    await review(id, 'field', 'customers.region', 'rejected');
    const pg = require('pg');
    const sent: string[] = [];
    const real = pg.Client.prototype.query;
    jest.spyOn(pg.Client.prototype, 'query').mockImplementation(function (this: any, ...args: any[]) {
      const text = typeof args[0] === 'string' ? args[0] : (args[0]?.text ?? '');
      if (/ventas/.test(text) || JSON.stringify(args[1] ?? args[0]?.values ?? '').includes('ventas')) sent.push(text.trim());
      return real.apply(this, args);
    });
    for (const element of elements) expect((await call('post', path(id, from, element), null, { dryRun: true })).body.data.canRestore).toBe(true);
    const warehouse = sent.filter((s) => !/"public"/.test(s));
    expect(warehouse.length).toBeGreaterThan(0);
    expect(warehouse.filter((s) => /\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|GRANT)\b/i.test(s.replace(/'[^']*'/g, '')))).toEqual([]);
  });
});
