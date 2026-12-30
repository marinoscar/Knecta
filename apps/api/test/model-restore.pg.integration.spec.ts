/**
 * CH.7 (#1168): a whole semantic model comes back from an older version, on a
 * real PostgreSQL. The route is called over HTTP on the real application, which
 * reads its warehouse from the schema `ventas` of the same database; what is
 * undone is written by the real routes and the real persist node of a
 * regeneration. A dry run and a refusal must leave the model as it was, and
 * the dry run must say what the restore then does. No model call.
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
import { inlineKnectaDocument, setKnectaValues } from '../src/semantic-models/agent/osi/knecta-extensions';
import { createRegenerationPersistNode } from '../src/semantic-models/regeneration/persist-regeneration';
import { hashSemanticModel, isOutOfDate } from '../src/semantic-models/utils/semantic-model-hash';
import { SEMANTIC_MODEL_CHANGED_EVENT } from '../src/semantic-models/semantic-model-events';
import { stableJson } from '../src/semantic-models/elements/element-document';
import { loadState } from '../src/change-history/change-store';
import { documentFromState, MODEL_ELEMENT_SELECT } from '../src/change-history/model-state';
import { stateHash } from '../src/change-history/rebuild';
import { asAdmin } from './helpers/people';

const database = process.env.CHANGE_HISTORY_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const expr = (expression: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression }] });
const field = (name: string, type: string, extra: Record<string, unknown> = {}) => {
  const out: Record<string, any> = { name, expression: expr(name), description: `The ${name}`, ...extra };
  setKnectaValues(out, { data_type: type });
  return out;
};

/** A document as the application stores it: normalised and valid. */
function normalised(raw: any): any {
  validateAndFixModel(raw);
  const checked = checkOssieDocument(raw);
  expect(checked.schema.problems).toEqual([]);
  return checked.document;
}

function salesModel(): any {
  return normalised({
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
  });
}

/** `count` datasets of ten fields, each joined to the one before it. */
function largeModel(count: number): any {
  const names = Array.from({ length: count }, (_, i) => `table_${String(i).padStart(3, '0')}`);
  return normalised({
    version: '0.1.1',
    semantic_model: [
      {
        name: 'large',
        datasets: names.map((name) => ({
          name,
          source: `${database}.ventas.${name}`,
          primary_key: ['id'],
          description: `Rows of ${name}`,
          fields: ['id', 'previous_id', ...Array.from({ length: 8 }, (_, i) => `value_${i}`)].map((f) => field(f, 'integer')),
        })),
        relationships: names.slice(1).map((name, i) => ({ name: `${name}_to_${names[i]}`, from: name, to: names[i], from_columns: ['previous_id'], to_columns: ['id'] })),
        metrics: names.slice(0, 100).map((name) => ({ name: `total_${name}`, expression: expr(`SUM(${name}.value_0)`), description: `Total of ${name}` })),
      },
    ],
  });
}

const WAREHOUSE = `
  DROP SCHEMA IF EXISTS ventas CASCADE;
  CREATE SCHEMA ventas;
  CREATE TABLE ventas.customers (customer_id INTEGER PRIMARY KEY, name TEXT, region TEXT);
  CREATE TABLE ventas.orders (order_id INTEGER PRIMARY KEY, customer_id INTEGER, amount INTEGER, net_amount INTEGER);
  INSERT INTO ventas.customers VALUES (1, 'Lucía Herrera', 'Heredia'), (2, 'Mateo Solano', 'Cartago');
  INSERT INTO ventas.orders VALUES (1, 1, 10, 9), (2, 1, 20, 18), (3, 2, 30, 27);`;

const START = 4;

describeIfDb('Restoring a whole semantic model (PostgreSQL integration, #1168)', () => {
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
      data: { email: `ch1168-${randomUUID()}@example.test`, displayName: 'Lucía Herrera', userRoles: { create: { roleId: role.id } } },
      include: { userRoles: { include: { role: true } } },
    });
    userId = user.id;
    token = (await provider('../src/auth/auth.service', 'AuthService').generateTokens(user)).accessToken;
    http = new ApiClient(real.app);
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    connectionId = (
      await db.dataConnection.create({
        data: {
          name: `ch1168-${randomUUID()}`,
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
    const service = provider('../src/semantic-models/history/model-restore.service', 'ModelRestoreService') as any;
    jest.spyOn(service.limiter, 'hit').mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    if (db && connectionId) {
      await db.ontology.deleteMany({ where: { semanticModel: { connectionId } } });
      await db.semanticModel.deleteMany({ where: { connectionId } });
      await db.semanticModelRun.deleteMany({ where: { createdByUserId: userId } });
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
        name: `ch1168-${randomUUID()}`,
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

  const path = (id: string, from: number) => `${id}/history/${from}/restore`;
  const hashAt = async (id: string, at: number) => (await db.changeVersion.findFirstOrThrow({ where: { semanticModelId: id, version: at } })).stateHash;
  /** The document and the rows, without the row ids and the times. */
  const contentNow = async (id: string) =>
    plain([
      (await stored(id)).model,
      (await db.semanticModelElement.findMany({ where: { semanticModelId: id }, select: { ...MODEL_ELEMENT_SELECT, id: false } })).sort((a, b) => (`${a.kind}:${a.key}` < `${b.kind}:${b.key}` ? -1 : 1)),
    ]);
  const plain = (value: unknown) => JSON.parse(stableJson(JSON.parse(JSON.stringify(value))));

  /** The answer is what the API reference says. */
  const documented = (res: { status: number; body: unknown }) =>
    expect(reference.problems('post', '/api/semantic-models/{id}/history/{version}/restore', res.status, res.body)).toEqual([]);

  async function preview(id: string, from: number): Promise<any> {
    const before = await everything(id);
    const res = await call('post', path(id, from), await version(id), { dryRun: true });
    if (res.status !== 200) throw new Error(`The dry run answered ${res.status}: ${res.text}`);
    expect(await everything(id)).toEqual(before);
    documented(res);
    return res.body.data;
  }

  /** A dry run and then the restore: one new version, with the counts of the dry run, that rebuilds to what is stored. */
  async function restore(id: string, from: number, reason?: string) {
    const seen = await preview(id, from);
    const now = await version(id);
    expect(seen).toMatchObject({ canRestore: true, refusals: [], fromVersion: from, nextVersion: now + 1 });
    const later = await db.changeVersion.findMany({ where: { semanticModelId: id, version: { gt: from } }, orderBy: { version: 'desc' } });
    expect([seen.undoneTotal, seen.undone.map((v: any) => v.version)]).toEqual([later.length, later.slice(0, 50).map((v) => v.version)]);
    const res = await call('post', path(id, from), now, reason === undefined ? {} : { reason });
    if (res.status !== 200) throw new Error(`The restore answered ${res.status}: ${res.text}`);
    documented(res);
    expect(res.body.data).toEqual({ version: seen.nextVersion, counts: seen.counts, impact: seen.impact });
    expect(await version(id)).toBe(seen.nextVersion);
    const made = await db.changeVersion.findFirstOrThrow({ where: { semanticModelId: id, version: seen.nextVersion }, include: { items: true, snapshot: true } });
    expect(made).toMatchObject({ action: 'restored', actorUserId: userId, restoredFromVersion: from, reason: reason ?? null, untrackedBefore: false });
    // The version counts what the dry run counted
    const counted = Object.fromEntries(
      Object.entries((made.summary as any).counts).map(([kind, c]: [string, any]) => [kind, { removed: c.removed, changedBack: c.changed + c.affected, addedBack: c.added }]),
    );
    expect(counted).toEqual(seen.counts);
    const state = await loadState(db, { semanticModelId: id }, seen.nextVersion);
    expect(plain(documentFromState(state))).toEqual(plain((await stored(id)).model));
    return { seen, answer: res.body.data, made, state };
  }

  /** The restore gives the very state that the version recorded: lineages, contents, review state and order. */
  async function restoresExactly(id: string, from: number, content: unknown) {
    const done = await restore(id, from);
    expect(await contentNow(id)).toEqual(content);
    expect(stateHash(done.state)).toBe(await hashAt(id, from));
    return done;
  }

  /** Refused as `code`, by a dry run in its answer and by a restore with `status`; nothing is written. */
  async function refused(id: string, from: number, code: string, status: number, details: Record<string, unknown> = {}) {
    const seen = await preview(id, from);
    expect(seen.canRestore).toBe(false);
    expect(seen.refusals[0]).toMatchObject({ code, details });
    const before = await everything(id);
    const res = await call('post', path(id, from), await version(id), {});
    expect({ status: res.status, body: res.body }).toMatchObject({ status, body: { code, details } });
    documented(res);
    expect(await everything(id)).toEqual(before);
    return seen;
  }

  /** A regeneration of `customers` whose result has the change given. */
  async function regenerate(id: string, change: (definition: any) => void) {
    const model = await stored(id);
    const generated = JSON.parse(JSON.stringify(model.model));
    change(generated.semantic_model[0]);
    const { id: runId } = await db.semanticModelRun.create({
      data: { semanticModelId: id, status: 'executing', selectedSchemas: ['ventas'], selectedTables: ['ventas.customers'], createdByUserId: userId },
    });
    const lists = ['sources', 'tables', 'tableProfiles', 'datasets', 'failedTables', 'failedTableDetails', 'warnings', 'autoFixes', 'relationshipCandidates', 'relationshipOutcomes', 'metricOutcomes', 'verifyFindings', 'regenerationOwned'];
    await createRegenerationPersistNode(db as any)({
      ...Object.fromEntries(lists.map((name) => [name, []])),
      runId,
      userId,
      semanticModel: generated,
      regenerationGenerated: generated,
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
      llmCalls: 0,
      phases: {},
      selectedTables: ['ventas.customers'],
      tokensUsed: { prompt: 0, completion: 0, total: 0 },
    } as any);
    expect(await version(id)).toBe(model.modelVersion + 1);
    await db.semanticModelRun.update({ where: { id: runId }, data: { status: 'completed' } });
  }

  /** A model that a person has worked on: accepted, rejected and edited elements, and domains. */
  async function workedOn(): Promise<{ id: string; from: number; content: unknown }> {
    const id = await newModel();
    await review(id, 'field', 'customers.name', 'accepted');
    await review(id, 'field', 'customers.region', 'rejected');
    await send(id, 'post', `elements/${(await row(id, 'relationship', 'orders_to_customers')).id}/recheck`, {});
    await review(id, 'relationship', 'orders_to_customers', 'accepted');
    await review(id, 'metric', 'revenue', 'accepted');
    await replace(id, 'metric', 'order_count', { name: 'order_count', expression: expr('COUNT(orders.order_id)'), description: 'Orders placed' });
    await send(id, 'put', 'domains', { domains: [{ name: 'Sales' }], assignments: [{ dataset: 'orders', domain: 'Sales' }] });
    return { id, from: await version(id), content: await contentNow(id) };
  }

  // ─── What it undoes ─────────────────────────────────────────────────────

  it('undoes an import in replace mode, to the exact state', async () => {
    const { id, from, content } = await workedOn();
    const document = salesModel();
    const [definition] = document.semantic_model;
    definition.datasets[1].description = 'Imported';
    definition.datasets[1].fields = definition.datasets[1].fields.filter((f: any) => f.name !== 'amount');
    definition.datasets[1].fields.push(field('net_amount', 'integer'));
    definition.metrics = [{ name: 'net_revenue', expression: expr('SUM(orders.net_amount)'), description: 'Net' }];
    await send(id, 'post', 'import', { document, mode: 'replace', fileName: 'ventas.yaml' });
    expect(await contentNow(id)).not.toEqual(content);

    const announced = jest.spyOn(real.app.get(require('@nestjs/event-emitter').EventEmitter2), 'emit');
    const { seen, made } = await restoresExactly(id, from, content);
    expect(announced.mock.calls.filter(([name]) => name === SEMANTIC_MODEL_CHANGED_EVENT)).toHaveLength(1);
    expect(seen.undone.map((v: any) => v.action)).toEqual(['imported']);
    expect(seen.counts.metric).toEqual({ removed: 1, changedBack: 0, addedBack: 2 });
    expect(seen.counts).not.toHaveProperty('context');
    expect(made.snapshot).not.toBeNull();
    expect(await db.changeVersion.findFirstOrThrow({ where: { semanticModelId: id, version: from + 1 }, include: { snapshot: true } })).toMatchObject({ beforeRestore: true, snapshot: expect.anything() });

    // The undo can be undone, and the same again changes nothing
    await refused(id, from, 'RESTORE_NOTHING_TO_CHANGE', 409);
    const again = await restore(id, from + 1);
    expect(stateHash(again.state)).toBe(await hashAt(id, from + 1));
  });

  it('undoes a bulk reject, to the exact state', async () => {
    const { id, from, content } = await workedOn();
    const rows = await db.semanticModelElement.findMany({ where: { semanticModelId: id, OR: [{ kind: { in: ['metric', 'relationship'] } }, { key: { startsWith: 'orders' } }] } });
    await send(id, 'post', 'elements/bulk', { action: 'reject', ids: rows.map((r) => r.id) });
    expect((await def(id)).datasets.map((d: any) => d.name)).toEqual(['customers']);
    await restoresExactly(id, from, content);
    // Each row is the one it was
    expect((await row(id, 'metric', 'revenue')).id).toBe(rows.find((r) => r.key === 'revenue')!.id);
  });

  it('undoes a bulk reject whose rows were deleted since, to the exact state', async () => {
    const { id, from, content } = await workedOn();
    const rows = await db.semanticModelElement.findMany({ where: { semanticModelId: id, kind: 'metric' } });
    await send(id, 'post', 'elements/bulk', { action: 'reject', ids: rows.map((r) => r.id) });
    await send(id, 'post', 'elements/bulk', { action: 'delete_rejected' });
    const { seen } = await restoresExactly(id, from, content);
    // The field that was rejected before the version is a rejected one again
    expect(seen.counts).toMatchObject({ metric: { addedBack: 2 }, field: { addedBack: 1 } });
    expect(await row(id, 'field', 'customers.region')).toMatchObject({ reviewStatus: 'rejected', inModel: false, proposal: { dataset: 'customers' }, decidedByUserId: userId });
  });

  it('undoes a regeneration, to the exact state', async () => {
    const { id, from, content } = await workedOn();
    await regenerate(id, (m) => {
      m.datasets[0].description = 'Written again';
      m.datasets[0].fields[0].description = 'Written again';
      m.datasets[0].fields[1].description = 'Offered: a person accepted this field';
    });
    expect((await row(id, 'field', 'customers.name')).proposal).not.toBeNull();
    const { seen } = await restoresExactly(id, from, content);
    expect(seen.undone.map((v: any) => v.action)).toEqual(['regenerated']);
    expect(await row(id, 'field', 'customers.name')).toMatchObject({ proposal: null, reviewStatus: 'accepted' });
  });

  it('follows renamed elements, also two that swapped their names', async () => {
    const { id, from, content } = await workedOn();
    const metric = (name: string, description: string) => ({ name, expression: expr(description === 'Revenue' ? 'SUM(orders.amount)' : 'COUNT(orders.order_id)'), description });
    const revenue = (await row(id, 'metric', 'revenue')).id;
    await replace(id, 'metric', 'revenue', metric('waiting', 'Revenue'));
    await replace(id, 'metric', 'order_count', metric('revenue', 'Orders'));
    await replace(id, 'metric', 'waiting', metric('order_count', 'Revenue'));
    await replace(id, 'dataset', 'orders', { ...(await def(id)).datasets[1], name: 'pedidos' });
    const { seen } = await restoresExactly(id, from, content);
    expect(seen.counts.metric).toEqual({ removed: 0, changedBack: 2, addedBack: 0 });
    expect((await row(id, 'metric', 'revenue')).id).toBe(revenue);
  });

  it('writes an element over the one that has its name today', async () => {
    const id = await newModel();
    const count = { expression: expr('COUNT(orders.order_id)'), description: 'Orders' };
    await replace(id, 'metric', 'order_count', { name: 'orders_placed', ...count });
    await removeElement(id, 'metric', 'orders_placed');
    await send(id, 'post', 'elements', { kind: 'metric', fragment: { name: 'order_count', ...count, description: 'Another' } });
    const other = (await row(id, 'metric', 'order_count')).id;
    const { seen } = await restore(id, START);
    expect(seen.counts).toEqual({ metric: { removed: 0, changedBack: 1, addedBack: 0 } });
    expect(await row(id, 'metric', 'order_count')).toMatchObject({ id: other, origin: 'imported' });
    expect((await def(id)).metrics[1].description).toBe('Orders');
  });

  it('keeps the context, name, description and sources of now, and forgets a person who is gone', async () => {
    const id = await newModel();
    await send(id, 'put', 'context', { parts: [{ kind: 'text', title: 'Notes', text: 'Amounts are gross.' }] });
    await review(id, 'metric', 'revenue', 'accepted');
    const mateo = await db.user.create({ data: { email: `ch1168-${randomUUID()}@example.test`, displayName: 'Mateo Solano' } });
    await db.semanticModelElement.updateMany({ where: { semanticModelId: id, key: 'revenue' }, data: { decidedByUserId: mateo.id } });
    await review(id, 'metric', 'order_count', 'accepted');
    // An import stores a full copy, with who decided
    const document = (await stored(id)).model as any;
    document.semantic_model[0].description = 'Imported';
    await send(id, 'post', 'import', { document, mode: 'replace' });
    const from = await version(id);
    await review(id, 'metric', 'revenue', 'needs_review');
    await send(id, 'put', 'context', { parts: [{ kind: 'text', title: 'Rules', text: 'Amounts are net.' }] });
    await db.semanticModel.update({ where: { id }, data: { description: 'Of the shop' } });
    await db.user.delete({ where: { id: mateo.id } });
    const before = await stored(id);

    const { made } = await restore(id, from, 'The review was wrong');
    expect(made.items.map((i) => [i.kind, i.key])).toEqual([['metric', 'revenue']]);
    expect(await row(id, 'metric', 'revenue')).toMatchObject({ reviewStatus: 'accepted', decidedByUserId: null, decidedAt: expect.any(Date) });
    expect(await row(id, 'metric', 'order_count')).toMatchObject({ decidedByUserId: userId });
    const parts = await db.semanticModelContextPart.findMany({ where: { semanticModelId: id } });
    expect(parts.map((p) => [p.title, p.text])).toEqual([['Rules', 'Amounts are net.']]);
    const after = await stored(id);
    expect([after.name, after.description, after.generationContext]).toEqual([before.name, before.description, before.generationContext]);
    expect(await db.semanticModelSource.count({ where: { semanticModelId: id } })).toBe(1);

    // Ids, versions and counts only
    const audit = await db.auditEvent.findMany({ where: { targetId: id, action: 'semantic_model.restored' } });
    expect(audit.map((a) => a.meta)).toEqual([
      { semanticModelId: id, fromVersion: from, modelVersion: made.version, counts: { metric: { removed: 0, changedBack: 1, addedBack: 0 } } },
    ]);
  });

  it('keeps the sections of the context, and the next read matches them with the datasets that came back (#1338)', async () => {
    const id = await newModel();
    const from = await version(id);
    await send(id, 'put', 'context', { parts: [{ kind: 'file', title: 'Manual.md', text: 'One row of customers per buyer.' }] });
    const sections = async () => (await http.send('get', `/api/semantic-models/${id}/context`, { token })).body.data.parts[0].sections;
    const rows = () => db.semanticModelContextSection.findMany({ where: { part: { semanticModelId: id } }, select: { id: true, text: true, scope: true } });
    const document = (await stored(id)).model as any;
    const definition = document.semantic_model[0];
    definition.datasets = definition.datasets.filter((d: any) => d.name !== 'customers');
    definition.relationships = [];
    await send(id, 'post', 'import', { document, mode: 'replace' });
    expect(await sections()).toEqual({ total: 1, general: 1, targeted: 0 });
    const [before] = await rows();

    await restore(id, from);

    expect(await sections()).toEqual({ total: 1, general: 0, targeted: 1 });
    expect(await rows()).toEqual([{ ...before, scope: 'targeted' }]);
  });

  it('gives the datasets their source key, when the model got a second source since', async () => {
    const document = salesModel();
    // Named without a database, so that only the key can tell which source it is
    for (const d of document.semantic_model[0].datasets) d.source = d.source.replace(`${database}.`, '');
    const id = await newModel(document);
    await db.semanticModelSource.create({ data: { semanticModelId: id, connectionId, databaseName: 'soporte', key: 'support', position: 1 } });
    const keyed = (await stored(id)).model as any;
    for (const d of keyed.semantic_model[0].datasets) setKnectaValues(d, { source_key: 'shop' });
    keyed.semantic_model[0].datasets.push({ name: 'tickets', source: 'public.tickets', primary_key: ['id'], fields: [field('id', 'integer')] });
    setKnectaValues(keyed.semantic_model[0].datasets[2], { source_key: 'support' });
    expect((await call('patch', id, null, { model: keyed })).status).toBe(200);
    const { made } = await restore(id, START);
    expect(made.items.filter((i) => i.change === 'removed').map((i) => i.key)).toEqual(['tickets', 'tickets.id']);
    // The PATCH marked them as edited: only that comes back
    for (const item of made.items.filter((i) => i.change === 'changed')) expect(plain((item.after as any).fragment)).toEqual(plain((item.before as any).fragment));
    expect((await def(id)).datasets.map((d: any) => [d.name, JSON.stringify(d).includes('shop')])).toEqual([['customers', true], ['orders', true]]);
  });

  // ─── What it touches ────────────────────────────────────────────────────

  it('lists the ontologies, verified queries and concepts it affects, and changes none of them', async () => {
    const id = await newModel();
    await send(id, 'post', 'elements', { kind: 'field', dataset: 'orders', fragment: field('net_amount', 'integer') });
    const ontology = await db.ontology.create({
      data: {
        name: `ch1168-${randomUUID()}`,
        semanticModelId: id,
        status: 'ready',
        createdByUserId: userId,
        sourceModelHash: hashSemanticModel((await stored(id)).model as any),
        sourceModelVersion: START + 1,
      },
    });
    await db.ontologyBusinessModel.create({ data: { ontologyId: ontology.id, name: 'Shop' } });
    for (const [name, expression] of [['Order', 'orders.net_amount'], ['Client', 'customers.customer_id'], ['Return', 'returns.id']]) {
      const { id: conceptId } = await db.ontologyConcept.create({ data: { ontologyId: ontology.id, name, type: 'entity' } });
      await db.ontologyConceptMapping.create({ data: { ontologyId: ontology.id, conceptId, objectMappings: [{ expression }] } });
    }
    const query = (question: string, sql: string, status = 'active') =>
      db.dataAgentVerifiedQuery.create({ data: { ontologyId: ontology.id, question, sql, status, createdByUserId: userId } as any });
    const net = await query('Net total', 'SELECT SUM(o.net_amount) FROM ventas.orders o');
    await query('Clients', 'SELECT COUNT(*) FROM ventas.customers');
    await query('Net total, disabled', 'SELECT SUM(o.net_amount) FROM ventas.orders o', 'disabled');
    const kept = async () =>
      JSON.stringify([
        await db.ontology.findMany({ where: { id: ontology.id } }),
        await db.dataAgentVerifiedQuery.findMany({ where: { ontologyId: ontology.id }, orderBy: { id: 'asc' } }),
        await db.ontologyConcept.findMany({ where: { ontologyId: ontology.id }, orderBy: { id: 'asc' } }),
        await db.ontologyConceptMapping.findMany({ where: { ontologyId: ontology.id }, orderBy: { conceptId: 'asc' } }),
      ]);
    const before = await kept();

    const { seen } = await restore(id, START);
    expect(seen.impact).toEqual({
      check: null,
      dependents: [],
      verifiedQueries: [{ ontologyId: ontology.id, id: net.id, question: 'Net total' }],
      // "Return" was not connected before either
      concepts: [{ ontologyId: ontology.id, name: 'Order', effect: 'not_connected' }],
      ontologiesOutOfDate: [{ id: ontology.id, name: ontology.name, builtFromVersion: START + 1 }],
      warnings: [
        { code: 'CHECK_NOT_RUN', message: expect.any(String), details: { fromVersion: START } },
        { code: 'MAPPING_TARGET_MISSING', message: expect.any(String), details: { concepts: 1 } },
      ],
      hidden: { concepts: 0, ontologiesOutOfDate: 0, verifiedQueries: 0 },
    });
    expect(await kept()).toBe(before);
    expect(isOutOfDate(ontology.sourceModelHash, (await stored(id)).model)).toBe(true);
  });

  it('sends nothing to the data source, and check results come back as recorded', async () => {
    const { id, from } = await workedOn();
    const recorded = await row(id, 'relationship', 'orders_to_customers');
    expect(recorded.checkStatus).toBe('passed');
    await send(id, 'post', 'elements/bulk', { action: 'reject', ids: [recorded.id] });
    await client.query('DROP SCHEMA ventas CASCADE');
    const discovery = provider('../src/discovery/discovery.service', 'DiscoveryService');
    const calls = Object.getOwnPropertyNames(Object.getPrototypeOf(discovery))
      .filter((name) => name !== 'constructor' && typeof discovery[name] === 'function')
      .map((name) => jest.spyOn(discovery, name));
    await restore(id, from);
    expect(calls.length).toBeGreaterThan(5);
    expect(calls.flatMap((c) => c.mock.calls)).toEqual([]);
    expect(await row(id, 'relationship', 'orders_to_customers')).toMatchObject({ checkStatus: 'passed', evidence: recorded.evidence, reviewStatus: 'accepted' });
  });

  // ─── Refusals ───────────────────────────────────────────────────────────

  it('a live run of the model refuses it, also one that starts after the plan', async () => {
    const id = await newModel();
    await review(id, 'metric', 'revenue', 'rejected');
    const start = () => db.semanticModelRun.create({ data: { semanticModelId: id, status: 'executing', selectedSchemas: [], selectedTables: [], createdByUserId: userId } });
    const run = await start();
    const seen = await refused(id, START, 'RUN_IN_PROGRESS', 409, { runId: run.id });
    // What it would do is told all the same
    expect(seen.counts).toEqual({ metric: { removed: 0, changedBack: 1, addedBack: 0 } });
    await db.semanticModelRun.delete({ where: { id: run.id } });

    const before = await everything(id);
    // The first transaction opens the history, the second is the write
    const transaction = db.$transaction.bind(db) as any;
    let opened = 0;
    let late = '';
    jest.spyOn(db, '$transaction').mockImplementation(async (...args: any[]) => {
      if (++opened === 2) late = (await start()).id;
      return transaction(...args);
    });
    const res = await call('post', path(id, START), START + 1, {});
    expect([res.status, res.body.code]).toEqual([409, 'RUN_IN_PROGRESS']);
    expect(await db.semanticModelRun.findUnique({ where: { id: late } })).not.toBeNull();
    expect(await everything(id)).toEqual(before);
    await db.semanticModelRun.delete({ where: { id: late } });
  });

  it('a dataset of a connection that the model does not read is refused', async () => {
    const document = salesModel();
    for (const d of document.semantic_model[0].datasets) setKnectaValues(d, { source_key: 'shop' });
    const id = await newModel(document);
    await review(id, 'metric', 'revenue', 'rejected');
    await db.semanticModelSource.updateMany({ where: { semanticModelId: id }, data: { key: 'north' } });
    const seen = await refused(id, START, 'RESTORE_SOURCE_MISSING', 422, { dataset: 'customers', sourceKey: 'shop' });
    expect(seen.refusals.map((r: any) => [r.code, r.details.dataset])).toEqual([['RESTORE_SOURCE_MISSING', 'customers'], ['RESTORE_SOURCE_MISSING', 'orders']]);
  });

  it('an older version that is not valid by the rules of today is refused', async () => {
    const document = salesModel();
    // Stored before the schema check: a metric without a formula
    document.semantic_model[0].metrics.push({ name: 'old_metric' });
    const id = await newModel(document);
    const valid = salesModel();
    await send(id, 'post', 'import', { document: valid, mode: 'replace' });
    const seen = await refused(id, START, 'RESTORE_INVALID', 422);
    expect(seen.refusals[0].details.problems.length).toBeGreaterThan(0);
  });

  it('a dataset from a query must pass the rules of today', async () => {
    const id = await newModel();
    const sql = `SELECT order_id, amount FROM ventas.orders WHERE amount > 10${' AND amount < 1000000'.repeat(50)}`;
    await send(id, 'post', 'elements/from-query', { name: 'big_orders', sql, primaryKey: ['order_id'] });
    const from = await version(id);
    await removeElement(id, 'dataset', 'big_orders');

    const settings = provider('../src/settings/system-settings/system-settings.service', 'SystemSettingsService');
    const now = await settings.getSettings();
    const queries = (change: object) => jest.spyOn(settings, 'getSettings').mockResolvedValue({ ...now, semanticModel: { ...now.semanticModel, queryDatasets: { ...now.semanticModel?.queryDatasets, ...change } } });
    const spy = queries({ enabled: false });
    const seen = await refused(id, from, 'QUERY_DATASETS_DISABLED', 403);
    expect(JSON.stringify(seen.refusals)).not.toContain('amount > 10');
    queries({ enabled: true, maxQueryLength: 1000 });
    await refused(id, from, 'QUERY_TOO_LONG', 422);
    spy.mockRestore();
    await restore(id, from);
    expect((await def(id)).datasets.at(-1).source).toContain('amount > 10');
  });

  it.each([
    ['QUERY_NOT_READ_ONLY', "SELECT order_id, pg_sleep(1) FROM ventas.orders", ['order_id']],
    ['QUERY_TABLE_NOT_FOUND', 'SELECT id FROM otra.ventas.orders', ['id']],
    ['PRIMARY_KEY_REQUIRED', 'SELECT order_id FROM ventas.orders', undefined],
  ])('an older query dataset that the rules refuse: %s', async (code, source, primaryKey) => {
    const document = salesModel();
    const dataset: any = { name: 'old_query', source, ...(primaryKey ? { primary_key: primaryKey } : {}), fields: [field('order_id', 'integer')] };
    setKnectaValues(dataset, { source_kind: 'query', source_keys: ['shop'] });
    document.semantic_model[0].datasets.push(dataset);
    const id = await newModel(document);
    await removeElement(id, 'dataset', 'old_query');
    await refused(id, START, code, 422);
  });

  it('a version that cannot be read back is not restored', async () => {
    const id = await newModel();
    await review(id, 'metric', 'revenue', 'rejected');
    await db.changeVersion.updateMany({ where: { semanticModelId: id, version: START }, data: { stateHash: 'f'.repeat(64) } });
    const seen = await refused(id, START, 'HISTORY_UNREADABLE', 409);
    expect(seen).toMatchObject({ counts: {}, undoneTotal: 1 });
  });

  it('asks for the version of the model, and knows no other versions', async () => {
    const id = await newModel();
    await review(id, 'metric', 'revenue', 'rejected');
    const before = await everything(id);
    const now = START + 1;
    const cases: [string, number | null, unknown, number, string | undefined][] = [
      [path(id, START), null, {}, 428, undefined],
      [path(id, START), START, {}, 409, 'MODEL_VERSION_STALE'],
      [path(id, START), START, { dryRun: true }, 409, 'MODEL_VERSION_STALE'],
      [path(id, 99), now, {}, 404, 'HISTORY_VERSION_NOT_FOUND'],
      [path(id, 99), now, { dryRun: true }, 404, 'HISTORY_VERSION_NOT_FOUND'],
      [path(randomUUID(), START), now, {}, 404, undefined],
      [path(id, START), now, { reason: 'x'.repeat(501) }, 400, undefined],
    ];
    for (const [to, ifMatch, body, status, code] of cases) {
      const res = await call('post', to, ifMatch, body);
      expect([to, res.status]).toEqual([to, status]);
      if (code) expect(res.body.code).toBe(code);
    }
    expect((await call('post', path(id, START), null, { dryRun: true })).status).toBe(200);
    await db.semanticModel.update({ where: { id }, data: { status: 'deleting' } });
    expect((await call('post', path(id, START), now, {})).body.code).toBe('SEMANTIC_MODEL_DELETING');
    await db.semanticModel.update({ where: { id }, data: { status: 'ready' } });
    expect(await everything(id)).toEqual([{ ...before[0], updatedAt: expect.anything() }, ...before.slice(1)]);
  });

  it('without use on the connection an editor brings back texts, never what the model reads (#1379)', async () => {
    const id = await newModel();
    const metric = (await def(id)).metrics.find((m: any) => m.name === 'revenue');
    const editor = await editorOf(id);
    const asEditor = async () => http.send('post', `/api/semantic-models/${path(id, START)}`, { token: editor, body: {}, headers: { 'If-Match': String(await version(id)) } });

    await replace(id, 'metric', 'revenue', { ...metric, description: 'Money' });
    expect((await asEditor()).status).toBe(200);
    expect((await def(id)).metrics.find((m: any) => m.name === 'revenue').description).toBe('Revenue');

    await replace(id, 'metric', 'revenue', { ...metric, expression: expr('MAX(orders.amount)') });
    const before = await everything(id);
    const res = await asEditor();
    expect([res.status, res.body.code, res.body.details]).toEqual([403, 'CONNECTION_ACCESS_REQUIRED', { sourceKeys: ['shop'] }]);
    expect(await everything(id)).toEqual(before);
  });

  it('allows 10 requests per user per minute, dry runs included', async () => {
    jest.restoreAllMocks();
    const answers: number[] = [];
    const unknown = path(await newModel(), 99);
    for (let i = 0; i < 11; i++) answers.push((await call('post', unknown, START, { dryRun: true })).status);
    expect(answers).toEqual([...Array(10).fill(404), 429]);
  });

  // ─── Size ───────────────────────────────────────────────────────────────

  it('a model of 500 datasets is restored within the request budget, or not at all', async () => {
    const id = await newModel(largeModel(500));
    const content = await contentNow(id);
    const document = (await stored(id)).model as any;
    const [definition] = document.semantic_model;
    // 100 datasets go, with what names them; the others are described again
    definition.datasets = definition.datasets.slice(0, 400);
    definition.relationships = definition.relationships.slice(0, 399);
    for (const d of definition.datasets) d.description = `${d.description}, imported`;
    // Past the size of a request: the service of the route
    const interchange = provider('../src/semantic-models/interchange/semantic-model-interchange.service', 'SemanticModelInterchangeService');
    await interchange.importDocument(id, { document, mode: 'replace' }, START, asAdmin(userId));
    const from = await version(id);
    const ontology = await db.ontology.create({ data: { name: `ch1168-${randomUUID()}`, semanticModelId: id, status: 'ready', createdByUserId: userId } });
    await db.ontologyBusinessModel.create({ data: { ontologyId: ontology.id, name: 'Large' } });
    const { id: conceptId } = await db.ontologyConcept.create({ data: { ontologyId: ontology.id, name: 'Row', type: 'entity' } });
    await db.ontologyConceptMapping.create({ data: { ontologyId: ontology.id, conceptId, objectMappings: [{ expression: 'table_450.id' }] } });
    await db.dataAgentVerifiedQuery.createMany({
      data: Array.from({ length: 100 }, (_, i) => ({ ontologyId: ontology.id, question: `Rows ${i}`, sql: `SELECT COUNT(*) FROM ventas.table_${400 + i}`, status: 'active', createdByUserId: userId })) as any,
    });

    // Out of time: rolled back whole
    const before = await everything(id);
    const transaction = db.$transaction.bind(db) as any;
    const limits = jest.spyOn(db, '$transaction').mockImplementation((write: any, options: any) => transaction(write, { ...options, timeout: 300 }));
    const late = await call('post', path(id, START), from, {});
    expect([late.status, late.body.code]).toEqual([503, 'BULK_TIMEOUT']);
    limits.mockRestore();
    expect(await everything(id)).toEqual(before);

    const timed = async (to: number, now: number, body: unknown) => {
      const start = Date.now();
      const res = await call('post', path(id, to), now, body);
      return { res, ms: Date.now() - start };
    };
    const dry = await timed(START, from, { dryRun: true });
    const done = await timed(START, from, {});
    console.log(`500 datasets, ${(content[1] as unknown[]).length} elements: dry run ${dry.ms} ms, restore ${done.ms} ms`);
    expect([dry.res.status, done.res.status]).toEqual([200, 200]);
    expect(dry.res.body.data.counts).toEqual({
      dataset: { removed: 0, changedBack: 400, addedBack: 100 },
      field: { removed: 0, changedBack: 0, addedBack: 1000 },
      relationship: { removed: 0, changedBack: 0, addedBack: 100 },
    });
    expect(done.res.body.data.counts).toEqual(dry.res.body.data.counts);
    expect(await contentNow(id)).toEqual(content);
    expect(await hashAt(id, from + 1)).toBe(await hashAt(id, START));
    // The other way: 100 datasets go, and every query and the concept lose theirs
    const back = await timed(from, from + 1, {});
    console.log(`500 datasets to 400: restore ${back.ms} ms`);
    expect(back.res.status).toBe(200);
    expect(back.res.body.data.impact.verifiedQueries).toHaveLength(100);
    expect(back.res.body.data.impact.concepts).toEqual([{ ontologyId: ontology.id, name: 'Row', effect: 'not_connected' }]);
    expect(Math.max(done.ms, back.ms)).toBeLessThan(50_000);
  });
});
