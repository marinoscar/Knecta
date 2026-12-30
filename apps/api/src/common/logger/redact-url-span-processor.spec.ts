import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { REDACTED } from './redact-url';
import { RedactUrlSpanProcessor } from './redact-url-span-processor';

describe('RedactUrlSpanProcessor (#880)', () => {
  const callback = '/api/auth/google/callback';
  const query = 'code=4%2F0Ab&state=s3cret';
  const redactedQuery = `code=${REDACTED}&state=${REDACTED}`;

  /** The attributes the exporter receives for a span started with these. */
  function exported(attributes: Record<string, string>) {
    const exporter = new InMemorySpanExporter();
    const provider = new TracerProvider({
      spanProcessors: [new RedactUrlSpanProcessor(), new SimpleSpanProcessor({ exporter })],
    });
    provider.getTracer('test').startSpan('request', { attributes }).end();
    return exporter.getFinishedSpans()[0].attributes;
  }

  it('redacts the sign-in callback in every address attribute', () => {
    expect(
      exported({
        'http.url': `http://localhost${callback}?${query}`,
        'http.target': `${callback}?${query}`,
        // The NestJS instrumentation puts a path here.
        'url.full': `${callback}?${query}`,
      }),
    ).toEqual({
      'http.url': `http://localhost${callback}?${redactedQuery}`,
      'http.target': `${callback}?${redactedQuery}`,
      'url.full': `${callback}?${redactedQuery}`,
    });
  });

  // What instrumentation-http puts on an incoming request.
  it('redacts url.query by the path of the request', () => {
    expect(exported({ 'url.path': callback, 'url.query': query })).toEqual({
      'url.path': callback,
      'url.query': redactedQuery,
    });
    expect(exported({ 'url.path': '/api/groups', 'url.query': 'q=ana+maria&page=2' })).toEqual({
      'url.path': '/api/groups',
      'url.query': `q=${REDACTED}&page=2`,
    });
  });

  it('leaves the query of another path alone', () => {
    const attributes = { 'url.path': '/api/ontologies', 'url.query': 'page=2&q=x' };
    expect(exported(attributes)).toEqual(attributes);
  });

  it('leaves other addresses and attributes alone', () => {
    const attributes = { 'http.url': '/api/ontologies?page=2', 'http.route': callback };
    expect(exported(attributes)).toEqual(attributes);
  });
});
