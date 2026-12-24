import { Module, NestModule } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { applyLargeBodyLimit } from './large-body';

/**
 * Applies `@AcceptsLargeBody()`. Nest has no body limit per route, so a
 * Fastify hook sets it as the routes are added. `configure` runs before that,
 * in the server and in the integration tests alike.
 */
@Module({})
export class LargeBodyModule implements NestModule {
  constructor(private readonly host: HttpAdapterHost) {}

  configure(): void {
    this.host.httpAdapter?.getInstance()?.addHook?.('onRoute', applyLargeBodyLimit);
  }
}
