import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { McpMetricsService } from './mcp-metrics.service';

describe('McpMetricsService', () => {
  let exporter: InMemoryMetricExporter;
  let reader: PeriodicExportingMetricReader;
  let provider: MeterProvider;

  beforeAll(() => {
    exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 60_000 });
    provider = new MeterProvider({ readers: [reader] });
    metrics.setGlobalMeterProvider(provider);
  });

  afterAll(async () => {
    await provider.shutdown();
    metrics.disable();
  });

  it('exports session and tool-call metrics on meter knecta.mcp', async () => {
    const service = new McpMetricsService();
    service.seedActive(2);
    service.sessionCreated();
    service.sessionCreated();
    service.sessionsEnded(1, true);
    service.sessionsEnded(1, false);
    service.toolCalled('list_ontologies', 'success');
    service.toolCalled('ask_question', 'partial');

    await reader.forceFlush();
    const scope = exporter
      .getMetrics()
      .flatMap((m) => m.scopeMetrics)
      .find((s) => s.scope.name === 'knecta.mcp');
    expect(scope).toBeDefined();
    const byName = new Map(scope!.metrics.map((m) => [m.descriptor.name, m]));
    const value = (name: string) =>
      byName.get(name)!.dataPoints.reduce((sum, p) => sum + (p.value as number), 0);

    expect(value('mcp.sessions.active')).toBe(2);
    expect(value('mcp.sessions.created')).toBe(2);
    expect(value('mcp.sessions.expired')).toBe(1);
    const calls = byName.get('mcp.tool.calls')!.dataPoints;
    expect(calls.map((p) => p.attributes)).toEqual(
      expect.arrayContaining([
        { tool: 'list_ontologies', outcome: 'success' },
        { tool: 'ask_question', outcome: 'partial' },
      ]),
    );
  });
});
