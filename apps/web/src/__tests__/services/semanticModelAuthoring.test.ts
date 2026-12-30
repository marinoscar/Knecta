import { describe, it, expect, beforeEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { ApiError } from '../../services/api';
import { writeErrorMessage } from '../../services/semanticModelElements';
import {
  checkElement,
  checkErrorMessage,
  createElement,
  datasetFromTable,
  draftElement,
  draftErrorMessage,
  listAvailableTables,
  replaceElement,
  tablesErrorMessage,
} from '../../services/semanticModelAuthoring';

let seen: { method: string; url: URL; ifMatch: string | null; body: unknown }[] = [];

beforeEach(() => {
  seen = [];
  server.use(
    http.all('*/api/semantic-models/*', async ({ request }) => {
      seen.push({
        method: request.method,
        url: new URL(request.url),
        ifMatch: request.headers.get('if-match'),
        body: request.method === 'GET' ? null : await request.json(),
      });
      return HttpResponse.json({ data: { ok: true } });
    }),
  );
});

const last = () => seen.at(-1)!;

describe('semanticModelAuthoring client', () => {
  it('creates and replaces with If-Match', async () => {
    await createElement('m', { kind: 'relationship', fragment: { name: 'r' } }, 7);
    expect([last().method, last().url.pathname, last().ifMatch]).toEqual(['POST', '/api/semantic-models/m/elements', '"7"']);
    expect(last().body).toEqual({ kind: 'relationship', fragment: { name: 'r' } });
    await replaceElement('m', 'e', { fragment: {}, dryRun: true }, 8);
    expect([last().method, last().url.pathname, last().ifMatch]).toEqual(['PUT', '/api/semantic-models/m/elements/e', '"8"']);
  });

  it('checks with or without a version, drafts and builds from a table without one', async () => {
    await checkElement('m', { kind: 'relationship', fragment: {} }, 3);
    expect([last().url.pathname, last().ifMatch]).toEqual(['/api/semantic-models/m/elements/check', '"3"']);
    await checkElement('m', { kind: 'metric', fragment: {} });
    expect(last().ifMatch).toBeNull();
    await draftElement('m', { kind: 'relationship', from: 'a', to: 'b' });
    expect([last().url.pathname, last().ifMatch]).toEqual(['/api/semantic-models/m/elements/draft', null]);
    await datasetFromTable('m', 'public.orders');
    expect([last().url.pathname, last().body]).toEqual(['/api/semantic-models/m/elements/from-table', { table: 'public.orders' }]);
  });

  it('lists tables with a page size and without empty parameters', async () => {
    await listAvailableTables('m', { q: '', schema: 'public', page: 2 });
    expect(last().url.pathname).toBe('/api/semantic-models/m/tables/available');
    expect(Object.fromEntries(last().url.searchParams)).toEqual({ pageSize: '50', schema: 'public', page: '2' });
    await listAvailableTables('m');
    expect(Object.fromEntries(last().url.searchParams)).toEqual({ pageSize: '50' });
  });
});

const err = (status: number, code?: string, details?: unknown) => new ApiError('api says', status, code, details);

describe('words for failures', () => {
  it('words a rate limit with the wait', () => {
    expect(checkErrorMessage(err(429, undefined, { retryAfterSeconds: 1 }))).toBe('Too many checks. Try again in 1 second.');
    expect(draftErrorMessage(err(429))).toBe('Too many AI drafts. Try again in a minute.');
    expect(tablesErrorMessage(err(429, undefined, { retryAfterSeconds: 12 }))).toBe('Too many requests. Try again in 12 seconds.');
  });

  it('words the draft and table codes', () => {
    expect(draftErrorMessage(err(409, 'LLM_NOT_CONFIGURED'))).toMatch(/No AI provider is set up/);
    expect(draftErrorMessage(err(502, 'DRAFT_INVALID_RESPONSE'))).toMatch(/could not read/);
    expect(draftErrorMessage(err(502, 'DRAFT_FAILED'))).toMatch(/could not be reached/);
    expect(draftErrorMessage(err(400))).toBe('api says');
    expect(draftErrorMessage('x')).toBe('The draft could not be made');
    expect(tablesErrorMessage(err(503, 'CATALOG_UNAVAILABLE'))).toMatch(/Check the connection/);
    expect(tablesErrorMessage(err(503, 'CATALOG_UNAVAILABLE', { reason: 'no_warehouse' }))).toMatch(/SQL warehouse of the connection is not running/);
    expect(tablesErrorMessage(err(422, 'SOURCE_NOT_DISCOVERABLE', { reason: 'unity_catalog_required' }))).toMatch(/only from Unity Catalog/);
    expect(tablesErrorMessage(err(404, 'TABLE_NOT_FOUND'))).toMatch(/no such table/);
    expect(tablesErrorMessage(err(409, 'TABLE_IN_MODEL'))).toMatch(/already a dataset/);
    expect(tablesErrorMessage(null)).toBe('The tables could not be read');
  });

  it('words the authoring write codes', () => {
    expect(writeErrorMessage(err(409, 'RELATIONSHIP_NOT_PROVEN', { keys: ['a', 'b'] }))).toMatch(/does not support a, b/);
    expect(writeErrorMessage(err(409, 'RELATIONSHIP_NOT_PROVEN'))).toMatch(/does not support this relationship/);
    expect(writeErrorMessage(err(409, 'ELEMENT_EXISTS'))).toMatch(/already has an element with this name/);
    expect(writeErrorMessage(err(422, 'FIELDS_REMOVED', { fields: ['a'] }))).toMatch(/^The stored field a cannot be removed/);
    expect(writeErrorMessage(err(422, 'FIELDS_REMOVED'))).toMatch(/^A stored field/);
    expect(checkErrorMessage(err(409, 'MODEL_VERSION_STALE'))).toMatch(/Someone changed this model/);
  });
});
