/** #646: relationships between connections in the review tab, their proof in words, and the check in the editor. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import type { SemanticModelSource } from '../../../../types';
import { acrossConnectionsOf } from '../acrossConnections';
import type { ModelElement } from '../../../../services/semanticModelElements';
import { RelationshipCheckView } from '../../authoring/RelationshipCheckView';
import { RelationshipsReviewTab } from '../RelationshipsReviewTab';
import { shareText } from '../crossSourceProof';
import { proofSentence, proofSteps, relationshipVerdict } from '../relationshipEvidence';

const ext = (values: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: values }) }];
const dataset = (name: string, key?: string) => ({ name, source: `db.public.${name}`, fields: [], ...(key ? { custom_extensions: ext({ source_key: key }) } : {}) });
const doc = (datasets: unknown[], relationships: unknown[] = []) => ({ version: '0.1.1', semantic_model: [{ name: 'm', datasets, relationships }] });
const SEVERAL = doc([dataset('orders', 'src_a'), dataset('customers', 'src_a'), dataset('accounts', 'src_b')], [{ name: 'accounts_to_customers', from: 'accounts', to: 'customers', custom_extensions: ext({ cross_source: true }) }]);

const PROOF = {
  kind: 'cross_source', engine: 'duckdb', sampleLimit: 5000, sampledKeys: 5000, matchedKeys: 4935, matchRate: 0.987, coercions: ['text_cast', 'trim'],
  uniqueness: { status: 'unique', keyRows: 9000, keyDistinct: 9000 },
  decoys: { status: 'passed', count: 1, bestContainment: 0.02, margin: 0.967, requiredMargin: 0.2, denseLeftOut: 2 },
  denseIntegers: { status: 'not_dense' }, zeroPaddingMatchRate: 0.999,
};

function rel(over: Partial<ModelElement>): ModelElement {
  return {
    id: 'x', kind: 'relationship', key: 'x', name: 'x', dataset: null, summary: {}, origin: 'inferred', reviewStatus: 'needs_review', checkStatus: 'passed', reasonCode: null,
    evidence: {}, inModel: true, editedByUser: false, decidedByUserId: null, decidedAt: null, runId: 'run-1', updatedAt: '2026-12-20T10:00:00Z', ...over,
  };
}
const across = rel({ id: 'r-1', key: 'accounts_to_customers', name: 'accounts_to_customers', summary: { from: 'accounts', to: 'customers', fromColumns: ['customer_id'], toColumns: ['id'] }, evidence: PROOF });
const inside = rel({ id: 'r-2', key: 'orders_to_customers', name: 'orders_to_customers', summary: { from: 'orders', to: 'customers', fromColumns: ['customer_id'], toColumns: ['id'] }, evidence: { containment: { ratio: 1, fromRows: 2, fromDistinct: 2, matchedDistinct: 2 } } });
/** Rejected: not in the document any more, and added by hand, so without a proof of any kind. */
const rejected = rel({ id: 'r-3', key: 'accounts_to_orders', name: 'accounts_to_orders', checkStatus: 'not_checked', reviewStatus: 'rejected', inModel: false, summary: { from: 'accounts', to: 'orders', fromColumns: ['order_id'], toColumns: ['id'] } });

function serve(pages: ModelElement[][]) {
  const asked: URLSearchParams[] = [];
  server.use(
    http.get('*/api/semantic-models/:id/elements', ({ request }) => {
      const p = new URL(request.url).searchParams;
      asked.push(p);
      const page = Number(p.get('page') ?? 1);
      return HttpResponse.json({ data: { items: pages[page - 1] ?? [], total: pages.flat().length, page, pageSize: Number(p.get('pageSize') ?? 50), totalPages: pages.length, modelVersion: 7 } });
    }),
  );
  return asked;
}
const SOURCES: SemanticModelSource[] = [
  { key: 'src_a', connectionId: 'c-1', connectionName: 'Ventas', dbType: 'postgresql', databaseName: 'db' },
  { key: 'src_b', connectionId: 'c-2', connectionName: 'Operaciones', dbType: 'snowflake', databaseName: 'erp' },
];
const show = (document: Record<string, unknown>, sources = SOURCES) =>
  render(<RelationshipsReviewTab modelId="model-1" document={document} sources={sources} modelVersion={7} counts={null} canWrite onChanged={vi.fn()} onReload={vi.fn()} />);

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe('which relationships are across connections', () => {
  it('places a dataset without a source key by the database its source names, and guesses nothing', () => {
    const d = { ...doc([dataset('orders'), { name: 'accounts', source: 'erp.public.accounts', fields: [] }, { name: 'lost', source: 'other.public.lost', fields: [] }]) };
    const { several, isAcross } = acrossConnectionsOf(d, SOURCES);
    expect(several).toBe(true);
    expect(isAcross(rel({ summary: { from: 'accounts', to: 'orders' } }))).toBe(true);
    expect(isAcross(rel({ summary: { from: 'orders', to: 'orders' } }))).toBe(false);
    expect(isAcross(rel({ summary: { from: 'lost', to: 'orders' } }))).toBe(false);
  });
});

describe('Relationships tab', () => {
  it('marks the relationships between connections and keeps only them, over every page, rejected ones too', async () => {
    const user = userEvent.setup();
    const asked = serve([[inside, across], [rejected]]);
    show(SEVERAL);
    const row = (await screen.findByText('accounts.customer_id → customers.id')).closest('tr')!;
    expect(within(row).getByText('Across connections')).toBeInTheDocument();
    expect(within(row).getByText('4,935 of 5,000 sampled keys (98.7%) match')).toBeInTheDocument();
    expect(within(screen.getByText('orders.customer_id → customers.id').closest('tr')!).queryByText('Across connections')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Across connections' }));
    expect(await screen.findByRole('button', { name: 'Across connections · 2' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('orders.customer_id → customers.id')).not.toBeInTheDocument();
    expect(screen.getByText('accounts.order_id → orders.id')).toBeInTheDocument();
    expect(asked.slice(-2).map((p) => [p.get('page'), p.get('pageSize')])).toEqual([['1', '100'], ['2', '100']]);
  });

  it('reads every page of the across filter in the chosen order and with the names filter (#1350)', async () => {
    const user = userEvent.setup();
    const asked = serve([[inside, across], [rejected]]);
    show(SEVERAL);
    await screen.findByText('accounts.customer_id → customers.id');
    await user.click(screen.getByRole('checkbox', { name: 'No source beyond names' }));
    await user.click(screen.getByRole('button', { name: 'Across connections' }));
    await waitFor(() => expect(asked.at(-1)!.get('page')).toBe('2'));
    expect(asked.slice(-2).map((p) => [p.get('pageSize'), p.get('sort'), p.get('source')])).toEqual([
      ['100', 'review', 'names_only'],
      ['100', 'review', 'names_only'],
    ]);
    // A filtered count is not the number of relationships across connections
    expect(screen.getByRole('button', { name: 'Across connections' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('has no such filter or chip in a model of one connection', async () => {
    serve([[inside]]);
    show(doc([dataset('orders'), dataset('customers')]), SOURCES.slice(0, 1));
    await screen.findByText('orders.customer_id → customers.id');
    expect(screen.queryByText(/across connections/i)).not.toBeInTheDocument();
  });

  it('shows chip and proof on a phone, and the panel in words of the samples', async () => {
    restore = mockViewportWidth(390);
    const user = userEvent.setup();
    serve([[across]]);
    show(SEVERAL);
    const card = await screen.findByRole('button', { name: 'Open accounts to customers' });
    expect(card).toHaveTextContent('Across connections');
    expect(screen.getByRole('button', { name: 'Across connections' })).toHaveStyle({ minHeight: '44px' });
    await user.click(card);
    const panel = await screen.findByRole('presentation');
    expect(within(panel).getByText('Proof, on samples of the keys compared in DuckDB')).toBeInTheDocument();
    expect(within(panel).getByText('Across connections')).toBeInTheDocument();
    expect(within(panel).getByText('4,935 of 5,000 (98.7%)')).toBeInTheDocument();
    expect(panel).toHaveTextContent('2 other columns were left out of the comparison: serial numbers match by chance.');
    expect(panel.textContent).not.toMatch(/not run|warehouse|rows of accounts/i);
  });
});

describe('the proof in words', () => {
  it('lists the steps a comparison of samples has', () => {
    expect(proofSteps(across).map((s) => [s.id, s.outcome.kind === 'check' ? s.outcome.status : s.outcome.text])).toEqual([
      ['containment', '4,935 of 5,000 (98.7%)'],
      ['compared', 'As text, without spaces around them'],
      ['decoys', 'passed'],
      ['unique', 'passed'],
      ['dense', 'passed'],
      ['zeros', '99.9%'],
    ]);
  });

  it.each([
    ['across connections', { ...PROOF, decoys: { status: 'passed', count: 1, copiesLeftOut: 2 } }, '2 other columns were left out of the comparison: they repeat the key.'],
    ['across connections, next to serial numbers', { ...PROOF, decoys: { status: 'passed', count: 0, denseLeftOut: 1, copiesLeftOut: 1 } }, '1 other column was left out of the comparison: serial numbers match by chance. 1 other column was left out of the comparison: it repeats the key.'],
    ['inside one connection', { decoys: { status: 'passed', count: 1, copiesLeftOut: 1 } }, '1 other column was left out of the comparison: it repeats the key.'],
    ['when nothing is left to compare with', { decoys: { status: 'skipped', reason: 'no_decoy_columns', count: 0, copiesLeftOut: 1 } }, 'Skipped: the target has no other column to compare with. 1 other column was left out of the comparison: it repeats the key.'],
    ['when another column matched as well', { decoys: { status: 'failed', count: 1, bestContainment: 0.9, copiesLeftOut: 1 } }, 'An unrelated column matched 90%. 1 other column was left out of the comparison: it repeats the key.'],
  ])('says that columns that repeat the key were left out: %s', (_name, evidence, note) => {
    const step = proofSteps(rel({ ...across, evidence })).find((s) => s.id === 'decoys');
    expect(step?.outcome).toMatchObject({ note });
  });

  it('leaves out what the proof stopped before', () => {
    const stopped = rel({ ...across, checkStatus: 'inconclusive', reasonCode: 'duckdb_failed', evidence: { kind: 'cross_source', sampledKeys: null, matchedKeys: null, matchRate: null, coercions: [], uniqueness: { status: 'not_run' }, decoys: { status: 'not_run', count: 0 }, denseIntegers: { status: 'not_run' } } });
    expect(proofSteps(stopped)).toEqual([expect.objectContaining({ id: 'containment', outcome: { kind: 'check', status: 'inconclusive', note: 'The proof stopped before any keys were compared.' } })]);
  });

  it.each([
    ['sample_too_small', 'too few keys to compare'],
    ['unsupported_type', 'the key columns have types that cannot be compared'],
    ['duckdb_failed', 'the samples could not be compared'],
    ['unknown_source', 'the connection of a table is not known'],
    ['dense_integer_keys', 'both sides use serial numbers, so a match says little; name the link in the generation context, or decide yourself'],
  ])('says why %s proves nothing', (reasonCode, words) => {
    const el = rel({ ...across, checkStatus: 'inconclusive', reasonCode });
    expect(proofSentence(el)).toBe(`Not proven: ${words}`);
    expect(relationshipVerdict(el)).not.toContain('_');
    expect(relationshipVerdict(el)).toContain('neither prove nor disprove');
  });

  it('says that the context excluded a link, and how few keys match', () => {
    expect(proofSentence(rel({ ...across, checkStatus: 'failed', reasonCode: 'excluded_by_context' }))).toBe('The generation context says these keys differ');
    expect(proofSentence(rel({ ...across, checkStatus: 'failed', reasonCode: 'low_containment', evidence: { ...PROOF, matchedKeys: 20, matchRate: 0.004 } }))).toBe('Only 20 of 5,000 sampled keys (0.4%) match');
  });

  it('keeps the words of a proof inside a connection', () => {
    expect(proofSentence(rel({ ...inside, checkStatus: 'inconclusive', reasonCode: 'dense_integer_keys' }))).toBe('Not proven: both sides are small runs of numbers');
  });

  it('rounds a share without calling it whole or nothing', () => {
    expect([1, 0.99996, 0.987, 0.0004, 0].map(shareText)).toEqual(['100%', '99.9%', '98.7%', 'less than 0.1%', '0%']);
  });
});

it('words the check of the editor from the samples', () => {
  const fragment = { name: 'r', from: 'accounts', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] };
  render(<RelationshipCheckView fragment={fragment} check={{ status: 'passed', reasonCode: null, evidence: PROOF } as never} checkedAt={new Date('2026-12-21T09:00:00Z')} />);
  expect(screen.getByText('4,935 of 5,000 sampled keys (98.7%) of accounts.customer_id exist in customers, and customers.id is unique.')).toBeInTheDocument();
  expect(screen.getByText(/on samples of the keys, read-only/)).toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/warehouse|every value/i);
});
