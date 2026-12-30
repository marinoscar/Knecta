/**
 * #747 and #748 on a real PostgreSQL and Neo4j: the background deletion of an
 * ontology, tried from the acceptance criteria. A "process" here is its own set
 * of services on its own PrismaClient and Neo4j driver; a dead process is one
 * whose next statement never returns, with its heartbeat then aged.
 *
 * Opt-in: runs only when ONTOLOGY_DELETION_IT_DATABASE names a database with all
 * migrations applied, used by nothing else while this spec runs (a resume looks
 * at every deletion in it) (POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD; Neo4j: NEO4J_HOST, NEO4J_PORT, NEO4J_USER, NEO4J_PASSWORD).
 * It deletes what it creates.
 *   ONTOLOGY_DELETION_IT_DATABASE=appdb POSTGRES_PASSWORD=postgres NEO4J_PASSWORD=neo4j \
 *     npx jest --config ./test/jest.config.js 'ontology-deletion\.pg'
 */
import { AccessService } from '../src/access/access.service';
import { randomUUID } from 'crypto';
import { HttpException, Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import neo4j from 'neo4j-driver';
import { DataAgentAgentService } from '../src/data-agent/agent/agent.service';
import { buildDataAgentGraph } from '../src/data-agent/agent/graph';
import { ChatDeletedError } from '../src/data-agent/chat-deleted';
import { DataAgentService } from '../src/data-agent/data-agent.service';
import { NeoGraphService } from '../src/neo-graph/neo-graph.service';
import { NeoVectorService } from '../src/neo-graph/neo-vector.service';
import { OntologyBuildService } from '../src/ontologies/build/ontology-build.service';
import { BusinessOntologyReadService } from '../src/ontologies/business/business-ontology-read.service';
import { BusinessOntologyService } from '../src/ontologies/business/business-ontology.service';
import { BusinessProjectionService } from '../src/ontologies/business/business-projection.service';
import { deletionPercent, type DeletionStep, type DeletionStepKey } from '../src/ontologies/deletion/deletion-steps';
import { OntologyDeletionService } from '../src/ontologies/deletion/ontology-deletion.service';
import { OntologyDeletionStore } from '../src/ontologies/deletion/ontology-deletion.store';
import { JoinPathResolverService } from '../src/ontologies/join-paths/join-path-resolver.service';
import { NeoOntologyService } from '../src/ontologies/neo-ontology.service';
import { OntologiesService } from '../src/ontologies/ontologies.service';
import { ValueIndexService } from '../src/ontologies/value-index/value-index.service';
import { VerifiedQueriesService } from '../src/ontologies/verified-queries/verified-queries.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { seedChangeHistory } from './helpers/change-history-rows';
import { testAnswerModel } from './helpers/answer-model';
import { fixedModelChoice } from './helpers/model-choice';

jest.mock('../src/data-agent/agent/graph', () => ({ buildDataAgentGraph: jest.fn() }));

const database = process.env.ONTOLOGY_DELETION_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

const SECRET = 'ZZSECRETO';
const STEPS: DeletionStepKey[] = ['take_out_of_use', 'delete_graph', 'delete_glossary', 'delete_chats', 'delete_rest'];

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const never = <T>() => new Promise<T>(() => undefined);
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}
const graphDown = () => new neo4j.Neo4jError(`${SECRET} graph`, 'ServiceUnavailable' as never, '', '');
const codeOf = (error: unknown) => (error as HttpException)?.getResponse?.() && ((error as HttpException).getResponse() as { code?: string }).code;

function graphService(): NeoGraphService {
  const env: Record<string, unknown> = {
    'neo4j.host': process.env.NEO4J_HOST || '127.0.0.1',
    'neo4j.port': parseInt(process.env.NEO4J_PORT || '7687', 10),
    'neo4j.user': process.env.NEO4J_USER || 'neo4j',
    'neo4j.password': process.env.NEO4J_PASSWORD || 'neo4j',
  };
  return new NeoGraphService({ get: (key: string) => env[key] } as unknown as ConfigService);
}

const noEmbeddings = {
  getProvider: () => {
    throw new Error('no embedding provider in this test');
  },
};

describeIfDb('Ontology deletion (PostgreSQL and Neo4j integration, #747, #748)', () => {
  jest.setTimeout(60_000);

  const clients: { prisma: PrismaClient; neo: NeoGraphService }[] = [];
  const users = [randomUUID(), randomUUID(), randomUUID()];
  const [ana, luis, marta] = users;
  const ontologyIds: string[] = [];
  let db: PrismaClient;
  let rawNeo: NeoGraphService;
  let connectionId: string;
  let modelId: string;
  let benchmarkId: string;
  let ontologyColumns: { table: string; column: string }[];
  const logLines: string[] = [];

  // ─── A process ──────────────────────────────────────────────────────────

  /** The services of one API process on client `n`, with seams to fail or freeze its Neo4j and its claim. */
  function proc(n = 0) {
    const { prisma: client, neo } = clients[n];
    const prisma = client as unknown as PrismaService;
    const fail = { reads: 0, writes: 0, writeCalls: 0 };
    const hooks: { beforeCommit?: (cypher: string) => Promise<void> } = {};
    const graph = {
      readTransaction: (work: any) => (fail.reads > 0 ? (fail.reads--, Promise.reject(graphDown())) : neo.readTransaction(work)),
      writeTransaction: (work: any) => {
        fail.writeCalls++;
        if (fail.writes > 0) {
          fail.writes--;
          return Promise.reject(graphDown());
        }
        return neo.writeTransaction(async (tx: any) => {
          const seen: string[] = [];
          const result = await work({ run: (cypher: string, params: unknown) => (seen.push(cypher), tx.run(cypher, params)) });
          await hooks.beforeCommit?.(seen.join('\n'));
          return result;
        });
      },
    } as unknown as NeoGraphService;
    const physical = new NeoOntologyService(graph, noEmbeddings as any, {} as any);
    const projection = new BusinessProjectionService(prisma, graph, new NeoVectorService(graph), noEmbeddings as any);
    const joinPaths = new JoinPathResolverService(graph, prisma);
    const builds = new OntologyBuildService(prisma);
    const store = new OntologyDeletionStore(prisma, builds);
    const valueIndex = new ValueIndexService(prisma, {
      getColumnStats: async () => ({ data: { distinctCount: 2 } }),
      getDistinctColumnValues: async () => (await pause(5), [`${SECRET} uno`, `${SECRET} dos`]),
    } as any);
    const deletions = new OntologyDeletionService(prisma, store, physical, projection, joinPaths, undefined, valueIndex);
    deletions.wait = async () => undefined;
    const ontologies = new OntologiesService(
      prisma,
      physical,
      joinPaths,
      undefined,
      undefined,
      undefined,
      undefined,
      projection,
      undefined,
      builds,
      deletions,
    );
    return { prisma, client, fail, hooks, physical, projection, builds, store, deletions, ontologies, valueIndex };
  }
  type Proc = ReturnType<typeof proc>;

  /** Waits until the process runs no deletion. */
  const idle = async (p: Proc) => {
    const active = (p.deletions as any).active as Map<string, unknown>;
    for (let i = 0; active.size > 0; i++) {
      if (i > 4000) throw new Error('the deletion did not end');
      await pause(5);
    }
  };

  /** Stops the process for good at its first proof of the claim after something of `key` was deleted. */
  function cutAt(p: Proc, key: DeletionStepKey): Promise<void> {
    const reached = gate();
    if (key === 'take_out_of_use') {
      p.projection.whenIdle = () => (reached.open(), never());
      return reached.opened;
    }
    const hold = p.store.hold.bind(p.store);
    let dead = false;
    p.store.hold = async (claim, steps) => {
      const step = claim.steps.find((s) => s.key === key)!;
      if (!dead && step.state === 'running' && step.done > 0) {
        dead = true;
        reached.open();
      }
      return dead ? never<boolean>() : hold(claim, steps);
    };
    return reached.opened;
  }

  const age = (ontologyId: string, ms = 3 * 60_000) =>
    db.ontologyDeletion.update({ where: { ontologyId }, data: { heartbeatAt: new Date(Date.now() - ms) } });

  const view = async (p: Proc, id: string) => ((await p.ontologies.getById(id)) as any).deletion;

  // ─── Data ───────────────────────────────────────────────────────────────

  const fieldDef = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
  const modelDoc = (datasets: number, fields: number) => ({
    semantic_model: [
      {
        name: 'm',
        datasets: Array.from({ length: datasets }, (_, d) => ({
          name: `t${d}`,
          source: `db.public.t${d}`,
          primary_key: ['f0'],
          fields: Array.from({ length: fields }, (_, f) => fieldDef(`f${f}`)),
        })),
        relationships: [],
        metrics: [{ name: 'Total', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'COUNT(t0.f0)' }] } }],
      },
    ],
  });

  interface Size {
    datasets?: number;
    fields?: number;
    chats?: number;
    bigChat?: number;
    concepts?: number;
    mapping?: boolean;
  }

  /** An ontology with something in every table that hangs from one, and both graphs. */
  async function seed({ datasets = 2, fields = 2, chats = 14, bigChat = 3, concepts = 3, mapping = true }: Size = {}) {
    const id = randomUUID();
    ontologyIds.push(id);
    await db.ontology.create({ data: { id, name: `del-it-${id}`, semanticModelId: modelId, status: 'ready' } });
    await new NeoOntologyService(rawNeo, noEmbeddings as any, {} as any).loadGraph(id, modelDoc(datasets, fields) as any, { sources: [] });

    const chatIds = Array.from({ length: chats }, () => randomUUID());
    await db.dataChat.createMany({
      data: chatIds.map((chatId, i) => ({
        id: chatId,
        ontologyId: id,
        ownerId: users[i % 3],
        name: `${SECRET} titulo ${i}`,
        ...(i === 1 ? { benchmarkId } : {}),
      })),
    });
    const messages = chatIds.flatMap((chatId, i) =>
      Array.from({ length: i === 0 ? bigChat : 2 }, (_, m) => ({
        id: randomUUID(),
        chatId,
        role: m % 2 ? 'assistant' : 'user',
        content: `${SECRET} pregunta ${m}`,
      })),
    );
    await db.dataChatMessage.createMany({ data: messages });
    const answers = messages.filter((m) => m.role === 'assistant');
    await db.llmTrace.createMany({
      data: answers.map((m, i) => ({
        messageId: m.id,
        phase: 'planner',
        callIndex: i,
        purpose: 'plan',
        provider: 'openai',
        model: 'm',
        promptMessages: [`${SECRET} prompt`],
        responseContent: `${SECRET} respuesta`,
        startedAt: new Date(),
        completedAt: new Date(),
        durationMs: 1,
      })) as any,
    });
    const answer = answers[0];
    await db.dataChatShare.create({ data: { chatId: chatIds[0], createdById: ana, shareToken: randomUUID() } });
    await db.dataAgentAnswerFeedback.create({
      data: { messageId: answer.id, chatId: answer.chatId, ontologyId: id, userId: luis, rating: 'up', comment: `${SECRET} nota` },
    });
    await db.dataAgentAnswerReview.create({
      data: { messageId: answer.id, chatId: answer.chatId, ontologyId: id, rootCause: Object.values((await reviewCauses()))[0] as any },
    });
    await db.dataAgentPreference.create({ data: { userId: marta, ontologyId: id, key: 'k', value: `${SECRET} pref` } });

    // At the version of its last recorded write (51 versions below), as every layer with history
    await db.ontologyBusinessModel.create({ data: { ontologyId: id, name: 'glosario', specVersion: '0.3.0.dev0', version: 51 } as any });
    for (let i = 0; i < concepts; i++) {
      const concept = await db.ontologyConcept.create({
        data: { ontologyId: id, name: `Concepto${i}`, type: 'entity', description: `${SECRET} descripcion`, position: i },
      });
      if (i > 0) {
        await db.ontologyConceptRelationship.create({
          data: { ontologyId: id, conceptId: concept.id, name: 'tiene', verbalizes: [`{Concepto${i}} tiene {Concepto0}`], roles: [{ concept: 'Concepto0' }] },
        });
      }
      // Not a valid document for a business write, so a test that writes one asks for none
      if (i === 0 && mapping) await db.ontologyConceptMapping.create({ data: { ontologyId: id, conceptId: concept.id } });
    }
    await new BusinessProjectionService(db as unknown as PrismaService, rawNeo, new NeoVectorService(rawNeo), noEmbeddings as any).refresh(id);

    await db.dataAgentVerifiedQuery.createMany({
      data: [0, 1, 2].map(() => ({ ontologyId: id, question: `${SECRET} pregunta`, sql: `SELECT '${SECRET}'` })),
    });
    const usage = await db.dataAgentAnswerUsage.create({
      data: {
        ontologyId: id,
        messageId: answer.id,
        chatId: answer.chatId,
        userId: luis,
        answeredAt: new Date(),
        mode: 'standard',
        outcome: 'answer',
        statementCount: 1,
        patternStatus: 'complete',
        deriveVersion: 1,
      },
    });
    await db.dataAgentAnswerUsageElement.create({
      data: { usageId: usage.id, ontologyId: id, answeredAt: usage.answeredAt, kind: 'dataset', name: 't0' },
    });
    await db.dataAgentQuerySuggestionDismissal.create({ data: { ontologyId: id, patternKey: 'a'.repeat(64), dismissedById: ana } });
    await db.ontologyFieldValue.create({ data: { ontologyId: id, datasetName: 't0', fieldName: 'f0', value: SECRET, valueNormalized: 'z' } });
    await db.ontologyFieldValueStat.create({ data: { ontologyId: id, datasetName: 't0', fieldName: 'f0', indexed: true } });
    const run = await db.ontologyDoctorRun.create({ data: { ontologyId: id, tier: 'quick', trigger: 'manual', status: 'completed' } as any });
    await db.ontologyDoctorFinding.create({
      data: {
        ontologyId: id,
        runId: run.id,
        fingerprint: 'f'.repeat(64),
        code: 'X',
        severity: 'info',
        layer: 'graph',
        subject: {},
        affects: {},
        evidence: {},
        treatment: {},
        firstSeenAt: new Date(),
      },
    });
    await db.ontologyDoctorAcknowledgement.create({
      data: { ontologyId: id, fingerprint: 'f'.repeat(64), snoozedUntil: new Date(Date.now() + 1e8), acknowledgedByUserId: ana },
    });
    await db.ontologyDoctorSchedule.create({ data: { ontologyId: id } as any });
    await db.ontologyBuild.create({ data: { ontologyId: id, kind: 'create', status: 'completed', steps: [], startedAt: new Date() } as any });
    // Two batches of items and of full copies (#1163)
    const versionIds = await seedChangeHistory(db, { ontologyId: id }, { versions: 51, items: 1001, text: SECRET });
    return { id, chatIds, messageIds: messages.map((m) => m.id), versionIds };
  }

  const reviewCauses = async () => (await import('@prisma/client')).$Enums.AnswerReviewCause;

  async function nodes(id: string): Promise<number> {
    return rawNeo.readTransaction(async (tx) => {
      const result = await tx.run('MATCH (n {ontologyId: $id}) RETURN count(n) AS c', { id });
      return (result.records[0].get('c') as any).toNumber();
    });
  }

  /** Rows of every table that has a column naming an ontology, discovered from the database. */
  async function rows(id: string): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const { table, column } of ontologyColumns) {
      const [{ c }] = await db.$queryRawUnsafe<{ c: bigint }[]>(`SELECT count(*) AS c FROM "${table}" WHERE "${column}" = $1::uuid`, id);
      if (c > 0n) out[`${table}.${column}`] = Number(c);
    }
    return out;
  }

  async function expectNothingLeft(seeded: { id: string; chatIds: string[]; messageIds: string[]; versionIds: string[] }) {
    expect(await db.ontology.count({ where: { id: seeded.id } })).toBe(0);
    expect(await rows(seeded.id)).toEqual({});
    expect(await db.dataChatMessage.count({ where: { id: { in: seeded.messageIds } } })).toBe(0);
    expect(await db.llmTrace.count({ where: { messageId: { in: seeded.messageIds } } })).toBe(0);
    expect(await db.dataChatShare.count({ where: { chatId: { in: seeded.chatIds } } })).toBe(0);
    expect(await db.changeItem.count({ where: { versionId: { in: seeded.versionIds } } })).toBe(0);
    expect(await db.changeSnapshot.count({ where: { versionId: { in: seeded.versionIds } } })).toBe(0);
    expect(await nodes(seeded.id)).toBe(0);
  }

  const auditOf = async (id: string) =>
    db.auditEvent.findMany({ where: { targetId: id, action: { startsWith: 'ontology.delet' } }, orderBy: { createdAt: 'asc' } });

  // ─── Lifecycle ──────────────────────────────────────────────────────────

  beforeAll(async () => {
    const user = encodeURIComponent(process.env.POSTGRES_USER || 'postgres');
    const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'postgres');
    const datasourceUrl = `postgresql://${user}:${password}@${process.env.POSTGRES_HOST || '127.0.0.1'}:${process.env.POSTGRES_PORT || '5432'}/${database}`;
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logLines.push(args.map(String).join(' ')));
    }
    for (let i = 0; i < 2; i++) {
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

    for (const [id, name] of [[ana, 'Ana Rojas'], [luis, 'Luis Mora'], [marta, 'Marta Solano']]) {
      await db.user.create({ data: { id, email: `${id}@example.test`, displayName: name } });
    }
    connectionId = (await db.dataConnection.create({ data: { name: `del-it-${randomUUID()}`, dbType: 'postgresql', host: 'none', port: 1 } })).id;
    modelId = (
      await db.semanticModel.create({
        data: {
          name: `del-it-${randomUUID()}`,
          connectionId,
          databaseName: 'db',
          status: 'ready',
          model: modelDoc(2, 2) as any,
          sources: { create: { key: 'main', connectionId, databaseName: 'db', position: 0 } },
        },
      })
    ).id;
    benchmarkId = (await db.benchmark.create({ data: { name: `del-it-${randomUUID()}`, suiteKey: 'it', suiteVersion: '1', config: {}, userId: ana } as any })).id;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (!db) return;
    const projection = new BusinessProjectionService(db as unknown as PrismaService, rawNeo, new NeoVectorService(rawNeo), noEmbeddings as any);
    const physical = new NeoOntologyService(rawNeo, noEmbeddings as any, {} as any);
    for (const id of ontologyIds) {
      await physical.fence.remove(id);
      await physical.deleteGraph(id);
      await projection.removeAll(id);
    }
    await db.ontology.deleteMany({ where: { id: { in: ontologyIds } } });
    await db.auditEvent.deleteMany({ where: { OR: [{ targetId: { in: ontologyIds } }, { actorUserId: { in: users } }] } });
    if (benchmarkId) await db.benchmark.delete({ where: { id: benchmarkId } });
    if (modelId) await db.semanticModel.delete({ where: { id: modelId } });
    if (connectionId) await db.dataConnection.delete({ where: { id: connectionId } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    for (const { prisma, neo } of clients) {
      await prisma.$disconnect();
      await neo.onModuleDestroy();
    }
    await rawNeo.onModuleDestroy();
    await db.$disconnect();
  });

  // ─── The whole deletion ─────────────────────────────────────────────────

  it('deletes everything: 202 view, five steps in order, percent never down, the other ontology untouched', async () => {
    const other = await seed({ chats: 3 });
    const otherBefore = { rows: await rows(other.id), nodes: await nodes(other.id), messages: await db.dataChatMessage.count({ where: { id: { in: other.messageIds } } }) };
    const target = await seed({ datasets: 6, fields: 180, chats: 23, bigChat: 250, concepts: 8 });
    expect(await nodes(target.id)).toBeGreaterThan(1000);
    const a = proc();
    const percents: number[] = [];
    const running: number[] = [];
    let stored = '';
    const hold = a.store.hold.bind(a.store);
    a.store.hold = async (claim, steps) => {
      const held = await hold(claim, steps);
      if (steps) {
        percents.push(deletionPercent(steps));
        running.push(steps.findIndex((s: DeletionStep) => s.state !== 'done') + 1);
        stored += JSON.stringify(steps);
      }
      return held;
    };

    const answered: any = await a.ontologies.delete(target.id, ana);

    expect(answered.status).toBe('deleting');
    expect(answered.deletion).toMatchObject({ status: 'running', percent: 0, stepIndex: 1, stepCount: 5, errorCode: null, stoppedAt: null });
    expect(answered.deletion.steps.map((s: DeletionStep) => s.key)).toEqual(STEPS);
    expect(answered.deletion.startedBy).toEqual({ id: ana, displayName: 'Ana Rojas' });
    await idle(a);

    await expectNothingLeft(target);
    expect(percents).toEqual([...percents].sort((x, y) => x - y));
    expect(Math.max(...percents)).toBeLessThan(100);
    expect(running.filter((n) => n > 0)).toEqual([...running.filter((n) => n > 0)].sort((x, y) => x - y));
    await expect(a.ontologies.getById(target.id)).rejects.toMatchObject({ status: 404 });

    expect({ rows: await rows(other.id), nodes: await nodes(other.id), messages: await db.dataChatMessage.count({ where: { id: { in: other.messageIds } } }) }).toEqual(otherBefore);
    expect(await db.semanticModel.count({ where: { id: modelId } })).toBe(1);

    const audit = await auditOf(target.id);
    expect(audit.map((r) => r.action)).toEqual(['ontology.deletion_started', 'ontology.deleted']);
    expect((audit[1].meta as any).counts.delete_chats).toBe(23);
    const { name: _name, ...meta } = audit[1].meta as Record<string, unknown>;
    expect(JSON.stringify([audit[0], meta, stored])).not.toMatch(new RegExp(`${SECRET}|Ana Rojas|Luis Mora|Concepto`));
  });

  // ─── A process that dies ────────────────────────────────────────────────

  it.each(STEPS)('a process that dies in %s: another finishes, nothing is left, the percentage does not go back', async (key) => {
    const target = await seed(key === 'delete_graph' ? { datasets: 6, fields: 200 } : {});
    const a = proc(0);
    const b = proc(1);
    const reached = cutAt(a, key);
    await a.ontologies.delete(target.id, ana);
    await reached;

    const before = await view(b, target.id);
    expect(before.status).toBe('running');
    // A recent sign of life is not taken over
    await b.deletions.resumeAbandoned();
    await age(target.id, 60_000);
    await b.deletions.resumeAbandoned();
    expect((await db.ontologyDeletion.findUniqueOrThrow({ where: { ontologyId: target.id } })).attempt).toBe(1);

    await age(target.id);
    const percents = [before.percent];
    const hold = b.store.hold.bind(b.store);
    const ran = new Set<string>();
    b.store.hold = async (claim, steps) => {
      for (const s of claim.steps) if (s.state === 'running') ran.add(s.key);
      if (steps) percents.push(deletionPercent(steps));
      return hold(claim, steps);
    };
    await b.deletions.resumeAbandoned();

    await expectNothingLeft(target);
    expect(percents).toEqual([...percents].sort((x, y) => x - y));
    // Finished steps do not run again
    for (const done of STEPS.slice(0, STEPS.indexOf(key))) expect(ran).not.toContain(done);
    expect((await auditOf(target.id)).map((r) => r.action)).toEqual(['ontology.deletion_started', 'ontology.deleted']);
  });

  it('two processes that resume at once: one works', async () => {
    for (let round = 0; round < 3; round++) {
      const target = await seed({ chats: 4 });
      const dead = proc(0);
      const reached = cutAt(dead, 'delete_chats');
      await dead.ontologies.delete(target.id, ana);
      await reached;
      await age(target.id);

      const [a, b] = [proc(0), proc(1)];
      let workers = 0;
      for (const p of [a, b]) {
        const launch = (p.deletions as any).launch.bind(p.deletions);
        (p.deletions as any).launch = (claim: unknown) => (workers++, launch(claim));
      }
      await Promise.all([a.deletions.resumeAbandoned(), b.deletions.resumeAbandoned()]);

      expect(workers).toBe(1);
      await expectNothingLeft(target);
      expect((await auditOf(target.id)).filter((r) => r.action === 'ontology.deleted')).toHaveLength(1);
    }
  });

  it.each(['goes on', 'fails'])('a slow worker that %s after a takeover deletes no more and marks nothing', async (then) => {
    const target = await seed({ chats: 25 });
    const [a, b] = [proc(0), proc(1)];
    const slow = gate();
    const slowReached = gate();
    const hold = a.store.hold.bind(a.store);
    let paused = false;
    a.store.hold = async (claim, steps) => {
      if (!paused && claim.steps[3].state === 'running' && claim.steps[3].done > 0) {
        paused = true;
        slowReached.open();
        await slow.opened;
        if (then === 'fails') throw new Error('late failure');
      }
      return hold(claim, steps);
    };
    await a.ontologies.delete(target.id, ana);
    await slowReached.opened;
    await age(target.id);

    const taken = gate();
    const goOn = gate();
    const holdB = b.store.hold.bind(b.store);
    b.store.hold = async (claim, steps) => {
      taken.open();
      await goOn.opened;
      return holdB(claim, steps);
    };
    const resumed = b.deletions.resumeAbandoned();
    await taken.opened;
    const state = async () => ({
      chats: await db.dataChat.count({ where: { ontologyId: target.id } }),
      row: await db.ontologyDeletion.findUniqueOrThrow({ where: { ontologyId: target.id } }),
    });
    const before = await state();
    expect(before.chats).toBe(15);

    slow.open();
    await idle(a);

    expect(await state()).toEqual(before);
    expect((await auditOf(target.id)).map((r) => r.action)).toEqual(['ontology.deletion_started']);
    goOn.open();
    await resumed;
    await expectNothingLeft(target);
  });

  // ─── Failures ───────────────────────────────────────────────────────────

  it('Neo4j fails twice, then answers: it ends by itself', async () => {
    const target = await seed({ chats: 2 });
    const a = proc();
    a.fail.writes = 2;
    await a.ontologies.delete(target.id, ana);
    await idle(a);
    await expectNothingLeft(target);
  });

  it('Neo4j fails 3 times: stopped, chats intact, continue ends it without running finished steps', async () => {
    const target = await seed({ chats: 3 });
    const a = proc();
    a.fail.writes = 3;
    await a.ontologies.delete(target.id, ana);
    await idle(a);

    const stopped = await view(a, target.id);
    expect(stopped).toMatchObject({ status: 'stopped', errorCode: 'graph_unavailable', stepIndex: 2 });
    expect(stopped.steps[1]).toMatchObject({ state: 'failed', errorCode: 'graph_unavailable' });
    expect(JSON.stringify(stopped)).not.toContain(SECRET);
    expect(await db.dataChat.count({ where: { ontologyId: target.id } })).toBe(3);
    // Never shown as a failed build, not even after the sweep of abandoned builds
    await a.builds.sweepAbandoned();
    expect((await db.ontology.findUniqueOrThrow({ where: { id: target.id } })).status).toBe('deleting');
    // A stopped deletion is not resumed by itself
    await a.deletions.resumeAbandoned();
    expect((await view(a, target.id)).status).toBe('stopped');

    let outOfUse = 0;
    const whenIdle = a.projection.whenIdle.bind(a.projection);
    a.projection.whenIdle = (id) => (outOfUse++, whenIdle(id));
    const continued: any = await a.ontologies.continueDeletion(target.id, luis);
    expect(continued.deletion.status).toBe('running');
    await idle(a);

    expect(outOfUse).toBe(0);
    await expectNothingLeft(target);
    const audit = await auditOf(target.id);
    expect(audit.map((r) => r.action)).toEqual([
      'ontology.deletion_started',
      'ontology.deletion_stopped',
      'ontology.deletion_continued',
      'ontology.deleted',
    ]);
    expect(audit[1].meta).toEqual({ step: 'delete_graph', code: 'graph_unavailable' });
    expect(audit[2]).toMatchObject({ actorUserId: luis, meta: { step: 'delete_graph' } });
    expect(logLines.join('\n')).not.toContain(SECRET);
  });

  it.each([
    ['delete_chats', 'data_chats', 'ontology_id', 2, 'deleted'],
    ['delete_chats', 'data_chats', 'ontology_id', 3, 'stopped'],
    ['delete_rest', 'ontologies', 'id', 2, 'deleted'],
    ['delete_rest', 'ontologies', 'id', 3, 'stopped'],
  ])('a PostgreSQL deadlock in %s on %s (%s), %i times: %s', async (step, table, column, times, end) => {
    const target = await seed({ chats: 3 });
    await db.$executeRawUnsafe('DROP SEQUENCE IF EXISTS del_it_failures');
    await db.$executeRawUnsafe('CREATE SEQUENCE del_it_failures');
    await db.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION del_it_fail() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.${column} = '${target.id}' AND nextval('del_it_failures') <= ${times} THEN
          RAISE EXCEPTION '${SECRET} boom' USING ERRCODE = '40P01';
        END IF;
        RETURN OLD;
      END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER del_it_fail BEFORE DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION del_it_fail()`);
    const a = proc();
    try {
      await a.ontologies.delete(target.id, ana);
      await idle(a);
      if (end === 'stopped') {
        const stopped = await view(a, target.id);
        expect(stopped).toMatchObject({ status: 'stopped', errorCode: 'database_error' });
        expect(stopped.percent).toBeLessThan(100);
        expect(stopped.steps.find((s: DeletionStep) => s.key === step)).toMatchObject({ state: 'failed', errorCode: 'database_error' });
        expect(await db.ontology.count({ where: { id: target.id } })).toBe(1);
        await a.ontologies.continueDeletion(target.id, ana);
        await idle(a);
      }
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER del_it_fail ON ${table}`);
      await db.$executeRawUnsafe('DROP FUNCTION del_it_fail()');
      await db.$executeRawUnsafe('DROP SEQUENCE del_it_failures');
    }
    await expectNothingLeft(target);
  });

  it('deleteAndWait: completes, throws when it stops, continues a stopped one, joins a running one', async () => {
    const first = await seed({ chats: 2 });
    await proc().ontologies.deleteAndWait(first.id, ana);
    await expectNothingLeft(first);

    const second = await seed({ chats: 2 });
    const a = proc();
    a.fail.writes = 3;
    await expect(a.ontologies.deleteAndWait(second.id, ana)).rejects.toMatchObject({
      status: 503,
      response: { code: 'ONTOLOGY_DELETION_STOPPED', details: { errorCode: 'graph_unavailable' } },
    });
    await a.ontologies.deleteAndWait(second.id, ana);
    await expectNothingLeft(second);

    const third = await seed({ chats: 2 });
    const [starter, waiter] = [proc(0), proc(1)];
    waiter.deletions.wait = () => pause(20);
    await starter.ontologies.delete(third.id, ana);
    await waiter.ontologies.deleteAndWait(third.id, ana);
    await expectNothingLeft(third);
  });

  // ─── Races ──────────────────────────────────────────────────────────────

  it('two DELETE at once: one 202, one 409 ONTOLOGY_DELETING', async () => {
    for (let round = 0; round < 6; round++) {
      const target = await seed({ chats: 1, concepts: 1 });
      const [a, b] = [proc(0), proc(1)];
      const results = await Promise.allSettled([a.ontologies.delete(target.id, ana), b.ontologies.delete(target.id, luis)]);

      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(codeOf(refused.reason)).toBe('ONTOLOGY_DELETING');
      await idle(a);
      await idle(b);
      await expectNothingLeft(target);
    }
  });

  it('DELETE against a rebuild claim: exactly one wins', async () => {
    const target = await seed({ chats: 1, concepts: 1 });
    const [a, b] = [proc(0), proc(1)];
    for (let round = 0; round < 12; round++) {
      await db.ontologyDeletion.deleteMany({ where: { ontologyId: target.id } });
      await db.ontology.update({ where: { id: target.id }, data: { status: 'ready' } });
      await db.ontologyBuild.deleteMany({ where: { ontologyId: target.id } });
      const lead = round - 6;
      const [deletion, rebuild] = await Promise.allSettled([
        pause(Math.max(0, lead)).then(() => a.store.claim(target.id, ana)),
        pause(Math.max(0, -lead)).then(() => b.builds.claimRebuild(target.id, luis)),
      ]);
      expect([deletion.status, rebuild.status].sort()).toEqual(['fulfilled', 'rejected']);
      const loser = (deletion.status === 'rejected' ? deletion : rebuild) as PromiseRejectedResult;
      expect(codeOf(loser.reason)).toBe(deletion.status === 'rejected' ? 'ONTOLOGY_BUILDING' : 'ONTOLOGY_DELETING');
    }
  });

  it('DELETE against business, verified query, value index and projection writes: nothing is left in either store', async () => {
    const written = { concept: 0, query: 0, refused: 0 };
    for (let round = 0; round < 8; round++) {
      const target = await seed({ chats: 2, concepts: 3, mapping: false });
      const [a, b] = [proc(0), proc(1)];
      const reader = new BusinessOntologyReadService(b.prisma);
      const business = new BusinessOntologyService(b.prisma, reader, b.projection);
      const embeddings = { getProvider: () => ({ generateEmbedding: async () => [0.1, 0.2] }) };
      const queries = new VerifiedQueriesService(b.prisma, embeddings as any, {
        validateQuery: async () => (await pause(round * 3), { data: { ok: true } }),
      } as any);
      const later = (ms: number, work: () => Promise<unknown>) => pause(ms).then(work);
      // Every fourth round the writers surely go first, the others race closely
      const delay = round % 4 === 3 ? 500 : (round % 4) * 6;

      const results = await Promise.allSettled([
        later(delay, () => a.ontologies.delete(target.id, ana)),
        later(0, () => business.createConcept(target.id, { name: 'Nuevo', type: 'EntityType' }, luis)),
        later(delay / 2, () => queries.create(target.id, { question: 'q', sql: 'SELECT 1' } as any, luis)),
        later(0, () => b.valueIndex.build(target.id)),
        later(delay / 3, () => b.projection.refresh(target.id)),
        later(delay + 5, () => business.createConcept(target.id, { name: 'Otro', type: 'EntityType' }, luis)),
      ]);
      expect(results[0].status).toBe('fulfilled');
      if (results[1].status === 'fulfilled') written.concept++;
      if (results[2].status === 'fulfilled') written.query++;
      written.refused += results.slice(1).filter((r) => r.status === 'rejected').length;
      await idle(a);
      await b.projection.whenIdle(target.id);
      await expectNothingLeft(target);
    }
    // Both orders happened, so the rounds raced for real
    expect(written.concept).toBeGreaterThan(0);
    expect(written.refused).toBeGreaterThan(0);
  });

  it('a projection refresh of another process that is writing while the deletion runs leaves no node', async () => {
    const target = await seed({ chats: 1, concepts: 1 });
    const [a, b] = [proc(0), proc(1)];
    // A concept with no mapping, so its nodes hang from no node of the physical graph
    await db.ontologyConcept.create({ data: { ontologyId: target.id, name: 'Lento', type: 'entity', position: 9 } });
    const writing = gate();
    const commit = gate();
    b.hooks.beforeCommit = async (cypher) => {
      if (!cypher.includes('(c:Concept')) return;
      b.hooks.beforeCommit = undefined;
      writing.open();
      await commit.opened;
    };
    const refresh = b.projection.refresh(target.id, ['Lento']).catch(() => null);
    await writing.opened;

    await a.ontologies.delete(target.id, ana);
    // The deletion may wait for the open write; it is let go after a while either way
    await Promise.race([idle(a), pause(3_000)]);
    commit.open();
    await refresh;
    await idle(a);

    expect(await db.ontology.count({ where: { id: target.id } })).toBe(0);
    expect(await nodes(target.id)).toBe(0);
  });

  // ─── An answer that is streaming ────────────────────────────────────────

  it.each(['the graph ends', 'the graph fails'])('an answer whose chat is deleted ends cleanly when %s', async (how) => {
    const target = await seed({ chats: 1, concepts: 1 });
    const chatId = target.chatIds[0];
    const messageId = randomUUID();
    await db.dataChatMessage.create({ data: { id: messageId, chatId, role: 'assistant', content: '', status: 'generating' } });
    const a = proc(0);
    (buildDataAgentGraph as jest.Mock).mockReturnValue({
      invoke: async () => {
        await a.ontologies.deleteAndWait(target.id, luis);
        if (how === 'the graph fails') throw new Error('a node failed');
        return { explainerOutput: { narrative: `${SECRET} respuesta` }, toolCalls: [] };
      },
    });
    const prisma = clients[1].prisma as unknown as PrismaService;
    const agent = new DataAgentAgentService(
      prisma,
      {
        getPhaseModels: async () => ({ models: { default: {} }, info: { default: { model: 'm' } } }),
        resolveModelName: async () => 'm',
        getDefaultProvider: async () => 'openai',
        modelFacts: async () => [],
      } as any,
      {
        buildContextPack: async () => ({
          datasets: [],
          ontologyDatasetCount: 1,
          relationships: [],
          metrics: [],
          valueMatches: [],
          fieldValues: [],
          verifiedExamples: [],
          joins: { status: 'none' },
          timings: { embeddingMs: 0, retrievalMs: 0, yamlFetchMs: 0, expansionMs: 0, totalMs: 0 },
          retrieval: [],
          retrievalMode: 'vector',
          trimming: { applied: false },
          warnings: [],
        }),
        invalidate: () => undefined,
      } as any,
      { getTopology: async () => ({ datasets: [], edges: [] }) } as any,
      {} as any,
      {} as any,
      {} as any,
      new DataAgentService(prisma, {} as any, new AccessService(prisma), fixedModelChoice()),
    );
    const events: any[] = [];

    const error = await agent.executeAgent(chatId, messageId, 'q', ana, (e) => events.push(e), testAnswerModel()).then(
      () => null,
      (e: unknown) => e,
    );

    // The stream route turns a rejection into an error event; either way it is this one error
    if (error) expect(error).toBeInstanceOf(ChatDeletedError);
    else expect(events.at(-1)).toMatchObject({ type: 'message_error', code: 'chat_deleted' });
    expect(events.map((e) => e.type)).not.toContain('message_complete');
    await pause(100);
    await expectNothingLeft({ ...target, messageIds: [...target.messageIds, messageId] });
  });
});
