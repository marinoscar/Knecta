import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import neo4j from 'neo4j-driver';
import type { NeoGraphService } from '../../../neo-graph/neo-graph.service';
import { GRAPH_COUNT_CYPHER, GRAPH_COUNT_TIMEOUT_MS, GraphCountReader } from '../graph-count-reader.service';

const WRITE_CLAUSE = /\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|DROP|FOREACH|LOAD)\b/i;

const record = (part: string, counts: Record<string, number>) => ({
  get: (key: string) =>
    key === 'part' ? part : Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, neo4j.int(v)])),
});

/** A session whose read answers with `answer()`. */
function setup(answer: () => Promise<unknown>) {
  const run = jest.fn(answer);
  const session = {
    executeRead: jest.fn((work: (tx: { run: typeof run }) => Promise<unknown>, _config?: unknown) => work({ run })),
    executeWrite: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
  };
  const getSession = jest.fn(() => session);
  const reader = new GraphCountReader({ getSession } as unknown as NeoGraphService);
  return { reader, session, run, getSession };
}

const failWith = (code: string, message = 'boom') => () => Promise.reject(Object.assign(new Error(message), { code }));

describe('GraphCountReader statements', () => {
  const statements = GRAPH_COUNT_CYPHER.split(/\bUNION ALL\b/);

  it.each(statements.map((s) => [s.trim().split('\n')[0], s]))('filters by ontologyId and writes nothing: %s', (_first, s) => {
    expect(s).toMatch(/MATCH \(n:\w+ \{ontologyId: \$ontologyId\}\)/);
    expect(s.match(/\bMATCH\b/g)).toHaveLength(1);
    expect(s).not.toMatch(WRITE_CLAUSE);
  });

  it('runs no statement but that one, in a read transaction', () => {
    const source = readFileSync(join(__dirname, '../graph-count-reader.service.ts'), 'utf8');

    expect(source.match(/\.run\(/g)).toHaveLength(1);
    expect(source).toContain('tx.run(GRAPH_COUNT_CYPHER, { ontologyId })');
    expect(source).not.toMatch(/executeWrite|writeTransaction/);
    expect(source.match(/\bMATCH\b/g)).toHaveLength(statements.length);
  });
});

describe('GraphCountReader.read', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('returns the counts per part as numbers, read-only, for the ontology asked', async () => {
    const { reader, session, run } = setup(async () => ({
      records: [
        record('physical', { Dataset: 2, HAS_FIELD: 3, RELATES_TO: 1 }),
        record('physical', { Field: 3 }),
        record('business', { Concept: 4 }),
      ],
    }));

    await expect(reader.read('onto-1')).resolves.toEqual({
      reachable: true,
      physical: { Dataset: 2, Field: 3, Metric: 0, OntologyMeta: 0, HAS_FIELD: 3, RELATES_TO: 1, USES: 0 },
      // A label without nodes gives no row and is 0.
      business: { Concept: 4, ConceptRelationship: 0 },
    });
    expect(run).toHaveBeenCalledWith(GRAPH_COUNT_CYPHER, { ontologyId: 'onto-1' });
    expect(session.executeRead).toHaveBeenCalledWith(expect.any(Function), { timeout: GRAPH_COUNT_TIMEOUT_MS });
    expect(session.executeWrite).not.toHaveBeenCalled();
    expect(session.close).toHaveBeenCalled();
  });

  it.each([
    [neo4j.error.SERVICE_UNAVAILABLE, 'unavailable'],
    [neo4j.error.SESSION_EXPIRED, 'unavailable'],
    ['Neo.ClientError.Security.Unauthorized', 'access_denied'],
    ['Neo.ClientError.Transaction.TransactionTimedOut', 'timeout'],
    ['Neo.ClientError.Statement.SyntaxError', 'query_failed'],
    ['', 'query_failed'],
  ])('answers unreachable for %s as %s, without logging the error text', async (code, reason) => {
    const { reader, session } = setup(failWith(code, 'secret-detail'));

    await expect(reader.read('onto-1')).resolves.toEqual({ reachable: false, reason });
    expect(warn.mock.calls.flat().join(' ')).not.toContain('secret-detail');
    expect(session.close).toHaveBeenCalled();
  });

  it('answers unreachable when no session can be opened', async () => {
    const reader = new GraphCountReader({
      getSession: () => {
        throw new Error('no driver');
      },
    } as unknown as NeoGraphService);

    await expect(reader.read('onto-1')).resolves.toEqual({ reachable: false, reason: 'query_failed' });
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('close failed'))],
    ['throws', () => { throw new Error('close failed'); }],
    ['returns nothing', () => undefined],
  ])('keeps the counts when closing the session %s', async (_label, close) => {
    const { reader, session } = setup(async () => ({ records: [record('physical', { Dataset: 2 })] }));
    session.close.mockImplementation(close as () => Promise<void>);

    await expect(reader.read('onto-1')).resolves.toMatchObject({ reachable: true, physical: { Dataset: 2 } });
  });

  it('gives up at its own time limit', async () => {
    const { reader, session } = setup(() => new Promise(() => undefined));

    await expect(reader.read('onto-1', { timeoutMs: 20 })).resolves.toEqual({ reachable: false, reason: 'timeout' });
    expect(session.close).toHaveBeenCalled();
  });

  it('opens no session when already aborted', async () => {
    const { reader, getSession } = setup(async () => ({ records: [] }));

    await expect(reader.read('onto-1', { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(getSession).not.toHaveBeenCalled();
  });

  it('rejects, not "unreachable", when aborted while reading', async () => {
    const { reader, session } = setup(() => new Promise(() => undefined));
    const controller = new AbortController();
    const reading = reader.read('onto-1', { signal: controller.signal });
    controller.abort();

    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(session.close).toHaveBeenCalled();
  });
});
