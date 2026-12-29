/**
 * The copies of an ontology's graph are current on every server (SRV.1, #1404):
 * two real API processes, A and B, on one PostgreSQL and one Neo4j. A changes
 * the graph; B's next context pack and join path are the new ones, with no
 * restart and no wait.
 *
 * Opt-in: runs only when GRAPH_VERSION_IT_DATABASE names a migrated, throwaway
 * database (every table of it is emptied), with Neo4j:
 *
 *   GRAPH_VERSION_IT_DATABASE=graph_version POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *   NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=neo4j \
 *   npx jest --config ./test/jest.config.js -w 1 'graph-version\.pg'
 */
import neo4j, { type Driver } from 'neo4j-driver';
import { ApiProcess, sleep } from './harness';
import { SUITE, World } from './world';

const describeIf = process.env.GRAPH_VERSION_IT_DATABASE ? describe : describe.skip;

const QUESTION = 'How many units of stock or inventory are on hand in each of the stores?';

describeIf('The graph in memory is current on every server (#1404)', () => {
  jest.setTimeout(5 * 60_000);
  let world: World;
  let driver: Driver;
  let a: ApiProcess;
  let b: ApiProcess;
  let ontologyId: string;
  let modelId: string;

  const get = (api: ApiProcess, url: string) => api.ok({ method: 'GET', url });
  const post = (api: ApiProcess, url: string, body?: unknown) =>
    api.ok({ method: 'POST', url, body });

  /** Waits until no build of the ontology runs, and answers it. */
  const built = async (api: ApiProcess, id = ontologyId) => {
    let ontology: any;
    await api.until(
      'the build to end',
      async () => {
        ontology = await get(api, `/ontologies/${id}`);
        return ontology.status !== 'creating' && ontology.build?.status !== 'running';
      },
      3 * 60_000
    );
    return ontology;
  };
  const rebuild = async () => {
    await post(a, `/ontologies/${ontologyId}/rebuild`);
    return built(a);
  };

  /** Renames a dataset of the semantic model everywhere, and keeps or drops its join with the stores. */
  const editModel = async (from: string, to: string, joinWithStores: boolean | object) => {
    const stored = await get(a, `/semantic-models/${modelId}`);
    const model = stored.model;
    const osi = model.semantic_model[0];
    const rename = (text: string) => text.replace(new RegExp(`\\b${from}\\.`, 'g'), `${to}.`);
    for (const dataset of osi.datasets) if (dataset.name === from) dataset.name = to;
    for (const relationship of osi.relationships) {
      if (relationship.from === from) relationship.from = to;
      if (relationship.to === from) relationship.to = to;
    }
    for (const metric of osi.metrics ?? []) {
      for (const dialect of metric.expression.dialects)
        dialect.expression = rename(dialect.expression);
    }
    if (joinWithStores === false) {
      osi.relationships = osi.relationships.filter((r: any) => r.name !== 'inventory_to_stores');
    } else if (typeof joinWithStores === 'object') {
      osi.relationships.push(joinWithStores);
    }
    await a.ok({ method: 'PATCH', url: `/semantic-models/${modelId}`, body: { model } });
  };

  const join = (api: ApiProcess, dataset: string, id = ontologyId) =>
    api.call('join', [id, [dataset, 'stores']]);
  const pack = (api: ApiProcess, id = ontologyId) => api.call('pack', [id, QUESTION]);
  const loads = (api: ApiProcess): Promise<{ catalog: number; topology: number }> =>
    api.call('loads');
  const relationshipsOf = (resolution: any) => JSON.stringify(resolution);
  /** A path was found: one, or several equally short ones. */
  const connected = (resolution: any) => ['ok', 'ambiguous'].includes(resolution.status);

  beforeAll(async () => {
    world = new World(process.env.GRAPH_VERSION_IT_DATABASE!);
    await world.open();
    [a, b] = [await world.start('graph-a'), await world.start('graph-b')];
    await post(a, `/benchmarks/suites/${SUITE}/install`);
    await a.until(
      'the suite to be installed',
      async () =>
        (await world.db.benchmarkSuiteInstall.findUnique({ where: { suiteKey: SUITE } }))?.status ===
        'ready',
      3 * 60_000
    );
    await world.readFixture(a);
    ontologyId = world.fixture.ontologyId;
    modelId = world.fixture.semanticModelId;
    await built(a);
    driver = neo4j.driver(
      `bolt://${process.env.NEO4J_HOST || '127.0.0.1'}:${process.env.NEO4J_PORT || '7687'}`,
      neo4j.auth.basic(process.env.NEO4J_USER || 'neo4j', process.env.NEO4J_PASSWORD || 'neo4j')
    );
  });

  afterAll(async () => {
    await driver?.close();
    await world?.close();
  });

  it('reads the catalog and the topology of an unchanged ontology from Neo4j once', async () => {
    const first = await pack(b);
    expect(first.datasets).toContain('inventory');
    expect(relationshipsOf(await join(b, 'inventory'))).toContain('inventory_to_stores');
    const before = await loads(b);

    expect(await pack(b)).toEqual(first);
    await join(b, 'inventory');
    expect(await loads(b)).toEqual(before);
  });

  it('gives B the renamed dataset and the changed join after a rebuild on A', async () => {
    await editModel('inventory', 'stock', false);
    expect((await rebuild()).status).toBe('ready');

    const after = await pack(b);
    expect(after.datasets).toContain('stock');
    expect(after.datasets).not.toContain('inventory');
    const path = await join(b, 'stock');
    expect(connected(path)).toBe(true);
    expect(relationshipsOf(path)).not.toContain('inventory_to_stores');
    expect(connected(await join(b, 'inventory'))).toBe(false);
  });

  it('never keeps what a load read before the end of a rebuild', async () => {
    // B has nothing of the version the next rebuild ends with: this one is loaded again
    await rebuild();
    await b.hold('topology.loaded');
    const overlapping = join(b, 'stock');
    await b.reached('topology.loaded');

    await editModel('stock', 'holdings', false);
    await rebuild();
    await b.release('topology.loaded');
    // The request that ran during the rebuild answers from what it read
    expect(connected(await overlapping)).toBe(true);

    expect(connected(await join(b, 'holdings'))).toBe(true);
    expect(connected(await join(b, 'stock'))).toBe(false);
  });

  it('gives B nothing of the old graph after a failed rebuild, and the new one after the next', async () => {
    await pack(b);
    await a.fail('graph.check');
    expect((await rebuild()).status).toBe('failed');
    await a.disarm('graph.check');

    expect(connected(await join(b, 'holdings'))).toBe(false);
    expect((await pack(b)).datasets).toEqual([]);

    await post(a, `/ontologies/${ontologyId}/build/retry`);
    expect((await built(a)).status).toBe('ready');
    expect((await pack(b)).datasets).toContain('holdings');
    expect(connected(await join(b, 'holdings'))).toBe(true);
  });

  it('makes B load again after A retried the later steps of a build', async () => {
    await a.fail('embeddings');
    const partial = await rebuild();
    await a.disarm('embeddings');
    expect(partial.status).toBe('ready');
    expect(partial.build.status).toBe('partial');
    await pack(b);
    const before = await loads(b);

    await post(a, `/ontologies/${ontologyId}/build/retry`);
    expect((await built(a)).build.status).toBe('completed');
    await pack(b);
    expect(await loads(b)).toEqual({
      catalog: before.catalog + 1,
      topology: before.topology + 1,
    });
  });

  it('gives B the datasets of a semantic model that A connected', async () => {
    const created = await post(a, '/ontologies', { name: 'Connected later' });
    expect((await pack(b, created.id)).datasets).toEqual([]);
    await a.ok({
      method: 'PUT',
      url: `/ontologies/${created.id}/semantic-model`,
      body: { semanticModelId: modelId },
    });
    expect((await built(a, created.id)).status).toBe('ready');

    expect((await pack(b, created.id)).datasets).toContain('holdings');
    expect(connected(await join(b, 'holdings', created.id))).toBe(true);
  });

  it('projects the business layer once when both servers write it, also in the wrong order', async () => {
    const concepts = `/ontologies/${ontologyId}/business/concepts`;
    const summary = () => get(b, `/ontologies/${ontologyId}/business/summary`);
    const before = JSON.stringify(await summary());

    // A has read the layer and not written it when B changes it again
    await a.hold('projection.write');
    const older = post(a, concepts, { name: 'Sofa', type: 'EntityType' });
    await a.reached('projection.write');
    await post(b, concepts, { name: 'Lamp', type: 'EntityType' });
    await a.release('projection.write');
    await older;

    // Both at once; the model takes one write at a time and answers the other 409
    const add = async (api: ApiProcess, name: string): Promise<void> => {
      const res = await api.request({
        method: 'POST',
        url: concepts,
        body: { name, type: 'EntityType' },
      });
      if (res.status === 409) return add(api, name);
      expect(res.status).toBe(201);
    };
    await Promise.all(['Rug', 'Desk', 'Chair', 'Table'].map((name, i) => add(i % 2 ? a : b, name)));
    await sleep(500);

    const stored = await world.db.ontologyConcept.findMany({
      where: { ontologyId },
      select: { name: true },
    });
    const session = driver.session();
    const { records } = await session.run(
      'MATCH (c:Concept {ontologyId: $ontologyId}) RETURN c.name AS name',
      { ontologyId }
    );
    await session.close();
    expect(records.map((r) => r.get('name')).sort()).toEqual(stored.map((c) => c.name).sort());
    const model = await world.db.ontologyBusinessModel.findUniqueOrThrow({
      where: { ontologyId },
    });
    expect(model.projectionStale).toBe(false);
    expect(JSON.stringify(await summary())).not.toBe(before);
  });

  it('gives B nothing of an ontology that A deleted', async () => {
    await pack(b);
    await join(b, 'holdings');
    await a.ok({ method: 'DELETE', url: `/ontologies/${ontologyId}` });
    await a.until(
      'the deletion to end',
      async () =>
        (await a.request({ method: 'GET', url: `/ontologies/${ontologyId}` })).status === 404,
      3 * 60_000
    );

    expect(connected(await join(b, 'holdings'))).toBe(false);
    expect((await pack(b)).datasets).toEqual([]);
    const session = driver.session();
    const { records } = await session.run(
      'MATCH (n {ontologyId: $ontologyId}) RETURN count(n) AS nodes',
      { ontologyId }
    );
    await session.close();
    expect(Number(records[0].get('nodes'))).toBe(0);
  });
});
