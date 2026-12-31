/**
 * #1562, #1563: LlmService reads `llm.openaiResponsesApi.enabled` for the
 * provider type `openai` and `llm.azureOpenaiResponsesApi.enabled` for
 * `azure_openai` only, each time it builds clients and once for all of them, and
 * keeps nothing: a switch holds on every server for the next client.
 */
import { json, responseObject } from '../../test/helpers/openai-wire';
import { DEFAULT_SYSTEM_SETTINGS } from '../common/types/settings.types';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { LlmService } from './llm.service';
import { runProviderChecks } from './provider-test';

const CONFIGS: Record<string, Record<string, unknown>> = {
  openai: { apiKey: 'k', model: 'gpt-5.2' },
  anthropic: { apiKey: 'k', model: 'claude-sonnet-4-6' },
  azure_openai: { apiKey: 'k', endpoint: 'https://x.openai.azure.com', deployment: 'prod', apiVersion: '2025-04-01-preview' },
  snowflake_cortex: { account: 'a', pat: 'k', model: 'mistral-large' },
  databricks: { host: 'h.example', token: 'k', endpoint: 'e' },
  openai_compatible: { baseUrl: 'https://own.example/v1', model: 'm' },
};

const ENVIRONMENT: Record<string, string> = { 'llm.openai.apiKey': 'k', 'llm.openai.model': 'gpt-5.2' };

/** The one stored row of system settings, shared by every server. */
function store() {
  let row: any = { id: 'settings-1', key: 'global', value: { ...DEFAULT_SYSTEM_SETTINGS }, version: 1, updatedAt: new Date(), updatedByUser: null };
  return {
    systemSettings: {
      findUnique: async () => row,
      update: async ({ data }: any) => (row = { ...row, value: data.value }),
    },
    auditEvent: { create: async () => ({}) },
  };
}

function server(db = store(), saved: Record<string, unknown> | null = CONFIGS) {
  const settings = new SystemSettingsService(db as any);
  const read = jest.spyOn(settings, 'getLlmSettings');
  const llm = new LlmService(
    { get: (key: string) => (saved ? undefined : ENVIRONMENT[key]) } as any,
    { getDecryptedConfig: async (type: string) => (saved ? CONFIGS[type] : null), getDefaultProviderType: async () => 'openai', getModelFacts: async () => [] } as any,
    undefined,
    settings,
  );
  const turn = (enabled: boolean, key: 'openaiResponsesApi' | 'azureOpenaiResponsesApi' = 'openaiResponsesApi') =>
    settings.patchSettings({ llm: { [key]: { enabled } } }, 'admin');
  return { llm, settings, read, turn };
}

const usesResponses = (model: unknown) => (model as { useResponsesApi?: boolean }).useResponsesApi === true;

describe('the setting for the API OpenAI is called through (#1562)', () => {
  it.each([
    ['a saved provider', CONFIGS],
    ['the environment', null],
  ])('is read once for all the models of a set of phases (%s)', async (_name, saved) => {
    const { llm, read } = server(store(), saved);
    const { models } = await llm.getPhaseModels('openai', { phases: { router: { reasoningLevel: 'low' }, sql: { reasoningLevel: 'high' } } });
    expect(new Set(Object.values(models)).size).toBeGreaterThan(2);
    expect(Object.values(models).every(usesResponses)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);

    await llm.getSemanticModelPhaseModels('openai', {});
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('is read once for the two clients for function tools', async () => {
    const { llm, read } = server();
    const { withoutReasoning } = await llm.getToolCallingModel('openai', { reasoningLevel: 'low' }, 'research_scope');
    expect(withoutReasoning).not.toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each(['anthropic', 'snowflake_cortex', 'databricks', 'openai_compatible'])('is not read for %s', async (type) => {
    const { llm, read } = server();
    await llm.getChatModel(type);
    await llm.getPhaseModels(type, {});
    await llm.getToolCallingModel(type, {}, 'research_scope');
    expect(read).not.toHaveBeenCalled();
  });

  it('a switch on one server holds for the next client of another, and a client built before keeps its API', async () => {
    const db = store();
    const first = server(db);
    const second = server(db);

    const before = await second.llm.getChatModel('openai');
    const phasesBefore = await second.llm.getPhaseModels('openai', {});
    expect(usesResponses(before)).toBe(true);

    await first.turn(false);
    expect(usesResponses(await second.llm.getChatModel('openai'))).toBe(false);
    expect(usesResponses((await second.llm.getPhaseModels('openai', {})).models.default)).toBe(false);
    expect(usesResponses((await second.llm.getSemanticModelPhaseModels('openai', {})).models.describe)).toBe(false);
    // A run keeps the clients it started with
    expect(usesResponses(before)).toBe(true);
    expect(usesResponses(phasesBefore.models.default)).toBe(true);

    await first.turn(true);
    expect(usesResponses(await second.llm.getChatModel('openai'))).toBe(true);
  });

  it('each switch is for its own provider type, and holds for the next client of another server (#1563)', async () => {
    const db = store();
    const first = server(db);
    const second = server(db);
    const state = async () => [usesResponses(await second.llm.getChatModel('openai')), usesResponses(await second.llm.getChatModel('azure'))];
    // Nothing stored: OpenAI on, Azure OpenAI off
    expect(await state()).toEqual([true, false]);
    await first.turn(true, 'azureOpenaiResponsesApi');
    expect(await state()).toEqual([true, true]);
    await first.turn(false);
    expect(await state()).toEqual([false, true]);
    await first.turn(true);
    await first.turn(false, 'azureOpenaiResponsesApi');
    expect(await state()).toEqual([true, false]);

    second.read.mockClear();
    await second.llm.getPhaseModels('azure_openai', { phases: { router: { reasoningLevel: 'low' }, sql: { reasoningLevel: 'high' } } });
    expect(second.read).toHaveBeenCalledTimes(1);
  });

  describe('the provider test of Azure OpenAI (#1563)', () => {
    const realFetch = globalThis.fetch;
    afterEach(() => {
      globalThis.fetch = realFetch;
    });
    const test = async (enabled: boolean | undefined, answer: () => Promise<Response>) => {
      const urls: string[] = [];
      globalThis.fetch = (async (url: any) => {
        urls.push(String(url));
        return answer();
      }) as typeof fetch;
      const { llm, turn } = server();
      if (enabled !== undefined) await turn(enabled, 'azureOpenaiResponsesApi');
      const result = await runProviderChecks(llm.getProviderTestModels('azure_openai', CONFIGS.azure_openai, undefined, { maxRetries: 0 }), (text) => text.replaceAll('sk-secret', '***'));
      return { url: urls[0], ...result };
    };
    const notFound = async () => json({ error: { code: '404', message: 'Resource not found sk-secret' } }, 404);

    it.each([
      ['a 404', notFound],
      ['no connection', async () => Promise.reject(new TypeError('fetch failed'))],
    ])('says what to do when the v1 address does not answer: %s', async (_name, answer) => {
      const { url, success, message, checks } = await test(true, answer);
      expect(url).toBe('https://x.openai.azure.com/openai/v1/responses');
      expect(success).toBe(false);
      expect(message).toContain('did not answer at its v1 address');
      expect(message).toContain('switch off the Responses API for Azure OpenAI under Administration > LLM providers');
      expect(message).not.toContain('sk-secret');
      expect(checks.connection.message).toBe(message);
    });

    it.each([
      ['a wrong key', async () => json({ error: { code: '401', message: 'Access denied' } }, 401)],
      ['a deployment that does not exist', async () => json({ error: { code: 'DeploymentNotFound', message: 'The API deployment for this resource does not exist.' } }, 404)],
    ])('does not say so for %s', async (_name, answer) => {
      expect((await test(true, answer)).message).not.toContain('v1 address');
    });

    it.each([
      ['nothing stored', undefined],
      ['the switch off', false],
    ])('goes to the deployment address with %s, and says nothing of v1', async (_name, enabled) => {
      const { url, message } = await test(enabled, notFound);
      expect(url).toBe('https://x.openai.azure.com/openai/deployments/prod/chat/completions?api-version=2025-04-01-preview');
      expect(message).not.toContain('v1 address');
    });
  });

  it('the provider test calls OpenAI as real calls do', async () => {
    const realFetch = globalThis.fetch;
    const paths: string[] = [];
    globalThis.fetch = (async (url: any, init: any) => {
      const path = new URL(String(url)).pathname;
      paths.push(path);
      const body = JSON.parse(init.body);
      if (path.endsWith('/responses')) return json(responseObject(body.text?.format ? '{"ok":true}' : 'hello'));
      return json({ id: 'c', model: 'gpt-5.2', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"ok":true}' } }] });
    }) as typeof fetch;
    try {
      const { llm, turn } = server();
      const models = llm.getProviderTestModels('openai', CONFIGS.openai, undefined, { maxRetries: 0 });
      const run = async () => {
        paths.length = 0;
        await (await models.connection()).invoke('q');
        await (await models.structuredOutput()).invoke('q');
        // The client for function tools uses the Responses API either way, as before
        expect(usesResponses((await models.toolCalling()).model)).toBe(true);
        return [...paths];
      };
      expect(await run()).toEqual(['/v1/responses', '/v1/responses']);
      await turn(false);
      expect(await run()).toEqual(['/v1/chat/completions', '/v1/chat/completions']);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
