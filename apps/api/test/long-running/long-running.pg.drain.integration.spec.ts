/**
 * #1405 (epic #1401): a process that is told to stop finishes the answers it is
 * writing (`SHUTDOWN_DRAIN_SECONDS`), and one that dies is noticed within 30 s.
 * The API processes and the stop signals are real (`src/main.ts`); the chat
 * model is a fake, held at a gate where the test wants the answer to take long.
 *
 * Opt-in, as `long-running.pg`: runs only when LONG_RUNNING_IT_DATABASE names a
 * migrated, throwaway database, which it empties first. It needs Neo4j too.
 */
import { randomUUID } from 'crypto';
import { sleep, type ApiProcess, type Response } from './harness';
import { World } from './world';
import { RESTART, settled } from './processes';

const describeIf = process.env.LONG_RUNNING_IT_DATABASE ? describe : describe.skip;

const GATE = 'llm.agent';
const DRAIN = { SHUTDOWN_DRAIN_SECONDS: '60' };
type Mode = 'standard' | 'deep_research';
const QUESTION: Record<Mode, string> = {
  standard: 'How many customers do we have?',
  deep_research: 'How many customers do we have and how many products are in each category?',
};

describeIf('Answers and a server that stops (#1405)', () => {
  jest.setTimeout(5 * 60_000);

  const world = new World();
  const processes: ApiProcess[] = [];
  const start = async (name: string, env?: NodeJS.ProcessEnv) => {
    const api = await world.start(`drain-${name}`, env);
    processes.push(api);
    return api;
  };

  beforeAll(async () => {
    await world.open();
    const api = await start('install');
    await api.ok({ method: 'POST', url: '/benchmarks/suites/knecta-fixture/install' });
    // The suite install is read the way `long-running.pg` reads it
    await settled(
      api,
      async () => {
        const row = await world.db.benchmarkSuiteInstall.findUnique({ where: { suiteKey: 'knecta-fixture' } });
        return row?.status === 'ready' ? { state: 'done', detail: '' } : { state: 'running', detail: row?.status ?? 'none' };
      },
      3 * 60_000,
    );
    await world.readFixture(api);
    await api.ok({ method: 'PATCH', url: `/ontologies/${world.fixture.ontologyId}`, body: { dataAgentEnabled: true } });
    await api.kill();
  }, 10 * 60_000);

  afterEach(async () => {
    await Promise.all(processes.splice(0).map((api) => api.kill()));
  });

  afterAll(async () => {
    await world.close();
  });

  /** A chat with a question, and the request that answers it, already held at the model. */
  async function ask(api: ApiProcess, mode: Mode) {
    const chat = await api.ok({
      method: 'POST',
      url: '/data-agent/chats',
      body: { name: `Ventas ${randomUUID().slice(0, 8)}`, ontologyId: world.fixture.ontologyId },
    });
    const sent = await api.ok({
      method: 'POST',
      url: `/data-agent/chats/${chat.id}/messages`,
      body: { content: QUESTION[mode], mode },
    });
    const id: string = sent.assistantMessage.id;
    let ended = false;
    const stream = api
      .request({ method: 'POST', url: `/data-agent/chats/${chat.id}/messages/${id}/stream` })
      .catch((error: Error) => ({ status: 0, body: error.message }) as unknown as Response)
      .finally(() => (ended = true));
    await api.reached(GATE);
    return { id, stream, ended: () => ended };
  }

  const message = (id: string) => world.db.dataChatMessage.findUniqueOrThrow({ where: { id } });
  const audits = async (targetId: string) =>
    (await world.db.auditEvent.findMany({ where: { targetId } })).map(({ action }) => action);
  const statusOf = (api: ApiProcess, url: string) => api.request({ method: 'GET', url }).then((res) => res.status);

  /** `/ready` answers 503 at once after the signal, `/live` goes on answering 200. */
  async function draining(api: ApiProcess) {
    const signalled = Date.now();
    await api.until('/ready to answer 503', async () => (await statusOf(api, '/health/ready')) === 503, 3_000);
    expect(Date.now() - signalled).toBeLessThan(3_000);
    expect(await statusOf(api, '/health/live')).toBe(200);
  }

  it.each(['standard', 'deep_research'] as const)(
    'a stop signal during a %s answer: the stream goes on to its end, the message is complete, then the process exits',
    async (mode) => {
      const api = await start(mode, DRAIN);
      expect(await statusOf(api, '/health/ready')).toBe(200);
      await api.hold(GATE);
      const first = await ask(api, mode);
      expect(await message(first.id)).toMatchObject({ status: 'generating', heartbeatFast: true });

      const stopped = api.stop();
      await draining(api);
      // An answer started while the process waits counts too
      const second = await ask(api, mode);
      // Well past the 3 seconds of a process that does not wait
      await sleep(5_000);
      expect([api.running, first.ended(), (await message(first.id)).status]).toEqual([true, false, 'generating']);

      await api.release(GATE);
      for (const answer of [first, second]) {
        const res = await answer.stream;
        expect(res.status).toBe(200);
        expect(res.body).toContain('"type":"message_complete"');
        expect((await message(answer.id)).status).toBe('complete');
      }
      const { code, afterMs } = await stopped;
      expect(code).toBe(143);
      // At least the 10 s that let a load balancer notice, and far below the limit of 60 s
      expect(afterMs).toBeGreaterThanOrEqual(10_000);
      expect(afterMs).toBeLessThan(45_000);
      expect(await audits(first.id)).toContain('data_agent.answer_completed');
      expect(await audits(first.id)).not.toContain('data_agent.answer_interrupted');
    },
  );

  it('the same for MCP ask_question', async () => {
    const api = await start('mcp', DRAIN);
    const headers = {
      authorization: `Bearer ${await world.mcpToken()}`,
      accept: 'application/json, text/event-stream',
    };
    const rpc = (body: object, extra: Record<string, string> = {}) =>
      api.request({ method: 'POST', url: '/data-agent/mcp', body: { jsonrpc: '2.0', ...body } }, { ...headers, ...extra });
    const init = await rpc({
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
    });
    expect(init.status).toBe(200);
    const session = { 'mcp-session-id': String(init.headers['mcp-session-id']) };

    await api.hold(GATE);
    let ended = false;
    const call = rpc(
      { id: 2, method: 'tools/call', params: { name: 'ask_question', arguments: { ontologyId: world.fixture.ontologyId, question: QUESTION.standard } } },
      session,
    ).finally(() => (ended = true));
    await api.reached(GATE);

    const stopped = api.stop();
    await draining(api);
    await sleep(5_000);
    expect([api.running, ended]).toEqual([true, false]);

    await api.release(GATE);
    const res = await call;
    const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
    expect(res.status).toBe(200);
    expect(text).toContain('"status":"complete"');
    expect((await stopped).code).toBe(143);
    const answer = await world.db.dataChatMessage.findFirstOrThrow({
      where: { role: 'assistant' },
      orderBy: { createdAt: 'desc' },
    });
    expect(answer.status).toBe('complete');
  });

  it('background jobs are given back at the signal, and an answer longer than the limit ends as interrupted', async () => {
    const api = await start('limit', { SHUTDOWN_DRAIN_SECONDS: '15' });
    // A background job, held in its middle
    const refresh = RESTART.find((row) => row.name === 'value index refresh')!;
    const ontology = await api.ok({
      method: 'POST',
      url: '/ontologies',
      body: { name: `Ventas ${randomUUID().slice(0, 8)}`, semanticModelId: world.fixture.semanticModelId },
    });
    const values = async () => refresh.read(api, { ontologyId: ontology.id }, world);
    await api.until('the new ontology', async () => (await api.ok({ method: 'GET', url: `/ontologies/${ontology.id}` })).status === 'ready');
    // The refresh that follows a build by itself: its row can come a moment after `ready`
    await api.until('the value index of the new ontology', async () => (await values()).state === 'done');
    await api.hold('columnStats');
    await api.ok({ method: 'POST', url: `/ontologies/${ontology.id}/values/refresh` });
    await api.reached('columnStats');
    expect(await world.db.ontologyValueRefresh.findUniqueOrThrow({ where: { ontologyId: ontology.id } })).toMatchObject({
      status: 'running',
      claimToken: expect.any(String),
    });
    await api.hold(GATE);
    const answer = await ask(api, 'standard');

    const stopped = api.stop();
    await draining(api);
    // Given back while the answer is still waited for: the row has no claim, so another process takes it at once
    const claim = async () => (await world.db.ontologyValueRefresh.findUniqueOrThrow({ where: { ontologyId: ontology.id } })).claimToken;
    await api.until('the job to be given back', async () => (await claim()) === null, 5_000);
    expect(api.running).toBe(true);
    expect((await message(answer.id)).status).toBe('generating');

    const { code, afterMs } = await stopped;
    expect(code).toBe(143);
    expect(afterMs).toBeGreaterThanOrEqual(15_000);
    expect(afterMs).toBeLessThan(21_000);
    expect(await message(answer.id)).toMatchObject({ status: 'failed', metadata: { error: 'interrupted' } });
    expect(await audits(answer.id)).toEqual(['data_agent.answer_interrupted']);
    expect(await world.db.dataChatMessage.count({ where: { status: 'generating' } })).toBe(0);
    await answer.stream;
  });

  it('without SHUTDOWN_DRAIN_SECONDS the process ends its answers and exits within 3 seconds, as before', async () => {
    const api = await start('no-drain');
    await api.hold(GATE);
    const answer = await ask(api, 'standard');

    const { code, afterMs } = await api.stop();

    expect(code).toBe(143);
    expect(afterMs).toBeLessThan(4_500);
    expect(await message(answer.id)).toMatchObject({ status: 'failed', metadata: { error: 'interrupted' } });
    expect(await audits(answer.id)).toEqual(['data_agent.answer_interrupted']);
    await answer.stream;
  });

  it('the answer of a process killed without a signal shows as interrupted within 30 seconds', async () => {
    const api = await start('killed');
    await start('watcher');
    await api.hold(GATE);
    const answer = await ask(api, 'standard');

    const killed = Date.now();
    await api.kill();
    await api.until('the sweep of the other process', async () => (await message(answer.id)).status !== 'generating', 45_000);
    const after = Date.now() - killed;

    process.stdout.write(`\nkilled process: the answer was interrupted after ${after} ms\n`);
    expect(after).toBeLessThan(30_000);
    expect(await message(answer.id)).toMatchObject({ status: 'failed', metadata: { error: 'interrupted' } });
    expect(await audits(answer.id)).toEqual(['data_agent.answer_interrupted']);
    await answer.stream;
  });

  it('a living process that is busy for 12 seconds loses no answer', async () => {
    const api = await start('busy');
    await start('busy-watcher');
    await api.hold(GATE);
    const answer = await ask(api, 'standard');

    // Nothing runs in the process, its heartbeat neither, while the other one sweeps every 5 s
    const blocked = api.busy(12_000);
    await sleep(11_500);
    const silentMs = Date.now() - (await message(answer.id)).heartbeatAt!.getTime();
    process.stdout.write(`\nbusy process: silent for ${silentMs} ms\n`);
    expect(silentMs).toBeGreaterThanOrEqual(11_000);
    await blocked;
    // A round of the other process's sweep after it, too
    await sleep(6_000);
    expect((await message(answer.id)).status).toBe('generating');

    await api.release(GATE);
    await answer.stream;
    expect((await message(answer.id)).status).toBe('complete');
  });
});
