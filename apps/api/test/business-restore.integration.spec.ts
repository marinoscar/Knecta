import { Logger } from '@nestjs/common';
import request from 'supertest';
import { mappingLineage, relationshipLineage } from '../src/change-history/business-history';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { authHeader, createMockContributorUser, createMockViewerUser } from './helpers/auth-mock.helper';
import { BusinessStore, installBusinessStore } from './helpers/business-store.fake';
import { closeTestApp, createTestApp, TestContext } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';

/**
 * CH.8 (#1169): the two restore routes of a business layer, over the in-memory
 * store: every refusal, the limits, and what is audited and logged. The rows
 * and the graph after a restore: `business-restore.pg.integration.spec.ts`.
 */
describe('Restore of a business layer (Integration, #1169)', () => {
  const id = '44444444-4444-4444-8444-444444444444';
  const other = '55555555-5555-4555-8555-555555555555';
  const base = `/api/ontologies/${id}/business`;
  const SECRETS = ['Who buys from us', 'Order.total > 0', 'Quarter end, ask Rosario', 'orders.customer_id'];
  let context: TestContext;
  let store: BusinessStore;
  let refresh: jest.SpyInstance;
  let auth: Record<string, string>;
  let logged: string[];

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });
  afterAll(async () => {
    await closeTestApp(context);
  });
  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    store = installBusinessStore(context.prismaMock);
    store.ontologies.set(id, {
      id,
      name: 'Ventas',
      status: 'ready',
      build: null,
      semanticModel: { name: 'ventas', model: { semantic_model: [{ datasets: [{ name: 'orders', fields: [{ name: 'order_id' }, { name: 'customer_id' }] }] }] } },
    });
    refresh = jest.spyOn(context.module.get(BusinessProjectionService), 'refresh').mockResolvedValue(null);
    // A person of their own per test: the limits count per person
    auth = authHeader((await createMockContributorUser(context)).accessToken);
    logged = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(JSON.stringify(args)));
    }
  });
  afterEach(() => jest.restoreAllMocks());

  const send = (method: 'post' | 'put' | 'delete', path: string, body?: object, match?: number) => {
    const call = request(context.app.getHttpServer())[method](path).set(auth);
    if (match !== undefined) call.set('If-Match', `"${match}"`);
    return call.send(body);
  };
  const concept = (name: string, extra: object = {}) => ({ name, type: 'EntityType', ...extra });
  const relationship = (from: string, name: string, to: string) => ({ name, roles: [{ concept: to }], verbalizes: [`{${from}} ${name} {${to}}`] });
  const layerVersion = () => store.models[0].version;
  const rowOf = (name: string) => store.concepts.find((c) => c.name === name);
  const create = (body: object) => send('post', `${base}/concepts`, body).expect(201);
  const replace = (name: string, body: object) => send('put', `${base}/concepts/${name}`, body, rowOf(name).version).expect(200);
  const remove = (name: string) => send('delete', `${base}/concepts/${name}`).expect(204);
  const map = (name: string, expression = 'orders.customer_id') => send('put', `${base}/concepts/${name}/mapping`, { object_mappings: [{ expression }] }).expect(200);
  const restoreElement = (version: number, lineageId: string, body: object = {}, match: number | null = layerVersion()) =>
    send('post', `${base}/history/${version}/elements/${lineageId}/restore`, body, match ?? undefined);
  const restoreAll = (version: number, body: object = {}, match: number | null = layerVersion()) => send('post', `${base}/history/${version}/restore`, body, match ?? undefined);
  const audits = () => context.prismaMock.auditEvent.create.mock.calls.map((c: any[]) => c[0].data).filter((a: any) => a.action === 'ontology.business_restored');
  const everything = () => JSON.stringify([store.models, store.concepts, store.relationships, store.mappings, store.versions.map((v) => ({ ...v, snapshot: v.snapshot !== null }))]);

  /** A dry run says why with 200, the restore with its status; neither writes. */
  async function refuses(call: (body: object) => request.Test, status: number, code: string) {
    const before = everything();
    const dry = (await call({ dryRun: true }).expect(200)).body.data;
    expect(dry).toMatchObject({ canRestore: false, nextVersion: layerVersion() + 1 });
    expect(dry.refusals.map((r: any) => r.code)).toEqual([code]);
    const { body } = await call({}).expect(status);
    expect(body).toMatchObject({ code, message: dry.refusals[0].message });
    expect(body.details).toEqual(dry.refusals[0].details);
    expect(everything()).toBe(before);
    expect(audits()).toEqual([]);
    return body;
  }

  /** v1 Client, v2 its mapping, v3 Order naming it. */
  async function clientAndOrder() {
    await create(concept('Client', { description: 'Who buys from us' }));
    await map('Client');
    await create(concept('Order', { requires: ['Order.total > 0'], relationships: [relationship('Order', 'placed_by', 'Client')] }));
    return { client: rowOf('Client').id as string, order: rowOf('Order').id as string };
  }

  it('brings a deleted concept back with its mapping and what named it, and says so before without writing', async () => {
    const { client, order } = await clientAndOrder();
    await replace('Order', concept('Order', { requires: ['Order.total > 0'] }));
    await remove('Client');
    expect(layerVersion()).toBe(5);

    const before = everything();
    const dry = (await restoreElement(3, client, { dryRun: true }, null).expect(200)).body.data;
    expect(everything()).toBe(before);
    expect(dry).toMatchObject({ canRestore: true, refusals: [], fromVersion: 3, nextVersion: 6, changesTotal: 3 });
    expect(dry.changes.map((c: any) => [c.change, c.kind, c.key])).toEqual([['added', 'concept', 'Client'], ['added', 'mapping', 'Client'], ['added', 'concept_relationship', 'placed_by']]);
    expect(dry.changes[0].after.fragment).toMatchObject({ description: 'Who buys from us' });
    expect(dry.impact).toEqual({
      check: null,
      dependents: [{ kind: 'concept_relationship', key: 'Order.placed_by', effect: 'restored' }],
      verifiedQueries: [],
      concepts: [],
      ontologiesOutOfDate: [],
      warnings: [],
    });

    refresh.mockClear();
    const done = (await restoreElement(3, client, { reason: ' Quarter end, ask Rosario ' }).expect(200)).body.data;
    expect(done).toEqual({ version: 6, element: { lineageId: client, kind: 'concept', key: 'Client' }, impact: dry.impact });
    expect(rowOf('Client').id).toBe(client);
    expect(store.relationships.map((r) => [r.conceptId, r.name])).toEqual([[order, 'placed_by']]);
    expect(store.mappings.map((m) => m.conceptId)).toEqual([client]);
    expect(store.versions.at(-1)).toMatchObject({ version: 6, action: 'restored', restoredFromVersion: 3, reason: 'Quarter end, ask Rosario' });
    expect(refresh).toHaveBeenCalledWith(id, expect.arrayContaining(['Client', 'Order']));

    expect(audits()).toHaveLength(1);
    expect(audits()[0].meta).toEqual({
      ontologyId: id,
      fromVersion: 3,
      layerVersion: 6,
      concepts: ['Client', 'Order'],
      counts: {
        concept: { removed: 0, changedBack: 0, addedBack: 1 },
        concept_relationship: { removed: 0, changedBack: 0, addedBack: 1 },
        mapping: { removed: 0, changedBack: 0, addedBack: 1 },
      },
    });
    for (const secret of SECRETS) {
      expect(JSON.stringify(audits())).not.toContain(secret);
      expect(logged.join('\n')).not.toContain(secret);
    }
  });

  it('leaves the relationships of other concepts out when asked', async () => {
    const { client } = await clientAndOrder();
    await replace('Order', concept('Order'));
    await remove('Client');
    const { impact } = (await restoreElement(3, client, { includeReferences: false }).expect(200)).body.data;
    expect(impact.dependents).toEqual([]);
    expect(store.relationships).toEqual([]);
  });

  it('warns about a relationship that cannot come back, and restores the concept', async () => {
    await create(concept('Client'));
    await create(concept('Store'));
    const both = { name: 'sold_in', roles: [{ concept: 'Client' }, { concept: 'Store' }], verbalizes: ['{Order} sold to {Client} in {Store}'] };
    await create(concept('Order', { relationships: [relationship('Order', 'placed_by', 'Client'), both] }));
    await create(concept('Visit', { relationships: [relationship('Visit', 'made_by', 'Client')] }));
    const client = rowOf('Client').id;
    await replace('Order', concept('Order', { relationships: [relationship('Order', 'placed_by', 'Store')] }));
    await replace('Order', concept('Order'));
    await replace('Visit', concept('Visit'));
    await remove('Visit');
    await remove('Client');
    await replace('Order', concept('Order', { relationships: [relationship('Order', 'placed_by', 'Store')] }));
    await replace('Order', concept('Order'));
    await remove('Store');

    const { impact } = (await restoreElement(4, client).expect(200)).body.data;
    expect(impact.dependents).toEqual([]);
    expect(impact.warnings.map((w: any) => [w.code, w.details.relationship]).sort()).toEqual([
      ['RELATIONSHIP_NOT_RESTORED', 'Order.sold_in'],
      ['RELATIONSHIP_NOT_RESTORED', 'made_by'],
    ]);
    expect(rowOf('Client').id).toBe(client);
  });

  /** CH.19 (#1214): only what the deletion cost, linked to data as it was. */
  it('brings back the listed domains exactly, also the removal of one (#1291)', async () => {
    const domain = (path: string, body: object, match: number) => send('post', `${base}/domains${path}`, body, match);
    await domain('', { name: 'Finance', description: 'money' }, 0).expect(201);
    await domain('', { name: 'Sales' }, 1).expect(201);
    const listed = () => store.models[0].annotations?.['knecta:domains'];
    const then = structuredClone(listed());
    await domain('/remove', { domain: 'Finance' }, 2).expect(200);
    await domain('', { name: 'Later' }, 3).expect(201);
    await send('post', `${base}/history/2/restore`, {}, 4).expect((r) => expect([200, 201]).toContain(r.status));
    expect(listed()).toEqual(then);
    await send('post', `${base}/history/1/restore`, {}, 5).expect((r) => expect([200, 201]).toContain(r.status));
    expect(listed()).toEqual([{ name: 'Finance', description: 'money' }]);
  });

  describe('what the deletion of a concept cost', () => {
    const subject = { expression: 'orders.order_id' };
    const link = (name: string, concept = 'Client', column = 'customer_id') => ({ relationship: name, object_mapping: { concept, expression: `orders.${column}` } });
    const linked = (...children: object[]) => ({ object_mappings: [subject], link_mappings: [{ object_mapping: subject, children }] });
    const mapOrder = (mapping: object) => send('put', `${base}/concepts/Order/mapping`, mapping).expect(200);
    const mappingOfOrder = () => store.mappings.find((m) => m.conceptId === rowOf('Order')?.id)?.linkMappings;
    const total = { name: 'total', roles: [{ concept: 'Decimal' }], verbalizes: ['{Order} has {Decimal}'] };
    const order = (...relationships: object[]) => concept('Order', { relationships });
    const importLayer = (concepts: object[], mappings: object[] = [], mode = 'replace') =>
      send('post', `${base}/import`, {
        mode,
        ontology: { version: '0.3.0.dev0', name: 'Ventas', concepts },
        mapping: { version: '0.3.0.dev0', name: 'm', ontology_ref: { name: 'Ventas' }, semantic_model_ref: { name: 'ventas' }, concept_mappings: mappings },
      }, layerVersion()).expect(200);
    /** The dry run and the restore say the same, and a second restore finds nothing to do. */
    const bringBack = async (version: number, lineageId: string) => {
      const dry = (await restoreElement(version, lineageId, { dryRun: true }).expect(200)).body.data;
      const done = (await restoreElement(version, lineageId).expect(200)).body.data;
      expect(done.impact).toEqual(dry.impact);
      const items = store.versions.at(-1)!.items.map((i: any) => [i.change, i.kind, i.key]).sort();
      expect(dry.changes.map((c: any) => [c.change, c.kind, c.key]).sort()).toEqual(items);
      expect(dry.changesTotal).toBe(items.length);
      const after = everything();
      await restoreElement(version, lineageId).expect(409);
      expect(everything()).toBe(after);
      return { ...done.impact, changes: dry.changes };
    };

    it('one that a person took out comes back with its link; later edits of the mapping stay', async () => {
      await create(concept('Client'));
      await create(order(relationship('Order', 'placed_by', 'Client'), total));
      await mapOrder(linked(link('placed_by'), link('total', 'Decimal', 'order_id')));
      const client = rowOf('Client').id;
      await mapOrder(linked(link('total', 'Decimal', 'order_id')));
      await replace('Order', order(total));
      await remove('Client');
      await mapOrder(linked(link('total', 'Decimal', 'customer_id')));

      const { dependents, warnings, changes } = await bringBack(3, client);
      expect(dependents).toEqual([{ kind: 'concept_relationship', key: 'Order.placed_by', effect: 'restored' }]);
      expect(warnings).toEqual([]);
      expect(changes).toContainEqual(expect.objectContaining({ kind: 'mapping', key: 'Order', change: 'changed' }));
      expect(mappingOfOrder()).toEqual(linked(link('placed_by'), link('total', 'Decimal', 'customer_id')).link_mappings);
      expect(audits()[0].meta.counts.mapping).toEqual({ removed: 0, changedBack: 1, addedBack: 0 });
      for (const secret of SECRETS) expect(JSON.stringify(audits()) + logged.join('\n')).not.toContain(secret);
    });

    it('one that an import replaced before does not come back; one removed with the concept does, with its link', async () => {
      await create(concept('Client'));
      await create(order(relationship('Order', 'orders_to_customers', 'Client')));
      const client = rowOf('Client').id;
      const placed = order(relationship('Order', 'placed_by', 'Client'));
      await importLayer([concept('Client'), placed], [{ concept: 'Order', ...linked(link('placed_by')) }]);
      await importLayer([concept('Order')], [{ concept: 'Order', object_mappings: [subject] }]);

      const { dependents, warnings } = await bringBack(3, client);
      expect(dependents.map((d: any) => d.key)).toEqual(['Order.placed_by']);
      expect(warnings).toEqual([]);
      expect(rowOf('Client').id).toBe(client);
      expect(store.relationships.map((r) => r.name)).toEqual(['placed_by']);
      expect(mappingOfOrder()).toEqual(linked(link('placed_by')).link_mappings);
    });

    it('neither does one that a person had taken out and an import took out again', async () => {
      const { client } = await clientAndOrder();
      await replace('Order', concept('Order'));
      await replace('Order', order(relationship('Order', 'placed_by', 'Client')));
      await importLayer([concept('Client'), concept('Order')]);
      await remove('Client');
      expect((await bringBack(3, client)).dependents).toEqual([]);
      expect(store.relationships).toEqual([]);
    });

    it('nor one that a restore took out', async () => {
      await create(concept('Client'));
      await create(concept('Order'));
      const client = rowOf('Client').id;
      await replace('Order', order(relationship('Order', 'placed_by', 'Client')));
      await restoreElement(2, rowOf('Order').id).expect(200);
      await remove('Client');
      expect((await bringBack(3, client)).dependents).toEqual([]);
    });

    it('says when the link stays out', async () => {
      const { client } = await clientAndOrder();
      await mapOrder(linked(link('placed_by')));
      await mapOrder({});
      await replace('Order', concept('Order'));
      await remove('Client');
      const { dependents, warnings } = await bringBack(4, client);
      expect(dependents).toHaveLength(1);
      expect(warnings).toEqual([
        {
          code: 'LINK_MAPPING_NOT_RESTORED',
          message: 'The relationship "Order.placed_by" was restored without its link to data: its concept has no mapping now.',
          details: { relationship: 'Order.placed_by' },
        },
      ]);
      expect(mappingOfOrder()).toBeUndefined();
    });

    it('a link that the older concept makes invalid stays out, and the concept is restored', async () => {
      await create(concept('Client'));
      await create(order(relationship('Order', 'placed_by', 'Client')));
      const client = rowOf('Client').id;
      await replace('Client', concept('Client', { relationships: [{ name: 'code', roles: [{ concept: 'String' }], verbalizes: ['{Client} has {String}'] }] }));
      await mapOrder(linked({ relationship: 'placed_by', object_mapping: { concept: 'Client', referent_mappings: [{ relationship: 'code', expression: 'orders.customer_id' }] } }));
      await mapOrder({ object_mappings: [subject] });
      await replace('Order', concept('Order'));
      await remove('Client');
      const { dependents, warnings } = await bringBack(2, client);
      expect(dependents).toHaveLength(1);
      expect(warnings).toEqual([expect.objectContaining({ code: 'LINK_MAPPING_NOT_RESTORED', message: expect.stringContaining('not valid') })]);
    });
  });

  it('a mapping over data that is gone is a warning, not a refusal', async () => {
    const { client } = await clientAndOrder();
    await send('put', `${base}/concepts/Client/mapping`, {}).expect(200);
    store.ontologies.get(id).semanticModel.model.semantic_model[0].datasets[0].fields = [{ name: 'order_id' }];
    const lineage = mappingLineage(client);
    const dry = (await restoreElement(2, lineage, { dryRun: true }).expect(200)).body.data;
    expect(dry.canRestore).toBe(true);
    expect(dry.impact.concepts).toEqual([{ ontologyId: id, name: 'Client', effect: 'not_connected' }]);
    expect(dry.impact.warnings).toEqual([expect.objectContaining({ code: 'MAPPING_TARGET_MISSING', details: { concept: 'Client' } })]);
    const done = (await restoreElement(2, lineage).expect(200)).body.data;
    expect(done).toMatchObject({ element: { lineageId: lineage, kind: 'mapping', key: 'Client' }, impact: dry.impact });
    expect(store.mappings.map((m) => m.conceptId)).toEqual([client]);
  });

  describe('refusals', () => {
    it('RESTORE_ELEMENT_ABSENT for an element that came later', async () => {
      const { order } = await clientAndOrder();
      await refuses((body) => restoreElement(2, order, body), 409, 'RESTORE_ELEMENT_ABSENT');
    });

    it('RESTORE_NOTHING_TO_CHANGE for an element or a layer that is as it was', async () => {
      const { client } = await clientAndOrder();
      await refuses((body) => restoreElement(2, client, body), 409, 'RESTORE_NOTHING_TO_CHANGE');
      await refuses((body) => restoreAll(3, body), 409, 'RESTORE_NOTHING_TO_CHANGE');
    });

    it.each([
      ['a role', { relationships: [relationship('Order', 'placed_by', 'Client')] }],
      ['extends', { extends: ['Client'] }],
      ['a rule', { requires: ['Client.age > 18'] }],
    ])('RESTORE_REFERENCE_MISSING when %s names a concept that is gone', async (_what, extra) => {
      await create(concept('Client'));
      await create(concept('Order', extra));
      const { id: order } = rowOf('Order');
      await replace('Order', concept('Order'));
      await remove('Client');
      const { details } = await refuses((body) => restoreElement(2, order, body), 409, 'RESTORE_REFERENCE_MISSING');
      expect(details).toEqual({ missing: ['Client'] });
    });

    it('RESTORE_REFERENCE_MISSING for a relationship or a mapping whose concept is gone', async () => {
      const { client, order } = await clientAndOrder();
      await remove('Order');
      await remove('Client');
      expect((await refuses((body) => restoreElement(3, relationshipLineage(order, 'placed_by'), body), 409, 'RESTORE_REFERENCE_MISSING')).details).toEqual({ missing: ['Order'] });
      expect((await refuses((body) => restoreElement(3, mappingLineage(client), body), 409, 'RESTORE_REFERENCE_MISSING')).details).toEqual({ missing: ['Client'] });
    });

    it('RESTORE_NAME_TAKEN when another concept has the old name', async () => {
      const { client } = await clientAndOrder();
      await replace('Client', concept('Customer'));
      await create(concept('Client'));
      const { details } = await refuses((body) => restoreElement(3, client, body), 409, 'RESTORE_NAME_TAKEN');
      expect(details).toEqual({ name: 'Client' });
    });

    it('RESTORE_INVALID with the problems when the result breaks a rule', async () => {
      await create(concept('Client'));
      await create(concept('Person'));
      const { id: client } = rowOf('Client');
      await replace('Client', concept('Client', { extends: ['Person'] }));
      await replace('Client', concept('Client'));
      await replace('Person', concept('Person', { extends: ['Client'] }));
      const { details } = await refuses((body) => restoreElement(3, client, body), 422, 'RESTORE_INVALID');
      expect(details.problems.length).toBeGreaterThan(0);
      expect(details.problems.every((p: any) => p.severity === 'error')).toBe(true);
    });

    it('RESTORE_INVALID for a whole layer that breaks a rule', async () => {
      await clientAndOrder();
      await remove('Order');
      const [first] = store.versions;
      // A version of before a rule: its state is what was stored then
      const { packState, unpackState } = await import('../src/change-history/snapshot');
      const { stateHash } = await import('../src/change-history/rebuild');
      const state = await unpackState(first.snapshot.data);
      [...state.items.values()].find((i) => i.kind === 'concept')!.side.fragment!.extends = ['Nowhere'];
      Object.assign(first, { stateHash: stateHash(state), snapshot: await packState(state) });
      await refuses((body) => restoreAll(1, body), 422, 'RESTORE_INVALID');
    });

    it('HISTORY_UNREADABLE for a version that does not rebuild to what it was', async () => {
      const { client } = await clientAndOrder();
      await remove('Order');
      store.versions[1].stateHash = 'f'.repeat(64);
      await refuses((body) => restoreElement(2, client, body), 409, 'HISTORY_UNREADABLE');
      await refuses((body) => restoreAll(2, body), 409, 'HISTORY_UNREADABLE');
    });

    it.each([
      ['ONTOLOGY_BUILDING', { status: 'creating' }],
      ['ONTOLOGY_BUILDING', { status: 'ready', build: { kind: 'retry', status: 'running' } }],
      ['ONTOLOGY_DELETING', { status: 'deleting' }],
    ])('%s for an ontology with %j', async (code, state) => {
      const { client } = await clientAndOrder();
      await remove('Order');
      Object.assign(store.ontologies.get(id), state);
      await refuses((body) => restoreElement(1, client, body), 409, code);
      await refuses((body) => restoreAll(1, body), 409, code);
    });

    it('a build that starts during the restore stops it', async () => {
      const { client } = await clientAndOrder();
      let reads = 0;
      const { mockImplementation } = context.prismaMock.ontology.findUnique;
      mockImplementation.call(context.prismaMock.ontology.findUnique, (async ({ select }: any) => {
        const row = JSON.parse(JSON.stringify(store.ontologies.get(id)));
        return select?.build && ++reads > 1 ? { ...row, status: 'creating' } : row;
      }) as any);
      const { body } = await restoreElement(1, client).expect(409);
      expect(body.code).toBe('ONTOLOGY_BUILDING');
      expect(reads).toBe(2);
      expect(audits()).toEqual([]);
    });
  });

  it('404 for what the history does not have, dry run or not', async () => {
    const { client } = await clientAndOrder();
    for (const body of [{}, { dryRun: true }]) {
      expect((await restoreElement(9, client, body).expect(404)).body.code).toBe('HISTORY_VERSION_NOT_FOUND');
      expect((await restoreAll(9, body).expect(404)).body.code).toBe('HISTORY_VERSION_NOT_FOUND');
      expect((await restoreElement(1, other, body).expect(404)).body.code).toBe('HISTORY_ELEMENT_NOT_FOUND');
      await send('post', `/api/ontologies/${other}/business/history/1/restore`, body, 1).expect(404);
    }
  });

  it('428 without If-Match, 409 with a stale one, also on a dry run', async () => {
    const { client } = await clientAndOrder();
    await remove('Order');
    const before = everything();
    for (const restore of [(b: object, m: number | null) => restoreElement(1, client, b, m), (b: object, m: number | null) => restoreAll(1, b, m)]) {
      await restore({}, null).expect(428);
      await restore({ dryRun: true }, null).expect(200);
      for (const body of [{}, { dryRun: true }]) expect((await restore(body, 2).expect(409)).body.details).toEqual({ reason: 'stale', currentVersion: 4 });
    }
    expect(everything()).toBe(before);
  });

  it('takes ontologies:write, and a body it knows', async () => {
    const { client } = await clientAndOrder();
    await restoreElement(1, client, { reason: 'x'.repeat(501) }).expect(400);
    await restoreElement(1, client, { force: true }).expect(400);
    await restoreAll(1, { includeReferences: true }).expect(400);
    await send('post', `${base}/history/0/restore`, {}, 3).expect(400);
    auth = authHeader((await createMockViewerUser(context)).accessToken);
    await restoreElement(1, client, { dryRun: true }).expect(403);
    await restoreAll(1, { dryRun: true }).expect(403);
  });

  it('30 restores of an element and 10 of a layer per minute, each with its own count', async () => {
    await clientAndOrder();
    await remove('Order');
    for (let i = 0; i < 10; i++) await restoreAll(1, { dryRun: true }).expect(200);
    const { body } = await restoreAll(1, { dryRun: true }).expect(429);
    expect(body).toMatchObject({ code: 'TOO_MANY_REQUESTS', details: { retryAfterSeconds: expect.any(Number) } });
    const { id: client } = rowOf('Client');
    for (let i = 0; i < 30; i++) await restoreElement(1, client, { dryRun: true }).expect(200);
    await restoreElement(1, client, { dryRun: true }).expect(429);
  });

  it('restores the whole layer with the counts of its dry run', async () => {
    const { client } = await clientAndOrder();
    await replace('Client', concept('Customer', { description: 'Changed' }));
    await create(concept('Store'));
    await remove('Order');

    const before = everything();
    const dry = (await restoreAll(3, { dryRun: true }).expect(200)).body.data;
    expect(everything()).toBe(before);
    expect(dry).toMatchObject({ canRestore: true, refusals: [], fromVersion: 3, nextVersion: 7, undoneTotal: 3 });
    expect(dry.undone.map((v: any) => [v.version, v.action])).toEqual([[6, 'concept_deleted'], [5, 'concept_added'], [4, 'concept_edited']]);
    expect(dry.counts).toEqual({
      concept: { removed: 1, changedBack: 1, addedBack: 1 },
      concept_relationship: { removed: 0, changedBack: 0, addedBack: 1 },
      mapping: { removed: 0, changedBack: 1, addedBack: 0 },
    });

    const done = (await restoreAll(3).expect(200)).body.data;
    expect(done).toEqual({ version: 7, counts: dry.counts, impact: dry.impact });
    expect(store.concepts.map((c) => c.name).sort()).toEqual(['Client', 'Order']);
    expect(rowOf('Client').id).toBe(client);
    expect(store.versions.at(-1).stateHash).toBe(store.versions[2].stateHash);
    expect(store.ontologies.get(id).name).toBe('Ventas');
  });
});
