import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { SwaggerModule } from '@nestjs/swagger';
import { ApiDocsService } from './api-docs.service';
import { buildOpenApiDocument } from './openapi-document';
import { CONTENT_SECURITY_POLICY, loadReferenceAssets, REFERENCE_HTML, REFERENCE_PATH } from './reference-page';

/**
 * Routes of the API reference: /api/docs and everything under it,
 * /api/docs-json, /api/docs-yaml and /api/openapi.*.
 */
const API_DOCS_ROUTE = /^\/api\/(docs|openapi)([/.*-]|$)/;

/**
 * Serves the API reference and the OpenAPI document, and answers 404 for all
 * of them while `apiDocs.enabled` is off (#808). Call it before `app.init()`.
 *
 * The gate looks at the route the router matched, not at the request URL, so
 * an encoded or otherwise unusual spelling of an address cannot pass it.
 */
export function setupApiDocs(app: NestFastifyApplication): void {
  const apiDocs = app.get(ApiDocsService, { strict: false });

  const fastify = app.getHttpAdapter().getInstance();

  fastify.addHook('onRequest', async (request, reply) => {
    const route = request.routeOptions.url;
    if (route === undefined || !API_DOCS_ROUTE.test(route)) return;
    if (await apiDocs.isEnabled()) return;
    // The app's own answer for an address that does not exist. An error thrown
    // here would not reach HttpExceptionFilter: Nest sets it after these routes.
    return reply.callNotFound();
  });

  // The document only (JSON and YAML): the page below replaces Swagger's
  SwaggerModule.setup('api/docs', app, buildOpenApiDocument(app), {
    ui: false,
    jsonDocumentUrl: 'api/openapi.json',
  });

  for (const path of [REFERENCE_PATH, `${REFERENCE_PATH}/`]) {
    fastify.get(path, async (_request, reply) =>
      reply
        .headers({
          'content-security-policy': CONTENT_SECURITY_POLICY,
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-cache',
        })
        .type('text/html; charset=utf-8')
        .send(REFERENCE_HTML),
    );
  }
  for (const { path, type, body } of loadReferenceAssets()) {
    fastify.get(path, async (_request, reply) =>
      reply
        .headers({ 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=31536000, immutable' })
        .type(type)
        .send(body),
    );
  }
}
