import { FASTIFY_LOGGER_OPTIONS, REDACTED, redactUrl } from './redact-url';

describe('redactUrl (BO.8)', () => {
  const base = '/api/ontologies/66666666-6666-4666-8666-666666666666/business/search';

  it('redacts q on the business search path and keeps the other parameters', () => {
    expect(redactUrl(`${base}?q=what%20do%20we%20produce&types=concept,kpi&limit=5`)).toBe(
      `${base}?q=${REDACTED}&types=concept,kpi&limit=5`,
    );
    expect(redactUrl(`${base}?limit=5&q=wells`)).toBe(`${base}?limit=5&q=${REDACTED}`);
    expect(redactUrl(`${base}/?q=wells`)).toBe(`${base}/?q=${REDACTED}`);
  });

  it('redacts every q, an encoded parameter name and a valueless q', () => {
    expect(redactUrl(`${base}?q=a&q=b`)).toBe(`${base}?q=${REDACTED}&q=${REDACTED}`);
    expect(redactUrl(`${base}?%71=secret`)).toBe(`${base}?%71=${REDACTED}`);
    expect(redactUrl(`${base}?q`)).toBe(`${base}?q=${REDACTED}`);
  });

  it('leaves other URLs unchanged', () => {
    expect(redactUrl('/api/ontologies?q=x')).toBe('/api/ontologies?q=x');
    expect(redactUrl('/api/ontologies/1/business/concepts/Well')).toBe('/api/ontologies/1/business/concepts/Well');
    expect(redactUrl(base)).toBe(base);
    expect(redactUrl(undefined)).toBe('');
  });

  it('the Fastify request serializer redacts the URL', () => {
    const out = FASTIFY_LOGGER_OPTIONS.serializers.req({
      method: 'GET',
      url: `${base}?q=secret%20words`,
      host: 'localhost',
      socket: { remoteAddress: '127.0.0.1', remotePort: 5555 },
    });
    expect(out).toEqual({ method: 'GET', url: `${base}?q=${REDACTED}`, host: 'localhost', remoteAddress: '127.0.0.1', remotePort: 5555 });
    expect(JSON.stringify(out)).not.toContain('secret');
  });
});
