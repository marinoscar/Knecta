import { bindSharedLimitStore } from '../common/shared-limits/shared-limit-store';
import { MemorySharedLimitStore } from '../../test/helpers/memory-limit-store';
import { RateLimiter, clientIpOf } from './rate-limiter';

describe('RateLimiter', () => {
  const store = new MemorySharedLimitStore();
  let now = 0;
  beforeEach(() => {
    now = 0;
    store.now = () => now;
    bindSharedLimitStore(store);
  });

  it('allows `limit` hits per window per key, then refuses until the window ends', async () => {
    const limiter = new RateLimiter('spec', 20, 3600_000);
    for (let i = 0; i < 20; i++) expect((await limiter.hit('1.2.3.4')).allowed).toBe(true);
    const refused = await limiter.hit('1.2.3.4');
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(3600);
    expect((await limiter.hit('5.6.7.8')).allowed).toBe(true);
    now = 3600_000;
    expect((await limiter.hit('1.2.3.4')).allowed).toBe(true);
  });

  it('counts limiters of different names apart, and two of one name together', async () => {
    const a = new RateLimiter('a', 1, 60_000);
    expect((await a.hit('u')).allowed).toBe(true);
    expect((await new RateLimiter('b', 1, 60_000).hit('u')).allowed).toBe(true);
    expect((await new RateLimiter('a', 1, 60_000).hit('u')).allowed).toBe(false);
  });

  it('fails when the store cannot count: nothing is let through', async () => {
    jest.spyOn(store, 'hit').mockRejectedValueOnce(new Error('down'));
    await expect(new RateLimiter('spec', 20, 60_000).hit('u')).rejects.toThrow('down');
  });
});

describe('clientIpOf', () => {
  it('uses a public socket address as is', () => {
    expect(clientIpOf({ ip: '8.8.8.8', headers: { 'x-forwarded-for': '1.1.1.1' } })).toBe('8.8.8.8');
  });

  it('behind a private proxy, takes the right-most public X-Forwarded-For entry', () => {
    expect(
      clientIpOf({ ip: '172.18.0.3', headers: { 'x-forwarded-for': '9.9.9.9, 8.8.4.4, 172.18.0.1' } }),
    ).toBe('8.8.4.4');
  });

  it('falls back to X-Real-IP, then the socket address', () => {
    expect(clientIpOf({ ip: '127.0.0.1', headers: { 'x-real-ip': '10.0.0.2' } })).toBe('10.0.0.2');
    expect(clientIpOf({ ip: '127.0.0.1', headers: {} })).toBe('127.0.0.1');
  });
});
