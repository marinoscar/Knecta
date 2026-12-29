/**
 * "Add dataset from a query" in a model with several connections (#672 on
 * #647): a query reads one of them, the person says which, and every request
 * about the query names it (`sourceKeys`). A query over several connections
 * (#676) is in `acrossConnections.test.tsx`.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// CodeMirror measures text, which jsdom cannot: an editable textarea stands in.
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { render } from '../../../../../../__tests__/utils/test-utils';
import type { SemanticModelSource } from '../../../../../../types';
import { knectaValue } from '../../../../review/datasetDocument';
import { AddDatasetFlow } from '../../AddDatasetFlow';
import { MODEL, SOURCE, VERSION, button, makeDocument, ok, pick, row, serve, top, type Route } from '../../__tests__/datasetKit';
import { SQL, passed } from './queryKit';

const setup = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });
const SALES: SemanticModelSource = { key: 'sales', connectionId: 'c1', connectionName: 'Warehouse', dbType: 'postgresql', databaseName: 'retail' };
const OPS: SemanticModelSource = { key: 'ops', connectionId: 'c2', connectionName: 'Operations', dbType: 'snowflake', databaseName: 'OPS' };

function open(sources: SemanticModelSource[] = [SALES, OPS]) {
  const spies = { onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() };
  render(<AddDatasetFlow modelId={MODEL} modelVersion={VERSION} document={makeDocument()} modelName="Retail" source={{ ...SOURCE, dbType: 'postgresql' }} sources={sources} {...spies} />);
  return spies;
}

const write = (sql: string) => fireEvent.change(top().getAllByTestId('code')[0], { target: { value: sql } });

async function toQueryStep(user: ReturnType<typeof setup>, asked = true) {
  await user.click(await screen.findByRole('radio', { name: /From a query/ }));
  await user.click(button('Continue'));
  if (asked) {
    // #1324: with several connections the person says which one the query reads; the first is chosen
    await screen.findByRole('dialog', { name: 'Which connection does the query read?' });
    await user.click(button('Continue'));
  }
  await screen.findByRole('heading', { name: 'New dataset from a query' });
}

const connection = () => screen.getByRole('combobox', { name: 'Connection the query reads' });

async function choose(user: ReturnType<typeof setup>, name: RegExp) {
  await user.click(connection());
  await user.click(await screen.findByRole('option', { name }));
}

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

describe('a query in a model with several connections', () => {
  it('asks first for a connection of the model (#1324), and the query step can still change it', async () => {
    const user = setup();
    const api = serve();
    open();
    await user.click(await screen.findByRole('radio', { name: /From a query/ }));
    await user.click(button('Continue'));
    expect(await screen.findByRole('dialog', { name: 'Which connection does the query read?' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Warehouse/ })).toBeChecked();
    // Without `connections:read` there is no other connection to offer, and none is asked for
    expect(screen.queryByRole('radio', { name: /Another connection/ })).not.toBeInTheDocument();
    expect(api.to('GET catalog/connections')).toEqual([]);
    await user.click(button('Continue'));
    await screen.findByRole('heading', { name: 'New dataset from a query' });
    expect(connection()).toHaveTextContent('Warehouse');
    // #676: another connection of the model can be added (`acrossConnections.test.tsx`)
    expect(screen.getByRole('button', { name: 'Connection' })).toBeEnabled();
    await user.click(connection());
    expect(await screen.findByRole('option', { name: /Warehouse/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Operations/ })).toBeInTheDocument();
  });

  it('names the chosen connection in the test and the save', async () => {
    const user = setup();
    const api = serve({
      'POST dataset-queries/test': () => ok(passed()),
      'POST elements/from-query': created,
    });
    const spies = open();
    await toQueryStep(user);
    await choose(user, /Operations/);
    expect(connection()).toHaveTextContent('Operations');

    write(SQL);
    await user.click(button('Test query'));
    await waitFor(() => expect(button('Continue to the dataset')).toBeEnabled());
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: SQL, sourceKeys: ['ops'] });

    await user.click(button('Continue to the dataset'));
    await screen.findByRole('heading', { name: 'New dataset' });
    fireEvent.change(top().getByLabelText(/^Name/), { target: { value: 'customers_360' } });
    await pick(user, /Primary key/, 'id');
    await waitFor(() => expect(button('Save')).toBeEnabled());
    await user.click(button('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(api.to('POST elements/from-query')[0].body).toEqual({ sql: SQL, name: 'customers_360', primaryKey: ['id'], sourceKeys: ['ops'] });
  }, 20000);

  it('says in the dataset which connection its query reads, so that its check runs there', async () => {
    const user = setup();
    const api = serve({
      'POST dataset-queries/test': () => ok(passed()),
      'POST elements/check': () => ok({ valid: true, problems: [], documentProblems: [], warnings: [], check: { status: 'passed', reasonCode: null, evidence: {} } }),
    });
    open();
    await toQueryStep(user);
    await choose(user, /Operations/);
    write(SQL);
    await user.click(button('Test query'));
    await waitFor(() => expect(button('Continue to the dataset')).toBeEnabled());
    await user.click(button('Continue to the dataset'));
    await screen.findByRole('heading', { name: 'New dataset' });
    fireEvent.change(top().getByLabelText(/^Name/), { target: { value: 'customers_360' } });
    await pick(user, /Primary key/, 'id');
    await user.click(button('Check'));
    await waitFor(() => expect(api.to('POST elements/check').length).toBeGreaterThan(0));
    const { fragment } = api.to('POST elements/check')[0].body;
    expect(knectaValue(fragment, 'source_kind')).toBe('query');
    expect(knectaValue(fragment, 'source_keys')).toEqual(['ops']);
  }, 20000);

  it('takes back a passed test when another connection is chosen', async () => {
    const user = setup();
    const api = serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open();
    await toQueryStep(user);
    write(SQL);
    await user.click(button('Test query'));
    await waitFor(() => expect(button('Continue to the dataset')).toBeEnabled());
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: SQL, sourceKeys: ['sales'] });

    await choose(user, /Operations/);
    // The test was about the other connection: its rows go, and it has to pass again
    expect(button('Continue to the dataset')).toBeDisabled();
    expect(screen.queryByText('ROW-VALUE-GOLD')).not.toBeInTheDocument();
    await user.click(button('Test query'));
    await waitFor(() => expect(api.to('POST dataset-queries/test')).toHaveLength(2));
    expect(api.to('POST dataset-queries/test')[1].body).toEqual({ sql: SQL, sourceKeys: ['ops'] });
  }, 20000);

  it('asks nothing and sends no source with one connection', async () => {
    const user = setup();
    const api = serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open([SALES]);
    await toQueryStep(user, false);
    expect(screen.queryByRole('combobox', { name: 'Connection the query reads' })).not.toBeInTheDocument();
    write(SQL);
    await user.click(button('Test query'));
    await waitFor(() => expect(api.to('POST dataset-queries/test')).toHaveLength(1));
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: SQL });
  });
});
