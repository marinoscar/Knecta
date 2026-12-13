import { Injectable, Logger } from '@nestjs/common';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';

/** MCP settings this module reads (contract §3), after defaults and clamping */
export interface McpRuntimeSettings {
  sessionIdleMinutes: number;
  askQuestionTimeoutSeconds: number;
}

export const MCP_DEFAULT_SESSION_IDLE_MINUTES = 30;
export const MCP_DEFAULT_ASK_TIMEOUT_SECONDS = 120;
/** Stays under Claude's 240 s tool-call limit (contract §10.6) */
export const MCP_MAX_ASK_TIMEOUT_SECONDS = 220;
const MAX_SESSION_IDLE_MINUTES = 24 * 60;

function clampNumber(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * Reads the `mcp` block of the system settings defensively: the block is
 * optional, and an unreadable settings row falls back to the defaults.
 */
@Injectable()
export class McpSettingsService {
  private readonly logger = new Logger(McpSettingsService.name);

  constructor(private readonly systemSettingsService: SystemSettingsService) {}

  async get(): Promise<McpRuntimeSettings> {
    let mcp: Record<string, unknown> | undefined;
    try {
      const settings = (await this.systemSettingsService.getSettings()) as {
        mcp?: Record<string, unknown>;
      };
      mcp = settings?.mcp;
    } catch (error) {
      this.logger.warn('Could not read system settings; using MCP defaults');
    }
    return {
      sessionIdleMinutes: clampNumber(
        mcp?.sessionIdleMinutes,
        MCP_DEFAULT_SESSION_IDLE_MINUTES,
        1,
        MAX_SESSION_IDLE_MINUTES,
      ),
      askQuestionTimeoutSeconds: clampNumber(
        mcp?.askQuestionTimeoutSeconds,
        MCP_DEFAULT_ASK_TIMEOUT_SECONDS,
        1,
        MCP_MAX_ASK_TIMEOUT_SECONDS,
      ),
    };
  }
}
