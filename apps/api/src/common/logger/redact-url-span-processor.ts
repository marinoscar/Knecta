import type { tracing } from '@opentelemetry/sdk-node';
import { redactUrl } from './redact-url';

/** The attributes that hold a request address, old and stable names. */
const URL_ATTRIBUTES = ['http.url', 'http.target', 'url.full'] as const;

/**
 * Redacts the address of every span as it starts, whichever instrumentation
 * made it. The HTTP hook in `instrumentation.ts` sees HTTP spans only, and the
 * NestJS instrumentation puts the whole address on a span of its own (#880).
 * Register it before the processor that exports.
 */
export class RedactUrlSpanProcessor implements tracing.SpanProcessor {
  onStart(span: tracing.Span): void {
    for (const name of URL_ATTRIBUTES) {
      const url = span.attributes[name];
      if (typeof url !== 'string') continue;
      const redacted = redactUrl(url);
      if (redacted !== url) span.setAttribute(name, redacted);
    }
  }

  onEnd(): void {}

  async forceFlush(): Promise<void> {}

  async shutdown(): Promise<void> {}
}
