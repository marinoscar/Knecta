import { Injectable } from '@nestjs/common';
import { metrics, Counter, UpDownCounter } from '@opentelemetry/api';

export type McpToolOutcome =
  | 'success'
  | 'partial'
  | 'error'
  | 'insufficient_scope'
  | 'forbidden'
  | 'not_found';

/**
 * OpenTelemetry metrics for the MCP endpoint (meter `knecta.mcp`, contract §6).
 * Without a registered meter provider the API returns no-op instruments.
 */
@Injectable()
export class McpMetricsService {
  private readonly sessionsActive: UpDownCounter;
  private readonly sessionsCreated: Counter;
  private readonly sessionsExpired: Counter;
  private readonly toolCalls: Counter;

  constructor() {
    const meter = metrics.getMeter('knecta.mcp');
    this.sessionsActive = meter.createUpDownCounter('mcp.sessions.active', {
      description: 'Live MCP sessions',
    });
    this.sessionsCreated = meter.createCounter('mcp.sessions.created', {
      description: 'MCP sessions created',
    });
    this.sessionsExpired = meter.createCounter('mcp.sessions.expired', {
      description: 'MCP sessions ended by the idle timeout',
    });
    this.toolCalls = meter.createCounter('mcp.tool.calls', {
      description: 'MCP tool calls by tool and outcome',
    });
  }

  sessionCreated(): void {
    this.sessionsCreated.add(1);
    this.sessionsActive.add(1);
  }

  sessionsEnded(count: number, expired: boolean): void {
    if (count <= 0) return;
    this.sessionsActive.add(-count);
    if (expired) this.sessionsExpired.add(count);
  }

  /** Seeds the active gauge with sessions that were live before a restart */
  seedActive(count: number): void {
    if (count > 0) this.sessionsActive.add(count);
  }

  toolCalled(tool: string, outcome: McpToolOutcome): void {
    this.toolCalls.add(1, { tool, outcome });
  }
}
