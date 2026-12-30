/**
 * Two servers as one (SRV.4, #1407, epic #1401): two real API processes, A and
 * B, on one PostgreSQL and one Neo4j, with the fake model. What one of them
 * did or counted holds on the other: a rebuilt graph, a stop request, an
 * "Answer now" request, a request limit and a one-time proof.
 *
 * Opt-in: runs only when MULTI_SERVER_IT_DATABASE names a migrated, throwaway
 * database (every table of it is emptied), with Neo4j:
 *
 *   MULTI_SERVER_IT_DATABASE=multi_server POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *   NEO4J_HOST=127.0.0.1 NEO4J_PASSWORD=... \
 *   npx jest --config ./test/jest.config.js -w 1 'multi-server\.pg'
 */
import { randomUUID } from 'crypto';
import { createAssertionClient } from './client-assertion';
import type { ApiProcess, Response } from './harness';
import { World } from './world';

const describeIf = process.env.MULTI_SERVER_IT_DATABASE ? describe : describe.skip;

// A question of the fixture suite, which the fake model answers with its reference SQL
const QUESTION = 'How many products are in each product category? Show the category name.';
const JOIN = 'products_to_categories';

describeIf('Two API processes behave as one server (#1407)', () => {
  jest.setTimeout(5 * 60_000);
  let world: World;
  let a: ApiProcess;
  let b: ApiProcess;
  let client: Awaited<ReturnType<typeof createAssertionClient>>;

  beforeAll(async () => {
    world = new World(process.env.MULTI_SERVER_IT_DATABASE!);
    await world.open();
    client = await createAssertionClient(world.db);
    [a, b] = [await world.start('multi-a'), await world.start('multi-b')];
    await world.installFixture(a);
    await a.ok({
      method: 'PATCH',
      url: `/ontologies/${world.fixture.ontologyId}`,
      body: { dataAgentEnabled: true },
    });
  }, 10 * 60_000);

  afterAll(async () => {
    await world?.close();
  });

  /** A chat with one question, made on `api`, and the URL of the answer that is to be written. */
  async function ask(api: ApiProcess, mode: 'standard' | 'deep_research' = 'standard') {
    const chat = await api.ok({
      method: 'POST',
      url: '/data-agent/chats',
      body: { name: `Ventas ${randomUUID().slice(0, 8)}`, ontologyId: world.fixture.ontologyId },
    });
    const sent = await api.ok({
      method: 'POST',
      url: `/data-agent/chats/${chat.id}/messages`,
      body: { content: QUESTION, mode },
    });
    const id: string = sent.assistantMessage.id;
    return { id, url: `/data-agent/chats/${chat.id}/messages/${id}` };
  }

  const stored = (id: string) => world.db.dataChatMessage.findUniqueOrThrow({ where: { id } });

  /** The whole answer, written by `api`. */
  async function answer(api: ApiProcess): Promise<{ status: string; metadata: any }> {
    const { id, url } = await ask(api);
    const stream = await api.request({ method: 'POST', url: `${url}/stream` });
    expect(stream.status).toBe(200);
    return stored(id) as Promise<{ status: string; metadata: any }>;
  }

  it('B answers on the graph that A rebuilt, with no restart and no wait', async () => {
    const rebuild = async () => {
      await a.ok({ method: 'POST', url: `/ontologies/${world.fixture.ontologyId}/rebuild` });
      expect((await world.built(a, world.fixture.ontologyId)).status).toBe('ready');
    };
    /** How B's answer ended, the statements it ran and the joins it planned them with. */
    const onB = async () => {
      const { status, metadata } = await answer(b);
      return {
        status,
        error: metadata.error,
        statements: (metadata.executedQueries ?? []).filter((q: any) => q.kind === 'answer').length,
        joinPlan: JSON.stringify(metadata.joinPlan ?? null),
      };
    };
    const answered = { status: 'complete', statements: 1, joinPlan: expect.stringContaining(JOIN) };

    // B now has the graph in memory
    expect(await onB()).toMatchObject(answered);

    // Without the declared join B must not plan or run it. The fake model still names it.
    let join: any;
    await world.changeModel(a, (osi) => {
      join = osi.relationships.find((r: any) => r.name === JOIN);
      osi.relationships = osi.relationships.filter((r: any) => r !== join);
    });
    await rebuild();
    expect(await onB()).toMatchObject({
      status: 'failed',
      error: 'planning_failed',
      statements: 0,
    });

    // Declared again: B, which now has the graph without it, answers once more
    await world.changeModel(a, (osi) => osi.relationships.push(join));
    await rebuild();
    expect(await onB()).toMatchObject(answered);
  });

  it.each(['standard', 'deep_research'] as const)(
    'a stop request sent to the process that does not write a %s answer ends it cancelled',
    async (mode) => {
      const { id, url } = await ask(a, mode);
      await a.hold('llm.agent');
      const stream = a.request({ method: 'POST', url: `${url}/stream` });
      try {
        await a.reached('llm.agent');

        const stop = await b.request({ method: 'POST', url: `${url}/stop` });
        expect([stop.status, stop.data]).toEqual([202, { status: 'stopping' }]);

        // The model call of A is still held: only the stored request can end the answer
        await b.until(
          'the answer to end',
          async () => (await stored(id)).status !== 'generating',
          30_000
        );
        expect((await stored(id)).status).toBe('cancelled');
        expect((await stream).status).toBe(200);
      } finally {
        await a.release('llm.agent');
      }
      // What A does with the held call afterwards changes nothing
      expect((await stored(id)).status).toBe('cancelled');
    }
  );

  /** The outcomes of the "Answer now" requests for a message, oldest first. */
  const answerNowOutcomes = async (id: string) =>
    (
      await world.db.auditEvent.findMany({
        where: { action: 'data_agent.answer_now', targetId: id },
        orderBy: { createdAt: 'asc' },
      })
    ).map((row: any) => row.meta.outcome);

  it('"Answer now" sent to the process that does not write the answer ends it with its report (#1422)', async () => {
    const { id, url } = await ask(a, 'deep_research');
    await a.hold('llm.agent');
    const stream = a.request({ method: 'POST', url: `${url}/stream` });
    try {
      await a.reached('llm.agent');
      // Later calls pass; the one under way stays held until the end of the test
      await a.disarm('llm.agent');

      // A does nothing while both requests arrive, so the answer cannot end between them
      const frozen = a.busy(3_000);
      for (let i = 0; i < 2; i++) {
        const answerNow = await b.request({ method: 'POST', url: `${url}/answer-now` });
        expect([answerNow.status, answerNow.data]).toEqual([
          202,
          { messageId: id, status: 'stopping' },
        ]);
      }
      await frozen;

      // The model call of A is still held: only the stored request can end the research
      await b.until(
        'the answer to end',
        async () => (await stored(id)).status !== 'generating',
        30_000
      );
      const after: any = await stored(id);
      expect(after.status).toBe('complete');
      expect(after.metadata.research.report.stoppedBy).toBe('user');
      expect(after.content.length).toBeGreaterThan(0);
      expect((await stream).status).toBe(200);

      const late = await b.request({ method: 'POST', url: `${url}/answer-now` });
      expect([late.status, late.body.code]).toEqual([409, 'RESEARCH_NOT_RUNNING']);
      expect(await answerNowOutcomes(id)).toEqual(['stopping', 'already_stopping', 'not_running']);
    } finally {
      await a.release('llm.agent');
    }
    expect((await stored(id)).status).toBe('complete');
  });

  it('a stop after "Answer now", both sent to the other process, ends the answer cancelled (#1422)', async () => {
    const { id, url } = await ask(a, 'deep_research');
    await a.hold('llm.agent');
    const stream = a.request({ method: 'POST', url: `${url}/stream` });
    try {
      await a.reached('llm.agent');

      // A reads both requests together, at its next look
      const frozen = a.busy(3_000);
      const answerNow = await b.request({ method: 'POST', url: `${url}/answer-now` });
      expect(answerNow.status).toBe(202);
      const stop = await b.request({ method: 'POST', url: `${url}/stop` });
      expect([stop.status, stop.data]).toEqual([202, { status: 'stopping' }]);
      await frozen;

      await b.until(
        'the answer to end',
        async () => (await stored(id)).status !== 'generating',
        30_000
      );
      expect((await stored(id)).status).toBe('cancelled');
      expect((await stream).status).toBe(200);
      expect(await answerNowOutcomes(id)).toEqual(['stopping']);
    } finally {
      await a.release('llm.agent');
    }
    expect((await stored(id)).status).toBe('cancelled');
  });

  it('one request limit is counted over both processes together', async () => {
    // The Answers download allows 10 per user per minute
    const download = (api: ApiProcess) =>
      api.request({ method: 'GET', url: '/data-agent/answers/export?format=csv' });
    const answers: Response[] = [];
    for (const api of [a, b]) {
      for (let i = 0; i < 5; i++) answers.push(await download(api));
    }
    expect(answers.map((r) => r.status)).toEqual(Array(10).fill(200));
    // Neither process was asked more than 5 times
    expect([(await download(a)).status, (await download(b)).status]).toEqual([429, 429]);
  });

  it('a one-time proof accepted by one process is refused by the other', async () => {
    for (const [first, second] of [
      [a, b],
      [b, a],
    ]) {
      const proof = await client.assertion();
      const accepted = await client.useAssertion(first, proof);
      expect([accepted.status, accepted.body.error]).toEqual([400, 'invalid_grant']);
      const replayed = await client.useAssertion(second, proof);
      expect([replayed.status, replayed.body.error]).toEqual([401, 'invalid_client']);
    }
  });
});
