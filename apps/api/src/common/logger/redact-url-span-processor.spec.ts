import { tracing } from '@opentelemetry/sdk-node';
import { REDACTED } from './redact-url';
import { RedactUrlSpanProcessor } from './redact-url-span-processor';

describe('RedactUrlSpanProcessor (#880)', () => {
  const callback = '/api/auth/google/callback';
  const query = 'code=4%2F0Ab&state=s3cret';
  const redactedQuery = `code=${REDACTED}&state=${REDACTED}`;

  /** The attributes the exporter receives for a span started with these. */
  function exported(attributes: Record<string, string>) {
    const exporter = new tracing.InMemorySpanExporter();
    const provider = new tracing.BasicTracerProvider({
      spanProcessors: [new RedactUrlSpanProcessor(), new tracing.SimpleSpanProcessor(exporter)],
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

  it('leaves other addresses and attributes alone', () => {
    const attributes = { 'http.url': '/api/ontologies?page=2', 'http.route': callback };
    expect(exported(attributes)).toEqual(attributes);
  });
});
