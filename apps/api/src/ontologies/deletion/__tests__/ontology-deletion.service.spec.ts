import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import neo4j from 'neo4j-driver';
import { ontologyDeleting } from '../deletion-guard';
import { initialDeletionSteps, resumeSteps, toDeletionView, type DeletionStep } from '../deletion-steps';
import { RETRY_WAITS_MS } from '../../../common/jobs/step-retry';
import { OntologyDeletionService } from '../ontology-deletion.service';
import { DELETION_RUNNING } from '../ontology-deletion.store';
import { GraphBusyTimeoutError } from '../../build/graph-fence';
import { fakeGraphFence } from '../../../../test/helpers/graph-fence';

const ID = 'ont-1';
const USER = 'user-1';
const down = () => new neo4j.Neo4jError('secreto', 'ServiceUnavailable' as any, '', '');

/** A table of rows with ids, as far as the deletion uses it. `key` is the name of the id. */
function table(rows: string[], log: string[], name: string, key = 'id') {
  const isIn = (where: any) => (id: string) => !where?.[key]?.in || where[key].in.includes(id);
  return {
    count: jest.fn(async () => rows.length),
    findMany: jest.fn(async ({ take }: any) => rows.slice(0, take).map((id) => ({ [key]: id }))),
    deleteMany: jest.fn(async ({ where }: any) => {
      const gone = rows.filter(isIn(where));
      log.push(`${name}:${gone.length}`);
      rows.splice(0, rows.length, ...rows.filter((id) => !gone.includes(id)));
      return { count: gone.length };
    }),
  };
}

const ids = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

function setup(options: { host?: unknown; graph?: number; concepts?: number; chats?: number } = {}) {
  const log: string[] = [];
  const graphs = { physical: options.graph ?? 2500, business: 30 };
  /** The one row of ontology_deletions; null: no deletion, or the ontology is gone. */
  const db: { row: null | { status: string; steps: DeletionStep[]; errorCode: string | null; token: string | null; stale?: boolean }; gone: boolean } = {
    row: null,
    gone: false,
  };
  let tokens = 0;
  const claimOf = (steps: DeletionStep[]) => ({ ontologyId: ID, token: `t-${++tokens}`, steps, userId: USER });
  const holds = (claim: any) => db.row?.status === 'running' && db.row.token === claim.token;
  const store = {
    claim: jest.fn(async () => {
      if (db.gone) throw new NotFoundException();
      if (db.row) throw ontologyDeleting();
      const claim = claimOf(initialDeletionSteps());
      db.row = { status: 'running', steps: claim.steps, errorCode: null, token: claim.token };
      return claim;
    }),
    continue: jest.fn(async () => {
      if (!db.row) throw new NotFoundException();
      if (db.row.status !== 'stopped') throw new ConflictException({ code: DELETION_RUNNING });
      const claim = claimOf(resumeSteps(db.row.steps));
      Object.assign(db.row, { status: 'running', errorCode: null, token: claim.token });
      return claim;
    }),
    read: jest.fn(async () => (db.row ? { ...db.row } : null)),
    findAbandoned: jest.fn(async () => (db.row?.status === 'running' && (!db.row.token || db.row.stale) ? [ID] : [])),
    takeOver: jest.fn(async () => {
      if (db.row?.status !== 'running' || (db.row.token && !db.row.stale)) return null;
      const claim = claimOf(resumeSteps(db.row.steps));
      Object.assign(db.row, { token: claim.token, stale: false });
      return claim;
    }),
    hold: jest.fn(async (claim: any, steps?: DeletionStep[]) => {
      if (!holds(claim)) return false;
      if (steps) db.row!.steps = steps;
      return true;
    }),
    stop: jest.fn(async (claim: any, _step: string, code: string) => {
      if (!holds(claim)) return false;
      Object.assign(db.row!, { status: 'stopped', steps: claim.steps, errorCode: code, token: null });
      return true;
    }),
    release: jest.fn(async (claim: any) => {
      if (holds(claim)) Object.assign(db.row!, { token: null, steps: claim.steps });
    }),
    finish: jest.fn(async (claim: any) => {
      if (!holds(claim)) return false;
      log.push('ontology');
      Object.assign(db, { row: null, gone: true });
      return true;
    }),
  };
  const drop = (graph: 'physical' | 'business') => async (_id: string, hooks: any) => {
    while (graphs[graph] > 0) {
      await hooks.beforeBatch();
      const deleted = Math.min(1000, graphs[graph]);
      graphs[graph] -= deleted;
      log.push(`${graph}:${deleted}`);
      hooks.onProgress(deleted);
    }
  };
  const neo = { fence: fakeGraphFence(), deleteGraph: jest.fn(drop('physical')), countNodes: jest.fn(async () => graphs.physical) };
  const projection = {
    removeAll: jest.fn(drop('business')),
    countNodes: jest.fn(async () => graphs.business),
    whenIdle: jest.fn(async () => undefined),
  };
  const prisma = {
      $executeRaw: jest.fn().mockResolvedValue(1),
    ontologyConceptRelationship: table(ids(5, 'r'), log, 'relationships'),
    ontologyConceptMapping: table(ids(4, 'm'), log, 'mappings'),
    ontologyConcept: table(ids(options.concepts ?? 10, 'c'), log, 'concepts'),
    dataAgentAnswerUsageElement: table(ids(1200, 'e'), log, 'usageElements'),
    dataAgentAnswerUsage: table(ids(7, 'u'), log, 'usage'),
    dataAgentQuerySuggestionDismissal: table(ids(4, 'x'), log, 'dismissals'),
    dataAgentVerifiedQuery: table(ids(3, 'q'), log, 'queries'),
    ontologyFieldValue: table(ids(1500, 'v'), log, 'values'),
    ontologyFieldValueStat: table(ids(2, 's'), log, 'stats'),
    ontologyDoctorFinding: table(ids(6, 'f'), log, 'findings'),
    ontologyDoctorRun: table(ids(2, 'd'), log, 'runs'),
    excelJob: table(ids(3, 'j'), log, 'excelJobs'),
    changeItem: table(ids(1001, 'i'), log, 'historyItems'),
    changeSnapshot: table(ids(51, 'k'), log, 'historyCopies', 'versionId'),
    changeVersion: table(ids(8, 'h'), log, 'historyVersions'),
    dataChat: table(ids(options.chats ?? 23, 'chat'), log, 'chats'),
    dataChatMessage: table([], log, 'messages'),
    llmTrace: table(ids(450, 't'), log, 'traces'),
  };
  const valueIndex = { stop: jest.fn() };
  const events = { emitAsync: jest.fn(async () => []) };
  const caches = { invalidate: jest.fn() };
  const service = new OntologyDeletionService(
    prisma as any, store as any, neo as any, projection as any, caches as any, caches as any, valueIndex as any, events as any, options.host as any,
  );
  const waits: number[] = [];
  service.wait = async (ms) => void waits.push(ms);
  const idle = async () => {
    while ((service as any).active.size > 0) await new Promise((resolve) => setImmediate(resolve));
  };
  const start = async () => {
    const answer = await service.start(ID, USER, async () => ({ status: db.row!.status }));
    await idle();
    return answer;
  };
  return { log, graphs, db, store, neo, projection, prisma, valueIndex, events, caches, service, waits, idle, start };
}

describe('OntologyDeletionService', () => {
  let logs: jest.SpyInstance[];
  beforeEach(() => {
    logs = (['log', 'warn', 'error'] as const).map((level) => jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
  });
  afterEach(() => jest.restoreAllMocks());

  it('deletes in batches, step by step, and the ontology last', async () => {
    const t = setup();
    await t.start();
    expect(t.log).toEqual([
      'physical:1000', 'physical:1000', 'physical:500',
      'business:30', 'relationships:5', 'mappings:4', 'concepts:10',
      'traces:200', 'traces:200', 'traces:50', 'chats:10', 'chats:10', 'chats:3',
      'usageElements:1000', 'usageElements:200', 'usage:7', 'dismissals:4', 'queries:3', 'values:1000', 'values:500', 'stats:2', 'findings:6', 'runs:2',
      'excelJobs:3',
      'historyItems:1000', 'historyItems:1', 'historyCopies:50', 'historyCopies:1', 'historyVersions:8',
      'ontology',
    ]);
    expect(t.db.gone).toBe(true);
    const finished = t.store.finish.mock.calls[0][0];
    expect(finished.steps.map((s: DeletionStep) => [s.key, s.state, s.done])).toEqual([
      ['take_out_of_use', 'done', 0],
      ['delete_graph', 'done', 2500],
      ['delete_glossary', 'done', 49],
      ['delete_chats', 'done', 23],
      ['delete_rest', 'done', 3787],
    ]);
  });

  it('first ends the work on the ontology, and counts everything before the first deletion', async () => {
    const t = setup();
    await t.start();
    expect(t.valueIndex.stop).toHaveBeenCalledWith(ID);
    expect(t.events.emitAsync).toHaveBeenCalledWith('ontology.deletion_started', { ontologyId: ID });
    const firstDelete = t.neo.deleteGraph.mock.invocationCallOrder[0];
    expect(t.projection.whenIdle.mock.invocationCallOrder[0]).toBeLessThan(firstDelete);
    expect(t.prisma.dataChat.count.mock.invocationCallOrder[0]).toBeLessThan(firstDelete);
    expect(t.caches.invalidate).toHaveBeenCalledWith(ID);
  });

  it('answers before anything is deleted', async () => {
    const t = setup();
    const answer = await t.service.start(ID, USER, async () => ({ deleted: t.log.length, status: t.db.row!.status }));
    expect(answer).toEqual({ deleted: 0, status: 'running' });
    await t.idle();
  });

  it('a second deletion is refused', async () => {
    const t = setup();
    const first = t.service.start(ID, USER, async () => 'ok');
    await expect(t.service.start(ID, USER, async () => 'ok')).rejects.toMatchObject({ response: { code: 'ONTOLOGY_DELETING' } });
    await first;
    await t.idle();
  });

  it('Neo4j down: three tries with growing waits, then stopped with its code, and no chat is deleted', async () => {
    const t = setup();
    t.neo.deleteGraph.mockRejectedValue(down());
    await t.start();
    expect(t.neo.deleteGraph).toHaveBeenCalledTimes(3);
    expect(t.waits).toEqual([...RETRY_WAITS_MS]);
    expect(t.db.row).toMatchObject({ status: 'stopped', errorCode: 'graph_unavailable' });
    expect(t.db.row!.steps[1]).toMatchObject({ key: 'delete_graph', state: 'failed', errorCode: 'graph_unavailable' });
    expect(t.log).toEqual([]);
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain('secreto');
  });

  it('removes the fence of the builds before the nodes, each time it empties the graph (#772)', async () => {
    const t = setup();
    await t.start();
    const [removed, nodes] = [t.neo.fence.remove, t.neo.deleteGraph].map((m) => m.mock.invocationCallOrder);
    expect(removed).toHaveLength(2);
    removed.forEach((order, i) => expect(order).toBeLessThan(nodes[i]));
  });

  it('a build write that stays open is waited for again, then stops the deletion with no node deleted (#772)', async () => {
    const t = setup();
    const busy = new GraphBusyTimeoutError(new neo4j.Neo4jError('secreto', 'Neo.ClientError.Transaction.LockClientStopped' as any, '', ''));
    t.neo.fence.remove.mockRejectedValue(busy);
    await t.start();
    expect(t.neo.fence.remove).toHaveBeenCalledTimes(3);
    expect(t.db.row).toMatchObject({ status: 'stopped', errorCode: 'graph_unavailable' });
    expect(t.log).toEqual([]);
  });

  it('an error that no other try can help stops at once', async () => {
    const t = setup();
    t.prisma.dataChat.deleteMany.mockRejectedValue(new TypeError('secreto'));
    await t.start();
    expect(t.waits).toEqual([]);
    expect(t.db.row).toMatchObject({ status: 'stopped', errorCode: 'internal' });
    expect(t.db.row!.steps.map((s) => s.state)).toEqual(['done', 'done', 'done', 'failed', 'waiting']);
  });

  it.each([
    ['delete_graph', 2, (t: ReturnType<typeof setup>) => t.neo.countNodes.mockRejectedValue(new TypeError('x'))],
    ['delete_graph', 2, (t: ReturnType<typeof setup>) => t.prisma.dataChat.count.mockRejectedValue(new TypeError('x'))],
  ] as const)('a count that fails belongs to the step that began (%s)', async (key, stepIndex, fail) => {
    const t = setup();
    fail(t);
    await t.start();
    const now = new Date();
    const view = toDeletionView({ ...t.db.row!, status: 'stopped', startedAt: now, stoppedAt: now, updatedAt: now })!;
    expect(view).toMatchObject({ stepIndex, errorCode: 'internal' });
    expect(view.steps.filter((s) => s.state === 'failed').map((s) => s.key)).toEqual([key]);
  });

  it('a passing failure is tried again, and tries that deleted something start the count again', async () => {
    const t = setup({ graph: 5000 });
    const batch = t.neo.deleteGraph.getMockImplementation()!;
    let calls = 0;
    // Every try deletes one batch, then the connection is lost: four times, more than the three tries of one failure
    t.neo.deleteGraph.mockImplementation(async (id, hooks) => {
      if (++calls > 4) return batch(id, hooks);
      let batches = 0;
      return batch(id, { ...hooks, beforeBatch: async () => { if (batches++ > 0) throw down(); await hooks.beforeBatch(); } });
    });
    await t.start();
    expect(t.waits).toEqual([2000, 2000, 2000, 2000]);
    expect(t.db.gone).toBe(true);
  });

  it('continue goes on at the failed step and repeats nothing', async () => {
    const t = setup();
    t.prisma.dataChat.deleteMany.mockRejectedValueOnce(new TypeError('x'));
    await t.start();
    expect(t.neo.deleteGraph).toHaveBeenCalledTimes(1);
    await t.service.continue(ID, USER, async () => undefined);
    await t.idle();
    // Once more, before the row goes: the fresh check of the graph
    expect(t.neo.deleteGraph).toHaveBeenCalledTimes(2);
    expect(t.db.gone).toBe(true);
  });

  it('a lost claim stops before the next batch and marks nothing', async () => {
    const t = setup();
    const remove = t.prisma.ontologyConcept.deleteMany.getMockImplementation()!;
    t.prisma.ontologyConcept.deleteMany.mockImplementationOnce(async (args) => {
      const result = await remove(args);
      t.db.row!.token = 'another-process';
      return result;
    });
    await t.start();
    expect(t.log.at(-1)).toBe('concepts:10');
    expect(t.db.row).toMatchObject({ status: 'running', token: 'another-process' });
    expect(t.store.stop).not.toHaveBeenCalled();
    expect(t.store.finish).not.toHaveBeenCalled();
  });

  it('nodes that another process wrote during the deletion are removed before the row goes', async () => {
    const t = setup();
    const remove = t.prisma.ontologyDoctorRun.deleteMany.getMockImplementation()!;
    t.prisma.ontologyDoctorRun.deleteMany.mockImplementationOnce(async (args) => {
      Object.assign(t.graphs, { physical: 7, business: 3 });
      return remove(args);
    });
    await t.start();
    expect(t.log.slice(-4)).toEqual(['historyVersions:8', 'physical:7', 'business:3', 'ontology']);
  });

  it('the row stays while a graph is not empty', async () => {
    const t = setup();
    t.projection.countNodes.mockResolvedValue(1);
    await t.start();
    expect(t.store.finish).not.toHaveBeenCalled();
    expect(t.db.row).toMatchObject({ status: 'stopped', errorCode: 'internal' });
  });

  describe('resume', () => {
    const steps = () => initialDeletionSteps().map((s, i) => (i === 0 ? { ...s, state: 'done' as const } : s));

    it('at start-up takes over a released deletion without holding start-up up', async () => {
      const t = setup({ host: { httpAdapter: {} } });
      t.db.row = { status: 'running', steps: steps(), errorCode: null, token: null };
      expect(t.service.onApplicationBootstrap()).toBeUndefined();
      while (!t.db.gone) await new Promise((resolve) => setImmediate(resolve));
      await t.service.onModuleDestroy();
    });

    it('looks again later: right after a quick restart the last sign of life is still recent', async () => {
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
      try {
        const t = setup({ host: { httpAdapter: {} } });
        t.db.row = { status: 'running', steps: steps(), errorCode: null, token: 'dead' };
        t.service.onApplicationBootstrap();
        await new Promise((resolve) => setImmediate(resolve));
        expect(t.store.takeOver).not.toHaveBeenCalled();
        t.db.row.stale = true;
        jest.advanceTimersByTime(30_000);
        while (!t.db.gone) await new Promise((resolve) => setImmediate(resolve));
        await t.service.onModuleDestroy();
        jest.advanceTimersByTime(60_000);
        expect(t.store.findAbandoned).toHaveBeenCalledTimes(2);
      } finally {
        jest.useRealTimers();
      }
    });

    it('never in a maintenance command, which has no HTTP adapter', async () => {
      const t = setup({ host: { httpAdapter: undefined } });
      t.service.onApplicationBootstrap();
      expect(t.store.findAbandoned).not.toHaveBeenCalled();
    });

    it('a shutdown gives the deletion back and starts no other batch', async () => {
      const t = setup();
      const remove = t.prisma.ontologyConcept.deleteMany.getMockImplementation()!;
      t.prisma.ontologyConcept.deleteMany.mockImplementationOnce(async (args) => {
        await t.service.onModuleDestroy();
        return remove(args);
      });
      await t.start();
      expect(t.db.row).toMatchObject({ status: 'running', token: null });
      expect(t.log.at(-1)).toBe('concepts:10');
    });
  });

  describe('deleteAndWait', () => {
    it('resolves when the ontology is gone', async () => {
      const t = setup();
      await t.service.deleteAndWait(ID, USER);
      expect(t.db.gone).toBe(true);
    });

    it('throws when the deletion stops', async () => {
      const t = setup();
      t.neo.deleteGraph.mockRejectedValue(down());
      await expect(t.service.deleteAndWait(ID, USER)).rejects.toMatchObject({
        status: 503,
        response: { code: 'ONTOLOGY_DELETION_STOPPED', details: { ontologyId: ID, errorCode: 'graph_unavailable' } },
      });
    });

    it('goes on with a deletion that had stopped', async () => {
      const t = setup();
      t.prisma.dataChat.deleteMany.mockRejectedValueOnce(new TypeError('x'));
      await t.start();
      await t.service.deleteAndWait(ID, USER);
      expect(t.store.continue).toHaveBeenCalledTimes(1);
      expect(t.db.gone).toBe(true);
    });

    it('joins one that runs in this process, and waits for one of another', async () => {
      const t = setup();
      await t.service.start(ID, USER, async () => undefined);
      await t.service.deleteAndWait(ID, USER);
      expect(t.store.finish).toHaveBeenCalledTimes(1);

      const other = setup();
      other.db.row = { status: 'running', steps: initialDeletionSteps(), errorCode: null, token: 'other' };
      other.service.wait = async () => void Object.assign(other.db, { row: null, gone: true });
      await other.service.deleteAndWait(ID, USER);
      expect(other.log).toEqual([]);
    });

    it('passes on the refusal while a build runs', async () => {
      const t = setup();
      t.store.claim.mockRejectedValue(new ConflictException({ code: 'ONTOLOGY_BUILDING' }));
      await expect(t.service.deleteAndWait(ID, USER)).rejects.toMatchObject({ response: { code: 'ONTOLOGY_BUILDING' } });
    });
  });
});
