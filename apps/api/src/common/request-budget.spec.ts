import { Controller, Get } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { WarehouseConnectionPool, type PoolTarget } from '../connections/pool/warehouse-connection-pool.service';
import type { WarehouseSession } from '../connections/drivers';
import { CatalogListingCache } from '../connections/catalog-cache/catalog-listing-cache.service';
import { RequestBudget } from './decorators/request-budget.decorator';
import { HttpExceptionFilter } from './filters/http-exception.filter';
import { RequestBudgetInterceptor } from './interceptors/request-budget.interceptor';
import {
  RequestTimedOutException,
  budgetCallOptions,
  commitWithinBudget,
  onBudgetEnd,
  outsideRequestBudget,
  requestBudgetSignal,
  runWithRequestBudget,
  statementTimeoutSeconds,
  throwIfBudgetEnded,
  transactionLimits,
  waitWithinBudget,
} from './request-budget';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const forever = () => new Promise<never>(() => undefined);

describe('request budget', () => {
  it('gives the result of a handler that ends in time', async () => {
    await expect(runWithRequestBudget(1000, async () => 7)).resolves.toBe(7);
    await expect(runWithRequestBudget(1000, async () => Promise.reject(new Error('no')))).rejects.toThrow('no');
  });

  it('ends a handler that hangs, and aborts its signal', async () => {
    let signal: AbortSignal | undefined;
    const stop = jest.fn();
    await expect(
      runWithRequestBudget(20, () => {
        signal = requestBudgetSignal();
        onBudgetEnd(stop);
        return forever();
      }),
    ).rejects.toBeInstanceOf(RequestTimedOutException);
    expect(signal?.aborted).toBe(true);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('refuses a write, and any new work, once the 504 is out', async () => {
    const write = jest.fn(async () => undefined);
    let refused: unknown;
    let done!: () => void;
    const unwound = new Promise<void>((resolve) => (done = resolve));
    await expect(
      runWithRequestBudget(10, async () => {
        await sleep(30);
        expect(() => throwIfBudgetEnded()).toThrow(RequestTimedOutException);
        expect(() => budgetCallOptions()).toThrow(RequestTimedOutException);
        await commitWithinBudget(write).catch((e) => (refused = e));
        done();
      }),
    ).rejects.toBeInstanceOf(RequestTimedOutException);
    await unwound;
    expect(refused).toBeInstanceOf(RequestTimedOutException);
    expect(write).not.toHaveBeenCalled();
  });

  it('never sends the 504 once a write has started', async () => {
    await expect(
      runWithRequestBudget(20, async () => {
        const saved = await commitWithinBudget(async () => {
          await sleep(50);
          return 'saved';
        });
        await sleep(20);
        return saved;
      }),
    ).resolves.toBe('saved');
  });

  it('counts a write that was rolled back as none', async () => {
    await expect(
      runWithRequestBudget(20, async () => {
        await commitWithinBudget(async () => Promise.reject(new Error('rolled back'))).catch(() => undefined);
        return forever();
      }),
    ).rejects.toBeInstanceOf(RequestTimedOutException);
  });

  it('leaves alone what the handler started in the background, and what runs outside', async () => {
    let background!: Promise<AbortSignal | undefined>;
    await runWithRequestBudget(20, async () => {
      background = sleep(40).then(() => requestBudgetSignal());
      expect(outsideRequestBudget(() => requestBudgetSignal())).toBeUndefined();
    });
    await expect(background).resolves.toBeUndefined();
  });

  it('waits for shared work until the budget ends', async () => {
    await expect(
      runWithRequestBudget(30, async () => {
        await commitWithinBudget(async () => undefined);
        await waitWithinBudget(forever());
        return 'answered';
      }),
    ).resolves.toBe('answered');
  });

  it('shortens the limits of a statement and of a transaction only inside a request', async () => {
    const limits = { timeout: 60_000, maxWait: 10_000 };
    expect(statementTimeoutSeconds(300)).toBe(300);
    expect(transactionLimits(limits)).toBe(limits);
    expect(budgetCallOptions()).toEqual([]);
    await runWithRequestBudget(1000, async () => {
      expect(statementTimeoutSeconds(300)).toBe(45);
      expect(statementTimeoutSeconds(30)).toBe(30);
      const inRequest = transactionLimits(limits);
      expect(inRequest.maxWait + inRequest.timeout).toBeLessThanOrEqual(62_000);
      expect(budgetCallOptions()).toEqual([{ signal: requestBudgetSignal() }]);
    });
  });

  describe('in the session pool', () => {
    class FakePool extends WarehouseConnectionPool {
      sessions: (WarehouseSession & { cancel: jest.Mock })[] = [];
      protected async openSession(): Promise<WarehouseSession> {
        const session: any = {
          query: jest.fn(forever),
          validate: jest.fn(),
          isAlive: jest.fn(async () => true),
          close: jest.fn(async () => undefined),
          cancel: jest.fn(async () => undefined),
        };
        this.sessions.push(session);
        return session;
      }
    }
    const target = { connectionId: 'c1', dbType: 'postgresql', params: {} } as unknown as PoolTarget;

    it('cancels the statement and never reuses the session', async () => {
      const pool = new FakePool();
      await expect(
        runWithRequestBudget(20, () => pool.withSession(target, (s) => s.query('SELECT 1', 1))),
      ).rejects.toBeInstanceOf(RequestTimedOutException);
      expect(pool.sessions[0].cancel).toHaveBeenCalledTimes(1);
      expect(pool.stats('c1')).toEqual({ idle: 0, inUse: 0, keys: 0 });
      await pool.withSession(target, async () => undefined);
      expect(pool.sessions).toHaveLength(2);
      await pool.onModuleDestroy();
    });

    it('a request that waited for a session leaves the queue to the others', async () => {
      const pool = new FakePool();
      pool.configure({ maxPerKey: 1 });
      let release!: () => void;
      const held = pool.withSession(target, () => new Promise<void>((resolve) => (release = resolve)));
      await sleep(5);
      await expect(runWithRequestBudget(20, () => pool.withSession(target, async () => 'late'))).rejects.toBeInstanceOf(RequestTimedOutException);
      const next = pool.withSession(target, async () => 'mine');
      release();
      await held;
      expect((await next).value).toBe('mine');
      expect(pool.stats('c1')).toMatchObject({ idle: 1, inUse: 0 });
      await pool.onModuleDestroy();
    });
  });

  it('a shared catalog read goes on for the next caller', async () => {
    const cache = new CatalogListingCache();
    const load = jest.fn(async () => {
      await sleep(40);
      throwIfBudgetEnded();
      return ['clientes'];
    });
    const ref = { connectionId: 'c1', version: 1, path: ['tables'] } as any;
    await expect(runWithRequestBudget(10, () => cache.read(ref, load))).rejects.toBeInstanceOf(RequestTimedOutException);
    await expect(cache.read(ref, load)).resolves.toEqual(['clientes']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('answers 504 REQUEST_TIMED_OUT over HTTP', async () => {
    @Controller()
    class SlowController {
      @Get('slow')
      @RequestBudget()
      slow() {
        return forever();
      }

      @Get('fast')
      @RequestBudget()
      fast() {
        return { ok: true };
      }
    }
    const limit = RequestBudgetInterceptor.limitMs;
    RequestBudgetInterceptor.limitMs = 30;
    const module = await Test.createTestingModule({ controllers: [SlowController] }).compile();
    const app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { logger: false });
    app.useGlobalFilters(new HttpExceptionFilter());
    try {
      await app.init();
      await app.getHttpAdapter().getInstance().ready();
      const slow = await app.inject({ method: 'GET', url: '/slow' });
      expect(slow.statusCode).toBe(504);
      expect(slow.json()).toMatchObject({ statusCode: 504, code: 'REQUEST_TIMED_OUT', message: expect.stringContaining('Nothing was changed') });
      const fast = await app.inject({ method: 'GET', url: '/fast' });
      expect(fast.json()).toEqual({ ok: true });
    } finally {
      RequestBudgetInterceptor.limitMs = limit;
      await app.close();
    }
  });
});
