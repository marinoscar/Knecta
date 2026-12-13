// The plain-language labels of the MCP scopes (contract §1). The API returns
// them with each request and in `/oauth/mcp-info`; this copy is the fallback
// for a list (grants) whose rows carry only the scope names.
export const SCOPE_LABELS: Record<string, string> = {
  'ontologies:read': 'See your ontologies and their datasets',
  'data_agent:read': 'Read your Data Agent chats',
  'data_agent:write': 'Ask the Data Agent questions (creates chats)',
};

/** Short chip labels for a list. */
export const SCOPE_SHORT_LABELS: Record<string, string> = {
  'ontologies:read': 'Ontologies',
  'data_agent:read': 'Read chats',
  'data_agent:write': 'Ask questions',
};

export function scopeLabel(scope: string): string {
  return SCOPE_LABELS[scope] ?? scope;
}

export function scopeShortLabel(scope: string): string {
  return SCOPE_SHORT_LABELS[scope] ?? scope;
}
