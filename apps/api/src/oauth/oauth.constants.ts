/**
 * Shared OAuth / MCP constants and small pure helpers (epic #92, contract §1, §4).
 */

export const MCP_PATH = '/api/data-agent/mcp';

/** Scopes, in the order they are advertised. Same names as RBAC permissions. */
export const SCOPES_SUPPORTED = [
  'ontologies:read',
  'data_agent:read',
  'data_agent:write',
] as const;

export type McpScope = (typeof SCOPES_SUPPORTED)[number];

export const SCOPE_LABELS: Record<McpScope, string> = {
  'ontologies:read': 'See your ontologies and their datasets',
  'data_agent:read': 'Read your Data Agent chats',
  'data_agent:write': 'Ask the Data Agent questions (creates chats)',
};

/**
 * Scope each MCP tool needs (contract §6). Used by McpAuthGuard to answer an
 * HTTP 403 `insufficient_scope` before the call reaches the MCP server.
 */
export const MCP_TOOL_SCOPES: Record<string, McpScope> = {
  list_ontologies: 'ontologies:read',
  get_ontology: 'ontologies:read',
  get_dataset_schema: 'ontologies:read',
  list_concepts: 'ontologies:read',
  get_concept: 'ontologies:read',
  ask_question: 'data_agent:write',
};

/** Scope needed by `resources/read` and `resources/list`. */
export const MCP_RESOURCE_SCOPE: McpScope = 'ontologies:read';

/** Scopes some clients append that we accept and ignore (refresh tokens are always issued). */
export const IGNORED_REQUEST_SCOPES = new Set(['offline_access']);

export const PENDING_AUTHORIZATION_TTL_MS = 10 * 60 * 1000;
export const AUTHORIZATION_CODE_TTL_MS = 60 * 1000;
export const DEFAULT_REFRESH_TTL_DAYS = 30;

export const MCP_TOKEN_USE = 'mcp';

/** `${APP_URL}` without a trailing slash. */
export function normalizeAppUrl(appUrl: string | undefined): string {
  return (appUrl || 'http://localhost:8319').replace(/\/+$/, '');
}

export function mcpResourceUri(appUrl: string): string {
  return `${normalizeAppUrl(appUrl)}${MCP_PATH}`;
}

export function protectedResourceMetadataUrl(appUrl: string): string {
  return `${normalizeAppUrl(appUrl)}/.well-known/oauth-protected-resource${MCP_PATH}`;
}

/**
 * Compare a `resource` parameter with our MCP resource: scheme and host are
 * case-insensitive and a trailing slash is ignored (vendor notes).
 */
export function isSameResource(candidate: string, appUrl: string): boolean {
  const norm = (value: string): string | null => {
    try {
      const u = new URL(value);
      if (u.hash || u.search) return null;
      const path = u.pathname.replace(/\/+$/, '');
      return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${path}`;
    } catch {
      return null;
    }
  };
  const a = norm(candidate);
  return a !== null && a === norm(mcpResourceUri(appUrl));
}

/** Split a space-separated scope string into unique, non-empty items. */
export function splitScopes(scope: string | null | undefined): string[] {
  if (!scope) return [];
  return [...new Set(scope.split(/\s+/).filter(Boolean))];
}

/** Keep the order of SCOPES_SUPPORTED. */
export function sortScopes(scopes: Iterable<string>): string[] {
  const set = new Set(scopes);
  return SCOPES_SUPPORTED.filter((s) => set.has(s));
}

export function isSupportedScope(scope: string): scope is McpScope {
  return (SCOPES_SUPPORTED as readonly string[]).includes(scope);
}

/** `WWW-Authenticate` value for a 401 from the MCP endpoint. */
export function buildUnauthorizedChallenge(appUrl: string): string {
  return `Bearer resource_metadata="${protectedResourceMetadataUrl(appUrl)}", scope="${SCOPES_SUPPORTED.join(' ')}"`;
}

/**
 * `WWW-Authenticate` value for a 403 `insufficient_scope`. `scopes` must list
 * every scope the request needs, already-granted ones included (contract §10.5).
 */
export function buildInsufficientScopeChallenge(
  appUrl: string,
  scopes: Iterable<string>,
): string {
  return `Bearer error="insufficient_scope", scope="${sortScopes(scopes).join(' ')}", resource_metadata="${protectedResourceMetadataUrl(appUrl)}", error_description="Additional permission is needed. Reconnect the app to approve it."`;
}
