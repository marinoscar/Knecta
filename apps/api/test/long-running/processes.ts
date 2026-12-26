/**
 * The long-running processes of Knecta (epic #812, section 3): how each is
 * started and read, where the test holds it in its middle, and how it is
 * expected to end after a restart. `long-running.pg` runs the same cases over
 * every row.
 */
import { randomUUID } from 'crypto';
import type { ApiProcess, Request, Response } from './harness';
import { SUITE, World } from './world';

export interface State {
  state: 'running' | 'done' | 'interrupted' | 'other';
  /** What was read, for the failure message. */
  detail: string;
}

type Fixture = Record<string, any>;

export interface LongProcess {
  name: string;
  /** Where the work waits, in `api-process.ts`. */
  gate: string;
  /** What must exist before the start, made on `api` with no gate armed. */
  prepare(api: ApiProcess, world: World): Promise<Fixture>;
  /** The request that does the work, or starts it. */
  request(fx: Fixture, world: World): Request;
  /** A stream that only watches the work: cut together with the start. */
  watch?(api: ApiProcess, fx: Fixture, world: World): Promise<Request>;
  read(api: ApiProcess, fx: Fixture, world: World): Promise<State>;
  expected: 'interrupted' | 'resumed';
  /** Starts the same work again after the restart. */
  again?(api: ApiProcess, fx: Fixture, world: World): Promise<Response>;
  /** Restart cases that run together share a wave; a wave is one process that is killed. */
  wave?: number;
  /** Cases that do not apply, with the reason. */
  na?: Partial<Record<'disconnect' | 'twoProcesses' | 'again', string>>;
}

/** Processes of the epic's table that are one request: nothing is stored as running, so no case applies. */
export const ONE_REQUEST: Array<{ name: string; reason: string }> = [
  {
    name: 'semantic model validate',
    reason: 'one request that checks a document in memory; no job, no row that says running',
  },
  {
    name: 'semantic model import',
    reason:
      'one request with one write; no job: a cut connection does not stop it, and a restart rolls it back or keeps it whole',
  },
  { name: 'schema drift', reason: 'one read-only request; it stores nothing' },
  {
    name: 'relationship and metric recheck',
    reason: 'one request, proxy limit 60 s; it writes the outcome once and no running state',
  },
  { name: 'dataset query test', reason: 'one read-only request; it stores nothing' },
];

// ─── Reading a job ──────────────────────────────────────────────────────────

/** The `JobProgressView` somewhere in an answer. */
function viewIn(value: any): any {
  if (!value || typeof value !== 'object') return null;
  if (Array.isArray(value.steps) && typeof value.status === 'string' && 'stepCount' in value)
    return value;
  for (const child of Object.values(value)) {
    const found = viewIn(child);
    if (found) return found;
  }
  return null;
}

function stateOfView(body: any): State {
  const view = viewIn(body);
  if (!view)
    return { state: 'other', detail: `no progress in ${JSON.stringify(body).slice(0, 400)}` };
  const detail = `status=${view.status} errorCode=${view.errorCode} steps=${view.steps.map((s: any) => `${s.key}:${s.state}`).join(',')}`;
  if (view.status === 'running' || view.status === 'queued') return { state: 'running', detail };
  if (view.status === 'completed') return { state: 'done', detail };
  const interrupted =
    view.errorCode === 'interrupted' || view.steps.some((s: any) => s.errorCode === 'interrupted');
  return { state: interrupted ? 'interrupted' : 'other', detail };
}

const readJob = async (api: ApiProcess, url: string) =>
  stateOfView(await api.ok({ method: 'GET', url }));

/** A deletion is done when its object answers 404. */
async function readDeletion(api: ApiProcess, url: string): Promise<State> {
  const res = await api.request({ method: 'GET', url });
  if (res.status === 404) return { state: 'done', detail: '404' };
  if (!res.data?.deletion) return { state: 'other', detail: `${res.status} without a deletion` };
  return stateOfView(res.data.deletion);
}

const post = (url: string, body?: unknown): Request => ({ method: 'POST', url, body });
const get = (url: string): Request => ({ method: 'GET', url });

/** Reads until the work is no longer running. */
export async function settled(
  api: ApiProcess,
  read: () => Promise<State>,
  timeoutMs = 90_000
): Promise<State> {
  let state!: State;
  await api
    .until('the work to end', async () => (state = await read()).state !== 'running', timeoutMs)
    .catch(() => undefined);
  return state;
}

// ─── Objects to work on ─────────────────────────────────────────────────────

const unique = (what: string) => `${what} ${randomUUID().slice(0, 8)}`;

/** Waits for the value index that a build refreshes by itself. */
async function valuesIdle(api: ApiProcess, ontologyId: string) {
  await api.until('the value index of the new ontology', async () => {
    const view = viewIn(await api.ok(get(`/ontologies/${ontologyId}/values`)));
    return view !== null && view.status !== 'running';
  });
}

async function newOntology(
  api: ApiProcess,
  world: World,
  semanticModelId = world.fixture.semanticModelId
): Promise<string> {
  const { id } = await api.ok(post('/ontologies', { name: unique('Ventas'), semanticModelId }));
  await settled(api, () => readJob(api, `/ontologies/${id}`));
  await valuesIdle(api, id);
  return id;
}

const selection = (world: World) =>
  ['customers', 'orders'].map((table) => ({
    connectionId: world.fixture.connectionId,
    database: world.fixture.database,
    schema: world.fixture.schema,
    table,
  }));

async function newModel(api: ApiProcess, world: World): Promise<string> {
  const run = await api.ok(
    post('/semantic-models/runs', { name: unique('Pedidos'), selection: selection(world) })
  );
  const state = await settled(api, () => readJob(api, `/semantic-models/runs/${run.id}`));
  if (state.state !== 'done') throw new Error(`The model was not generated: ${state.detail}`);
  return (await world.db.semanticModelRun.findUniqueOrThrow({ where: { id: run.id } }))
    .semanticModelId!;
}

/** The newest run of a model, or of a name. */
const runId = async (world: World, where: { semanticModelId?: string; name?: string }) =>
  (await world.db.semanticModelRun.findFirstOrThrow({ where, orderBy: { createdAt: 'desc' } })).id;

async function watchRun(
  api: ApiProcess,
  world: World,
  where: { semanticModelId?: string; name?: string }
): Promise<Request> {
  await api.until('the run', async () => (await world.db.semanticModelRun.count({ where })) > 0);
  return post(`/semantic-models/runs/${await runId(world, where)}/stream`);
}

// ─── Ontologies ─────────────────────────────────────────────────────────────

const ontologyCreate: LongProcess = {
  name: 'ontology create',
  gate: 'embeddings',
  expected: 'interrupted',
  prepare: async () => ({ ontologyName: unique('Ventas') }),
  request: (fx, world) =>
    post('/ontologies', { name: fx.ontologyName, semanticModelId: world.fixture.semanticModelId }),
  async read(api, fx, world) {
    fx.ontologyId ??= (
      await world.db.ontology.findFirstOrThrow({ where: { name: fx.ontologyName } })
    ).id;
    return readJob(api, `/ontologies/${fx.ontologyId}`);
  },
  again: (api, fx) => api.request(post(`/ontologies/${fx.ontologyId}/build/retry`)),
};

const ontologyRebuild: LongProcess = {
  name: 'ontology rebuild',
  gate: 'embeddings',
  expected: 'interrupted',
  prepare: async (api, world) => ({ ontologyId: await newOntology(api, world) }),
  request: (fx) => post(`/ontologies/${fx.ontologyId}/rebuild`),
  read: (api, fx) => readJob(api, `/ontologies/${fx.ontologyId}`),
  again: (api, fx) => api.request(post(`/ontologies/${fx.ontologyId}/rebuild`)),
};

const ontologyRetry: LongProcess = {
  name: 'ontology build retry',
  gate: 'embeddings',
  expected: 'interrupted',
  async prepare(api, world) {
    await api.fail('embeddings');
    try {
      return { ontologyId: await newOntology(api, world) };
    } finally {
      await api.disarm('embeddings');
    }
  },
  request: (fx) => post(`/ontologies/${fx.ontologyId}/build/retry`),
  read: (api, fx) => readJob(api, `/ontologies/${fx.ontologyId}`),
  again: (api, fx) => api.request(post(`/ontologies/${fx.ontologyId}/build/retry`)),
};

const ontologyDeletion: LongProcess = {
  name: 'ontology deletion',
  gate: 'deletion.graph',
  expected: 'resumed',
  prepare: async (api, world) => ({ ontologyId: await newOntology(api, world) }),
  request: (fx) => ({ method: 'DELETE', url: `/ontologies/${fx.ontologyId}` }),
  read: (api, fx) => readDeletion(api, `/ontologies/${fx.ontologyId}`),
  na: { again: 'it finishes by itself and the ontology is gone' },
};

const doctor: LongProcess = {
  name: 'Ontology Doctor check-up',
  gate: 'doctor',
  expected: 'interrupted',
  prepare: async (api, world) => ({ ontologyId: await newOntology(api, world) }),
  request: (fx) => post(`/ontologies/${fx.ontologyId}/doctor/runs`, { tier: 'quick' }),
  async read(api, fx, world) {
    fx.runId ??= (
      await world.db.ontologyDoctorRun.findFirstOrThrow({
        where: { ontologyId: fx.ontologyId },
        orderBy: { createdAt: 'desc' },
      })
    ).id;
    return readJob(api, `/ontologies/${fx.ontologyId}/doctor/runs/${fx.runId}`);
  },
  again: (api, fx) =>
    api.request(post(`/ontologies/${fx.ontologyId}/doctor/runs`, { tier: 'quick' })),
};

const valueRefresh: LongProcess = {
  name: 'value index refresh',
  gate: 'columnStats',
  expected: 'interrupted',
  prepare: async (api, world) => ({ ontologyId: await newOntology(api, world) }),
  request: (fx) => post(`/ontologies/${fx.ontologyId}/values/refresh`),
  read: (api, fx) => readJob(api, `/ontologies/${fx.ontologyId}/values`),
  again: (api, fx) => api.request(post(`/ontologies/${fx.ontologyId}/values/refresh`)),
};

// ─── Semantic models ────────────────────────────────────────────────────────

const generation: LongProcess = {
  name: 'semantic model generation',
  gate: 'llm.semantic',
  expected: 'interrupted',
  prepare: async () => ({ runName: unique('Pedidos') }),
  request: (fx, world) =>
    post('/semantic-models/runs', { name: fx.runName, selection: selection(world) }),
  watch: (api, fx, world) => watchRun(api, world, { name: fx.runName }),
  async read(api, fx, world) {
    fx.runId ??= await runId(world, { name: fx.runName });
    return readJob(api, `/semantic-models/runs/${fx.runId}`);
  },
  again: (api, fx, world) =>
    api.request(post('/semantic-models/runs', { name: fx.runName, selection: selection(world) })),
};

const regeneration: LongProcess = {
  name: 'semantic model regeneration',
  gate: 'llm.semantic',
  expected: 'interrupted',
  prepare: async (api, world) => ({ modelId: await newModel(api, world) }),
  request: (fx) =>
    post(`/semantic-models/${fx.modelId}/runs`, { scope: 'datasets', datasets: ['customers'] }),
  watch: async (api, fx, world) => {
    await api.until(
      'the run',
      async () =>
        (await world.db.semanticModelRun.count({
          where: { semanticModelId: fx.modelId, status: 'executing' },
        })) > 0
    );
    return post(
      `/semantic-models/runs/${await runId(world, { semanticModelId: fx.modelId })}/stream`
    );
  },
  async read(api, fx, world) {
    fx.runId ??= await runId(world, { semanticModelId: fx.modelId });
    return readJob(api, `/semantic-models/runs/${fx.runId}`);
  },
  again: (api, fx) =>
    api.request(
      post(`/semantic-models/${fx.modelId}/runs`, { scope: 'datasets', datasets: ['customers'] })
    ),
};

const synonyms: LongProcess = {
  name: 'bulk synonym suggestions',
  gate: 'llm.synonyms',
  expected: 'interrupted',
  prepare: async (api, world) => ({ modelId: await newModel(api, world) }),
  request: (fx) => post(`/semantic-models/${fx.modelId}/suggestions/synonyms`, {}),
  async read(api, fx, world) {
    fx.jobId ??= (
      await world.db.semanticModelSuggestionJob.findFirstOrThrow({
        where: { semanticModelId: fx.modelId },
        orderBy: { startedAt: 'desc' },
      })
    ).id;
    return readJob(api, `/semantic-models/${fx.modelId}/suggestions/synonyms/${fx.jobId}`);
  },
  again: (api, fx) => api.request(post(`/semantic-models/${fx.modelId}/suggestions/synonyms`, {})),
};

const modelDeletion: LongProcess = {
  name: 'semantic model deletion',
  gate: 'modelDeletion',
  expected: 'resumed',
  prepare: async (api, world) => ({ modelId: await newModel(api, world) }),
  request: (fx) => ({ method: 'DELETE', url: `/semantic-models/${fx.modelId}` }),
  read: (api, fx) => readDeletion(api, `/semantic-models/${fx.modelId}`),
  na: { again: 'it finishes by itself and the model is gone' },
};

// ─── Data import ────────────────────────────────────────────────────────────

const dataImport: LongProcess = {
  name: 'data import',
  gate: 'upload',
  expected: 'interrupted',
  prepare: async (api, world) => ({ importId: await world.upload(api) }),
  request: (fx) => post('/data-imports/runs', { importId: fx.importId }),
  watch: async (api, fx, world) => {
    await api.until(
      'the run',
      async () => (await world.db.dataImportRun.count({ where: { importId: fx.importId } })) > 0
    );
    const run = await world.db.dataImportRun.findFirstOrThrow({ where: { importId: fx.importId } });
    return post(`/data-imports/runs/${run.id}/stream`);
  },
  async read(api, fx, world) {
    fx.runId ??= (
      await world.db.dataImportRun.findFirstOrThrow({
        where: { importId: fx.importId },
        orderBy: { createdAt: 'desc' },
      })
    ).id;
    return readJob(api, `/data-imports/runs/${fx.runId}`);
  },
  again: (api, fx) => api.request(post('/data-imports/runs', { importId: fx.importId })),
};

// ─── Data Agent answers ─────────────────────────────────────────────────────

async function newMessage(api: ApiProcess, chatId: string, mode: 'standard' | 'deep_research') {
  // The fake model knows the pack's questions
  const content =
    mode === 'standard'
      ? 'How many customers do we have?'
      : 'How many customers do we have and how many products are in each category?';
  const sent = await api.ok(post(`/data-agent/chats/${chatId}/messages`, { content, mode }));
  return sent.assistantMessage.id as string;
}

function answer(mode: 'standard' | 'deep_research'): LongProcess {
  return {
    name:
      mode === 'standard' ? 'Data Agent answer (standard)' : 'Data Agent answer (Deep research)',
    gate: 'llm.agent',
    expected: 'interrupted',
    async prepare(api, world) {
      await api.ok({
        method: 'PATCH',
        url: `/ontologies/${world.fixture.ontologyId}`,
        body: { dataAgentEnabled: true },
      });
      const chat = await api.ok(
        post('/data-agent/chats', { name: unique('Ventas'), ontologyId: world.fixture.ontologyId })
      );
      return { chatId: chat.id, messageId: await newMessage(api, chat.id, mode) };
    },
    // The stream request does the work
    request: (fx) => post(`/data-agent/chats/${fx.chatId}/messages/${fx.messageId}/stream`),
    async read(api, fx) {
      const chat = await api.ok(get(`/data-agent/chats/${fx.chatId}`));
      const message = chat.messages.find((m: any) => m.id === fx.messageId);
      const detail = `status=${message.status} error=${message.metadata?.error}`;
      if (message.status === 'generating') return { state: 'running', detail };
      if (message.status === 'complete') return { state: 'done', detail };
      return { state: message.metadata?.error === 'interrupted' ? 'interrupted' : 'other', detail };
    },
    async again(api, fx) {
      const messageId = await newMessage(api, fx.chatId, mode);
      return api.request(post(`/data-agent/chats/${fx.chatId}/messages/${messageId}/stream`));
    },
  };
}

// ─── Benchmarks ─────────────────────────────────────────────────────────────

const benchmarkBody = () => ({
  name: unique('Ventas'),
  suite: SUITE,
  arms: [{ label: 'fake', provider: 'openai', model: 'fake-model' }],
  questionIds: ['st_customer_count', 'j2_products_per_category'],
  trialsPerQuestion: 1,
});

const benchmarkRun: LongProcess = {
  name: 'benchmark run',
  gate: 'llm.agent',
  expected: 'resumed',
  wave: 2,
  prepare: async () => ({ body: benchmarkBody() }),
  request: (fx) => post('/benchmarks', fx.body),
  async read(api, fx, world) {
    fx.id ??= (await world.db.benchmark.findFirstOrThrow({ where: { name: fx.body.name } })).id;
    const { status } = await api.ok(get(`/benchmarks/${fx.id}`));
    const trials = await world.db.benchmarkTrial.findMany({
      where: { benchmarkId: fx.id },
      orderBy: { slot: 'asc' },
    });
    const detail = `status=${status} trials=${trials.map((t) => `${t.status}/${t.verdict}/${t.failureReason ?? ''}`).join(',')}`;
    if (status === 'queued' || status === 'running') return { state: 'running', detail };
    return { state: status === 'completed' ? 'done' : 'other', detail };
  },
  async again(api, fx) {
    fx.body = benchmarkBody();
    return api.request(post('/benchmarks', fx.body));
  },
  na: {
    twoProcesses:
      'the runner assumes one API process (docs/specs/BENCHMARKS.md, "One at a time"): it has no claim, and a second process that starts records the trial in flight as interrupted; several replicas are #801',
  },
};

const checks: LongProcess = {
  name: 'benchmark component checks',
  gate: 'embeddings',
  expected: 'interrupted',
  prepare: async () => ({}),
  request: () => post('/benchmarks/checks', { suite: SUITE }),
  async read(api, fx, world) {
    fx.id ??= (
      await world.db.benchmarkCheckRun.findFirstOrThrow({ orderBy: { startedAt: 'desc' } })
    ).id;
    return readJob(api, `/benchmarks/checks/${fx.id}`);
  },
  again: (api) => api.request(post('/benchmarks/checks', { suite: SUITE })),
};

const install = (key: string): LongProcess => ({
  name: 'benchmark suite install',
  gate: 'suite.load',
  expected: 'interrupted',
  prepare: async () => ({}),
  request: () => post(`/benchmarks/suites/${key}/install`),
  read: (api) => readJob(api, `/benchmarks/suites/${key}`),
  again: (api) => api.request(post(`/benchmarks/suites/${key}/install`)),
});

const uninstall: LongProcess = {
  name: 'benchmark suite uninstall',
  gate: 'suite.drop',
  expected: 'interrupted',
  wave: 3,
  // A suite whose connection or model another object uses cannot be uninstalled (409): what the other cases made goes first
  async prepare(api, world) {
    const remove = async (url: string) => {
      const res = await api.request({ method: 'DELETE', url });
      if (res.status >= 300 && res.status !== 404)
        throw new Error(`DELETE ${url}: ${res.status} ${JSON.stringify(res.body)}`);
      await api.until(
        `${url} to be gone`,
        async () => (await api.request(get(url))).status === 404
      );
    };
    for (const { id } of await world.db.ontology.findMany({
      where: { name: { startsWith: 'Ventas' } },
    }))
      await remove(`/ontologies/${id}`);
    for (const { id } of await world.db.semanticModel.findMany({
      where: { name: { startsWith: 'Pedidos' } },
    }))
      await remove(`/semantic-models/${id}`);
    return {};
  },
  request: () => ({ method: 'DELETE', url: `/benchmarks/suites/${SUITE}` }),
  async read(api, _fx, world) {
    const detail = await api.ok(get(`/benchmarks/suites/${SUITE}`));
    if (detail.state === 'not_installed') return { state: 'done', detail: 'not_installed' };
    // The row and its job are read one after the other, and the end of the uninstall deletes both: read again
    if (detail.state === 'uninstalling' && !detail.progress)
      return { state: 'running', detail: 'uninstalling, without a job' };
    // Its own objects are gone by now: the job view is all that is left
    return stateOfView(detail.progress);
  },
  again: (api) => api.request({ method: 'DELETE', url: `/benchmarks/suites/${SUITE}` }),
};

const generated: LongProcess = {
  name: 'benchmark generated semantics',
  gate: 'llm.semantic',
  expected: 'interrupted',
  prepare: async () => ({}),
  request: () => post(`/benchmarks/suites/${SUITE}/generated`, { regenerate: true }),
  read: (api) => readJob(api, `/benchmarks/suites/${SUITE}/generated`),
  again: (api) => api.request(post(`/benchmarks/suites/${SUITE}/generated`, { regenerate: true })),
};

const publicPack: LongProcess = {
  name: 'benchmark public pack install',
  gate: 'pack',
  expected: 'interrupted',
  // An earlier case can have left it installed
  async prepare(api) {
    const { state } = await api.ok(get('/benchmarks/public-packs/bird-minidev'));
    if (state !== 'not_installed') {
      await api.ok({ method: 'DELETE', url: '/benchmarks/public-packs/bird-minidev' });
      await api.until(
        'the pack to be removed',
        async () =>
          (await api.ok(get('/benchmarks/public-packs/bird-minidev'))).state === 'not_installed'
      );
    }
    return {};
  },
  request: () =>
    post('/benchmarks/public-packs/bird-minidev/install', { acknowledgeSourceAndLicence: true }),
  read: (api) => readJob(api, '/benchmarks/public-packs/bird-minidev'),
  again: (api) =>
    api.request(
      post('/benchmarks/public-packs/bird-minidev/install', { acknowledgeSourceAndLicence: true })
    ),
};

/** In the order of the disconnect cases: the suite install makes what the others work on, and the uninstall removes it. */
export const DISCONNECT: LongProcess[] = [
  install(SUITE),
  ontologyCreate,
  ontologyRebuild,
  ontologyRetry,
  ontologyDeletion,
  doctor,
  valueRefresh,
  generation,
  regeneration,
  synonyms,
  modelDeletion,
  dataImport,
  answer('standard'),
  answer('deep_research'),
  benchmarkRun,
  checks,
  generated,
  publicPack,
  uninstall,
];

/** The restart and two-process cases. Another suite is installed, so that the fixture stays for the others. */
export const RESTART: LongProcess[] = DISCONNECT.map((process) =>
  process.name === 'benchmark suite install' ? install('knecta-two-sources') : process
);
