import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { McpSessionsService } from './mcp-sessions.service';

export const MCP_SESSION_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

/** Expires idle MCP sessions every 5 minutes */
@Injectable()
export class McpSessionsSweepTask {
  private readonly logger = new Logger(McpSessionsSweepTask.name);

  constructor(private readonly sessions: McpSessionsService) {}

  @Interval('mcp-session-sweep', MCP_SESSION_SWEEP_INTERVAL_MS)
  async handleInterval(): Promise<void> {
    try {
      const { expired, deleted } = await this.sessions.sweep();
      if (expired || deleted) {
        this.logger.log(
          `MCP session sweep: ${expired} expired, ${deleted} deleted`,
        );
      }
    } catch (error) {
      this.logger.warn('MCP session sweep failed');
    }
  }
}
