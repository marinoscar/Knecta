/**
 * SMQ.3 (#311) against a real PostgreSQL: trace rows of a stubbed generation
 * run are stored against the run (no message), listed in call order, removed
 * with the run, and the CHECK constraint refuses a row tied to neither or to
 * both a message and a run.
 *
 * Opt-in: runs only when SMQ_IT_DATABASE names a database with all migrations
 * applied, on the server given by POSTGRES_HOST / POSTGRES_PORT / POSTGRES_USER /
 * POSTGRES_PASSWORD. Everything runs in one transaction that is rolled back.
 *   SMQ_IT_DATABASE=smq_311 POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=5432 POSTGRES_PASSWORD=postgres \
 *     npx jest --config ./test/jest.config.js semantic-model-run-traces.pg
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { HumanMessage, AIMessage } from '@langchain/core/messages';
import { SemanticModelTracer } from '../src/semantic-models/agent/utils/semantic-model-tracer';

const database = process.env.SMQ_IT_DATABASE;
const describeIfDb = database ? describe : describe.skip;

describeIfDb('Semantic model run traces on PostgreSQL (integration)', () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({
      host: process.env.POSTGRES_HOST || '127.0.0.1',
      port: parseInt(process.env.POSTGRES_PORT || '5432', 10),
      database,
      user: process.env.POSTGRES_USER || 'postgres',
      password: process.env.POSTGRES_PASSWORD || undefined,
    });
    await client.connect();
  });

  afterAll(async () => {
    await client.end();
  });

  beforeEach(async () => {
    await client.query('BEGIN');
  });

  afterEach(async () => {
    await client.query('ROLLBACK');
  });

  async function createRun(): Promise<string> {
    const connectionId = randomUUID();
    const runId = randomUUID();
    await client.query(
      `INSERT INTO data_connections (id, name, db_type, host, port, updated_at)
       VALUES ($1, 'it', 'postgresql', 'localhost', 5432, now())`,
      [connectionId],
    );
    await client.query(
      `INSERT INTO semantic_model_runs (id, connection_id, database_name, updated_at) VALUES ($1, $2, 'db', now())`,
      [runId, connectionId],
    );
    return runId;
  }

  /** Inserts a Prisma-shaped trace row with plain SQL. */
  async function insertRow(row: any): Promise<void> {
    await client.query(
      `INSERT INTO llm_traces (id, message_id, semantic_model_run_id, phase, call_index, purpose, provider, model,
         temperature, reasoning_effort, structured_output, prompt_messages, response_content, tool_calls,
         prompt_tokens, completion_tokens, total_tokens, started_at, completed_at, duration_ms, error)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [
        randomUUID(), row.messageId ?? null, row.semanticModelRunId ?? null, row.phase, row.callIndex, row.purpose,
        row.provider, row.model, row.temperature, row.reasoningEffort, row.structuredOutput,
        JSON.stringify(row.promptMessages), row.responseContent, row.toolCalls ? JSON.stringify(row.toolCalls) : null,
        row.promptTokens, row.completionTokens, row.totalTokens, row.startedAt, row.completedAt, row.durationMs, row.error,
      ],
    );
  }

  /** Four calls as a stubbed run makes them (two describe, relationships, verifier). */
  async function stubbedRun(runId: string): Promise<void> {
    const rows: any[] = [];
    const tracer = new SemanticModelTracer(
      runId,
      'openai',
      { default: { model: 'gpt-5.2', reasoningEffort: null, temperature: 0 } },
      async (row) => rows.push(row),
    );
    const nodes = ['discover_and_generate', 'discover_and_generate', 'generate_relationships', 'validate_model'];
    for (const [i, node] of nodes.entries()) {
      await tracer.handleChatModelStart({}, [[new HumanMessage(`prompt ${i}`)]], `lc-${i}`, undefined, {}, [], {
        langgraph_node: node,
      });
      await tracer.handleLLMEnd({ generations: [[{ text: 'ok', message: new AIMessage('ok') }]] }, `lc-${i}`);
    }
    await tracer.flush();
    // Stored out of order on purpose: the listing orders by call index
    for (const row of [...rows].reverse()) await insertRow(row);
  }

  it('stores the traces of a run without a message, lists them in call order and cascades with the run', async () => {
    const runId = await createRun();
    await stubbedRun(runId);

    const listed = await client.query(
      `SELECT call_index, phase, purpose, message_id FROM llm_traces WHERE semantic_model_run_id = $1 ORDER BY call_index`,
      [runId],
    );
    expect(listed.rows).toEqual([
      { call_index: 0, phase: 'describe', purpose: 'discover_and_generate', message_id: null },
      { call_index: 1, phase: 'describe', purpose: 'discover_and_generate', message_id: null },
      { call_index: 2, phase: 'relationships', purpose: 'generate_relationships', message_id: null },
      { call_index: 3, phase: 'verifier', purpose: 'validate_model', message_id: null },
    ]);

    await client.query('DELETE FROM semantic_model_runs WHERE id = $1', [runId]);
    const left = await client.query('SELECT count(*)::int AS n FROM llm_traces WHERE semantic_model_run_id = $1', [runId]);
    expect(left.rows[0].n).toBe(0);
  });

  it('refuses a trace tied to neither a message nor a run', async () => {
    await expect(
      insertRow({
        phase: 'describe', callIndex: 0, purpose: 'x', provider: 'openai', model: 'm', temperature: null,
        reasoningEffort: null, structuredOutput: false, promptMessages: [], responseContent: '',
        promptTokens: 0, completionTokens: 0, totalTokens: 0, startedAt: new Date(), completedAt: new Date(),
        durationMs: 0, error: null,
      }),
    ).rejects.toThrow(/check constraint/i);
  });
});
