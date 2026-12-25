import { z } from 'zod';
import { component, dateTime } from '../openapi/response-schema';

export const ConsentResultSchema = component(
  'ConsentResult',
  z.object({
    redirectTo: z.string(),
  }),
);

export const ConnectedAppSchema = component(
  'ConnectedApp',
  z.object({
    id: z.string(),
    client: z.object({
      name: z.string(),
      clientId: z.string(),
      redirectHost: z.string().nullable(),
      source: z.string(),
    }),
    scopes: z.array(z.string()),
    createdAt: dateTime(),
    lastUsedAt: dateTime().nullable(),
  }),
);

export const McpInfoSchema = component(
  'McpInfo',
  z.object({
    enabled: z.boolean(),
    mcpUrl: z.string(),
    scopes: z.array(z.object({
      scope: z.enum(['ontologies:read', 'data_agent:read', 'data_agent:write']),
      label: z.string(),
    })),
    allowDynamicRegistration: z.boolean(),
    acceptClientMetadataDocuments: z.boolean(),
  }),
);

export const OAuthClientSchema = component(
  'OAuthClient',
  z.object({
    id: z.string(),
    clientId: z.string(),
    name: z.string(),
    type: z.string(),
    source: z.string(),
    redirectUris: z.array(z.string()),
    createdAt: dateTime(),
    lastUsedAt: dateTime().nullable(),
    disabledAt: dateTime().nullable(),
    activeGrantCount: z.number(),
  }),
);

export const CreatedOAuthClientSchema = component(
  'CreatedOAuthClient',
  z.object({
    client: OAuthClientSchema,
    clientSecret: z.string().optional(),
  }),
);

export const RotatedClientSecretSchema = component(
  'RotatedClientSecret',
  z.object({
    clientSecret: z.string(),
  }),
);

export const ConsentRequestSchema = component(
  'ConsentRequest',
  z.object({
    id: z.string(),
    expiresAt: dateTime(),
    client: z.object({
      name: z.string(),
      clientId: z.string(),
      source: z.string(),
      redirectHost: z.string(),
    }),
    account: z.object({
      email: z.string(),
      displayName: z.string().nullable(),
    }),
    scopes: z.array(z.object({
      scope: z.string(),
      label: z.string(),
      previouslyGranted: z.boolean(),
    })),
    coveredByExistingGrant: z.boolean(),
  }),
);

/** Standard documents, sent without the `{ data }` envelope. */
export const OAuthTokensSchema = component(
  'OAuthTokens',
  z.object({
    access_token: z.string(),
    token_type: z.literal('Bearer'),
    expires_in: z.number().describe('Lifetime of the access token in seconds.'),
    refresh_token: z.string().describe('Rotated on every use.'),
    scope: z.string().describe('The granted scopes, separated by spaces.'),
  }).describe('Token response of RFC 6749.'),
);

export const RegisteredClientSchema = component(
  'RegisteredClient',
  z.object({
    client_id: z.string(),
    client_id_issued_at: z.number().describe('Seconds since 1970.'),
    client_name: z.string(),
    redirect_uris: z.array(z.string()),
    grant_types: z.array(z.string()),
    response_types: z.array(z.string()),
    token_endpoint_auth_method: z.enum(['none', 'client_secret_post', 'client_secret_basic']),
    application_type: z.string().optional(),
    client_uri: z.string().optional(),
    logo_uri: z.string().optional(),
    client_secret: z.string().optional().describe('Only for a confidential client, and only in this response.'),
    client_secret_expires_at: z.number().optional().describe('0: the secret does not expire.'),
  }).describe('Registered client of RFC 7591.'),
);

export const ProtectedResourceMetadataSchema = component(
  'ProtectedResourceMetadata',
  z.object({
    resource: z.string().describe('Address of the MCP endpoint.'),
    authorization_servers: z.array(z.string()),
    scopes_supported: z.array(z.string()),
    bearer_methods_supported: z.array(z.string()),
    resource_name: z.string(),
  }).describe('Protected resource metadata of RFC 9728.'),
);

export const AuthorizationServerMetadataSchema = component(
  'AuthorizationServerMetadata',
  z.object({
    issuer: z.string(),
    authorization_endpoint: z.string(),
    token_endpoint: z.string(),
    registration_endpoint: z.string().optional().describe('Absent while dynamic registration is off.'),
    revocation_endpoint: z.string(),
    response_types_supported: z.array(z.string()),
    grant_types_supported: z.array(z.string()),
    code_challenge_methods_supported: z.array(z.string()),
    scopes_supported: z.array(z.string()),
    token_endpoint_auth_methods_supported: z.array(z.string()),
    token_endpoint_auth_signing_alg_values_supported: z.array(z.string()).optional().describe('Absent while client metadata documents are off.'),
    revocation_endpoint_auth_methods_supported: z.array(z.string()),
    authorization_response_iss_parameter_supported: z.boolean(),
    client_id_metadata_document_supported: z.boolean(),
  }).describe('Authorization server metadata of RFC 8414.'),
);
