/** OAuth scopes the MCP resource understands, in advertised order (contract §1) */
export const MCP_SCOPES = [
  'ontologies:read',
  'data_agent:read',
  'data_agent:write',
] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

/** Path of the protected-resource metadata document for the MCP endpoint */
export const MCP_RESOURCE_METADATA_PATH =
  '/.well-known/oauth-protected-resource/api/data-agent/mcp';

/**
 * Every scope the request needs: the ones already granted plus the missing
 * ones (Claude needs the full list, contract §10.5), in advertised order.
 */
export function neededScopes(
  granted: readonly string[],
  missing: readonly string[],
): string[] {
  const all = new Set<string>([...granted, ...missing]);
  const known = MCP_SCOPES.filter((s) => all.has(s));
  const unknown = [...all].filter(
    (s) => !(MCP_SCOPES as readonly string[]).includes(s),
  );
  return [...known, ...unknown.sort()];
}

/** The `WWW-Authenticate` value for a missing scope (contract §4, §10.5) */
export function insufficientScopeChallenge(
  appUrl: string,
  granted: readonly string[],
  missing: readonly string[],
): string {
  const scope = neededScopes(granted, missing).join(' ');
  return (
    `Bearer error="insufficient_scope", scope="${scope}", ` +
    `resource_metadata="${appUrl}${MCP_RESOURCE_METADATA_PATH}", ` +
    `error_description="This action needs more access: ${missing.join(' ')}"`
  );
}
