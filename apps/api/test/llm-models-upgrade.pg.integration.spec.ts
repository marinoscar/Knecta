/**
 * #1387 (MDL.1): the upgrade of the providers that existed before `llm_models`.
 * Each case is a database on the schema before the migration, filled with
 * providers and Agent configuration, then migrated with `prisma migrate deploy`
 * and given the start-up step (`ModelUpgradeService`). The request of every
 * Data Agent phase must be the same before and after.
 *
 * Two differences since #1569, both meant, stated apart from `BEFORE`
 * (`SINCE_1569`): a provider saved without a model takes the new default,
 * because the old one (`claude-sonnet-4-5-20250929`) is retired; and Claude 4.5
 * refuses `adaptive` thinking, so that level is a fixed budget of 4096.
 *
 * Opt-in: runs with MIGRATION_IT=1, or with SEMANTIC_AUTHORING_IT=1. The
 * connection comes from the AUTH_E2E_PG_* variables; the user needs CREATEDB.
 * LLM_UPGRADE_TABLE=1 prints the before-and-after table of requests per phase.
 *
 *   MIGRATION_IT=1 npx jest --config ./test/jest.config.js llm-models-upgrade -w 1
 */
import { Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import type { Client } from 'pg';
import { DATA_AGENT_PHASES } from '../src/common/types/agent-phases';
import { encrypt, getEncryptionKey } from '../src/common/utils/encryption.util';
import { LlmProviderService } from '../src/llm/llm-provider.service';
import { LlmService } from '../src/llm/llm.service';
import { ModelUpgradeService } from '../src/llm/model-upgrade.service';
import { DATA_AGENT_PHASE_RULES, registeredModelConfig, resolvePhaseRequest, type ModelSteps } from '../src/llm/phase-request';
import { DEFAULT_MODELS, type ProviderType } from '../src/llm/types/provider-config.types';
import { PrismaService } from '../src/prisma/prisma.service';
import { createFreshDatabase, dropDatabase, migrateDatabase, openClient, pgSettings } from './helpers/auth-pg.helper';

const describeIfDb = process.env.MIGRATION_IT === '1' || process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;

const MIGRATION = '20261229230000_add_llm_models';
const ACCESS_MIGRATION = '20261230100000_model_access';
const TEMPLATE = 'k1387_before';

interface Provider {
  type: ProviderType;
  config: Record<string, unknown>;
  name?: string;
  enabled?: boolean;
  isDefault?: boolean;
  /** Stored as it is instead of the encrypted config */
  stored?: string;
}
interface Deployment {
  providers: Provider[];
  dataAgent?: Record<string, any>;
  environment?: Record<string, string>;
}

const AZ = { apiKey: 'k', endpoint: 'https://e.example.com' };
const CASES: Record<string, Deployment> = {
  one: { providers: [{ type: 'openai', config: { apiKey: 'k', model: 'gpt-5.2' } }] },
  five: {
    providers: [
      { type: 'openai', config: { apiKey: 'k', model: 'gpt-5.2' } },
      { type: 'anthropic', config: { apiKey: 'k' }, isDefault: true },
      { type: 'azure_openai', config: { ...AZ, deployment: 'prod', model: 'gpt-5.5' } },
      { type: 'snowflake_cortex', config: { account: 'a', pat: 'p' } },
      { type: 'databricks', config: { host: 'h', token: 't', endpoint: 'llama-endpoint' } },
    ],
  },
  steps: {
    providers: [
      { type: 'openai', config: { apiKey: 'k', model: 'gpt-5.2' }, isDefault: true },
      { type: 'anthropic', config: { apiKey: 'k', model: 'claude-sonnet-4-5-20250929' } },
      { type: 'snowflake_cortex', config: { account: 'a', pat: 'p', model: 'claude-3-7-sonnet' } },
      { type: 'databricks', config: { host: 'h', token: 't', endpoint: 'llama-endpoint' } },
    ],
    dataAgent: {
      openai: { model: 'gpt-5.5', reasoningLevel: 'high', temperature: 0.3, phases: { sql: { model: 'gpt-4.1', temperature: 0 }, router: { reasoningLevel: 'low' } } },
      anthropic: { reasoningLevel: '2048', temperature: 0.5, phases: { research_investigate: { reasoningLevel: 'adaptive' }, explainer: { model: 'claude-haiku-4-5', temperature: 0.2 } } },
      snowflake_cortex: { temperature: 0.7, phases: { planner: { model: 'mistral-large2', temperature: 0.1 } } },
      databricks: { phases: { sql: { model: 'sql-endpoint', temperature: 0.2 } } },
    },
  },
  azureModel: {
    providers: [{ type: 'azure_openai', config: { ...AZ, deployment: 'gpt-4o', model: 'gpt-4o' }, isDefault: true }],
    dataAgent: { azure_openai: { model: 'gpt-5', reasoningLevel: 'high', temperature: 0.4, phases: { router: { model: 'gpt-4o-mini' }, sql: { reasoningLevel: 'medium' }, chart: { model: 'gpt-4.1', temperature: 0 } } } },
  },
};

/**
 * `phase model effort temperature` of each phase, as `LlmService.resolvePhaseConfig`
 * of main (before this epic) answers for the provider's type and its
 * `agentConfigs.dataAgent` entry. Written from a run of that code, so it does
 * not move when the resolver of this branch does. Azure OpenAI: the model is
 * the name for lookups; the deployment is checked apart.
 */
const BEFORE: Record<string, Record<string, string[]>> = {
  one: {
    openai: [
      'router gpt-5.2 none 0',
      'planner gpt-5.2 medium -',
      'sql gpt-5.2 medium -',
      'repair gpt-5.2 none 0',
      'verifier gpt-5.2 low -',
      'explainer gpt-5.2 none 0',
      'chart gpt-5.2 none 0',
      'research_scope gpt-5.2 medium -',
      'research_reflect gpt-5.2 low -',
      'research_investigate gpt-5.2 medium -',
    ],
  },
  five: {
    openai: [
      'router gpt-5.2 none 0',
      'planner gpt-5.2 medium -',
      'sql gpt-5.2 medium -',
      'repair gpt-5.2 none 0',
      'verifier gpt-5.2 low -',
      'explainer gpt-5.2 none 0',
      'chart gpt-5.2 none 0',
      'research_scope gpt-5.2 medium -',
      'research_reflect gpt-5.2 low -',
      'research_investigate gpt-5.2 medium -',
    ],
    anthropic: [
      'router claude-sonnet-4-5-20250929 - 0',
      'planner claude-sonnet-4-5-20250929 - 0',
      'sql claude-sonnet-4-5-20250929 - 0',
      'repair claude-sonnet-4-5-20250929 - 0',
      'verifier claude-sonnet-4-5-20250929 - 0',
      'explainer claude-sonnet-4-5-20250929 - 0',
      'chart claude-sonnet-4-5-20250929 - 0',
      'research_scope claude-sonnet-4-5-20250929 - 0',
      'research_reflect claude-sonnet-4-5-20250929 - 0',
      'research_investigate claude-sonnet-4-5-20250929 - 0',
    ],
    azure_openai: [
      'router gpt-5.5 none -',
      'planner gpt-5.5 medium -',
      'sql gpt-5.5 medium -',
      'repair gpt-5.5 none -',
      'verifier gpt-5.5 low -',
      'explainer gpt-5.5 none -',
      'chart gpt-5.5 none -',
      'research_scope gpt-5.5 medium -',
      'research_reflect gpt-5.5 low -',
      'research_investigate gpt-5.5 medium -',
    ],
    snowflake_cortex: [
      'router claude-3-7-sonnet - 0',
      'planner claude-3-7-sonnet - 0',
      'sql claude-3-7-sonnet - 0',
      'repair claude-3-7-sonnet - 0',
      'verifier claude-3-7-sonnet - 0',
      'explainer claude-3-7-sonnet - 0',
      'chart claude-3-7-sonnet - 0',
      'research_scope claude-3-7-sonnet - 0',
      'research_reflect claude-3-7-sonnet - 0',
      'research_investigate claude-3-7-sonnet - 0',
    ],
    databricks: [
      'router llama-endpoint - 0',
      'planner llama-endpoint - 0',
      'sql llama-endpoint - 0',
      'repair llama-endpoint - 0',
      'verifier llama-endpoint - 0',
      'explainer llama-endpoint - 0',
      'chart llama-endpoint - 0',
      'research_scope llama-endpoint - 0',
      'research_reflect llama-endpoint - 0',
      'research_investigate llama-endpoint - 0',
    ],
  },
  steps: {
    openai: [
      'router gpt-5.5 low -',
      'planner gpt-5.5 high -',
      'sql gpt-4.1 - 0',
      'repair gpt-5.5 none -',
      'verifier gpt-5.5 low -',
      'explainer gpt-5.5 none -',
      'chart gpt-5.5 none -',
      'research_scope gpt-5.5 high -',
      'research_reflect gpt-5.5 low -',
      'research_investigate gpt-5.5 high -',
    ],
    anthropic: [
      'router claude-sonnet-4-5-20250929 - 0.5',
      'planner claude-sonnet-4-5-20250929 - 0.5',
      'sql claude-sonnet-4-5-20250929 - 0.5',
      'repair claude-sonnet-4-5-20250929 - 0.5',
      'verifier claude-sonnet-4-5-20250929 - 0.5',
      'explainer claude-haiku-4-5 - 0.2',
      'chart claude-sonnet-4-5-20250929 - 0.5',
      'research_scope claude-sonnet-4-5-20250929 - 0.5',
      'research_reflect claude-sonnet-4-5-20250929 - 0.5',
      'research_investigate claude-sonnet-4-5-20250929 adaptive -',
    ],
    snowflake_cortex: [
      'router claude-3-7-sonnet - 0.7',
      'planner mistral-large2 - 0.1',
      'sql claude-3-7-sonnet - 0.7',
      'repair claude-3-7-sonnet - 0.7',
      'verifier claude-3-7-sonnet - 0.7',
      'explainer claude-3-7-sonnet - 0.7',
      'chart claude-3-7-sonnet - 0.7',
      'research_scope claude-3-7-sonnet - 0.7',
      'research_reflect claude-3-7-sonnet - 0.7',
      'research_investigate claude-3-7-sonnet - 0.7',
    ],
    databricks: [
      'router llama-endpoint - 0',
      'planner llama-endpoint - 0',
      'sql sql-endpoint - 0.2',
      'repair llama-endpoint - 0',
      'verifier llama-endpoint - 0',
      'explainer llama-endpoint - 0',
      'chart llama-endpoint - 0',
      'research_scope llama-endpoint - 0',
      'research_reflect llama-endpoint - 0',
      'research_investigate llama-endpoint - 0',
    ],
  },
  azureModel: {
    azure_openai: [
      'router gpt-4o-mini - 0.4',
      'planner gpt-5 high -',
      'sql gpt-5 medium -',
      'repair gpt-5 minimal -',
      'verifier gpt-5 low -',
      'explainer gpt-5 minimal -',
      'chart gpt-4.1 - 0',
      'research_scope gpt-5 high -',
      'research_reflect gpt-5 low -',
      'research_investigate gpt-5 high -',
    ],
  },
};

const DEFAULT_CLAUDE = 'claude-sonnet-5-6';

/** What #1569 changes in `BEFORE` (see the top of the file), by case and provider type. */
const SINCE_1569: Record<string, string[]> = {
  // Saved without a model: the new default, which takes an effort and no temperature
  'five anthropic': [
    `router ${DEFAULT_CLAUDE} low -`,
    `planner ${DEFAULT_CLAUDE} adaptive -`,
    `sql ${DEFAULT_CLAUDE} adaptive -`,
    `repair ${DEFAULT_CLAUDE} low -`,
    `verifier ${DEFAULT_CLAUDE} low -`,
    `explainer ${DEFAULT_CLAUDE} low -`,
    `chart ${DEFAULT_CLAUDE} low -`,
    `research_scope ${DEFAULT_CLAUDE} adaptive -`,
    `research_reflect ${DEFAULT_CLAUDE} low -`,
    `research_investigate ${DEFAULT_CLAUDE} adaptive -`,
  ],
  'steps anthropic': [
    'router claude-sonnet-4-5-20250929 - 0.5',
    'planner claude-sonnet-4-5-20250929 - 0.5',
    'sql claude-sonnet-4-5-20250929 - 0.5',
    'repair claude-sonnet-4-5-20250929 - 0.5',
    'verifier claude-sonnet-4-5-20250929 - 0.5',
    'explainer claude-haiku-4-5 - 0.2',
    'chart claude-sonnet-4-5-20250929 - 0.5',
    'research_scope claude-sonnet-4-5-20250929 - 0.5',
    'research_reflect claude-sonnet-4-5-20250929 - 0.5',
    'research_investigate claude-sonnet-4-5-20250929 4096 -',
  ],
};

/** The model at the provider: the deployment for Azure OpenAI, the endpoint for Databricks. */
const AT_PROVIDER: Record<string, Record<string, string>> = {
  one: { openai: 'gpt-5.2' },
  five: {
    openai: 'gpt-5.2',
    anthropic: DEFAULT_CLAUDE,
    azure_openai: 'prod',
    snowflake_cortex: 'claude-3-7-sonnet',
    databricks: 'llama-endpoint',
  },
  steps: {
    openai: 'gpt-5.2',
    anthropic: 'claude-sonnet-4-5-20250929',
    snowflake_cortex: 'claude-3-7-sonnet',
    databricks: 'llama-endpoint',
  },
  azureModel: { azure_openai: 'gpt-4o' },
};

const config = (environment: Record<string, string> = {}) => ({ get: (key: string) => environment[key] }) as any;
const phaseLine = (phase: string, info: { model: string; reasoningEffort: string | null; temperature?: number }) =>
  `${phase} ${info.model} ${info.reasoningEffort ?? '-'} ${info.temperature ?? '-'}`;

/** One process of the API on a database. */
function instance(database: string, environment?: Record<string, string>) {
  const { user, password, host, port } = pgSettings;
  process.env.DATABASE_URL = `postgresql://${user}:${password}@${host}:${port}/${database}`;
  const prisma = new PrismaService();
  const providers = new LlmProviderService(prisma, config(environment));
  const upgrade = new ModelUpgradeService(prisma, config(environment), providers);
  return { prisma, providers, upgrade, llm: new LlmService(config(environment), providers) };
}

describeIfDb('Upgrade to registered LLM models (PostgreSQL, #1387)', () => {
  jest.setTimeout(180_000);

  const environmentBefore = { url: process.env.DATABASE_URL, key: process.env.ENCRYPTION_KEY };
  const logged: string[] = [];
  const table: string[] = [];
  const databases: string[] = [];
  const clients: Client[] = [];
  const instances: PrismaService[] = [];
  let userId: string;

  const start = (database: string, environment?: Record<string, string>) => {
    const started = instance(database, environment);
    instances.push(started.prisma);
    return started;
  };

  /** A deployment of the release before: rows written in its schema, then `migrate deploy`. */
  async function deploy(name: string, deployment: Deployment) {
    const database = `k1387_up_${name.toLowerCase()}`;
    databases.push(database);
    const admin = await openClient('postgres');
    try {
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.query(`CREATE DATABASE "${database}" TEMPLATE "${TEMPLATE}"`);
    } finally {
      await admin.end();
    }
    const db = await openClient(database);
    clients.push(db);

    const ids: Record<string, string> = {};
    for (const [index, provider] of deployment.providers.entries()) {
      const id = randomUUID();
      ids[provider.name ?? provider.type] = id;
      const createdAt = new Date(Date.UTC(2026, 0, 1, 0, index));
      await db.query(
        `INSERT INTO llm_providers (id, type, name, enabled, is_default, encrypted_config,
           last_tested_at, last_test_result, last_test_message, last_test_checks, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, 'Connected', $8, $7, $7)`,
        [
          id,
          provider.type,
          provider.name ?? `Provider ${provider.type}`,
          provider.enabled ?? true,
          provider.isDefault ?? false,
          provider.stored ?? encrypt(JSON.stringify(provider.config), getEncryptionKey()),
          createdAt,
          JSON.stringify({ connection: { status: 'passed' } }),
        ],
      );
    }
    const settings = {
      agentConfigs: {
        dataAgent: deployment.dataAgent ?? {},
        semanticModel: { openai: { model: 'gpt-5.5', phases: { describe: { reasoningLevel: 'low' } } } },
      },
    };
    await db.query(
      `INSERT INTO system_settings (id, key, value, version, updated_at) VALUES ($1, 'global', $2, 4, '2026-01-02T03:04:05Z')`,
      [randomUUID(), JSON.stringify(settings)],
    );
    const settingsRow = async () =>
      (await db.query(`SELECT to_jsonb(t) AS row, xmin::text AS written FROM system_settings t WHERE key = 'global'`)).rows[0];
    const storedSettings = await settingsRow();

    migrateDatabase(database);

    const app = start(database, deployment.environment);
    const state = async () => ({
      providers: await app.prisma.llmProvider.findMany({ orderBy: { createdAt: 'asc' } }),
      models: await app.prisma.llmModel.findMany({ orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    });
    return { ...app, database, db, ids, state, settingsRow, storedSettings };
  }
  type Deployed = Awaited<ReturnType<typeof deploy>>;

  /**
   * The requests of one provider as its stored model and steps make them, with
   * `agentConfigs.dataAgent` of its type below the steps, as they run.
   */
  async function after(d: Deployed, provider: Provider, typeConfig: unknown) {
    const model = await d.prisma.llmModel.findFirstOrThrow({ where: { providerId: d.ids[provider.name ?? provider.type] } });
    const lookup =
      provider.type === 'azure_openai' && model.model === provider.config.deployment
        ? (provider.config.model as string) || model.model
        : model.model;
    const steps = (model.steps ?? {}) as ModelSteps;
    const run = registeredModelConfig(steps, typeConfig as any);
    const lines = DATA_AGENT_PHASES.map((phase) =>
      phaseLine(phase, resolvePhaseRequest(provider.type, lookup, run, phase, DATA_AGENT_PHASE_RULES).info),
    );
    return { model, steps, lines };
  }

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
    await createFreshDatabase(TEMPLATE);
    const later = readdirSync(join(__dirname, '../prisma/migrations'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name >= MIGRATION)
      .map((e) => e.name);
    migrateDatabase(TEMPLATE, { exclude: later });
    userId = randomUUID();
  });

  afterEach(async () => {
    for (const prisma of instances.splice(0)) await prisma.$disconnect();
    for (const db of clients.splice(0)) await db.end();
    for (const database of databases.splice(0)) await dropDatabase(database);
  });

  afterAll(async () => {
    await dropDatabase(TEMPLATE);
    jest.restoreAllMocks();
    process.env.DATABASE_URL = environmentBefore.url;
    process.env.ENCRYPTION_KEY = environmentBefore.key;
    if (process.env.LLM_UPGRADE_TABLE) {
      process.stdout.write(
        ['| Case | Provider | Phase | Before (model effort temperature) | After | Stored step |', '|---|---|---|---|---|---|', ...table, ''].join('\n'),
      );
    }
  });

  it.each(Object.keys(CASES))('keeps the request of every phase: %s', async (name) => {
    const deployment = CASES[name];
    const d = await deploy(name, deployment);
    expect((await d.state()).providers.every((p) => p.modelsUpgradePending)).toBe(true);

    await d.upgrade.onApplicationBootstrap();

    const { providers, models } = await d.state();
    expect(models).toHaveLength(deployment.providers.length);
    expect(providers.some((p) => p.modelsUpgradePending)).toBe(false);
    for (const provider of deployment.providers) {
      const typeConfig = deployment.dataAgent?.[provider.type];
      const before = SINCE_1569[`${name} ${provider.type}`] ?? BEFORE[name][provider.type];
      const { model, steps, lines } = await after(d, provider, typeConfig);

      expect(model.model).toBe(AT_PROVIDER[name][provider.type]);
      expect(lines).toEqual(before);
      // The steps alone keep the request, should the Agent configuration be cleared
      if (typeConfig) expect((await after(d, provider, undefined)).lines).toEqual(before);
      else expect(steps).toEqual({});
      // An Azure OpenAI step model would be another deployment
      if (provider.type === 'azure_openai') expect(Object.values(steps).filter((step) => step.model)).toEqual([]);
      // A request by type, the way callers name a provider until they use ids, is unchanged too
      const byType = await Promise.all(
        DATA_AGENT_PHASES.map(async (phase) => phaseLine(phase, (await d.llm.resolvePhaseConfig(provider.type, typeConfig, phase)).info)),
      );
      expect(byType).toEqual(before);
      expect(model).toMatchObject({
        enabled: true,
        isDefault: provider.isDefault === true || deployment.providers.length === 1,
        lastTestResult: true,
        lastTestMessage: 'Connected',
        lastTestChecks: { connection: { status: 'passed' } },
      });
      DATA_AGENT_PHASES.forEach((phase, i) =>
        table.push(
          `| ${name} | ${provider.type} | ${phase} | ${before[i].slice(phase.length + 1)} | ${lines[i].slice(phase.length + 1)} | ` +
            `${steps[phase] ? JSON.stringify(steps[phase]) : ''} |`,
        ),
      );
    }
    expect(models.filter((m) => m.isDefault)).toHaveLength(1);
    expect(providers.filter((p) => p.isDefault).map((p) => p.id)).toEqual(models.filter((m) => m.isDefault).map((m) => m.providerId));
    // Neither agent's configuration, nor anything else of the settings, is written
    expect(await d.settingsRow()).toEqual(d.storedSettings);
  });

  it('leaves a leftover `azure` entry of the Agent configuration out, as a chat without a provider does', async () => {
    const d = await deploy('azurekey', {
      providers: [{ type: 'azure_openai', config: { ...AZ, deployment: 'gpt-5' }, isDefault: true }],
      dataAgent: { azure: { reasoningLevel: 'high', temperature: 0.4, phases: { sql: { model: 'gpt-4o' } } } },
    });

    expect(await d.upgrade.run()).toBe(1);

    const [model] = (await d.state()).models;
    expect(model.steps).toBeNull();
    expect((await d.llm.resolvePhaseConfig('azure_openai', undefined, 'sql')).info).toMatchObject({
      model: 'gpt-5',
      reasoningEffort: 'medium',
    });
    expect(await d.settingsRow()).toEqual(d.storedSettings);
  });

  it('makes nothing for a deployment without providers, and the environment goes on answering', async () => {
    const environment = { 'llm.defaultProvider': 'openai', 'llm.openai.apiKey': 'sk-env', 'llm.openai.model': 'gpt-5.2' };
    for (const [name, env] of [['none', undefined], ['environment', environment]] as const) {
      const d = await deploy(name, { providers: [], environment: env, dataAgent: { openai: { model: 'gpt-5.5' } } });

      expect(await d.upgrade.run()).toBe(0);

      expect(await d.state()).toEqual({ providers: [], models: [] });
      expect(await d.providers.resolveProvider('openai')).toBeNull();
      expect((await d.llm.getEnabledProviders()).map((p) => p.name)).toEqual(env ? ['openai'] : []);
      expect((await d.llm.resolvePhaseConfig(undefined, { model: 'gpt-5.5' }, 'sql')).info.model).toBe('gpt-5.5');
      expect(await d.settingsRow()).toEqual(d.storedSettings);
    }
  });

  it('gives no default to a provider a request without one does not reach, when the environment answers', async () => {
    const d = await deploy('envdefault', {
      providers: [
        { type: 'anthropic', config: { apiKey: 'k' } },
        { type: 'databricks', config: { host: 'h', token: 't', endpoint: 'e' }, enabled: false, isDefault: true },
      ],
      environment: { 'llm.openai.apiKey': 'sk-env' },
    });

    expect(await d.upgrade.run()).toBe(2);

    const { models } = await d.state();
    expect(models.map((m) => [m.model, m.enabled, m.isDefault])).toEqual([
      [DEFAULT_CLAUDE, true, false],
      ['e', false, false],
    ]);
    expect(await d.providers.getDefaultProviderType()).toBeNull();
  });

  it('renames providers whose names differ by case only, keeping the oldest', async () => {
    const long = 'x'.repeat(100);
    const names = ['Main', 'main', 'Main (2)', 'MAIN', long, long.toUpperCase()];
    const types: ProviderType[] = ['openai', 'anthropic', 'databricks', 'snowflake_cortex', 'azure_openai'];
    const d = await deploy('names', {
      providers: [
        ...names.slice(0, 5).map((name, i) => ({ type: types[i], name, config: { apiKey: 'k', deployment: 'd', endpoint: 'e' } })),
        // A sixth row: no sixth type exists, and the type column takes any text
        { type: 'other' as ProviderType, name: names[5], config: {} },
      ],
    });

    const stored = (await d.state()).providers.map((p) => p.name);
    expect(stored).toEqual(['Main', 'main (3)', 'Main (2)', 'MAIN (4)', long, `${'X'.repeat(96)} (2)`]);
    await expect(
      d.db.query(`UPDATE llm_providers SET name = 'mAiN' WHERE name = 'Main (2)'`),
    ).rejects.toMatchObject({ constraint: 'llm_providers_name_lower_key' });
  });

  it('makes one model per provider when two processes run it at once, and none the second time', async () => {
    const d = await deploy('twice', CASES.five);
    const other = start(d.database);
    // Hold both behind the lock the step takes, so that both have read the pending providers
    const blocker = await openClient(d.database);
    clients.push(blocker);
    await blocker.query('BEGIN; LOCK TABLE llm_providers IN SHARE ROW EXCLUSIVE MODE');
    const both = Promise.all([d.upgrade.run(), other.upgrade.run()]);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect((await d.state()).models).toEqual([]);
    await blocker.query('COMMIT');

    const made = await both;

    expect(made[0] + made[1]).toBe(5);
    const once = await d.state();
    expect(once.models.map((m) => m.providerId).sort()).toEqual(Object.values(d.ids).sort());
    expect(once.models.filter((m) => m.isDefault)).toHaveLength(1);
    // Everyone could choose every provider, so everyone keeps each model (#1392): one grant each
    const grants = await d.prisma.accessGrant.findMany({ orderBy: { id: 'asc' } });
    expect(grants.map((g) => g.llmModelId).sort()).toEqual(once.models.map((m) => m.id).sort());
    for (const grant of grants) expect(grant).toMatchObject({ subject: 'everyone', level: 'use', createdByUserId: null });

    expect(await d.upgrade.run()).toBe(0);
    expect(await other.upgrade.run()).toBe(0);
    expect(await d.state()).toEqual(once);
    expect(await d.prisma.accessGrant.findMany({ orderBy: { id: 'asc' } })).toEqual(grants);

    // Nothing takes a revoked grant back, and a provider made afterwards gives nobody its model
    await d.prisma.accessGrant.delete({ where: { id: grants[0].id } });
    await d.db.query('INSERT INTO users (id, email, updated_at) VALUES ($1, $2, now())', [userId, `${userId}@example.com`]);
    await d.providers.create({ type: 'openai', name: 'New', enabled: true, isDefault: false, config: { apiKey: 'k', model: 'gpt-4.1' } } as any, userId);
    expect(await other.upgrade.run()).toBe(0);
    expect((await d.state()).models).toHaveLength(6);
    expect(await d.prisma.accessGrant.findMany({ orderBy: { id: 'asc' } })).toEqual(grants.slice(1));
  });

  it('keeps a provider whose config cannot be read pending, and makes its model later', async () => {
    const otherKey = encrypt(JSON.stringify({ apiKey: 'k', model: 'gpt-5.2' }), randomBytes(32));
    const d = await deploy('unreadable', {
      providers: [
        { type: 'openai', config: {}, stored: otherKey, isDefault: true },
        { type: 'anthropic', config: {}, stored: 'not-encrypted' },
        { type: 'databricks', config: { host: 'h', token: 'secret-token', endpoint: 'e' } },
      ],
    });
    logged.length = 0;

    await expect(d.upgrade.onApplicationBootstrap()).resolves.toBeUndefined();

    let { providers, models } = await d.state();
    expect(providers.map((p) => p.modelsUpgradePending)).toEqual([true, true, false]);
    expect(models.map((m) => m.model)).toEqual(['e']);
    expect(logged.join('\n')).toContain(d.ids.openai);
    expect(logged.join('\n')).not.toContain('secret-token');
    expect(await d.upgrade.run()).toBe(0);

    // One is fixed by the key that reads it (here: the row), one by saving it again
    await d.db.query('UPDATE llm_providers SET encrypted_config = $1 WHERE id = $2', [
      encrypt(JSON.stringify({ apiKey: 'k', model: 'gpt-5.2' }), getEncryptionKey()),
      d.ids.openai,
    ]);
    expect(await d.upgrade.run()).toBe(1);
    await d.db.query('INSERT INTO users (id, email, updated_at) VALUES ($1, $2, now())', [userId, `${userId}@example.com`]);
    await d.providers.update(d.ids.anthropic, { config: { apiKey: 'k', model: 'claude-haiku-4-5' } } as any, userId);

    ({ providers, models } = await d.state());
    expect(providers.map((p) => p.modelsUpgradePending)).toEqual([false, false, false]);
    expect(models.map((m) => m.model).sort()).toEqual(['claude-haiku-4-5', 'e', 'gpt-5.2']);
    expect(models.filter((m) => m.isDefault).map((m) => m.model)).toEqual(['gpt-5.2']);
    // Each is shared with everyone, the one a person's save finished too, which is audited (#1392)
    const grants = await d.prisma.accessGrant.findMany();
    expect(grants.map((g) => g.llmModelId).sort()).toEqual(models.map((m) => m.id).sort());
    const saved = models.find((m) => m.model === 'claude-haiku-4-5')!;
    expect(grants.find((g) => g.llmModelId === saved.id)).toMatchObject({ subject: 'everyone', level: 'use', createdByUserId: userId });
    expect(await d.prisma.auditEvent.findMany({ where: { action: { startsWith: 'access.' } } })).toEqual([
      expect.objectContaining({ actorUserId: userId, action: 'access.granted', targetType: 'llm_model', targetId: saved.id, meta: { subjectKind: 'everyone', subjectId: null, from: null, to: 'use' } }),
    ]);
  });

  it('shares nothing when a person already registered the model of a provider that waits', async () => {
    const d = await deploy('handmade', CASES.one);
    await d.prisma.llmModel.create({ data: { providerId: d.ids.openai, model: 'gpt-5.2', name: 'By hand', enabled: true } });
    expect(await d.upgrade.run()).toBe(1);
    expect((await d.state()).models.map((m) => m.name)).toEqual(['By hand']);
    expect(await d.prisma.accessGrant.count()).toBe(0);
  });

  it('a database that ran the start-up step before the migration of access: its models are shared, those made by hand are not', async () => {
    const database = 'k1392_already_upgraded';
    databases.push(database);
    await createFreshDatabase(database);
    migrateDatabase(database, { exclude: [ACCESS_MIGRATION] });
    const db = await openClient(database);
    clients.push(db);
    const [provider, creator] = [randomUUID(), randomUUID()];
    await db.query('INSERT INTO users (id, email, updated_at) VALUES ($1, $2, now())', [creator, `${creator}@example.com`]);
    await db.query(`INSERT INTO llm_providers (id, type, name, encrypted_config, updated_at) VALUES ($1, 'openai', 'P', 'x', now())`, [provider]);
    const add = async (model: string, by: string | null, audited: boolean) => {
      const id = randomUUID();
      await db.query('INSERT INTO llm_models (id, provider_id, model, name, created_by_user_id) VALUES ($1, $2, $3, $3, $4)', [id, provider, model, by]);
      if (audited) {
        await db.query(`INSERT INTO audit_events (id, actor_user_id, action, target_type, target_id) VALUES ($1, $2, 'llm_model.created', 'llm_model', $3)`, [randomUUID(), by, id]);
      }
      return id;
    };
    const upgraded = await add('from-the-step', null, false);
    await add('by-hand', creator, true);
    // The creator was deleted: only the audit entry still says that a person made it
    await add('by-a-deleted-person', null, true);

    migrateDatabase(database);

    const { rows } = await db.query('SELECT llm_model_id, subject::text, level::text, created_by_user_id FROM access_grants');
    expect(rows).toEqual([{ llm_model_id: upgraded, subject: 'everyone', level: 'use', created_by_user_id: null }]);
  });

  it('does not bring back a model an administrator deleted', async () => {
    const d = await deploy('deleted', CASES.one);
    expect(await d.upgrade.run()).toBe(1);
    await d.prisma.llmModel.deleteMany();
    await d.db.query('INSERT INTO users (id, email, updated_at) VALUES ($1, $2, now())', [userId, `${userId}@example.com`]);

    expect(await d.upgrade.run()).toBe(0);
    await d.providers.update(d.ids.openai, { name: 'Renamed', config: { apiKey: 'k', model: 'gpt-5.5' } } as any, userId);
    await start(d.database).upgrade.onApplicationBootstrap();

    expect((await d.state()).models).toEqual([]);
  });

  it.each([
    ['is not the default', false],
    ['is the default', true],
  ])('takes a second Azure OpenAI provider, and a request by type reaches the first, which %s', async (_name, isDefault) => {
    const azure = { ...AZ, deployment: 'prod' };
    const d = await deploy(`azure${isDefault}`, {
      providers: [
        { type: 'azure_openai', name: 'First', config: azure, isDefault },
        { type: 'openai', config: { apiKey: 'k' }, isDefault: !isDefault },
      ],
    });
    expect(await d.upgrade.run()).toBe(2);
    expect((await d.providers.resolveProvider('azure_openai'))!.id).toBe(d.ids.First);
    await d.db.query('INSERT INTO users (id, email, updated_at) VALUES ($1, $2, now())', [userId, `${userId}@example.com`]);

    const second = await d.providers.create(
      { type: 'azure_openai', name: 'Second', enabled: true, isDefault: false, config: { ...AZ, deployment: 'other' } } as any,
      userId,
    );

    expect((await d.state()).providers.filter((p) => p.type === 'azure_openai')).toHaveLength(2);
    for (const ref of ['azure_openai', 'azure']) {
      expect((await d.providers.resolveProvider(ref))!.id).toBe(d.ids.First);
    }
    expect((await d.providers.resolveProvider(second.id))!.config.deployment).toBe('other');
    expect((await d.state()).models.map((m) => m.model).sort()).toEqual([DEFAULT_MODELS.openai, 'other', 'prod']);
  });
});
