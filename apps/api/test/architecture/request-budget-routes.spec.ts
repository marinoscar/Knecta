import { readFileSync } from 'fs';
import { join } from 'path';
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
]);

const BACKGROUND = 'answers at once; the work goes on in the background';
const STREAM = 'an event stream, with the 300 s limit of the stream locations and events that keep it open';

const NO_BUDGET: Record<string, string> = {
  'POST /benchmarks': BACKGROUND,
  'POST /benchmarks/checks': BACKGROUND,
  'POST /benchmarks/suites/:key/install': BACKGROUND,
  'POST /benchmarks/suites/:key/reload-data': BACKGROUND,
  'POST /benchmarks/suites/:key/restore': BACKGROUND,
  'POST /benchmarks/suites/:key/generated': BACKGROUND,
  'POST /benchmarks/public-packs/:key/install': BACKGROUND,
  'POST /ontologies': BACKGROUND,
  'POST /ontologies/:id/rebuild': BACKGROUND,
  'POST /ontologies/:id/build/retry': BACKGROUND,
  'POST /ontologies/:id/values/refresh': BACKGROUND,
  'POST /ontologies/:id/doctor/runs': BACKGROUND,
  'POST /data-agent/chats/:chatId/messages/:messageId/stream': STREAM,
  'POST /semantic-models/runs/:runId/stream': STREAM,
  'POST /data-agent/mcp': 'has a time limit of its own (`mcp.askQuestionTimeoutSeconds`) and the 300 s limit of its location',
  'GET /catalog/connections': 'shows what is in memory; reads no data source',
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
