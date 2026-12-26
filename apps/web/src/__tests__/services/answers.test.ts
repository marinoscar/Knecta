// The Answers client (ANS.5, #976): the list, the figures and the spreadsheet.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { api } from '../../services/api';
import {
  exportAllAnswers,
  exportOntologyAnswers,
  exportUsage,
  getAnswerInsights,
  getAnswersSummary,
  getOntologyAnswer,
  getOntologyAnswers,
  getUsageSummary,
  listUsageElements,
  listUsagePatterns,
  usageExportUrl,
} from '../../services/answers';
import { DiagnosticsRateLimitError } from '../../services/diagnostics';

const fetchMock = vi.fn();
const urlOf = () => String(fetchMock.mock.calls[0][0]);
const pathOf = () => urlOf().replace(/^.*?\/api\//, '/');
const paramsOf = () => Object.fromEntries(new URL(urlOf(), 'http://localhost').searchParams);
const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });

beforeEach(() => {
  vi.stubEnv('TZ', 'America/Costa_Rica');
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  api.setAccessToken('token-1');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  api.setAccessToken(null);
});

describe('the list', () => {
  beforeEach(() => fetchMock.mockImplementation(async () => json({ items: [], total: 0, page: 1, pageSize: 25, totalPages: 0 })));

  it('has no query string when nothing is set', async () => {
    await getOntologyAnswers('o/1');
    expect(pathOf()).toBe('/ontologies/o%2F1/answers');
  });

  it('sends every filter, the local days as instants, and the page', async () => {
    await getOntologyAnswers('o1', {
      from: '2026-12-01', to: '2026-12-01', outcome: 'answer', mode: 'deep_research', rating: 'up', signal: 'slow_call', userId: 'u1', verified: 'no', savable: 'yes', model: 'gpt-5.5', page: 2, pageSize: 50,
    });
    expect(paramsOf()).toEqual({
      from: '2026-12-01T06:00:00.000Z', to: '2026-12-02T06:00:00.000Z', outcome: 'answer', mode: 'deep_research', rating: 'up', signal: 'slow_call', userId: 'u1', verified: 'no', savable: 'yes', model: 'gpt-5.5', page: '2', pageSize: '50',
    });
  });

  it('never asks for more than 100 rows a page', async () => {
    await getOntologyAnswers('o1', { pageSize: 500 });
    expect(paramsOf().pageSize).toBe('100');
  });
});

it('asks for the figures of a period only', async () => {
  fetchMock.mockImplementation(async () => json({}));
  await getAnswersSummary('o1', { from: '2026-12-01', rating: 'up' } as { from: string });
  expect(pathOf()).toBe('/ontologies/o1/answers/summary?from=2026-12-01T06%3A00%3A00.000Z');
});

describe('the figures of Insights', () => {
  beforeEach(() => fetchMock.mockImplementation(async () => json({})));

  it('asks for all time when the period has no dates', async () => {
    await getAnswerInsights('o/1', { from: undefined, to: undefined });
    expect(pathOf()).toBe('/ontologies/o%2F1/answers/insights?allTime=true&timeZone=America%2FCosta_Rica');
  });

  it.each([
    [{ from: '2026-12-01', to: '2026-12-01' }, { from: '2026-12-01T06:00:00.000Z', to: '2026-12-02T06:00:00.000Z' }],
    [{ from: '2026-12-01' }, { from: '2026-12-01T06:00:00.000Z' }],
  ])('never sends allTime with a first day: %o', async (period, sent) => {
    await getAnswerInsights('o1', period);
    expect(paramsOf()).toEqual({ ...sent, timeZone: 'America/Costa_Rica' });
  });

  it('asks for all time up to the last day when only that is set', async () => {
    await getAnswerInsights('o1', { to: '2026-12-01' });
    expect(paramsOf()).toEqual({ to: '2026-12-02T06:00:00.000Z', allTime: 'true', timeZone: 'America/Costa_Rica' });
  });

  it('sends allTime to no other route', async () => {
    await getAnswersSummary('o1');
    expect(pathOf()).toBe('/ontologies/o1/answers/summary');
  });
});

it('opens one answer', async () => {
  fetchMock.mockImplementation(async () => json({}));
  await getOntologyAnswer('o/1', 'm/1');
  expect(pathOf()).toBe('/ontologies/o%2F1/answers/m%2F1');
});

describe('the spreadsheet', () => {
  it('sends the filters and the format, and reads the X-Answers headers', async () => {
    fetchMock.mockImplementation(
      async () => new Response('x', { status: 200, headers: { 'Content-Disposition': 'attachment; filename="answers-ventas.xlsx"', 'X-Answers-Truncated': 'true', 'X-Answers-Count': '10000', 'X-Answers-Total': '12480' } }),
    );
    const file = await exportOntologyAnswers('o1', { rating: 'up', verified: 'no', savable: 'yes' }, 'xlsx');
    expect(pathOf()).toBe('/ontologies/o1/answers/export?rating=up&verified=no&savable=yes&format=xlsx');
    expect(file).toMatchObject({ filename: 'answers-ventas.xlsx', truncated: true, count: 10000, total: 12480 });
  });

  it('asks for every ontology with the format only', async () => {
    fetchMock.mockImplementation(async () => new Response('x', { status: 200, headers: { 'X-Answers-Count': '412', 'X-Answers-Total': '412', 'X-Answers-Truncated': 'false' } }));
    const file = await exportAllAnswers('csv');
    expect(pathOf()).toBe('/data-agent/answers/export?format=csv');
    expect(file).toMatchObject({ filename: 'answers.csv', truncated: false, count: 412, total: 412 });
  });

  it('says how long to wait on a 429, and names Answers on a 404', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 429, headers: { 'Retry-After': '30' } }));
    const limited = await exportOntologyAnswers('o1', {}, 'csv').catch((e) => e);
    expect(limited).toBeInstanceOf(DiagnosticsRateLimitError);
    expect(limited.message).toBe('Too many downloads. Try again in 30 seconds.');
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 404 }));
    await expect(exportOntologyAnswers('o1', {}, 'csv')).rejects.toMatchObject({ message: 'Answers are not available here.' });
  });
});

describe('question usage', () => {
  const day = { from: '2026-12-01', to: '2026-12-01' };
  const instants = { from: '2026-12-01T06:00:00.000Z', to: '2026-12-02T06:00:00.000Z' };
  beforeEach(() => fetchMock.mockImplementation(async () => json({})));

  it('asks for the summary of local days, and for all time from the start', async () => {
    await getUsageSummary('o/1', day);
    expect(pathOf()).toMatch(/^\/ontologies\/o%2F1\/answers\/usage\/summary\?/);
    expect(paramsOf()).toEqual(instants);
    fetchMock.mockClear();
    await getUsageSummary('o1');
    expect(paramsOf()).toEqual({ from: '1970-01-01T00:00:00.000Z' });
  });

  it('asks for the groups in an order and by page', async () => {
    await listUsagePatterns('o1', { ...day, sort: 'people', page: 2, pageSize: 10 });
    expect(pathOf()).toMatch(/\/answers\/usage\/patterns\?/);
    expect(paramsOf()).toEqual({ ...instants, sort: 'people', page: '2', pageSize: '10' });
  });

  it('asks for the elements that were used, or for those that were not', async () => {
    await listUsageElements('o1', { ...day, kind: 'metric', used: true });
    expect(pathOf()).toMatch(/\/answers\/usage\/elements\?/);
    expect(paramsOf()).toEqual({ ...instants, kind: 'metric' });
    fetchMock.mockClear();
    await listUsageElements('o1', { ...day, kind: 'field', used: false, page: 3, pageSize: 30 });
    expect(paramsOf()).toEqual({ ...instants, kind: 'field', used: 'false', page: '3', pageSize: '30' });
  });

  it('downloads the records, and says when the file is cut', async () => {
    fetchMock.mockImplementation(async () => new Response('x', { status: 200, headers: { 'Content-Disposition': 'attachment; filename="usage.jsonl"', 'X-Usage-Truncated': 'true' } }));
    const file = await exportUsage('o1', day, 'jsonl');
    expect(pathOf()).toBe(usageExportUrl('o1', day, 'jsonl'));
    expect(paramsOf()).toEqual({ ...instants, format: 'jsonl' });
    expect(file).toMatchObject({ filename: 'usage.jsonl', truncated: true });
  });
});
