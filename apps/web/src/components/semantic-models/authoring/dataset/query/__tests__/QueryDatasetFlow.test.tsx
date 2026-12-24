/**
 * "Add dataset from a query" (#672): the choice, the query step with its test
 * and Ask AI, the read-only block, and the dataset step that saves through
 * `elements/from-query`.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// CodeMirror measures text, which jsdom cannot: an editable textarea stands in.
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { mockAdminUser, render } from '../../../../../../__tests__/utils/test-utils';
import { AddDatasetFlow, type AddDatasetFlowProps } from '../../AddDatasetFlow';
import { MODEL, SOURCE, VERSION, button, fail, makeDocument, ok, pick, row, serve, top, type Route } from '../../__tests__/datasetKit';
import { SQL, blocked, passed } from './queryKit';

const setup = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });
const PG = { ...SOURCE, dbType: 'postgresql' };

function open(props: Partial<AddDatasetFlowProps> = {}, admin = false) {
  const spies = { onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() };
  render(<AddDatasetFlow modelId={MODEL} modelVersion={VERSION} document={makeDocument()} modelName="Retail" source={PG} {...spies} {...props} />, admin ? { wrapperOptions: { user: mockAdminUser } } : {});
  return spies;
}

const editor = () => top().getAllByTestId('code')[0] as HTMLTextAreaElement;
const write = (sql: string) => fireEvent.change(editor(), { target: { value: sql } });

/** Choose "From a query" and arrive at the query step. */
async function toQueryStep(user: ReturnType<typeof setup>) {
  await user.click(await screen.findByRole('radio', { name: /From a query/ }));
  await user.click(button('Continue'));
  await screen.findByRole('heading', { name: 'New dataset from a query' });
}

const settings = (queryDatasets: object): Route => () => ok({ semanticModel: { queryDatasets } });

describe('Add dataset: the three ways to start', () => {
  it('offers a table, a query and by hand', async () => {
    serve();
    open();
    expect(await screen.findByRole('radio', { name: /From a table/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /From a query/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /By hand/ })).toBeInTheDocument();
  });

  it('does not offer a query when an administrator switched it off', async () => {
    const api = serve({ 'GET system-settings': settings({ enabled: false }) });
    open({}, true);
    await waitFor(() => expect(api.to('GET system-settings')).toHaveLength(1));
    expect(screen.getByRole('radio', { name: /From a table/ })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /From a query/ })).not.toBeInTheDocument();
  });

  it('does not offer a query when the connection of the model is gone', async () => {
    serve();
    open({ source: null });
    expect(await screen.findByRole('radio', { name: /From a query/ })).toBeDisabled();
  });
});

describe('Step 1: the query', () => {
  it('lets the person continue only after a passed test of the text in the editor', async () => {
    const user = setup();
    const api = serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open();
    await toQueryStep(user);
    expect(button('Continue to the dataset')).toBeDisabled();
    expect(button('Test query')).toBeDisabled();

    write(SQL);
    expect(button('Continue to the dataset')).toBeDisabled();
    await user.click(button('Test query'));
    await waitFor(() => expect(button('Continue to the dataset')).toBeEnabled());
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: SQL });
    expect(screen.getByText('Test passed')).toBeInTheDocument();

    // Any edit: the test is no longer about this text
    write(`${SQL} WHERE c.id > 10`);
    expect(button('Continue to the dataset')).toBeDisabled();
    // The text that passed is the text that passed
    write(SQL);
    expect(button('Continue to the dataset')).toBeEnabled();
    expect(api.writes()).toEqual([]);
  });

  it('shows the rows of a hidden column as hidden, and the checks and columns', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open();
    await toQueryStep(user);
    write(SQL);
    await user.click(button('Test query'));
    const rows = await screen.findByRole('table', { name: 'First rows of the result' });
    expect(within(rows).getByText('ROW-VALUE-GOLD')).toBeInTheDocument();
    expect(within(rows).getAllByText('[hidden]').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('tab', { name: /Checks/ }));
    expect(within(screen.getByRole('list', { name: 'Checks of the query' })).getAllByRole('listitem')).toHaveLength(4);
    await user.click(screen.getByRole('tab', { name: /Columns/ }));
    expect(within(screen.getByRole('table', { name: 'Columns of the result' })).getByText('segment')).toBeInTheDocument();
  });

  it('shows a blocked query with its problems, the three layers, and Test and Continue off', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(blocked()) });
    open();
    await toQueryStep(user);
    write('SELECT id FROM public.customers;\nDELETE FROM public.customers');
    await user.click(button('Test query'));

    expect(await screen.findByText('This query was not sent to the database')).toBeInTheDocument();
    const problems = within(screen.getByRole('list', { name: 'Problems of the query' }));
    expect(problems.getByText(/DELETE changes data/)).toBeInTheDocument();
    expect(problems.getByText(/A second statement/)).toBeInTheDocument();
    expect(problems.getAllByText(/Line 2/).length).toBeGreaterThan(0);
    expect(screen.getByText('How read-only is enforced')).toBeInTheDocument();
    expect(screen.getAllByText('Blocked').length).toBeGreaterThan(0);
    expect(screen.queryByRole('table', { name: 'First rows of the result' })).not.toBeInTheDocument();
    expect(button('Test query')).toBeDisabled();
    expect(button('Continue to the dataset')).toBeDisabled();

    // Once the text changes it can be tested again
    write('SELECT id FROM public.customers');
    expect(button('Test query')).toBeEnabled();
    expect(button('Continue to the dataset')).toBeDisabled();
  });

  it('says so when datasets from a query are switched off, and turns the test off', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => fail(403, 'QUERY_DATASETS_DISABLED') });
    open();
    await toQueryStep(user);
    write(SQL);
    await user.click(button('Test query'));
    expect(await screen.findByText(/Datasets from a query are switched off/)).toBeInTheDocument();
    expect(button('Test query')).toBeDisabled();
  });

  it('asks before an unsaved query is discarded', async () => {
    const user = setup();
    serve();
    const spies = open();
    await toQueryStep(user);
    write(SQL);
    await user.click(button('Cancel'));
    expect(await screen.findByText('Discard your changes?')).toBeInTheDocument();
    expect(spies.onClose).not.toHaveBeenCalled();
    await user.click(button('Discard'));
    await waitFor(() => expect(spies.onClose).toHaveBeenCalled());
  });
});

describe('Step 1: Ask AI', () => {
  const draft = (sql: string | null, over: object = {}) => ({ sql, explanation: sql ? 'Joins customers to their details.' : 'I can only write a query that reads.', reads: [], changed: [{ line: 1 }], problems: [], traceId: 't', ...over });

  it('puts the draft in the editor, sends the conversation with the next request, and undoes', async () => {
    const user = setup();
    let n = 0;
    const api = serve({ 'POST dataset-queries/draft': () => ok(draft(n++ === 0 ? SQL : `${SQL} WHERE d.segment IS NOT NULL`)) });
    open();
    await toQueryStep(user);
    await user.click(button('Ask AI'));
    const ask = async (text: string) => {
      fireEvent.change(screen.getByLabelText('Ask for a query or a change'), { target: { value: text } });
      await user.click(button('Send to the AI'));
    };

    await ask('customers with their segment');
    await waitFor(() => expect(editor().value).toBe(SQL));
    expect(screen.getByText('Drafted by AI.')).toBeInTheDocument();
    expect(screen.getByText('In the editor')).toBeInTheDocument();
    expect(api.to('POST dataset-queries/draft')[0].body).toEqual({ request: 'customers with their segment' });
    // A draft is not a tested query
    expect(button('Continue to the dataset')).toBeDisabled();

    await ask('only those with a segment');
    await waitFor(() => expect(editor().value).toContain('IS NOT NULL'));
    const second = api.to('POST dataset-queries/draft')[1].body;
    expect(second.currentSql).toBe(SQL);
    expect(second.history).toEqual([
      { role: 'user', text: 'customers with their segment' },
      { role: 'assistant', text: 'Joins customers to their details.' },
    ]);

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(editor().value).toBe(SQL);
    expect(screen.queryByText('Drafted by AI.')).not.toBeInTheDocument();

    // The note also goes when the person edits
    await ask('again');
    await waitFor(() => expect(screen.getByText('Drafted by AI.')).toBeInTheDocument());
    write(`${editor().value} `);
    expect(screen.queryByText('Drafted by AI.')).not.toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  });

  it('leaves the editor alone when the AI gives no query', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/draft': () => ok(draft(null, { problems: [{ code: 'write_requested' }] })) });
    open();
    await toQueryStep(user);
    write(SQL);
    await user.click(button('Ask AI'));
    fireEvent.change(screen.getByLabelText('Ask for a query or a change'), { target: { value: 'delete old customers' } });
    await user.click(button('Send to the AI'));
    expect(await screen.findByText(/The request asks to change data/)).toBeInTheDocument();
    expect(editor().value).toBe(SQL);
    expect(screen.queryByText('In the editor')).not.toBeInTheDocument();
  });

  it('is not offered without an AI provider, or when an administrator switched the draft off', async () => {
    const user = setup();
    serve({}, { providers: 0 });
    open();
    await toQueryStep(user);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ask AI' })).not.toBeInTheDocument());
  });

  it('hides itself when the draft route says AI is off', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/draft': () => fail(403, 'QUERY_DRAFT_DISABLED') });
    open();
    await toQueryStep(user);
    await user.click(button('Ask AI'));
    fireEvent.change(screen.getByLabelText('Ask for a query or a change'), { target: { value: 'customers' } });
    await user.click(button('Send to the AI'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ask AI' })).not.toBeInTheDocument());
    expect(screen.getByText(/You can still write the query yourself/)).toBeInTheDocument();
  });
});

describe('Step 2: the dataset', () => {
  const created: Route = (call) =>
    ok({
      modelVersion: VERSION + 1,
      element: row('dataset', call.body.name),
      fields: ['id', 'email', 'segment'].map((f) => row('field', `${call.body.name}.${f}`)),
      relationships: [],
      fragment: { name: call.body.name, source: call.body.sql, primary_key: call.body.primaryKey, fields: [] },
      warnings: [],
      check: { status: 'passed', reasonCode: null, evidence: {} },
    });

  async function toDatasetStep(user: ReturnType<typeof setup>) {
    await toQueryStep(user);
    write(SQL);
    await user.click(button('Test query'));
    await waitFor(() => expect(button('Continue to the dataset')).toBeEnabled());
    await user.click(button('Continue to the dataset'));
    await screen.findByRole('heading', { name: 'New dataset' });
  }

  it('shows the query as the source, a field per column with its table, and needs a name and a primary key', async () => {
    const user = setup();
    const api = serve({ 'POST dataset-queries/test': () => ok(passed()), 'POST elements/from-query': created });
    const spies = open();
    await toDatasetStep(user);

    const source = within(screen.getByRole('region', { name: 'Source' }));
    expect(source.getByText('Query')).toBeInTheDocument();
    expect(source.getByText('Read-only')).toBeInTheDocument();
    expect((source.getByTestId('code') as HTMLTextAreaElement).value).toBe(SQL);
    expect((source.getByTestId('code') as HTMLTextAreaElement).readOnly).toBe(true);
    expect(screen.getByText('Query tested')).toBeInTheDocument();
    expect(screen.getByText(/A query declares no key/)).toBeInTheDocument();

    const fields = within(screen.getByRole('table', { name: 'Fields of the dataset' }));
    expect(fields.getByRole('columnheader', { name: 'From' })).toBeInTheDocument();
    expect(fields.getByText('customer_details')).toBeInTheDocument();
    // A column of the query cannot be removed here: the API makes a field of each
    expect(fields.getByRole('button', { name: 'Remove segment' })).toBeDisabled();

    // The rows of the test did not come along
    expect(screen.queryByText('ROW-VALUE-GOLD')).not.toBeInTheDocument();

    expect(button('Save')).toBeDisabled();
    fireEvent.change(top().getByLabelText(/^Name/), { target: { value: 'customers_360' } });
    expect(button('Save')).toBeDisabled();
    await pick(user, /Primary key/, 'id');
    await waitFor(() => expect(button('Save')).toBeEnabled());
    expect(api.writes()).toEqual([]);

    await user.click(button('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    const [call] = api.to('POST elements/from-query');
    expect(call.ifMatch).toBe(`"${VERSION}"`);
    expect(call.body).toEqual({ sql: SQL, name: 'customers_360', primaryKey: ['id'] });
    // Nothing but the name and the key was changed: one write
    expect(api.writes()).toEqual(['POST elements/from-query']);
  });

  it('stores what the person wrote besides with one replace of the new dataset', async () => {
    const user = setup();
    const api = serve({
      'POST dataset-queries/test': () => ok(passed()),
      'POST elements/from-query': created,
      'PUT elements/id-customers_360': () => ok({ modelVersion: VERSION + 2, element: row('dataset', 'customers_360'), dependents: [] }),
    });
    const spies = open();
    await toDatasetStep(user);
    fireEvent.change(top().getByLabelText(/^Name/), { target: { value: 'customers_360' } });
    fireEvent.change(top().getByLabelText(/^Description/), { target: { value: 'One row per customer.' } });
    await pick(user, /Primary key/, 'id');
    await user.click(button('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(api.writes()).toEqual(['POST elements/from-query', 'PUT elements/id-customers_360']);
    const [put] = api.to('PUT elements/id-customers_360');
    expect(put.ifMatch).toBe(`"${VERSION + 1}"`);
    expect(put.body.fragment.description).toBe('One row per customer.');
    expect(put.body.fragment.source).toBe(SQL);
  });

  it('says in words why a create was refused, and stores nothing', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(passed()), 'POST elements/from-query': () => fail(409, 'ELEMENT_EXISTS') });
    const spies = open();
    await toDatasetStep(user);
    fireEvent.change(top().getByLabelText(/^Name/), { target: { value: 'orders' } });
    await pick(user, /Primary key/, 'id');
    await user.click(button('Save'));
    expect(await screen.findByText(/already has an element with this name, or a dataset with the same query/)).toBeInTheDocument();
    expect(spies.onSaved).not.toHaveBeenCalled();
  });

  it('goes back to the query with "Edit query", keeping the query and the draft but no row', async () => {
    const user = setup();
    const before = { local: localStorage.length, session: sessionStorage.length };
    serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open();
    await toDatasetStep(user);
    fireEvent.change(top().getByLabelText(/^Name/), { target: { value: 'customers_360' } });
    await user.click(button('Edit query'));

    await screen.findByRole('heading', { name: 'New dataset from a query' });
    expect(editor().value).toBe(SQL);
    // The text passed its test, so the person can go on; the rows of that test are gone
    expect(button('Continue to the dataset')).toBeEnabled();
    expect(screen.queryByText('ROW-VALUE-GOLD')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ROW-VALUE');

    await user.click(button('Continue to the dataset'));
    await screen.findByRole('heading', { name: 'New dataset' });
    expect((top().getByLabelText(/^Name/) as HTMLInputElement).value).toBe('customers_360');

    // Nothing of a test is kept in the browser's storage
    expect({ local: localStorage.length, session: sessionStorage.length }).toEqual(before);
    const stored = [localStorage, sessionStorage].flatMap((s) => Array.from({ length: s.length }, (_, i) => s.getItem(s.key(i) ?? '') ?? ''));
    expect(stored.join(' ')).not.toContain('ROW-VALUE');
  });

  it('tests the query again from the dataset step and drops the rows when the editor closes', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(passed()) });
    const spies = open();
    await toDatasetStep(user);
    await user.click(within(screen.getByRole('region', { name: 'Source' })).getByRole('button', { name: 'Test query' }));
    expect(await screen.findByText('ROW-VALUE-GOLD')).toBeInTheDocument();
    await user.click(button('Cancel'));
    if (!spies.onClose.mock.calls.length) await user.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(spies.onClose).toHaveBeenCalled());
  });
});
