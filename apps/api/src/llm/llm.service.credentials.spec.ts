import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LlmService, type ChatClientOptions } from './llm.service';
import { LlmProviderService } from './llm-provider.service';

/**
 * Which credential, host and account a model call uses (#879). The installed
 * clients run as they are; only `fetch` is replaced. The environment holds
 * other values for everything the clients read from it. A credential is
 * compared here and reported by name, so a failure never prints one.
 */
const OWN = 'own-credential';
const ENVIRONMENT: Record<string, string> = {
  OPENAI_API_KEY: 'environment-openai-key',
  OPENAI_BASE_URL: 'https://openai.environment.example/v1',
  OPENAI_ORG_ID: 'environment-org',
  OPENAI_ORGANIZATION: 'environment-org',
  OPENAI_PROJECT_ID: 'environment-project',
  ANTHROPIC_API_KEY: 'environment-anthropic-key',
  ANTHROPIC_AUTH_TOKEN: 'environment-anthropic-token',
  ANTHROPIC_BASE_URL: 'https://anthropic.environment.example',
};
const CREDENTIAL_HEADERS = ['authorization', 'x-api-key', 'api-key'];
const ACCOUNT_HEADERS = ['openai-organization', 'openai-project'];

const AZURE = 'https://saved.openai.azure.com';
const saved = (credential: unknown): Record<string, Record<string, unknown>> => ({
  openai: { apiKey: credential, model: 'gpt-5.2' },
  anthropic: { apiKey: credential, model: 'claude-sonnet-4-6' },
  azure_openai: { apiKey: credential, endpoint: AZURE, deployment: 'prod', model: 'gpt-5.2', apiVersion: '2025-04-01-preview' },
  snowflake_cortex: { account: 'saved-account', pat: credential, model: 'claude-sonnet-4-6' },
  databricks: { host: 'saved.cloud.databricks.com', token: credential, endpoint: 'my-endpoint' },
});
const environmentConfig = (credential: unknown): Record<string, unknown> => ({
  'llm.openai.apiKey': credential,
  'llm.openai.model': 'gpt-5.2',
  'llm.anthropic.apiKey': credential,
  'llm.anthropic.model': 'claude-sonnet-4-6',
  'llm.azure.apiKey': credential,
  'llm.azure.endpoint': AZURE,
  'llm.azure.deployment': 'gpt-5.2',
  'llm.azure.apiVersion': '2025-04-01-preview',
});

const service = (dbConfigs: Record<string, unknown> | null, config: Record<string, unknown> = {}) =>
  new LlmService(
    { get: (key: string) => config[key] } as unknown as ConfigService,
    {
      getDecryptedConfig: async (type: string) => dbConfigs?.[type] ?? null,
      getDefaultProviderType: async () => null,
      getModelFacts: async () => [],
    } as unknown as LlmProviderService,
  );

const OPENAI_OWN = { authorization: 'own' };
const AZURE_OWN = { authorization: 'own', 'api-key': 'own' };
const ANTHROPIC_OWN = { 'x-api-key': 'own' };

const CLIENTS: Array<[string, ChatClientOptions | undefined]> = [
  ['no client options', undefined],
  ['an output limit', { maxRetries: 0, maxOutputTokens: 16000 }],
  ['an output limit and a time limit', { maxRetries: 0, maxOutputTokens: 16000, timeoutMs: 5000 }],
];

describe('the credential and host of a model call (#879)', () => {
  const realFetch = globalThis.fetch;
  const realEnv = { ...process.env };
  const fetchMock = jest.fn();

  beforeEach(() => {
    Object.assign(process.env, ENVIRONMENT);
    // A 400 ends the call without a retry; the request is what is tested
    fetchMock.mockReset().mockImplementation(async () => new Response('{"error":{"message":"stub"}}', { status: 400 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const name of Object.keys(ENVIRONMENT)) {
      if (realEnv[name] === undefined) delete process.env[name];
      else process.env[name] = realEnv[name];
    }
  });

  /** Host, credentials by name and OpenAI account headers of the one request `model` sends. */
  async function requestOf(model: { invoke(input: string): Promise<unknown> }) {
    await model.invoke('hi').catch(() => undefined);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    const headers = new Headers(init.headers);
    const nameOf = (value: string) => (value.replace(/^Bearer /, '') === OWN ? 'own' : 'another');
    return {
      host: new URL(String(url)).origin,
      credentials: Object.fromEntries(CREDENTIAL_HEADERS.filter((h) => headers.has(h)).map((h) => [h, nameOf(headers.get(h) as string)])),
      account: ACCOUNT_HEADERS.filter((h) => headers.has(h)),
    };
  }

  describe.each(CLIENTS)('with %s', (_name, client) => {
    it.each([
      ['openai', 'https://api.openai.com', OPENAI_OWN],
      ['anthropic', 'https://api.anthropic.com', ANTHROPIC_OWN],
      ['azure_openai', AZURE, AZURE_OWN],
      ['snowflake_cortex', 'https://saved-account.snowflakecomputing.com', OPENAI_OWN],
      ['databricks', 'https://saved.cloud.databricks.com', OPENAI_OWN],
    ])('a saved %s provider sends its own credential to its own host', async (type, host, credentials) => {
      const model = await service(saved(OWN)).getChatModel(type, undefined, client);
      expect(await requestOf(model)).toEqual({ host, credentials, account: [] });
    });

    // The environment configures these providers, so it also sets the address and the OpenAI account
    it.each([
      ['openai', 'https://openai.environment.example', OPENAI_OWN, ACCOUNT_HEADERS],
      ['anthropic', 'https://anthropic.environment.example', ANTHROPIC_OWN, []],
      ['azure', AZURE, AZURE_OWN, []],
    ])('%s of the environment sends its own credential', async (type, host, credentials, account) => {
      const model = await service(null, environmentConfig(OWN)).getChatModel(type, undefined, client);
      expect(await requestOf(model)).toEqual({ host, credentials, account });
    });
  });

  it.each([
    ['openai', 'by default', undefined, 'https://api.openai.com', OPENAI_OWN, /\/v1\/responses$/, /\/chat\/completions$/],
    ['azure_openai', 'by default', undefined, AZURE, AZURE_OWN, /\/openai\/responses$/, /\/deployments\/[^/]+\/chat\/completions$/],
    ['azure_openai', 'at its v1 address (#1563)', true, AZURE, AZURE_OWN, /\/openai\/v1\/responses$/, /\/openai\/v1\/responses$/],
  ])('a saved %s provider does so on the Responses API and its fallback, %s', async (type, _name, responsesApi, host, credentials, path, fallback) => {
    const { model, withoutReasoning } = await service(saved(OWN)).getToolCallingModel(
      type, { reasoningLevel: 'low' }, 'research_scope', { maxRetries: 0, responsesApi },
    );
    expect(await requestOf(model)).toEqual({ host, credentials, account: [] });
    expect(new URL(String(fetchMock.mock.calls[0][0])).pathname).toMatch(path);
    fetchMock.mockClear();
    expect(await requestOf(withoutReasoning!)).toEqual({ host, credentials, account: [] });
    expect(new URL(String(fetchMock.mock.calls[0][0])).pathname).toMatch(fallback);
  });

  it('the provider test uses the credential it is given', async () => {
    const model = service(null).getChatModelFromConfig('databricks', saved(OWN).databricks);
    expect(await requestOf(model)).toEqual({ host: 'https://saved.cloud.databricks.com', credentials: OPENAI_OWN, account: [] });
  });

  describe.each([['missing', undefined], ['empty', ''], ['blank', '  ']])('a %s credential', (_name, credential) => {
    it.each([
      ['openai', 'OpenAI API key not configured'],
      ['anthropic', 'Anthropic API key not configured'],
      ['azure_openai', 'Azure OpenAI not fully configured'],
      ['snowflake_cortex', 'Snowflake Cortex not fully configured'],
      ['databricks', 'Databricks not fully configured'],
    ])('of a saved %s provider is refused, whatever the environment holds', async (type, message) => {
      const call = service(saved(credential), environmentConfig(OWN)).getChatModel(type);
      await expect(call).rejects.toThrow(new BadRequestException(message));
    });

    it.each([
      ['openai', 'OpenAI API key not configured'],
      ['anthropic', 'Anthropic API key not configured'],
      ['azure', 'Azure OpenAI not fully configured'],
    ])('of %s in the environment is refused', async (type, message) => {
      await expect(service(null, environmentConfig(credential)).getChatModel(type)).rejects.toThrow(new BadRequestException(message));
    });
  });
});
