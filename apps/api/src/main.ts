// IMPORTANT: Load instrumentation before anything else
import './instrumentation';

import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Logger } from '@nestjs/common';
import fastifyCookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { AppModule } from './app.module';
import { buildCorsOptions } from './oauth/oauth-cors';
import { FASTIFY_LOGGER_OPTIONS } from './common/logger/redact-url';
import { beforeExit } from './common/shutdown';
import { OntologyBuildService } from './ontologies/build/ontology-build.service';
import { OntologyDeletionService } from './ontologies/deletion/ontology-deletion.service';
import { legacyPasswordVariableWarning } from './auth/sign-in-methods';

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

  // Swagger/OpenAPI setup
  const config = new DocumentBuilder()
    .setTitle('Enterprise App API')
    .setDescription('API documentation for the Enterprise App Foundation')
    .setVersion('1.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Enter JWT token',
      },
      'JWT-auth',
    )
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document, {
    jsonDocumentUrl: 'api/openapi.json',
  });

  // Another process takes over at once what this one gives back (#748, #772)
  const builds = app.get(OntologyBuildService, { strict: false });
  const deletions = app.get(OntologyDeletionService, { strict: false });
  beforeExit(() => builds.onModuleDestroy());
  beforeExit(() => deletions.onModuleDestroy());

  const port = process.env.PORT || 3000;
  await app.listen(port, '0.0.0.0');

  logger.log(`Application running on port ${port}`);
  logger.log(`Swagger UI available at /api/docs`);
}

bootstrap();
