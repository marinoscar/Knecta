/** #646, #822: the view of a run: its card, what it covers, relationships found, and the connections of a run. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render, mockUser } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { useFixedZone } from '../../../../__tests__/utils/zone';
import type { CheckedRelationship } from '../../../../services/semanticModelRunProgress';
import type { RunWithReport } from '../../../../services/semanticModelRuns';
import { contextText } from '../RunOverview';
import { RunProgressView } from '../RunProgressView';
import { RUN_POLL_MS } from '../useFollowRun';
import { runSourcesText, sourcesOfRun, tablesText } from '../runSources';
import { liveRun, run, type ProgressAt } from './fixtures';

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
const INSIDE = ['a', 'b', 'c', 'd', 'e'].map((d) => checked({ fromDataset: d }));

const live = (at: ProgressAt = {}, over: Partial<RunWithReport> = {}): RunWithReport =>
  liveRun({ failedTables: [], ...at }, {
    selection: SELECTION,
    name: 'Customer 360',
    contextParts: [{ kind: 'text', title: '', text: 'x'.repeat(4000) }, { kind: 'file', title: 'glossary.md', text: 'y'.repeat(4000) }],
    ...over,
  });
const show = (r: RunWithReport) => render(<RunProgressView runId={r.id} run={r} nameOf={nameOf} />, { wrapperOptions: { user: maria } });
const CROSS_STEP: ProgressAt = {
  at: 'cross_source_relationships',
  across: true,
  percent: 89,
  steps: { profile_tables: { done: 3, total: 3 }, describe_datasets: { done: 3, total: 3 }, prove_relationships: { done: 5, total: 5 }, cross_source_relationships: { done: 2, total: 4 } },
  relationships: [...INSIDE, ACROSS, REFUSED],
};

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
  vi.useRealTimers();
});

const step = (label: string) => within(screen.getByRole('list', { name: 'Steps of the run' })).getByText(label).closest('li')!;

describe('a run over several connections', () => {
  it('sums up the run: tables per connection, context size and files', () => {
    show(live(CROSS_STEP));
    const card = screen.getByRole('region', { name: 'Customer 360' });
    expect(card).toHaveTextContent('Tables3 tables in 2 connections');
    expect(card).toHaveTextContent('Contextabout 2,000 tokens, 1 file');
    const rows = within(within(card).getByRole('list', { name: 'Tables by connection' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual(['Sales warehouse2 tables', 'CRM lake1 table']);
  });

  describe('with a chosen time zone', () => {
    useFixedZone();

    it('never shows the text of the context, and names nobody when the API does not', () => {
      show(live({ ...CROSS_STEP, startedBy: null }));
      expect(document.body.textContent).not.toMatch(/xxxx|yyyy/);
      // 09:14 UTC on Dec 21 in the zone, not today, so the day is written too
      const time = screen.getByText('Dec 21, 2026, 03:14');
      expect(time).toHaveAttribute('datetime', '2026-12-21T09:14:00.000Z');
      expect(time.closest('p')).toHaveTextContent(/^Started at Dec 21, 2026, 03:14/);
    });
  });

  it('keeps the two relationship steps apart, each with its count in words', () => {
    show(live(CROSS_STEP));
    expect(step('Relationships inside each connection')).toHaveTextContent('Done · 5 checked');
    expect(step('Relationships across connections')).toHaveTextContent('2 of 4');
    expect(step('Propose and check metrics')).toHaveTextContent('Waiting');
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
    show(live({ across: true }));
    expect(screen.getByText('None yet. They appear here as each one is checked.')).toBeInTheDocument();
    const how = screen.getByRole('region', { name: 'How relationships across connections are found' });
    expect(within(how).getAllByRole('listitem').map((li) => li.querySelector('h3')!.textContent)).toEqual(['1. Candidates', '2. Sample', '3. Prove']);
  });

  it('shows cards and a full-width Stop on a phone', () => {
    restore = mockViewportWidth(390);
    show(live(CROSS_STEP));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('accounts.customer_id → customers.customer_id')).toBeInTheDocument();
    for (const name of ['Stop the run', 'Show 2 more inside a connection']) expect(screen.getByRole('button', { name })).toHaveStyle({ minHeight: '44px' });
  });
});

describe('a run over one connection', () => {
  it('shows no part about connections', () => {
    show(live({ at: 'prove_relationships' }, { selection: SELECTION.slice(0, 2) }));
    expect(step('Find and prove relationships')).toHaveTextContent('Working');
    expect(document.body.textContent).not.toMatch(/across|DuckDB|found so far|inside/i);
  });
});

describe('profiling the tables (#755)', () => {
  it('counts the tables from the polled progress, then says how many there were', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const profiling = (done: number, failedTables: string[] = []): ProgressAt => ({ at: 'profile_tables', steps: { profile_tables: { done, total: 66 } }, failedTables });
    let polled = profiling(24, ['public.a', 'public.b']);
    server.use(http.get('*/api/semantic-models/runs/run-1', () => HttpResponse.json({ data: live(polled) })));
    show(live(profiling(23)));
    expect(step('Profile the tables')).toHaveTextContent('23 of 66');
    expect(step('Describe tables and fields')).toHaveTextContent('Waiting');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_POLL_MS + 50);
    });
    expect(await screen.findByText('24 of 66, 2 failed')).toBeInTheDocument();
    expect(screen.getByText('2 tables failed so far: public.a, public.b')).toBeInTheDocument();
    polled = { steps: { profile_tables: { done: 66, total: 66 }, describe_datasets: { done: 1, total: 66 } } };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_POLL_MS + 50);
    });
    expect(await screen.findByText('Done · 66 tables')).toBeInTheDocument();
  });
});

describe('the context of a run', () => {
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
    render(<RunProgressView runId="run-1" run={live({}, { sources: named, contextParts: null, instructions: null, contextSummary: { parts: 3, files: 2, characters: 327_736 } })} />, { wrapperOptions: { user: maria } });
    const card = screen.getByRole('region', { name: 'Customer 360' });
    // A connection that was deleted or is not open to the person has no name: its database stands for it
    expect(within(within(card).getByRole('list', { name: 'Tables by connection' })).getAllByRole('listitem').map((r) => r.textContent)).toEqual(['Ventas2 tables', 'crm1 table']);
    expect(card).toHaveTextContent('Contextabout 81,900 tokens, 2 files');
  });

  it('never says that a connection without a name was deleted: the person may have no access to it (#1383)', () => {
    const unnamed = sourcesOfRun(run({ selection: null, sources: [{ key: null, connectionId: 'wh', connectionName: null, dbType: null, databaseName: null }] }));
    expect(runSourcesText(unnamed, () => null)).toBe('Connection not known');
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
