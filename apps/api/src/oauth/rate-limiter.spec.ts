import { InMemoryRateLimiter, clientIpOf } from './rate-limiter';

describe('InMemoryRateLimiter', () => {
  it('allows `limit` hits per window per key, then refuses until the window ends', () => {
    let now = 0;
    const limiter = new InMemoryRateLimiter(20, 3600_000, () => now);
    for (let i = 0; i < 20; i++) expect(limiter.hit('1.2.3.4').allowed).toBe(true);
    const refused = limiter.hit('1.2.3.4');
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(3600);
    expect(limiter.hit('5.6.7.8').allowed).toBe(true);
    now = 3600_000;
    expect(limiter.hit('1.2.3.4').allowed).toBe(true);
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
