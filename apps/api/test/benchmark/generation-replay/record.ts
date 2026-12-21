/**
 * Re-record the generation replay answers (SMQ.10, #318) from a real chat
 * model. Spends tokens: one describe call per fixture table (13), one
 * relationships call (two when it answers nothing), one metrics call and one
 * review call. Runs the same graph and fixture warehouse as the replay spec
 * (DuckDB in memory), captures each structured answer and writes
 * `answers/knecta-fixture.json` with `source: "model"`. Review the diff and
 * the replay spec's figures before committing the new file.
 *
 *   cd apps/api
 *   OPENAI_API_KEY=... OPENAI_MODEL=<model> \
 *     npx ts-node --transpile-only --project tsconfig.json test/benchmark/generation-replay/record.ts
 *   # or ANTHROPIC_API_KEY=... ANTHROPIC_MODEL=<model>
 *
 * Optional: RECORD_OUT=<path> writes elsewhere.
 */
import * as fs from 'fs';
import { duckEngine, fixtureDiscovery } from './fixture-warehouse';
import { ANSWERS_PATH, recordingModel, type RecordedAnswers } from './replay-model';
import { runReplay } from './run-replay';
import { FIXTURE_PACK } from '../lib/pack';

async function realModel(): Promise<{ model: unknown; provider: string; name: string }> {
  if (process.env.OPENAI_API_KEY) {
    const { ChatOpenAI } = await import('@langchain/openai');
    const name = process.env.OPENAI_MODEL;
    if (!name) throw new Error('Set OPENAI_MODEL');
    return { model: new ChatOpenAI({ model: name }), provider: 'openai', name };
  }
  if (process.env.ANTHROPIC_API_KEY) {
    const { ChatAnthropic } = await import('@langchain/anthropic');
    const name = process.env.ANTHROPIC_MODEL;
    if (!name) throw new Error('Set ANTHROPIC_MODEL');
    return { model: new ChatAnthropic({ model: name }), provider: 'anthropic', name };
  }
  throw new Error('Set OPENAI_API_KEY or ANTHROPIC_API_KEY (and the model name): recording calls a real model');
}

async function main() {
  const { model, provider, name } = await realModel();
  const sink: Partial<RecordedAnswers> & { describe: Record<string, unknown> } = { describe: {} };
  const engine = await duckEngine();
  try {
    const result = await runReplay(recordingModel(model, sink), fixtureDiscovery(engine));
    if (result.status !== 'completed') throw new Error(`The run did not complete (${result.status}); nothing written`);
  } finally {
    await engine.close();
  }
  const out: RecordedAnswers = {
    format: 1,
    source: 'model',
    note: `Recorded from ${provider} ${name} with test/benchmark/generation-replay/record.ts.`,
    suite: { key: FIXTURE_PACK.key, version: FIXTURE_PACK.version },
    recordedWith: { provider, model: name, at: new Date().toISOString() },
    describe: sink.describe,
    relationships: sink.relationships ?? null,
    metrics: sink.metrics ?? null,
    review: sink.review ?? { findings: [] },
    ...(sink.repair !== undefined ? { repair: sink.repair } : {}),
  };
  const file = process.env.RECORD_OUT || ANSWERS_PATH;
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  // eslint-disable-next-line no-console
  console.log(`Wrote ${Object.keys(out.describe).length} describe answers, relationships, metrics and review to ${file}`);
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
