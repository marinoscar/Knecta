/** #1349: the query history services: addresses, bodies and words for a refusal. */
import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { getCatalogUsage } from '../../services/catalog';
import { getQueryHistory, queryHistoryErrorMessage, saveQueryHistory } from '../../services/connectionQueryHistory';
import { ApiError } from '../../services/api';

const record = () => {
  const asked: { method: string; path: string; body: unknown }[] = [];
  server.use(
    http.all('*/api/*', async ({ request }) => {
      const url = new URL(request.url);
      asked.push({ method: request.method, path: url.pathname + url.search, body: request.method === 'PUT' ? await request.json() : null });
      return HttpResponse.json({ data: { status: 'off' } });
    }),
  );
  return asked;
};

describe('query history services', () => {
  it('reads and stores the settings of a connection', async () => {
    const asked = record();
    const settings = { enabled: true, days: 30, excludeLogins: ['ETL_NOCHE'] };

    await getQueryHistory('a/b');
    await saveQueryHistory('c-1', settings);

    expect(asked).toEqual([
      { method: 'GET', path: '/api/connections/a%2Fb/query-history', body: null },
      { method: 'PUT', path: '/api/connections/c-1/query-history', body: settings },
    ]);
  });

  it('asks the usage of a connection, with days only when given', async () => {
    const asked = record();

    await expect(getCatalogUsage('c-1')).resolves.toEqual({ status: 'off' });
    await getCatalogUsage('c-1', 30);

    expect(asked.map((a) => a.path)).toEqual(['/api/catalog/usage?connectionId=c-1', '/api/catalog/usage?connectionId=c-1&days=30']);
  });

  it('has words for each refusal', () => {
    expect(queryHistoryErrorMessage(new ApiError('x', 409, 'QUERY_HISTORY_DISABLED'))).toBe('An administrator switched query history off for all connections.');
    expect(queryHistoryErrorMessage(new ApiError('x', 422, 'QUERY_HISTORY_NOT_SUPPORTED'))).toBe('Query history is not available for this type of connection yet.');
    expect(queryHistoryErrorMessage(new Error('Network error'))).toBe('Network error');
    expect(queryHistoryErrorMessage('?')).toBe('The query history settings could not be saved');
  });
});
