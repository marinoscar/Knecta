import type { ApiBodyOptions } from '@nestjs/swagger';

/**
 * Request bodies of the RFC endpoints. Their controllers read the raw request
 * (form or JSON, unknown members allowed), so nothing can be derived from a type.
 */
const text = { type: 'string' } as const;

const CLIENT_AUTHENTICATION = {
  client_id: { ...text, description: 'Required unless sent with HTTP Basic or as the subject of client_assertion' },
  client_secret: { ...text, description: 'client_secret_post' },
  client_assertion_type: { ...text, description: 'private_key_jwt: urn:ietf:params:oauth:client-assertion-type:jwt-bearer' },
  client_assertion: { ...text, description: 'private_key_jwt: the signed assertion' },
};

export const TOKEN_BODY: ApiBodyOptions = {
  schema: {
    type: 'object',
    required: ['grant_type'],
    properties: {
      grant_type: { ...text, enum: ['authorization_code', 'refresh_token'] },
      code: { ...text, description: 'Required for authorization_code' },
      code_verifier: { ...text, description: 'Required for authorization_code (PKCE)' },
      redirect_uri: { ...text, description: 'Required for authorization_code; the one of the authorization request' },
      resource: { ...text, description: 'authorization_code: the MCP address, when given' },
      refresh_token: { ...text, description: 'Required for refresh_token' },
      scope: { ...text, description: 'refresh_token: a subset of the granted scopes, separated by spaces' },
      ...CLIENT_AUTHENTICATION,
    },
  },
};

export const REVOKE_BODY: ApiBodyOptions = {
  schema: {
    type: 'object',
    required: ['token'],
    properties: {
      token: { ...text, description: 'A refresh token' },
      token_type_hint: { ...text, description: '`grant` revokes the whole grant' },
      ...CLIENT_AUTHENTICATION,
    },
  },
};

export const REGISTRATION_BODY: ApiBodyOptions = {
  schema: {
    type: 'object',
    required: ['redirect_uris'],
    properties: {
      redirect_uris: { type: 'array', minItems: 1, maxItems: 20, items: text },
      token_endpoint_auth_method: {
        ...text,
        enum: ['none', 'client_secret_post', 'client_secret_basic'],
        default: 'none',
      },
      grant_types: { type: 'array', items: text, description: 'Must include authorization_code' },
      response_types: { type: 'array', items: text, description: 'Must include code' },
      application_type: { ...text, enum: ['web', 'native'] },
      client_name: text,
      client_uri: { ...text, description: 'https only; ignored otherwise' },
      logo_uri: { ...text, description: 'https only; ignored otherwise' },
      software_id: text,
    },
  },
};
