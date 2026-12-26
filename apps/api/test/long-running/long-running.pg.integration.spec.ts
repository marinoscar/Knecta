/**
 * #832 (epic #812): every long-running process survives a dropped connection
 * and a restart. The API processes are real (`src/main.ts`, over HTTP), on a
 * real PostgreSQL and Neo4j; the chat model, the embeddings and the object
 * storage are fakes, and no provider is called. A restart is a SIGKILL while
 * the work waits in its middle, the stored heartbeats moved past the stale
 * limit, and a new process. The table of processes is `processes.ts`.
 *
 * Opt-in: runs only when LONG_RUNNING_IT_DATABASE names a migrated, throwaway
 * database that nothing else uses (it is EMPTIED, and a sweep looks at every job
 * in it), with a user that can create databases and roles; NEO4J_*; BENCHMARK_DB_NAME names a
 * database the spec may create and drop.
 *   LONG_RUNNING_IT_DATABASE=long_running POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 \
 *   NEO4J_PASSWORD=... BENCHMARK_DB_NAME=knecta_benchmark_long_running_it \
 *     npx jest --config ./test/jest.config.js 'long-running\.pg'
 */
import type { ApiProcess } from './harness';
import {
  DISCONNECT,
  ONE_REQUEST,
  RESTART,
  settled,
  type LongProcess,
  type State,
} from './processes';
import { World } from './world';

const describeIf = process.env.LONG_RUNNING_IT_DATABASE ? describe : describe.skip;

/**
 * Waits until the case itself reads `running`. A call at the gate can be a late
 * one of another case, and a connection cut before the API has taken the request
 * starts nothing.
 */
async function running(api: ApiProcess, row: LongProcess, fx: any, world: World): Promise<void> {
  let last = 'nothing';
  await api
    .until(
      `${row.name} to run`,
      async () => {
        // A copy: `read` keeps the id it finds, which before the start can be that of older work
        const probe = { ...fx };
        const state = await row
          .read(api, probe, world)
          .catch((error: Error): State => ({ state: 'other', detail: error.message }));
        last = `${state.state}: ${state.detail}`;
        if (state.state !== 'running') return false;
        Object.assign(fx, probe);
        return true;
      },
      60_000
    )
    .catch((error: Error) => {
      throw new Error(`The work never ran. ${error.message}. Last read ${last}`);
    });
}

/** Starts the work, waits until it is in its middle, and cuts every connection to it. */
async function startAndDrop(
  api: ApiProcess,
  row: LongProcess,
  fx: any,
  world: World
): Promise<void> {
  await api.hold(row.gate);
  const cut = api.send(row.request(fx, world));
  const cuts = [cut];
  try {
    await api.reached(row.gate);
    await running(api, row, fx, world);
    if (row.watch) {
      const stream = api.send(await row.watch(api, fx, world));
      cuts.push(stream);
      // Time for the stream to open, so that there is one to cut
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  } catch (error) {
    await api.release(row.gate);
    const refused = await api.request(row.request(fx, world)).catch(() => null);
    throw new Error(
      `${(error as Error).message}. Asked again: ${refused?.status} ${JSON.stringify(refused?.body).slice(0, 500)}`
    );
  } finally {
    cuts.forEach((drop) => drop());
    await api.disarm(row.gate);
  }
}

/** As `toEqual`, with what was read in the message when the state is another one. */
function expectState(actual: State | undefined, state: State['state']) {
  expect(actual?.state === state ? state : `${actual?.state}: ${actual?.detail}`).toBe(state);
}

describeIf('Long-running work survives a dropped connection and a restart (#832)', () => {
  jest.setTimeout(10 * 60_000);

  const world = new World();
  const report = new Map<string, Record<string, string>>();
  const record = (name: string, kind: string, result: string) =>
    report.set(name, { ...report.get(name), [kind]: result });

  beforeAll(async () => {
    await world.open();
  });

  afterAll(async () => {
    const rows = [...report].map(
      ([name, r]) =>
        `${name} | ${r.disconnect ?? '-'} | ${r.restart ?? '-'} | ${r.again ?? '-'} | ${r.twoProcesses ?? '-'}`
    );
    process.stdout.write(
      `\nprocess | disconnect | restart | start again | two processes\n${rows.join('\n')}\n\n`
    );
    await world.close();
  });

  describe('a dropped connection changes nothing', () => {
    let api: ApiProcess;
    beforeAll(async () => {
      api = await world.start('disconnect');
    });
    afterAll(async () => {
      await api?.kill();
    });

    for (const row of DISCONNECT) {
      it(`${row.name} runs to its normal end`, async () => {
        record(row.name, 'disconnect', 'FAIL');
        const fx = await row.prepare(api, world);
        await startAndDrop(api, row, fx, world);
        expectState(await row.read(api, fx, world), 'running');
        await api.release(row.gate);
        const end = await settled(api, () => row.read(api, fx, world), 3 * 60_000);
        expectState(end, 'done');
        record(row.name, 'disconnect', 'pass');
        if (row.gate === 'suite.load') await world.readFixture(api);
      });
    }

    for (const { name, reason } of ONE_REQUEST) {
      it.skip(`${name}: no case applies: ${reason}`, () => undefined);
    }
  });

  const waves = [...new Set(RESTART.map((row) => row.wave ?? 1))].sort();
  describe.each(waves)('a restart in the middle (wave %i)', (wave) => {
    const rows = RESTART.filter((row) => (row.wave ?? 1) === wave);
    interface Outcome {
      /** What stopped the case before the restart. */
      error?: unknown;
      fx?: any;
      live?: State;
      after?: State;
      again?: { status: number; body: unknown };
    }
    const outcomes = new Map<LongProcess, Outcome>(rows.map((row) => [row, {}]));
    let types: string[] = [];

    beforeAll(async () => {
      const first = await world.start(`wave${wave}-killed`);
      // The suite of an earlier wave's cases is there already after the disconnect cases removed it
      if (
        !(await world.db.benchmarkSuiteInstall.findUnique({
          where: { suiteKey: 'knecta-fixture' },
        }))
      ) {
        await first.ok({ method: 'POST', url: '/benchmarks/suites/knecta-fixture/install' });
        await settled(first, () => DISCONNECT[0].read(first, {}, world), 3 * 60_000);
        await world.readFixture(first);
      }
      // Everything the cases need exists before anything is held
      for (const [row, outcome] of outcomes) {
        outcome.fx = await row.prepare(first, world).catch((error) => void (outcome.error = error));
      }
      for (const [row, outcome] of outcomes) {
        if (outcome.error) continue;
        await startAndDrop(first, row, outcome.fx, world).catch((error) => (outcome.error = error));
      }

      // A second process on the same database, while the first one is at work
      const together = rows.filter((row) => !row.na?.twoProcesses);
      if (together.length > 0) {
        const second = await world.start(`wave${wave}-second`);
        types = await second.sweep();
        for (const row of together) {
          const outcome = outcomes.get(row)!;
          if (!outcome.error) outcome.live = await row.read(second, outcome.fx, world);
        }
        await second.kill();
      }

      // The restart
      await first.kill();
      await world.age();
      const restarted = await world.start(`wave${wave}-restarted`);
      await restarted.sweep();
      for (const [row, outcome] of outcomes) {
        if (outcome.error) continue;
        outcome.after = await settled(restarted, () => row.read(restarted, outcome.fx, world));
      }
      for (const [row, outcome] of outcomes) {
        if (outcome.error || !row.again) continue;
        outcome.again = await row.again(restarted, outcome.fx, world);
        // Its end, so that the next case does not meet it
        if (outcome.again.status < 300)
          await settled(restarted, () =>
            row.read(
              restarted,
              { ...outcome.fx, id: undefined, runId: undefined, jobId: undefined },
              world
            )
          );
      }
      await restarted.kill();
    });

    const outcomeOf = (row: LongProcess) => {
      const outcome = outcomes.get(row)!;
      if (outcome.error) throw outcome.error;
      return outcome;
    };

    for (const row of rows) {
      it(`${row.name} is ${row.expected} after a restart`, () => {
        record(row.name, 'restart', 'FAIL');
        const { after } = outcomeOf(row);
        expectState(after, row.expected === 'resumed' ? 'done' : 'interrupted');
        record(row.name, 'restart', `pass (${row.expected})`);
      });

      if (row.again) {
        it(`${row.name} can be started again after the restart`, () => {
          record(row.name, 'again', 'FAIL');
          const { again } = outcomeOf(row);
          expect(
            again!.status < 300 ? 'accepted' : `${again!.status} ${JSON.stringify(again!.body)}`
          ).toBe('accepted');
          record(row.name, 'again', 'pass');
        });
      } else {
        record(row.name, 'again', 'n/a');
        it.skip(`${row.name}: starting again does not apply: ${row.na!.again}`, () => undefined);
      }

      if (row.na?.twoProcesses) {
        record(row.name, 'twoProcesses', 'n/a');
        it.skip(`${row.name}: two processes does not apply: ${row.na.twoProcesses}`, () =>
          undefined);
      } else {
        it(`${row.name} is not ended by a second process while it is live`, () => {
          record(row.name, 'twoProcesses', 'FAIL');
          const { live } = outcomeOf(row);
          expect(types.length).toBeGreaterThan(5);
          expectState(live, 'running');
          record(row.name, 'twoProcesses', 'pass');
        });
      }
    }
  });
});
