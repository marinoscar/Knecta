import { insufficientScopeChallenge, neededScopes } from './mcp-scopes';

describe('mcp-scopes', () => {
  it('lists granted plus missing scopes in advertised order', () => {
    expect(neededScopes(['data_agent:write'], ['ontologies:read'])).toEqual([
      'ontologies:read',
      'data_agent:write',
    ]);
    expect(neededScopes([], ['data_agent:write'])).toEqual(['data_agent:write']);
  });

  it('builds the insufficient_scope challenge', () => {
    const value = insufficientScopeChallenge(
      'https://knecta.example.com',
      ['ontologies:read'],
      ['data_agent:write'],
    );
    expect(value).toMatch(/^Bearer error="insufficient_scope"/);
    expect(value).toContain('scope="ontologies:read data_agent:write"');
    expect(value).toContain(
      'resource_metadata="https://knecta.example.com/.well-known/oauth-protected-resource/api/data-agent/mcp"',
    );
    expect(value).toContain('error_description=');
  });
});
