/**
 * The ontology page with the Doctor's API answered from `api`, shared by the
 * OD.11 specs. Each spec mocks the router, the permissions and the graph
 * library itself (`vi.mock` belongs to the file).
 */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';
import { server } from '../../../mocks/server';
import { render } from '../../../utils/test-utils';
import OntologyDetailPage from '../../../../pages/OntologyDetailPage';
import { ConfirmProvider } from '../../../../ui';
import type { DoctorCounts, DoctorFinding, DoctorOverview, DoctorRunSummary } from '../../../../services/ontologyDoctor';
import { overview, run } from './fixtures';

export interface DoctorApi {
  overview: DoctorOverview;
  /** The findings of each check-up, by run id, folded ones included. */
  findings: Record<string, DoctorFinding[]>;
  /** Every check-up kept, newest first. */
  runs: DoctorRunSummary[];
  overviewReads: number;
  listReads: { runId: string; params: URLSearchParams }[];
  runReads: URLSearchParams[];
  writes: { method: string; path: string; body: string }[];
}

const detail = (f: DoctorFinding) => ({ ...f, folded: [], domain: null, resolved: { verifiedQueries: [], concepts: [] } });

const countsOf = (items: DoctorFinding[]): DoctorCounts => {
  const counts = { breaking: 0, degraded: 0, inconclusive: 0, info: 0 };
  for (const f of items) if (!f.causedBy && !f.acknowledged) counts[f.severity] += 1;
  return counts;
};

export function serveDoctor(): DoctorApi {
  const api: DoctorApi = { overview: overview(), findings: { 'run-1': [] }, runs: [run()], overviewReads: 0, listReads: [], runReads: [], writes: [] };
  const base = '*/api/ontologies/:id/doctor';
  server.use(
    http.get(base, () => {
      api.overviewReads += 1;
      return HttpResponse.json({ data: api.overview });
    }),
    http.get(`${base}/runs`, ({ request }) => {
      const q = new URL(request.url).searchParams;
      api.runReads.push(q);
      const page = Number(q.get('page'));
      const pageSize = Number(q.get('pageSize'));
      return HttpResponse.json({ data: { items: api.runs.slice((page - 1) * pageSize, page * pageSize), total: api.runs.length, page, pageSize, totalPages: Math.ceil(api.runs.length / pageSize) } });
    }),
    http.get(`${base}/runs/:runId`, ({ params }) => {
      const found = api.runs.find((r) => r.id === params.runId);
      return found ? HttpResponse.json({ data: { progress: null, ...found } }) : HttpResponse.json({ message: 'Not found' }, { status: 404 });
    }),
    http.get(`${base}/runs/:runId/findings`, ({ request, params }) => {
      const q = new URL(request.url).searchParams;
      api.listReads.push({ runId: String(params.runId), params: q });
      const all = api.findings[String(params.runId)] ?? [];
      const severity = q.getAll('severity');
      const acknowledged = q.get('acknowledged');
      const listed = all.filter(
        (f) => !f.causedBy && (!severity.length || severity.includes(f.severity)) && (acknowledged === null || String(!!f.acknowledged) === acknowledged),
      );
      const page = Number(q.get('page'));
      return HttpResponse.json({ data: { items: listed.slice((page - 1) * 50, page * 50), total: listed.length, page, pageSize: 50, totalPages: Math.ceil(listed.length / 50), counts: countsOf(all), groups: [] } });
    }),
    http.get(`${base}/runs/:runId/findings/:findingId`, ({ params }) => {
      const found = api.findings[String(params.runId)]?.find((f) => f.id === params.findingId);
      return found ? HttpResponse.json({ data: detail(found) }) : HttpResponse.json({ message: 'Not found' }, { status: 404 });
    }),
    http.put(`${base}/acknowledgements/:fingerprint`, async ({ request, params }) => {
      api.writes.push({ method: 'PUT', path: new URL(request.url).pathname, body: await request.text() });
      return HttpResponse.json({ data: { fingerprint: params.fingerprint, until: '2027-01-05T10:00:00Z' } });
    }),
    http.delete(`${base}/acknowledgements/:fingerprint`, async ({ request }) => {
      api.writes.push({ method: 'DELETE', path: new URL(request.url).pathname, body: await request.text() });
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return api;
}

function Address() {
  return <output data-testid="address">{useLocation().search}</output>;
}
export const address = () => new URLSearchParams(screen.getByTestId('address').textContent ?? '');

/** `query` is what follows `?section=doctor&`. */
export function openDoctor(query = '') {
  const user = userEvent.setup();
  const view = render(
    <ConfirmProvider>
      <OntologyDetailPage />
      <Address />
    </ConfirmProvider>,
    { wrapperOptions: { route: `/ontologies/onto-1?section=doctor${query ? `&${query}` : ''}` } },
  );
  return { user, ...view };
}
