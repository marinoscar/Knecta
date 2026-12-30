import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import * as ts from 'typescript';

/**
 * Epic #812 (D11): work that outlives a request starts in one place, the
 * `JobRunner` of `common/jobs`, which gives it a claim, a sign of life, a sweep
 * and a clean stop. Everywhere else, a promise that nobody waits for is a small
 * one, listed below, that loses nothing when the process stops.
 *
 * It reads the code without types, so a call that is neither awaited, nor
 * marked `void`, nor followed by `.catch` is not seen.
 */
const SRC = join(__dirname, '..', '..', 'src');

/** Promises nobody waits for that are no job: at most this many in a file. */
const NOT_A_JOB: Record<string, { atMost: number; why: string }> = {
  'benchmarks/runner/benchmarks.service.ts': { atMost: 1, why: 'the trial loop: its rows say where it was, and the next API start goes on with it' },
  'common/excel/stream-xlsx.ts': { atMost: 1, why: 'a download written while the request sends it: it ends with its reader' },
  'common/request-budget.ts': { atMost: 1, why: 'the race of a request against its budget: the request waits' },
  'common/shared-limits/postgres-shared-limit-store.ts': { atMost: 1, why: 'trims the unknown sign-in rows, best effort, so that the answer of an unknown email takes no longer' },
  'common/shutdown.ts': { atMost: 1, why: 'the exit of the process' },
  'connections/catalog-cache/catalog-listing-cache.service.ts': { atMost: 1, why: 'a listing that requests wait for' },
  'connections/drivers/postgresql.driver.ts': { atMost: 1, why: 'closes a login that failed' },
  // The scan does not see this one: the statement is cancelled inside the `close()` that the end of the budget calls
  'connections/drivers/databricks.driver.ts': { atMost: 1, why: 'cancels the statement of a request that ran out of time' },
  'connections/drivers/snowflake.driver.ts': { atMost: 2, why: 'cancels the statement of a request that ran out of time, and of a read of the query history that was stopped (#1349)' },
  'connections/pool/warehouse-connection-pool.service.ts': { atMost: 1, why: 'closes idle sessions' },
  'data-agent/agent/agent.service.ts': { atMost: 7, why: 'the traces of an answer that ended' },
  'data-agent/agent/research/tool-sub-run.ts': { atMost: 1, why: 'a statement noted in the list of the answer: nothing is started' },
  'data-agent/agent/research/tools/statement-checks.ts': { atMost: 1, why: 'a race of a statement against the end of the run: its caller waits' },
  'data-agent/agent/utils/data-agent-tracer.ts': { atMost: 1, why: 'a model call that its caller waits for' },
  'data-agent/agent/utils/activity-progress.ts': { atMost: 1, why: 'progress of an answer whose request waits for it' },
  'data-agent/answer-end.ts': { atMost: 1, why: 'a race against the stop: its caller waits' },
  'data-agent/data-agent.service.ts': { atMost: 2, why: 'the view count of a share, and the usage record of an answer that ended: best effort' },
  'data-agent/diagnostics/answer-versions.ts': { atMost: 1, why: 'one small read each' },
  'data-agent/live-answers.service.ts': { atMost: 3, why: 'the look for a stop request, while the answer is written, and the usage record of an answer that ended: best effort' },
  'mcp/mcp-auth.guard.ts': { atMost: 1, why: 'the last use of a grant' },
  'mcp/mcp-tools.service.ts': { atMost: 1, why: 'a progress notice to the client' },
  'pat/pat.service.ts': { atMost: 1, why: 'the last use of a token' },
  'semantic-models/agent/utils/concurrency.ts': { atMost: 1, why: 'a limiter: its caller waits' },
  'storage/providers/s3/s3-storage.provider.ts': { atMost: 1, why: 'checks the bucket at start-up' },
};

const CHAIN = new Set(['then', 'catch', 'finally']);
/** Gives something back, or belongs to a job that waits for it. */
const ENDS = new Set(['close', 'closeQuietly', 'end', 'stepStarted', 'stepEnded']);

const nameOf = (call: ts.CallExpression): string | undefined =>
  ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : ts.isIdentifier(call.expression) ? call.expression.text : undefined;

const isChain = (node: ts.Node): node is ts.CallExpression & { expression: ts.PropertyAccessExpression } =>
  ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && CHAIN.has(node.expression.name.text);

/** Whether the promise under `.then`, `.catch` and `.finally` is work that starts here: not one that is there already. */
function startsWork(node: ts.Expression): boolean {
  let root = node;
  while (isChain(root)) root = root.expression.expression;
  if (ts.isCallExpression(root)) return !ENDS.has(nameOf(root) ?? '');
  return ts.isNewExpression(root);
}

/** A promise that is only put into a map or set, or not used at all. */
function onlyKept(declaration: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(declaration.name)) return false;
  const name = declaration.name.text;
  const uses: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name && node.parent !== declaration) uses.push(node.parent);
    ts.forEachChild(node, visit);
  };
  visit(declaration.parent.parent.parent);
  return uses.every((use) => {
    let parent = use;
    // Also as `set(id, { run, done })`
    while (ts.isShorthandPropertyAssignment(parent) || ts.isPropertyAssignment(parent) || ts.isObjectLiteralExpression(parent)) parent = parent.parent;
    return ts.isCallExpression(parent) && ['set', 'add'].includes(nameOf(parent) ?? '');
  });
}

/** The lines where a promise is let go. */
function floatingStarts(path: string, text: string): number[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true);
  const lines: number[] = [];
  const visit = (node: ts.Node): void => {
    const letGo =
      (ts.isVoidExpression(node) && startsWork(node.expression)) ||
      (ts.isExpressionStatement(node) && isChain(node.expression) && startsWork(node.expression)) ||
      (ts.isVariableDeclaration(node) && node.initializer && isChain(node.initializer) && startsWork(node.initializer) && onlyKept(node)) ||
      // With a function: `setImmediate(resolve)` only lets others have their turn
      (ts.isCallExpression(node) &&
        ['setImmediate', 'queueMicrotask', 'process.nextTick'].includes(node.expression.getText(source)) &&
        !ts.isIdentifier(node.arguments[0]));
    if (letGo) lines.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return lines;
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });

/** `file:line` of each start, by file. A script of `cli/` is its own process. */
const found = new Map(
  sourceFiles(SRC)
    .map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }))
    .filter(({ path }) => !/^(common\/jobs|cli)\//.test(path))
    .filter(({ text }) => /\bvoid\b|\.(then|catch|finally)\(|setImmediate|queueMicrotask|nextTick/.test(text))
    .map(({ path, text }) => [path, floatingStarts(path, text).map((line) => `${path}:${line}`)] as const)
    .filter(([, starts]) => starts.length > 0),
);

describe('background work (architecture)', () => {
  it('starts only through the job runner: jobs.start(type, job, work)', () => {
    const unknown = [...found].filter(([path]) => !NOT_A_JOB[path]).flatMap(([, starts]) => starts);
    expect(unknown).toEqual([]);
  });

  it('the files with small promises have no more than listed', () => {
    const over = Object.entries(NOT_A_JOB).flatMap(([path, { atMost }]) => ((found.get(path)?.length ?? 0) > atMost ? found.get(path)! : []));
    expect(over).toEqual([]);
  });

  it.each([
    ['void this.work(id);', 1],
    ['this.work(id).catch(() => undefined);', 1],
    ['const job = this.work(id).finally(done); this.jobs.set(id, job);', 1],
    ['setImmediate(() => this.work(id));', 1],
    ['await this.work(id).catch(() => undefined);', 0],
    ['const job = this.work(id).finally(done); await job;', 0],
    ['void session.close();', 0],
    ['running.catch(() => undefined);', 0],
  ])('sees %s as %i', (code, count) => {
    expect(floatingStarts('sample.ts', `async function f() { ${code} }`)).toHaveLength(count);
  });
});
