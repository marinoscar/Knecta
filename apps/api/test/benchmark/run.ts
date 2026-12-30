/**
 * Data Agent benchmark runner, the developer path (epic #108, DA2.1; BM.23).
 *
 *   npm run benchmark:data-agent -- [--runs 3] [--category join_2] [--compare old.json]
 *
 * Needs PostgreSQL, Neo4j and a real LLM key, but no running API (see
 * docs/TESTING.md). It shares the pack, the grading rules and the scorecard
 * with the product feature (src/benchmarks/); the report carries the same
 * scorecard object as GET /api/benchmarks/:id/scorecard. It does not run in the
 * default CI job; use the manual "Data Agent benchmark" workflow.
 */
import 'dotenv/config';
import 'reflect-metadata';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { startAiUsage } from '../../src/ai-usage/ai-usage-context';
import { CliOptions, parseArgs, USAGE } from './lib/cli';
import { checkEnvironment, benchmarkProvider } from './lib/env';
import { gradedOnRows, loadQuestions, selectQuestions } from '../../src/benchmarks/suites/questions';
import { QUESTIONS_PATH, VERIFIED_QUERIES_PATH } from './lib/pack';
import { renderComparison, buildReport, buildQuestionResult, renderMarkdown } from './lib/report';
import { computeRunMetrics, countQueryCalls } from '../../src/benchmarks/grading/metrics';
import { gradeRun } from '../../src/benchmarks/grading/grade';
import { extractReferenceTables, retrievalRecall } from '../../src/benchmarks/grading/retrieval';
import { costOfAnswer, usdOrUnknown, type TraceUsage } from '../../src/llm/pricing';
import { BenchmarkQuestion, BenchmarkReport, QuestionResult, ResultSet, RunResult, TimedEvent, TraceRow } from './lib/types';

function readReport(file: string): BenchmarkReport {
  const report = JSON.parse(fs.readFileSync(file, 'utf8')) as BenchmarkReport;
  if (report.schemaVersion !== 1) throw new Error(`${file}: unsupported report schemaVersion ${report.schemaVersion}`);
  return report;
}

function gitSha(): string | null {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return null;
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<number> {
  let opts: CliOptions;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error((err as Error).message);
    return 2;
  }
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }

  // Compare two existing reports: no services needed.
  if (opts.compare && opts.current) {
    console.log(renderComparison(readReport(opts.compare), readReport(opts.current)));
    return 0;
  }

  const questionsAll = loadQuestions(QUESTIONS_PATH);
  const selected = selectQuestions(questionsAll, {
    category: opts.category ?? undefined,
    ids: opts.ids,
    limit: opts.limit ?? undefined,
  });
  if (selected.length === 0) {
    console.error('No questions match the filter.');
    return 2;
  }

  const env = checkEnvironment(process.env);
  if (!env.ok) {
    console.error('The benchmark cannot start: the environment is incomplete.\n');
    for (const m of env.messages) console.error(`  - ${m}`);
    console.error('\nSee docs/TESTING.md, "Benchmarks", for the full list.');
    return 2;
  }

  // Loaded late: these modules need the application and its configuration.
  const { NestFactory } = await import('@nestjs/core');
  const { AppModule } = await import('../../src/app.module');
  const { PrismaService } = await import('../../src/prisma/prisma.service');
  const { LlmService } = await import('../../src/llm/llm.service');
  const { DataAgentService } = await import('../../src/data-agent/data-agent.service');
  const { DataAgentAgentService } = await import('../../src/data-agent/agent/agent.service');
  const { ensureBenchmarkOntology, ensureValueIndex } = await import('./lib/bootstrap');
  const { loadFixture, Warehouse, warehouseConfigFromEnv } = await import('./lib/warehouse');

  const log = (msg: string) => console.log(`[benchmark] ${msg}`);
  const cfg = warehouseConfigFromEnv();

  if (!opts.skipFixture) await loadFixture(cfg, log);

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  const warehouse = new Warehouse(cfg);
  try {
    await warehouse.connect();
    const prisma = app.get(PrismaService, { strict: false });
    const llm = app.get(LlmService, { strict: false });
    const dataAgent = app.get(DataAgentService, { strict: false });
    const agent = app.get(DataAgentAgentService, { strict: false });
    const setup = await ensureBenchmarkOntology(app, cfg, log);
    await ensureValueIndex(app, setup.ontologyId, log);

    // DA2.15: with --verified-queries the benchmark ontology holds the file's
    // verified queries; without it, none (the with/without comparison).
    const { VerifiedQueriesController } = await import('../../src/ontologies/verified-queries/verified-queries.controller');
    const { loadVerifiedQueries, syncVerifiedQueries } = await import('../../src/benchmarks/suites/verified-queries');
    const verifiedEntries =
      opts.verifiedQueries === null
        ? []
        : loadVerifiedQueries(opts.verifiedQueries === 'default' ? VERIFIED_QUERIES_PATH : opts.verifiedQueries);
    const verifiedCount = await syncVerifiedQueries(
      app.get(VerifiedQueriesController, { strict: false }),
      setup.ontologyId,
      setup.userId,
      verifiedEntries,
      log,
    );

    const provider = benchmarkProvider(process.env);
    const temperature = process.env.BENCHMARK_LLM_TEMPERATURE !== undefined ? Number(process.env.BENCHMARK_LLM_TEMPERATURE) : 0;
    const providerConfig = { model: process.env.BENCHMARK_LLM_MODEL || undefined, temperature };
    const answerModel = await agent.namedAnswerModel(provider, providerConfig);
    const model = await llm.resolveModelName(provider, providerConfig);
    log(`provider=${provider} model=${model} temperature=${temperature} runs=${opts.runs} questions=${selected.length}`);

    // Reference results, computed once.
    const references = new Map<string, ResultSet | string>();
    for (const q of selected) {
      if (!q.referenceSql) continue;
      try {
        references.set(q.id, await warehouse.query(q.referenceSql));
      } catch (err) {
        references.set(q.id, `reference SQL failed: ${(err as Error).message}`);
        console.warn(`[benchmark] reference SQL of ${q.id} failed: ${(err as Error).message}`);
      }
    }

    const runsByQuestion = new Map<string, RunResult[]>(selected.map((q) => [q.id, []]));

    // Checkpoint: every finished run is appended to a JSONL file, so a killed run
    // resumes where it stopped (a question is skipped when it and all of its
    // follow-ups are done for that run number).
    fs.mkdirSync(opts.outDir, { recursive: true });
    const checkpointPath = path.join(opts.outDir, 'checkpoint.jsonl');
    const done = new Map<string, RunResult>();
    if (fs.existsSync(checkpointPath)) {
      for (const line of fs.readFileSync(checkpointPath, 'utf8').split('\n').filter(Boolean)) {
        const rec = JSON.parse(line) as { id: string; result: RunResult };
        done.set(`${rec.id}:${rec.result.run}`, rec.result);
      }
      if (done.size) log(`resuming: ${done.size} finished runs found in ${checkpointPath}`);
    }
    const needsRun = (qid: string, run: number): boolean =>
      !done.has(`${qid}:${run}`) || selected.some((c) => c.followUpOf === qid && needsRun(c.id, run));
    const chatByKey = new Map<string, string>();
    // The bootstrap made this user and the ontology; the runner asks as an administrator
    const asker = { id: setup.userId, roles: ['admin'] };

    for (let run = 1; run <= opts.runs; run++) {
      for (const q of selected) {
        if (!needsRun(q.id, run)) {
          runsByQuestion.get(q.id)!.push(done.get(`${q.id}:${run}`)!);
          continue;
        }
        const chatId =
          (q.followUpOf && chatByKey.get(`${q.followUpOf}:${run}`)) ||
          (await dataAgent.createChat({ name: `benchmark ${q.id} #${run}`, ontologyId: setup.ontologyId } as any, asker)).id;
        chatByKey.set(`${q.id}:${run}`, chatId);

        const { assistantMessage } = await dataAgent.createMessagePair(chatId, q.question, asker);
        const events: TimedEvent[] = [];
        const startedAt = Date.now();
        try {
          await startAiUsage({ userId: setup.userId, feature: 'benchmarks', countsTowardCap: false }, () =>
            agent.executeAgent(
              chatId,
              assistantMessage.id,
              q.question,
              setup.userId,
              (event) => events.push({ at: Date.now(), event }),
              answerModel,
              false,
              // #1160: a benchmark counts today in UTC, so results compare
              { todayZone: 'UTC' },
            ),
          );
        } catch (err) {
          events.push({ at: Date.now(), event: { type: 'message_error', message: (err as Error).message } });
        }
        const endedAt = Date.now();

        // Traces are persisted fire-and-forget: wait briefly for them.
        const expectedCalls = events.filter((e) => e.event.type === 'llm_call_end').length;
        let traces: Array<TraceRow & TraceUsage> = [];
        for (let attempt = 0; attempt < 20; attempt++) {
          traces = (await prisma.llmTrace.findMany({
            where: { messageId: assistantMessage.id },
            select: {
              phase: true,
              purpose: true,
              provider: true,
              model: true,
              promptTokens: true,
              completionTokens: true,
              totalTokens: true,
              durationMs: true,
              startedAt: true,
              error: true,
            },
          })) as unknown as Array<TraceRow & TraceUsage>;
          if (traces.length >= expectedCalls) break;
          await sleep(250);
        }

        const metrics = computeRunMetrics({ events, startedAt, endedAt, traces });
        metrics.retrievalRecall = retrievalRecall(extractReferenceTables(q.referenceSql), metrics.retrievedTables ?? []);

        const ref = references.get(q.id);
        let actual: ResultSet | null = null;
        let actualError: string | null = null;
        if (gradedOnRows(q) && metrics.finalSql) {
          try {
            actual = await warehouse.query(metrics.finalSql);
          } catch (err) {
            actualError = (err as Error).message;
          }
        }
        const grade =
          typeof ref === 'string'
            ? { correct: false, failureReason: ref }
            : gradeRun(q, metrics, { reference: ref, actual, actualError, queryCalls: countQueryCalls(events) });

        // Priced with the built-in price table (no `benchmarks.prices` overrides).
        const cost = costOfAnswer(traces);
        const result: RunResult = {
          run,
          correct: grade.correct,
          failureReason: grade.failureReason,
          metrics,
          costUsd: usdOrUnknown(cost),
          costKnown: cost.known,
        };
        runsByQuestion.get(q.id)!.push(result);
        fs.appendFileSync(checkpointPath, JSON.stringify({ id: q.id, result }) + '\n');
        log(
          `run ${run}/${opts.runs} ${q.id}: ${grade.correct ? 'PASS' : 'FAIL'} ${(metrics.durationMs / 1000).toFixed(1)}s ${metrics.llmCalls} calls${grade.failureReason ? ` (${grade.failureReason.slice(0, 100)})` : ''}`,
        );
      }
    }

    const results: QuestionResult[] = selected.map((q: BenchmarkQuestion) =>
      buildQuestionResult({ id: q.id, category: q.category, question: q.question, expect: q.expect }, runsByQuestion.get(q.id)!),
    );
    const filterText = [opts.category && `category=${opts.category}`, opts.ids.length && `id=${opts.ids.join(',')}`, opts.limit && `limit=${opts.limit}`]
      .filter(Boolean)
      .join(' ');
    const report = buildReport(
      {
        provider,
        model,
        temperature,
        runsPerQuestion: opts.runs,
        questionCount: selected.length,
        filter: filterText || null,
        fixtureFingerprint: setup.fingerprint,
        gitSha: gitSha(),
        verifiedQueries: verifiedCount,
      },
      results,
    );

    fs.mkdirSync(opts.outDir, { recursive: true });
    const jsonPath = path.join(opts.outDir, 'benchmark-report.json');
    const mdPath = path.join(opts.outDir, 'benchmark-report.md');
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
    const markdown = renderMarkdown(report);
    fs.writeFileSync(mdPath, markdown);
    console.log(`\n${markdown}`);
    log(`wrote ${jsonPath} and ${mdPath}`);

    if (opts.compare) {
      console.log(renderComparison(readReport(opts.compare), report));
    }
    return 0;
  } finally {
    await warehouse.close().catch(() => undefined);
    await app.close().catch(() => undefined);
  }
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`Benchmark failed: ${err instanceof Error ? err.stack || err.message : err}`);
    process.exit(1);
  });
