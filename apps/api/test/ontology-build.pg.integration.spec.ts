/**
 * Who may build an ontology, against a real PostgreSQL (OB.6, #696): the lock
 * that decides between simultaneous rebuilds, retries and deletions, also of
 * two API processes, a restart during a retry, and a creation that failed in
 * step 1 and gets its concepts from the retry.
 *
 * Opt-in: runs only when BUSINESS_IT_DATABASE names a database with all
 * migrations applied, on the server given by POSTGRES_HOST / POSTGRES_PORT /
 * POSTGRES_USER / POSTGRES_PASSWORD. It deletes what it creates. Neo4j is a stub.
 *   BUSINESS_IT_DATABASE=appdb POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js ontology-build.pg
 */
import { AccessService } from '../src/access/access.service';
import { randomUUID } from 'crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { buildOsiModel } from '../src/benchmarks/packs/knecta-fixture/osi-model';
import { DataAgentService } from '../src/data-agent/data-agent.service';
import { CREATION_INTERRUPTED_MESSAGE, initialSteps, type BuildStep } from '../src/ontologies/build/build-steps';
import { OntologyBuildService } from '../src/ontologies/build/ontology-build.service';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import type { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { BusinessSeedService } from '../src/ontologies/business/business-seed.service';
import { OntologiesService } from '../src/ontologies/ontologies.service';
import { OntologyDeletionService } from '../src/ontologies/deletion/ontology-deletion.service';
import { OntologyDeletionStore } from '../src/ontologies/deletion/ontology-deletion.store';
import { CLAIM_STALE_MS } from '../src/ontologies/worker-claim';
import type { PrismaService } from '../src/prisma/prisma.service';
import { fakeGraphFence } from './helpers/graph-fence';
import { openAccess } from './helpers/open-access';
import { fixedModelChoice } from './helpers/model-choice';

const database = process.env.BUSINESS_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const EMBEDDED = { total: 1, stored: 1, failed: 0, noProvider: false, errorCode: null };

/** One API process: its own connections and its own services. The builds stop at `gate`. */
function apiProcess(url: string) {
  const prisma = new PrismaClient({ datasourceUrl: url });
  const db = prisma as unknown as PrismaService;
  const state = { gate: Promise.resolve(), reached: Promise.resolve(), arrive: () => {} };
  /** A build stands here, with every write before it done, until it is released. */
  const atGate = async () => {
    state.arrive();
    await state.gate;
  };
  const neo = {
    fence: fakeGraphFence(),
    deleteGraph: jest.fn(async () => undefined),
    countNodes: jest.fn(async () => 0),
    loadGraph: jest.fn(async () => {
      await atGate();
      return { nodeCount: 3, relationshipCount: 1 };
    }),
    embedGraph: jest.fn(async () => {
      await atGate();
      return EMBEDDED;
    }),
  };
  const projection = {
    refresh: jest.fn(async (_id: string, _names?: unknown, hooks?: { onProjected?: () => void }) => {
      await atGate();
      hooks?.onProjected?.();
      return { embedding: EMBEDDED };
    }),
    removeAll: jest.fn(async () => undefined),
    countNodes: jest.fn(async () => 0),
    whenIdle: jest.fn(async () => undefined),
  } as unknown as BusinessProjectionService;
  const reader = new BusinessOntologyReadService(db);
  const writer = new BusinessOntologyService(db, reader, projection);
  const seeder = new BusinessSeedService(db, writer, reader, projection);
  const builds = new OntologyBuildService(db);
  const joinPaths = { invalidate: jest.fn() } as any;
  const deletions = new OntologyDeletionService(db, new OntologyDeletionStore(db, builds), neo as any, projection, joinPaths);
  const service = new OntologiesService(
    db, neo as any, joinPaths, undefined, undefined, undefined, seeder, projection, undefined, builds, deletions,
  );
  Object.assign(service, { access: openAccess(db) });
  const idle = async () => {
    while ((service as any).runningBuilds.size > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  /** Holds the builds of this process until the returned function is called. */
  const hold = () => {
    let release!: () => void;
    state.gate = new Promise<void>((resolve) => (release = resolve));
    state.reached = new Promise<void>((resolve) => (state.arrive = resolve));
    return release;
  };
  /** Resolves when a build has arrived at the gate of the last `hold`. */
  const held = () => state.reached;
  return { prisma, neo, builds, service, idle, hold, held };
}

describeIfDb('Ontology builds on PostgreSQL (integration)', () => {
  let one: ReturnType<typeof apiProcess>;
  let two: ReturnType<typeof apiProcess>;
  let userId: string;
  let connectionId: string;
  let semanticModelId: string;

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || '');
    const url = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    one = apiProcess(url);
    two = apiProcess(url);
    [userId, connectionId, semanticModelId] = [randomUUID(), randomUUID(), randomUUID()];
    await one.prisma.user.create({ data: { id: userId, email: `ob6-it-${userId}@example.test` } as any });
    await one.prisma.dataConnection.create({ data: { id: connectionId, name: 'ob6-it', dbType: 'postgresql', host: 'localhost', port: 5432 } as any });
    await one.prisma.semanticModel.create({
      data: { id: semanticModelId, name: 'ob6-it', connectionId, databaseName: 'db', status: 'ready', model: buildOsiModel() as any },
    });
  });

  afterAll(async () => {
    if (!one) return;
    // The foreign keys are ON DELETE RESTRICT: ontologies, then the model, then the connection
    await one.prisma.ontology.deleteMany({ where: { semanticModel: { connectionId } } }).catch(() => undefined);
    await one.prisma.semanticModel.deleteMany({ where: { connectionId } }).catch(() => undefined);
    await one.prisma.dataConnection.delete({ where: { id: connectionId } }).catch(() => undefined);
    await one.prisma.auditEvent.deleteMany({ where: { actorUserId: userId } }).catch(() => undefined);
    await one.prisma.user.delete({ where: { id: userId } }).catch(() => undefined);
    await one.prisma.$disconnect();
    await two.prisma.$disconnect();
  });

  const steps = (...states: BuildStep['state'][]): BuildStep[] =>
    initialSteps().map((s, i) => ({ ...s, state: states[i], errorCode: states[i] === 'failed' ? 'graph_unavailable' : null }));
  const GRAPH_FAILED = steps('done', 'done', 'done', 'failed', 'waiting');

  async function ontology(status: 'ready' | 'failed', build?: { status: any; steps: BuildStep[] }): Promise<string> {
    const { id } = await one.prisma.ontology.create({
      data: {
        name: 'ob6-it',
        semanticModelId,
        status,
        ...(build ? { build: { create: { kind: 'create', startedAt: new Date(), ...build, steps: build.steps as unknown as Prisma.InputJsonValue } } } : {}),
      },
    });
    return id;
  }
  /**
   * The process that builds it, held in the middle of a step, has given no sign of life for too long.
   * Only once it stands at the gate: before that it still writes, and a fresh heartbeat would undo this.
   */
  const goSilent = async (ontologyId: string) => {
    await one.held();
    await one.prisma.ontologyBuild.update({ where: { ontologyId }, data: { heartbeatAt: new Date(Date.now() - CLAIM_STALE_MS - 1000) } });
  };
  const read = (id: string) => one.prisma.ontology.findUnique({ where: { id }, include: { build: true } });
  const audits = (id: string) => one.prisma.auditEvent.findMany({ where: { targetId: id }, orderBy: { createdAt: 'asc' } });
  const outcome = (results: PromiseSettledResult<any>[]) =>
    results.map((r) => (r.status === 'fulfilled' ? 'ok' : (r.reason.response?.code ?? r.reason.message))).sort();

  type Process = ReturnType<typeof apiProcess>;
  const retry = (p: Process, id: string) => p.service.retryBuild(id, userId);
  const rebuild = (p: Process, id: string) => p.service.rebuildInBackground(id, userId);
  const remove = (p: Process, id: string) => p.service.deleteAndWait(id, userId);

  it.each([
    ['retry against retry', retry, retry],
    ['retry against rebuild', retry, rebuild],
    ['rebuild against rebuild', rebuild, rebuild],
  ] as const)('%s, ten times from two processes: exactly one starts', async (_name, first, second) => {
    for (let round = 0; round < 10; round++) {
      const id = await ontology('ready', { status: 'partial', steps: GRAPH_FAILED });
      const release = [one.hold(), two.hold()];
      const results = await Promise.allSettled([first(one, id), second(two, id), first(two, id), second(one, id)]);
      expect(outcome(results)).toEqual(['ONTOLOGY_BUILDING', 'ONTOLOGY_BUILDING', 'ONTOLOGY_BUILDING', 'ok']);
      await expect(remove(one, id)).rejects.toMatchObject({ status: 409, response: { code: 'ONTOLOGY_BUILDING' } });
      release.forEach((go) => go());
      await Promise.all([one.idle(), two.idle()]);
      expect(await read(id)).toMatchObject({ status: 'ready', build: { status: 'completed' } });
      const builds = (await audits(id)).filter((a) => a.action !== 'ontology.business_seeded');
      expect(builds).toHaveLength(1);
    }
  });

  it('delete against retry: either the ontology is gone, or the retry runs and it stays', async () => {
    for (let round = 0; round < 10; round++) {
      const id = await ontology('ready', { status: 'partial', steps: GRAPH_FAILED });
      const [deleted, retried] = await Promise.allSettled([remove(one, id), retry(two, id)]);
      await two.idle();
      expect([deleted.status, retried.status].sort()).toEqual(['fulfilled', 'rejected']);
      if (deleted.status === 'fulfilled') expect(await read(id)).toBeNull();
      else expect(await read(id)).toMatchObject({ status: 'ready', build: { status: 'completed' } });
    }
  });

  it('a chat can be started while a retry runs, and not while a rebuild does', async () => {
    const id = await ontology('ready', { status: 'partial', steps: GRAPH_FAILED });
    const chats = new DataAgentService(one.prisma as any, {} as any, new AccessService(one.prisma as any), fixedModelChoice());
    const release = one.hold();
    await retry(one, id);
    await expect(chats.createChat({ name: 'Ventas', ontologyId: id } as any, { id: userId, roles: ['admin'] })).resolves.toMatchObject({ ontologyId: id });
    release();
    await one.idle();
    const releaseRebuild = one.hold();
    await rebuild(one, id);
    await expect(chats.createChat({ name: 'Ventas', ontologyId: id } as any, { id: userId, roles: ['admin'] })).rejects.toMatchObject({ status: 409 });
    releaseRebuild();
    await one.idle();
  });

  it('a restart during a retry ends the build and keeps the ontology ready; the retry can go on', async () => {
    const id = await ontology('ready', { status: 'partial', steps: GRAPH_FAILED });
    const release = one.hold();
    await retry(one, id);
    expect(await read(id)).toMatchObject({ status: 'ready', build: { status: 'running' } });

    // Process `two` starts beside a build that lives, then beside what a dead process left behind.
    await two.builds.sweepAbandoned();
    expect(await read(id)).toMatchObject({ status: 'ready', build: { status: 'running' } });
    await goSilent(id);
    await two.builds.sweepAbandoned();
    const swept = await read(id);
    expect(swept).toMatchObject({ status: 'ready', build: { status: 'partial', finishedAt: expect.any(Date) } });
    expect((swept!.build!.steps as unknown as BuildStep[])[3]).toMatchObject({ key: 'project_concepts', state: 'failed', errorCode: 'interrupted' });

    await expect(retry(two, id)).resolves.toMatchObject({ status: 'ready', build: { kind: 'retry', status: 'running' } });
    await two.idle();
    release();
    await one.idle();
    expect(await read(id)).toMatchObject({ status: 'ready', build: { status: 'completed' } });
  });

  it('a restart during a full retry leaves a failed ontology that can be retried', async () => {
    const id = await ontology('failed');
    const release = one.hold();
    await retry(one, id);
    await goSilent(id);
    await two.builds.sweepAbandoned();
    expect(await read(id)).toMatchObject({ status: 'failed', errorMessage: CREATION_INTERRUPTED_MESSAGE, build: { status: 'failed' } });
    await retry(two, id);
    await two.idle();
    release();
    await one.idle();
    expect(await read(id)).toMatchObject({ status: 'ready', build: { status: 'completed' } });
  });

  it('a creation that failed in step 1, then a retry: ready with the concepts of a creation', async () => {
    one.neo.loadGraph.mockRejectedValueOnce(new Error('down'));
    const created = (await one.service.create({ name: 'ob6-it', semanticModelId } as any, { id: userId, roles: [] })) as any;
    expect(created).toMatchObject({ status: 'failed', build: { status: 'failed' } });
    expect(await one.prisma.ontologyConcept.count({ where: { ontologyId: created.id } })).toBe(0);

    await expect(retry(one, created.id)).resolves.toMatchObject({ status: 'creating', build: { kind: 'retry', percent: 0 } });
    await one.idle();

    const healthy = (await one.service.create({ name: 'ob6-it', semanticModelId } as any, { id: userId, roles: [] })) as any;
    const names = async (ontologyId: string) =>
      (await one.prisma.ontologyConcept.findMany({ where: { ontologyId }, orderBy: { name: 'asc' } })).map((c) => c.name);
    const concepts = await names(created.id);
    expect(concepts.length).toBeGreaterThan(0);
    expect(concepts).toEqual(await names(healthy.id));
    const after = await read(created.id);
    expect(after).toMatchObject({
      status: 'ready',
      nodeCount: 3,
      errorMessage: null,
      build: { kind: 'retry', status: 'completed', report: { concepts: { checked: concepts.length, gaps: [] } } },
    });
    expect((await audits(created.id)).at(-1)).toMatchObject({
      action: 'ontology.build_retried',
      meta: { step: 'load_graph', outcome: 'completed' },
    });
  });

  it('a rebuild of an ontology whose failed creation has no build row seeds the concepts too, and the next one changes none', async () => {
    const id = await ontology('failed');
    await rebuild(one, id);
    await one.idle();
    const rows = () =>
      one.prisma.ontologyConcept.findMany({ where: { ontologyId: id }, orderBy: { name: 'asc' }, include: { mapping: true, relationships: true } });
    const before = await rows();
    expect(before.length).toBeGreaterThan(0);
    await rebuild(one, id);
    await one.idle();
    expect(await rows()).toEqual(before);
  });
});
