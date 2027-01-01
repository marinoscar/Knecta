import { DATA_AGENT_PHASES } from '../common/types/agent-phases';
import type { LlmModelConfig } from './llm.service';
import { chooseDefaultProvider, planProviderModel } from './model-upgrade.planner';
import { configuredModelName, DATA_AGENT_PHASE_RULES, registeredModelConfig, resolvePhaseRequest, type ModelSteps } from './phase-request';
import type { ProviderType } from './types/provider-config.types';

const AZURE = { apiKey: 'k', endpoint: 'https://example.openai.azure.com' };

/** Effort, temperature and name for lookups and records of each phase. */
const requests = (type: ProviderType, config: Record<string, unknown>, agent: LlmModelConfig | undefined) =>
  Object.fromEntries(
    DATA_AGENT_PHASES.map((phase) => [
      phase,
      resolvePhaseRequest(type, configuredModelName(type, config), agent, phase, DATA_AGENT_PHASE_RULES).info,
    ]),
  );

/** The request of every phase is the same with the planned steps, with the Agent configuration below them and without it. */
function expectSameRequests(type: ProviderType, config: Record<string, unknown>, agent: LlmModelConfig, steps: ModelSteps) {
  const before = requests(type, config, agent);
  expect(requests(type, config, registeredModelConfig(steps, agent))).toEqual(before);
  expect(requests(type, config, registeredModelConfig(steps, undefined))).toEqual(before);
}

describe('planProviderModel (#1387)', () => {
  it.each<[ProviderType, Record<string, unknown>, string, string]>([
    ['openai', { model: 'gpt-5.2' }, 'gpt-5.2', 'OpenAI gpt-5.2'],
    ['openai', {}, 'gpt-6.1-terra', 'OpenAI gpt-6.1-terra'],
    ['anthropic', {}, 'claude-sonnet-5-6', 'Anthropic claude-sonnet-5-6'],
    ['azure_openai', { ...AZURE, deployment: 'prod', model: 'gpt-5.5' }, 'prod', 'Azure OpenAI prod'],
    ['snowflake_cortex', { model: '' }, 'claude-3-7-sonnet', 'Snowflake Cortex claude-3-7-sonnet'],
    ['databricks', { endpoint: 'llama', model: 'ignored' }, 'llama', 'Databricks llama'],
  ])('%s %j: the name at the provider is %s', (type, config, model, name) => {
    expect(planProviderModel(type, config, undefined)).toEqual({ model, name, steps: {} });
    // Settings of another type are not its own
    expect(planProviderModel(type, config, { other: { model: 'x', temperature: 1 } })?.steps).toEqual({});
  });

  it.each<[ProviderType, Record<string, unknown>]>([
    ['azure_openai', AZURE],
    ['databricks', { host: 'h' }],
  ])('makes no model for %s when the config names none', (type, config) => {
    expect(planProviderModel(type, config, undefined)).toBeNull();
  });

  it('cuts the name people see at 80 characters, not the name at the provider', () => {
    const endpoint = 'e'.repeat(200);
    const plan = planProviderModel('databricks', { endpoint }, undefined)!;
    expect(plan.model).toBe(endpoint);
    expect(plan.name).toHaveLength(80);
  });

  it('writes a provider-level model into every step, and effort only where it takes effect', () => {
    const agent: LlmModelConfig = { model: 'gpt-5.5', reasoningLevel: 'high', temperature: 0.3 };
    const { steps } = planProviderModel('openai', { model: 'gpt-5.2' }, { openai: agent })!;
    // The lowest and low phases ignore the provider-level effort; the model takes no temperature
    expect(steps.router).toEqual({ model: 'gpt-5.5' });
    expect(steps.verifier).toEqual({ model: 'gpt-5.5' });
    expect(steps.sql).toEqual({ model: 'gpt-5.5', reasoningLevel: 'high' });
    expect(Object.keys(steps)).toHaveLength(DATA_AGENT_PHASES.length);
  });

  it('leaves out what applies anyway', () => {
    const agent = { model: 'gpt-5.2', reasoningLevel: 'medium', temperature: 0, phases: { router: { model: 'gpt-5.2', reasoningLevel: 'none' } } };
    expect(planProviderModel('openai', { model: 'gpt-5.2' }, { openai: agent })!.steps).toEqual({});
  });

  it('writes no effort for the structured steps of a Claude model without structured outputs, which send none', () => {
    const { steps } = planProviderModel('anthropic', { model: 'claude-sonnet-4-5' }, { anthropic: { reasoningLevel: '2048' } })!;
    expect(steps).toEqual({ research_investigate: { reasoningLevel: '2048' } });
  });

  const azureKnown = { ...AZURE, deployment: 'prod', model: 'gpt-5.5' };
  const azureUnknown = { ...AZURE, deployment: 'prod' };

  it('Azure OpenAI: a model name of the settings stays the name for lookups, never a step model', () => {
    // gpt-4o is sent a temperature; a deployment of an unknown name would get none
    const agent = { model: 'gpt-4o', phases: { sql: { model: 'gpt-5', reasoningLevel: 'high' } } };
    const { steps } = planProviderModel('azure_openai', azureUnknown, { azure_openai: agent })!;
    expect(steps.router).toEqual({ lookupModel: 'gpt-4o' });
    expect(steps.sql).toEqual({ lookupModel: 'gpt-5', reasoningLevel: 'high' });
  });

  it('Azure OpenAI: does not read a leftover `azure` entry, which a chat without a provider does not either', () => {
    expect(planProviderModel('azure_openai', azureUnknown, { azure: { model: 'gpt-4o', reasoningLevel: 'high' } })!.steps).toEqual({});
  });

  it('ignores a lookup name on a step of another type', () => {
    const config = registeredModelConfig({ sql: { lookupModel: 'gpt-4o' } }, undefined);
    expect(requests('openai', { model: 'gpt-5.2' }, config)).toEqual(requests('openai', { model: 'gpt-5.2' }, undefined));
  });

  describe('keeps the request of every phase', () => {
    const configs: Array<[ProviderType, Record<string, unknown>, string[]]> = [
      ['openai', { model: 'gpt-5.2' }, ['gpt-4o', 'gpt-5.5', 'gpt-5.2', 'my-private']],
      ['openai', { model: 'my-private' }, ['gpt-5.2']],
      ['openai', {}, ['gpt-5']],
      ['anthropic', {}, ['claude-x']],
      ['azure_openai', azureKnown, ['gpt-5.5', 'gpt-5.2', 'gpt-4o', 'my-private']],
      ['azure_openai', azureUnknown, ['gpt-5', 'gpt-6.3', 'gpt-4o', 'gpt-5.2']],
      ['snowflake_cortex', {}, ['llama']],
      ['databricks', { endpoint: 'llama' }, ['other-endpoint']],
    ];
    const cases = configs.flatMap(([type, config, models]) =>
      [undefined, ...models].flatMap((model) =>
        [undefined, 'none', 'high', 'adaptive', '2048'].flatMap((reasoningLevel) =>
          [undefined, 0, 0.7].map((temperature): [ProviderType, Record<string, unknown>, LlmModelConfig] => [
            type,
            config,
            { model, reasoningLevel, temperature },
          ]),
        ),
      ),
    );

    it.each(cases)('%s %j with provider-level %j', (type, config, agent) => {
      const { steps } = planProviderModel(type, config, { [type]: agent })!;
      expectSameRequests(type, config, agent, steps);
    });

    it.each(cases)('%s %j with %j on some phases over other provider-level values', (type, config, entry) => {
      const agent: LlmModelConfig = { reasoningLevel: 'low', temperature: 0.2, phases: { router: entry, sql: entry, explainer: entry, research_investigate: entry } };
      const { steps } = planProviderModel(type, config, { [type]: agent })!;
      expectSameRequests(type, config, agent, steps);
    });
  });
});

describe('chooseDefaultProvider (#1387)', () => {
  const provider = (id: string, type: string, day: number, over: { enabled?: boolean; isDefault?: boolean } = {}) => ({
    id, type, enabled: true, isDefault: false, createdAt: new Date(Date.UTC(2026, 0, day)), ...over,
  });
  const none = { fallbackType: 'openai', usableTypes: [] as string[] };
  const withKey = { fallbackType: 'openai', usableTypes: ['openai'] };

  it.each([
    ['nothing', [], none, null],
    ['the default provider', [provider('a', 'openai', 1), provider('b', 'anthropic', 2, { isDefault: true })], withKey, 'b'],
    ['the type a request without a provider reaches', [provider('a', 'anthropic', 1), provider('b', 'openai', 2)], none, 'b'],
    ['the oldest of that type', [provider('b', 'openai', 3), provider('a', 'openai', 2)], none, 'a'],
    ['not a disabled default', [provider('a', 'anthropic', 1, { enabled: false, isDefault: true }), provider('b', 'openai', 2)], none, 'b'],
    ['none while the environment answers', [provider('a', 'anthropic', 1)], withKey, null],
    ['the oldest enabled when nothing else answers', [provider('b', 'databricks', 2), provider('a', 'anthropic', 1)], none, 'a'],
    ['none without an enabled provider', [provider('a', 'openai', 1, { enabled: false })], none, null],
  ])('%s', (_name, providers, environment, expected) => {
    expect(chooseDefaultProvider(providers, environment)?.id ?? null).toBe(expected);
  });
});
