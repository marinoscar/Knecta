import type { Span, SpanProcessor } from '@opentelemetry/sdk-trace';
import { redactUrl } from './redact-url';

/**
 * The attributes that hold a whole request address, stable and old names. The
 * query of an incoming request is on `url.query`, apart from `url.path`.
 */
const URL_ATTRIBUTES = ['http.url', 'http.target', 'url.full'] as const;

/**
 * Redacts the address of every span as it starts, whichever instrumentation
 * made it. The HTTP hook in `instrumentation.ts` sees HTTP spans only, and the
 * NestJS instrumentation puts the whole address on a span of its own (#880).
 * Register it before the processor that exports.
 */
export class RedactUrlSpanProcessor implements SpanProcessor {
  onStart(span: Span): void {
    for (const name of URL_ATTRIBUTES) {
      const url = span.attributes[name];
      if (typeof url !== 'string') continue;
      const redacted = redactUrl(url);
      if (redacted !== url) span.setAttribute(name, redacted);
    }

    const path = span.attributes['url.path'];
    const query = span.attributes['url.query'];
    if (typeof path !== 'string' || typeof query !== 'string') return;
    const address = `${path}?${query}`;
    const redacted = redactUrl(address);
    if (redacted !== address) span.setAttribute('url.query', redacted.slice(path.length + 1));
  }

  onEnd(): void {}

  async forceFlush(): Promise<void> {}

  async shutdown(): Promise<void> {}
}
