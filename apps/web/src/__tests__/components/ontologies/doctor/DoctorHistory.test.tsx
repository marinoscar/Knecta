/** History and past check-ups of the Doctor (OD.11, #579). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { server } from '../../../mocks/server';
import { mockViewportWidth } from '../../../utils/viewport';
import { formatRelative } from '../../../../ui/time';
import { setPreferredTimeZone } from '../../../../ui';
import { saveBlob } from '../../../../utils/saveBlob';
import type { DoctorRunSummary } from '../../../../services/ontologyDoctor';
import { finding, overview, run, progressAt } from './fixtures';
import { address, openDoctor, serveDoctor, type DoctorApi } from './harness';

let denied: string[] = [];

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useParams: () => ({ id: 'onto-1' }) };
});
vi.mock('../../../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (perm: string) => !denied.includes(perm) }),
}));
vi.mock('cytoscape', () => import('../../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

vi.mock('../../../../utils/saveBlob', () => ({ saveBlob: vi.fn() }));

/** Answers the export and records what was asked, as `<run>/<format>`. */
function serveExport(): string[] {
  const asked: string[] = [];
  server.use(
    http.get('*/api/ontologies/:id/doctor/runs/:runId/export', ({ request, params }) => {
      asked.push(`${params.runId}/${new URL(request.url).searchParams.get('format')}`);
      return new HttpResponse('report');
    }),
  );
  return asked;
}

const none = { breaking: 0, degraded: 0, inconclusive: 0, info: 0 };
const old = (id: string, day: number, over: Partial<DoctorRunSummary> = {}) =>
  run({ id, createdAt: `2026-11-${day}T06:00:00Z`, startedAt: `2026-11-${day}T06:00:00Z`, finishedAt: `2026-11-${day}T06:00:41Z`, ...over });

const RUNS: DoctorRunSummary[] = [
  run({ counts: { breaking: 2, degraded: 1, inconclusive: 3, info: 9 } }),
  old('r-fail', 20, { status: 'failed', verdict: null, counts: none, errorCode: 'timeout', trigger: 'schedule', startedBy: { id: null, name: 'Schedule' }, durationMs: null }),
  old('r-cancel', 19, { status: 'cancelled', verdict: null, counts: none, startedBy: null }),
  old('r-running', 18, { status: 'running', verdict: null, counts: none, finishedAt: null, durationMs: null, trigger: 'model_change', startedBy: { id: null, name: 'Javier Castillo' } }),
  old('r-clean', 17, { verdict: 'healthy', counts: none, trigger: 'rebuild', startedBy: null }),
];

let api: DoctorApi;
let restore: (() => void) | undefined;

beforeEach(() => {
  denied = [];
  vi.mocked(saveBlob).mockReset();
  api = serveDoctor();
  api.runs = RUNS;
});
afterEach(() => restore?.());

const table = () => screen.findByRole('table', { name: 'Check-ups' });
const rows = async () => within(await table()).getAllByRole('row').slice(1);
const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map((c) => c.textContent);

describe('History: the table', () => {
  it('has a column for each fact and 50 per page', async () => {
    openDoctor('view=history');
    const headers = within(await table()).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers.slice(0, 7)).toEqual(['When', 'Type', 'Started by', 'Breaking', 'Degraded', 'Unknown', 'Result']);
    expect(api.runReads.map((q) => [q.get('page'), q.get('pageSize')])).toContainEqual(['1', '50']);
    expect(screen.getByRole('heading', { level: 2, name: 'Check-ups' })).toBeInTheDocument();
    expect(screen.getByText('5 check-ups, newest first')).toBeInTheDocument();
  });

  it('shows the counts of a completed check-up, "Unknown" being the inconclusive ones', async () => {
    openDoctor('view=history');
    const [latest, , , , clean] = await rows();
    expect(cells(latest).slice(0, 7)).toEqual([formatRelative(RUNS[0].finishedAt!), 'Quick check-up', 'María López', '2', '1', '3', 'Needs treatment']);
    expect(cells(clean).slice(3, 7)).toEqual(['0', '0', '0', 'Healthy']);
  });

  it('shows a dash, never 0, for a failed, cancelled and running check-up', async () => {
    openDoctor('view=history');
    const [, failed, cancelled, running] = await rows();
    for (const [row, result] of [[failed, 'Failed'], [cancelled, 'Cancelled'], [running, 'Running']] as const) {
      expect(cells(row).slice(3, 7)).toEqual(['–', '–', '–', result]);
      expect(within(row).getAllByRole('img', { name: 'No result' })).toHaveLength(3);
    }
  });

  it('offers no export on any row', async () => {
    openDoctor('view=history');
    await table();
    expect(screen.queryByRole('button', { name: /export report|download/i })).not.toBeInTheDocument();
  });

  it('names who or what started each one', async () => {
    openDoctor('view=history');
    expect((await rows()).map((r) => cells(r)[2])).toEqual(['María López', 'Schedule', 'A deleted user', 'Model edit by Javier Castillo', 'Rebuild']);
  });

  it('links a past check-up with ?run=, the latest and a running one to the diagnosis', async () => {
    openDoctor('view=history');
    await waitFor(async () => expect(within((await rows())[0]).getByRole('link')).toHaveAttribute('href', '/ontologies/onto-1?section=doctor'));
    const hrefs = (await rows()).map((r) => within(r).getByRole('link').getAttribute('href'));
    expect(hrefs.slice(1)).toEqual([
      '/ontologies/onto-1?section=doctor&run=r-fail',
      '/ontologies/onto-1?section=doctor&run=r-cancel',
      '/ontologies/onto-1?section=doctor',
      '/ontologies/onto-1?section=doctor&run=r-clean',
    ]);
  });

  it('opens a check-up from its row', async () => {
    const { user } = openDoctor('view=history');
    const row = (await rows())[4];
    await user.click(within(row).getAllByRole('cell')[1]);
    expect(address().get('run')).toBe('r-clean');
    expect(address().has('view')).toBe(false);
  });

  it('pages with &page= and drops it on the first page', async () => {
    api.runs = Array.from({ length: 60 }, (_, i) => old(`p${i}`, 17));
    const { user } = openDoctor('view=history');
    expect(await rows()).toHaveLength(50);
    await user.click(screen.getByRole('button', { name: 'Go to page 2' }));
    await waitFor(async () => expect(await rows()).toHaveLength(10));
    expect(address().get('page')).toBe('2');
    expect(api.runReads.at(-1)!.get('page')).toBe('2');
    await user.click(screen.getByRole('button', { name: 'Go to page 1' }));
    await waitFor(async () => expect(await rows()).toHaveLength(50));
    expect(address().has('page')).toBe(false);
  });

  it('offers the newest page from a page that does not exist', async () => {
    const { user } = openDoctor('view=history&page=9');
    expect(await screen.findByText('No check-ups on this page')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show the newest' }));
    expect(await rows()).toHaveLength(5);
    expect(address().has('page')).toBe(false);
  });

  it('shows an empty state', async () => {
    api.runs = [];
    api.overview = overview({ latest: null });
    openDoctor('view=history');
    expect(await screen.findByText('No check-up yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the diagnosis' })).toHaveAttribute('href', '/ontologies/onto-1?section=doctor');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows an error with a retry, not an empty history', async () => {
    let broken = true;
    server.use(
      http.get('*/api/ontologies/:id/doctor/runs', () =>
        broken ? HttpResponse.json({ message: 'History broke' }, { status: 500 }) : HttpResponse.json({ data: { items: [run()], total: 1, page: 1, pageSize: 50 } }),
      ),
    );
    const { user } = openDoctor('view=history');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('History broke');
    expect(screen.queryByText('No check-up yet')).not.toBeInTheDocument();
    broken = false;
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await rows()).toHaveLength(1);
  });

  it('shows cards on a phone, with no count for one that did not complete', async () => {
    restore = mockViewportWidth(390);
    openDoctor('view=history');
    const link = await screen.findByRole('link', { name: /Failed/ });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(link).toHaveAttribute('href', '/ontologies/onto-1?section=doctor&run=r-fail');
    expect(link).toHaveTextContent('Quick check-up · Schedule');
    expect(link).toHaveTextContent('Did not finish: it took longer than its time limit.');
    for (const name of [/Failed/, /Cancelled/, /Running/]) {
      expect(screen.getByRole('link', { name })).not.toHaveTextContent(/Breaking|Degraded|Unknown|\b0\b/);
    }
    expect(screen.getByRole('link', { name: /Needs treatment/ })).toHaveTextContent('Breaking 2 · Degraded 1 · Unknown 3');
    expect(screen.getByRole('link', { name: /Cancelled/ })).toHaveTextContent('A deleted user');
  });
});

describe('History: the display zone', () => {
  beforeEach(() => {
    // 07:00 on Dec 27 in Auckland, still Dec 26 in UTC.
    vi.useFakeTimers({ now: new Date('2026-12-26T18:00:00Z'), toFake: ['Date'] });
    setPreferredTimeZone('Pacific/Auckland');
    api.runs = [run({ finishedAt: '2026-12-26T09:30:00Z' })];
  });
  afterEach(() => {
    // Unmounted first, so no mounted time follows the zone back outside act().
    cleanup();
    setPreferredTimeZone(null);
    vi.useRealTimers();
  });

  it('counts the day of a row in that zone', async () => {
    openDoctor('view=history');
    const [row] = await rows();
    expect(cells(row)[0]).toBe('yesterday 22:30');
  });
});

describe('A past check-up (?run=)', () => {
  const past = [
    finding({ id: 'p1', fingerprint: 'p1', isNew: true, concepts: ['Customer'], treatment: { action: 'remap_field', params: {}, alternatives: [] } }),
    finding({ id: 'p2', fingerprint: 'p2', code: 'graph_unreachable', severity: 'inconclusive', layer: 'business_ontology', subject: { kind: 'ontology', key: 'ontology' } }),
  ];
  beforeEach(() => {
    api.findings['r-clean'] = past;
    api.runs = [run(), old('r-clean', 17)];
  });
  const banner = () => screen.findByText(/You are viewing a past check-up/);

  it('shows the banner, the diagnosis recorded then and a link to the latest', async () => {
    const { user } = openDoctor('run=r-clean');
    expect(await banner()).toBeInTheDocument();
    expect(await screen.findByRole('region', { name: 'Verdict' })).toHaveTextContent('This check-up ran');
    await screen.findByRole('region', { name: 'Customer' });
    expect(api.listReads.every((r) => r.runId === 'r-clean')).toBe(true);
    expect(screen.getByText('New')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Go to the latest' }));
    expect(address().has('run')).toBe(false);
    await waitFor(() => expect(screen.queryByText(/past check-up/)).not.toBeInTheDocument());
  });

  it('has no run button on the verdict and no acknowledged group, also with ontologies:write', async () => {
    openDoctor('run=r-clean');
    const verdict = await screen.findByRole('region', { name: 'Verdict' });
    await screen.findByRole('region', { name: 'Customer' });
    expect(within(verdict).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /acknowledg|full examination/i })).not.toBeInTheDocument();
  });

  it('keeps `run` in the links to a finding and back, with the filter', async () => {
    const { user } = openDoctor('run=r-clean');
    await banner();
    expect(await screen.findByRole('link', { name: 'See impact and treatment' })).toHaveAttribute('href', '/ontologies/onto-1?section=doctor&run=r-clean&finding=p1');
    expect(screen.getByRole('link', { name: /^See details/ })).toHaveAttribute('href', '/ontologies/onto-1?section=doctor&run=r-clean&finding=p2');
    await user.click(within(screen.getByRole('group', { name: 'Filter findings by severity' })).getByRole('button', { name: /^Inconclusive/ }));
    expect(address().get('run')).toBe('r-clean');
    await user.click(await screen.findByRole('link', { name: /^See details/ }));
    await screen.findByRole('article');
    expect(address().get('run')).toBe('r-clean');
    expect(screen.getByRole('link', { name: 'Back to the diagnosis' })).toHaveAttribute('href', '/ontologies/onto-1?section=doctor&severity=inconclusive&run=r-clean');
  });

  it('offers no acknowledgement on a finding of it', async () => {
    openDoctor('run=r-clean&finding=p1');
    await screen.findByRole('article');
    expect(screen.queryByRole('button', { name: /acknowledg/i })).not.toBeInTheDocument();
  });

  describe.each(['ontologies:write granted', 'ontologies:write denied'])('treatments (%s)', (access) => {
    beforeEach(() => {
      denied = access.endsWith('denied') ? ['ontologies:write'] : [];
    });

    it.each([
      ['rerun_checkup', 'Run check-up'],
      ['rebuild_ontology', 'Rebuild ontology'],
      ['refresh_value_index', 'Refresh stored values'],
    ] as const)('offers no %s, on the card or on the finding', async (action, name) => {
      api.findings['r-clean'] = [{ ...past[1], treatment: { action, params: {}, alternatives: [] } }];
      const { user } = openDoctor('run=r-clean');
      const card = await screen.findByRole('article');
      expect(card).toHaveTextContent('Recommended treatment');
      expect(within(card).queryByRole('button')).not.toBeInTheDocument();
      expect(card).not.toHaveTextContent('This needs someone');
      await user.click(within(card).getByRole('link', { name: /^See details/ }));
      const plan = await screen.findByRole('region', { name: 'Recommended treatment' });
      expect(within(plan).queryByRole('button')).not.toBeInTheDocument();
      expect(plan).not.toHaveTextContent('This needs someone');
      expect(screen.queryByRole('button', { name: action === 'rebuild_ontology' ? 'Run check-up' : name })).not.toBeInTheDocument();
    });
  });

  it.each([
    ['the recommended treatment', 'remap_field', 'remove_field'],
    ['an alternative', 'remove_field', 'remap_field'],
  ] as const)('cannot open the remap dialog when the remap is %s', async (_as, first, second) => {
    const params = { dataset: 'orders', field: 'amount', toColumn: 'total' };
    api.findings['r-clean'] = [{ ...past[0], treatment: { action: first, params, alternatives: [{ action: second, params }] } }];
    openDoctor('run=r-clean&finding=p1');
    await screen.findByRole('article');
    const links = screen.getAllByRole('link', { name: 'Open the field' });
    for (const link of links) expect(link).toHaveAttribute('href', '/semantic-models/sm-1/datasets?dataset=orders&field=orders.amount');
    expect(screen.queryByRole('button', { name: 'Review and apply remap' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers no "Run again" and no "Cancel" on a finding of it', async () => {
    api.overview = overview({ previousFailure: { runId: 'x', errorCode: 'timeout', finishedAt: null } });
    const first = openDoctor('run=r-clean&finding=p1');
    await screen.findByRole('article');
    expect(screen.queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
    first.unmount();
    api.overview = overview({ live: { runId: 'x', tier: 'quick', trigger: 'manual', status: 'running', progress: null, startedAt: null } });
    openDoctor('run=r-clean&finding=p1');
    await screen.findByRole('article');
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });

  it('shows no "Next check-up", which belongs to the latest', async () => {
    api.overview = overview({ nextRunAt: '2026-12-24T06:00:00Z' });
    const first = openDoctor();
    expect(await screen.findByRole('link', { name: /^Next check-up/ })).toBeInTheDocument();
    first.unmount();
    openDoctor('run=r-clean');
    expect(await screen.findByRole('region', { name: 'Verdict' })).toBeInTheDocument();
    expect(screen.queryByText(/Next check-up/)).not.toBeInTheDocument();
  });

  it('exports the check-up on screen, not the latest, with ontologies:read alone', async () => {
    denied = ['ontologies:write'];
    const asked = serveExport();
    const { user } = openDoctor('run=r-clean');
    await user.click(await screen.findByRole('button', { name: 'Export report' }));
    await user.click(await screen.findByRole('menuitem', { name: /^JSON/ }));
    await waitFor(() => expect(asked).toEqual(['r-clean/json']));
    await waitFor(() => expect(saveBlob).toHaveBeenCalledOnce());
  });

  it('keeps the check-up in the Export section and on the way back', async () => {
    const asked = serveExport();
    const { user } = openDoctor('run=r-clean');
    await banner();
    const nav = within(screen.getByRole('navigation', { name: 'Doctor sections' }));
    await user.click(nav.getByRole('link', { name: 'Export' }));
    await user.click(await screen.findByRole('button', { name: 'Download Markdown' }));
    await waitFor(() => expect(asked).toEqual(['r-clean/md']));
    expect(Object.fromEntries(address())).toEqual({ section: 'doctor', view: 'export', run: 'r-clean' });
    await user.click(nav.getByRole('link', { name: 'Diagnosis' }));
    expect(await banner()).toBeInTheDocument();
    // From the past diagnosis, the pills lead to the latest and to the lists of the ontology.
    for (const [name, query] of [['Diagnosis', ''], ['History', '&view=history'], ['Schedule', '&view=schedule']]) {
      expect(nav.getByRole('link', { name })).toHaveAttribute('href', `/ontologies/onto-1?section=doctor${query}`);
    }
  });

  it('says that an unknown check-up is no longer kept', async () => {
    openDoctor('run=gone');
    expect(await screen.findByText('This check-up is no longer kept')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the latest' })).toHaveAttribute('href', '/ontologies/onto-1?section=doctor');
    expect(screen.queryByRole('region', { name: 'Verdict' })).not.toBeInTheDocument();
  });

  it('offers the diagnosis when there is no latest one', async () => {
    api.overview = overview({ latest: null });
    openDoctor('run=gone');
    expect(await screen.findByRole('link', { name: 'Open the diagnosis' })).toBeInTheDocument();
  });

  it.each([
    ['failed', { status: 'failed', errorCode: 'interrupted', verdict: null }, 'The reason: Knecta restarted while it was running. It has no diagnosis.'],
    ['cancelled', { status: 'cancelled', verdict: null }, 'It was cancelled, so it has no diagnosis.'],
    ['running', { status: 'running', verdict: null }, 'It is still running.'],
  ] as const)('shows no diagnosis and no health for a %s check-up', async (_, over, text) => {
    api.runs = [run(), old('x', 17, over)];
    openDoctor('run=x');
    expect(await screen.findByText('This check-up did not finish')).toBeInTheDocument();
    expect(screen.getByText(new RegExp(text.replace(/[.]/g, '\\.')))).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Verdict' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Healthy|No problems/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /export report|download|copy/i })).not.toBeInTheDocument();
    expect(api.listReads).toEqual([]);
  });

  it('shows the step a failed check-up stopped at, when its steps are kept (#824)', async () => {
    api.runs = [run(), old('x', 17, { tier: 'full', status: 'failed', errorCode: 'timeout', verdict: null, progress: progressAt('proving_relationships', { done: 86, total: 200 }, { errorCode: 'timeout' }) })];
    openDoctor('run=x');
    const card = await screen.findByRole('region', { name: 'Check-up that did not finish' });
    expect(within(card).getByRole('heading', { name: 'The examination stopped at step 7' })).toBeInTheDocument();
    expect(card).toHaveTextContent('It took longer than its time limit.');
    expect(card).toHaveTextContent('Prove relationshipsStopped at 86 of 200');
    expect(within(card).getByRole('link', { name: 'Go to the latest' })).toHaveAttribute('href', '/ontologies/onto-1?section=doctor');
    expect(screen.queryByRole('region', { name: 'Verdict' })).not.toBeInTheDocument();
  });

  it('shows a load error with a retry', async () => {
    server.use(http.get('*/api/ontologies/:id/doctor/runs/:runId', () => HttpResponse.json({ message: 'Run broke' }, { status: 500 }), { once: true }));
    const { user } = openDoctor('run=r-clean');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Run broke');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await banner()).toBeInTheDocument();
  });
});
