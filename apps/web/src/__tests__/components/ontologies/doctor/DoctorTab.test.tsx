/**
 * The Doctor tab on the ontology page (OD.8): states, filters, grouping,
 * paging, permissions, the tab's badge and the address of its state.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useLocation } from 'react-router-dom';
import { server } from '../../../mocks/server';
import { render } from '../../../utils/test-utils';
import OntologyDetailPage from '../../../../pages/OntologyDetailPage';
import { ConfirmProvider } from '../../../../ui';
import type { DoctorFinding, DoctorOverview } from '../../../../services/ontologyDoctor';
import { finding, overview, progressAt, run } from './fixtures';
import { DOCTOR_POLL_MS } from '../../../../hooks/useOntologyDoctor';

let denied: string[] = [];

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn(), useParams: () => ({ id: 'onto-1' }) };
});
vi.mock('../../../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (perm: string) => !denied.includes(perm) }),
}));
/** The real polling, every 25 ms: no test waits for the two seconds of a live check-up. The idle value index keeps its 15 seconds. */
const pollIntervals: (number | undefined)[] = [];
vi.mock('../../../../hooks/usePolling', async (original) => {
  const actual = await original<typeof import('../../../../hooks/usePolling')>();
  const usePolling: typeof actual.usePolling = (fn, options) => {
    if (options.intervalMs === 15_000) return actual.usePolling(fn, options);
    if (options.active) pollIntervals.push(options.intervalMs);
    return actual.usePolling(fn, { ...options, intervalMs: 25 });
  };
  return { ...actual, usePolling };
});
vi.mock('cytoscape', () => import('../../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

const FINDINGS: DoctorFinding[] = [
  finding({ id: 'a', fingerprint: 'a', code: 'ontology_out_of_date', severity: 'breaking', layer: 'business_ontology', subject: { kind: 'ontology', key: 'ontology' }, treatment: { action: 'rebuild_ontology', params: {}, alternatives: [] } }),
  finding({ id: 'b', fingerprint: 'b', concepts: ['Customer', 'Order'], treatment: { action: 'remove_dataset', params: { dataset: 'orders' }, alternatives: [] }, foldedCount: 2 }),
  finding({ id: 'c', fingerprint: 'c', code: 'graph_unreachable', severity: 'inconclusive', layer: 'business_ontology', concepts: ['Customer'], subject: { kind: 'ontology', key: 'ontology' } }),
];

let state: DoctorOverview;
let requests: URLSearchParams[];
let posted: unknown[];
let overviewReads: number;

/** As the API: only the groups of the findings on this page, counted over all pages. */
const DOMAINS: Record<string, string> = { Customer: 'Sales', Order: 'Sales', Supplier: 'Purchasing' };
function groupsOf(shown: DoctorFinding[], rows: DoctorFinding[]) {
  const conceptsOf = (f: DoctorFinding): (string | null)[] => (f.concepts.length > 0 ? f.concepts : [null]);
  return [...new Set(shown.flatMap(conceptsOf))].map((concept) => ({
    concept,
    domain: concept === null ? null : (DOMAINS[concept] ?? null),
    count: rows.filter((f) => conceptsOf(f).includes(concept)).length,
  }));
}

function serveFindings(items: DoctorFinding[] = FINDINGS) {
  server.use(
    http.get('*/api/ontologies/:id/doctor/runs/:runId/findings', ({ request }) => {
      const params = new URL(request.url).searchParams;
      requests.push(params);
      const severity = params.getAll('severity');
      const rows = severity.length ? items.filter((f) => severity.includes(f.severity)) : items;
      const page = Number(params.get('page'));
      const shown = rows.slice((page - 1) * 50, page * 50);
      return HttpResponse.json({
        data: {
          items: shown,
          total: rows.length,
          page,
          pageSize: 50,
          counts: run().counts,
          groups: groupsOf(shown, rows),
        },
      });
    }),
  );
}

function prepare() {
  denied = [];
  state = overview();
  requests = [];
  posted = [];
  overviewReads = 0;
  server.use(
    http.get('*/api/ontologies/:id/doctor', () => {
      overviewReads += 1;
      return HttpResponse.json({ data: state });
    }),
    http.post('*/api/ontologies/:id/doctor/runs', async ({ request }) => {
      posted.push(await request.json());
      state = overview({ live: { runId: 'run-2', tier: 'quick', trigger: 'manual', status: 'running', progress: progressAt('catalog'), startedAt: null } });
      return HttpResponse.json({ data: { runId: 'run-2', status: 'queued' } }, { status: 202 });
    }),
  );
  server.use(http.get('*/api/ontologies/:id/doctor/runs', () => HttpResponse.json({ data: { items: [run()], total: 1, page: 1, pageSize: 50 } })));
  serveFindings();
}
beforeEach(prepare);

function Address() {
  return <output data-testid="address">{useLocation().search}</output>;
}
const address = () => new URLSearchParams(screen.getByTestId('address').textContent ?? '');

function renderTab(route = '/ontologies/onto-1?section=doctor') {
  const user = userEvent.setup();
  const view = render(
    <ConfirmProvider>
      <OntologyDetailPage />
      <Address />
    </ConfirmProvider>,
    { wrapperOptions: { route } },
  );
  return { user, ...view };
}

/** Nothing polls: at most the read that was already on its way arrives. Polling would add about 20. */
async function expectNoMoreReads() {
  const reads = overviewReads;
  await new Promise((r) => setTimeout(r, 500));
  expect(overviewReads).toBeLessThanOrEqual(reads + 1);
}

const verdict = () => screen.findByRole('region', { name: 'Verdict' });

// The first render of the page in a file costs seconds on a busy machine. It is
// paid here, so that it does not fall into the wait of whichever test is first.
beforeAll(async () => {
  prepare();
  const { unmount } = renderTab();
  await screen.findByRole('region', { name: 'Verdict' }, { timeout: 30_000 });
  unmount();
}, 40_000);

describe('Doctor tab: verdict, layers and findings', () => {
  it.each([
    ['needs_treatment', 'Needs treatment', '2 breaking problems found, 2 business concepts affected'],
    ['needs_attention', 'Needs attention', '1 problem found, 2 business concepts affected'],
  ] as const)('shows the %s verdict', async (v, label, title) => {
    state = overview({ latest: run({ verdict: v }) });
    renderTab();
    const card = await verdict();
    expect(within(card).getByText(label)).toBeInTheDocument();
    expect(within(card).getByRole('heading', { level: 2, name: title })).toBeInTheDocument();
    expect(card).toHaveTextContent(/started by María López, quick check-up, 41 seconds/);
  });

  it('shows a healthy ontology', async () => {
    state = overview({ latest: run({ verdict: 'healthy', counts: { breaking: 0, degraded: 0, inconclusive: 0, info: 0 }, affectedConcepts: 0 }) });
    serveFindings([]);
    renderTab();
    expect(within(await verdict()).getByText('Healthy')).toBeInTheDocument();
    expect(await screen.findByText('The last check-up found nothing to report.')).toBeInTheDocument();
  });

  it('shows the four layers in order, and never an unfinished or skipped one as healthy', async () => {
    const { container } = renderTab();
    await verdict();
    const cards = [...container.querySelectorAll<HTMLElement>('li[data-layer]')];
    expect(cards.map((c) => c.dataset.layer)).toEqual(['warehouse', 'semantic_model', 'business_ontology', 'verified_queries']);
    expect(cards[2]).toHaveTextContent('The graph was not compared with the ontology.');
    expect(cards[2]).not.toHaveTextContent('No problems');
    expect(cards[3]).toHaveTextContent('Not examined');
    expect(cards[3]).not.toHaveTextContent('No problems');
    await waitFor(() => expect(cards[0]).toHaveTextContent('1 finding'));
  });

  it('counts a layer from its open findings, also under a severity filter', async () => {
    const none = { breaking: 0, degraded: 0, inconclusive: 0, info: 0 };
    state = overview({
      latest: run({
        layers: [
          { layer: 'warehouse', status: 'issues', checked: 12, openFindings: { ...none, breaking: 2, info: 1 }, notes: ['types_not_compared:2'] },
          { layer: 'semantic_model', status: 'issues', checked: 40, openFindings: none },
        ],
      }),
    });
    const { container } = renderTab('/ontologies/onto-1?section=doctor&severity=info');
    await verdict();
    const [warehouse, model] = [...container.querySelectorAll<HTMLElement>('li[data-layer]')];
    expect(warehouse).toHaveTextContent('3 findings');
    expect(warehouse).toHaveTextContent('2 breaking, 1 info.');
    expect(warehouse).toHaveTextContent('2 column types were not compared.');
    expect(model).toHaveTextContent('Affected');
    expect(model).toHaveTextContent('Explained by another layer, or acknowledged.');
  });

  it('shows never-run stored checks as a note on a layer without problems', async () => {
    state = overview({ latest: run({ layers: [{ layer: 'semantic_model', status: 'ok', checked: 40, notes: ['stored_checks_not_run:3'] }] }) });
    const { container } = renderTab();
    await verdict();
    const card = container.querySelector<HTMLElement>('li[data-layer="semantic_model"]');
    expect(card).toHaveTextContent('No problems');
    expect(card).toHaveTextContent('3 relationships and metrics have never been checked. A full examination tests them.');
  });

  it('does not say that nothing was found wrong to report when the check-up was incomplete', async () => {
    state = overview({ latest: run({ verdict: 'needs_attention', counts: { breaking: 0, degraded: 0, inconclusive: 0, info: 0 }, affectedConcepts: 0 }) });
    serveFindings([]);
    renderTab();
    expect(await screen.findByText(/it could not check everything/)).toBeInTheDocument();
    expect(screen.queryByText('Healthy')).not.toBeInTheDocument();
    expect(screen.queryByText('The last check-up found nothing to report.')).not.toBeInTheDocument();
  });

  it('shows a layer the run says nothing about as not examined', async () => {
    state = overview({ latest: run({ layers: [] }) });
    const { container } = renderTab();
    await verdict();
    for (const card of container.querySelectorAll('li[data-layer]')) expect(card).toHaveTextContent('Not examined');
  });

  it('groups findings by their first business concept, "Whole ontology" last, with a severity word on each', async () => {
    renderTab();
    const customer = await screen.findByRole('region', { name: 'Customer' });
    const whole = screen.getByRole('region', { name: 'Whole ontology' });
    expect(within(customer).getByRole('heading', { level: 3, name: 'Customer' })).toBeInTheDocument();
    expect(within(customer).getByText('Sales domain')).toBeInTheDocument();
    expect(within(customer).getAllByRole('article')).toHaveLength(2);
    expect(within(customer).getByText('Also touches Order.')).toBeInTheDocument();
    expect(within(customer).getByText(/Explains 2 other findings/)).toBeInTheDocument();
    expect(within(customer).getByText('Breaking')).toBeInTheDocument();
    expect(within(customer).getByText('Inconclusive')).toBeInTheDocument();
    // The whole-ontology finding is the worst one, and still comes last.
    expect(customer.compareDocumentPosition(whole) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Order' })).not.toBeInTheDocument();
  });

  it('filters by severity, keeps it in the address and asks the API for it', async () => {
    const { user } = renderTab();
    await screen.findByRole('region', { name: 'Customer' });
    const filters = screen.getByRole('group', { name: 'Filter findings by severity' });
    expect(within(filters).getAllByRole('button').map((b) => b.textContent)).toEqual(['All · 4', 'Breaking · 2', 'Degraded · 1', 'Inconclusive · 1', 'Info · 0']);
    await user.click(within(filters).getByRole('button', { name: 'Inconclusive · 1' }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    expect(address().get('severity')).toBe('inconclusive');
    expect(address().get('section')).toBe('doctor');
    expect(requests.at(-1)?.getAll('severity')).toEqual(['inconclusive']);
    expect(within(filters).getByRole('button', { name: 'Inconclusive · 1' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(filters).getByRole('button', { name: 'Info · 0' }));
    expect(await screen.findByText('No findings of this severity')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all' }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(3));
    expect(address().has('severity')).toBe(false);
  });

  it('reads one page of 50 and adds the next on "Show more"', async () => {
    serveFindings(Array.from({ length: 60 }, (_, i) => finding({ id: `f${i}`, fingerprint: `f${i}`, concepts: [i % 2 ? 'Order' : 'Customer'] })));
    const { user } = renderTab();
    expect(await screen.findByText('50 of 60 findings')).toBeInTheDocument();
    expect(screen.getAllByRole('article')).toHaveLength(50);
    expect(requests.map((p) => [p.get('page'), p.get('pageSize')])).toEqual([['1', '50']]);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(60));
    expect(requests.at(-1)?.get('page')).toBe('2');
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  }, 30_000);

  it('keeps the domain and the order of every concept when the next page brings only its own groups', async () => {
    serveFindings(Array.from({ length: 60 }, (_, i) => finding({ id: `f${i}`, fingerprint: `f${i}`, concepts: [i < 50 ? 'Customer' : 'Supplier'] })));
    const { user } = renderTab();
    const customer = await screen.findByRole('region', { name: 'Customer' });
    expect(within(customer).getByText('Sales domain')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Supplier' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    const supplier = await screen.findByRole('region', { name: 'Supplier' });
    expect(within(supplier).getByText('Purchasing domain')).toBeInTheDocument();
    expect(within(supplier).getAllByRole('article')).toHaveLength(10);
    expect(within(screen.getByRole('region', { name: 'Customer' })).getByText('Sales domain')).toBeInTheDocument();
    expect(customer.compareDocumentPosition(supplier) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }, 30_000);

  it('shows the error of the findings with a retry', async () => {
    server.use(http.get('*/api/ontologies/:id/doctor/runs/:runId/findings', () => HttpResponse.json({ message: 'Findings broke' }, { status: 500 }), { once: true }));
    const { user } = renderTab();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Findings broke');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('region', { name: 'Customer' })).toBeInTheDocument();
  });
});

describe('Doctor tab: states', () => {
  it('offers the first check-up, starts a quick one and shows its progress', async () => {
    state = overview({ latest: null });
    const { user } = renderTab();
    expect(await screen.findByText('No check-up yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Run check-up' }));
    const progress = await screen.findByRole('region', { name: 'Check-up in progress' });
    expect(posted).toEqual([{ tier: 'quick' }]);
    expect(within(progress).getByRole('status')).toHaveTextContent('Step 2 of 7: Read the tables and columns');
    expect(within(progress).getByRole('progressbar', { name: 'Progress of the check-up' })).toHaveAttribute('aria-valuenow', '44');
    expect(within(progress).getByRole('button', { name: 'Stop the check-up' })).toBeInTheDocument();
  });

  it('polls while the run is live, shows the result when it ends and stops polling', async () => {
    state = overview({ latest: null, live: { runId: 'run-1', tier: 'quick', trigger: 'manual', status: 'queued', progress: null, startedAt: null } });
    renderTab();
    const progress = await screen.findByRole('region', { name: 'Check-up in progress' });
    expect(progress).toHaveTextContent('Waiting to start');
    state = overview();
    expect(await verdict()).toBeInTheDocument();
    expect(pollIntervals.at(-1)).toBe(DOCTOR_POLL_MS);
    await expectNoMoreReads();
  });

  it('stops polling when the page is left', async () => {
    state = overview({ live: { runId: 'run-2', tier: 'quick', trigger: 'manual', status: 'running', progress: null, startedAt: null } });
    const { unmount } = renderTab();
    await waitFor(() => expect(overviewReads).toBeGreaterThan(1));
    unmount();
    await expectNoMoreReads();
  });

  it('keeps the older diagnosis beside a failed run, with its error code and "Run again"', async () => {
    state = overview({ previousFailure: { runId: 'run-2', errorCode: 'timeout', finishedAt: '2026-12-21T06:00:00Z' } });
    const { user } = renderTab();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('it took longer than its time limit (timeout). The diagnosis below is from the check-up before it.');
    expect(await verdict()).toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(posted).toEqual([{ tier: 'quick' }]));
  });

  it('runs a failed quick check-up again without a question', async () => {
    state = overview({ previousFailure: { runId: 'run-2', tier: 'quick', errorCode: 'timeout', finishedAt: '2026-12-21T06:00:00Z' } });
    const { user } = renderTab();
    await user.click(await screen.findByRole('button', { name: 'Run again' }));
    await waitFor(() => expect(posted).toEqual([{ tier: 'quick' }]));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('runs a failed full examination again as a full one, after asking', async () => {
    state = overview({ previousFailure: { runId: 'run-2', tier: 'full', errorCode: 'timeout', finishedAt: '2026-12-21T06:00:00Z' } });
    const { user } = renderTab();
    await user.click(await screen.findByRole('button', { name: 'Run again' }));
    const dialog = await screen.findByRole('dialog', { name: 'Run a full examination?' });
    expect(posted).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Run examination' }));
    await waitFor(() => expect(posted).toEqual([{ tier: 'full' }]));
  });

  it('shows a failed first run without calling the ontology healthy or never run', async () => {
    state = overview({ latest: null, previousFailure: { runId: 'run-2', errorCode: 'interrupted', finishedAt: null } });
    renderTab();
    expect(await screen.findByRole('alert')).toHaveTextContent('(interrupted)');
    expect(screen.queryByText('No check-up yet')).not.toBeInTheDocument();
    expect(screen.queryByText('Healthy')).not.toBeInTheDocument();
  });

  it('says that the Doctor is off and shows no run button', async () => {
    state = overview({ enabled: false });
    renderTab();
    expect(await screen.findByText(/switched off in Administration.*This is the last diagnosis it made/)).toBeInTheDocument();
    expect(await verdict()).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /run check-up|full examination/i })).not.toBeInTheDocument();
  });

  it('shows no first-run offer while off', async () => {
    state = overview({ enabled: false, latest: null });
    renderTab();
    expect(await screen.findByText(/switched off in Administration/)).toBeInTheDocument();
    expect(screen.queryByText('No check-up yet')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /run check-up/i })).not.toBeInTheDocument();
  });

  it('shows a load error with a retry, and no verdict', async () => {
    server.use(http.get('*/api/ontologies/:id/doctor', () => HttpResponse.json({ message: 'Doctor broke' }, { status: 500 }), { once: true }));
    const { user } = renderTab();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Doctor broke');
    expect(screen.queryByRole('region', { name: 'Verdict' })).not.toBeInTheDocument();
    expect(screen.queryByText('No check-up yet')).not.toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await verdict()).toBeInTheDocument();
  });

  it('explains a refused start', async () => {
    server.use(http.post('*/api/ontologies/:id/doctor/runs', () => HttpResponse.json({ code: 'DOCTOR_RUNNING', message: 'x' }, { status: 409 })));
    const { user } = renderTab();
    await user.click(within(await verdict()).getByRole('button', { name: 'Run check-up' }));
    expect(await screen.findByText('A check-up of this ontology is already running.')).toBeInTheDocument();
  });

  it('asks before a full examination, and starts it only when confirmed', async () => {
    const { user } = renderTab();
    const button = within(await verdict()).getByRole('button', { name: 'Full examination' });
    expect(button).toHaveAccessibleDescription(/uses its compute and can take several minutes/);
    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Run a full examination?' });
    expect(dialog).toHaveTextContent('Runs read-only queries on your warehouse and uses its compute.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted).toEqual([]);
    await user.click(button);
    await user.click(await screen.findByRole('button', { name: 'Run examination' }));
    await waitFor(() => expect(posted).toEqual([{ tier: 'full' }]));
  });

  it('asks too when a treatment starts it, and dates a finding kept from the last one', async () => {
    serveFindings([
      finding({
        id: 'p', code: 'relationship_proof_inconclusive', severity: 'inconclusive', layer: 'semantic_model', subject: { kind: 'relationship', key: 'orders_to_customers' },
        carriedFromRunId: null, carriedFromCheckedAt: '2026-12-13T12:00:00Z', treatment: { action: 'rerun_checkup', params: {}, alternatives: [] },
      }),
    ]);
    const { user } = renderTab();
    const card = await screen.findByRole('article');
    expect(card).toHaveTextContent(/Found by the full examination on .*13/);
    await user.click(within(card).getByRole('button', { name: 'Run full examination' }));
    expect(posted).toEqual([]);
    await user.click(await screen.findByRole('button', { name: 'Run examination' }));
    await waitFor(() => expect(posted).toEqual([{ tier: 'full' }]));
  });

  it('counts the items of a full step once their number is known', async () => {
    const live = (counts?: { done: number; total: number }) => ({ runId: 'run-2', tier: 'full' as const, trigger: 'manual' as const, status: 'running' as const, progress: progressAt('proving_relationships', counts), startedAt: null });
    state = overview({ live: live() });
    renderTab();
    const progress = await screen.findByRole('region', { name: 'Check-up in progress' });
    expect(within(progress).getByRole('heading', { name: 'Examining this ontology' })).toBeInTheDocument();
    expect(progress).toHaveTextContent('Prove relationshipsWorking');
    expect(within(progress).queryByRole('progressbar', { name: 'Prove relationships' })).not.toBeInTheDocument();
    state = overview({ live: live({ done: 12, total: 40 }) });
    await waitFor(() => expect(progress).toHaveTextContent('Prove relationships12 of 40'), { timeout: 5000 });
    expect(within(progress).getByRole('progressbar', { name: 'Prove relationships' })).toHaveAttribute('aria-valuenow', '30');
    // The whole run has the percentage of the API, not that of the step.
    expect(within(progress).getByRole('progressbar', { name: 'Progress of the check-up' })).toHaveAttribute('aria-valuenow', '44');
  }, 10_000);
});

describe('Doctor tab: full examination', () => {
  it('stands beside the next check-up on the verdict card', async () => {
    state = overview({ nextRunAt: '2026-12-24T06:00:00Z' });
    renderTab();
    const card = within(await verdict());
    expect(card.getByRole('button', { name: 'Run check-up' })).toBeEnabled();
    expect(card.getByRole('button', { name: 'Full examination' })).toBeEnabled();
    expect(card.getByRole('link', { name: /^Next check-up / })).toBeInTheDocument();
  });

  const confirmFull = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(within(await verdict()).getByRole('button', { name: 'Full examination' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Run examination' }));
  };

  it('asks nothing before a quick check-up', async () => {
    const { user } = renderTab();
    await user.click(within(await verdict()).getByRole('button', { name: 'Run check-up' }));
    await waitFor(() => expect(posted).toEqual([{ tier: 'quick' }]));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('starts nothing when the confirmation is dismissed with Escape', async () => {
    const { user } = renderTab();
    await user.click(within(await verdict()).getByRole('button', { name: 'Full examination' }));
    await screen.findByRole('dialog', { name: 'Run a full examination?' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted).toEqual([]);
  });

  it.each([
    [409, 'DOCTOR_RUNNING', 'A check-up of this ontology is already running.'],
    [409, 'ONTOLOGY_BUILDING', 'The ontology is being built. Run the check-up when it is ready.'],
    [403, 'DOCTOR_DISABLED', 'The Doctor is switched off in Administration.'],
    [403, 'FORBIDDEN', 'Missing required permissions'],
  ])('explains a full examination refused with %s %s', async (status, code, words) => {
    server.use(
      http.post('*/api/ontologies/:id/doctor/runs', async ({ request }) => {
        posted.push(await request.json());
        return HttpResponse.json({ code, message: 'Missing required permissions' }, { status });
      }),
    );
    const { user } = renderTab();
    await confirmFull(user);
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(posted).toEqual([{ tier: 'full' }]);
    expect(screen.queryByRole('region', { name: 'Check-up in progress' })).not.toBeInTheDocument();
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Verdict' })).getByRole('button', { name: 'Full examination' })).toBeEnabled());
  });

  it('says that the latest diagnosis came from a full examination', async () => {
    state = overview({ latest: run({ tier: 'full' }) });
    renderTab();
    expect(await verdict()).toHaveTextContent(/started by María López, full examination, 41 seconds/);
  });

  const kept = (over: Partial<DoctorFinding>) =>
    finding({ id: 'k', code: 'relationship_orphan_rows', severity: 'degraded', layer: 'semantic_model', subject: { kind: 'relationship', key: 'orders_to_customers' }, ...over });

  it.each([
    ['its run is stored', 'run-0', '2026-12-13T12:00:00Z', true],
    ['its run was deleted', null, '2026-12-13T12:00:00Z', true],
    ['it was found by this check-up', null, null, false],
  ])('dates a finding on its card and page when %s', async (_name, carriedFromRunId, carriedFromCheckedAt, dated) => {
    const item = kept({ carriedFromRunId, carriedFromCheckedAt });
    serveFindings([item]);
    server.use(
      http.get('*/api/ontologies/:id/doctor/runs/:runId/findings/:findingId', () =>
        HttpResponse.json({ data: { ...item, folded: [], domain: null, resolved: { verifiedQueries: [], concepts: [] } } }),
      ),
    );
    const words = /Found by the full examination on .*13/;
    const list = renderTab();
    const card = await screen.findByRole('article');
    if (dated) expect(card).toHaveTextContent(words);
    else expect(card).not.toHaveTextContent('Found by the full examination');
    list.unmount();

    renderTab('/ontologies/onto-1?section=doctor&finding=k');
    const page = await screen.findByRole('article', { name: /leaves rows out/ });
    if (dated) expect(page).toHaveTextContent(words);
    else expect(page).not.toHaveTextContent('Found by the full examination');
  });
});

describe('Doctor tab: stopping a check-up (#824)', () => {
  let cancelled: string[];
  beforeEach(() => {
    cancelled = [];
    state = overview({ live: { runId: 'run-2', tier: 'quick', trigger: 'manual', status: 'running', progress: progressAt('catalog'), startedAt: null } });
    server.use(
      http.post('*/api/ontologies/:id/doctor/runs/:runId/cancel', ({ params }) => {
        cancelled.push(String(params.runId));
        state = overview();
        return HttpResponse.json({ data: { runId: params.runId, status: 'cancelled' } });
      }),
    );
  });

  it('asks first, and stops the run only when confirmed', async () => {
    const { user } = renderTab();
    await user.click(await screen.findByRole('button', { name: 'Stop the check-up' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop this check-up?' });
    await user.click(within(dialog).getByRole('button', { name: 'Keep it running' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(cancelled).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Stop the check-up' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop the check-up' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Check-up in progress' })).not.toBeInTheDocument());
    expect(cancelled).toEqual(['run-2']);
  });

  it('says that the run had already ended', async () => {
    server.use(http.post('*/api/ontologies/:id/doctor/runs/:runId/cancel', () => HttpResponse.json({ code: 'DOCTOR_NOT_LIVE', message: 'x' }, { status: 409 })));
    const { user } = renderTab();
    await user.click(await screen.findByRole('button', { name: 'Stop the check-up' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop the check-up' }));
    expect(await screen.findByText('This check-up has already ended.')).toBeInTheDocument();
  });
});

describe('Doctor tab: permissions', () => {
  it('shows the diagnosis and no run button without ontologies:write', async () => {
    denied = ['ontologies:write'];
    renderTab();
    expect(await verdict()).toBeInTheDocument();
    const customer = await screen.findByRole('region', { name: 'Customer' });
    expect(screen.queryByRole('button', { name: /run check-up|full examination|rebuild/i })).not.toBeInTheDocument();
    expect(screen.getByText('This needs someone who may edit ontologies.')).toBeInTheDocument();
    expect(within(customer).getByRole('link', { name: 'Open the dataset' })).toBeInTheDocument();
  });

  it('offers no run and no cancel of a live run without ontologies:write', async () => {
    denied = ['ontologies:write'];
    state = overview({ latest: null, live: { runId: 'run-2', tier: 'quick', trigger: 'manual', status: 'running', progress: progressAt('catalog'), startedAt: null } });
    renderTab();
    const progress = await screen.findByRole('region', { name: 'Check-up in progress' });
    expect(within(progress).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says who can run the first check-up', async () => {
    denied = ['ontologies:write'];
    state = overview({ latest: null });
    renderTab();
    expect(await screen.findByText('Someone who may edit ontologies has to run the first one.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run check-up' })).not.toBeInTheDocument();
  });

  it('has no Doctor tab, and reads nothing, without ontologies:read', async () => {
    denied = ['ontologies:read'];
    renderTab();
    await screen.findByRole('tab', { name: 'Graph' });
    expect(screen.queryByRole('tab', { name: /doctor/i })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Graph' })).toHaveAttribute('aria-selected', 'true');
    expect(overviewReads).toBe(0);
  });
});

describe('Doctor tab: the tab, its badge and its addresses', () => {
  it('shows the count of breaking findings on the tab, named for a screen reader, before the tab is opened', async () => {
    const { user } = renderTab('/ontologies/onto-1?section=verified');
    const tab = await screen.findByRole('tab', { name: 'Doctor, 2 breaking findings' });
    expect(tab).toHaveTextContent('2');
    await user.click(tab);
    expect(address().get('section')).toBe('doctor');
    expect(await verdict()).toBeInTheDocument();
  });

  const liveRun = { runId: 'run-2', tier: 'quick' as const, trigger: 'schedule' as const, status: 'running' as const, progress: progressAt('warehouse', {}, { startedBy: null }), startedAt: null };

  it('marks the tab and shows the step on the header while a check-up runs, on every tab, until it ends', async () => {
    state = overview({ live: liveRun });
    renderTab('/ontologies/onto-1?section=verified');
    const tab = await screen.findByRole('tab', { name: 'Doctor, check-up running, 2 breaking findings' });
    expect(within(tab).getByTestId('tab-running-mark')).toBeInTheDocument();
    expect(screen.getByText('Check-up running')).toBeInTheDocument();
    expect(screen.getByText('Step 3 of 7 · Check the warehouse')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Progress of the check-up' })).toHaveAttribute('aria-valuenow', '44');
    state = overview();
    expect(await screen.findByRole('tab', { name: 'Doctor, 2 breaking findings' })).toBeInTheDocument();
    expect(screen.queryByText('Check-up running')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tab-running-mark')).not.toBeInTheDocument();
  });

  it('shows only the chip on the header of the Doctor tab, where the card is', async () => {
    state = overview({ live: liveRun });
    renderTab();
    expect(await screen.findByRole('region', { name: 'Check-up in progress' })).toHaveTextContent('Step 3 of 7: Check the warehouse · Scheduled');
    expect(screen.getByText('Check-up running')).toBeInTheDocument();
    expect(screen.getAllByRole('progressbar', { name: 'Progress of the check-up' })).toHaveLength(1);
  });

  it('shows no badge without a breaking finding', async () => {
    state = overview({ latest: run({ counts: { breaking: 0, degraded: 3, inconclusive: 0, info: 0 }, verdict: 'needs_attention' }) });
    renderTab();
    await verdict();
    const tab = screen.getByRole('tab', { name: /^Doctor/ });
    expect(tab).not.toHaveAccessibleName(/breaking/);
    expect(tab.textContent).not.toMatch(/[1-9]/);
  });

  it('keeps the section of the Doctor in the address', async () => {
    const { user } = renderTab();
    await verdict();
    const nav = screen.getByRole('navigation', { name: 'Doctor sections' });
    expect(within(nav).getByRole('link', { name: 'Diagnosis' })).toHaveAttribute('aria-current', 'page');
    await user.click(within(nav).getByRole('link', { name: 'History' }));
    expect(address().get('view')).toBe('history');
    expect(address().get('section')).toBe('doctor');
    expect(screen.getByRole('heading', { level: 2, name: 'Check-ups' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Verdict' })).not.toBeInTheDocument();
    await user.click(within(nav).getByRole('link', { name: 'Diagnosis' }));
    expect(address().has('view')).toBe(false);
    expect(await verdict()).toBeInTheDocument();
  });

  it('opens one finding from ?finding=, with its other options, and goes back', async () => {
    const detail = finding({
      id: 'b',
      code: 'column_removed',
      subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt' },
      treatment: { action: 'remap_field', params: { field: 'amt', toColumn: 'amount' }, alternatives: [{ action: 'remove_field', params: { field: 'amt' } }] },
    });
    server.use(http.get('*/api/ontologies/:id/doctor/runs/:runId/findings/:findingId', () => HttpResponse.json({ data: { ...detail, folded: [], domain: null, resolved: { verifiedQueries: [], concepts: [] } } })));
    const { user } = renderTab('/ontologies/onto-1?section=doctor&finding=b');
    expect(await screen.findByRole('article', { name: 'Column orders.amt no longer exists' })).toBeInTheDocument();
    const options = screen.getByRole('region', { name: 'Other options' });
    expect(within(options).getByRole('link', { name: 'Open the field' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Back to the diagnosis' }));
    expect(address().has('finding')).toBe(false);
    expect(await verdict()).toBeInTheDocument();
  });

  describe('the remap treatment', () => {
    const remapped = {
      modelVersion: 4, field: { elementId: 'el-1', key: 'orders.amount', dataset: 'orders', name: 'amount' }, from: 'amt', to: 'total', typeFrom: 'numeric', typeTo: 'numeric', typeChange: 'compatible',
      dependents: { relationships: [], metrics: [], fields: [], concepts: [], conceptCount: 0, verifiedQueries: [], verifiedQueryCount: 0 },
    };
    const element = { id: 'el-1', kind: 'field', key: 'orders.amount', name: 'amount' };
    let elements: unknown[];
    let applied: unknown[];

    beforeEach(() => {
      elements = [{ ...element, id: 'el-0', key: 'orders.amount_net' }, element];
      applied = [];
      const detail = finding({
        id: 'b',
        code: 'column_removed',
        subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt' },
        treatment: { action: 'remap_field', params: { dataset: 'orders', field: 'amount', toColumn: 'total' }, alternatives: [] },
      });
      const document = { semantic_model: [{ name: 'm', datasets: [{ name: 'orders', source: 'db.public.orders', fields: [{ name: 'amount', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'amt' }] } }] }] }] };
      server.use(
        http.get('*/api/ontologies/:id/doctor/runs/:runId/findings/:findingId', () => HttpResponse.json({ data: { ...detail, folded: [], domain: null, resolved: { verifiedQueries: [], concepts: [] } } })),
        http.get('*/api/semantic-models/:id/elements', () => HttpResponse.json({ data: { items: elements, total: elements.length, page: 1, pageSize: 100, totalPages: 1, modelVersion: 3 } })),
        http.get('*/api/semantic-models/:id/elements/el-1', () => HttpResponse.json({ data: { ...element, fragment: null } })),
        http.get('*/api/semantic-models/:id', () => HttpResponse.json({ data: { id: 'sm-1', connectionId: 'c-1', databaseName: 'db', model: document, modelVersion: 3 } })),
        http.get('*/api/connections/c-1/databases/db/schemas/public/tables/orders/columns', () => HttpResponse.json({ data: [{ name: 'total', dataType: 'numeric' }] })),
        http.post('*/api/semantic-models/:id/elements/el-1/remap', async ({ request }) => {
          const body = (await request.json()) as { dryRun?: boolean };
          if (!body.dryRun) applied.push(body);
          return HttpResponse.json({ data: remapped });
        }),
      );
    });
    const open = () => renderTab('/ontologies/onto-1?section=doctor&finding=b');

    it('opens the dialog on the suggested column, stays after the change, and starts a quick check-up', async () => {
      const { user } = open();
      await user.click(await screen.findByRole('button', { name: 'Review and apply remap' }));
      const dialog = await screen.findByRole('dialog', { name: 'Change source column' });
      expect(await within(dialog).findByRole('combobox', { name: 'New column' })).toHaveTextContent('total');
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Apply' })).toBeEnabled());
      expect(applied).toEqual([]);
      await user.click(within(dialog).getByRole('button', { name: 'Apply' }));
      const done = await screen.findByRole('dialog', { name: 'Source column changed' });
      expect(applied).toEqual([{ toColumn: 'total' }]);
      expect(done).toHaveTextContent('Rebuild the ontology');
      await user.click(within(done).getByRole('button', { name: 'Run a check-up' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(posted).toEqual([{ tier: 'quick' }]));
    });

    it('says when the field is gone, and opens nothing', async () => {
      elements = [{ ...element, id: 'el-0', key: 'orders.amount_net' }];
      const { user } = open();
      await user.click(await screen.findByRole('button', { name: 'Review and apply remap' }));
      expect(await screen.findByText('The field orders.amount is not in this model any more')).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('says who can do it without semantic_models:write', async () => {
      denied = ['semantic_models:write'];
      open();
      const steps = await screen.findByRole('region', { name: 'Recommended treatment' });
      expect(steps).toHaveTextContent('This needs someone who may edit semantic models.');
      expect(within(steps).queryByRole('button', { name: 'Review and apply remap' })).not.toBeInTheDocument();
    });
  });

  it('keeps the severity filter in the link to a finding', async () => {
    serveFindings([finding({ id: 'r', treatment: { action: 'remap_field', params: {}, alternatives: [] } })]);
    renderTab('/ontologies/onto-1?section=doctor&severity=breaking');
    expect(await screen.findByRole('link', { name: 'See impact and treatment' })).toHaveAttribute('href', '/ontologies/onto-1?section=doctor&severity=breaking&finding=r');
  });

  it('drops edit=1 from the address once the linked verified query is read', async () => {
    server.use(http.get('*/api/ontologies/:id/verified-queries', () => HttpResponse.json({ data: { items: [], total: 0 } })));
    renderTab('/ontologies/onto-1?section=verified&query=q-1&edit=1');
    await waitFor(() => expect(address().has('edit')).toBe(false));
    expect(address().get('query')).toBe('q-1');
    expect(await screen.findByText('That verified query no longer exists')).toBeInTheDocument();
  });

  it('says that a finding of an old link is gone', async () => {
    server.use(http.get('*/api/ontologies/:id/doctor/runs/:runId/findings/:findingId', () => HttpResponse.json({ message: 'Not found' }, { status: 404 })));
    renderTab('/ontologies/onto-1?section=doctor&finding=old');
    expect(await screen.findByText('This finding is not in the latest check-up')).toBeInTheDocument();
  });

  it.each([
    ['started', 202, 'The stored values are being refreshed'],
    ['found running (409)', 409, 'The stored values are already being refreshed'],
  ])('shows in the header the refresh of the stored values that a treatment %s', async (_as, code, message) => {
    let started = false;
    const values = () => ({
      ontologyId: 'onto-1', enabled: true, state: 'idle', progress: null, lastRefreshedAt: null, fieldsIndexed: 0, fieldsSkipped: 0, valuesStored: 0, fields: [],
      refresh: started
        ? { kind: 'value_refresh', status: 'running', percent: 15, stepIndex: 1, stepCount: 1, steps: [{ key: 'index_fields', state: 'running', done: 3, total: 20, errorCode: null }], startedAt: '2026-12-25T10:00:00Z', finishedAt: null, updatedAt: '2026-12-25T10:00:00Z', startedBy: null, errorCode: null, canCancel: false, canRetry: false }
        : null,
    });
    server.use(
      http.get('*/api/ontologies/:id/values', () => HttpResponse.json({ data: values() })),
      http.post('*/api/ontologies/:id/values/refresh', () => {
        started = true;
        return code === 202
          ? HttpResponse.json({ data: values() }, { status: 202 })
          : HttpResponse.json({ code: 'VALUE_INDEX_REFRESHING', message: 'The value index of this ontology is already being refreshed' }, { status: 409 });
      }),
    );
    serveFindings([finding({ id: 'v', treatment: { action: 'refresh_value_index', params: {}, alternatives: [] } })]);
    const { user } = renderTab();
    await user.click(await screen.findByRole('button', { name: 'Refresh stored values' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(await screen.findByText('Indexing values · 3 of 20 fields')).toBeInTheDocument();
  });

  it('rebuilds through the page confirmation from a treatment', async () => {
    const { user } = renderTab();
    const whole = await screen.findByRole('region', { name: 'Whole ontology' });
    await user.click(within(whole).getByRole('button', { name: 'Rebuild ontology' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Rebuild ontology graph?');
  });
});

describe('Doctor tab: accessibility', () => {
  it('names every control and keeps the heading levels in order', async () => {
    const { container } = renderTab();
    await screen.findByRole('region', { name: 'Customer' });
    expect(screen.getByRole('heading', { level: 2, name: 'What was examined' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Diagnosis, by business concept' })).toBeInTheDocument();
    for (const control of container.querySelectorAll<HTMLElement>('button, a[href], [role="tab"]')) {
      expect(control.getAttribute('aria-label') || control.textContent?.trim(), control.outerHTML).toBeTruthy();
    }
    const levels = [...container.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) => Number(h.tagName[1]));
    levels.reduce((prev, level) => {
      expect(level).toBeLessThanOrEqual(prev + 1);
      return level;
    }, 0);
  });
});

describe('a check-up over several connections (#648)', () => {
  const treatment = { action: 'test_connection' as const, params: {}, alternatives: [] };
  const lost = (over: Partial<DoctorFinding> = {}) =>
    finding({ id: 'x', fingerprint: 'x', code: 'connection_unavailable', severity: 'inconclusive', subject: { kind: 'ontology', key: 'ontology' }, treatment, ...over });
  let modelReads = 0;
  beforeEach(() => {
    modelReads = 0;
    server.use(
      http.get('*/api/semantic-models/:id', () => {
        modelReads += 1;
        return HttpResponse.json({ data: { id: 'sm-1', sources: [{ key: 'billing', connectionId: 'c-2', connectionName: 'Billing lake', dbType: 's3', databaseName: null }] } });
      }),
    );
  });

  it('opens the connection that the finding names', async () => {
    serveFindings([lost({ evidence: { sourceKey: 'billing', datasets: ['invoices'], count: 1 } })]);
    renderTab();
    expect(await screen.findByRole('heading', { name: 'The connection billing could not be opened' })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Open connection Billing lake' })).toHaveAttribute('href', '/connections?connection=c-2');
  });

  it('names the connection on every finding that names its key, with one read', async () => {
    const at = { evidence: { sourceKey: 'billing' } };
    serveFindings([lost(at), finding({ id: 'y', fingerprint: 'y', ...at }), finding({ id: 'z', fingerprint: 'z', evidence: { sourceKey: 'unknown' } })]);
    renderTab();
    await waitFor(() => expect(screen.getAllByText('Connection: Billing lake')).toHaveLength(2));
    expect(screen.getAllByText(/^Connection:/)).toHaveLength(2);
    expect(modelReads).toBe(1);
  });

  it('names the connection on the page of the finding', async () => {
    const f = lost({ evidence: { sourceKey: 'billing' } });
    server.use(
      http.get('*/api/ontologies/:id/doctor/runs/:runId/findings/:findingId', () =>
        HttpResponse.json({ data: { ...f, folded: [], domain: null, resolved: { verifiedQueries: [], concepts: [] } } }),
      ),
    );
    renderTab('/ontologies/onto-1?section=doctor&finding=x');
    expect(await screen.findByText('Connection: Billing lake')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Test the connection Billing lake/ })).toBeInTheDocument();
    expect(modelReads).toBe(1);
  });

  it('with one connection opens the list, and reads no model', async () => {
    serveFindings([lost()]);
    renderTab();
    expect(await screen.findByRole('link', { name: 'Open connections' })).toHaveAttribute('href', '/connections');
    expect(screen.queryByText(/^Connection:/)).not.toBeInTheDocument();
    expect(modelReads).toBe(0);
  });
});

describe('Doctor tab when a poll fails (#814)', () => {
  const live = { runId: 'run-2', tier: 'quick' as const, trigger: 'manual' as const, status: 'running' as const, progress: progressAt('catalog'), startedAt: null };
  let status: number;

  beforeEach(() => {
    status = 200;
    state = overview({ live });
    server.use(
      http.get('*/api/ontologies/:id/doctor', () => {
        overviewReads += 1;
        return status === 200 ? HttpResponse.json({ data: state }) : HttpResponse.json({ message: status === 404 ? 'Ontology not found' : 'down' }, { status });
      }),
    );
  });

  it('keeps the check-up on screen and shows the notice, not an error, then clears it', async () => {
    renderTab();
    await verdict();
    status = 500;

    const lost = await screen.findByText('Connection lost.');
    expect(lost.closest('[role="status"]')).toHaveTextContent('This does not stop the check-up.');
    const card = screen.getByRole('region', { name: 'Check-up in progress' });
    expect(card).toContainElement(lost);
    expect(card).toHaveTextContent(/Step 2 of 7.* · last update at \d\d:\d\d:\d\d/);
    expect(screen.queryByText('down')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Verdict' })).toBeInTheDocument();

    status = 200;
    await waitFor(() => expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument());
  });

  it('tells a deleted ontology as an error and stops polling', async () => {
    renderTab();
    await verdict();
    status = 404;

    expect(await screen.findByText('Ontology not found')).toBeInTheDocument();
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    await expectNoMoreReads();
  });
});
