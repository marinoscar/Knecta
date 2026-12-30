/**
 * #1324: a query on a connection the model does not read yet. The connection
 * is asked before the query, every request names it (`datasetSource`, never
 * together with `sourceKeys`), and changing it keeps the query and drops what
 * was known about it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// CodeMirror measures text, which jsdom cannot: an editable textarea stands in.
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { render } from '../../../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../../../__tests__/utils/viewport';
import { ApiError } from '../../../../../../services/api';
import { chosenConnectionMessage, queryDraftErrorMessage, queryTestErrorMessage } from '../../../../../../services/semanticModelDatasetQueries';
import type { SemanticModelSource } from '../../../../../../types';
import { knectaValue } from '../../../../review/datasetDocument';
import { AddDatasetFlow, type AddDatasetFlowProps } from '../../AddDatasetFlow';
import { asSourceOfModel, isNewToModel, querySourceBody, sameSource } from '../../modelSource';
import { MODEL, SOURCE, VERSION, button, fail, makeDocument, ok, pick, row, serve, top, type Reply, type Route } from '../../__tests__/datasetKit';
import { datasetFromQuery } from '../queryDataset';
import { inWords } from '../saveNewQueryDataset';
import { SQL, passed } from './queryKit';

const setup = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });
type User = ReturnType<typeof setup>;

const SHOP: SemanticModelSource = { key: 'shop', connectionId: SOURCE.connectionId, connectionName: SOURCE.connectionName, dbType: 'postgresql', databaseName: SOURCE.databaseName };
const OPS: SemanticModelSource = { key: 'ops', connectionId: 'c2', connectionName: 'Operations', dbType: 'snowflake', databaseName: 'OPS' };
const PLACE = { connectionId: 'c9', database: 'shipping' };
const ARCHIVE = { connectionId: 'c9', database: 'archive' };

const catalogConnection = (id: string, name: string) => ({ id, name, dbType: 'postgresql', databaseName: null, lastTestedAt: null, lastTestResult: null, capabilities: { discovery: true } });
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
const drafted = { sql: SQL, explanation: 'Joins customers to their details.', reads: [], changed: [{ line: 1 }], problems: [], traceId: 't' };
const routes: Record<string, Route> = {
  'GET catalog/connections': () => ok([catalogConnection('c9', 'Shipping'), catalogConnection(SHOP.connectionId, SHOP.connectionName)]),
  'GET catalog/connections/c9/tree': () => ok({ databases: [{ name: 'shipping' }, { name: 'archive' }] }),
  [`GET catalog/connections/${SHOP.connectionId}/tree`]: () => ok({ databases: [{ name: SHOP.databaseName }, { name: 'other' }] }),
  'GET tables/available': () => ok({ schemas: [{ name: 'public', inModel: false }], schema: 'public', items: [{ schema: 'public', table: 'shipments', type: 'BASE TABLE', rowCountEstimate: 5 }], total: 1 }),
  'POST dataset-queries/test': () => ok(passed()),
  'POST dataset-queries/draft': () => ok(drafted),
  'POST elements/check': () => ok({ valid: true, problems: [], documentProblems: [], warnings: [], check: { status: 'passed', reasonCode: null, evidence: {} } }),
  'POST elements/from-query': created,
};

function open(props: Partial<AddDatasetFlowProps> = {}) {
  const spies = { onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() };
  render(<AddDatasetFlow modelId={MODEL} modelVersion={VERSION} document={makeDocument()} modelName="Retail" source={{ ...SOURCE, dbType: 'postgresql' }} sources={[SHOP]} canReadConnections {...spies} {...props} />);
  return spies;
}

const editor = () => top().getAllByTestId('code')[0] as HTMLTextAreaElement;
const write = (sql: string) => fireEvent.change(editor(), { target: { value: sql } });
const next = () => button('Continue to the dataset');
const queryStep = () => screen.findByRole('heading', { name: 'New dataset from a query' });
const sourceStep = () => screen.findByRole('dialog', { name: 'Which connection does the query read?' });

async function toSourceStep(user: User) {
  await user.click(await screen.findByRole('radio', { name: /From a query/ }));
  await user.click(button('Continue'));
  await sourceStep();
}

/** "Another connection", its connection and database, Continue: the query step. */
async function chooseOther(user: User, database = 'shipping', connection = /Shipping/) {
  await user.click(await screen.findByRole('radio', { name: /Another connection/ }));
  await user.click(await screen.findByRole('combobox', { name: 'Connection' }));
  await user.click(await screen.findByRole('option', { name: connection }));
  await screen.findByRole('combobox', { name: 'Database' });
  await pick(user, /^Database$/, database);
  await waitFor(() => expect(button('Continue')).toBeEnabled());
  await user.click(button('Continue'));
  await queryStep();
}

async function test(user: User) {
  await user.click(button('Test query'));
  await waitFor(() => expect(next()).toBeEnabled());
}

async function ask(user: User, text: string) {
  if (!screen.queryByLabelText('Ask for a query or a change')) await user.click(button('Ask AI'));
  fireEvent.change(screen.getByLabelText('Ask for a query or a change'), { target: { value: text } });
  await user.click(button('Send to the AI'));
}

async function toDataset(user: User, name = 'shipments_360') {
  await user.click(next());
  await screen.findByRole('heading', { name: 'New dataset' });
  fireEvent.change(top().getByLabelText(/^Name/), { target: { value: name } });
  await pick(user, /Primary key/, 'id');
}

let restore: (() => void) | null = null;
afterEach(() => {
  restore?.();
  restore = null;
});

describe('who is asked which connection the query reads', () => {
  it('one connection and connections:read: asked, with the own one chosen, and nothing sent for it', async () => {
    const user = setup();
    const api = serve(routes);
    open();
    await toSourceStep(user);
    expect(screen.getByRole('radio', { name: new RegExp(SHOP.connectionName) })).toBeChecked();
    await user.click(button('Continue'));
    await queryStep();
    expect(screen.queryByText(/is not part of this model yet/)).not.toBeInTheDocument();
    write(SQL);
    await test(user);
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: SQL });
  }, 20000);

  it('one connection without connections:read: straight to the query, with no way back to a choice', async () => {
    const user = setup();
    const api = serve(routes);
    open({ canReadConnections: false });
    await user.click(await screen.findByRole('radio', { name: /From a query/ }));
    await user.click(button('Continue'));
    await queryStep();
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    expect(api.to('GET catalog/connections')).toEqual([]);
  });

  it('several connections: another one is offered only with connections:read', async () => {
    const user = setup();
    serve(routes);
    open({ sources: [SHOP, OPS] });
    await toSourceStep(user);
    expect(await screen.findByRole('radio', { name: /Another connection/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Operations/ })).not.toBeChecked();
  });

  it('does not ask a whole connection of the model for a database: the query names it', async () => {
    const user = setup();
    const api = serve(routes);
    open({ sources: [SHOP, { ...OPS, databaseName: null }] });
    await toSourceStep(user);
    await user.click(screen.getByRole('radio', { name: /Operations/ }));
    expect(screen.queryByRole('combobox', { name: 'Database' })).not.toBeInTheDocument();
    await user.click(button('Continue'));
    await queryStep();
    write(SQL);
    await test(user);
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: SQL, sourceKeys: ['ops'] });
  }, 20000);
});

describe('a query on a connection the model does not read yet', () => {
  it.each([
    ['one connection', [SHOP]],
    ['several connections', [SHOP, OPS]],
  ])('names it in the tables, the AI, the test, the check and the save (model with %s)', async (_name, sources) => {
    const user = setup();
    const api = serve(routes);
    const spies = open({ sources });
    await toSourceStep(user);
    await chooseOther(user);

    expect(screen.getByRole('note')).toHaveTextContent('Shipping is not part of this model yet. The query reads only this connection');
    expect(screen.queryByRole('button', { name: 'Connection' })).not.toBeInTheDocument();
    await user.click(button(/Insert a table/));
    await waitFor(() => expect(api.to('GET tables/available').length).toBeGreaterThan(0));
    expect(Object.fromEntries(api.to('GET tables/available')[0].query)).toMatchObject(PLACE);
    expect(api.to('GET tables/available')[0].query.has('sourceKey')).toBe(false);
    await user.keyboard('{Escape}');

    await ask(user, 'customers with their segment');
    await waitFor(() => expect(editor().value).toBe(SQL));
    expect(api.to('POST dataset-queries/draft')[0].body).toEqual({ request: 'customers with their segment', datasetSource: PLACE });
    await test(user);
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: SQL, datasetSource: PLACE });

    await toDataset(user);
    await user.click(button('Check'));
    await waitFor(() => expect(api.to('POST elements/check')).toHaveLength(1));
    const { body } = api.to('POST elements/check')[0];
    expect(body.datasetSource).toEqual(PLACE);
    // A model file never holds the id of a connection, and the source has no key before the save
    expect(JSON.stringify(body.fragment)).not.toContain('c9');
    expect(knectaValue(body.fragment, 'source_keys')).toBeUndefined();

    // Nothing was stored up to here
    expect(api.writes()).toEqual([]);
    await waitFor(() => expect(button('Save')).toBeEnabled());
    await user.click(button('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(api.to('POST elements/from-query')[0].body).toEqual({ sql: SQL, name: 'shipments_360', primaryKey: ['id'], datasetSource: PLACE });
  }, 30000);

  it('takes a connection and database the model has as that source, not as a new one', async () => {
    const user = setup();
    const api = serve(routes);
    open({ sources: [SHOP, OPS] });
    await toSourceStep(user);
    await chooseOther(user, SHOP.databaseName!, new RegExp(SHOP.connectionName));
    expect(screen.queryByText(/is not part of this model yet/)).not.toBeInTheDocument();
    write(SQL);
    await test(user);
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: SQL, sourceKeys: ['shop'] });
  }, 20000);

  it('says that only the database is new when the model reads another one of the same connection', async () => {
    const user = setup();
    serve(routes);
    open();
    await toSourceStep(user);
    await chooseOther(user, 'other', new RegExp(SHOP.connectionName));
    expect(screen.getByRole('note')).toHaveTextContent(`The database other of ${SHOP.connectionName} is not part of this model yet. The query reads only this database`);
  }, 20000);

  it('stores nothing when the person cancels, and asks before a query is lost', async () => {
    const user = setup();
    const api = serve(routes);
    const spies = open();
    await toSourceStep(user);
    await chooseOther(user);
    write(SQL);
    await test(user);
    await user.click(button('Back'));
    await sourceStep();
    // The query is still held here, so closing this step asks too
    await user.click(button('Cancel'));
    expect(await screen.findByText('Discard your changes?')).toBeInTheDocument();
    expect(spies.onClose).not.toHaveBeenCalled();
    await user.click(button('Discard'));
    await waitFor(() => expect(spies.onClose).toHaveBeenCalled());
    expect(api.writes()).toEqual([]);
  }, 20000);

  it('closes the source step without a question when nothing was written', async () => {
    const user = setup();
    serve(routes);
    const spies = open();
    await toSourceStep(user);
    await user.click(button('Cancel'));
    await waitFor(() => expect(spies.onClose).toHaveBeenCalled());
  });
});

describe('back, and another connection', () => {
  it('keeps everything when the same connection is chosen again', async () => {
    const user = setup();
    const api = serve(routes);
    open();
    await toSourceStep(user);
    await chooseOther(user);
    await ask(user, 'customers with their segment');
    await waitFor(() => expect(editor().value).toBe(SQL));
    await test(user);
    await user.click(button('Back'));
    await sourceStep();
    expect(screen.getByRole('radio', { name: /Another connection/ })).toBeChecked();
    expect(await screen.findByRole('combobox', { name: 'Database' })).toHaveTextContent('shipping');
    await waitFor(() => expect(button('Continue')).toBeEnabled());
    await user.click(button('Continue'));
    await queryStep();
    expect(editor().value).toBe(SQL);
    expect(next()).toBeEnabled();
    expect(screen.queryByText(/You changed the connection/)).not.toBeInTheDocument();
    // The conversation goes on
    await ask(user, 'and their city');
    await waitFor(() => expect(api.to('POST dataset-queries/draft')).toHaveLength(2));
    expect(api.to('POST dataset-queries/draft')[1].body.history).toHaveLength(2);
  }, 30000);

  it('keeps the query, clears the test and the conversation, and needs a new test after a change', async () => {
    const user = setup();
    const api = serve(routes);
    open();
    await toSourceStep(user);
    await chooseOther(user);
    await ask(user, 'customers with their segment');
    await waitFor(() => expect(editor().value).toBe(SQL));
    await test(user);
    await user.click(button('Back'));
    await sourceStep();
    await pick(user, /^Database$/, 'archive');
    await user.click(button('Continue'));
    await queryStep();

    expect(editor().value).toBe(SQL);
    expect(screen.queryByText('ROW-VALUE-GOLD')).not.toBeInTheDocument();
    expect(screen.queryByText('customers with their segment')).not.toBeInTheDocument();
    expect(screen.getByText('You changed the connection.').closest('.MuiAlert-message')).toHaveTextContent(
      'You changed the connection. Your query is kept. The last test result and the AI conversation were cleared. Test the query again before you continue.',
    );
    expect(screen.getByText('Test the query on Shipping to continue.')).toBeInTheDocument();
    expect(next()).toBeDisabled();

    await test(user);
    expect(api.to('POST dataset-queries/test')[1].body).toEqual({ sql: SQL, datasetSource: ARCHIVE });
    expect(screen.queryByText('You changed the connection.')).not.toBeInTheDocument();
    await ask(user, 'and their city');
    await waitFor(() => expect(api.to('POST dataset-queries/draft')).toHaveLength(2));
    expect(api.to('POST dataset-queries/draft')[1].body).toEqual({ request: 'and their city', currentSql: SQL, datasetSource: ARCHIVE });
  }, 30000);

  it('names only what there was: no test and no conversation', async () => {
    const user = setup();
    serve(routes);
    open();
    await toSourceStep(user);
    await user.click(button('Continue'));
    await queryStep();
    write(SQL);
    await user.click(button('Back'));
    await sourceStep();
    await chooseOther(user);
    expect(screen.getByText('You changed the connection.').closest('.MuiAlert-message')).toHaveTextContent(/^You changed the connection\. Your query is kept\. Test the query again before you continue\.$/);
  }, 20000);

  it('says nothing about a change when no query was written', async () => {
    const user = setup();
    serve(routes);
    open();
    await toSourceStep(user);
    await user.click(button('Continue'));
    await queryStep();
    await user.click(button('Back'));
    await sourceStep();
    await chooseOther(user);
    expect(screen.queryByText('You changed the connection.')).not.toBeInTheDocument();
  }, 20000);

  it('ignores the test and the AI answer of the old connection that arrive late', async () => {
    const user = setup();
    const waiting: (() => void)[] = [];
    const late = (reply: Reply) => new Promise<Reply>((resolve) => waiting.push(() => resolve(reply)));
    serve({ ...routes, 'POST dataset-queries/test': () => late(ok(passed())), 'POST dataset-queries/draft': () => late(ok({ ...drafted, sql: 'SELECT 1 AS late' })) });
    open();
    await toSourceStep(user);
    await chooseOther(user);
    write(SQL);
    await user.click(button('Test query'));
    await waitFor(() => expect(waiting).toHaveLength(1));
    await user.click(button('Back'));
    await sourceStep();
    await pick(user, /^Database$/, 'archive');
    await user.click(button('Continue'));
    await queryStep();
    await ask(user, 'something else');
    await waitFor(() => expect(waiting).toHaveLength(2));
    await user.click(button('Back'));
    await sourceStep();
    await pick(user, /^Database$/, 'shipping');
    await user.click(button('Continue'));
    await queryStep();

    await act(async () => {
      waiting.forEach((send) => send());
      await new Promise((r) => setTimeout(r, 100));
    });
    expect(editor().value).toBe(SQL);
    expect(next()).toBeDisabled();
    expect(screen.queryByText('ROW-VALUE-GOLD')).not.toBeInTheDocument();
    expect(screen.queryByText('something else')).not.toBeInTheDocument();
  }, 30000);

  it('"Edit query", another connection: what was typed in the dataset stays, and its old source goes', async () => {
    const user = setup();
    const api = serve(routes);
    const spies = open({ sources: [SHOP, OPS] });
    await toSourceStep(user);
    await user.click(button('Continue'));
    await queryStep();
    write(SQL);
    await test(user);
    await toDataset(user, 'typed_name');
    await user.click(button('Edit query'));
    await queryStep();
    await user.click(button('Back'));
    await sourceStep();
    await chooseOther(user);
    expect(next()).toBeDisabled();
    await test(user);
    await user.click(next());
    await screen.findByRole('heading', { name: 'New dataset' });
    expect(top().getByLabelText(/^Name/)).toHaveValue('typed_name');
    await user.click(button('Check'));
    await waitFor(() => expect(api.to('POST elements/check')).toHaveLength(1));
    const { body } = api.to('POST elements/check')[0];
    expect(body.datasetSource).toEqual(PLACE);
    expect(knectaValue(body.fragment, 'source_keys')).toBeUndefined();
    await waitFor(() => expect(button('Save')).toBeEnabled());
    await user.click(button('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(api.to('POST elements/from-query')[0].body).toEqual({ sql: SQL, name: 'typed_name', primaryKey: ['id'], datasetSource: PLACE });
  }, 40000);
});

it('says what to do when the tables are not in Unity Catalog, or no warehouse runs', () => {
  const unity = new ApiError('x', 422, 'SOURCE_NOT_DISCOVERABLE', { reason: 'unity_catalog_required' });
  for (const chosen of [true, false]) {
    expect(queryTestErrorMessage(unity, chosen)).toMatch(/only from Unity Catalog/);
    expect(queryDraftErrorMessage(unity, chosen)).toMatch(/only from Unity Catalog/);
    expect(queryDraftErrorMessage(new ApiError('x', 503, 'CATALOG_UNAVAILABLE', { reason: 'no_warehouse' }), chosen)).toMatch(/SQL warehouse of the connection is not running/);
  }
});

describe('errors about the connection the person chose', () => {
  const NAMING = 'Naming a connection needs the permission connections:read';
  const MISSING = 'Connection with ID c9 not found';
  it.each([
    [403, 'FORBIDDEN', undefined, NAMING, /permission to read the connection you chose/],
    [404, 'NOT_FOUND', undefined, MISSING, /The connection you chose was not found/],
    [422, 'SOURCE_NOT_DISCOVERABLE', { reason: 'not_tested' }, 'x', /The connection you chose has not passed a test/],
    [422, 'SOURCE_NOT_DISCOVERABLE', { reason: 'no_discovery' }, 'x', /cannot list the tables of the connection you chose/],
  ])('%s %s: in the test, the AI and the save', async (status, code, details, message, words) => {
    const err = new ApiError(message, status, code, details);
    expect(queryTestErrorMessage(err, true)).toMatch(words);
    expect(queryDraftErrorMessage(err, true)).toMatch(words);
    expect((inWords(err, true) as Error).message).toMatch(words);
    expect((inWords(err, true) as Error).message).toMatch(/Nothing was saved\.$/);
    // For a connection of the model the words stay
    expect(queryTestErrorMessage(err)).not.toMatch(/you chose/);

    const user = setup();
    serve({ ...routes, 'POST dataset-queries/test': () => fail(status, code, details, message) });
    open();
    await toSourceStep(user);
    await chooseOther(user);
    write(SQL);
    await user.click(button('Test query'));
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(next()).toBeDisabled();
  }, 20000);

  it('says it for the check and the save in the dataset step', async () => {
    const user = setup();
    const refused: Route = () => fail(404, 'NOT_FOUND', undefined, MISSING);
    let deleted = true;
    serve({ ...routes, 'POST elements/check': (c) => (deleted ? refused(c) : routes['POST elements/check'](c)), 'POST elements/from-query': refused });
    open();
    await toSourceStep(user);
    await chooseOther(user);
    write(SQL);
    await test(user);
    await toDataset(user);
    await user.click(button('Check'));
    expect((await screen.findAllByText(/The connection you chose was not found/)).length).toBeGreaterThan(0);
    deleted = false;
    await user.click(button('Save'));
    expect(await screen.findByText(/The connection you chose was not found.*Nothing was saved\./)).toBeInTheDocument();
  }, 30000);

  it('leaves other errors as they are', () => {
    expect(chosenConnectionMessage(new ApiError('x', 403, 'QUERY_DATASETS_DISABLED'))).toBeNull();
    expect(chosenConnectionMessage(new ApiError('x', 409, 'MODEL_VERSION_STALE'))).toBeNull();
    expect(chosenConnectionMessage(new Error('x'))).toBeNull();
  });
});

describe('what a request says about where a query runs', () => {
  const place = { connectionId: 'c9', connectionName: 'Shipping', databaseName: 'shipping', choice: PLACE };
  const shop = { ...SHOP, choice: { sourceKey: 'shop' } };
  const ops = { ...OPS, choice: { sourceKey: 'ops' } };
  it('is the keys of the model or the chosen connection, never both', () => {
    expect(querySourceBody(null)).toEqual({});
    expect(querySourceBody(SOURCE)).toEqual({});
    expect(querySourceBody(shop)).toEqual({ sourceKeys: ['shop'] });
    expect(querySourceBody({ ...shop, also: [ops] })).toEqual({ sourceKeys: ['shop', 'ops'] });
    expect(querySourceBody(place)).toEqual({ datasetSource: PLACE });
    expect([isNewToModel(place), isNewToModel(shop), isNewToModel(SOURCE), isNewToModel(null)]).toEqual([true, false, false, false]);
  });
  it('finds the source of the model that is the same place', () => {
    expect(asSourceOfModel({ ...place, connectionId: 'c2', databaseName: 'OPS' }, [shop, ops])).toBe(ops);
    expect(asSourceOfModel(place, [shop, ops])).toBe(place);
    expect(sameSource({ ...shop, also: [ops] }, shop)).toBe(true);
    expect(sameSource(place, { ...place, databaseName: 'archive' })).toBe(false);
  });
  it('takes the old source out of a dataset whose query now reads a new connection', () => {
    const first = datasetFromQuery(SQL, passed().columns, null, ['shop']);
    const again = datasetFromQuery(SQL, passed().columns, first, []);
    expect(knectaValue(again, 'source_keys')).toBeUndefined();
    expect(knectaValue(again, 'source_kind')).toBeUndefined();
    expect(knectaValue(first, 'source_keys')).toEqual(['shop']);
  });
});

describe('on a phone (390 px)', () => {
  it('shows both steps full screen, with a Back of 44 px that comes before the text of the step', async () => {
    restore = mockViewportWidth(390);
    const user = setup();
    serve(routes);
    open();
    await toSourceStep(user);
    expect((await sourceStep()).className).toContain('MuiDialog-paperFullScreen');
    await chooseOther(user);
    const dialog = screen.getByRole('dialog', { name: 'New dataset from a query' });
    expect(dialog.className).toContain('MuiDialog-paperFullScreen');
    expect(within(dialog).getByRole('button', { name: 'Back' })).toHaveStyle({ minHeight: '44px' });
  }, 20000);
});
