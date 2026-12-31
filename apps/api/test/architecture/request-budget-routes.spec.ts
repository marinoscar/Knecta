import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import * as ts from 'typescript';
import { BLOCKING_STATEMENT_TIMEOUT_SECONDS, PROXY_LIMIT_MS, REQUEST_BUDGET_MS } from '../../src/common/request-budget';
import { routesReaching } from '../helpers/route-reach';

/**
 * #828: a route that waits for a warehouse or a model answers before the proxy
 * gives up. Every route from which one of these is reached has
 * `@RequestBudget()`, or stands below with the reason why it needs none.
 */
const WAREHOUSE_OR_MODEL = new Set([
  'getDriver',
  'getDiscoveryDriver',
  'WarehouseConnectionPool.withSession',
  'DuckDBSession.create',
  'DuckDBSession.createInMemory',
  'LlmService.getChatModel',
  'LlmService.getChatModelFromConfig',
  'OpenAIEmbeddingProvider.generateEmbedding',
  'OpenAIEmbeddingProvider.generateEmbeddings',
  'OpenAIEmbeddingProvider.generateEmbeddingsWithUsage',
]);

const BACKGROUND = 'answers at once; the work goes on in the background';
const STREAM = 'an event stream, with the 300 s limit of the stream locations and events that keep it open';
const NO_REQUEST = 'asks `LlmService.canAnswer`, which makes the client of a model and sends no request';

const NO_BUDGET: Record<string, string> = {
  'POST /benchmarks': BACKGROUND,
  'POST /benchmarks/checks': BACKGROUND,
  'POST /benchmarks/suites/:key/install': BACKGROUND,
  'POST /benchmarks/suites/:key/reload-data': BACKGROUND,
  'POST /benchmarks/suites/:key/restore': BACKGROUND,
  'POST /benchmarks/suites/:key/generated': BACKGROUND,
  'POST /benchmarks/public-packs/:key/install': BACKGROUND,
  'POST /sample-data/install': BACKGROUND,
  'POST /ontologies/packages/:packageId/check': BACKGROUND,
  'POST /ontologies/packages/:packageId/import': BACKGROUND,
  'POST /ontologies/packages/:packageId/continue': BACKGROUND,
  'POST /ontologies': BACKGROUND,
  'POST /ontologies/:id/rebuild': BACKGROUND,
  'POST /ontologies/:id/build/retry': BACKGROUND,
  'POST /ontologies/:id/values/refresh': BACKGROUND,
  'POST /ontologies/:id/doctor/runs': BACKGROUND,
  'POST /semantic-models/:id/suggestions/synonyms': BACKGROUND,
  'POST /data-agent/chats/:chatId/messages/:messageId/stream': STREAM,
  'POST /semantic-models/runs': BACKGROUND,
  'POST /semantic-models/:id/excel/check': BACKGROUND,
  'POST /semantic-models/:id/excel/import': BACKGROUND,
  'POST /ontologies/:id/business/excel/check': BACKGROUND,
  'POST /ontologies/:id/business/excel/import': BACKGROUND,
  'POST /ontologies/:id/business/document/check': BACKGROUND,
  'POST /ontologies/:id/business/document/import': BACKGROUND,
  'POST /semantic-models/excel/check': BACKGROUND,
  'POST /semantic-models/excel/import': BACKGROUND,
  'POST /semantic-models/:id/document/check': BACKGROUND,
  'POST /semantic-models/:id/document/import': BACKGROUND,
  'POST /semantic-models/document/check': BACKGROUND,
  'POST /semantic-models/document/import': BACKGROUND,
  'POST /data-agent/mcp': 'has a time limit of its own (`mcp.askQuestionTimeoutSeconds`) and the 300 s limit of its location',
  'GET /catalog/connections': 'shows what is in memory; reads no data source',
  'GET /llm/models': NO_REQUEST,
  'GET /home/summary': NO_REQUEST,
};

describe('Request budget of the routes that reach a warehouse or a model', () => {
  const reaching = routesReaching(WAREHOUSE_OR_MODEL).filter((r) => r.via);

  it('finds the routes it must know, so that an empty answer is not a pass', () => {
    const found = reaching.map((r) => r.route);
    expect(found).toEqual(
      expect.arrayContaining([
        'POST /semantic-models/:id/elements/:elementId/recheck',
        'POST /semantic-models/:id/dataset-queries/test',
        'POST /semantic-models/:id/dataset-queries/draft',
        'POST /semantic-models/:id/elements/from-query',
        'POST /semantic-models/:id/elements/check',
        'GET /semantic-models/:id/drift',
        'POST /semantic-models/:id/validate',
        'POST /semantic-models/:id/import',
        'POST /semantic-models/import',
        'GET /catalog/tables',
        'POST /semantic-models/:id/elements/:elementId/suggestions',
        'POST /semantic-models/:id/elements/draft',
        'POST /semantic-models/:id/domains/suggest',
        'POST /ontologies/:id/business/domains/suggest',
      ]),
    );
  });

  it('each has @RequestBudget() or a reason why not', () => {
    const missing = reaching
      .filter((r) => !r.decorators.includes('RequestBudget') && !(r.route in NO_BUDGET))
      .map((r) => `${r.route} (${r.controller}.${r.method}) reaches ${r.via!.join(' > ')}`);
    expect(missing).toEqual([]);
  });

  it('no reason is left over for a route that is gone, has a budget or reaches nothing', () => {
    const without = new Set(reaching.filter((r) => !r.decorators.includes('RequestBudget')).map((r) => r.route));
    expect(Object.keys(NO_BUDGET).filter((route) => !without.has(route))).toEqual([]);
  });

  it('the budget ends before the proxy of /api does, and one statement before the budget', () => {
    expect(BLOCKING_STATEMENT_TIMEOUT_SECONDS * 1000).toBeLessThan(REQUEST_BUDGET_MS);
    expect(REQUEST_BUDGET_MS).toBeLessThan(PROXY_LIMIT_MS);
    for (const file of ['infra/nginx/nginx.conf', 'infra/deploy/knecta.conf']) {
      const conf = readFileSync(join(__dirname, '../../../..', file), 'utf8');
      const api = /\n\s*location \/api \{([\s\S]*?)\n\s*\}/.exec(conf)?.[1] ?? '';
      expect(`${file} ${/proxy_read_timeout (\d+)s/.exec(api)?.[1]}`).toBe(`${file} ${PROXY_LIMIT_MS / 1000}`);
    }
  });
});

/** What Prisma takes for a limit that a transaction does not set. */
const PRISMA_DEFAULTS = { maxWait: 2_000, timeout: 5_000 };

const SRC = join(__dirname, '../../src');

interface TransactionOptions {
  file: string;
  name?: string;
  total: number;
  shortened: boolean;
}

/**
 * The options of every interactive transaction of the API, read from the
 * source. `total` is the longest it can wait and run, in ms, `name` the constant
 * that holds it, and `shortened` says that `transactionLimits` fits it into what
 * is left of the budget.
 */
function transactionOptions(): TransactionOptions[] {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
      return /\.ts$/.test(name) && !/\.(spec|d)\.ts$/.test(name) ? [path] : [];
    });
  const parsed = files(SRC).map((path) => ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true));
  // Constants by name; a name that several files declare keeps the longest
  const constants = new Map<string, ts.Expression[]>();
  for (const source of parsed) {
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const d of statement.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer) constants.set(d.name.text, [...(constants.get(d.name.text) ?? []), d.initializer]);
      }
    }
  }
  const bare = (e: ts.Expression): ts.Expression => (ts.isAsExpression(e) || ts.isParenthesizedExpression(e) ? bare(e.expression) : e);
  const ms = (expression: ts.Expression): number => {
    const e = bare(expression);
    if (ts.isNumericLiteral(e)) return Number(e.text);
    if (ts.isIdentifier(e) && constants.has(e.text)) return Math.max(...constants.get(e.text)!.map(ms));
    return NaN;
  };
  const total = (expression: ts.Expression): number => {
    const e = bare(expression);
    if (!ts.isObjectLiteralExpression(e)) return NaN;
    const limit = (key: keyof typeof PRISMA_DEFAULTS) => {
      const p = e.properties.find((x) => ts.isPropertyAssignment(x) && x.name.getText() === key) as ts.PropertyAssignment | undefined;
      return p ? ms(p.initializer) : PRISMA_DEFAULTS[key];
    };
    return limit('maxWait') + limit('timeout');
  };

  const found: TransactionOptions[] = [];
  for (const source of parsed) {
    const visit = (n: ts.Node): void => {
      const isCall = ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === '$transaction';
      // The limits of a job's last transaction are given as `transaction` to `rowHooks` (`common/jobs`), and are read there
      const given = isCall ? n.arguments[1] : ts.isPropertyAssignment(n) && n.name.getText() === 'transaction' ? n.initializer : undefined;
      if (given && !(ts.isPropertyAccessExpression(given) && given.name.text === 'transaction')) {
        let options = bare(given);
        const shortened = ts.isCallExpression(options) && options.expression.getText() === 'transactionLimits';
        if (ts.isCallExpression(options) && shortened) options = bare(options.arguments[0]);
        const file = relative(SRC, source.fileName);
        if (ts.isIdentifier(options)) found.push({ file, name: options.text, total: Math.max(...(constants.get(options.text) ?? []).map(total)), shortened });
        else found.push({ file, total: total(options), shortened });
      }
      n.forEachChild(visit);
    };
    visit(source);
  }
  return found;
}

/** Files whose long transactions run in the background only, where no proxy waits. */
const BACKGROUND_WRITERS = [
  'benchmarks/suites/suite-install.service.ts',
  'ontologies/deletion/ontology-deletion.store.ts',
  'ontologies/value-index/value-index.service.ts',
  'semantic-models/agent/nodes/persist-model.ts',
  'semantic-models/deletion/semantic-model-deletion.store.ts',
  'semantic-models/regeneration/persist-regeneration.ts',
  // A maintenance command: no request waits for it
  'semantic-models/utils/backfill-extensions.ts',
];

/** Routes from which a long transaction is reached, on top of `NO_BUDGET`, with the reason why they have no budget. */
const NO_BUDGET_LONG_WRITE: Record<string, string> = {
  'DELETE /ontologies/:id': BACKGROUND,
  'POST /ontologies/:id/deletion/continue': BACKGROUND,
  'DELETE /semantic-models/:id': BACKGROUND,
  'POST /semantic-models/:id/context/files': BACKGROUND,
  'POST /semantic-models/drafts/:id/context/files': BACKGROUND,
  'POST /semantic-models/:id/deletion/continue': BACKGROUND,
  'DELETE /benchmarks/suites/:key': BACKGROUND,
  'DELETE /benchmarks/suites/:key/generated': BACKGROUND,
  'DELETE /benchmarks/public-packs/:key': BACKGROUND,
  'DELETE /sample-data': BACKGROUND,
};

/**
 * #828: a transaction that may take longer than the proxy waits can commit
 * after the person was told that the request failed.
 */
describe('Request budget of the routes that write in a long transaction', () => {
  const options = transactionOptions();
  const long = options.filter((o) => o.total >= PROXY_LIMIT_MS);
  const reaching = routesReaching(new Set(long.flatMap((o) => o.name ?? []))).filter((r) => r.via);

  it('reads the limits of every transaction that sets some, and finds the long ones it must know', () => {
    expect(options.filter((o) => !Number.isFinite(o.total))).toEqual([]);
    expect(long.map((o) => o.name)).toEqual(expect.arrayContaining(['BULK_TRANSACTION_OPTIONS', 'TX_OPTIONS']));
    // A route is followed to the name of the limits, so long ones must have a name
    expect(long.filter((o) => !o.name)).toEqual([]);
    expect(reaching.map((r) => r.route)).toEqual(
      expect.arrayContaining([
        'PATCH /semantic-models/:id/elements/:elementId',
        'POST /semantic-models/:id/elements/bulk',
        'POST /semantic-models/:id/elements/:elementId/proposal',
        'PUT /semantic-models/:id/context',
        'POST /semantic-models/:id/runs',
        'POST /ontologies/:id/business/concepts',
      ]),
    );
  });

  it('each long transaction is shortened to the budget or runs in the background only', () => {
    const unshortened = [...new Set(long.filter((o) => !o.shortened).map((o) => o.file))].sort();
    expect(unshortened).toEqual(BACKGROUND_WRITERS);
  });

  it('each route has @RequestBudget() or a reason why not', () => {
    const missing = reaching
      .filter((r) => !r.decorators.includes('RequestBudget') && !(r.route in NO_BUDGET) && !(r.route in NO_BUDGET_LONG_WRITE))
      .map((r) => `${r.route} (${r.controller}.${r.method}) reaches ${r.via!.join(' > ')}`);
    expect(missing).toEqual([]);
  });

  it('no reason is left over for a route that is gone, has a budget or reaches nothing', () => {
    const without = new Set(reaching.filter((r) => !r.decorators.includes('RequestBudget')).map((r) => r.route));
    expect(Object.keys(NO_BUDGET_LONG_WRITE).filter((route) => !without.has(route))).toEqual([]);
  });
});
