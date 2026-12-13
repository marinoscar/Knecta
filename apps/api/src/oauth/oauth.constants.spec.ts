import {
  buildInsufficientScopeChallenge,
  buildUnauthorizedChallenge,
  isSameResource,
  mcpResourceUri,
  normalizeAppUrl,
  sortScopes,
  splitScopes,
} from './oauth.constants';

describe('oauth.constants', () => {
  const app = 'https://knecta.example';

  it('normalizes APP_URL and builds the MCP resource', () => {
    expect(normalizeAppUrl('https://knecta.example/')).toBe(app);
    expect(mcpResourceUri(`${app}/`)).toBe(`${app}/api/data-agent/mcp`);
  });

  it('isSameResource ignores scheme/host case and a trailing slash, nothing else', () => {
    expect(isSameResource(`${app}/api/data-agent/mcp`, app)).toBe(true);
    expect(isSameResource('HTTPS://KNECTA.example/api/data-agent/mcp/', app)).toBe(true);
    expect(isSameResource(`${app}/api/data-agent/MCP`, app)).toBe(false);
    expect(isSameResource(`${app}/api/data-agent/mcp?x=1`, app)).toBe(false);
    expect(isSameResource('https://other.example/api/data-agent/mcp', app)).toBe(false);
    expect(isSameResource('nope', app)).toBe(false);
  });

  it('splits and orders scopes', () => {
    expect(splitScopes(' data_agent:write  ontologies:read data_agent:write ')).toEqual([
      'data_agent:write',
      'ontologies:read',
    ]);
    expect(sortScopes(['data_agent:write', 'x', 'ontologies:read'])).toEqual([
      'ontologies:read',
      'data_agent:write',
    ]);
  });

  it('builds the 401 and 403 challenges', () => {
    expect(buildUnauthorizedChallenge(app)).toBe(
      `Bearer resource_metadata="${app}/.well-known/oauth-protected-resource/api/data-agent/mcp", scope="ontologies:read data_agent:read data_agent:write"`,
    );
    const c = buildInsufficientScopeChallenge(app, ['data_agent:write', 'ontologies:read']);
    expect(c).toContain('error="insufficient_scope"');
    expect(c).toContain('scope="ontologies:read data_agent:write"');
    expect(c).toContain(`resource_metadata="${app}/.well-known/oauth-protected-resource/api/data-agent/mcp"`);
  });
});
