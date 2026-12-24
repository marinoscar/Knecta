/** #646: the live view of a run: summary, phases, relationships found, and the connections of a run. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render, mockUser } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { applyRunEvent, mergeProgress, type CheckedRelationship, type RunProgressState } from '../../../../services/semanticModelRunProgress';
import type { RunWithReport } from '../../../../services/semanticModelRuns';
import { contextText } from '../RunOverview';
import { RunProgressView, RUN_POLL_MS } from '../RunProgressView';
import { foundSentence, runPhases } from '../runPhases';
import { runSourcesText, sourcesOfRun, tablesText } from '../runSources';
import { run } from './fixtures';

const table = (connectionId: string, database: string, name: string) => ({ connectionId, database, schema: 'public', table: name });
const SELECTION = [table('wh', 'sales', 'orders'), table('wh', 'sales', 'customers'), table('crm', 'crm', 'accounts')];
const NAMES: Record<string, string> = { wh: 'Sales warehouse', crm: 'CRM lake' };
const nameOf = (id: string) => NAMES[id] ?? null;
const maria = { ...mockUser, id: 'u-maria', displayName: 'María López', email: 'maria.lopez@example.com', permissions: [...mockUser.permissions, 'semantic_models:read', 'semantic_models:generate'] };

const checked = (over: Partial<CheckedRelationship>): CheckedRelationship => ({
  fromDataset: 'orders', fromColumns: ['customer_id'], toDataset: 'customers', toColumns: ['customer_id'], crossSource: false, outcome: 'passed', engine: 'warehouse', ...over,
});
const ACROSS = checked({ fromDataset: 'accounts', toDataset: 'customers', crossSource: true, engine: 'duckdb', sampledKeys: 5000, matchRate: 0.987 });
const REFUSED = checked({ fromDataset: 'accounts', fromColumns: ['owner_id'], toDataset: 'orders', toColumns: ['order_id'], crossSource: true, engine: 'duckdb', outcome: 'failed', reasonCode: 'low_containment', sampledKeys: 5000, matchRate: 0.004 });
const DENSE = checked({ fromDataset: 'accounts', fromColumns: ['id'], toDataset: 'orders', toColumns: ['id'], crossSource: true, engine: 'duckdb', outcome: 'inconclusive', reasonCode: 'dense_integer_keys' });
const INSIDE = ['a', 'b', 'c', 'd', 'e'].map((d) => checked({ fromDataset: d }));

function live(progress: RunProgressState, over: Partial<RunWithReport> & { createdByUserId?: string } = {}): RunWithReport {
  return run({
    status: 'executing', report: null, completedAt: null, selection: SELECTION, name: 'Customer 360',
    contextParts: [{ kind: 'text', title: '', text: 'x'.repeat(4000) }, { kind: 'file', title: 'glossary.md', text: 'y'.repeat(4000) }],
    progress, ...{ createdByUserId: 'u-maria' }, ...over,
  } as Partial<RunWithReport>);
}
const show = (r: RunWithReport) => render(<RunProgressView run={r} nameOf={nameOf} onEnded={vi.fn()} />, { wrapperOptions: { user: maria } });
const CROSS_STEP: RunProgressState = { currentStep: 'cross_source_relationships', currentStepLabel: 'Relationships Across Connections', percentComplete: 89, totalTables: 3, completedTables: 3, relationships: [...INSIDE, ACROSS, REFUSED] };

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
  vi.useRealTimers();
});

const phase = (label: string) => within(screen.getByRole('list', { name: 'Phases of the run' })).getByText(label).closest('li')!;

describe('a run over several connections', () => {
  it('sums up the run: tables per connection, context size and files, who started it', () => {
    show(live(CROSS_STEP));
    const card = screen.getByRole('region', { name: 'Customer 360' });
    expect(card).toHaveTextContent('Tables3 tables in 2 connections');
    expect(card).toHaveTextContent('Contextabout 2,000 tokens, 1 file');
    expect(card).toHaveTextContent('Started byMaría López');
    expect(within(card).getByText('Elapsed')).toBeInTheDocument();
    const rows = within(within(card).getByRole('list', { name: 'Tables by connection' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['Sales warehouse2 tables', 'CRM lake1 table']);
  });

  it('never shows the text of the context, nor a name it does not know', () => {
    show(live(CROSS_STEP, { createdByUserId: 'someone-else' }));
    expect(document.body.textContent).not.toMatch(/xxxx|yyyy/);
    expect(screen.queryByText('Started by')).not.toBeInTheDocument();
  });

  it('keeps the two relationship phases apart, each with its counts and its state in words', () => {
    show(live(CROSS_STEP));
    expect(phase('Relationships inside each connection')).toHaveTextContent('5 checked: 5 provedDone');
    expect(phase('Relationships across connections')).toHaveTextContent('Comparing keys between Sales warehouse and CRM lake · 2 checked: 1 proved, 1 not addedIn progress');
    expect(phase('Propose and check metrics')).toHaveTextContent('Waiting');
  });

  it('lists the relationships after a reload, across first, with proof and reason', async () => {
    restore = mockViewportWidth(1400);
    show(live(CROSS_STEP));
    expect(screen.getByText('5 inside a connection · 1 across · 1 not added')).toBeInTheDocument();
    const list = screen.getByRole('table', { name: 'Relationships found so far' });
    expect(within(list).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['From', 'To', 'Kind', 'Proof']);
    const rows = within(list).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent('accounts.customer_idcustomers.customer_idAcross connectionsProved in DuckDB: 98.7% of 5,000 sampled keys match');
    expect(rows[1]).toHaveTextContent('Not added: only 0.4% of 5,000 sampled keys match');
    expect(rows[2]).toHaveTextContent('Same connectionProved in the data source');
    await userEvent.click(screen.getByRole('button', { name: 'Show 2 more inside a connection' }));
    expect(within(list).getAllByRole('row')).toHaveLength(8);
  });

  it('lets a long name wrap after its dot, not inside a word', () => {
    show(live(CROSS_STEP));
    const end = screen.getByText('accounts.owner_id');
    expect(end.querySelectorAll('wbr')).toHaveLength(1);
    expect(end.querySelector('wbr')!.previousSibling).toHaveTextContent('accounts.');
  });

  it('explains how they are found', () => {
    show(live({}));
    expect(screen.getByText('None yet. They appear here as each one is checked.')).toBeInTheDocument();
    const how = screen.getByRole('region', { name: 'How relationships across connections are found' });
    expect(within(how).getAllByRole('listitem').map((li) => li.querySelector('h3')!.textContent)).toEqual(['1. Candidates', '2. Sample', '3. Prove']);
  });

  it('shows cards and a full-width Cancel run on a phone', () => {
    restore = mockViewportWidth(390);
    show(live(CROSS_STEP));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('accounts.customer_id → customers.customer_id')).toBeInTheDocument();
    for (const name of ['Cancel run', 'Show 2 more inside a connection']) expect(screen.getByRole('button', { name })).toHaveStyle({ minHeight: '44px' });
  });

  it('keeps what it showed when the next progress leaves it out', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    server.use(http.get('*/api/semantic-models/runs/run-1', () => HttpResponse.json({ data: live({ currentStep: 'propose_metrics', currentStepLabel: 'Proposing Metrics' }) })));
    show(live(CROSS_STEP));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_POLL_MS + 50);
    });
    expect(await screen.findByText('Proposing Metrics')).toBeInTheDocument();
    expect(screen.getByText('89%')).toBeInTheDocument();
    expect(phase('Relationships across connections')).toHaveTextContent('2 checked: 1 proved, 1 not addedDone');
  });
});

describe('a run over one connection', () => {
  it('shows no part about connections', () => {
    show(live({ currentStep: 'prove_relationships', currentStepLabel: 'Proving' }, { selection: SELECTION.slice(0, 2) }));
    expect(phase('Find and prove relationships')).toHaveTextContent('In progress');
    expect(document.body.textContent).not.toMatch(/across|DuckDB|found so far|inside/i);
  });
});

describe('profiling the tables (#755)', () => {
  const PROFILING: RunProgressState = { currentStep: 'profile_tables', currentStepLabel: 'Profiling Tables', profiledTables: 23, completedTables: 0, totalTables: 66, failedTables: [], percentComplete: 7 };
  const profileDetail = (p: RunProgressState, outcome: 'running' | 'completed' | 'stopped' = 'running') => runPhases(p, { sources: 1, tables: 66, outcome })[0].detail;

  it('counts the tables from the polled progress, then says how many there were', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let polled: RunProgressState = { ...PROFILING, profiledTables: 24, failedTables: ['public.a', 'public.b'] };
    server.use(http.get('*/api/semantic-models/runs/run-1', () => HttpResponse.json({ data: live(polled) })));
    show(live(PROFILING));
    expect(phase('Profile the tables')).toHaveTextContent('23 of 66In progress');
    expect(phase('Describe tables and fields')).toHaveTextContent('Waiting');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_POLL_MS + 50);
    });
    expect(await screen.findByText('24 of 66, 2 failed')).toBeInTheDocument();
    polled = { currentStep: 'describe_datasets', currentStepLabel: 'Describing Datasets', completedTables: 1, totalTables: 66, percentComplete: 21 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_POLL_MS + 50);
    });
    expect(await screen.findByText('66 tables')).toBeInTheDocument();
    expect(phase('Profile the tables')).toHaveTextContent('66 tablesDone');
  });

  it('counts from the start of the step, and keeps the count of a run that stopped in it', () => {
    expect(profileDetail({ ...PROFILING, profiledTables: 0 })).toBe('0 of 66');
    expect(profileDetail({ ...PROFILING, failedTables: ['public.a'] }, 'stopped')).toBe('23 of 66, 1 failed');
    expect(profileDetail(PROFILING, 'completed')).toBe('66 tables');
  });

  it('says only how many tables there are when the run does not count them', () => {
    const { profiledTables: _, ...older } = PROFILING;
    expect(profileDetail(older)).toBe('66 tables');
    expect(mergeProgress(older, older)).not.toHaveProperty('profiledTables');
  });

  it('follows the stream: a failed table is counted once, and the count never goes back', () => {
    const profiled = (profiledTables: number, percentComplete: number) => ({ type: 'table_profiled', tableName: 'public.a', profiledTables, totalTables: 66, percentComplete });
    const events = [{ type: 'step_start', step: 'profile_tables', label: 'Profiling Tables' }, { type: 'table_error', tableName: 'public.a' }, profiled(2, 1), profiled(1, 0)];
    const p = events.reduce<RunProgressState>(applyRunEvent, {});
    expect(p).toEqual({ currentStep: 'profile_tables', currentStepLabel: 'Profiling Tables', profiledTables: 2, totalTables: 66, percentComplete: 1, failedTables: ['public.a'] });
    expect(profileDetail(p)).toBe('2 of 66, 1 failed');
    expect(mergeProgress(p, { profiledTables: 1 }).profiledTables).toBe(2);
    expect(mergeProgress(p, { currentStep: 'describe_datasets' }).profiledTables).toBe(2);
  });
});

describe('progress', () => {
  it('collects the events of the stream; a null relationship was not checked', () => {
    const events = [
      { type: 'run_start' },
      { type: 'step_start', step: 'describe_datasets', label: 'Describing Datasets' },
      { type: 'progress', currentTable: 1, totalTables: 3, percentComplete: 30 },
      { type: 'table_complete', totalTables: 3 },
      { type: 'table_error', tableName: 'orders' },
      { type: 'token_update', tokensUsed: { prompt: 1, completion: 2, total: 3 } },
      { type: 'relationship_checked', relationship: ACROSS },
      { type: 'relationship_checked', relationship: null },
    ];
    expect(events.reduce<RunProgressState>(applyRunEvent, {})).toEqual({
      currentStep: 'describe_datasets', currentStepLabel: 'Describing Datasets', totalTables: 3, percentComplete: 30, completedTables: 1,
      failedTables: ['orders'], tokensUsed: { prompt: 1, completion: 2, total: 3 }, relationships: [ACROSS],
    });
  });

  it('never goes back a step or a percent', () => {
    const p = mergeProgress({ currentStep: 'propose_metrics', currentStepLabel: 'M', percentComplete: 89 }, { currentStep: 'suggest_domains', currentStepLabel: 'D', percentComplete: 88 });
    expect(p).toMatchObject({ currentStep: 'propose_metrics', currentStepLabel: 'M', percentComplete: 89 });
  });

  it('knows from a checked relationship that its phase started, before the step says so', () => {
    const states = (p: RunProgressState, outcome: 'running' | 'completed' | 'stopped' = 'running') => runPhases(p, { sources: 2, tables: 3, outcome }).map((x) => x.state);
    expect(states({ currentStep: 'generate_relationships', relationships: [ACROSS] }).slice(2, 5)).toEqual(['done', 'active', 'waiting']);
    expect(states({ currentStep: 'propose_metrics' }, 'stopped')).toEqual(['done', 'done', 'done', 'done', 'done', 'stopped', 'waiting']);
    expect(new Set(states({}))).toEqual(new Set(['waiting']));
    expect(new Set(states({}, 'completed'))).toEqual(new Set(['done']));
  });

  it('words a proof that says nothing', () => {
    expect(foundSentence(DENSE)).toBe('Not proven: both sides use serial numbers, so a match says little; name the link in the generation context, or decide yourself');
    expect(foundSentence(checked({ outcome: 'failed', reasonCode: 'join_empty' }))).toBe('Not added: join returned no rows');
  });

  it('sizes a context', () => {
    expect(contextText([])).toBe('None');
    expect(contextText([{ kind: 'text', text: 'x'.repeat(327_736) }])).toBe('about 81,900 tokens');
  });
});

describe('connections of a run', () => {
  it('names them, with the database where two sources share a connection or a name is not known', () => {
    const several = sourcesOfRun(run({ selection: SELECTION }));
    expect(runSourcesText(several, nameOf)).toBe('Sales warehouse, CRM lake');
    expect(runSourcesText(several, () => null)).toBe('sales, crm');
    const oneConnection = sourcesOfRun(run({ selection: [table('wh', 'sales', 'a'), table('wh', 'hr', 'b')] }));
    expect(runSourcesText(oneConnection, nameOf)).toBe('Sales warehouse · sales, Sales warehouse · hr');
    expect(tablesText(oneConnection)).toBe('2 tables in 2 databases');
  });

  it('reads a run from before the selection', () => {
    const old = sourcesOfRun(run({ selection: null, connectionId: 'wh' }));
    expect(old).toEqual([{ connectionId: 'wh', database: 'retail', tables: 13 }]);
    expect(runSourcesText(old, nameOf)).toBe('Sales warehouse · retail');
    expect(runSourcesText(old, () => null)).toBe('retail');
  });

  it('takes the names, the databases and the context size from the run, not from a lookup', () => {
    const named = [
      { key: null, connectionId: 'wh', connectionName: 'Ventas', dbType: 'postgresql' as const, databaseName: 'sales' },
      { key: null, connectionId: 'crm', connectionName: null, dbType: null, databaseName: 'crm' },
    ];
    render(<RunProgressView run={live({}, { sources: named, contextParts: null, instructions: null, contextSummary: { parts: 3, files: 2, characters: 327_736 } })} onEnded={vi.fn()} />, { wrapperOptions: { user: maria } });
    const card = screen.getByRole('region', { name: 'Customer 360' });
    // A connection that no longer exists has no name: its database stands for it
    expect(within(within(card).getByRole('list', { name: 'Tables by connection' })).getAllByRole('listitem').map((r) => r.textContent)).toEqual(['Ventas2 tables', 'crm1 table']);
    expect(card).toHaveTextContent('Contextabout 81,900 tokens, 2 files');
  });

  it('gives no count per connection when the run does not say it', () => {
    const several = sourcesOfRun(run({ selection: null, sources: [
      { key: 'a', connectionId: 'wh', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'sales' },
      { key: 'b', connectionId: 'crm', connectionName: 'Operaciones', dbType: 'snowflake', databaseName: 'crm' },
    ] }));
    expect(several.map((s) => s.tables)).toEqual([null, null]);
    expect(runSourcesText(several, () => null)).toBe('Ventas, Operaciones');
    expect(tablesText(several, 13)).toBe('13 tables in 2 connections');
  });

  it('sizes a context whose files are not known', () => {
    expect(contextText({ files: null, characters: 4000 })).toBe('about 1,000 tokens');
  });
});
