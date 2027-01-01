/**
 * #1395 (MDL.9): what a deployment of the version before registered models
 * (epic #1373) sends to its providers after the upgrade. A database on the last
 * schema before the epic, with a provider of each type, Agent configuration
 * per step, chats that name a provider and people with a default one, is
 * migrated and started; the same questions must then make the same requests:
 * host, path, model name and parameters.
 *
 * `BEFORE` is what the code before the epic sent. It was written by reading
 * that code (`llm.service.ts`, `openai-chat-factory.ts`,
 * `model-capabilities.ts`, `phase-defaults.ts` and `output-limit.ts` of main
 * before the epic), never from a run of the new one. Do not change a line of
 * it to make a test pass: a line that differs is a deployment whose answers
 * change with the upgrade.
 *
 * One later change is meant: since #1562 provider type `openai` calls the
 * Responses API, by default also in an upgraded deployment, so its requests are
 * stated apart (`RESPONSES_DEFAULT`, written by reading the code the same way).
 * With the system setting `llm.openaiResponsesApi.enabled` off, the deployment
 * sends `BEFORE`, unchanged. Azure OpenAI sends `BEFORE` until an administrator
 * switches `llm.azureOpenaiResponsesApi.enabled` on (#1563, `AZURE_SWITCHED_ON`).
 *
 * Another, since #1569: Claude 4.5 has no `adaptive` thinking and Anthropic
 * refuses it, so a saved `adaptive` level on such a model is sent as a fixed
 * budget of 4096 (`ANTHROPIC_SINCE_1569`). `BEFORE` stays as it was.
 *
 * The settings that the upgrade stores are the subject of
 * `llm-models-upgrade.pg`. The providers are stubs at `fetch`, because their
 * addresses are fixed (`https://api.openai.com`); any other host fails the test.
 *
 * Opt-in: MIGRATION_IT=1 or SEMANTIC_AUTHORING_IT=1.
 *   MIGRATION_IT=1 npx jest --config ./test/jest.config.js llm-models-upgrade-requests -w 1
 */
import { HumanMessage } from '@langchain/core/messages';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { readdirSync } from 'fs';
import { join } from 'path';
import type { Client } from 'pg';
import { DATA_AGENT_PHASES } from '../src/common/types/agent-phases';
import { ApiClient, RealApp, bootRealApp, createFreshDatabase, dropDatabase, migrateDatabase, openClient, seedDatabase, useEnvironment } from './helpers/auth-pg.helper';

const describeIfDb = process.env.MIGRATION_IT === '1' || process.env.SEMANTIC_AUTHORING_IT === '1' ? describe : describe.skip;

/** The last migration of main before the epic. */
const LAST_BEFORE = '20261229200000_add_shared_limits';

interface Deployment {
  providers: { type: string; config: Record<string, unknown>; isDefault?: boolean }[];
  dataAgent: Record<string, unknown>;
}

const EVERY_TYPE: Deployment = {
  providers: [
    { type: 'openai', config: { apiKey: 'k-openai', model: 'gpt-5.2' }, isDefault: true },
    { type: 'anthropic', config: { apiKey: 'k-anthropic', model: 'claude-sonnet-4-5-20250929' } },
    {
      type: 'azure_openai',
      config: { apiKey: 'k-azure', endpoint: 'https://acme.openai.azure.com', deployment: 'prod', model: 'gpt-5.5', apiVersion: '2025-04-01-preview' },
    },
    { type: 'snowflake_cortex', config: { account: 'acme-eu1', pat: 'k-snowflake', model: 'claude-3-7-sonnet' } },
    { type: 'databricks', config: { host: 'acme.cloud.databricks.com', token: 'k-databricks', endpoint: 'llama-endpoint' } },
  ],
  dataAgent: {
    openai: {
      model: 'gpt-5.5',
      reasoningLevel: 'high',
      temperature: 0.3,
      phases: { router: { reasoningLevel: 'low' }, sql: { model: 'gpt-4.1', temperature: 0 }, explainer: { model: 'gpt-5.2', temperature: 0.2 } },
    },
    anthropic: {
      reasoningLevel: '2048',
      temperature: 0.5,
      phases: {
        verifier: { reasoningLevel: '2048' },
        explainer: { model: 'claude-haiku-4-5', temperature: 0.2 },
        research_investigate: { reasoningLevel: 'adaptive' },
      },
    },
    azure_openai: {
      model: 'gpt-5',
      reasoningLevel: 'high',
      phases: { router: { model: 'gpt-4o-mini', temperature: 0.4 }, sql: { reasoningLevel: 'medium' }, explainer: { model: 'gpt-4.1', temperature: 0.1 } },
    },
    snowflake_cortex: { temperature: 0.7, phases: { planner: { model: 'mistral-large2', temperature: 0.1 } } },
    databricks: { phases: { sql: { model: 'sql-endpoint', temperature: 0.2 } } },
  },
};

/** One Azure OpenAI provider without a model name or an API version, and no Agent configuration. */
const PLAIN_AZURE: Deployment = {
  providers: [{ type: 'azure_openai', config: { apiKey: 'k-azure', endpoint: 'https://acme.openai.azure.com', deployment: 'gpt-4o' }, isDefault: true }],
  dataAgent: {},
};

type Step = (typeof DATA_AGENT_PHASES)[number] | 'tools';
type Requests = Record<Step, string>;

const OPENAI = 'https://api.openai.com/v1/chat/completions';
const ANTHROPIC = 'https://api.anthropic.com/v1/messages';
/**
 * The deployment is in the address only: a step's `model` chose its effort and
 * temperature, never another deployment. No model name was given to the client,
 * so the body carries the client's own default, which Azure OpenAI ignores.
 */
const AZURE = 'https://acme.openai.azure.com/openai/deployments/prod/chat/completions?api-version=2025-04-01-preview gpt-3.5-turbo';
const SNOWFLAKE = 'https://acme-eu1.snowflakecomputing.com/api/v2/cortex/v1/chat/completions';
const DATABRICKS = 'https://acme.cloud.databricks.com/serving-endpoints/chat/completions';

/**
 * Per provider and step: address, model name and parameters. `tools` is the
 * request of the Deep research investigation, which binds function tools.
 */
const BEFORE: Record<string, Requests> = {
  openai: {
    router: `${OPENAI} gpt-5.5 reasoning_effort=low max_completion_tokens=16000`,
    planner: `${OPENAI} gpt-5.5 reasoning_effort=high max_completion_tokens=16000`,
    sql: `${OPENAI} gpt-4.1 temperature=0 max_completion_tokens=16000`,
    repair: `${OPENAI} gpt-5.5 reasoning_effort=none max_completion_tokens=16000`,
    verifier: `${OPENAI} gpt-5.5 reasoning_effort=low max_completion_tokens=16000`,
    explainer: `${OPENAI} gpt-5.2 reasoning_effort=none temperature=0.2 max_completion_tokens=16000`,
    chart: `${OPENAI} gpt-5.5 reasoning_effort=none max_completion_tokens=16000`,
    research_scope: `${OPENAI} gpt-5.5 reasoning_effort=high max_completion_tokens=16000`,
    research_reflect: `${OPENAI} gpt-5.5 reasoning_effort=low max_completion_tokens=16000`,
    research_investigate: `${OPENAI} gpt-5.5 reasoning_effort=high max_completion_tokens=16000`,
    tools: 'https://api.openai.com/v1/responses gpt-5.5 reasoning.effort=high max_output_tokens=16000 store=false include=reasoning.encrypted_content',
  },
  // The code named no `thinking` with a temperature; the client then sends its own default, `disabled`
  anthropic: {
    router: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=disabled temperature=0.5 max_tokens=16000`,
    planner: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=disabled temperature=0.5 max_tokens=16000`,
    sql: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=disabled temperature=0.5 max_tokens=16000`,
    repair: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=disabled temperature=0.5 max_tokens=16000`,
    verifier: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=enabled:2048 max_tokens=16000`,
    explainer: `${ANTHROPIC} claude-haiku-4-5 thinking=disabled temperature=0.2 max_tokens=16000`,
    chart: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=disabled temperature=0.5 max_tokens=16000`,
    research_scope: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=disabled temperature=0.5 max_tokens=16000`,
    research_reflect: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=disabled temperature=0.5 max_tokens=16000`,
    research_investigate: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=adaptive max_tokens=16000`,
    tools: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=adaptive max_tokens=16000`,
  },
  azure_openai: {
    router: `${AZURE} temperature=0.4 max_completion_tokens=16000`,
    planner: `${AZURE} reasoning_effort=high max_completion_tokens=16000`,
    sql: `${AZURE} reasoning_effort=medium max_completion_tokens=16000`,
    repair: `${AZURE} reasoning_effort=minimal max_completion_tokens=16000`,
    verifier: `${AZURE} reasoning_effort=low max_completion_tokens=16000`,
    explainer: `${AZURE} temperature=0.1 max_completion_tokens=16000`,
    chart: `${AZURE} reasoning_effort=minimal max_completion_tokens=16000`,
    research_scope: `${AZURE} reasoning_effort=high max_completion_tokens=16000`,
    research_reflect: `${AZURE} reasoning_effort=low max_completion_tokens=16000`,
    research_investigate: `${AZURE} reasoning_effort=high max_completion_tokens=16000`,
    // The Responses API has no deployment in its address: it goes in the body
    tools:
      'https://acme.openai.azure.com/openai/responses?api-version=2025-04-01-preview prod reasoning.effort=high max_output_tokens=16000 store=false include=reasoning.encrypted_content',
  },
  snowflake_cortex: {
    ...everyStep(`${SNOWFLAKE} claude-3-7-sonnet temperature=0.7 max_completion_tokens=16000`),
    planner: `${SNOWFLAKE} mistral-large2 temperature=0.1 max_completion_tokens=16000`,
  },
  databricks: {
    ...everyStep(`${DATABRICKS} llama-endpoint temperature=0 max_tokens=16000`),
    sql: `${DATABRICKS} sql-endpoint temperature=0.2 max_tokens=16000`,
  },
};

const RESPONSES = 'https://api.openai.com/v1/responses';
/** One address for all deployments (#1563): the deployment is the `model` of the body. */
const AZURE_V1 = 'https://acme.openai.azure.com/openai/v1/responses';

/** The two steps whose saved level is `adaptive`, on a 4.5 model (#1569). Every other step as before. */
const ANTHROPIC_SINCE_1569: Requests = {
  ...BEFORE.anthropic,
  research_investigate: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=enabled:4096 max_tokens=16000`,
  tools: `${ANTHROPIC} claude-sonnet-4-5-20250929 thinking=enabled:4096 max_tokens=16000`,
};

/**
 * What the deployment sends today with nothing changed (#1562): for `openai` the
 * same model names, efforts, temperatures and limit, on the Responses API, which
 * is told to store nothing. Every other provider as before, Azure OpenAI too.
 */
const RESPONSES_DEFAULT: Record<string, Requests> = {
  ...BEFORE,
  anthropic: ANTHROPIC_SINCE_1569,
  openai: {
    router: `${RESPONSES} gpt-5.5 reasoning.effort=low max_output_tokens=16000 store=false`,
    planner: `${RESPONSES} gpt-5.5 reasoning.effort=high max_output_tokens=16000 store=false`,
    sql: `${RESPONSES} gpt-4.1 temperature=0 max_output_tokens=16000 store=false`,
    repair: `${RESPONSES} gpt-5.5 reasoning.effort=none max_output_tokens=16000 store=false`,
    verifier: `${RESPONSES} gpt-5.5 reasoning.effort=low max_output_tokens=16000 store=false`,
    explainer: `${RESPONSES} gpt-5.2 reasoning.effort=none temperature=0.2 max_output_tokens=16000 store=false`,
    chart: `${RESPONSES} gpt-5.5 reasoning.effort=none max_output_tokens=16000 store=false`,
    research_scope: `${RESPONSES} gpt-5.5 reasoning.effort=high max_output_tokens=16000 store=false`,
    research_reflect: `${RESPONSES} gpt-5.5 reasoning.effort=low max_output_tokens=16000 store=false`,
    research_investigate: `${RESPONSES} gpt-5.5 reasoning.effort=high max_output_tokens=16000 store=false`,
    // Function tools with an effort went to the Responses API before
    tools: BEFORE.openai.tools,
  },
};

/** Azure OpenAI with its switch on (#1563): the same models, efforts, temperatures and limit, at the v1 address. */
const AZURE_SWITCHED_ON: Record<string, Requests> = {
  azure_openai: {
    router: `${AZURE_V1} prod temperature=0.4 max_output_tokens=16000 store=false`,
    planner: `${AZURE_V1} prod reasoning.effort=high max_output_tokens=16000 store=false`,
    sql: `${AZURE_V1} prod reasoning.effort=medium max_output_tokens=16000 store=false`,
    repair: `${AZURE_V1} prod reasoning.effort=minimal max_output_tokens=16000 store=false`,
    verifier: `${AZURE_V1} prod reasoning.effort=low max_output_tokens=16000 store=false`,
    explainer: `${AZURE_V1} prod temperature=0.1 max_output_tokens=16000 store=false`,
    chart: `${AZURE_V1} prod reasoning.effort=minimal max_output_tokens=16000 store=false`,
    research_scope: `${AZURE_V1} prod reasoning.effort=high max_output_tokens=16000 store=false`,
    research_reflect: `${AZURE_V1} prod reasoning.effort=low max_output_tokens=16000 store=false`,
    research_investigate: `${AZURE_V1} prod reasoning.effort=high max_output_tokens=16000 store=false`,
    tools: `${AZURE_V1} prod reasoning.effort=high max_output_tokens=16000 store=false include=reasoning.encrypted_content`,
  },
};

/** Before API version 2024-09-01 Azure OpenAI takes `max_tokens`; without the Responses API the tools stay on Chat Completions. */
const BEFORE_PLAIN_AZURE: Requests = everyStep(
  'https://acme.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-02-01 gpt-3.5-turbo temperature=0 max_tokens=16000',
);

const V1_PLAIN_AZURE: Requests = everyStep(`${AZURE_V1} gpt-4o temperature=0 max_output_tokens=16000 store=false`);

/** Where each provider takes its key. */
const KEYS: Record<string, [string, string]> = {
  'api.openai.com': ['authorization', 'Bearer k-openai'],
  'api.anthropic.com': ['x-api-key', 'k-anthropic'],
  'acme.openai.azure.com': ['api-key', 'k-azure'],
  'acme-eu1.snowflakecomputing.com': ['authorization', 'Bearer k-snowflake'],
  'acme.cloud.databricks.com': ['authorization', 'Bearer k-databricks'],
};

function everyStep(request: string): Requests {
  return Object.fromEntries([...DATA_AGENT_PHASES, 'tools'].map((step) => [step, request])) as Requests;
}

/** The parameters that decide an answer. Texts, tools and the output format of a step are left out. */
const PARAMETERS: [string, (body: any) => unknown][] = [
  ['reasoning_effort', (b) => b.reasoning_effort],
  ['reasoning.effort', (b) => b.reasoning?.effort],
  ['thinking', (b) => (b.thinking ? [b.thinking.type, b.thinking.budget_tokens].filter(Boolean).join(':') : undefined)],
  ['temperature', (b) => b.temperature],
  ['top_p', (b) => b.top_p],
  ['top_k', (b) => b.top_k],
  ['max_tokens', (b) => b.max_tokens],
  ['max_completion_tokens', (b) => b.max_completion_tokens],
  ['max_output_tokens', (b) => b.max_output_tokens],
  ['store', (b) => b.store],
  ['include', (b) => b.include?.join(',')],
];

/** The network edge of the five providers. */
class ProviderStubs {
  readonly requests: string[] = [];
  private real?: typeof fetch;

  install(): void {
    const real = (this.real = globalThis.fetch);
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = new URL(typeof input === 'string' ? input : (input.url ?? input.href));
      if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return real(input, init);
      const key = KEYS[url.hostname];
      if (!key) throw new Error(`A request to ${url.origin}: no provider of the deployment`);
      const headers = new Headers(init?.headers ?? input.headers);
      const body = JSON.parse(String(init?.body ?? '{}'));
      const parameters = PARAMETERS.map(([name, read]) => [name, read(body)] as const).filter(([, value]) => value !== undefined);
      this.requests.push([url.href, body.model, ...parameters.map(([name, value]) => `${name}=${value}`)].join(' '));
      if (headers.get(key[0]) !== key[1]) return json({ error: { message: 'Not the key of this provider' } }, 401);
      return url.hostname === 'api.anthropic.com' ? anthropicReply(body) : url.pathname.endsWith('/responses') ? responsesReply(body) : chatReply(body);
    }) as typeof fetch;
  }

  uninstall(): void {
    if (this.real) globalThis.fetch = this.real;
  }
}

/** The reply to the question "What is a Supplier?": what it asks as a structured reply, else a sentence. */
const ASKED = { kind: 'definition', needs: [{ phrase: 'Supplier', term: 'Supplier' }] };
const TEXT = 'A supplier sells goods.';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const events = (all: unknown[], named = false) =>
  new Response(all.map((e: any) => `${named ? `event: ${e.type}\n` : ''}data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });

function chatReply(body: any): Response {
  const tool: string | undefined = body.tool_choice?.function?.name;
  const message = tool
    ? { role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: tool, arguments: JSON.stringify(ASKED) } }] }
    : { role: 'assistant', content: body.response_format ? JSON.stringify(ASKED) : TEXT };
  const base = { id: 'c1', created: 1, model: body.model };
  const finish_reason = tool ? 'tool_calls' : 'stop';
  if (!body.stream) {
    return json({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason }], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } });
  }
  const part = (delta: object, finish: string | null) => ({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] });
  return events([part(message, null), part({}, finish_reason), '[DONE]']);
}

function responsesReply(body: any): Response {
  const tool: string | undefined = body.tool_choice?.name;
  const text = body.text?.format?.type === 'json_schema' ? JSON.stringify(ASKED) : TEXT;
  const item = tool
    ? { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: tool, arguments: JSON.stringify(ASKED), status: 'completed' }
    : { type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
  const usage = { input_tokens: 7, output_tokens: 3, total_tokens: 10 };
  const reply = { id: 'r1', object: 'response', created_at: 1, status: 'completed', model: body.model, output: [item], usage };
  if (!body.stream) return json(reply);
  const added = tool ? { ...item, arguments: '' } : { ...item, content: [] };
  const delta = tool
    ? { type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: JSON.stringify(ASKED) }
    : { type: 'response.output_text.delta', output_index: 0, item_id: item.id, content_index: 0, delta: text };
  return events([{ type: 'response.output_item.added', output_index: 0, item: added }, delta, { type: 'response.completed', response: reply }], true);
}

function anthropicReply(body: any): Response {
  const tool: string | undefined = body.tool_choice?.name;
  const base = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_sequence: null };
  const usage = { input_tokens: 7, output_tokens: 3 };
  if (!body.stream) {
    const content = tool ? [{ type: 'tool_use', id: 't1', name: tool, input: ASKED }] : [{ type: 'text', text: TEXT }];
    return json({ ...base, content, stop_reason: tool ? 'tool_use' : 'end_turn', usage });
  }
  const start = tool ? { type: 'tool_use', id: 't1', name: tool, input: {} } : { type: 'text', text: '' };
  const delta = tool ? { type: 'input_json_delta', partial_json: JSON.stringify(ASKED) } : { type: 'text_delta', text: TEXT };
  return events(
    [
      { type: 'message_start', message: { ...base, content: [], stop_reason: null, usage } },
      { type: 'content_block_start', index: 0, content_block: start },
      { type: 'content_block_delta', index: 0, delta },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 3 } },
      { type: 'message_stop' },
    ],
    true,
  );
}

describeIfDb('What an upgraded deployment sends to its providers (PostgreSQL, #1395)', () => {
  jest.setTimeout(120_000);
  const environmentBefore = { ...process.env };
  const people = { ana: randomUUID(), ben: randomUUID(), caro: randomUUID() };
  const ontologyId = randomUUID();
  let stubs: ProviderStubs;
  let app: RealApp;
  let api: ApiClient;
  let database: string;
  let db: Client;
  /** Chats of Ana by the provider they name; `none` names none. */
  let chats: Record<string, string>;

  const of = <T = any>(path: string, name: string): T => app.module.get(require(path)[name], { strict: false });

  /** The version before, as its users left it; then `migrate deploy`, the seed, and the start of this version. */
  async function upgrade(name: string, deployment: Deployment) {
    database = `knecta_1395_upgrade_${name}`;
    useEnvironment(database, { OPENAI_API_KEY: 'sk-environment', ANTHROPIC_API_KEY: undefined, AZURE_OPENAI_API_KEY: undefined, LLM_DEFAULT_PROVIDER: undefined });
    const { encrypt, getEncryptionKey } = require('../src/common/utils/encryption.util');
    const later = readdirSync(join(__dirname, '../prisma/migrations'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name > LAST_BEFORE)
      .map((entry) => entry.name);
    await createFreshDatabase(database);
    migrateDatabase(database, { exclude: later });
    db = await openClient(database);
    for (const [index, { type, config, isDefault }] of deployment.providers.entries()) {
      await db.query(
        `INSERT INTO llm_providers (id, type, name, enabled, is_default, encrypted_config, created_at, updated_at) VALUES ($1, $2, $3, true, $4, $5, $6, $6)`,
        [randomUUID(), type, `Our ${type}`, isDefault ?? false, encrypt(JSON.stringify(config), getEncryptionKey()), new Date(Date.UTC(2026, 0, 1, 0, index))],
      );
    }
    await db.query(`INSERT INTO system_settings (id, key, value, updated_at) VALUES ($1, 'global', $2, now())`, [
      randomUUID(),
      JSON.stringify({ agentConfigs: { dataAgent: deployment.dataAgent } }),
    ]);
    for (const [person, id] of Object.entries(people)) {
      await db.query(`INSERT INTO users (id, email, display_name, updated_at) VALUES ($1, $2, $3, now())`, [id, `${person}@example.com`, person]);
    }
    for (const [id, defaultProvider] of [[people.ben, 'anthropic'], [people.caro, 'azure_openai']]) {
      await db.query(`INSERT INTO user_settings (id, user_id, value, updated_at) VALUES ($1, $2, $3, now())`, [randomUUID(), id, JSON.stringify({ theme: 'system', defaultProvider })]);
    }
    // Business concepts only: answered without a warehouse or a graph
    await db.query(`INSERT INTO ontologies (id, name, status, updated_at) VALUES ($1, 'Purchasing', 'ready', now())`, [ontologyId]);
    await db.query(`INSERT INTO ontology_business_models (id, ontology_id, name, updated_at) VALUES ($1, $2, 'Purchasing', now())`, [randomUUID(), ontologyId]);
    await db.query(
      `INSERT INTO ontology_concepts (id, ontology_id, name, type, description, updated_at) VALUES ($1, $2, 'Supplier', 'entity', 'A company we buy from.', now())`,
      [randomUUID(), ontologyId],
    );
    chats = {};
    for (const provider of ['none', ...deployment.providers.map(({ type }) => type)]) {
      chats[provider] = randomUUID();
      await db.query(`INSERT INTO data_chats (id, name, ontology_id, owner_id, llm_provider, updated_at) VALUES ($1, 'Old', $2, $3, $4, now())`, [
        chats[provider],
        ontologyId,
        people.ana,
        provider === 'none' ? null : provider,
      ]);
    }

    migrateDatabase(database);
    seedDatabase(database);
    await db.query(`INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM users u, roles r WHERE r.name = 'contributor' ON CONFLICT DO NOTHING`);

    // Before the application: the clients keep the fetch they are made with
    stubs = new ProviderStubs();
    stubs.install();
    app = await bootRealApp();
    api = new ApiClient(app.app);
  }

  async function stop() {
    await app?.close();
    stubs?.uninstall();
    await db?.end();
    if (database) await dropDatabase(database);
  }

  const taken = () => stubs.requests.splice(0);

  /** Every step's request of a question in a chat, each made by the clients the Data Agent uses. */
  async function requestsOf(chatId: string): Promise<Requests> {
    const prisma = of('../src/prisma/prisma.service', 'PrismaService');
    const llm = of('../src/llm/llm.service', 'LlmService');
    const { resolveAnswerModel } = require('../src/data-agent/agent/answer-model');
    const chat = await prisma.dataChat.findUniqueOrThrow({ where: { id: chatId } });
    const choice = await of('../src/llm/model-choice.service', 'ModelChoiceService').decide({ id: chat.ownerId, roles: ['contributor'] }, { chat });
    expect(choice).not.toHaveProperty('notice');
    const settings = await of('../src/settings/system-settings/system-settings.service', 'SystemSettingsService').getSettings();
    const { ref, config } = await resolveAnswerModel(llm, choice, settings.agentConfigs?.dataAgent);
    // What `AgentService.clientOptions` gives with the default settings
    const client = { maxRetries: 0, timeoutMs: 120_000, maxOutputTokens: 16_000 };
    const { models } = await llm.getPhaseModels(ref, config, client);
    taken();
    const sent: Partial<Requests> = {};
    for (const phase of DATA_AGENT_PHASES) {
      await models[phase].invoke([new HumanMessage('Hello')]);
      sent[phase] = taken().join(' + ');
    }
    const { model } = await llm.getToolCallingModel(ref, config, 'research_investigate', client);
    const probe = { type: 'function', function: { name: 'probe', description: 'Probe', parameters: { type: 'object', properties: {} } } };
    await model.bindTools([probe]).invoke([new HumanMessage('Hello')]);
    sent.tools = taken().join(' + ');
    return sent as Requests;
  }

  /** The switch of Administration, read from PostgreSQL whenever a client is built. */
  const responsesApi = (enabled: boolean, key: 'openaiResponsesApi' | 'azureOpenaiResponsesApi' = 'openaiResponsesApi') =>
    db.query(`UPDATE system_settings SET value = jsonb_set(value, '{llm}', $1::jsonb) WHERE key = 'global'`, [JSON.stringify({ [key]: { enabled } })]);

  /** As after the upgrade: nobody has changed a switch. */
  const nothingStored = () => db.query(`UPDATE system_settings SET value = value - 'llm' WHERE key = 'global'`);

  /** Asks over HTTP and returns the requests the answer made, with what the message says of its model. */
  async function ask(person: keyof typeof people, chatId?: string) {
    const token = app.module.get(JwtService).sign({ sub: people[person], email: `${person}@example.com`, roles: ['contributor'] });
    const send = async (path: string, status: number, body?: object) => {
      const res = await api.send('post', `/api/data-agent/chats${path}`, { token, body });
      expect({ status: res.status, text: res.status === status ? '' : res.text }).toEqual({ status, text: '' });
      return res.body?.data;
    };
    const id: string = chatId ?? (await send('', 201, { name: 'New', ontologyId })).id;
    const messageId = (await send(`/${id}/messages`, 201, { content: 'What is a Supplier?' })).assistantMessage.id;
    taken();
    await send(`/${id}/messages/${messageId}/stream`, 200);
    const { rows } = await db.query('SELECT status, metadata FROM data_chat_messages WHERE id = $1', [messageId]);
    const { status, metadata } = rows[0];
    return { status, provider: metadata.answerModel?.provider, notice: metadata.modelNotice, requests: taken() };
  }

  afterAll(() => {
    for (const key of Object.keys(process.env)) if (!(key in environmentBefore)) delete process.env[key];
    Object.assign(process.env, environmentBefore);
  });

  describe('a provider of each type, with Agent configuration', () => {
    beforeAll(() => upgrade('types', EVERY_TYPE), 240_000);
    afterAll(stop);

    it.each(EVERY_TYPE.providers.map(({ type }) => type))('a chat that names %s: every step keeps its model and parameters, openai on the Responses API', async (type) => {
      expect(await requestsOf(chats[type])).toEqual(RESPONSES_DEFAULT[type]);
    });

    it('a chat that names none: the default provider', async () => {
      expect(await requestsOf(chats.none)).toEqual(RESPONSES_DEFAULT.openai);
    });

    /** An answer about a term makes two requests: what the question asks (router) and the explanation. */
    const answerOf = (type: string, sent: Record<string, Requests> = RESPONSES_DEFAULT) => ({
      status: 'complete',
      provider: `Our ${type}`,
      notice: undefined,
      requests: [sent[type].router, sent[type].explainer],
    });

    it.each(['none', ...EVERY_TYPE.providers.map(({ type }) => type)])('a question in the old chat with provider %s, over HTTP', async (type) => {
      expect(await ask('ana', chats[type])).toEqual(answerOf(type === 'none' ? 'openai' : type));
    });

    it('a question in a new chat: the default provider of the person, else the one of the platform', async () => {
      expect(await ask('ana')).toEqual(answerOf('openai'));
      expect(await ask('ben')).toEqual(answerOf('anthropic'));
      expect(await ask('caro')).toEqual(answerOf('azure_openai'));
    });

    it('with the Responses API switched off, openai sends what it sent before: every step, and a question over HTTP', async () => {
      await responsesApi(false);
      try {
        expect(await requestsOf(chats.openai)).toEqual(BEFORE.openai);
        expect(await requestsOf(chats.none)).toEqual(BEFORE.openai);
        expect(await ask('ana', chats.openai)).toEqual(answerOf('openai', BEFORE));
        expect(await ask('ana')).toEqual(answerOf('openai', BEFORE));
      } finally {
        await nothingStored();
      }
    });

    it('Azure OpenAI sends what it sent before, and with its own switch on calls the v1 address (#1563)', async () => {
      expect(await requestsOf(chats.azure_openai)).toEqual(BEFORE.azure_openai);
      expect(await ask('ana', chats.azure_openai)).toEqual(answerOf('azure_openai', BEFORE));
      await responsesApi(true, 'azureOpenaiResponsesApi');
      try {
        expect(await requestsOf(chats.azure_openai)).toEqual(AZURE_SWITCHED_ON.azure_openai);
        expect(await ask('ana', chats.azure_openai)).toEqual(answerOf('azure_openai', AZURE_SWITCHED_ON));
        expect(await requestsOf(chats.openai)).toEqual(RESPONSES_DEFAULT.openai);
      } finally {
        await nothingStored();
      }
    });
  });

  describe('one Azure OpenAI provider, nothing configured', () => {
    beforeAll(() => upgrade('azure', PLAIN_AZURE), 240_000);
    afterAll(stop);

    it.each(['none', 'azure_openai'])('a chat with provider %s: every step sends what it sent before, and with the switch on calls the v1 address', async (type) => {
      expect(await requestsOf(chats[type])).toEqual(BEFORE_PLAIN_AZURE);
      await responsesApi(true, 'azureOpenaiResponsesApi');
      try {
        expect(await requestsOf(chats[type])).toEqual(V1_PLAIN_AZURE);
      } finally {
        await nothingStored();
      }
    });
  });
});
