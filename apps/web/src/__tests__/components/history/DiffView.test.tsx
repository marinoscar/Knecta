import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DiffView, type DiffViewProps } from '../../../components/history';
import type { ChangedField, HistoryElementState, HistoryKind } from '../../../services/changeHistory';
import { metricState, row } from '../../helpers/historyElements';
import { render } from '../../utils/test-utils';

type Obj = Record<string, unknown>;
const state = (fragment: Obj | null, ofRow: Obj | null = row()): HistoryElementState => ({ fragment, row: ofRow });
const show = (props: Partial<DiffViewProps> & Pick<DiffViewProps, 'kind' | 'before' | 'after'>) => render(<DiffView beforeTitle="version 47" afterTitle="version 48" {...props} />);
const pane = (name: string) => screen.getByRole('figure', { name });
/** The marked lines of a pane, as a screen reader says them. */
const changedIn = (name: string) => [...pane(name).querySelectorAll('[data-diff]:not([data-diff="same"])')].map((e) => e.textContent);
const knecta = (data: Obj) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: data }) }];

describe('DiffView', () => {
  const texts: [ChangedField, HistoryKind, Obj, Obj, string, string, string][] = [
    ['name', 'metric', { name: 'revenue' }, { name: 'net_revenue' }, 'Name', 'revenue', 'net_revenue'],
    ['expression', 'metric', { expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(a)' }] } }, { expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(b)' }] } }, 'Formula', 'SUM(a)', 'SUM(b)'],
    ['expression', 'concept', { derived_by: 'a + b' }, { derived_by: 'a - b' }, 'Formula', 'a + b', 'a - b'],
    ['description', 'dataset', { description: 'Orders.' }, { description: 'All orders.' }, 'Description', 'Orders.', 'All orders.'],
    ['synonyms', 'field', { ai_context: { synonyms: ['client'] } }, { ai_context: { synonyms: ['buyer'] } }, 'Synonyms', 'client', 'buyer'],
    ['synonyms', 'concept', { annotations: { 'knecta:synonyms': ['client'] } }, { annotations: { 'knecta:synonyms': ['buyer'] } }, 'Synonyms', 'client', 'buyer'],
    ['source', 'dataset', { source: 'sales.public.orders' }, { source: 'sales.public.all_orders' }, 'Source', 'sales.public.orders', 'sales.public.all_orders'],
    ['source', 'dataset', { source: 'SELECT 1 AS a' }, { source: 'SELECT 2 AS a' }, 'Query', 'SELECT 1 AS a', 'SELECT 2 AS a'],
    ['source', 'dataset', { source: 'db.public.t', custom_extensions: knecta({ source_key: 'sales' }) }, { source: 'db.public.t', custom_extensions: knecta({ source_key: 'support' }) }, 'Source', 'Connection: sales', 'Connection: support'],
    ['primary_key', 'dataset', { primary_key: ['id'] }, { primary_key: ['order_id'] }, 'Primary key', 'id', 'order_id'],
    ['unique_keys', 'dataset', { unique_keys: [['a', 'b']] }, { unique_keys: [['a', 'c']] }, 'Unique keys', 'a, b', 'a, c'],
    ['from_columns', 'relationship', { from: 'orders', from_columns: ['store'] }, { from: 'orders', from_columns: ['store_id'] }, 'Join columns, from', 'orders.store', 'orders.store_id'],
    ['to_columns', 'relationship', { to: 'stores', to_columns: ['code'] }, { to: 'stores', to_columns: ['id'] }, 'Join columns, to', 'stores.code', 'stores.id'],
    ['relationship_note', 'relationship', { ai_context: 'Each order has a store.' }, { ai_context: { instructions: 'An order can have no store.' } }, 'Note for AI', 'Each order has a store.', 'An order can have no store.'],
    ['dimension', 'field', { dimension: { is_time: false } }, { dimension: { is_time: true } }, 'Time settings', 'is_time: false', 'is_time: true'],
    ['content', 'mapping', { object_mappings: 'orders.id' }, { object_mappings: 'orders.order_id' }, 'Mapping', 'object_mappings: orders.id', 'object_mappings: orders.order_id'],
    ['content', 'context', { title: 'Notes', text: 'Fiscal year starts in October.' }, { title: 'Notes', text: 'Fiscal year starts in January.' }, 'Text', 'Fiscal year starts in October.', 'Fiscal year starts in January.'],
    ['content', 'domains', { domains: [{ name: 'Sales' }], assignments: [{ dataset: 'orders', domain: 'Sales' }] }, { domains: [{ name: 'Sales' }], assignments: [{ dataset: 'stores', domain: 'Sales' }] }, 'Business domains', '  - orders', '  - stores'],
    ['other', 'field', { custom_extensions: knecta({ data_type: 'integer' }) }, { custom_extensions: knecta({ data_type: 'bigint' }) }, 'Other properties', '        data_type: integer', '        data_type: bigint'],
    ['description', 'model', { semantic_model: [{ name: 'sales', description: 'Old.' }] }, { semantic_model: [{ name: 'sales', description: 'New.' }] }, 'Description', 'Old.', 'New.'],
    ['name', 'context', { title: 'Notes', text: 'x' }, { title: 'Glossary', text: 'x' }, 'Name', 'Notes', 'Glossary'],
  ];
  it.each(texts)('shows %s of a %s before and after', (field, kind, before, after, label, was, is) => {
    show({ kind, before: state(before), after: state(after), fields: [field] });
    expect(changedIn(`${label} · version 47`)).toEqual([expect.stringContaining(`Removed: ${was}`)]);
    expect(changedIn(`${label} · version 48`)).toEqual([expect.stringContaining(`Added: ${is}`)]);
    expect(pane(`${label} · version 47`)).toHaveTextContent('−');
    expect(pane(`${label} · version 48`)).toHaveTextContent('+');
    expect(screen.getAllByRole('figure')).toHaveLength(2);
  });

  it('shows synonyms and columns as lists', () => {
    show({ kind: 'metric', before: metricState('a', { ai_context: { synonyms: ['net sales'] } }), after: metricState('a', { ai_context: { synonyms: ['net sales', 'turnover'] } }), fields: ['synonyms'] });
    const items = within(pane('Synonyms · version 48')).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([' net sales', '+Added: turnover']);
  });

  it('shows the review status and the check as chips with their words, and why', () => {
    show({
      kind: 'metric',
      before: metricState('a'),
      after: { fragment: null, row: row({ reviewStatus: 'rejected', checkStatus: 'failed', reasonCode: 'plain_aggregate', inModel: false, proposal: { fragment: { name: 'net_revenue' } } }) },
      fields: ['review_status', 'check_status'],
    });
    expect(screen.queryByRole('figure')).not.toBeInTheDocument();
    const review = screen.getByRole('group', { name: 'Review status' });
    expect(review).toHaveTextContent(/Accepted.*changed to.*Rejected by checks/);
    expect(review).toHaveTextContent('It left the model.');
    expect(screen.getByRole('group', { name: 'Check' })).toHaveTextContent(/Passed.*changed to.*Failed/);
  });

  it('shows the statuses that did not change once', () => {
    show({ kind: 'metric', before: metricState('a'), after: metricState('b'), fields: ['expression'] });
    expect(screen.getByRole('group', { name: 'Review status' })).toHaveTextContent(/^Review statusAccepted$/);
    expect(screen.getByRole('group', { name: 'Check' })).toHaveTextContent(/^CheckPassed$/);
  });

  it('shows the review status of a business concept', () => {
    show({ kind: 'concept', before: state({ name: 'Customer', reviewStatus: 'draft' }, null), after: state({ name: 'Customer', reviewStatus: 'reviewed' }, null), fields: ['review_status'] });
    expect(screen.getByRole('group', { name: 'Review status' })).toHaveTextContent(/Draft.*changed to.*Reviewed/);
  });

  it('shows everything of an added element in one pane, and of a removed one', () => {
    const { unmount } = show({ kind: 'metric', before: null, after: metricState('SUM(a)'), fields: [] });
    expect(changedIn('Formula · version 48')).toEqual(['+Added: SUM(a)']);
    expect(pane('Description · version 48')).toBeInTheDocument();
    expect(screen.queryByRole('figure', { name: /version 47/ })).not.toBeInTheDocument();
    unmount();
    show({ kind: 'metric', before: metricState('SUM(a)'), after: null, fields: [] });
    expect(changedIn('Formula · version 47')).toEqual(['−Removed: SUM(a)']);
    expect(screen.queryByRole('figure', { name: /version 48/ })).not.toBeInTheDocument();
  });

  it('reads a rejected element from what was kept of it', () => {
    show({ kind: 'metric', before: { fragment: null, row: row({ reviewStatus: 'rejected', inModel: false, proposal: { fragment: { name: 'x', description: 'Kept.' } } }) }, after: state({ name: 'x', description: 'Back.' }), fields: ['description', 'review_status'] });
    expect(changedIn('Description · version 47')).toEqual(['−Removed: Kept.']);
    expect(screen.getByText('It came back into the model.')).toBeInTheDocument();
  });

  it('finds what differs when no field is named, and says when nothing does', () => {
    const { unmount } = show({ kind: 'metric', before: metricState('a'), after: metricState('b', { description: 'Other.' }) });
    expect(screen.getAllByRole('figure').map((f) => f.getAttribute('aria-label'))).toEqual(['Formula · version 47', 'Formula · version 48', 'Description · version 47', 'Description · version 48']);
    unmount();
    show({ kind: 'metric', before: metricState('a'), after: metricState('a') });
    expect(screen.getByText('This metric reads the same in both.')).toBeInTheDocument();
  });

  it('puts both sides in one pane on request', () => {
    show({ kind: 'metric', before: metricState('a'), after: metricState('b', {}, { checkStatus: 'failed' }), beforeTitle: 'now', afterTitle: 'in version 44', layout: 'single' });
    expect(changedIn('Formula')).toEqual(['−Removed: a', '+Added: b']);
    expect(screen.getByRole('group', { name: 'Check' })).toHaveTextContent(/Passed\s*now\s*Failed\s*in version 44/);
    // The same decision in both: said once
    expect(screen.getByRole('group', { name: 'Review status' })).toHaveTextContent(/^Review statusAccepted$/);
  });

  it('says when only the start of a context text is there, and when it is gone', () => {
    const text = (over: Obj) => state({ title: 'Notes', blob: 'x', text: 'Same start', textLength: 48_000, textTruncated: true, ...over }, null);
    const { unmount } = show({ kind: 'context', before: text({}), after: text({ blob: 'y' }), fields: ['content'] });
    expect(screen.getByText(/The whole text has 48,000 characters. What changed comes later in it./)).toBeInTheDocument();
    unmount();
    show({ kind: 'context', before: text({ text: null }), after: text({ textTruncated: false }), fields: ['content'] });
    expect(screen.getByText('The text of one of these versions is not stored any more.')).toBeInTheDocument();
  });

  it('folds a long query, unfolds it, and says when it was too long to match', async () => {
    const user = userEvent.setup();
    const sql = (word: string, n: number) => ['SELECT', ...Array.from({ length: n }, (_, i) => `  ${word}_${i},`), '  1 AS last'].join('\n');
    const { unmount } = show({ kind: 'dataset', before: state({ source: sql('a', 60) }), after: state({ source: `${sql('a', 60)}\nFROM orders` }), fields: ['source'] });
    expect(within(pane('Query · version 47')).getByText('59 lines without a change')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show every line' }));
    expect(pane('Query · version 47')).toHaveTextContent('a_30,');
    unmount();
    show({ kind: 'dataset', before: state({ source: sql('a', 1200) }), after: state({ source: sql('b', 1200) }), fields: ['source'] });
    expect(screen.getByText(/Too many lines changed to match them one by one/)).toBeInTheDocument();
    expect(pane('Query · version 47').querySelectorAll('[data-diff]')).toHaveLength(400);
    await user.click(screen.getByRole('button', { name: 'Show more lines (802 left)' }));
    expect(pane('Query · version 47').querySelectorAll('[data-diff]')).toHaveLength(800);
  });
});
