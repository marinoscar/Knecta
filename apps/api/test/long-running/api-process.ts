/**
 * One API process of `long-running/`: the real `src/main.ts`, with the chat
 * model, the embeddings and the object storage replaced, and with gates where
 * the test holds work in the middle. The test kills it with SIGKILL, so nothing
 * here releases or ends anything.
 *
 * Commands and events go over the IPC channel of `child_process.fork`.
 */
import 'reflect-metadata';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Readable } from 'stream';
import { RunnableLambda } from '@langchain/core/runnables';
import { NestFactory } from '@nestjs/core';
import { EmbeddingService } from '../../src/embedding/embedding.service';
import { LlmService } from '../../src/llm/llm.service';
import { DiscoveryService } from '../../src/discovery/discovery.service';
import { NeoOntologyService } from '../../src/ontologies/neo-ontology.service';
import { DoctorPipeline } from '../../src/ontologies/doctor/doctor-pipeline.service';
import { DoctorScheduleTask } from '../../src/ontologies/doctor/doctor-schedule.task';
import { SemanticModelDeletionStore } from '../../src/semantic-models/deletion/semantic-model-deletion.store';
import { SuiteDatabase } from '../../src/benchmarks/suites/suite-database';
import { SuiteRegistry } from '../../src/benchmarks/suites/suite-registry';
import { PublicPackService } from '../../src/benchmarks/public-packs/public-pack.service';
import { BIRD_MINIDEV_PACK } from '../../src/benchmarks/public-packs/adapters/bird-minidev';
import { S3StorageProvider } from '../../src/storage/providers/s3/s3-storage.provider';
import { JobRunner } from '../../src/common/jobs/job-runner';
import { GraphFence } from '../../src/ontologies/build/graph-fence';
import { GroundingService } from '../../src/ontologies/grounding/grounding.service';
import { JoinPathResolverService } from '../../src/ontologies/join-paths/join-path-resolver.service';
import {
  bulkPromptFields,
  grounded,
} from '../../src/semantic-models/suggestions/__tests__/fake-suggest-llm';
import { FakeResearchLlm } from '../helpers/fake-research-llm';
import { FakeSemanticLlm, goldAnswers } from '../helpers/fake-semantic-llm';

// ─── Gates ──────────────────────────────────────────────────────────────────

/** `hold`: callers wait until the process ends or `release`; `fail`: they are rejected. */
const armed = new Map<string, 'hold' | 'fail'>();
const waiting = new Map<string, Array<() => void>>();

async function gate(name: string): Promise<void> {
  const mode = armed.get(name);
  if (!mode) return;
  if (mode === 'fail') throw new Error(`gate ${name} fails`);
  await new Promise<void>((resolve) => {
    waiting.set(name, [...(waiting.get(name) ?? []), resolve]);
    process.send!({ event: 'held', gate: name });
  });
}

/** Puts a gate in front of an async method. */
function gated(
  prototype: any,
  method: string,
  name: string,
  when: (...args: any[]) => boolean = () => true
) {
  const original = prototype[method];
  if (typeof original !== 'function') throw new Error(`No method ${method} to hold`);
  prototype[method] = async function (this: unknown, ...args: unknown[]) {
    if (when(...args)) await gate(name);
    return original.apply(this, args);
  };
}

// ─── The fake models ────────────────────────────────────────────────────────

const suite = new SuiteRegistry().load('knecta-fixture');
const questions = suite.questions as Array<{ id: string; question: string; referenceSql?: string }>;
const sql = new Map(questions.map((q) => [q.question, q.referenceSql!]));
const osi = suite.manifest.buildSemanticModel().semantic_model[0] as any;
const SEMANTIC_CALLS = [
  'describe_dataset',
  'generate_relationships',
  'suggest_domains',
  'propose_metrics',
  'verify_model',
];
const semantic = new FakeSemanticLlm(goldAnswers(() => suite.manifest.buildSemanticModel()));

const sub = (id: string, concepts: string[]) => ({
  id,
  text: questions.find((q) => q.id === id)!.question,
  concepts,
});

/** The Data Agent's model of #450, which also answers the semantic-model agent and the bulk synonyms. */
class FakeLlm extends FakeResearchLlm {
  constructor() {
    super(
      (text) => sql.get(text) ?? null,
      [
        sub('st_customer_count', ['Customer']),
        sub('j2_products_per_category', ['Product', 'Category']),
      ],
      (statement) => {
        const datasets = osi.datasets
          .map((d: any) => d.name)
          .filter((n: string) => new RegExp(`\\b${n}\\b`, 'i').test(statement));
        const relationships = osi.relationships
          .filter((r: any) => datasets.includes(r.from) && datasets.includes(r.to))
          .map((r: any) => r.name);
        return { datasets, relationships };
      }
    );
  }

  private held(name: string, inner: { invoke: (input: any, config?: any) => Promise<any> }): any {
    return RunnableLambda.from(async (input: unknown, config) => {
      await gate(name);
      return inner.invoke(input, config);
    });
  }

  withStructuredOutput(schema: any, options?: { name?: string }): any {
    if (SEMANTIC_CALLS.includes(options?.name ?? ''))
      return this.held('llm.semantic', semantic.withStructuredOutput(schema, options));
    const agent = super.withStructuredOutput(schema);
    return {
      // The bulk synonyms are told by their prompt
      invoke: async (messages: any, config?: any) => {
        const prompt = String(messages[0]?.content ?? '');
        const names = bulkPromptFields(prompt);
        if (names.length > 0) {
          await gate('llm.synonyms');
          const parsed = {
            fields: names.map((name) => ({ name, suggestions: [grounded(`synonym of ${name}`)] })),
          };
          return {
            parsed,
            raw: {
              content: '',
              usage_metadata: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
            },
          };
        }
        await gate('llm.agent');
        return agent.invoke(messages, config);
      },
    };
  }

  bindTools(tools: unknown): any {
    return this.held('llm.agent', super.bindTools(tools));
  }

  async *_streamResponseChunks(messages: any) {
    await gate('llm.agent');
    yield* super._streamResponseChunks(messages);
  }
}

const llm = new FakeLlm();
const PHASES = [
  'default',
  'router',
  'planner',
  'sql',
  'repair',
  'verifier',
  'explainer',
  'chart',
  'research_scope',
  'research_reflect',
  'research_investigate',
];
Object.assign(LlmService.prototype, {
  getEnabledProviders: async () => [
    { id: 'fake-openai', name: 'openai', type: 'openai', enabled: true, isDefault: true },
  ],
  getChatModel: async () => llm,
  getDefaultProvider: async () => 'openai',
  modelFacts: async () => [],
  resolveModelName: async () => 'fake-model',
  getPhaseModels: async () => ({
    models: Object.fromEntries(PHASES.map((phase) => [phase, llm])),
    info: Object.fromEntries(
      PHASES.map((phase) => [phase, { model: 'fake-model', reasoningEffort: null, temperature: 0 }])
    ),
  }),
  getToolCallingModel: async () => ({ model: llm, withoutReasoning: null }),
});

const vector = (text: string): number[] => {
  const seed = createHash('sha256').update(text).digest();
  return Array.from({ length: 1536 }, (_, i) => (seed[i % 32] - 128) / 128 + (i % 7) / 100);
};
const embeddings = {
  getDimensions: () => 1536,
  getProviderName: () => 'fake',
  generateEmbedding: async (text: string) => (await gate('embeddings'), vector(text)),
  generateEmbeddings: async (texts: string[]) => (await gate('embeddings'), texts.map(vector)),
};
Object.assign(EmbeddingService.prototype, {
  getProvider: () => embeddings,
  getEnabledProviders: () => [{ name: 'fake', enabled: true, dimensions: 1536, isDefault: true }],
  getDefaultProvider: () => 'fake',
});

// ─── The object storage: a directory that outlives the process ──────────────

const root = process.env.LR_STORAGE!;
const fileOf = (key: string) => path.join(root, encodeURIComponent(key));
Object.assign(S3StorageProvider.prototype, {
  async upload(key: string, body: Readable | Buffer) {
    const chunks: Buffer[] = [];
    if (Buffer.isBuffer(body)) chunks.push(body);
    else for await (const chunk of body) chunks.push(Buffer.from(chunk));
    if (key.includes('/tables/')) await gate('upload');
    fs.writeFileSync(fileOf(key), Buffer.concat(chunks));
    return { key, bucket: 'long-running', location: key, size: Buffer.concat(chunks).length };
  },
  async download(key: string) {
    return Readable.from([fs.readFileSync(fileOf(key))]);
  },
  async delete(key: string) {
    fs.rmSync(fileOf(key), { force: true });
  },
  async deleteByPrefix(prefix: string) {
    const gone = fs.readdirSync(root).filter((name) => name.startsWith(encodeURIComponent(prefix)));
    gone.forEach((name) => fs.rmSync(path.join(root, name), { force: true }));
    return gone.length;
  },
  async exists(key: string) {
    return fs.existsSync(fileOf(key));
  },
  getBucket: () => 'long-running',
});

// ─── Where the other work is held, each in its middle ───────────────────────

// Ontology deletion: its second of five steps
gated(NeoOntologyService.prototype, 'deleteGraph', 'deletion.graph');
// Semantic model deletion: everything but the model's own row is gone
gated(SemanticModelDeletionStore.prototype, 'finish', 'modelDeletion');
// Value index refresh: counting the first field
gated(DiscoveryService.prototype, 'getColumnStats', 'columnStats');
// Suite install and uninstall
gated(SuiteDatabase.prototype, 'loadData', 'suite.load');
gated(SuiteDatabase.prototype, 'dropAll', 'suite.drop');
// Public pack install: data loaded, gold SQL not yet checked
gated(PublicPackService.prototype, 'checkGoldSql', 'pack');
// Doctor check-up: after the first stage
const stagesOf = DoctorPipeline.prototype.stagesOf;
DoctorPipeline.prototype.stagesOf = function (tier) {
  return stagesOf
    .call(this, tier)
    .map((stage, i) =>
      i === 0 ? stage : { ...stage, run: async (ctx) => (await gate('doctor'), stage.run(ctx)) }
    );
};

// The schedule is off (`world.ts`); the log of the process shows each tick and that it started nothing
const tick = DoctorScheduleTask.prototype.tick;
DoctorScheduleTask.prototype.tick = async function (this: DoctorScheduleTask) {
  const result = await tick.call(this);
  console.log(
    `doctor schedule tick ${new Date().toISOString()} status=${result.status} started=${result.started}`
  );
  return result;
};

// The one download: a stand-in archive instead of the publisher's
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  if (String(input) !== BIRD_MINIDEV_PACK.artifacts[0].url) return realFetch(input, init);
  const archive = fs.readFileSync(process.env.LR_BIRD_ZIP!);
  return new Response(archive, {
    status: 200,
    headers: { 'content-length': String(archive.length) },
  });
}) as typeof fetch;

// ─── The graph and its copies in memory (`graph-version`, SRV.1) ────────────

// A build that fails after its graph was written
gated(NeoOntologyService.prototype, 'checkCounts', 'graph.check');
// A write of the business projection: its layer is read, the lock not yet taken
gated(GraphFence.prototype, 'serialize', 'projection.write');

const loads = { catalog: 0, topology: 0 };
const loadCatalog = (GroundingService.prototype as any).loadCatalog;
(GroundingService.prototype as any).loadCatalog = function (this: unknown, ...args: unknown[]) {
  loads.catalog++;
  return loadCatalog.apply(this, args);
};
const loadTopology = (JoinPathResolverService.prototype as any).loadTopology;
(JoinPathResolverService.prototype as any).loadTopology = async function (
  this: unknown,
  ...args: unknown[]
) {
  loads.topology++;
  const topology = await loadTopology.apply(this, args);
  // Read, and not yet returned
  await gate('topology.loaded');
  return topology;
};

let app: { get: (type: any, options: { strict: boolean }) => any };
const create = NestFactory.create.bind(NestFactory);
(NestFactory as any).create = async (...args: Parameters<typeof create>) =>
  (app = await create(...args));

const calls: Record<string, (...args: any[]) => unknown> = {
  loads: () => loads,
  join: (ontologyId: string, datasets: string[]) =>
    app.get(JoinPathResolverService, { strict: false }).resolve(ontologyId, datasets),
  pack: async (ontologyId: string, question: string) => {
    const pack = await app
      .get(GroundingService, { strict: false })
      .buildContextPack(ontologyId, question);
    return { datasets: pack.datasets.map((d: any) => d.name), joins: pack.joins };
  },
};

// ─── Commands ───────────────────────────────────────────────────────────────

let runner: JobRunner | undefined;
const bootstrap = JobRunner.prototype.onApplicationBootstrap;
JobRunner.prototype.onApplicationBootstrap = function (this: JobRunner) {
  runner = this;
  return bootstrap.call(this);
};

process.on('message', async (message: { id: number; cmd: string; gate?: string; args?: any[] }) => {
  const { id, cmd } = message;
  if (calls[cmd]) {
    const result = await Promise.resolve(calls[cmd](...(message.args ?? []))).catch((error) => ({
      error: String(error?.message ?? error),
    }));
    process.send!({ reply: id, result });
    return;
  }
  const name = message.gate!;
  if (cmd === 'hold') armed.set(name, 'hold');
  if (cmd === 'fail') armed.set(name, 'fail');
  if (cmd === 'disarm' || cmd === 'release') armed.delete(name);
  if (cmd === 'release')
    waiting
      .get(name)
      ?.splice(0)
      .forEach((open) => open());
  if (cmd === 'busy') {
    const until = Date.now() + Number(name);
    while (Date.now() < until);
  }
  if (cmd === 'sweep') {
    // Twice, a moment apart: the first can find the round of the start-up still running
    const types = [...(runner as any).types.keys()] as string[];
    for (let round = 0; round < 2; round++) {
      await Promise.all(types.map((type) => runner!.sweep(type)));
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    process.send!({ reply: id, result: types });
    return;
  }
  process.send!({ reply: id });
});
process.on('disconnect', () => process.exit(0));

require('../../src/main');
