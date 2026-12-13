import { Injectable } from '@nestjs/common';

/**
 * Wall clock for the MCP module. Tests override it to move time without
 * fake timers (sessions expire by `expiresAt`, compared against `now()`).
 */
@Injectable()
export class McpClock {
  now(): Date {
    return new Date();
  }
}
