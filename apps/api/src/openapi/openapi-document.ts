import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { parseCommit } from '../about/about.service';
import { applyZodSwaggerPatch } from './zod-swagger.patch';

/** Version of a build that has no recorded commit ("Not recorded" on the About page). */
export const UNRECORDED_VERSION = 'not-recorded';

/** The OpenAPI document of an app: the same one main.ts serves and the tests check. */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  applyZodSwaggerPatch();

  const config = new DocumentBuilder()
    .setTitle('Knecta API')
    .setDescription('REST API of Knecta. The version is the deployed git commit.')
    .setVersion(parseCommit(process.env.KNECTA_GIT_SHA) ?? UNRECORDED_VERSION)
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

  return SwaggerModule.createDocument(app, config);
}
