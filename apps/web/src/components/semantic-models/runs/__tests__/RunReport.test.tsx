/**
 * SMQ.14 (#322): the Run report tab (mock 4) for a report with warnings, a
 * clean report, a failed report and a run without a report; the selector of
 * older runs; reattaching to a run that is still going (polling, Cancel); the
 * phone layout.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, within, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render, mockUser } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { RunReportTab } from '../RunReportTab';
import { RunReportView } from '../RunReportView';
import type { RunSourceInfo } from '../../../../types';
import { RunProgressView, RUN_POLL_MS } from '../RunProgressView';
import { runSteps, runCost, formatDuration } from '../runReport';
import type { RunWithReport } from '../../../../services/semanticModelRuns';
import { ACROSS_REPORT, CLEAN_REPORT, FAILED_REPORT, WARNINGS_REPORT, run } from './fixtures';

const reader = { ...mockUser, permissions: [...mockUser.permissions, 'semantic_models:read'] };
const writer = { ...reader, permissions: [...reader.permissions, 'semantic_models:write', 'semantic_models:generate'] };
const MODEL = { id: 'model-1', specVersion: '0.1.1', specValid: true };
const METRICS = { total: 10, needs_review: 5, accepted: 0, rejected: 5, checks: { passed: 5, failed: 5, inconclusive: 0, not_checked: 0 } };

function element(over: Record<string, unknown>) {
  return {
    id: 'e-x',
    kind: 'metric',
    key: 'x',
    name: 'x',
    dataset: null,
    summary: {},
    origin: 'generated',
    reviewStatus: 'rejected',
    checkStatus: 'failed',
    reasonCode: null,
    evidence: {},
    inModel: false,
    editedByUser: false,
    decidedByUserId: null,
    decidedAt: null,
    runId: 'run-1',
    updatedAt: '2026-12-21T09:18:12Z',
    ...over,
  };
}

const REJECTED = [
  element({ id: 'm1', name: 'sum_store_id', key: 'sum_store_id', reasonCode: 'aggregates_key', evidence: { field: 'orders.store_id', basis: 'foreign_key' } }),
  element({ id: 'm2', name: 'gross_margin', key: 'gross_margin', reasonCode: 'column_missing', evidence: { missingColumns: ['products.cost'] } }),
  element({
    id: 'r1',
    kind: 'relationship',
    name: 'products_to_stores',
    key: 'products_to_stores',
    reasonCode: 'no_better_than_chance',
    summary: { from: 'products', to: 'stores', fromColumns: ['supplier_id'], toColumns: ['store_id'] },
  }),
];
const UNPROVEN = [
  element({
    id: 'r2',
    kind: 'relationship',
    name: 'customers_to_stores',
    reviewStatus: 'needs_review',
    checkStatus: 'inconclusive',
    inModel: true,
    reasonCode: 'target_not_unique',
    summary: { from: 'customers', to: 'stores', fromColumns: ['region_id'], toColumns: ['region_id'] },
  }),
];

function page(items: unknown[], total = items.length) {
  return { data: { items, total, page: 1, pageSize: 10, totalPages: Math.ceil(total / 10), modelVersion: 7 } };
}

function serve(runs: RunWithReport[]) {
  const elementQueries: string[] = [];
  server.use(
    http.get('*/api/semantic-models/model-1/runs', () => HttpResponse.json({ data: runs })),
    http.get('*/api/semantic-models/model-1/elements', ({ request }) => {
      const q = new URL(request.url).searchParams;
      elementQueries.push(q.toString());
      if (q.get('check') === 'inconclusive') return HttpResponse.json(page(UNPROVEN));
      return HttpResponse.json(page(REJECTED));
    }),
  );
  return elementQueries;
}

function renderTab(user = writer, route = '/semantic-models/model-1/run-report', onRetryTable = vi.fn()) {
  return render(
    <RunReportTab model={MODEL} metricCounts={METRICS} canWrite={user.permissions.includes('semantic_models:write')} onRetryTable={onRetryTable} />,
    { wrapperOptions: { user, route } },
  );
}

describe('RunReportTab (SMQ.14)', () => {
  it('shows a report with warnings in the order of mock 4', async () => {
    const queries = serve([run()]);
    const { container } = renderTab();

    expect(await screen.findByRole('heading', { level: 2, name: /^Run of 21 December, \d\d:\d\d$/ })).toBeInTheDocument();
    expect(screen.getByText(/Took 4 min 12 s\. 13 tables selected\. Kept with the model/)).toBeInTheDocument();
    expect(screen.getByText('Finished with warnings')).toBeInTheDocument();

    const tiles = within(screen.getByRole('list', { name: 'Run summary' })).getAllByRole('listitem');
    expect(tiles.map((t) => t.textContent)).toEqual([
      'Datasets12 of 131 table failed',
      'Relationships14 kept13 proven, 1 not proven, 3 rejected',
      'Metrics5 kept5 rejected by checks',
      'Ossie schemaValidVersion 0.1.1, 0 errors, 2 warnings',
    ]);

    const review = screen.getByRole('region', { name: 'Review these first' });
    expect(within(review).getByText('public.inventory_snapshots')).toBeInTheDocument();
    expect(within(review).getByText(/The warehouse did not answer in time\. The model is saved without this table\./)).toBeInTheDocument();
    expect(within(review).getByRole('button', { name: 'Retry this table' })).toBeEnabled();
    expect(await within(review).findByText('customers.region_id → stores.region_id')).toBeInTheDocument();
    expect(within(review).getByText('1 relationship is not proven')).toBeInTheDocument();
    expect(within(review).getByRole('link', { name: 'Open relationships' })).toHaveAttribute('href', '/semantic-models/model-1/relationships?check=inconclusive');
    expect(within(review).getByText('5 metrics wait for your decision')).toBeInTheDocument();
    expect(within(review).getByRole('link', { name: 'Review metrics' })).toHaveAttribute('href', '/semantic-models/model-1/metrics?status=needs_review');

    const rejected = screen.getByRole('region', { name: 'Rejected by checks' });
    expect(await within(rejected).findByText('sum_store_id')).toBeInTheDocument();
    expect(within(rejected).getByText('products.supplier_id → stores.store_id')).toBeInTheDocument();
    expect(within(rejected).getByText('It matches no better than an unrelated column of the same type.')).toBeInTheDocument();
    expect(queries).toContain('pageSize=10&status=rejected&check=failed&page=1');

    const steps = within(screen.getByRole('region', { name: 'Steps of the run' })).getAllByRole('listitem');
    expect(steps.map((s) => s.textContent)).toEqual([
      'Profile the tables12 of 13',
      'Describe datasets and fieldsDone',
      'Find and prove relationshipsDone',
      'Propose and check metricsDone',
      'Assemble the modelDone',
      'Verify and validate against OssieDone',
    ]);

    const cost = screen.getByRole('region', { name: 'Cost of the run' });
    expect(cost).toHaveTextContent('Model calls19');
    expect(cost).toHaveTextContent('Tokens in and out212,400 and 38,900');
    expect(cost).toHaveTextContent('Warehouse queries141, all read-only');
    expect(within(cost).getByRole('button', { name: 'Open the trace of each model call' })).toBeInTheDocument();

    // Order of the sections as in the mock
    const order = ['Run summary', 'Review these first', 'Rejected by checks', 'Steps of the run', 'Cost of the run'].map((name) =>
      container.innerHTML.indexOf(name === 'Run summary' ? 'aria-label="Run summary"' : `>${name}<`),
    );
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('shows a clean report with nothing to review first', async () => {
    serve([run({ report: CLEAN_REPORT, selectedTables: ['a', 'b', 'c', 'd', 'e'] })]);
    server.use(http.get('*/api/semantic-models/model-1/elements', () => HttpResponse.json(page([]))));
    render(<RunReportTab model={MODEL} metricCounts={{ ...METRICS, needs_review: 0, rejected: 0 }} canWrite />, { wrapperOptions: { user: writer } });
    expect(await screen.findByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Every selected table was generated')).toBeInTheDocument();
    expect(screen.getByText('Nothing needs your attention first.')).toBeInTheDocument();
    expect(await screen.findByText('No check rejected an element of this run.')).toBeInTheDocument();
  });

  it('shows a failed report: fatal issues, the Ossie problem and the failed metrics answer', async () => {
    serve([run({ status: 'failed', semanticModelId: null, report: FAILED_REPORT })]);
    renderTab();
    const heading = await screen.findByRole('heading', { level: 2, name: /^Run of/ });
    expect(within(heading.parentElement!.parentElement!).getByText('Failed')).toBeInTheDocument();
    const tiles = within(screen.getByRole('list', { name: 'Run summary' })).getAllByRole('listitem');
    expect(tiles[2]).toHaveTextContent('No usable answer from the model');
    expect(tiles[3]).toHaveTextContent('1 problem');
    const review = screen.getByRole('region', { name: 'Review these first' });
    expect(within(review).getByText('The model was not saved: 1 fatal issue')).toBeInTheDocument();
    expect(within(review).getByText('No metrics were proposed')).toBeInTheDocument();
    expect(screen.queryByText(/Kept with the model/)).not.toBeInTheDocument();
    const steps = within(screen.getByRole('region', { name: 'Steps of the run' })).getAllByRole('listitem');
    expect(steps[3]).toHaveTextContent('Propose and check metricsDone');
    expect(steps[5]).toHaveTextContent('Verify and validate against OssieFailed');
  });

  it('says so for a run recorded before reports existed', async () => {
    serve([run({ report: null })]);
    renderTab();
    expect(await screen.findByText('No report for this run')).toBeInTheDocument();
    expect(screen.getByText('The run was recorded before run reports existed.')).toBeInTheDocument();
  });

  it('lists older runs in a selector and opens the one chosen', async () => {
    const user = userEvent.setup();
    serve([run(), run({ id: 'run-0', report: CLEAN_REPORT, startedAt: '2026-12-20T08:00:00Z', createdAt: '2026-12-20T08:00:00Z' })]);
    renderTab();
    await screen.findByText('Finished with warnings');
    await user.click(screen.getByRole('combobox', { name: 'Run' }));
    await user.click(await screen.findByRole('option', { name: /20 December.*Completed/ }));
    expect(await screen.findByText('Completed')).toBeInTheDocument();
    // An older run's rejected list comes from its report, not from the model's elements
    expect(screen.getByText('No check rejected an element of this run.')).toBeInTheDocument();
  });

  it('hides the retry button without semantic_models:generate and the traces link without read', async () => {
    serve([run()]);
    render(<RunReportTab model={MODEL} metricCounts={METRICS} canWrite={false} onRetryTable={vi.fn()} />, { wrapperOptions: { user: mockUser } });
    await screen.findByText('Finished with warnings');
    expect(screen.queryByRole('button', { name: 'Retry this table' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open the trace of each model call' })).not.toBeInTheDocument();
  });

  // SMQ.16: a failed table is retried through the model page's regeneration flow
  it('retries a failed table through the regeneration flow', async () => {
    const user = userEvent.setup();
    const onRetryTable = vi.fn();
    serve([run()]);
    renderTab(writer, '/semantic-models/model-1/run-report', onRetryTable);
    const review = await screen.findByRole('region', { name: 'Review these first' });
    await user.click(within(review).getByRole('button', { name: 'Retry this table' }));
    expect(onRetryTable).toHaveBeenCalledWith('public.inventory_snapshots');
  });

  it('offers no retry for a table a later run recovered, or without a regeneration flow', async () => {
    serve([run()]);
    const { unmount } = render(
      <RunReportTab model={MODEL} metricCounts={METRICS} canWrite onRetryTable={vi.fn()} retryableTables={['public.other']} />,
      { wrapperOptions: { user: writer } },
    );
    await screen.findByText('Finished with warnings');
    expect(screen.queryByRole('button', { name: 'Retry this table' })).not.toBeInTheDocument();
    unmount();
    render(<RunReportTab model={MODEL} metricCounts={METRICS} canWrite />, { wrapperOptions: { user: writer } });
    await screen.findByText('Finished with warnings');
    expect(screen.queryByRole('button', { name: 'Retry this table' })).not.toBeInTheDocument();
  });

  it('shows the merge report of a regeneration run', async () => {
    serve([
      run({
        report: {
          ...WARNINGS_REPORT,
          regeneration: {
            semanticModelId: 'model-1',
            scope: 'failed_tables',
            datasets: [],
            tables: ['public.inventory_snapshots'],
            includeMetrics: false,
            baseModelVersion: 7,
            modelVersion: 8,
            merge: { replaced: 0, unchanged: 0, added: 1, keptProtected: 0, proposals: 0, keptRejected: 0, noLongerGenerated: 0, columnMissing: 0, notRegenerated: 0, renamed: 0 },
            items: { added: ['dataset:inventory_snapshots'] },
            renamed: [],
            outOfDateOntologies: [{ id: 'o-1', name: 'Sales graph' }],
          },
        },
      }),
    ]);
    renderTab();
    const merge = await screen.findByRole('region', { name: 'Retried failed tables' });
    expect(within(merge).getByText('Version 7 → 8')).toBeInTheDocument();
    expect(within(merge).getByRole('link', { name: 'Sales graph' })).toHaveAttribute('href', '/ontologies/o-1');
  });

  it('shows no merge report for a first generation run', async () => {
    serve([run()]);
    renderTab();
    await screen.findByText('Finished with warnings');
    expect(screen.queryByRole('region', { name: /Retried failed tables|Regenerated datasets|Added new tables/ })).not.toBeInTheDocument();
  });

  it('opens the traces of the run', async () => {
    const user = userEvent.setup();
    serve([run()]);
    server.use(http.get('*/api/semantic-models/runs/run-1/traces', () => HttpResponse.json({ data: { data: [] } })));
    renderTab();
    await user.click(await screen.findByRole('button', { name: 'Open the trace of each model call' }));
    const dialog = await screen.findByRole('dialog', { name: 'Trace of each model call' });
    expect(await within(dialog).findByText(/No model call of this run was traced/)).toBeInTheDocument();
  });

  describe('on a phone', () => {
    let restore: () => void;
    beforeEach(() => {
      restore = mockViewportWidth(375);
    });
    afterEach(() => restore());

    it('stacks the tiles, shows rejected elements as cards and keeps 44 px actions', async () => {
      serve([run()]);
      renderTab();
      const rejected = await screen.findByRole('region', { name: 'Rejected by checks' });
      await within(rejected).findByText('sum_store_id');
      expect(within(rejected).queryByRole('table')).not.toBeInTheDocument();
      expect(within(rejected).getByText('products.supplier_id → stores.store_id')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open relationships' })).toBeInTheDocument();
      expect(within(screen.getByRole('list', { name: 'Run summary' })).getAllByRole('listitem')).toHaveLength(4);
    });
  });
});

describe('RunProgressView (SMQ.14): reopen a running run', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const live = run({
    status: 'executing',
    report: null,
    completedAt: null,
    progress: { currentStepLabel: 'Describing Datasets', percentComplete: 40, completedTables: 5, totalTables: 13, tokensUsed: { prompt: 1200, completion: 300, total: 1500 } },
  });

  it('shows live progress by polling the run, never the stream, and ends when the run ends', async () => {
    const calls: string[] = [];
    let status: string = 'executing';
    server.use(
      http.get('*/api/semantic-models/runs/run-1', () => {
        calls.push('get');
        return HttpResponse.json({ data: { ...live, status, progress: { ...live.progress, percentComplete: 75, currentStepLabel: 'Proving Relationships' } } });
      }),
      http.post('*/api/semantic-models/runs/run-1/stream', () => {
        calls.push('stream');
        return HttpResponse.json({});
      }),
    );
    const onEnded = vi.fn();
    render(<RunProgressView run={live} onEnded={onEnded} />, { wrapperOptions: { user: writer } });
    expect(screen.getByText('Describing Datasets')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(screen.getByText('5 of 13')).toBeInTheDocument();
    expect(screen.getByText('1,200')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_POLL_MS + 50);
    });
    expect(await screen.findByText('Proving Relationships')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(onEnded).not.toHaveBeenCalled();

    status = 'completed';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_POLL_MS + 50);
    });
    await waitFor(() => expect(onEnded).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' })));
    expect(calls).not.toContain('stream');
  });

  it('cancels after asking and reports the run as cancelled', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    server.use(
      http.post('*/api/semantic-models/runs/run-1/cancel', () => HttpResponse.json({ data: { ...live, status: 'cancelled' } })),
      http.get('*/api/semantic-models/runs/run-1', () => HttpResponse.json({ data: live })),
    );
    const onEnded = vi.fn();
    render(<RunProgressView run={live} onEnded={onEnded} />, { wrapperOptions: { user: writer } });
    await user.click(screen.getByRole('button', { name: 'Cancel run' }));
    const dialog = await screen.findByRole('dialog', { name: 'Cancel this run?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel run' }));
    await waitFor(() => expect(onEnded).toHaveBeenCalledWith(expect.objectContaining({ status: 'cancelled' })));
  });

  it('offers no Cancel without semantic_models:generate', () => {
    render(<RunProgressView run={live} onEnded={vi.fn()} />, { wrapperOptions: { user: reader } });
    expect(screen.queryByRole('button', { name: 'Cancel run' })).not.toBeInTheDocument();
  });
});

describe('run report helpers', () => {
  it('groups phases into steps and marks steps a failed run never reached', () => {
    const steps = runSteps({ ...WARNINGS_REPORT, phases: WARNINGS_REPORT.phases.slice(0, 2) });
    expect(steps.map((s) => s.chip)).toEqual(['12 of 13', 'Done', 'Not reached', 'Not reached', 'Not reached', 'Not reached']);
  });

  it('lists an unknown phase instead of dropping it', () => {
    const steps = runSteps({ ...CLEAN_REPORT, phases: [...CLEAN_REPORT.phases, { name: 'repair_model', status: 'partial', llmCalls: 1, promptTokens: 1, completionTokens: 1, warehouseQueries: 0, ms: 1 }] });
    expect(steps[steps.length - 1]).toMatchObject({ label: 'Repair model', chip: 'Partly done' });
  });

  it('sums the cost from the phases when the run row has no totals', () => {
    expect(runCost({ llmCalls: null, promptTokens: null, completionTokens: null }, WARNINGS_REPORT)).toEqual({
      llmCalls: 19,
      promptTokens: 212400,
      completionTokens: 38900,
      warehouseQueries: 141,
    });
  });

  it('formats durations', () => {
    expect(formatDuration(38_000)).toBe('38 s');
    expect(formatDuration(252_000)).toBe('4 min 12 s');
    expect(formatDuration(3_780_000)).toBe('1 h 3 min');
  });
});

describe('RunReportTab domains section (SMQ.21)', () => {
  const withDomains = (domains: any) => run({ report: { ...CLEAN_REPORT, ...(domains ? { domains } : {}) } as any });

  it('shows counts and a link to the Domains tab for the latest run', async () => {
    serve([withDomains({ answer: 'suggested', suggested: 5, fromSchema: 3, fromAi: 2, unassignedDatasets: 1, droppedNames: 0 })]);
    renderTab();
    const section = (await screen.findByRole('heading', { name: 'Domains' })).closest('section')!;
    const text = section.textContent;
    expect(text).toContain('Suggested5');
    expect(text).toContain('From the database schema3');
    expect(text).toContain('Suggested by AI2');
    expect(text).toContain('Datasets left unassigned1');
    expect(within(section).getByRole('link', { name: 'Open domains' })).toHaveAttribute('href', '/semantic-models/model-1/domains');
    expect(screen.queryByText(/could not suggest domains/)).not.toBeInTheDocument();
  });

  it('says the schemas were used on a fallback, with a review row that opens the tab', async () => {
    serve([withDomains({ answer: 'schema_only', suggested: 2, fromSchema: 2, fromAi: 0, unassignedDatasets: 0, droppedNames: 0, fallback: 'llm_error' })]);
    renderTab();
    expect((await screen.findAllByText(/The AI could not suggest domains, so the database schemas were used\./)).length).toBeGreaterThan(0);
    expect(screen.getByText('The domains come from the database schemas')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Open domains' }).length).toBeGreaterThan(0);
  });

  it('says no domains were suggested when the step failed', async () => {
    serve([withDomains({ answer: 'failed', suggested: 0, fromSchema: 0, fromAi: 0, unassignedDatasets: 4, droppedNames: 0 })]);
    renderTab();
    expect(await screen.findByText('No domains were suggested')).toBeInTheDocument();
  });

  it('shows a skipped step as one sentence with no link', async () => {
    serve([withDomains({ answer: 'skipped', suggested: 0, fromSchema: 0, fromAi: 0, unassignedDatasets: 0, droppedNames: 0, skippedReason: 'unknown_error' })]);
    renderTab();
    const section = (await screen.findByRole('heading', { name: 'Domains' })).closest('section')!;
    expect(within(section).getByText(/^No domains were suggested\./)).toBeInTheDocument();
    expect(within(section).queryByRole('link', { name: 'Open domains' })).not.toBeInTheDocument();
  });

  it('has no Domains section for an older report', async () => {
    serve([withDomains(null)]);
    renderTab();
    await screen.findByRole('heading', { level: 2, name: /^Run of/ });
    expect(screen.queryByRole('heading', { name: 'Domains' })).not.toBeInTheDocument();
  });
});

/** #646: the report of a run over several connections. */
describe('a run over several connections', () => {
  const RUN_SOURCES: RunSourceInfo[] = [
    { key: 'sales', connectionId: 'c-1', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'retail' },
    { key: 'ops', connectionId: 'c-2', connectionName: 'Operaciones', dbType: 'snowflake', databaseName: 'OPS' },
  ];
  const show = (over: Partial<RunWithReport> = {}) =>
    render(<RunReportView run={run({ report: ACROSS_REPORT, sources: RUN_SOURCES, ...over })} modelId={null} isLatest={false} canWrite={false} />, { wrapperOptions: { user: reader } });

  it('counts per connection, by the names the run gives', () => {
    show();
    const rows = within(screen.getByRole('region', { name: 'Connections of the run' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['Ventas4 tables, 1 min 12 s reading it', 'Operaciones2 tables, 1 failed, 41 s reading it']);
    expect(screen.getByRole('region', { name: 'Review these first' })).toHaveTextContent('public.returns of Operaciones was not generated');
  });

  it('shows what was found between them, and why some pairs are not in the model', () => {
    show();
    const across = screen.getByRole('region', { name: 'Relationships across connections' });
    expect(across).toHaveTextContent('Pairs of keys compared4');
    expect(across).toHaveTextContent('Over the limit of a run, not compared3');
    const left = within(within(across).getByRole('list', { name: 'Pairs that are not in the model' })).getAllByRole('listitem');
    expect(left.map((l) => l.textContent)).toEqual([
      'invoices.customer_id → customers.idNot added: only 20 of 5,000 sampled keys (0.4%) match',
      'suppliers.id → customers.idNot compared: the generation context says these keys differ',
    ]);
    // The tile counts the checks inside each connection and between them
    expect(screen.getByRole('list', { name: 'Run summary' })).toHaveTextContent('7 kept6 proven, 1 not proven, 1 rejected');
  });

  it('says which metrics nothing could check, and lists the step', () => {
    show();
    expect(screen.getByRole('list', { name: 'Run summary' })).toHaveTextContent('0 rejected by checks, 2 not checked');
    expect(screen.getByText('2 metrics could not be checked')).toBeInTheDocument();
    expect(runSteps(ACROSS_REPORT).map((s) => s.label).slice(2, 4)).toEqual(['Relationships inside each connection', 'Relationships across connections']);
  });

  it('says when the AI did not answer, and names a source by its key when nothing names it', () => {
    show({ sources: null, report: { ...ACROSS_REPORT, relationships: { ...ACROSS_REPORT.relationships, crossSource: { ...ACROSS_REPORT.relationships.crossSource!, selectionFailed: true } } } });
    expect(screen.getByText(/The AI did not answer for this step/)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Connections of the run' })).getByText('ops')).toBeInTheDocument();
  });

  it('adds nothing to the report of one connection, or of an older run', () => {
    show({ report: WARNINGS_REPORT });
    expect(screen.queryByRole('region', { name: 'Connections of the run' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/across|not checked|inside each/i);
    expect(runSteps(WARNINGS_REPORT)[2].label).toBe('Find and prove relationships');
  });
});
