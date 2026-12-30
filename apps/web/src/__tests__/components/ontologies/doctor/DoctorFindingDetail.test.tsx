/**
 * One finding on its own (OD.9), inside the ontology page: the sections per
 * kind of finding, its states, permissions, and what happens when a new
 * check-up ends while the page is open.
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
import type { DoctorAffects, DoctorFindingDetailResponse, DoctorOverview, DoctorRef, DoctorRunSummary, DoctorSubjectKind } from '../../../../services/ontologyDoctor';
import { detail, finding, noAffects, overview, run } from './fixtures';

let denied: string[] = [];

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => vi.fn(), useParams: () => ({ id: 'onto-1' }) };
});
vi.mock('../../../../hooks/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (perm: string) => !denied.includes(perm) }),
}));
/** The real polling, every 25 ms: no test waits for the two seconds of a live check-up. */
vi.mock('../../../../hooks/usePolling', async (original) => {
  const actual = await original<typeof import('../../../../hooks/usePolling')>();
  const usePolling: typeof actual.usePolling = (fn, options) => actual.usePolling(fn, { ...options, intervalMs: 25 });
  return { ...actual, usePolling };
});
vi.mock('cytoscape', () => import('../../../helpers/cytoscapeMock').then((m) => m.cytoscapeModule()));
vi.mock('cytoscape-dagre', () => import('../../../helpers/cytoscapeMock').then((m) => m.dagreModule()));

const ref = (kind: DoctorSubjectKind, key: string, name = key.split('.').pop() as string): DoctorRef => ({ kind, key, name });
const affects = (over: Partial<DoctorAffects>): DoctorAffects => ({ ...noAffects(), ...over });

const column = (candidates: string[] | null, over: Partial<DoctorFindingDetailResponse> = {}) =>
  detail({
    code: 'column_removed',
    subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt', source: 'public.orders' },
    concepts: ['Order'],
    domain: 'Sales',
    evidence: candidates ? { renameCandidates: candidates, storedType: 'numeric' } : {},
    affects: affects({
      fields: [ref('field', 'orders.amount')],
      relationships: [ref('relationship', 'o_to_c')],
      metrics: [ref('metric', 'orders::net', 'net')],
      concepts: [ref('concept', 'Order')],
      verifiedQueries: [ref('verified_query', 'q-1', 'q-1')],
    }),
    resolved: { verifiedQueries: [{ id: 'q-1', question: 'How much was sold?' }], concepts: [{ name: 'Order', domain: 'Sales' }] },
    treatment:
      candidates?.length === 1
        ? { action: 'remap_field', params: { field: 'amount', toColumn: candidates[0] }, alternatives: [{ action: 'remove_field', params: { field: 'amount' } }] }
        : { action: 'remove_field', params: { field: 'amount' }, alternatives: (candidates ?? []).map((c) => ({ action: 'remap_field' as const, params: { field: 'amount', toColumn: c } })) },
    ...over,
  });

let state: DoctorOverview;
/** The findings each check-up has, by run id. */
let runs: Record<string, DoctorFindingDetailResponse[]>;
let detailReads: string[];
let listReads: { runId: string; page: number; pageSize: number }[];
let posted: unknown[];

function prepare() {
  denied = [];
  state = overview();
  runs = { 'run-1': [column(['amount'])] };
  detailReads = [];
  listReads = [];
  posted = [];
  server.use(
    http.get('*/api/ontologies/:id/doctor', () => HttpResponse.json({ data: state })),
    http.post('*/api/ontologies/:id/doctor/runs', async ({ request }) => {
      posted.push(await request.json());
      return HttpResponse.json({ data: { runId: 'run-2', status: 'queued' } }, { status: 202 });
    }),
    http.get('*/api/ontologies/:id/doctor/runs/:runId/findings/:findingId', ({ params }) => {
      detailReads.push(`${String(params.runId)}/${String(params.findingId)}`);
      const found = runs[String(params.runId)]?.find((f) => f.id === params.findingId);
      return found ? HttpResponse.json({ data: found }) : HttpResponse.json({ message: 'Not found' }, { status: 404 });
    }),
    http.get('*/api/ontologies/:id/doctor/runs/:runId/findings', ({ request, params }) => {
      const q = new URL(request.url).searchParams;
      const page = Number(q.get('page'));
      const pageSize = Number(q.get('pageSize'));
      listReads.push({ runId: String(params.runId), page, pageSize });
      const items = runs[String(params.runId)] ?? [];
      return HttpResponse.json({ data: { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize, counts: run().counts, groups: [] } });
    }),
  );
}
beforeEach(prepare);

function Address() {
  return <output data-testid="address">{useLocation().search}</output>;
}
const address = () => new URLSearchParams(screen.getByTestId('address').textContent ?? '');

function open(query = 'finding=f-1') {
  const user = userEvent.setup();
  const view = render(
    <ConfirmProvider>
      <OntologyDetailPage />
      <Address />
    </ConfirmProvider>,
    { wrapperOptions: { route: `/ontologies/onto-1?section=doctor&${query}` } },
  );
  return { user, ...view };
}
/** Opens one finding of the latest check-up. */
function show(f: DoctorFindingDetailResponse) {
  runs['run-1'] = [f];
  return open(`finding=${f.id}`);
}

const article = () => screen.findByRole('article');
const region = (name: string) => screen.getByRole('region', { name });
const steps = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('li[data-step]')];

// The first render of the page in a file costs seconds on a busy machine. It is
// paid here, so that it does not fall into the wait of whichever test is first.
beforeAll(async () => {
  prepare();
  const { unmount } = open();
  await screen.findByRole('article', {}, { timeout: 30_000 });
  unmount();
}, 40_000);

describe('One finding: per kind', () => {
  it('a removed column with one candidate: change, impact and the rename as numbered steps', async () => {
    const { container } = open();
    const page = await article();
    expect(page).toHaveAccessibleName('Column orders.amt no longer exists');
    expect(page).toHaveTextContent('Concept: Order · Sales domain · Source warehouse · first seen');
    expect(within(page).getByText('Breaking')).toBeInTheDocument();

    const source = region('What changed in the source');
    expect(source).toHaveTextContent('Removed');
    expect(source).toHaveTextContent('orders.amount');
    expect(source).toHaveTextContent('Same table and type, one gone and one new: likely a rename. It is a suggestion; you confirm it.');

    const impact = region('What it affects, layer by layer');
    expect(within(impact).getByRole('link', { name: 'o_to_c' })).toHaveAttribute('href', '/semantic-models/sm-1/relationships?element=o_to_c');
    expect(within(impact).getByRole('link', { name: 'How much was sold?' })).toHaveAttribute('href', '/ontologies/onto-1?section=verified&query=q-1');
    expect(within(impact).getByRole('link', { name: 'Order (Sales)' })).toBeInTheDocument();
    expect(impact).toHaveTextContent('Will fail');

    const plan = region('Recommended treatment');
    expect(plan).toHaveTextContent('Treat it as a rename');
    expect(steps(container).map((s) => s.dataset.step)).toEqual(['treat', 'prove', 'rebuild', 'confirm']);
    expect(steps(container)[0]).toHaveTextContent('1 · Point the field amount at amount');
    expect(within(steps(container)[0]).getByRole('button', { name: 'Review and apply remap' })).toBeInTheDocument();
    expect(within(steps(container)[1]).getByRole('link', { name: 'Review relationship' })).toBeInTheDocument();
    expect(within(steps(container)[2]).getByRole('button', { name: 'Rebuild ontology' })).toBeInTheDocument();
    expect(within(steps(container)[3]).getByRole('button', { name: 'Run check-up' })).toBeInTheDocument();
    expect(region('Other options')).toHaveTextContent('After another option, also rebuild the ontology and run a check-up.');
  });

  it('a removed column with several candidates lists them and suggests none', async () => {
    show(column(['amount', 'amt_net']));
    await article();
    const source = region('What changed in the source');
    expect(source).toHaveTextContent('orders.amt_net');
    expect(source).toHaveTextContent('One of them may be the new name; you decide.');
    expect(source).not.toHaveTextContent('likely a rename');
    expect(region('Recommended treatment')).not.toHaveTextContent('Treat it as a rename');
    expect(within(region('Other options')).getAllByRole('button', { name: 'Review and apply remap' })).toHaveLength(2);
  });

  it('a removed column with no candidate says it does not look like a rename', async () => {
    show(column([]));
    await article();
    expect(region('What changed in the source')).toHaveTextContent('does not look like a rename');
    expect(screen.queryByRole('region', { name: 'Other options' })).not.toBeInTheDocument();
  });

  it('a removed table, with the findings it explains on their rows and the rest below', async () => {
    const folded = [
      finding({ id: 'm', code: 'concept_mapping_broken', subject: { kind: 'concept', key: 'Order' }, evidence: { missingDatasets: ['orders'] } }),
      finding({ id: 'd', code: 'new_column', subject: { kind: 'dataset', key: 'elsewhere', dataset: 'elsewhere' }, evidence: { columns: ['z'] } }),
    ];
    const { container } = show(
      detail({ evidence: { datasets: ['orders'] }, concepts: ['Order'], affects: affects({ concepts: [ref('concept', 'Order')] }), folded, treatment: { action: 'open_concept_mapping', params: { concept: 'Order' }, alternatives: [] } }),
    );
    expect(await article()).toHaveAccessibleName('Table public.orders was removed');
    expect(region('What changed in the source')).toHaveTextContent('table of the database behind the table orders');
    const impact = region('What it affects, layer by layer');
    const concepts = container.querySelector<HTMLElement>('[data-impact="concepts"]')!;
    expect(concepts).toHaveTextContent('Mapping broken');
    expect(concepts).toHaveTextContent('Its data mapping names the table orders');
    expect(within(impact).getByRole('list', { name: 'Other findings explained by this one' })).toHaveTextContent('1 new column in elsewhere: z');
    expect(steps(container).at(-1)).toHaveTextContent('It stays open while the table orders is in the model');
  });

  it('a table that could not be read is not reported as healthy', async () => {
    show(detail({ code: 'table_unreadable', severity: 'inconclusive', evidence: { reason: 'permission_denied' }, treatment: { action: 'rerun_checkup', params: {}, alternatives: [] } }));
    const page = await article();
    expect(within(page).getByText('Inconclusive')).toBeInTheDocument();
    const source = region('What could not be read in the source');
    expect(source).toHaveTextContent('Not readable');
    expect(source).toHaveTextContent('it is not reported as healthy');
    expect(region('Recommended treatment')).toHaveTextContent('Run the check-up again');
    expect(page).not.toHaveTextContent(/healthy\.\s*$/);
  });

  it('a verified query: its question under the title and a link to it', async () => {
    const { container } = show(
      detail({
        code: 'verified_query_will_fail',
        layer: 'verified_queries',
        subject: { kind: 'verified_query', key: 'q-1' },
        evidence: { missingColumns: ['orders.amt'] },
        resolved: { verifiedQueries: [{ id: 'q-1', question: 'How much was sold?' }], concepts: [] },
        treatment: { action: 'edit_verified_query', params: { queryId: 'q-1' }, alternatives: [] },
      }),
    );
    expect(await article()).toHaveTextContent('“How much was sold?”');
    expect(screen.queryByRole('region', { name: /source/ })).not.toBeInTheDocument();
    expect(screen.getByText(/which the warehouse no longer has/)).toBeInTheDocument();
    expect(within(steps(container)[0]).getByRole('link', { name: 'Edit verified query' })).toHaveAttribute('href', '/ontologies/onto-1?section=verified&query=q-1&edit=1');
  });

  it('a broken concept mapping', async () => {
    const { container } = show(
      detail({
        code: 'concept_mapping_broken',
        layer: 'business_ontology',
        subject: { kind: 'concept', key: 'Order' },
        concepts: ['Order'],
        evidence: { missingFields: ['orders.amt'] },
        resolved: { verifiedQueries: [], concepts: [{ name: 'Order', domain: null }] },
        treatment: { action: 'open_concept_mapping', params: { concept: 'Order' }, alternatives: [] },
      }),
    );
    expect(await article()).toHaveAccessibleName('Concept Order points to data that is not there');
    expect(region('What it affects, layer by layer')).toHaveTextContent('Mapping broken');
    expect(within(steps(container)[0]).getByRole('link', { name: 'Open concept mapping' })).toHaveAttribute('href', '/ontologies/onto-1?concept=Order&tab=data');
    expect(steps(container).map((s) => s.dataset.step)).toEqual(['treat', 'confirm']);
  });

  it('an inconclusive finding of the whole ontology', async () => {
    show(detail({ code: 'graph_unreachable', severity: 'inconclusive', layer: 'business_ontology', subject: { kind: 'ontology', key: 'ontology' }, treatment: { action: 'rerun_checkup', params: {}, alternatives: [] } }));
    const page = await article();
    expect(page).toHaveTextContent('Whole ontology · Business ontology');
    expect(page).toHaveTextContent('the graph was not compared with the ontology');
    expect(region('What it affects, layer by layer')).toHaveTextContent('The whole ontology.');
  });

  it('a full-examination finding says where it came from and is confirmed by another full one', async () => {
    const { container } = show(
      detail({
        code: 'relationship_proof_failed',
        layer: 'semantic_model',
        subject: { kind: 'relationship', key: 'o_to_c' },
        carriedFromRunId: 'run-0',
        carriedFromCheckedAt: '2026-12-10T02:00:00Z',
        treatment: { action: 'review_relationship', params: { relationship: 'o_to_c' }, alternatives: [] },
      }),
    );
    expect(await article()).toHaveTextContent('Found by the full examination on');
    const confirm = steps(container).at(-1)!;
    expect(confirm).toHaveTextContent('Only a full examination tests this again. It runs read-only queries on your warehouse.');
    expect(within(confirm).getAllByRole('button').map((b) => b.textContent)).toEqual(['Run full examination']);
  });

  it('a metric that is empty for some groups: the counts in words, and its editor as a decision (#883)', async () => {
    const { container } = show(
      detail({
        code: 'metric_null_for_groups',
        severity: 'info',
        layer: 'semantic_model',
        subject: { kind: 'metric', key: 'orders::net' },
        evidence: { dimension: 'orders.region', groups: 12, emptyGroups: 3 },
        affects: noAffects(),
        treatment: { action: 'edit_metric', params: { metric: 'orders::net' }, alternatives: [] },
      }),
    );
    const page = await article();
    expect(page).toHaveAccessibleName('Metric net is empty for some groups');
    expect(within(page).getByText('Info')).toBeInTheDocument();
    expect(page).toHaveTextContent('By orders.region, 3 of 12 groups have rows but no value');
    expect(page).not.toHaveTextContent(/emptyGroups|metric_null_for_groups/);
    expect(region('What it affects, layer by layer')).toHaveTextContent('1 metric');
    expect(steps(container).map((s) => s.dataset.step)).toEqual(['treat', 'rebuild', 'confirm']);
    expect(steps(container)[0]).toHaveTextContent('If no value is right, nothing needs to change.');
    expect(within(steps(container)[0]).getByRole('link', { name: 'Edit net' })).toHaveAttribute('href', '/semantic-models/sm-1/metrics?element=orders%3A%3Anet');
    expect(within(steps(container).at(-1)!).getByRole('button', { name: 'Run full examination' })).toBeInTheDocument();
  });

  it('shows 20 fields of a long row, then all', async () => {
    const fields = Array.from({ length: 21 }, (_, i) => ref('field', `orders.f${i}`));
    const { user } = show(detail({ affects: affects({ fields }) }));
    await article();
    const list = screen.getByRole('list', { name: 'Semantic model: 21 fields' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(20);
    await user.click(screen.getByRole('button', { name: 'Show all 21 fields (Semantic model: 21 fields)' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(21);
  });

  it('names two "Show all" buttons of the same count apart', async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ref('field', `orders.f${i}`));
    show(detail({ affects: affects({ fields: many(25), valueIndexFields: many(25) }) }));
    await article();
    const names = screen.getAllByRole('button', { name: /^Show all 25/ }).map((b) => b.getAttribute('aria-label'));
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });

  it('a removed column whose rename was not looked for keeps its sentence', async () => {
    show(column(null));
    await article();
    expect(region('What changed in the source')).toHaveTextContent('The model uses it and the warehouse no longer has it.');
  });
});

describe('One finding: states', () => {
  it('shows a placeholder while loading', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get('*/api/ontologies/:id/doctor/runs/:runId/findings/:findingId', async () => {
        await gate;
        return HttpResponse.json({ data: column(['amount']) });
      }),
    );
    open();
    await screen.findByRole('link', { name: 'Back to the diagnosis' });
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    release();
    expect(await article()).toBeInTheDocument();
    expect(screen.queryByRole('status', { name: 'Loading' })).not.toBeInTheDocument();
  });

  it.each([404, 400])('says an unknown id is not in the latest check-up (%i), with a way back that keeps the filter', async (status) => {
    server.use(http.get('*/api/ontologies/:id/doctor/runs/:runId/findings/:findingId', () => HttpResponse.json({ message: 'no' }, { status })));
    const { user } = open('severity=breaking&finding=nope');
    expect(await screen.findByText('This finding is not in the latest check-up')).toBeInTheDocument();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Back to the diagnosis' })).toHaveLength(1);
    await user.click(screen.getByRole('link', { name: 'Back to the diagnosis' }));
    expect(address().has('finding')).toBe(false);
    expect(address().get('severity')).toBe('breaking');
  });

  it('says "that check-up" for an unknown id of an older one', async () => {
    open('finding=nope&run=run-0');
    expect(await screen.findByText('This finding is not in that check-up')).toBeInTheDocument();
    expect(listReads).toEqual([]);
  });

  it('reads an older check-up with ?run=, says so, and keeps it on the way back', async () => {
    runs['run-0'] = [column(['amount'])];
    const { user } = open('finding=f-1&run=run-0');
    await article();
    expect(screen.getByText('This finding is from an earlier check-up. The latest one may say something else.')).toBeInTheDocument();
    expect(detailReads).toEqual(['run-0/f-1']);
    await user.click(screen.getByRole('link', { name: 'Back to the diagnosis' }));
    expect(address().has('finding')).toBe(false);
    expect(address().get('run')).toBe('run-0');
  });

  it.each(['finding=f-1', 'finding=f-1&run=run-1'])('goes back from a finding of the latest check-up without `run` (%s)', async (query) => {
    const { user } = open(query);
    await article();
    await user.click(screen.getByRole('link', { name: 'Back to the diagnosis' }));
    expect(address().has('finding')).toBe(false);
    expect(address().has('run')).toBe(false);
  });

  it('shows no older-run notice for the latest check-up', async () => {
    open();
    await article();
    expect(screen.queryByText(/from an earlier check-up/)).not.toBeInTheDocument();
  });

  it('shows a load error with a retry', async () => {
    server.use(http.get('*/api/ontologies/:id/doctor/runs/:runId/findings/:findingId', () => HttpResponse.json({ message: 'Finding broke' }, { status: 500 }), { once: true }));
    const { user } = open();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Finding broke');
    expect(screen.queryByText(/not in the latest/)).not.toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await article()).toBeInTheDocument();
  });
});

describe('One finding: permissions', () => {
  it('without ontologies:write: says who may, and offers no rebuild or check-up', async () => {
    denied = ['ontologies:write'];
    open();
    await article();
    expect(screen.queryByRole('button', { name: /rebuild|run check-up/i })).not.toBeInTheDocument();
    expect(screen.getAllByText('This needs someone who may edit ontologies.')).toHaveLength(2);
    const plan = within(region('Recommended treatment'));
    // The remap edits the semantic model, so it stays; so does the field link of the other option.
    expect(plan.getByRole('button', { name: 'Review and apply remap' })).toBeEnabled();
    expect(plan.getByRole('link', { name: 'Open the field' })).toBeInTheDocument();
  });

  it('without semantic_models:write: no edit link, the impact links stay', async () => {
    denied = ['semantic_models:write'];
    open();
    await article();
    expect(screen.queryByRole('link', { name: 'Open the field' })).not.toBeInTheDocument();
    expect(screen.getAllByText('This needs someone who may edit semantic models.').length).toBeGreaterThan(0);
    expect(within(region('What it affects, layer by layer')).getByRole('link', { name: 'o_to_c' })).toBeInTheDocument();
  });

  it('without semantic_models:read: model elements are named, not linked', async () => {
    denied = ['semantic_models:read', 'semantic_models:write'];
    open();
    await article();
    const impact = region('What it affects, layer by layer');
    expect(impact).toHaveTextContent('o_to_c');
    expect(within(impact).queryByRole('link', { name: 'o_to_c' })).not.toBeInTheDocument();
  });
});

describe('One finding: a semantic model the reader has no access to (#1380)', () => {
  let modelReads: string[];
  beforeEach(() => {
    modelReads = [];
    server.use(
      http.get('*/api/ontologies/:id', () =>
        HttpResponse.json({
          data: { id: 'onto-1', name: 'Ventas regionales', description: null, semanticModel: { hidden: true }, status: 'ready', nodeCount: 5, relationshipCount: 2, errorMessage: null, createdByUserId: null, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
        }),
      ),
      http.get('*/api/semantic-models/*', ({ request }) => {
        modelReads.push(request.url);
        return HttpResponse.json({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 });
      }),
    );
  });

  it('shows the finding and its impact, with no model link, button or remap, and reads no model', async () => {
    const { container } = open();
    const page = await article();
    expect(page).toHaveAccessibleName('Column orders.amt no longer exists');

    const impact = region('What it affects, layer by layer');
    expect(impact).toHaveTextContent('orders.amount');
    expect(impact).toHaveTextContent('o_to_c');
    expect(within(impact).queryByRole('link', { name: 'o_to_c' })).not.toBeInTheDocument();
    expect(within(impact).getByRole('link', { name: 'How much was sold?' })).toBeInTheDocument();
    expect(within(impact).getByRole('link', { name: 'Order (Sales)' })).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: 'Review and apply remap' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Review relationship' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open the field' })).not.toBeInTheDocument();
    expect(screen.queryByText(/may edit semantic models/)).not.toBeInTheDocument();
    expect(within(region('Recommended treatment')).getByRole('button', { name: 'Rebuild ontology' })).toBeInTheDocument();
    expect(steps(container).map((s) => s.dataset.step)).toContain('treat');
    expect(container.querySelector('a[href*="semantic-models"]')).toBeNull();
    expect(container).not.toHaveTextContent('undefined');
    expect(modelReads).toEqual([]);
  });
});

describe('One finding: the grant statement', () => {
  const unreadable = (statement: string) =>
    detail({ code: 'table_unreadable', severity: 'inconclusive', evidence: { reason: 'permission_denied' }, treatment: { action: 'grant_read_access', params: { statement }, alternatives: [] } });
  const filled = 'GRANT SELECT ON public.orders TO knecta_reader_login;';
  const template = 'GRANT SELECT ON public.orders TO <role>;';

  it.each([
    ['filled', filled],
    ['with <role>', template],
  ])('%s: is copied and not shown', async (_, statement) => {
    const { user } = show(unreadable(statement));
    await article();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    expect(document.body.innerHTML).not.toContain('GRANT SELECT');
    await user.click(screen.getByRole('button', { name: 'Copy the grant statement' }));
    expect(write).toHaveBeenCalledWith(statement);
    expect(await screen.findByText('Copied to the clipboard')).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('GRANT SELECT');
  });

  it('keeps a filled statement off the screen when the clipboard fails', async () => {
    const { user } = show(unreadable(filled));
    await article();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));
    await user.click(screen.getByRole('button', { name: 'Copy the grant statement' }));
    expect(await screen.findByText(/Copying needs a page served over HTTPS/)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('knecta_reader_login');
  });

  it('shows the <role> template when the clipboard fails, and asks to replace it', async () => {
    const { user } = show(unreadable(template));
    await article();
    expect(region('Recommended treatment')).toHaveTextContent('Replace <role> with the role Knecta uses.');
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('no'));
    await user.click(screen.getByRole('button', { name: 'Copy the grant statement' }));
    expect(await screen.findByText(`The clipboard is not available. The text is: ${template}`)).toBeInTheDocument();
  });
});

describe('One finding: a new check-up ends while it is open', () => {
  const layers = (over: Partial<DoctorRunSummary['layers'][number]> = {}): DoctorRunSummary['layers'] => [{ layer: 'warehouse', status: 'ok', checked: 12, ...over }];

  /** Opens the finding, runs a check-up from the page and lets it end with `latest`. */
  async function rerun(latest: DoctorRunSummary) {
    const view = open();
    await article();
    state = overview({ latest });
    await view.user.click(screen.getByRole('button', { name: 'Run check-up' }));
    return view;
  }

  it('finds the same finding by its fingerprint, also on a later page, and says it is still there', async () => {
    const others = Array.from({ length: 100 }, (_, i) => column(['amount'], { id: `o${i}`, fingerprint: `other-${i}` }));
    runs['run-2'] = [...others, column(['amount'], { id: 'f-new' })];
    await rerun(run({ id: 'run-2', layers: layers({ status: 'issues' }) }));
    expect(await screen.findByText('The latest check-up still sees this finding.')).toBeInTheDocument();
    expect(await article()).toBeInTheDocument();
    expect(address().get('finding')).toBe('f-new');
    expect(listReads).toEqual([
      { runId: 'run-2', page: 1, pageSize: 100 },
      { runId: 'run-2', page: 2, pageSize: 100 },
    ]);
    expect(posted).toEqual([{ tier: 'quick' }]);
  });

  it('says it is no longer listed and may be treated when its layer was examined', async () => {
    runs['run-2'] = [];
    await rerun(run({ id: 'run-2', layers: layers() }));
    expect(await screen.findByText('The latest check-up no longer lists this finding')).toBeInTheDocument();
    expect(screen.getByText('The treatment worked, or another finding explains it now.')).toBeInTheDocument();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
  });

  it.each([
    ['is missing from the run', [] as DoctorRunSummary['layers']],
    ['is inconclusive', layers({ status: 'inconclusive' })],
    ['was skipped', layers({ status: 'skipped' })],
    ['has inconclusive findings', layers({ status: 'issues', openFindings: { breaking: 0, degraded: 0, inconclusive: 1, info: 0 } })],
  ])('never says treated when the layer %s', async (_, after) => {
    runs['run-2'] = [];
    await rerun(run({ id: 'run-2', layers: after }));
    expect(await screen.findByText(/It is not confirmed as treated/)).toBeInTheDocument();
    expect(screen.queryByText(/The treatment worked/)).not.toBeInTheDocument();
  });

  it('shows a retry when the new check-up cannot be searched', async () => {
    runs['run-2'] = [column(['amount'], { id: 'f-new' })];
    server.use(http.get('*/api/ontologies/:id/doctor/runs/:runId/findings', () => HttpResponse.json({ message: 'List broke' }, { status: 500 }), { once: true }));
    const { user } = await rerun(run({ id: 'run-2', layers: layers() }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('List broke');
    expect(screen.queryByText(/no longer lists/)).not.toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('The latest check-up still sees this finding.')).toBeInTheDocument();
  });

  it('never says treated for a full-examination finding that a quick check-up could not test again', async () => {
    runs['run-1'] = [detail({ code: 'relationship_proof_failed', layer: 'semantic_model', subject: { kind: 'relationship', key: 'o_to_c' }, treatment: { action: 'rerun_checkup', params: {}, alternatives: [] } })];
    runs['run-2'] = [];
    // This page offers no quick check-up; one that a model change started ends while it is open.
    state = overview({ live: { runId: 'run-2', tier: 'quick', trigger: 'model_change', status: 'running', progress: null, startedAt: null } });
    open();
    await article();
    state = overview({ latest: run({ id: 'run-2', layers: [{ layer: 'semantic_model', status: 'ok', checked: 40, notes: ['full_results_stale'] }] }) });
    expect(await screen.findByText(/It is not confirmed as treated.*Only a full examination confirms it/)).toBeInTheDocument();
    expect(screen.queryByText(/The treatment worked/)).not.toBeInTheDocument();
  });

  it('never says treated for a type change when types were not compared', async () => {
    runs['run-1'] = [
      detail({
        code: 'column_type_changed',
        subject: { kind: 'column', key: 'orders.amt', dataset: 'orders', field: 'amt', source: 'public.orders' },
        evidence: { storedType: 'numeric', liveType: 'text' },
        treatment: { action: 'edit_field', params: { field: 'amount' }, alternatives: [] },
      }),
    ];
    runs['run-2'] = [];
    await rerun(run({ id: 'run-2', layers: layers({ status: 'issues', notes: ['types_not_compared:3'] }) }));
    expect(await screen.findByText(/It is not confirmed as treated.*A check-up that examines the whole layer confirms it/)).toBeInTheDocument();
    expect(screen.queryByText(/The treatment worked/)).not.toBeInTheDocument();
  });

  it('never says treated when the layer was read in part', async () => {
    runs['run-2'] = [];
    await rerun(run({ id: 'run-2', layers: layers({ status: 'issues', notes: ['schemas_not_listed:1'] }) }));
    expect(await screen.findByText(/It is not confirmed as treated/)).toBeInTheDocument();
    expect(screen.queryByText(/The treatment worked/)).not.toBeInTheDocument();
  });

  it('never says treated when the check-up lists something it could not read in that layer', async () => {
    runs['run-2'] = [detail({ id: 'u', fingerprint: 'u', code: 'table_unreadable', severity: 'inconclusive' })];
    await rerun(run({ id: 'run-2', layers: layers({ status: 'issues' }) }));
    expect(await screen.findByText(/It is not confirmed as treated/)).toBeInTheDocument();
  });
});

describe('One finding: accessibility', () => {
  it('names every control and keeps the heading levels in order', async () => {
    const { container } = show(column(['amount'], { folded: [finding({ id: 'x', code: 'new_table', evidence: { tables: ['public.a'] } })] }));
    await article();
    expect(screen.getByRole('heading', { level: 2, name: 'Column orders.amt no longer exists' })).toBeInTheDocument();
    for (const name of ['What changed in the source', 'What it affects, layer by layer', 'Recommended treatment']) {
      expect(screen.getByRole('heading', { level: 3, name })).toBeInTheDocument();
    }
    expect(screen.getByRole('heading', { level: 4, name: 'Other options' })).toBeInTheDocument();
    for (const control of container.querySelectorAll<HTMLElement>('button, a[href], [role="tab"]')) {
      expect(control.getAttribute('aria-label') || control.textContent?.trim(), control.outerHTML).toBeTruthy();
    }
    const levels = [...container.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) => Number(h.tagName[1]));
    levels.reduce((prev, level) => {
      expect(level).toBeLessThanOrEqual(prev + 1);
      return level;
    }, 0);
    await waitFor(() => expect(detailReads).toEqual(['run-1/f-1']));
  });
});
