import { Logger } from '@nestjs/common';
import { CatalogListingCache, CatalogListingRef, DEFAULT_CATALOG_CACHE_OPTIONS } from '../catalog-listing-cache.service';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T = string[]>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Lets every pending promise callback run. */
const flush = () => new Promise<void>((resolve) => jest.requireActual('timers').setImmediate(resolve));

const ref = (connectionId: string, ...path: string[]): CatalogListingRef => ({ connectionId, version: 1, path });
const load = (items: string[] = ['a']) => jest.fn(async () => items);
const names = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`);

describe('CatalogListingCache (#640)', () => {
  let cache: CatalogListingCache;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    cache = new CatalogListingCache();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('keeps five minutes, four reads per connection and 60 seconds per read by default', () => {
    expect(DEFAULT_CATALOG_CACHE_OPTIONS).toEqual({
      ttlMs: 300_000,
      maxWeight: 200_000,
      maxReadsPerConnection: 4,
      maxReadMs: 60_000,
    });
  });

  describe('keeping listings', () => {
    it('serves a listing from memory until its time is over', async () => {
      cache.configure({ ttlMs: 1000 });
      const loader = load(['a']);

      await cache.read(ref('c1', 'tables'), loader);
      jest.advanceTimersByTime(999);
      await expect(cache.read(ref('c1', 'tables'), loader)).resolves.toEqual(['a']);
      expect(loader).toHaveBeenCalledTimes(1);
      expect(cache.peek(ref('c1', 'tables'))).toEqual(['a']);

      jest.advanceTimersByTime(1);
      expect(cache.peek(ref('c1', 'tables'))).toBeUndefined();
      expect(cache.stats()).toMatchObject({ listings: 0, weight: 0 });
      await cache.read(ref('c1', 'tables'), loader);
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it('reads again with refresh and keeps the new listing', async () => {
      await cache.read(ref('c1', 'tables'), load(['old']));

      await expect(cache.read(ref('c1', 'tables'), load(['new']), { refresh: true })).resolves.toEqual(['new']);
      expect(cache.peek(ref('c1', 'tables'))).toEqual(['new']);
      expect(cache.stats().listings).toBe(1);
    });

    it('does not serve a listing read before notBefore, and serves one read since (#1430)', async () => {
      await cache.read(ref('c1', 'tables'), load(['old']));
      jest.advanceTimersByTime(1000);
      const notBefore = Date.now();
      const loader = load(['new']);

      await expect(cache.read(ref('c1', 'tables'), loader, { notBefore })).resolves.toEqual(['new']);
      jest.advanceTimersByTime(1000);
      await expect(cache.read(ref('c1', 'tables'), loader, { notBefore })).resolves.toEqual(['new']);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('counts from when a read began: one that began before notBefore is not shared, and is not what is kept', async () => {
      const early = deferred();
      const first = cache.read(ref('c1', 'tables'), () => early.promise);
      jest.advanceTimersByTime(1000);

      await expect(cache.read(ref('c1', 'tables'), load(['new']), { notBefore: Date.now() })).resolves.toEqual(['new']);
      early.resolve(['old']);

      await expect(first).resolves.toEqual(['old']);
      expect(cache.peek(ref('c1', 'tables'))).toEqual(['new']);
      expect(cache.stats()).toMatchObject({ listings: 1, running: 0 });
    });

    it('keeps nothing of a read with store: false', async () => {
      const loader = load(['a']);

      await cache.read(ref('c1', 'columns'), loader, { store: false });
      await cache.read(ref('c1', 'columns'), loader, { store: false });

      expect(loader).toHaveBeenCalledTimes(2);
      expect(cache.stats()).toEqual({ listings: 0, weight: 0, running: 0, queued: 0 });
    });

    it('weighs a listing by its names plus ten and drops the least recently used one', async () => {
      cache.configure({ maxWeight: 30 });
      await cache.read(ref('c1', 'a'), load(names(5)));
      await cache.read(ref('c1', 'b'), load(names(5)));
      expect(cache.stats()).toMatchObject({ listings: 2, weight: 30 });

      // `a` is used again, so `b` is the one to go
      await cache.read(ref('c1', 'a'), load());
      await cache.read(ref('c1', 'c'), load(names(5)));

      expect(cache.peek(ref('c1', 'a'))).toHaveLength(5);
      expect(cache.peek(ref('c1', 'b'))).toBeUndefined();
      expect(cache.peek(ref('c1', 'c'))).toHaveLength(5);
      expect(cache.stats()).toMatchObject({ listings: 2, weight: 30 });
    });

    it('bounds empty listings too', async () => {
      cache.configure({ maxWeight: 25 });
      for (const n of ['a', 'b', 'c']) await cache.read(ref('c1', n), load([]));

      expect(cache.stats()).toMatchObject({ listings: 2, weight: 20 });
    });

    it('returns a listing larger than the bound without keeping it or dropping the others', async () => {
      cache.configure({ maxWeight: 30 });
      await cache.read(ref('c1', 'small'), load(['a']));

      await expect(cache.read(ref('c1', 'large'), load(names(21)))).resolves.toHaveLength(21);

      expect(cache.peek(ref('c1', 'large'))).toBeUndefined();
      expect(cache.peek(ref('c1', 'small'))).toEqual(['a']);
      expect(cache.stats()).toMatchObject({ listings: 1, weight: 11 });
    });

    it('does not serve a listing of another version of the connection', async () => {
      await cache.read(ref('c1', 'tables'), load(['old']));
      const changed = { connectionId: 'c1', version: 2, path: ['tables'] };

      expect(cache.peek(changed)).toBeUndefined();
      await expect(cache.read(changed, load(['new']))).resolves.toEqual(['new']);
    });

    it('keeps the parts of a path apart, whatever characters a name holds', async () => {
      await cache.read(ref('c1', 'a.b', 'c'), load(['first']));

      await expect(cache.read(ref('c1', 'a', 'b.c'), load(['second']))).resolves.toEqual(['second']);
      expect(cache.peek(ref('c1', 'a.b', 'c'))).toEqual(['first']);
      expect(cache.stats().listings).toBe(2);
    });

    it('keeps two connections with the same names apart', async () => {
      await cache.read(ref('c1', 'tables', 'db', 's'), load(['one']));
      await cache.read(ref('c2', 'tables', 'db', 's'), load(['two']));

      expect(cache.peek(ref('c1', 'tables', 'db', 's'))).toEqual(['one']);
      expect(cache.peek(ref('c2', 'tables', 'db', 's'))).toEqual(['two']);
      expect(cache.stats('c1').listings).toBe(1);
    });
  });

  describe('reads in flight', () => {
    it('reads once for callers that ask at the same time', async () => {
      const read = deferred();
      const loader = jest.fn(() => read.promise);
      const first = cache.read(ref('c1', 'tables'), loader);
      const second = cache.read(ref('c1', 'tables'), loader);

      read.resolve(['a']);

      await expect(first).resolves.toEqual(['a']);
      await expect(second).resolves.toEqual(['a']);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('runs at most four reads per connection, over all callers, and other connections go on', async () => {
      const reads = names(6).map(() => deferred());
      const loaders = reads.map((r) => jest.fn(() => r.promise));
      const all = loaders.map((l, i) => cache.read(ref('c1', `s${i}`), l));

      expect(loaders.filter((l) => l.mock.calls.length === 1)).toHaveLength(4);
      expect(cache.stats('c1')).toMatchObject({ running: 4, queued: 2 });
      await expect(cache.read(ref('c2', 's'), load(['other']))).resolves.toEqual(['other']);

      reads[0].resolve([]);
      await flush();
      expect(loaders[4]).toHaveBeenCalledTimes(1);
      expect(loaders[5]).not.toHaveBeenCalled();
      expect(cache.stats('c1')).toMatchObject({ running: 4, queued: 1 });

      reads.forEach((r) => r.resolve([]));
      await Promise.all(all);
      expect(cache.stats()).toMatchObject({ running: 0, queued: 0 });
    });

    it('does not start a queued read when every caller has left', async () => {
      cache.configure({ maxReadsPerConnection: 1 });
      const running = deferred();
      const first = cache.read(ref('c1', 'a'), () => running.promise);
      const loader = load();
      const one = new AbortController();
      const two = new AbortController();
      const left = [
        cache.read(ref('c1', 'b'), loader, { signal: one.signal }),
        cache.read(ref('c1', 'b'), loader, { signal: two.signal }),
      ].map((p) => expect(p).rejects.toThrow('gone'));

      one.abort(new Error('gone'));
      two.abort(new Error('gone'));
      await Promise.all(left);
      expect(cache.stats('c1')).toMatchObject({ running: 1, queued: 0 });

      running.resolve([]);
      await first;
      await flush();
      expect(loader).not.toHaveBeenCalled();
      // The dropped read is forgotten: the next caller reads
      await expect(cache.read(ref('c1', 'b'), loader)).resolves.toEqual(['a']);
    });

    it('keeps a queued read while one caller still waits', async () => {
      cache.configure({ maxReadsPerConnection: 1 });
      const running = deferred();
      void cache.read(ref('c1', 'a'), () => running.promise);
      const loader = load(['b']);
      const leaving = new AbortController();
      const gone = expect(cache.read(ref('c1', 'b'), loader, { signal: leaving.signal })).rejects.toThrow('gone');
      const staying = cache.read(ref('c1', 'b'), loader);

      leaving.abort(new Error('gone'));
      await gone;
      running.resolve([]);

      await expect(staying).resolves.toEqual(['b']);
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it('rejects a caller whose signal is already aborted without reading', async () => {
      const controller = new AbortController();
      controller.abort(new Error('gone'));
      const loader = load();

      await expect(cache.read(ref('c1', 'a'), loader, { signal: controller.signal })).rejects.toThrow('gone');
      expect(loader).not.toHaveBeenCalled();
    });

    it('keeps the result of a read that ends after its caller left', async () => {
      const read = deferred();
      const controller = new AbortController();
      const gone = expect(cache.read(ref('c1', 'a'), () => read.promise, { signal: controller.signal })).rejects.toThrow('gone');
      controller.abort(new Error('gone'));
      await gone;
      expect(cache.stats('c1').running).toBe(1);

      read.resolve(['late']);
      await flush();

      expect(cache.peek(ref('c1', 'a'))).toEqual(['late']);
      expect(cache.stats('c1').running).toBe(0);
    });

    it('gives the slot back after maxReadMs and ignores what comes later', async () => {
      cache.configure({ maxReadsPerConnection: 1, maxReadMs: 1000 });
      const hung = deferred();
      const first = expect(cache.read(ref('c1', 'a'), () => hung.promise)).rejects.toThrow('Catalog read timed out');
      const next = load(['b']);
      const second = cache.read(ref('c1', 'b'), next);

      await jest.advanceTimersByTimeAsync(999);
      expect(next).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);

      await first;
      await expect(second).resolves.toEqual(['b']);
      hung.resolve(['late']);
      await flush();
      expect(cache.peek(ref('c1', 'a'))).toBeUndefined();
      expect(cache.stats()).toMatchObject({ running: 0, queued: 0 });
    });

    it('does not keep a failure: the next caller reads again', async () => {
      await expect(cache.read(ref('c1', 'a'), async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
      expect(cache.stats()).toEqual({ listings: 0, weight: 0, running: 0, queued: 0 });

      await expect(cache.read(ref('c1', 'a'), load(['a']))).resolves.toEqual(['a']);
    });

    it('turns a loader that throws at once into a rejection and frees the slot', async () => {
      const loader = (): Promise<string[]> => {
        throw new Error('sync');
      };

      await expect(cache.read(ref('c1', 'a'), loader)).rejects.toThrow('sync');
      expect(cache.stats()).toMatchObject({ running: 0, queued: 0 });
    });

    it('keeps the old listing when a refresh fails', async () => {
      await cache.read(ref('c1', 'a'), load(['old']));

      await expect(
        cache.read(ref('c1', 'a'), async () => Promise.reject(new Error('boom')), { refresh: true }),
      ).rejects.toThrow('boom');

      expect(cache.peek(ref('c1', 'a'))).toEqual(['old']);
    });
  });

  describe('eviction', () => {
    it('drops the listings of one connection only', async () => {
      await cache.read(ref('c1', 'a'), load(['a']));
      await cache.read(ref('c1', 'b'), load(['b']));
      await cache.read(ref('c2', 'a'), load(['c']));

      cache.evict('c1');

      expect(cache.peek(ref('c1', 'a'))).toBeUndefined();
      expect(cache.peek(ref('c1', 'b'))).toBeUndefined();
      expect(cache.peek(ref('c2', 'a'))).toEqual(['c']);
      expect(cache.stats()).toMatchObject({ listings: 1, weight: 11 });
    });

    it('does not keep what a read in flight brings, and a later caller reads anew', async () => {
      const stale = deferred();
      const first = cache.read(ref('c1', 'a'), () => stale.promise);

      cache.evict('c1');
      const fresh = load(['new']);
      await expect(cache.read(ref('c1', 'a'), fresh)).resolves.toEqual(['new']);
      expect(fresh).toHaveBeenCalledTimes(1);

      stale.resolve(['stale']);
      // Its caller still gets an answer, but the newer listing stays
      await expect(first).resolves.toEqual(['stale']);
      expect(cache.peek(ref('c1', 'a'))).toEqual(['new']);
    });

    it('keeps nothing of a read in flight when nothing replaces it', async () => {
      const stale = deferred();
      const first = cache.read(ref('c1', 'a'), () => stale.promise);

      cache.evict('c1');
      stale.resolve(['stale']);
      await first;

      expect(cache.peek(ref('c1', 'a'))).toBeUndefined();
      expect(cache.stats()).toEqual({ listings: 0, weight: 0, running: 0, queued: 0 });
    });
  });
});
