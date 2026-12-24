/** "Add dataset" (#623): from a table or by hand, its relationships, and the one request that saves them. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// CodeMirror measures text, which jsdom cannot: an editable textarea stands in.
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { render } from '../../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../../__tests__/utils/viewport';
import { AddDatasetFlow, type AddDatasetFlowProps } from '../AddDatasetFlow';
import {
  MODEL,
  PASSED,
  SOURCE,
  VERSION,
  button,
  checked,
  dataset,
  fail,
  field,
  gone,
  input,
  makeDocument,
  ok,
  pick,
  relationship,
  row,
  serve,
  type,
  type Call,
  type Route,
} from './datasetKit';

const setup = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });

function open(props: Partial<AddDatasetFlowProps> = {}) {
  const spies = { onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() };
  render(<AddDatasetFlow modelId={MODEL} modelVersion={VERSION} document={makeDocument()} modelName="Retail" source={SOURCE} {...spies} {...props} />);
  return spies;
}

const keyFragment = (name: string, column = 'order_id') => relationship(name, 'returns', column, 'orders', 'id');

/** `public.returns` as the catalog answers it. */
const fromTable = (relationships = [keyFragment('returns_to_orders')], warnings: object[] = []): Route => () =>
  ok({
    fragment: { ...dataset('returns', ['id', 'order_id', 'sku']), primary_key: ['id'], description: 'Returned goods.' },
    warnings,
    relationships: relationships.map((fragment) => ({ fragment, source: 'foreign_key' })),
  });

/** What `POST elements` answers: every element waiting for review. */
const created: Route = (call: Call) => {
  const name = call.body.fragment.name as string;
  return ok({
    modelVersion: VERSION + 1,
    element: row('dataset', name),
    fields: call.body.fragment.fields.map((f: { name: string }) => row('field', `${name}.${f.name}`)),
    ...(call.body.relationships ? { relationships: call.body.relationships.map((r: { name: string }) => row('relationship', r.name)) } : {}),
  });
};

const relationshipsList = () => screen.getByRole('list', { name: 'Relationships of the dataset' });
const waitForEditor = () => screen.findByRole('button', { name: 'Draft descriptions with AI' });

let restoreViewport: (() => void) | null = null;
afterEach(() => {
  restoreViewport?.();
  restoreViewport = null;
});

describe('choosing how to start', () => {
  it('offers a table or by hand, and only by hand when the connection is gone', async () => {
    serve();
    open({ source: null });
    expect(screen.getByRole('radio', { name: /From a table/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /By hand/ })).toBeChecked();
    // The table and, since #672, the query both need the connection
    expect(screen.getByRole('radio', { name: /From a query/ })).toBeDisabled();
    expect(screen.getAllByText(/connection of this model was deleted/)).toHaveLength(2);
  });
});

describe('table picker', () => {
  const tables: Route = ({ query }) => {
    const schema = query.get('schema') ?? 'public';
    const page = Number(query.get('page'));
    const q = query.get('q');
    const all =
      schema === 'empty' || q === 'zzz'
        ? []
        : q
          ? [{ schema, table: q, type: 'VIEW', rowCountEstimate: null }]
          : [{ schema, table: page === 1 ? 'returns' : 'refunds', type: 'BASE TABLE', rowCountEstimate: 1200 }];
    return ok({ schemas: [{ name: 'public', inModel: true }, { name: 'empty', inModel: false }], schema, items: all, total: schema === 'empty' || q === 'zzz' ? 0 : q ? 1 : 51 });
  };

  it('pages, searches and changes schema on the server, and says when nothing is left', async () => {
    const api = serve({ 'GET tables/available': tables });
    const user = setup();
    open();
    await user.click(button('Continue'));
    expect(await screen.findByRole('radio', { name: /returns/ })).toBeInTheDocument();
    expect(screen.getByText('1,200')).toBeInTheDocument();
    expect(screen.getByText(/1–1 of 51/)).toBeInTheDocument();
    expect(button('Use this table')).toBeDisabled();
    expect(Object.fromEntries(api.to('GET tables/available')[0].query)).toEqual({ pageSize: '50', page: '1' });

    await user.click(button('Next tables'));
    expect(await screen.findByRole('radio', { name: /refunds/ })).toBeInTheDocument();
    expect(api.to('GET tables/available').at(-1)!.query.get('page')).toBe('2');
    expect(button('Next tables')).toBeDisabled();

    // A search starts again at the first page
    type(/Search tables/, 'open_returns');
    expect(await screen.findByRole('radio', { name: /open_returns/ })).toBeInTheDocument();
    expect(api.to('GET tables/available').at(-1)!.query.get('q')).toBe('open_returns');
    expect(api.to('GET tables/available').at(-1)!.query.get('page')).toBe('1');
    expect(screen.getByText('View')).toBeInTheDocument();
    expect(screen.getByText('Not known')).toBeInTheDocument();

    type(/Search tables/, 'zzz');
    expect(await screen.findByText(/No table that is not in the model has this name/)).toBeInTheDocument();
    type(/Search tables/, '');
    await screen.findByRole('radio', { name: /returns/ });
    await pick(user, /Schema/, 'empty');
    expect(await screen.findByText('Every table of this schema is already in the model.')).toBeInTheDocument();
    expect(api.to('GET tables/available').at(-1)!.query.get('schema')).toBe('empty');
    expect(api.writes()).toEqual([]);
  }, 20000);

  it('shows an unreadable catalog (503) and reads it again on request', async () => {
    let down = true;
    serve({ 'GET tables/available': (c) => (down ? fail(503, 'CATALOG_UNAVAILABLE') : tables(c)) });
    const user = setup();
    open();
    await user.click(button('Continue'));
    expect(await screen.findByText(/tables could not be read from the data source/)).toBeInTheDocument();
    expect(screen.queryByText(/already in the model\.$/)).not.toBeInTheDocument();
    down = false;
    await user.click(button(/retry|try again/i));
    expect(await screen.findByRole('radio', { name: /returns/ })).toBeInTheDocument();
  });

  it('keeps the picker and says why when the chosen table cannot be used', async () => {
    const api = serve({ 'GET tables/available': tables, 'POST elements/from-table': () => fail(409, 'TABLE_IN_MODEL') });
    const user = setup();
    open();
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('radio', { name: /returns/ }));
    await user.click(button('Use this table'));
    expect(await screen.findByText('This table is already a dataset of the model.')).toBeInTheDocument();
    expect(api.to('POST elements/from-table')[0].body).toEqual({ table: 'public.returns' });
  });
});

describe('a dataset from a table', () => {
  it('saves in one request without any model call, and waits for review', async () => {
    const api = serve({
      'GET tables/available': () => ok({ schemas: [{ name: 'public', inModel: true }], schema: 'public', items: [{ schema: 'public', table: 'returns', type: 'BASE TABLE', rowCountEstimate: 5 }], total: 1 }),
      'POST elements/from-table': fromTable(undefined, [{ code: 'no_comment', message: 'The table has no comment.' }]),
      'POST elements': created,
    });
    const user = setup();
    const { onSaved } = open();
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('radio', { name: /returns/ }));
    await user.click(button('Use this table'));
    await waitForEditor();
    expect(screen.getByText(/filled from the database catalog, no AI call/)).toBeInTheDocument();
    expect(screen.getByText('The table has no comment.')).toBeInTheDocument();
    expect(input(/^Source/)).toHaveValue('retail.public.returns');
    expect(screen.getByText('Needs review')).toBeInTheDocument();
    expect(screen.getByText(/one per column/)).toBeInTheDocument();
    const rels = relationshipsList();
    expect(within(rels).getByText('Database key')).toBeInTheDocument();
    expect(within(rels).getByRole('checkbox', { name: 'Save returns to orders with the dataset' })).toBeChecked();
    expect(api.writes()).toEqual([]);

    await user.click(button('Save dataset and 1 relationship'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.writes()).toEqual(['POST elements', expect.stringMatching(/^POST elements\/id-returns_to_orders\/recheck$/)]);
    const post = api.to('POST elements')[0];
    expect(post.ifMatch).toBe('"7"');
    expect(post.body).toMatchObject({ kind: 'dataset', fragment: { name: 'returns' }, relationships: [keyFragment('returns_to_orders')] });
    expect(api.to('POST elements/draft')).toEqual([]);
    expect(onSaved.mock.calls[0][0]).toMatchObject({ accepted: false, element: { reviewStatus: 'needs_review' } });
  }, 20000);

  it('saves the database key and a ticked AI candidate in one request; an unticked one is left out', async () => {
    const api = serve({
      'POST elements/from-table': fromTable(),
      'POST elements/draft': () =>
        ok({
          drafts: [
            { fragment: relationship('returns_to_items', 'returns', 'sku', 'items', 'sku'), reason: 'Both hold a product code.' },
            { fragment: relationship('returns_to_items_2', 'returns', 'order_id', 'items', 'order_id'), reason: 'Both name the order.' },
          ],
          dropped: [{ what: 'x', reason: 'unknown_column' }],
          contextUsed: 'none',
          traceId: null,
        }),
      'POST elements': created,
    });
    const user = setup();
    const { onSaved } = open({ table: 'public.returns' });
    await waitForEditor();
    await user.click(button('Discover with AI'));
    expect(await screen.findByText(/The AI found 2 candidates.*1 proposal was left out/)).toBeInTheDocument();
    const ask = api.to('POST elements/draft')[0].body;
    expect(ask).toMatchObject({ kind: 'relationship', dataset: 'returns', datasetFragment: { name: 'returns' }, exclude: [keyFragment('returns_to_orders')] });
    expect(screen.getByText('Both hold a product code.')).toBeInTheDocument();
    const candidate = screen.getAllByRole('checkbox', { name: 'Save returns to items with the dataset' });
    expect(candidate.map((c) => (c as HTMLInputElement).checked)).toEqual([false, false]);
    expect(button('Save dataset and 1 relationship')).toBeEnabled();
    await user.click(candidate[0]);
    expect(api.writes()).toEqual([]);

    await user.click(button('Save dataset and 2 relationships'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.to('POST elements')).toHaveLength(1);
    expect(api.to('POST elements')[0].body.relationships.map((r: { name: string }) => r.name)).toEqual(['returns_to_orders', 'returns_to_items']);
  }, 20000);

  it('accepts the dataset, its fields and only the relationships whose check passed, with the ids of the POST', async () => {
    const api = serve({
      'POST elements/from-table': fromTable([keyFragment('r_good'), keyFragment('r_bad', 'sku')]),
      'POST elements': created,
      'POST elements/id-r_good/recheck': () => ok({ modelVersion: 9, element: row('relationship', 'r_good', { checkStatus: 'passed' }) }),
      'POST elements/id-r_bad/recheck': () => ok({ modelVersion: 10, element: row('relationship', 'r_bad', { checkStatus: 'failed' }) }),
      'POST elements/bulk': () => ok({ modelVersion: 11 }),
    });
    const user = setup();
    const { onSaved } = open({ table: 'public.returns' });
    await waitForEditor();
    expect(button('Save and accept')).toBeDisabled();
    await user.click(button('Check'));
    await waitFor(() => expect(button('Save and accept')).toBeEnabled());
    // The dataset first, then each ticked relationship against the unsaved dataset
    expect(api.to('POST elements/check').map((c) => [c.body.kind, c.body.datasetFragment?.name])).toEqual([
      ['dataset', undefined],
      ['relationship', 'returns'],
      ['relationship', 'returns'],
    ]);
    expect(api.writes()).toEqual([]);
    await user.click(button('Save and accept'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.writes()).toEqual(['POST elements', 'POST elements/id-r_good/recheck', 'POST elements/id-r_bad/recheck', 'POST elements/bulk']);
    const bulk = api.to('POST elements/bulk')[0];
    expect(bulk.body).toEqual({ action: 'accept', ids: ['id-returns', 'id-returns.id', 'id-returns.order_id', 'id-returns.sku', 'id-r_good'] });
    expect(bulk.ifMatch).toBe('"10"');
    expect(onSaved.mock.calls[0][0].message).toContain('1 relationship was not accepted');
  }, 20000);

  it.each([
    ['failed', 'low_containment', { containment: { ratio: 0.31 } }, /Only 31% of values found/, /The failed one can be saved, not accepted/],
    ['inconclusive', 'timeout', {}, /Not proven: the warehouse did not answer in time/, /What could not be checked can be saved/],
  ] as const)('a relationship whose check %s can be saved but blocks "Save and accept"', async (status, reason, evidence, note, hint) => {
    const api = serve({
      'POST elements/from-table': fromTable(),
      'POST elements/check': (c) => ok(c.body.kind === 'relationship' ? checked(status, reason, evidence) : PASSED),
      'POST elements': created,
    });
    const user = setup();
    const { onSaved } = open({ table: 'public.returns' });
    await waitForEditor();
    await user.click(button('Check'));
    expect(await screen.findByText(note)).toBeInTheDocument();
    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(button('Save and accept')).toBeDisabled();
    await user.click(button('Save dataset and 1 relationship'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.to('POST elements')[0].body.relationships).toHaveLength(1);
    expect(api.to('POST elements/bulk')).toEqual([]);
  }, 20000);

  it('shows a relationship check that could not be sent (429) as not checked, never as passed', async () => {
    serve({ 'POST elements/from-table': fromTable(), 'POST elements/check': (c) => (c.body.kind === 'relationship' ? fail(429, 'RATE_LIMITED') : ok(PASSED)) });
    const user = setup();
    open({ table: 'public.returns' });
    await waitForEditor();
    await user.click(button('Check'));
    expect(await screen.findByText(/Too many checks/)).toBeInTheDocument();
    expect(button('Save and accept')).toBeDisabled();
  });

  it('says to load the latest version after a stale 409, not what a failed check allows', async () => {
    serve({
      'POST elements/from-table': fromTable(),
      'POST elements/check': (c) => ok(c.body.kind === 'relationship' ? checked('failed', 'low_containment', { containment: { ratio: 0.31 } }) : PASSED),
      'POST elements': () => fail(409, 'MODEL_VERSION_STALE'),
    });
    const user = setup();
    open({ table: 'public.returns' });
    await waitForEditor();
    await user.click(button('Check'));
    expect(await screen.findByText(/The failed one can be saved, not accepted/)).toBeInTheDocument();
    await user.click(button('Save dataset and 1 relationship'));
    expect(await screen.findByText('Load the latest version to save.')).toBeInTheDocument();
    expect(screen.queryByText(/The failed one can be saved/)).not.toBeInTheDocument();
  }, 20000);

  it('ticks the first 20 of more database keys, and saves at most 20', async () => {
    serve({ 'POST elements/from-table': fromTable(Array.from({ length: 22 }, (_, i) => keyFragment(`r${i}`))) });
    open({ table: 'public.returns' });
    await waitForEditor();
    const boxes = within(relationshipsList()).getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(22);
    expect(boxes.filter((b) => b.checked)).toHaveLength(20);
    expect(screen.getByText(/The database declares 22 keys/)).toBeInTheDocument();
    expect(button('Save dataset and 20 relationships')).toBeEnabled();
    fireEvent.click(boxes[20]);
    fireEvent.click(boxes[21]);
    expect(screen.getByText(/relationships are ticked/)).toHaveTextContent('Untick 2 of them to save.');
    fireEvent.click(boxes[21]);
    expect(screen.getByText(/21 relationships are ticked and one save takes at most 20/)).toBeInTheDocument();
    expect(button('Save dataset and 21 relationships')).toBeDisabled();
    expect(screen.getByText(/One save takes at most 20 relationships/)).toBeInTheDocument();
  }, 30000);

  it('says in words how many to untick', async () => {
    serve({ 'POST elements/from-table': fromTable(Array.from({ length: 21 }, (_, i) => keyFragment(`r${i}`))) });
    open({ table: 'public.returns' });
    await waitForEditor();
    fireEvent.click(within(relationshipsList()).getAllByRole('checkbox')[20]);
    expect(screen.getByText(/relationships are ticked/)).toHaveTextContent('Untick one of them to save.');
  }, 20000);

  it('keeps the join and the column when a draft field is renamed, and saves both under the new name', async () => {
    const api = serve({ 'POST elements/from-table': fromTable(), 'POST elements': created });
    const user = setup();
    const { onSaved } = open({ table: 'public.returns' });
    await waitForEditor();
    await user.click(button('Edit order_id'));
    type(/^Name/, 'order_ref');
    await user.click(button('Apply'));
    await gone('Apply');
    await user.click(button('Save dataset and 1 relationship'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const body = api.to('POST elements')[0].body;
    expect(body.fragment.fields[1]).toMatchObject(field('order_ref', 'order_id'));
    expect(body.relationships[0].from_columns).toEqual(['order_ref']);
  }, 20000);

  it('adds only the columns no field reads yet, from the catalog', async () => {
    const column = (name: string, dataType: string) => ({ name, dataType, nativeType: dataType, isNullable: true, isPrimaryKey: false });
    const api = serve({
      'POST elements/from-table': fromTable([]),
      'GET connections/c1/databases/retail/schemas/public/tables/returns/columns': () => ok([column('id', 'integer'), column('returned_at', 'timestamp')]),
    });
    const user = setup();
    open({ table: 'public.returns' });
    await waitForEditor();
    await user.click(button('Add from columns'));
    expect(await screen.findByRole('checkbox', { name: /returned_at/ })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /^id / })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /returned_at/ }));
    await user.click(button('Add 1 field'));
    expect(await screen.findByRole('button', { name: 'Edit returned_at' })).toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  });

  it('says why a table could not be read, and offers another one', async () => {
    let down = true;
    serve({
      'POST elements/from-table': (c) => (down ? fail(404, 'TABLE_NOT_FOUND') : fromTable()(c)),
      'GET tables/available': () => ok({ schemas: [], schema: null, items: [], total: 0 }),
    });
    const user = setup();
    open({ table: 'public.returns' });
    expect(await screen.findByText(/no such table any more/)).toBeInTheDocument();
    expect(button('Choose another table')).toBeInTheDocument();
    down = false;
    await user.click(button(/retry|try again/i));
    expect(await waitForEditor()).toBeInTheDocument();
  });
});

describe('a dataset by hand', () => {
  async function byHand(user: ReturnType<typeof setup>) {
    await user.click(screen.getByRole('radio', { name: /By hand/ }));
    await user.click(button('Continue'));
    await waitForEditor();
  }
  async function addField(user: ReturnType<typeof setup>, name: string) {
    await user.click(button('Add field'));
    type(/^Name/, name);
    await user.click(button('Add to the dataset'));
    await screen.findByRole('button', { name: `Edit ${name}` });
  }

  it('saves with two fields, and only on Save', async () => {
    const api = serve({ 'POST elements': created });
    const user = setup();
    const { onSaved } = open();
    await byHand(user);
    expect(button('Save')).toBeDisabled();
    expect(screen.getByText('Give the dataset a name to save it.')).toBeInTheDocument();
    type(/^Name/, 'returns');
    type(/^Source/, 'retail.public.returns');
    expect(screen.getByText('Add at least one field to save the dataset.')).toBeInTheDocument();
    await addField(user, 'id');
    await addField(user, 'reason');
    expect(api.writes()).toEqual([]);
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.writes()).toEqual(['POST elements']);
    const body = api.to('POST elements')[0].body;
    expect(body.fragment).toMatchObject({ name: 'returns', source: 'retail.public.returns', fields: [field('id'), field('reason')] });
    expect(body).not.toHaveProperty('relationships');
  }, 30000);

  it('shows a missing source, then an unknown column, on Check', async () => {
    let result = checked('failed', 'SOURCE_NOT_FOUND');
    serve({ 'POST elements/check': () => ok(result) });
    const user = setup();
    open();
    await byHand(user);
    type(/^Name/, 'returns');
    type(/^Source/, 'retail.public.nothing');
    await addField(user, 'colour');
    await user.click(button('Check'));
    expect(await screen.findByText('The source was not found on the connection')).toBeInTheDocument();
    expect(button('Save and accept')).toBeDisabled();

    result = checked('failed', 'COLUMN_NOT_FOUND', { missingColumns: ['colour'] });
    type(/^Source/, 'retail.public.returns');
    // A change makes the last check an old one
    expect(screen.queryByText('The source was not found on the connection')).not.toBeInTheDocument();
    await user.click(button('Check'));
    expect(await screen.findByText('The table does not have a column a field reads')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Check result' })).toHaveTextContent('Not in the table: colour');
    expect(button('Save and accept')).toBeDisabled();
    expect(button('Save')).toBeEnabled();
  }, 30000);

  it('keeps the draft after a stale 409 and saves it over the new version', async () => {
    const api = serve({ 'POST elements': (c) => (c.ifMatch === '"7"' ? fail(409, 'MODEL_VERSION_STALE') : created(c)) });
    const user = setup();
    const onSaved = vi.fn();
    const onReload = vi.fn();
    const props = { modelId: MODEL, document: makeDocument(), modelName: 'Retail', source: SOURCE, onSaved, onClose: vi.fn() };
    const { render: plain } = await import('@testing-library/react');
    const { ConfirmProvider } = await import('../../../../../ui');
    const { MemoryRouter } = await import('react-router-dom');
    const tree = (version: number) => (
      <MemoryRouter>
        <ConfirmProvider>
          <AddDatasetFlow {...props} modelVersion={version} onReload={onReload} />
        </ConfirmProvider>
      </MemoryRouter>
    );
    const view = plain(tree(7));
    await byHand(user);
    type(/^Name/, 'returns');
    type(/^Source/, 'retail.public.returns');
    await addField(user, 'id');
    await user.click(button('Save'));
    expect(await screen.findByText(/your draft stays/)).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
    await user.click(button('Reload'));
    expect(onReload).toHaveBeenCalled();
    view.rerender(tree(8));
    await gone('Reload');
    expect(input(/^Name/)).toHaveValue('returns');
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.to('POST elements').map((c) => c.ifMatch)).toEqual(['"7"', '"8"']);
  }, 30000);

  it('adds a relationship by hand to the draft, without a write', async () => {
    const api = serve({ 'POST elements': created });
    const user = setup();
    const { onSaved } = open();
    await byHand(user);
    expect(button('Add relationship')).toBeDisabled();
    expect(button('Discover with AI')).toBeDisabled();
    type(/^Name/, 'returns');
    type(/^Source/, 'retail.public.returns');
    await addField(user, 'item');
    await user.click(button('Add relationship'));
    // The new dataset is one end and stays
    expect(screen.getByRole('combobox', { name: /From dataset/ })).toBeDisabled();
    await pick(user, /To dataset/, 'items');
    await pick(user, /Column of returns/, 'item');
    await pick(user, /Column of items/, 'sku');
    await user.click(button('Add to the dataset'));
    await gone('Add to the dataset');
    expect(within(relationshipsList()).getByText('By hand')).toBeInTheDocument();
    expect(api.writes()).toEqual([]);

    // A row made by hand can be changed and removed again
    await user.click(button('Edit relationship returns to items'));
    await pick(user, /Column of items/, 'order_id');
    await user.click(button('Apply'));
    await gone('Apply');
    expect(relationshipsList()).toHaveTextContent('item = order_id');
    await user.click(button('Remove relationship returns to items'));
    expect(screen.getByText(/No relationships yet/)).toBeInTheDocument();
    await user.click(button('Add relationship'));
    await pick(user, /To dataset/, 'items');
    await pick(user, /Column of returns/, 'item');
    await pick(user, /Column of items/, 'sku');
    await user.click(button('Add to the dataset'));
    await gone('Add to the dataset');

    // Renaming the dataset renames that end
    await user.click(button('Show the details and fields'));
    type(/^Name/, 'refunds');
    await user.click(button('Save dataset and 1 relationship'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.to('POST elements')[0].body.relationships).toEqual([expect.objectContaining({ from: 'refunds', to: 'items', from_columns: ['item'], to_columns: ['sku'] })]);
  }, 30000);

  it('asks before unsaved work is thrown away', async () => {
    serve();
    const user = setup();
    const { onClose } = open();
    await byHand(user);
    type(/^Name/, 'returns');
    await user.click(button('Cancel'));
    await user.click(within(await screen.findByRole('dialog', { name: 'Discard your changes?' })).getByRole('button', { name: 'Cancel' }));
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard your changes?' })).not.toBeInTheDocument());
    await user.click(button('Cancel'));
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  }, 20000);
});

describe('AI draft', () => {
  it('fills the form only, and says so until a person edits it', async () => {
    const api = serve({
      'POST elements/from-table': fromTable([]),
      'POST elements/draft': (c) => ok({ drafts: [{ fragment: { ...c.body.fragment, description: 'One row per return.' }, reason: 'r' }], dropped: [], contextUsed: 'model', traceId: 't' }),
    });
    const user = setup();
    open({ table: 'public.returns' });
    await user.click(await waitForEditor());
    await waitFor(() => expect(input(/^Description/)).toHaveValue('One row per return.'));
    expect(screen.getByText('Drafted by AI.')).toBeInTheDocument();
    expect(api.to('POST elements/draft')[0].body).toMatchObject({ kind: 'dataset', fragment: { name: 'returns' } });
    expect(api.writes()).toEqual([]);
    type(/^Display name/, 'Returns');
    expect(screen.queryByText('Drafted by AI.')).not.toBeInTheDocument();
  });

  it('has no AI button without a provider', async () => {
    const api = serve({ 'POST elements/from-table': fromTable() }, { providers: 0 });
    open({ table: 'public.returns' });
    await screen.findByRole('button', { name: 'Save dataset and 1 relationship' });
    await waitFor(() => expect(api.to('GET llm/providers').length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('button', { name: /with AI/ })).not.toBeInTheDocument();
  });
});

describe('phone', () => {
  it('is full screen, keeps 44 px targets and names the short AI button', async () => {
    restoreViewport = mockViewportWidth(390);
    serve({ 'POST elements/from-table': fromTable() });
    open({ table: 'public.returns' });
    const ai = await waitForEditor();
    expect(ai).toHaveTextContent(/^AI$/);
    const dialog = screen.getByRole('dialog', { name: 'New dataset' });
    expect(dialog.className).toContain('MuiDialog-paperFullScreen');
    for (const name of ['Close', 'Check', 'Edit id', 'Remove id']) {
      expect(getComputedStyle(button(name))[name === 'Check' ? 'minHeight' : 'height']).toBe('44px');
    }
    // Fields are cards, not a table
    expect(screen.queryByRole('table', { name: 'Fields of the dataset' })).not.toBeInTheDocument();
    // The main action comes first under the thumb
    const footer = dialog.querySelector('footer')!;
    expect(within(footer).getAllByRole('button').map((b) => b.textContent)).toEqual(['Save and accept', 'Check', 'Save dataset and 1 relationship']);
  });

  it('shows the start and the picker full screen', async () => {
    restoreViewport = mockViewportWidth(390);
    serve({ 'GET tables/available': () => ok({ schemas: [{ name: 'public', inModel: true }], schema: 'public', items: [{ schema: 'public', table: 'returns', type: 'BASE TABLE', rowCountEstimate: 9 }], total: 1 }) });
    const user = setup();
    open();
    expect(screen.getByRole('dialog', { name: 'Add dataset' }).className).toContain('MuiDialog-paperFullScreen');
    await user.click(button('Continue'));
    expect(await screen.findByText('Table · about 9 rows')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Add dataset from a table' }).className).toContain('MuiDialog-paperFullScreen');
  });
});

/** #647: which connection the table is on, and the choice in every request about the new dataset. */
describe('several connections', () => {
  const sales = { key: 'sales', connectionId: 'c1', connectionName: 'Warehouse', dbType: 'postgresql', databaseName: 'retail' };
  const ops = { key: 'ops', connectionId: 'c2', connectionName: 'Operations', dbType: 'snowflake', databaseName: 'OPS' };
  const catalogConnection = (id: string, name: string, discovery = true) => ({ id, name, dbType: 'postgresql', databaseName: null, lastTestedAt: null, lastTestResult: null, capabilities: { discovery } });
  const routes: Record<string, Route> = {
    'GET tables/available': () => ok({ schemas: [{ name: 'public', inModel: true }], schema: 'public', items: [{ schema: 'public', table: 'returns', type: 'BASE TABLE', rowCountEstimate: 5 }], total: 1 }),
    'POST elements/from-table': fromTable(),
    'POST elements': created,
    'GET catalog/connections': () => ok([catalogConnection('c9', 'Finance'), catalogConnection('c8', 'Old files', false)]),
    'GET catalog/connections/c9/tree': () => ok({ databases: [{ name: 'ledger' }, { name: 'archive' }] }),
  };

  async function toEditor(user: ReturnType<typeof setup>) {
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('radio', { name: /returns/ }));
    await user.click(button('Use this table'));
    await waitForEditor();
  }

  it('sends the chosen source with the table, both checks and the save', async () => {
    const api = serve(routes);
    const user = setup();
    const { onSaved } = open({ sources: [sales, ops] });
    await user.click(button('Continue'));
    expect(await screen.findByRole('dialog', { name: 'Which connection is the table on?' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Another connection/ })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Warehouse/ })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: /Operations/ }));
    await toEditor(user);
    expect(Object.fromEntries(api.to('GET tables/available')[0].query)).toEqual({ sourceKey: 'ops', pageSize: '50', page: '1' });
    expect(api.to('POST elements/from-table')[0].body).toEqual({ table: 'public.returns', sourceKey: 'ops' });

    await user.click(button('Check'));
    await waitFor(() => expect(api.to('POST elements/check')).toHaveLength(2));
    expect(api.to('POST elements/check').map((c) => [c.body.kind, c.body.datasetSource])).toEqual([
      ['dataset', { sourceKey: 'ops' }],
      ['relationship', { sourceKey: 'ops' }],
    ]);
    await waitFor(() => expect(button('Save dataset and 1 relationship')).toBeEnabled());
    await user.click(button('Save dataset and 1 relationship'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.to('POST elements')[0].body.datasetSource).toEqual({ sourceKey: 'ops' });
  }, 20000);

  it('adds a table of a connection the model does not use yet', async () => {
    const api = serve(routes);
    const user = setup();
    open({ sources: [sales], canReadConnections: true });
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('radio', { name: /Another connection/ }));
    expect(button('Continue')).toBeDisabled();
    await screen.findByRole('combobox', { name: 'Connection' });
    await user.click(screen.getByRole('combobox', { name: 'Connection' }));
    // Only connections whose tables can be listed
    expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([expect.stringContaining('Finance')]);
    await user.click(screen.getByRole('option', { name: /Finance/ }));
    await screen.findByRole('combobox', { name: 'Database' });
    await pick(user, /^Database$/, 'ledger');
    await toEditor(user);
    const place = { connectionId: 'c9', database: 'ledger' };
    expect(Object.fromEntries(api.to('GET tables/available')[0].query)).toEqual({ ...place, pageSize: '50', page: '1' });
    expect(api.to('POST elements/from-table')[0].body).toEqual({ table: 'public.returns', ...place });
    await user.click(button('Check'));
    await waitFor(() => expect(api.to('POST elements/check')).toHaveLength(2));
    expect(api.to('POST elements/check').map((c) => c.body.datasetSource)).toEqual([place, place]);
  }, 20000);

  it('sends no source when the only connection of the model is chosen', async () => {
    const api = serve(routes);
    const user = setup();
    const { onSaved } = open({ sources: [sales], canReadConnections: true });
    await user.click(button('Continue'));
    await screen.findByRole('radio', { name: /Warehouse/ });
    await toEditor(user);
    expect(Object.fromEntries(api.to('GET tables/available')[0].query)).toEqual({ pageSize: '50', page: '1' });
    expect(api.to('POST elements/from-table')[0].body).toEqual({ table: 'public.returns' });
    await user.click(button('Check'));
    await waitFor(() => expect(api.to('POST elements/check')).toHaveLength(2));
    await waitFor(() => expect(button('Save dataset and 1 relationship')).toBeEnabled());
    await user.click(button('Save dataset and 1 relationship'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    for (const call of [...api.to('POST elements/check'), ...api.to('POST elements')]) expect(call.body).not.toHaveProperty('datasetSource');
  }, 20000);

  it('goes straight to the tables with one connection and no permission to read others', async () => {
    const api = serve(routes);
    const user = setup();
    open({ sources: [sales] });
    await user.click(button('Continue'));
    expect(await screen.findByRole('radio', { name: /returns/ })).toBeInTheDocument();
    expect(api.to('GET catalog/connections')).toEqual([]);
  });

  it('reads the table of a schema change where the change was found', async () => {
    const api = serve(routes);
    open({ sources: [sales, ops], table: 'public.returns', tableScope: { sourceKey: 'ops' } });
    await waitForEditor();
    expect(api.to('POST elements/from-table')[0].body).toEqual({ table: 'public.returns', sourceKey: 'ops' });
  });

  it('checks a relationship opened from the unsaved dataset on the same connection', async () => {
    const api = serve(routes);
    const user = setup();
    open({ sources: [sales, ops], table: 'public.returns', tableScope: { sourceKey: 'ops' } });
    await waitForEditor();
    await user.click(button('Add relationship'));
    await pick(user, /To dataset/, 'items');
    await pick(user, /Column of returns/, 'sku');
    await pick(user, /Column of items/, 'sku');
    await user.click(button('Check'));
    await waitFor(() => expect(api.to('POST elements/check')).toHaveLength(1));
    expect(api.to('POST elements/check')[0].body).toMatchObject({ kind: 'relationship', datasetFragment: { name: 'returns' }, datasetSource: { sourceKey: 'ops' } });
  }, 20000);

  it.each([
    [400, 'UNKNOWN_SOURCE', undefined, /no longer has this connection/],
    [403, 'FORBIDDEN', undefined, /need the permission to read connections/],
    [422, 'SOURCE_NOT_DISCOVERABLE', { reason: 'not_tested' }, /has not passed a test/],
    [422, 'SOURCE_NOT_DISCOVERABLE', { reason: 'no_discovery' }, /cannot list the tables of this type/],
    [503, 'CATALOG_UNAVAILABLE', undefined, /could not be read from the data source/],
  ])('says in words why the tables cannot be listed (%s %s)', async (status, code, details, words) => {
    serve({ ...routes, 'GET tables/available': () => fail(status, code, details, status === 403 ? 'Naming a connection needs the permission connections:read' : code) });
    const user = setup();
    open({ sources: [sales, ops] });
    await user.click(button('Continue'));
    await user.click(button('Continue'));
    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it('says which dataset has no connection when a relationship check is refused with SOURCE_REQUIRED', async () => {
    serve({ ...routes, 'POST elements/check': (c) => (c.body.kind === 'relationship' ? fail(422, 'SOURCE_REQUIRED', { dataset: 'returns' }) : ok(PASSED)) });
    const user = setup();
    open({ sources: [sales, ops], table: 'public.returns', tableScope: { sourceKey: 'ops' } });
    await waitForEditor();
    await user.click(button('Check'));
    expect(await screen.findByText(/does not tell which of its connections the dataset returns is on/)).toBeInTheDocument();
    expect(button('Save and accept')).toBeDisabled();
  }, 20000);
});
