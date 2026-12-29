// IMPORTANT: Load instrumentation before anything else
import './instrumentation';

import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Logger } from '@nestjs/common';
import fastifyCookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { AppModule } from './app.module';
import { buildCorsOptions } from './oauth/oauth-cors';
import { FASTIFY_LOGGER_OPTIONS } from './common/logger/redact-url';
import { beforeExit, drainBeforeExit, drainLimitMs } from './common/shutdown';
import { JobRunner } from './common/jobs/job-runner';
import { openAnswerResponses } from './data-agent/answer-responses';
import { LiveAnswersService } from './data-agent/live-answers.service';
import { legacyPasswordVariableWarning } from './auth/sign-in-methods';
import { setupApiDocs } from './openapi/setup-api-docs';

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  // Safety check: prevent test auth module in production
  if (process.env.NODE_ENV === 'production' && process.env.TEST_AUTH_ENABLED === 'true') {
    throw new Error('TEST_AUTH_ENABLED must not be true in production');
  }

  // Email and password sign-in is a system setting (#477), forced on when no
  // single sign-on provider is configured, so there is always a way to sign
  // in. The retired variable only logs a warning.
  const legacyWarning = legacyPasswordVariableWarning();
  if (legacyWarning) logger.warn(legacyWarning);

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    // Request URLs are redacted: search text in a query string is never logged (BO.8).
    // Fastify answers 404 for a path parameter over 100 characters by default;
    // dataset and concept names in a path can be longer (OB.8).
    new FastifyAdapter({ logger: FASTIFY_LOGGER_OPTIONS, routerOptions: { maxParamLength: 1024 } }),
  );

  // Register cookie plugin
  await app.register(fastifyCookie, {
    secret: process.env.COOKIE_SECRET || process.env.JWT_SECRET,
  });

  // Register multipart plugin for file uploads
  await app.register(multipart, {
    limits: {
      fileSize: 100 * 1024 * 1024, // 100MB for simple upload
      files: 1,
    },
  });

  // Global prefix for all routes
  app.setGlobalPrefix('api');

  // CORS: only the app's own origin (APP_URL, or CORS_ORIGIN) with
  // credentials, never a reflected origin; OAuth discovery,
  // token/revoke and the MCP endpoint are open to any origin without
  // credentials (see src/oauth/oauth-cors.ts).
  // application/x-www-form-urlencoded bodies (OAuth token endpoint) are parsed
  // by the Fastify adapter's built-in urlencoded parser.
  app.enableCors(buildCorsOptions() as any);

  // API reference and OpenAPI document, 404 while switched off (#808)
  setupApiDocs(app);

  // Gives back or ends every background job of this process at once (#748, #772, #819)
  const jobs = app.get(JobRunner, { strict: false });
  beforeExit(() => jobs.shutdown());
  // With SHUTDOWN_DRAIN_SECONDS, the answers being written are finished first (#1405)
  const drainMs = drainLimitMs();
  if (drainMs > 0) {
    const answers = app.get(LiveAnswersService, { strict: false });
    drainBeforeExit({
      limitMs: drainMs,
      atSignal: () => jobs.beginDrain(),
      pending: async () => openAnswerResponses() + (await answers.countBeingWritten()),
      log: (message) => logger.log(message),
    });
  }

  const port = process.env.PORT || 3000;
  await app.listen(port, '0.0.0.0');

  logger.log(`Application running on port ${port}`);
  logger.log('API reference at /api/docs while the apiDocs.enabled setting is on');
}

bootstrap();
