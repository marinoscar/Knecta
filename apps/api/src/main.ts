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
import { ConfigService } from '@nestjs/config';
import configuration from './config/configuration';
import {
  assertSignInMethodConfigured,
  getEnabledSignInMethods,
} from './auth/sign-in-methods';

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  // Safety check: prevent test auth module in production
  if (process.env.NODE_ENV === 'production' && process.env.TEST_AUTH_ENABLED === 'true') {
    throw new Error('TEST_AUTH_ENABLED must not be true in production');
  }

  // Every sign-in method is optional, but at least one must be on (epic #381).
  // Checked before the application is built so the API never runs without a
  // way to sign in. CLI scripts that build an application context skip this.
  try {
    assertSignInMethodConfigured(
      getEnabledSignInMethods(new ConfigService(configuration())),
    );
  } catch (error) {
    logger.error((error as Error).message);
    process.exit(1);
  }

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    // Request URLs are redacted: search text in a query string is never logged (BO.8).
    new FastifyAdapter({ logger: FASTIFY_LOGGER_OPTIONS }),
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

  // CORS: same-origin policy (CORS_ORIGIN) for the app; OAuth discovery,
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

  const port = process.env.PORT || 3000;
  await app.listen(port, '0.0.0.0');

  logger.log(`Application running on port ${port}`);
  logger.log(`Swagger UI available at /api/docs`);
}

bootstrap();
