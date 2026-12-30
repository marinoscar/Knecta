import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import {
  envDetector,
  hostDetector,
  processDetector,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
  SEMRESATTRS_DEPLOYMENT_ENVIRONMENT,
} from '@opentelemetry/semantic-conventions';
import { diag, DiagConsoleLogger, DiagLogLevel } from '@opentelemetry/api';
import { redactUrl } from './common/logger/redact-url';
import { RedactUrlSpanProcessor } from './common/logger/redact-url-span-processor';
import { beforeExit } from './common/shutdown';

// Enable OTEL diagnostics in development
if (process.env.NODE_ENV === 'development' && process.env.OTEL_DEBUG === 'true') {
  diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.INFO);
}

const isOtelEnabled = process.env.OTEL_ENABLED === 'true';

export function initializeOtel(): NodeSDK | null {
  if (!isOtelEnabled) {
    console.log('OpenTelemetry disabled (OTEL_ENABLED !== true)');
    return null;
  }

  const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318';
  const serviceName = process.env.OTEL_SERVICE_NAME || 'enterprise-app-api';

  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: serviceName,
    [ATTR_SERVICE_VERSION]: process.env.npm_package_version || '0.0.1',
    [SEMRESATTRS_DEPLOYMENT_ENVIRONMENT]: process.env.NODE_ENV || 'development',
  });

  const sdk = new NodeSDK({
    resource,
    // The SDK's own default also adds `os.*` and a random `service.instance.id`.
    // OTEL_NODE_RESOURCE_DETECTORS, when set, still decides.
    resourceDetectors: process.env.OTEL_NODE_RESOURCE_DETECTORS
      ? undefined
      : [envDetector, processDetector, hostDetector],
    // Addresses are redacted before a span reaches the exporter.
    spanProcessors: [
      new RedactUrlSpanProcessor(),
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }),
      }),
    ],
    metricReaders: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({
          url: `${endpoint}/v1/metrics`,
        }),
        exportIntervalMillis: 60000, // Export every 60 seconds
      }),
    ],
    instrumentations: [
      getNodeAutoInstrumentations({
        // Customize instrumentations
        '@opentelemetry/instrumentation-http': {
          // Search text in a query string never reaches a trace (BO.8).
          requestHook: (span, request) => {
            const url = 'url' in request ? request.url : undefined;
            if (!url) return;
            const redacted = redactUrl(url);
            if (redacted === url) return;
            span.setAttribute('url.query', redacted.slice(redacted.indexOf('?') + 1));
          },
          ignoreIncomingRequestHook: (request) => {
            const url = request.url || '';
            return url.includes('/api/health/live') || url.includes('/api/health/ready');
          },
        },
        // Never prompts or answers on a span, whatever the environment says.
        '@opentelemetry/instrumentation-openai': {
          captureContent: 'no_content',
        },
        '@opentelemetry/instrumentation-fs': {
          enabled: false, // Disable noisy FS instrumentation
        },
      }),
    ],
  });

  sdk.start();

  console.log(`OpenTelemetry initialized - exporting to ${endpoint}`);

  // Graceful shutdown: the last spans are sent before the process exits
  beforeExit(
    () =>
      sdk.shutdown()
        .then(() => console.log('OpenTelemetry SDK shut down'))
        .catch((err) => console.error('Error shutting down OTEL SDK', err)),
    { exitCode: 0 },
  );

  return sdk;
}

// Initialize immediately when this module is loaded
const sdk = initializeOtel();

export { sdk };
