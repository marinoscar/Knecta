import type { OpenAPIObject } from '@nestjs/swagger';
import { z, type ZodTypeAny } from 'zod';
import { MAX_VALIDATION_FIELDS } from '../common/validation/validation-problems';
import { PAT_SCHEME, REQUIRED_PERMISSIONS } from './api-credentials';
import { component, dateTime, describeResponse } from './response-schema';

/** `details` of a request that does not validate (`describeValidationError`). */
export const ValidationErrorDetailsSchema = component(
  'ValidationErrorDetails',
  z
    .object({
      fields: z
        .array(
          z.object({
            path: z.string().describe('The field, such as items.0.name. Empty for the whole body.'),
            message: z.string().describe('What is wrong with it. For people.'),
            code: z.string().describe('The kind of problem, such as invalid_type, too_small, unrecognized_keys, invalid_uuid or custom.'),
          }),
        )
        .max(MAX_VALIDATION_FIELDS),
      truncated: z.literal(true).optional().describe(`Present when there are more than ${MAX_VALIDATION_FIELDS} problems.`),
    })
    .describe('Details of a 400 BAD_REQUEST whose path, query or body does not validate: the fields that are wrong. Never the value received.'),
);

/** What `HttpExceptionFilter` sends for every error but those of the OAuth endpoints. */
export const ErrorSchema = component(
  'Error',
  z
    .object({
      statusCode: z.number().int().describe('The HTTP status.'),
      code: z
        .string()
        .describe(
          'Machine-readable code. Either a code of the operation, such as MODEL_VERSION_STALE, or the general one of the status: ' +
            'BAD_REQUEST, UNAUTHORIZED, FORBIDDEN, NOT_FOUND, CONFLICT, PAYLOAD_TOO_LARGE, UNPROCESSABLE_ENTITY, ' +
            'PRECONDITION_REQUIRED, TOO_MANY_REQUESTS, INTERNAL_ERROR, and ERROR for any other status.',
        ),
      message: z.string().describe('For people. Do not parse it.'),
      timestamp: dateTime(),
      path: z.string().describe('The path and query of the request.'),
      details: z
        .union([ValidationErrorDetailsSchema, z.unknown()])
        .optional()
        .describe('More about the error; absent when there is nothing to add. ValidationErrorDetails for a request that does not validate; for others the form depends on the code.'),
    })
    .describe('Every error of the API, but for the OAuth endpoints.'),
);

/** RFC 6749 section 5.2, RFC 7591 section 3.2.2 and RFC 8628 section 3.5. */
export const OAuthErrorSchema = component(
  'OAuthError',
  z
    .object({
      error: z.string().describe('Error code of the OAuth standards, such as invalid_grant or authorization_pending.'),
      error_description: z.string(),
    })
    .describe('Error of the OAuth endpoints, as the standards ask.'),
);

/** Operations that answer every error in the form of the OAuth standards. */
const OAUTH_ENDPOINTS = new Set(['/api/oauth/token', '/api/oauth/revoke', '/api/oauth/register']);
/** Polling for a device's tokens answers 400 in the OAuth form, but a body that does not validate in the usual one. */
const DEVICE_TOKEN_POLL = '/api/auth/device/token';

function errorSchemaOf(path: string, status: string): ZodTypeAny {
  if (OAUTH_ENDPOINTS.has(path)) return OAuthErrorSchema;
  if (path === DEVICE_TOKEN_POLL && status === '400') return z.union([OAuthErrorSchema, ErrorSchema]);
  return ErrorSchema;
}

type OperationObject = NonNullable<OpenAPIObject['paths'][string]['get']>;

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/**
 * The errors any operation of a kind can answer, for the routes that do not
 * describe theirs: a request that does not validate or is too large, a missing or invalid
 * credential, a missing permission.
 */
function commonErrors(operation: OperationObject): Record<string, string> {
  const parameters = (operation.parameters ?? []) as Array<{ in: string; schema?: { format?: string } }>;
  const validated = operation.requestBody || parameters.some((p) => p.in === 'query' || p.schema?.format === 'uuid');
  const schemes = (operation.security ?? []).flatMap((requirement) => Object.keys(requirement));
  const restricted = REQUIRED_PERMISSIONS in operation || (schemes.length > 0 && !schemes.includes(PAT_SCHEME));
  return {
    ...(validated && { '400': 'The path, the query or the body is not valid. details.fields names each field that does not validate.' }),
    ...(operation.requestBody && { '413': 'The body is larger than the operation accepts.' }),
    ...(schemes.length > 0 && { '401': 'No credential, or one that is unknown, expired or revoked.' }),
    ...(restricted && { '403': 'The credential is valid but may not do this.' }),
  };
}

/** Adds the common errors, and gives every 4xx and 5xx its error schema. A route never states one itself. */
export function describeErrors(document: OpenAPIObject): void {
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      for (const [status, description] of Object.entries(commonErrors(operation))) {
        operation.responses[status] ??= { description };
      }
      for (const [status, response] of Object.entries(operation.responses)) {
        if (!/^[45]/.test(status) || !response) continue;
        const schema = describeResponse(errorSchemaOf(path, status));
        Object.assign(response, { content: { 'application/json': { schema } } });
      }
    }
  }
}
