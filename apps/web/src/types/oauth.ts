// Types of the OAuth / MCP hosted-clients API (epic #92, contract §5).
// The web shows these; the API is the authority for every value.

/** The three scopes, with the same names as the RBAC permissions. */
export type OAuthScope = 'ontologies:read' | 'data_agent:read' | 'data_agent:write';

/** How a client came to exist. */
export type OAuthClientSource = 'admin' | 'dynamic' | 'metadata_document';

export type OAuthClientType = 'public' | 'confidential';

/** `GET /api/oauth/requests/:id`: a pending authorization the signed-in person decides. */
export interface OAuthConsentRequest {
  id: string;
  expiresAt: string;
  client: {
    name: string;
    clientId: string;
    source: OAuthClientSource;
    redirectHost: string;
  };
  account: {
    email: string;
    displayName: string | null;
  };
  scopes: Array<{ scope: string; label: string; previouslyGranted: boolean }>;
  /** The person already granted every requested scope: approve without asking. */
  coveredByExistingGrant: boolean;
}

/** `POST /api/oauth/requests/:id/decision`. */
export interface OAuthDecisionBody {
  approve: boolean;
  /** A non-empty subset of the requested scopes; omitted = all requested. */
  scopes?: string[];
}

export interface OAuthDecisionResponse {
  /** The client's redirect URI with `code` or `error`, and `state`. */
  redirectTo: string;
}

/** `GET /api/oauth/grants`: one AI app the person connected. */
export interface OAuthGrant {
  id: string;
  client: {
    name: string;
    clientId: string;
    redirectHost: string;
    source: OAuthClientSource;
  };
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

/** `GET /api/oauth/clients`: one OAuth client (admin). */
export interface OAuthClient {
  id: string;
  clientId: string;
  name: string;
  type: OAuthClientType;
  source: OAuthClientSource;
  redirectUris: string[];
  createdAt: string;
  lastUsedAt: string | null;
  disabledAt: string | null;
  activeGrantCount: number;
}

export interface OAuthClientListParams {
  source?: OAuthClientSource;
  includeDisabled?: boolean;
}

/** `POST /api/oauth/clients`. */
export interface CreateOAuthClientBody {
  name: string;
  redirectUris: string[];
  type: OAuthClientType;
}

export interface CreateOAuthClientResponse {
  client: OAuthClient;
  /** Only for a confidential client, and only in this response. */
  clientSecret?: string;
}

/** `PATCH /api/oauth/clients/:id`. */
export interface UpdateOAuthClientBody {
  name?: string;
  redirectUris?: string[];
  disabled?: boolean;
}

/** `GET /api/oauth/mcp-info`: what the settings pages show any signed-in user. */
export interface McpInfo {
  enabled: boolean;
  mcpUrl: string;
  scopes: Array<{ scope: string; label: string }>;
  allowDynamicRegistration: boolean;
  acceptClientMetadataDocuments: boolean;
}

/** The `mcp` block of the system settings (contract §3). */
export interface McpSystemSettings {
  enabled: boolean;
  allowDynamicRegistration: boolean;
  acceptClientMetadataDocuments: boolean;
  /** Empty = any https host. */
  redirectHostAllowlist: string[];
  sessionIdleMinutes: number;
  askQuestionTimeoutSeconds: number;
}

export const DEFAULT_MCP_SETTINGS: McpSystemSettings = {
  enabled: true,
  allowDynamicRegistration: true,
  acceptClientMetadataDocuments: true,
  redirectHostAllowlist: [],
  sessionIdleMinutes: 30,
  askQuestionTimeoutSeconds: 120,
};

/** The codes `/oauth/error?code=` explains. */
export type OAuthErrorCode = 'mcp_disabled' | 'invalid_client' | 'invalid_redirect_uri';
