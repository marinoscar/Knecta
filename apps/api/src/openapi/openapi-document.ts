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
import { describeErrors } from './api-errors';
import { documentTagGroups, documentTags } from './api-tags';
import { addResponseComponents } from './response-schema';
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
    .addExtension('x-tagGroups', documentTagGroups())
    .build();

  // Without autoTagControllers: false an operation without a tag would get one named after its class
  const document = SwaggerModule.createDocument(app, config, { autoTagControllers: false });
  document.tags = documentTags();
  describeCredentials(document);
  describeErrors(document);
  addResponseComponents(document);
  return document;
}
