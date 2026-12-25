import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import { parseCommit } from '../about/about.service';
import {
  describeCredentials,
  PAT_SCHEME,
  PAT_SCHEME_TEXT,
  WEB_SESSION_SCHEME,
  WEB_SESSION_SCHEME_TEXT,
} from './api-credentials';
import { applyZodSwaggerPatch } from './zod-swagger.patch';

/** Version of a build that has no recorded commit ("Not recorded" on the About page). */
export const UNRECORDED_VERSION = 'not-recorded';

/** The OpenAPI document of an app: the same one main.ts serves and the tests check. */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  applyZodSwaggerPatch();

  const config = new DocumentBuilder()
    .setTitle('Knecta API')
    .setVersion(parseCommit(process.env.KNECTA_GIT_SHA) ?? UNRECORDED_VERSION)
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'pat_...', description: PAT_SCHEME_TEXT }, PAT_SCHEME)
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: WEB_SESSION_SCHEME_TEXT },
      WEB_SESSION_SCHEME,
    )
    .build();

  const document = SwaggerModule.createDocument(app, config);
  describeCredentials(document);
  return document;
}
