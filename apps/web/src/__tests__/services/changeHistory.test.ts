import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { compareHistoryVersions, getElementTimeline, getHistoryVersion, listHistory, listHistoryAuthors } from '../../services/changeHistory';
import { server } from '../mocks/server';

const model = { layer: 'model', id: 'm-1' } as const;
const business = { layer: 'business', id: 'o-1' } as const;

describe('changeHistory', () => {
  let asked: string[];
  beforeEach(() => {
    asked = [];
    server.use(
      http.get('*/api/*', ({ request }) => {
        const url = new URL(request.url);
        asked.push(url.pathname + url.search);
        return HttpResponse.json({ data: { items: [] } });
      }),
    );
  });

  it('has the same routes for a semantic model and a business layer', async () => {
    for (const [subject, base] of [
      [model, '/api/semantic-models/m-1/history'],
      [business, '/api/ontologies/o-1/business/history'],
    ] as const) {
      asked = [];
      await listHistory(subject);
      await listHistoryAuthors(subject);
      await getHistoryVersion(subject, 47, { page: 2 });
      await compareHistoryVersions(subject, 40, 47);
      await getElementTimeline(subject, 'l-1');
      expect(asked).toEqual([`${base}?pageSize=25`, `${base}/authors`, `${base}/47?page=2`, `${base}/compare?from=40&to=47`, `${base}/elements/l-1`]);
    }
  });

  it('sends the filters that are set, encoded', async () => {
    await listHistory(model, { page: 2, userId: 'u-1', type: 'import', from: '2026-09-28T06:00:00.000Z', q: 'a&b', to: undefined });
    const query = new URLSearchParams(asked[0].split('?')[1]);
    expect(Object.fromEntries(query)).toEqual({ pageSize: '25', page: '2', userId: 'u-1', type: 'import', from: '2026-09-28T06:00:00.000Z', q: 'a&b' });
  });
});
