import { RouteConfig } from '@nestjs/platform-fastify';

/**
 * SMC.7 (#642): largest body of a route that carries a generation context.
 * Every other route keeps the default of Fastify (1 MB). A transport limit
 * only: the context itself has no limit. `infra/nginx/nginx.conf` allows the
 * same size on the same routes: change both together.
 */
export const LARGE_BODY_LIMIT = 20 * 1024 * 1024;

export const LARGE_BODY_DESCRIPTION = 'The context has no length limit; the request body is at most 20 MB (transport limit).';
export const LARGE_BODY_413 = 'PAYLOAD_TOO_LARGE: the request body is over the 20 MB transport limit';

/**
 * SCE.3 (#1337): largest body of a route that takes a context file: 50 MB and
 * what multipart adds. nginx has a location of its own for it, with the same size.
 */
export const CONTEXT_FILE_BODY_LIMIT = 52 * 1024 * 1024;

/** Marks a route whose body may be up to `limit` bytes, or else `LARGE_BODY_LIMIT` (`LargeBodyModule` applies it). */
export const AcceptsLargeBody = (limit?: number) => RouteConfig({ largeBody: limit ?? true });

/** `onRoute` hook of Fastify: raises the body limit of a marked route. */
export function applyLargeBodyLimit(route: { config?: unknown; bodyLimit?: number }): void {
  const largeBody = (route.config as { largeBody?: unknown } | undefined)?.largeBody;
  if (largeBody === true) route.bodyLimit = LARGE_BODY_LIMIT;
  else if (typeof largeBody === 'number') route.bodyLimit = largeBody;
}
