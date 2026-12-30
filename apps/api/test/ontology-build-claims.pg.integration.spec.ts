/**
 * #772 on a real PostgreSQL and Neo4j: who holds an ontology build, tried
 * against several API processes. A "process" here is its own set of services on
 * its own PrismaClient and Neo4j driver. A silent process is one stopped at a
 * point of its build whose PostgreSQL statements wait until it wakes, with its
 * heartbeat then aged. Only embeddings, the value index, the verified queries
 * and the events are fakes.
 *
 * Opt-in: runs only when ONTOLOGY_DELETION_IT_DATABASE names a database with all
 * migrations applied, used by nothing else while this spec runs (a sweep looks
 * at every build in it) (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD; Neo4j: NEO4J_HOST, NEO4J_PORT, NEO4J_USER, NEO4J_PASSWORD).
 * It deletes what it creates.
 *   ONTOLOGY_DELETION_IT_DATABASE=appdb POSTGRES_PASSWORD=postgres NEO4J_PASSWORD=neo4j \
 *     npx jest --config ./test/jest.config.js 'ontology-build-claims\.pg'
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import { NeoVectorService } from '../src/neo-graph/neo-vector.service';
import { CREATION_INTERRUPTED_MESSAGE, type BuildStep } from '../src/ontologies/build/build-steps';
import { OntologyBuildService } from '../src/ontologies/build/ontology-build.service';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { BusinessSeedService } from '../src/ontologies/business/business-seed.service';
import { OntologyDeletionService } from '../src/ontologies/deletion/ontology-deletion.service';
import { OntologyDeletionStore } from '../src/ontologies/deletion/ontology-deletion.store';
import { JoinPathResolverService } from '../src/ontologies/join-paths/join-path-resolver.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { OntologiesService } from '../src/ontologies/ontologies.service';
import { CLAIM_STALE_MS } from '../src/ontologies/worker-claim';
import type { PrismaService } from '../src/prisma/prisma.service';
import { openAccess } from './helpers/open-access';

const database = process.env.ONTOLOGY_DELETION_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

/**
 * Where a build can be stopped. `batch`: before the second graph batch; `sent`:
 * the first batch, inside its open transaction; `wipe`: inside the transaction
 * that removes the old datasets, before its statement. `batch proved` and
 * `projection proved`: the claim was just proved, and the write is not sent yet.
 */
type Point = 'batch' | 'batch proved' | 'sent' | 'wipe' | 'embed' | 'seed' | 'projection' | 'projection proved' | 'end';

function graphService(): NeoGraphService {
  const env: Record<string, unknown> = {
    'neo4j.host': process.env.NEO4J_HOST || '127.0.0.1',
    'neo4j.port': parseInt(process.env.NEO4J_PORT || '7687', 10),
    'neo4j.user': process.env.NEO4J_USER || 'neo4j',
    'neo4j.password': process.env.NEO4J_PASSWORD || 'neo4j',
  };
  return new NeoGraphService({ get: (key: string) => env[key] } as unknown as ConfigService);
}

describeIfDb('Ontology build claims (PostgreSQL and Neo4j integration, #772)', () => {
  jest.setTimeout(30_000);

  const clients: { prisma: PrismaClient; neo: NeoGraphService }[] = [];
  const ontologyIds: string[] = [];
  const userId = randomUUID();
  const logLines: string[] = [];
  const wakers: (() => void)[] = [];
  let procs: { state: { asleep: Promise<void> | null; down: boolean }; idle: () => Promise<void> }[] = [];
  let db: PrismaClient;
  let rawNeo: NeoGraphService;
  let connectionId: string;
  let modelId: string;
  let reference: Record<string, number>;
  let ontologyColumns: { table: string; column: string }[];

  // ─── A process ──────────────────────────────────────────────────────────

  function proc(n: number) {
    const { prisma: client, neo } = clients[n];
    const state = { asleep: null as Promise<void> | null, down: false, batches: 0 };
    const prisma = client.$extends({
      query: {
        async $allOperations({ args, query }: any) {
          if (state.asleep) await state.asleep;
          if (state.down) throw new Error('PostgreSQL cannot be reached');
          return query(args);
        },
      },
    }) as unknown as PrismaService;

    const stops = new Map<Point, () => Promise<void>>();
    const at = async (point: Point) => {
      const stop = stops.get(point);
      stops.delete(point);
      await stop?.();
    };
    /** Stops this process the next time it gets to `point`, until `release`. */
    const stopAt = (point: Point, { fail = false } = {}) => {
      const reached = gate();
      const go = gate();
      stops.set(point, async () => {
        reached.open();
        await go.opened;
        if (fail) throw new Error('this batch failed');
      });
      wakers.push(go.open);
      return { reached: reached.opened, release: go.open };
    };

    const graph = {
      readTransaction: (work: any) => neo.readTransaction(work),
      writeTransaction: (work: any, ...rest: any[]) =>
        neo.writeTransaction(async (tx: any) => {
          let datasets = false;
          const result = await work({
            run: async (cypher: string, params: unknown) => {
              datasets ||= cypher.includes('CREATE (ds:Dataset');
              if (cypher.includes('MATCH (n:Dataset') && cypher.includes('DETACH DELETE')) await at('wipe');
              return tx.run(cypher, params);
            },
          });
          if (datasets) await at('sent');
          return result;
        }, ...rest),
    } as unknown as NeoGraphService;

    const stored = jest.fn();
    const embeddings = {
      getProvider: () => ({
        getProviderName: () => 'fake',
        getModelName: () => 'fake',
        getDimensions: () => 3,
        generateEmbeddings: async (texts: string[]) => (await at('embed'), texts.map(() => [1, 0, 0])),
      }),
    } as any;
    const neoVector = new NeoVectorService(graph);
    // No vector index of 3 dimensions is left in a shared Neo4j
    neoVector.ensureVectorIndex = async () => undefined;
    const physical = new NeoOntologyService(graph, embeddings, neoVector);
    const load = physical.loadGraph.bind(physical);
    physical.loadGraph = (id, model, options = {}) =>
      load(id, model, {
        ...options,
        beforeBatch: async () => {
          const second = ++state.batches === 2;
          if (second) await at('batch');
          await options.beforeBatch?.();
          if (second) await at('batch proved');
        },
      });
    const projection = new BusinessProjectionService(prisma, graph, neoVector, embeddings);
    const refresh = projection.refresh.bind(projection);
    projection.refresh = (id, names, hooks = {}) =>
      refresh(id, names, { ...hooks, beforeBatch: async () => (await at('projection'), await hooks.beforeBatch?.(), await at('projection proved')) });
    const reader = new BusinessOntologyReadService(prisma);
    const writer = new BusinessOntologyService(prisma, reader, projection);
    const write = writer.seed.bind(writer);
    writer.seed = async (...args) => (await at('seed'), write(...args));
    const seeder = new BusinessSeedService(prisma, writer, reader, projection);
    const joinPaths = new JoinPathResolverService(graph, prisma);
    const valueIndex = { scheduleRefresh: stored, stop: jest.fn() } as any;
    const events = { emit: stored, emitAsync: async () => [] } as any;
    const builds = new OntologyBuildService(prisma);
    const deletions = new OntologyDeletionService(
      prisma,
      new OntologyDeletionStore(prisma, builds),
      physical,
      projection,
      joinPaths,
      undefined,
      valueIndex,
    );
    deletions.wait = async () => undefined;
    const service = new OntologiesService(
      prisma,
      physical,
      joinPaths,
      undefined,
      valueIndex,
      undefined,
      seeder,
      projection,
      events,
      builds,
      deletions,
    );
    Object.assign(service, { access: openAccess(prisma) });
    const end = (service as any).endBuild.bind(service);
    (service as any).endBuild = async (...args: unknown[]) => (await at('end'), end(...args));

    const idle = async () => {
      for (let i = 0; (service as any).runningBuilds.size > 0; i++) {
        if (i > 2000) throw new Error('the build did not end');
        await pause(5);
      }
    };
    const p = { state, stopAt, builds, service, fence: physical.fence, idle, /** Value index builds and events. */ after: stored };
    procs.push(p);
    return p;
  }
  type Proc = ReturnType<typeof proc>;

  // ─── What is stored ─────────────────────────────────────────────────────

  const read = (id: string) => db.ontology.findUnique({ where: { id }, include: { build: true } });
  const audits = async (id: string) =>
    (await db.auditEvent.findMany({ where: { targetId: id }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
  const stepsOf = (build: { steps: unknown }) => (build.steps as BuildStep[]).map((s) => `${s.state}${s.errorCode ? `:${s.errorCode}` : ''}`);

  /** Nodes by label and edges by type that Neo4j holds for the ontology. */
  async function graphOf(id: string): Promise<Record<string, number>> {
    return rawNeo.readTransaction(async (tx) => {
      const out: Record<string, number> = {};
      for (const cypher of [
        'MATCH (n {ontologyId: $id}) RETURN labels(n)[0] AS kind, count(*) AS c',
        'MATCH (a {ontologyId: $id})-[r]->() RETURN type(r) AS kind, count(*) AS c',
      ]) {
        for (const record of (await tx.run(cypher, { id })).records) out[record.get('kind')] = (record.get('c') as any).toNumber();
      }
      return out;
    });
  }

  /** Rows of every table that has a column naming an ontology. */
  async function rows(id: string): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const { table, column } of ontologyColumns) {
      const [{ c }] = await db.$queryRawUnsafe<{ c: bigint }[]>(`SELECT count(*) AS c FROM "${table}" WHERE "${column}" = $1::uuid`, id);
      if (c > 0n) out[`${table}.${column}`] = Number(c);
    }
    return out;
  }

  /** What a build that lost its claim must not change. */
  async function record(id: string) {
    const o = await read(id);
    const concepts = await db.ontologyConcept.count({ where: { ontologyId: id } });
    return {
      status: o?.status ?? null,
      nodeCount: o?.nodeCount ?? null,
      token: o?.build?.claimToken ?? null,
      build: o?.build ? { status: o.build.status, kind: o.build.kind, finishedAt: o.build.finishedAt } : null,
      concepts,
      audits: await audits(id),
    };
  }

  async function expectReady(id: string) {
    const ontology = await read(id);
    expect(ontology).toMatchObject({ status: 'ready', errorMessage: null, build: { status: 'completed' } });
    expect(await graphOf(id)).toEqual(reference);
  }

  /** The graph without the fence, which a failed build keeps. */
  async function graphNodesOf(id: string): Promise<Record<string, number>> {
    const { OntologyBuildFence: _, ...graph } = await graphOf(id);
    return graph;
  }

  /** Neo4j itself says that a transaction for this ontology is blocked by another one, at the fence. */
  async function waitsForFence(id: string): Promise<boolean> {
    return rawNeo.readTransaction(async (tx) => {
      const { records } = await tx.run(
        `SHOW TRANSACTIONS YIELD status, currentQuery, parameters
         WHERE status STARTS WITH 'Blocked' AND currentQuery CONTAINS 'OntologyBuildFence' AND parameters.ontologyId = $id
         RETURN status`,
        { id },
      );
      return records.length > 0;
    });
  }
  async function untilWaitsForFence(id: string) {
    for (let i = 0; !(await waitsForFence(id)); i++) {
      if (i > 1000) throw new Error('nothing waits for the fence');
      await pause(5);
    }
  }

  /** B has claimed the ontology and waits for the open transaction of A: it has written and removed nothing. */
  async function expectWaiting(id: string, graph: Record<string, number>) {
    await untilWaitsForFence(id);
    expect(await read(id)).toMatchObject({ status: 'creating', build: { status: 'running' } });
    expect(await graphNodesOf(id)).toEqual(graph);
    expect(await waitsForFence(id)).toBe(true);
  }

  /** What B's rebuild leaves when A, which woke meanwhile, wrote nothing. */
  async function expectOnlyB(a: Proc, id: string, token: string | null, auditsOfB: string[]) {
    await expectReady(id);
    expect((await read(id))!.build!.claimToken).toBe(token);
    expect(await audits(id)).toEqual(auditsOfB);
    expect(a.after).not.toHaveBeenCalled();
  }

  // ─── Actions ────────────────────────────────────────────────────────────

  async function create(p: Proc): Promise<string> {
    const { id } = await p.service.createInBackground({ name: `claim-it-${randomUUID()}`, semanticModelId: modelId } as any, { id: userId, roles: [] });
    ontologyIds.push(id);
    return id;
  }

  /** The process gives no sign of life: its statements wait, and the last sign is old. */
  async function goSilent(p: Proc, id: string) {
    const asleep = gate();
    p.state.asleep = asleep.opened;
    wakers.push(asleep.open);
    await db.ontologyBuild.update({ where: { ontologyId: id }, data: { heartbeatAt: new Date(Date.now() - CLAIM_STALE_MS - 1000) } });
    return async (release: () => void) => {
      p.state.asleep = null;
      asleep.open();
      release();
      await p.idle();
    };
  }

  /** A creation on A that stops at `point` and goes silent, which `b` then ends. */
  async function silentAt(a: Proc, b: Proc, point: Point, options: { fail?: boolean } = {}) {
    const stop = a.stopAt(point, options);
    const id = await create(a);
    await stop.reached;
    const wake = await goSilent(a, id);
    await b.builds.sweepAbandoned();
    expect(await read(id)).toMatchObject({ status: 'failed', build: { status: 'failed' } });
    return { id, wake: () => wake(stop.release) };
  }

  // ─── Lifecycle ──────────────────────────────────────────────────────────

  const fieldDef = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
  const model = {
    version: '0.1.1',
    semantic_model: [
      {
        name: 'm',
        datasets: ['ventas', 'clientes', 'tiendas'].map((name) => ({
          name,
          source: `db.public.${name}`,
          primary_key: ['id'],
          fields: ['id', 'cliente_id', 'total'].map(fieldDef),
        })),
        relationships: [{ name: 'ventas_cliente', from: 'ventas', to: 'clientes', from_columns: ['cliente_id'], to_columns: ['id'] }],
        metrics: [{ name: 'Total', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(ventas.total)' }] } }],
      },
    ],
  };

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    const datasourceUrl = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logLines.push(args.map(String).join(' ')));
    }
    for (let i = 0; i < 4; i++) {
      const neo = graphService();
      await neo.onModuleInit();
      clients.push({ prisma: new PrismaClient({ datasourceUrl }), neo });
    }
    db = new PrismaClient({ datasourceUrl });
    rawNeo = graphService();
    await rawNeo.onModuleInit();
    ontologyColumns = (
      await db.$queryRaw<{ table_name: string; column_name: string }[]>`
        SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name LIKE '%ontology_id'`
    ).map((c) => ({ table: c.table_name, column: c.column_name }));
    await db.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    connectionId = (await db.dataConnection.create({ data: { name: `claim-it-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
    modelId = (
      await db.semanticModel.create({
        data: {
          name: `claim-it-${randomUUID()}`,
          connectionId,
          databaseName: 'db',
          status: 'ready',
          model: model as any,
          sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } },
        },
      })
    ).id;

    const a = proc(0);
    const id = await create(a);
    await a.idle();
    reference = await graphOf(id);
    expect(await read(id)).toMatchObject({ status: 'ready', build: { status: 'completed' } });
    expect(reference).toMatchObject({ Dataset: 3, Field: 9, Metric: 1, OntologyMeta: 1, HAS_FIELD: 9, RELATES_TO: 1 });
    expect(reference.Concept).toBeGreaterThan(0);
  });

  afterEach(async () => {
    jest.spyOn(Date, 'now').mockRestore();
    wakers.splice(0).forEach((wake) => wake());
    for (const p of procs) {
      p.state.asleep = null;
      p.state.down = false;
      await p.idle();
    }
    procs = [];
    // No test sees the builds another one left
    await db.ontologyBuild.updateMany({ where: { ontologyId: { in: ontologyIds }, status: 'running' }, data: { status: 'failed' } });
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (!db) return;
    const projection = new BusinessProjectionService(db as unknown as PrismaService, rawNeo, new NeoVectorService(rawNeo), {} as any);
    const physical = new NeoOntologyService(rawNeo, {} as any, {} as any);
    for (const id of ontologyIds) {
      await physical.fence.remove(id);
      await physical.deleteGraph(id);
      await projection.removeAll(id);
    }
    await db.ontology.deleteMany({ where: { id: { in: ontologyIds } } });
    await db.auditEvent.deleteMany({ where: { OR: [{ targetId: { in: ontologyIds } }, { actorUserId: userId }] } });
    if (modelId) await db.semanticModel.delete({ where: { id: modelId } });
    if (connectionId) await db.dataConnection.delete({ where: { id: connectionId } });
    await db.user.deleteMany({ where: { id: userId } });
    for (const { prisma, neo } of clients) {
      await prisma.$disconnect();
      await neo.onModuleDestroy();
    }
    await rawNeo.onModuleDestroy();
    await db.$disconnect();
  });

  // ─── 1. A live build beside a starting process ──────────────────────────

  it.each(['creation', 'rebuild', 'retry'] as const)('a %s that lives is left alone by a starting process', async (kind) => {
    const a = proc(0);
    const b = proc(1);
    let id: string;
    const point = kind === 'retry' ? 'embed' : 'batch';
    let stop: ReturnType<Proc['stopAt']>;
    if (kind === 'creation') {
      stop = a.stopAt(point);
      id = await create(a);
    } else {
      // A retry needs a `ready` ontology with a failed step
      const first = a.stopAt('seed', { fail: kind === 'retry' });
      id = await create(a);
      await first.reached;
      first.release();
      await a.idle();
      a.state.batches = 0;
      if (kind === 'retry') {
        expect(await read(id)).toMatchObject({ status: 'ready', build: { status: 'partial' } });
        stop = a.stopAt('seed');
        await a.service.retryBuild(id, userId);
      } else {
        stop = a.stopAt(point);
        await a.service.rebuildInBackground(id, userId);
      }
    }
    await stop.reached;
    await pause(20);
    const before = await read(id);

    b.builds.onApplicationBootstrap();
    await b.builds.sweepAbandoned();
    await pause(50);
    await b.builds.onModuleDestroy();

    const during = await read(id);
    expect(during).toMatchObject({ status: before!.status, build: { status: 'running', claimToken: before!.build!.claimToken } });
    expect(stepsOf(during!.build!)).toEqual(stepsOf(before!.build!));
    await expect(b.service.retryBuild(id, userId)).rejects.toMatchObject({ response: { code: 'ONTOLOGY_BUILDING' } });
    stop.release();
    await a.idle();
    await expectReady(id);
    expect((await read(id))!.nodeCount).toBe(14);
  });

  // ─── 2. A process that dies ─────────────────────────────────────────────

  it.each(['creation', 'rebuild'] as const)('a dead %s is ended as interrupted, and a retry elsewhere gives a correct graph', async (kind) => {
    const a = proc(0);
    const b = proc(1);
    let id: string;
    let stop: ReturnType<Proc['stopAt']>;
    if (kind === 'creation') {
      stop = a.stopAt('batch');
      id = await create(a);
    } else {
      id = await create(a);
      await a.idle();
      a.state.batches = 0;
      stop = a.stopAt('batch');
      await a.service.rebuildInBackground(id, userId);
    }
    await stop.reached;
    await goSilent(a, id);

    await b.builds.sweepAbandoned();

    const ended = await read(id);
    expect(ended).toMatchObject({ status: 'failed', errorMessage: CREATION_INTERRUPTED_MESSAGE, build: { status: 'failed', claimToken: null } });
    expect(stepsOf(ended!.build!)[0]).toBe('failed:interrupted');
    await b.service.retryBuild(id, userId);
    await b.idle();
    await expectReady(id);
  });

  it('four processes sweep at once, five times: exactly one ends the build', async () => {
    const a = proc(0);
    const others = [1, 2, 3].map(proc);
    const own = proc(0);
    for (let round = 0; round < 5; round++) {
      a.state.batches = 0;
      const stop = a.stopAt('batch');
      const id = await create(a);
      await stop.reached;
      const wake = await goSilent(a, id);
      logLines.length = 0;

      await Promise.all([...others, own].map((p) => p.builds.sweepAbandoned()));

      expect(logLines.filter((l) => l.startsWith('Ended ') && l.includes(id))).toHaveLength(1);
      expect(logLines.filter((l) => l.startsWith('Could not check'))).toEqual([]);
      expect(await read(id)).toMatchObject({ status: 'failed', build: { status: 'failed' } });
      await wake(stop.release);
    }
  });

  it('a dead retry leaves the ontology ready, and the retry can go on elsewhere', async () => {
    const a = proc(0);
    const b = proc(1);
    const first = a.stopAt('seed', { fail: true });
    const id = await create(a);
    await first.reached;
    first.release();
    await a.idle();
    const stop = a.stopAt('seed');
    await a.service.retryBuild(id, userId);
    await stop.reached;
    await goSilent(a, id);

    await b.builds.sweepAbandoned();

    const ended = await read(id);
    expect(ended).toMatchObject({ status: 'ready', errorMessage: null, build: { status: 'partial', claimToken: null } });
    expect(stepsOf(ended!.build!)[2]).toBe('failed:interrupted');
    await b.service.retryBuild(id, userId);
    await b.idle();
    await expectReady(id);
  });

  // ─── 3. Ontology deleted while A is silent ──────────────────────────────

  it.each(['batch', 'batch proved', 'embed', 'seed', 'projection', 'projection proved', 'end'] as const)(
    'deleted while A is silent, A wakes at %s: nothing is left and A writes nothing',
    async (point) => {
      const a = proc(0);
      const b = proc(1);
      const { id, wake } = await silentAt(a, b, point);
      await b.service.deleteAndWait(id, userId);
      expect(await graphOf(id)).toEqual({});
      const audited = await audits(id);

      await wake();

      expect(await graphOf(id)).toEqual({});
      expect(await rows(id)).toEqual({});
      expect(await read(id)).toBeNull();
      expect(await audits(id)).toEqual(audited);
      expect(a.after).not.toHaveBeenCalled();
    },
  );

  it('deleted while a transaction of A is open: the deletion waits for it, and A commits late but leaves nothing', async () => {
    const a = proc(0);
    const b = proc(1);
    const { id, wake } = await silentAt(a, b, 'sent');
    let deleted = false;
    const deletion = b.service.deleteAndWait(id, userId).then(() => (deleted = true));
    await untilWaitsForFence(id);
    expect(await read(id)).toMatchObject({ status: 'deleting' });
    expect(deleted).toBe(false);

    await wake();
    await deletion;

    // The fence is no exception here: no node at all
    expect(await graphOf(id)).toEqual({});
    expect(await rows(id)).toEqual({});
    expect(await read(id)).toBeNull();
    expect(await audits(id)).toEqual(['ontology.deletion_started', 'ontology.deleted']);
    expect(a.after).not.toHaveBeenCalled();
  });

  it('a transaction of A that stays open stops the deletion, which can go on once it is gone', async () => {
    const a = proc(0);
    const b = proc(1);
    const { id, wake } = await silentAt(a, b, 'sent');
    b.fence.waitMs = 300;
    await expect(b.service.deleteAndWait(id, userId)).rejects.toMatchObject({ response: { details: { errorCode: 'graph_unavailable' } } });
    expect(await read(id)).toMatchObject({ status: 'deleting' });

    await wake();
    await b.service.deleteAndWait(id, userId);

    expect(await graphOf(id)).toEqual({});
    expect(await rows(id)).toEqual({});
  });

  // ─── 4. B rebuilds while A is silent ────────────────────────────────────

  const rebuilds = (['batch', 'batch proved', 'embed', 'seed', 'projection', 'projection proved', 'end'] as const).flatMap((point) =>
    (['while B loads', 'after B ended'] as const).map((when) => [point, when] as const),
  );

  it.each(rebuilds)('B rebuilds, A wakes at %s %s: the graph and the record are those of B', async (point, when) => {
    const a = proc(0);
    const b = proc(1);
    const { id, wake } = await silentAt(a, b, point);
    const stop = when === 'while B loads' ? b.stopAt('batch') : null;
    await b.service.rebuildInBackground(id, userId);
    if (stop) await stop.reached;
    else await b.idle();
    await pause(20);
    const before = await record(id);

    await wake();

    expect(await record(id)).toEqual(before);
    expect(a.after).not.toHaveBeenCalled();
    stop?.release();
    await b.idle();
    await expectReady(id);
  });

  // A's transaction holds the fence, so B cannot load beside it: B waits, and goes on when A lets go.
  // A stops in its first load, so the ontology has no concepts and B seeds them, once.
  const SEEDED_BY_B = ['ontology.business_seeded', 'ontology.rebuilt'];
  const afterwards = ['B stops in its load', 'B goes on to its end'] as const;

  /** B rebuilds and waits for the open transaction of A; A wakes, and B goes on as `then` says. */
  async function rebuildBehind(b: Proc, id: string, wake: () => Promise<void>, then: (typeof afterwards)[number], graph: Record<string, number> = {}) {
    const stop = then === 'B stops in its load' ? b.stopAt('batch') : null;
    await b.service.rebuildInBackground(id, userId);
    await expectWaiting(id, graph);
    const { token } = await record(id);

    await wake();

    if (stop) {
      await stop.reached;
      // A has ended by now, and the build is still B's alone
      expect(await record(id)).toMatchObject({ status: 'creating', token, build: { status: 'running' }, audits: [] });
      stop.release();
    }
    await b.idle();
    return token;
  }

  it.each(afterwards)('a batch of A fails while B waits, and %s: the graph of B stays', async (then) => {
    const a = proc(0);
    const b = proc(1);
    const { id, wake } = await silentAt(a, b, 'sent', { fail: true });
    const token = await rebuildBehind(b, id, wake, then);
    await expectOnlyB(a, id, token, SEEDED_BY_B);
  });

  it.each(afterwards)('a batch of A commits while B waits, and %s: B ends ready with its own graph', async (then) => {
    const a = proc(0);
    const b = proc(1);
    const { id, wake } = await silentAt(a, b, 'sent');
    const token = await rebuildBehind(b, id, wake, then);
    await expectOnlyB(a, id, token, SEEDED_BY_B);
  });

  it('a removal of A that was under way does not take datasets from the finished graph of B', async () => {
    const a = proc(0);
    const b = proc(1);
    const id = await create(a);
    await a.idle();
    a.after.mockClear();
    await db.auditEvent.deleteMany({ where: { targetId: id } });
    const stop = a.stopAt('wipe');
    await a.service.rebuildInBackground(id, userId);
    await stop.reached;
    const wake = await goSilent(a, id);
    await b.builds.sweepAbandoned();
    // Fields and metrics go before the datasets
    const token = await rebuildBehind(b, id, () => wake(stop.release), 'B goes on to its end', await graphNodesOf(id));
    await expectOnlyB(a, id, token, ['ontology.rebuilt']);
  });

  it('A never lets go: B gives up at its limit, nothing is ready, and a retry after A is gone ends ready', async () => {
    const a = proc(0);
    const b = proc(1);
    const { id, wake } = await silentAt(a, b, 'sent');
    b.fence.waitMs = 1000;
    const from = Date.now();
    await b.service.rebuildInBackground(id, userId);
    await expectWaiting(id, {});
    await b.idle();

    expect(Date.now() - from).toBeGreaterThanOrEqual(1000);
    const ended = await read(id);
    expect(ended).toMatchObject({ status: 'failed', build: { status: 'failed' } });
    expect(ended!.errorMessage).toContain('still open');
    expect(stepsOf(ended!.build!)[0]).toBe('failed:timeout');
    expect(await graphNodesOf(id)).toEqual({});
    expect(b.after).not.toHaveBeenCalled();

    // A's batch commits now: it is no graph anybody reads
    await wake();
    expect(await read(id)).toMatchObject({ status: 'failed', build: { status: 'failed', claimToken: ended!.build!.claimToken } });
    expect(a.after).not.toHaveBeenCalled();

    await b.service.retryBuild(id, userId);
    await b.idle();
    await expectReady(id);
  });

  // ─── 5. PostgreSQL out of reach ─────────────────────────────────────────

  /** A creation on A whose PostgreSQL goes away mid-graph for `ms` of its clock, and comes back after the graph. */
  async function outage(a: Proc, ms: number) {
    const graph = a.stopAt('batch');
    const id = await create(a);
    await graph.reached;
    await pause(20);
    const now = Date.now.bind(Date);
    a.state.down = true;
    jest.spyOn(Date, 'now').mockImplementation(() => now() + ms);
    return { id, graph };
  }

  it('less than two minutes without PostgreSQL: the build goes on and ends ready', async () => {
    const a = proc(0);
    const b = proc(1);
    const { id, graph } = await outage(a, CLAIM_STALE_MS - 20_000);
    const embed = a.stopAt('embed');
    await b.builds.sweepAbandoned();
    expect(await read(id)).toMatchObject({ status: 'creating', build: { status: 'running' } });
    graph.release();
    // The whole graph was written while every proof of the claim failed
    await embed.reached;
    a.state.down = false;
    embed.release();
    await a.idle();
    await expectReady(id);
  });

  it('two minutes without PostgreSQL: the build stops, another process ends it and can retry', async () => {
    const a = proc(0);
    const b = proc(1);
    const { id, graph } = await outage(a, CLAIM_STALE_MS);
    graph.release();
    await a.idle();
    a.state.down = false;
    // Nothing after the first batch was written
    expect((await graphOf(id)).Field).toBeUndefined();
    await b.builds.sweepAbandoned();
    expect(await read(id)).toMatchObject({ status: 'failed', errorMessage: CREATION_INTERRUPTED_MESSAGE });
    await b.service.retryBuild(id, userId);
    await b.idle();
    await expectReady(id);
  });

  // ─── 6. Shutdown ────────────────────────────────────────────────────────

  it.each(['batch', 'embed', 'end'] as const)('released at shutdown at %s: the next process ends the build at once', async (point) => {
    const a = proc(0);
    const b = proc(1);
    const stop = a.stopAt(point);
    const id = await create(a);
    await stop.reached;
    await pause(20);

    await a.builds.onModuleDestroy();
    await b.builds.sweepAbandoned();

    expect(await read(id)).toMatchObject({ status: 'failed', errorMessage: CREATION_INTERRUPTED_MESSAGE });
    const before = await record(id);
    stop.release();
    await a.idle();
    expect(await record(id)).toEqual(before);
    expect(a.after).not.toHaveBeenCalled();
  });
});
