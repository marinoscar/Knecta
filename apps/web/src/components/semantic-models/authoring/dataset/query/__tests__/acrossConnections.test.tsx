/**
 * #676 (mock 05): a dataset query over two or more connections of the model.
 * "+ Connection" adds a source chip; the query is then DuckDB SQL over
 * `<source>.<schema>.<table>`, every request names all the sources, the result
 * says what was read of each table and how long the join took, and the saved
 * dataset shows every connection. With one connection nothing changes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

// CodeMirror measures text, which jsdom cannot: an editable textarea stands in.
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { server } from '../../../../../../__tests__/mocks/server';
import { render } from '../../../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../../../__tests__/utils/viewport';
import type { QueryTestResult } from '../../../../../../services/semanticModelDatasetQueries';
import type { SchemaDrift } from '../../../../../../services/semanticModelRegeneration';
import type { SemanticModelSource } from '../../../../../../types';
import { DatasetSource, datasetSourceOf } from '../../../../../ontologies/DatasetSource';
import { datasetSourceLabel, sourceKeysOfDataset } from '../../../../modelSources';
import { SchemaDriftDialog } from '../../../../regeneration/SchemaDriftDialog';
import { knectaValue, setKnectaValue } from '../../../../review/datasetDocument';
import { AddDatasetFlow } from '../../AddDatasetFlow';
import { DatasetEditor } from '../../DatasetEditor';
import { MODEL, SOURCE, VERSION, button, detail, field, makeDocument, ok, pick, row, serve, top, type Route } from '../../__tests__/datasetKit';
import { modelSourceOfDataset, sourceKeysOf, tableNameIn } from '../../modelSource';
import { QueryTestPanel } from '../QueryTestPanel';
import { datasetFromQuery, readNameOf } from '../queryDataset';
import { checkSentence, inconclusiveSentence, inputRowCapNote, problemSentence } from '../queryProblems';
import { passed } from './queryKit';

const setup = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });
const SALES: SemanticModelSource = { key: 'sales', connectionId: 'c1', connectionName: 'Warehouse', dbType: 'postgresql', databaseName: 'retail' };
/** A key with a hyphen: a query writes it with `_`. */
const OPS: SemanticModelSource = { key: 'ops-eu', connectionId: 'c2', connectionName: 'Operations', dbType: 'snowflake', databaseName: 'OPS' };
const LAKE: SemanticModelSource = { key: 'lake', connectionId: 'c3', connectionName: 'Lake', dbType: 's3', databaseName: 'files' };

const SQL = 'SELECT c.id, a.owner FROM sales.public.customers c LEFT JOIN ops_eu.crm.accounts a ON a.customer_id = c.id';

/** The answer of a test over two connections: each table read on its own, then the join. */
const across = (over: Partial<QueryTestResult> = {}): QueryTestResult =>
  passed({
    columns: [
      { name: 'id', dataType: 'integer' },
      { name: 'owner', dataType: 'varchar' },
    ],
    reads: [
      { sourceKey: 'sales', database: 'retail', schema: 'public', table: 'customers' },
      { sourceKey: 'ops-eu', database: 'OPS', schema: 'crm', table: 'accounts' },
    ],
    rows: [[1042, 'ROW-VALUE-OWNER']],
    rowCount: 1284,
    durationMs: 2100,
    readOnlySession: 'not_offered',
    inputs: [
      { sourceKey: 'sales', table: 'public.customers', rows: 1284, durationMs: 400 },
      { sourceKey: 'ops-eu', table: 'crm.accounts', rows: 1310, durationMs: 1500 },
    ],
    joinMs: 200,
    ...over,
  });

const tooLarge = (): QueryTestResult =>
  across({
    status: 'inconclusive',
    checks: [
      { name: 'read_only', outcome: 'passed' },
      { name: 'tables_exist', outcome: 'passed' },
      { name: 'runs', outcome: 'inconclusive', code: 'input_too_large' },
      { name: 'column_names', outcome: 'not_run' },
    ],
    problems: [{ code: 'input_too_large', table: 'ops_eu.crm.accounts' }],
    columns: [],
    rows: [],
    rowCount: null,
    inputs: undefined,
    joinMs: undefined,
  });

function open(sources: SemanticModelSource[] = [SALES, OPS]) {
  const spies = { onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() };
  render(<AddDatasetFlow modelId={MODEL} modelVersion={VERSION} document={makeDocument()} modelName="Retail" source={{ ...SOURCE, dbType: 'postgresql' }} sources={sources} {...spies} />);
  return spies;
}

const editor = () => top().getAllByTestId('code')[0] as HTMLTextAreaElement;
const write = (sql: string) => fireEvent.change(editor(), { target: { value: sql } });
const next = () => button('Continue to the dataset');
const select = () => screen.queryByRole('combobox', { name: 'Connection the query reads' });
const chips = () => screen.queryByRole('list', { name: 'Connections the query reads' });
const note = () => screen.queryByRole('note');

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

async function addConnection(user: ReturnType<typeof setup>, name: RegExp) {
  await user.click(button('Connection'));
  await user.click(await screen.findByRole('menuitem', { name }));
  await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
}

async function toTwoConnections(user: ReturnType<typeof setup>) {
  await toQueryStep(user);
  await addConnection(user, /Operations/);
}

const created: Route = (call) =>
  ok({
    modelVersion: VERSION + 1,
    element: row('dataset', call.body.name),
    fields: ['id', 'owner'].map((f) => row('field', `${call.body.name}.${f}`)),
    relationships: [],
    fragment: { name: call.body.name, source: call.body.sql, primary_key: call.body.primaryKey, fields: [] },
    warnings: [],
    check: { status: 'passed', reasonCode: null, evidence: {} },
  });

describe('"+ Connection": the connections a query reads', () => {
  it('adds a connection of the model as a chip, and removes it down to one', async () => {
    const user = setup();
    serve();
    open([SALES, OPS, LAKE]);
    await toQueryStep(user);
    // One connection: as before, a choice of one, and no note
    expect(select()).toHaveTextContent('Warehouse');
    expect(chips()).not.toBeInTheDocument();
    expect(note()).not.toBeInTheDocument();

    // Only connections of the model that the query does not read yet are offered
    await user.click(button('Connection'));
    const menu = within(await screen.findByRole('menu', { name: 'Add a connection of the model' }));
    expect(menu.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([expect.stringContaining('Operations'), expect.stringContaining('Lake')]);
    await user.click(menu.getByRole('menuitem', { name: /Operations/ }));

    const list = within(await screen.findByRole('list', { name: 'Connections the query reads' }));
    expect(list.getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Warehouse · PostgreSQL', 'Operations · Snowflake']);
    expect(select()).not.toBeInTheDocument();

    await addConnection(user, /Lake/);
    expect(within(chips()!).getAllByRole('listitem')).toHaveLength(3);
    // Every connection of the model is read: nothing is left to add
    expect(button('Connection')).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Remove Warehouse' }));
    expect(within(chips()!).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Operations · Snowflake', 'Lake · Amazon S3']);
    await user.click(screen.getByRole('button', { name: 'Remove Lake' }));
    // Down to one: the choice of one connection is back, on the one that is left
    expect(chips()).not.toBeInTheDocument();
    expect(select()).toHaveTextContent('Operations');
    expect(note()).not.toBeInTheDocument();
    expect(button('Connection')).toBeEnabled();
  }, 20000);

  it('offers nothing to add in a model with one connection, and sends no source', async () => {
    const user = setup();
    const api = serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open([SALES]);
    await toQueryStep(user, false);
    expect(button('Connection')).toBeDisabled();
    expect(select()).not.toBeInTheDocument();
    expect(chips()).not.toBeInTheDocument();
    expect(note()).not.toBeInTheDocument();
    expect(screen.getByText('PostgreSQL SQL · one SELECT')).toBeInTheDocument();
    write('SELECT 1 AS id');
    await user.click(button('Test query'));
    await waitFor(() => expect(next()).toBeEnabled());
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: 'SELECT 1 AS id' });
    // No figures per connection for a query the database ran itself
    expect(screen.queryByRole('list', { name: 'Rows read per connection' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Joined in Knecta/)).not.toBeInTheDocument();
  });

  it('with one of several connections chosen, sends that one as before', async () => {
    const user = setup();
    const api = serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open();
    await toQueryStep(user);
    write('SELECT 1 AS id');
    await user.click(button('Test query'));
    await waitFor(() => expect(next()).toBeEnabled());
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: 'SELECT 1 AS id', sourceKeys: ['sales'] });
    expect(screen.getByText('PostgreSQL SQL · one SELECT')).toBeInTheDocument();
  });

  it('says what two connections mean: DuckDB SQL, prefixed tables, read-only, the row limit, only inside Knecta', async () => {
    const user = setup();
    serve();
    open();
    await toTwoConnections(user);
    const text = note()!.textContent ?? '';
    expect(text).toContain('Two connections: the query runs in Knecta.');
    expect(text).toContain('DuckDB SQL');
    expect(text).toContain('start each table with its source, such as sales.schema.table');
    expect(text).toContain('Knecta reads each table on its own connection, read-only, and joins the rows itself.');
    // No test answered the limit yet: no number is said
    expect(text).toContain('A table with more rows than the limit an administrator sets is not read, and the query then does not run.');
    expect(text).not.toMatch(/10,000/);
    expect(text).toContain('works only inside Knecta: the export keeps the query, but other tools cannot run it.');
    expect(screen.getByText('DuckDB SQL · one SELECT')).toBeInTheDocument();
  });

  it('takes back a passed test when a connection is added', async () => {
    const user = setup();
    const api = serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open();
    await toQueryStep(user);
    write('SELECT 1 AS id');
    await user.click(button('Test query'));
    await waitFor(() => expect(next()).toBeEnabled());
    await addConnection(user, /Operations/);
    expect(next()).toBeDisabled();
    expect(screen.queryByText('ROW-VALUE-GOLD')).not.toBeInTheDocument();
    await user.click(button('Test query'));
    await waitFor(() => expect(api.to('POST dataset-queries/test')).toHaveLength(2));
    expect(api.to('POST dataset-queries/test')[1].body).toEqual({ sql: 'SELECT 1 AS id', sourceKeys: ['sales', 'ops-eu'] });
  }, 20000);
});

describe('"Insert a table" with several connections', () => {
  const tables: Route = (call) =>
    ok({
      schemas: [{ name: 'crm', inModel: false }],
      schema: 'crm',
      items: [{ schema: 'crm', table: call.query.get('sourceKey') === 'ops-eu' ? 'accounts' : 'customers', type: 'BASE TABLE', rowCountEstimate: 10 }],
      total: 1,
    });

  it('asks for the connection first and inserts the name with its source in front', async () => {
    const user = setup();
    const api = serve({ 'GET tables/available': tables });
    open();
    await toTwoConnections(user);
    await user.click(button('Insert a table'));
    const menu = within(await screen.findByRole('menu', { name: 'Connection of the table' }));
    expect(menu.getAllByRole('menuitem')).toHaveLength(2);
    expect(menu.getByRole('menuitem', { name: /A table of Operations/ })).toHaveTextContent('ops_eu.schema.table');
    await user.click(menu.getByRole('menuitem', { name: /A table of Operations/ }));
    await user.click(await screen.findByRole('radio', { name: /accounts/ }));
    expect(api.to('GET tables/available')[0].query.get('sourceKey')).toBe('ops-eu');
    await user.click(button('Insert'));
    // The source key, with `-` as `_`; no database: the source says it
    await waitFor(() => expect(editor().value).toBe('ops_eu.crm.accounts'));
  }, 20000);

  it('writes the database in front of the schema when the source does not fix one', async () => {
    const user = setup();
    // As the API answers for a source of a whole connection: the database it read, and that the source fixes none
    serve({ 'GET tables/available': (call) => ok({ ...(tables(call) as { data: object }).data, database: 'OPS', databaseFixed: false }) });
    open();
    await toTwoConnections(user);
    await user.click(button('Insert a table'));
    await user.click(within(await screen.findByRole('menu', { name: 'Connection of the table' })).getByRole('menuitem', { name: /A table of Operations/ }));
    await user.click(await screen.findByRole('radio', { name: /accounts/ }));
    await user.click(button('Insert'));
    await waitFor(() => expect(editor().value).toBe('ops_eu.OPS.crm.accounts'));
  }, 20000);

  it('with one connection opens the tables at once and inserts the name as before', async () => {
    const user = setup();
    serve({ 'GET tables/available': tables });
    open([SALES]);
    await toQueryStep(user, false);
    await user.click(button('Insert a table'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await user.click(await screen.findByRole('radio', { name: /customers/ }));
    await user.click(button('Insert'));
    await waitFor(() => expect(editor().value).toBe('retail.crm.customers'));
  }, 20000);

  it('writes a table by the rule of the API', () => {
    const ops = { connectionId: 'c2', connectionName: 'Operations', databaseName: 'OPS', key: 'ops-eu' };
    expect(tableNameIn(ops, { schema: 'crm', table: 'accounts' }, true)).toBe('ops_eu.crm.accounts');
    expect(tableNameIn(ops, { schema: 'crm', table: 'accounts' }, false)).toBe('OPS.crm.accounts');
    expect(tableNameIn({ ...SOURCE }, { schema: 'public', table: 'orders' }, false)).toBe('retail.public.orders');
    // `GET tables/available`: a source that fixes its database never has it written; one that does not, has
    const table = { schema: 'crm', table: 'accounts' };
    expect(tableNameIn(ops, table, true, { database: 'OPS', databaseFixed: true })).toBe('ops_eu.crm.accounts');
    expect(tableNameIn(ops, table, true, { database: 'OPS', databaseFixed: false })).toBe('ops_eu.OPS.crm.accounts');
    expect(tableNameIn(ops, table, true, { database: '', databaseFixed: false })).toBe('ops_eu.crm.accounts');
    expect(tableNameIn(ops, table, true, { database: 'OPS' })).toBe('ops_eu.crm.accounts');
    expect(tableNameIn(ops, table, false, { database: 'OTHER', databaseFixed: false })).toBe('OPS.crm.accounts');
  });
});

describe('the result of a test over two connections', () => {
  it('names every source in the request, and shows the rows read per table and the join time', async () => {
    const user = setup();
    const api = serve({ 'POST dataset-queries/test': () => ok(across()) });
    open();
    await toTwoConnections(user);
    write(SQL);
    await user.click(button('Test query'));
    await waitFor(() => expect(next()).toBeEnabled());
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: SQL, sourceKeys: ['sales', 'ops-eu'] });

    const figures = within(screen.getByRole('list', { name: 'Rows read per connection' })).getAllByRole('listitem').map((i) => i.textContent);
    expect(figures).toEqual(['Warehouse · public.customers: 1,284 rows read in 0.4 s', 'Operations · crm.accounts: 1,310 rows read in 1.5 s', 'Joined in Knecta in 0.2 s']);
    // The tables as the query writes them
    const reads = within(screen.getByRole('list', { name: 'Tables the query reads' }));
    expect(reads.getByText('sales.public.customers')).toBeInTheDocument();
    expect(reads.getByText('ops_eu.crm.accounts')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('The query runs and only reads, on both connections.');

    await user.click(screen.getByRole('tab', { name: /Checks/ }));
    expect(screen.getByText('Knecta read each table on its own connection, read-only, and ran the query itself.')).toBeInTheDocument();
  }, 20000);

  it('shows a table over the row limit as a check that could not run, never as a fault of the query', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(tooLarge()) });
    open();
    await toTwoConnections(user);
    write(SQL);
    await user.click(button('Test query'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The query could not be tested. The table ops_eu.crm.accounts has more rows than Knecta reads from one table');
    expect(alert).toHaveTextContent('Nothing ran, so nothing says your query is wrong.');
    expect(alert).toHaveTextContent('Read fewer or smaller tables in the query, or filter the rows upstream, in a view on the connection.');
    expect(screen.queryByText('The query did not pass the test')).not.toBeInTheDocument();
    expect(screen.queryByText(/test it again/)).not.toBeInTheDocument();
    expect(screen.getAllByText('Could not be tested').length).toBeGreaterThan(0);
    // The check itself says the same, as "could not be checked"
    const runs = screen.getByText('Runs on the database').closest('li')!;
    expect(runs).toHaveTextContent('Could not be checked. The table ops_eu.crm.accounts has more rows');
    expect(within(runs).getByText('Could not be checked', { selector: '.MuiChip-label' })).toBeInTheDocument();
    expect(next()).toBeDisabled();
    // Testing again is still possible, once the query reads less
    expect(button('Test query')).toBeEnabled();
  }, 20000);

  it.each([
    [
      'input_type_not_supported',
      { table: 'ops_eu.crm.accounts', columnName: 'billing_period' },
      'The query could not be tested. The column billing_period of the table ops_eu.crm.accounts has a type or a value that Knecta cannot carry exactly into the join',
      'A column has a type Knecta cannot carry between connections. Leave it out or read a view that casts it, then test again.',
    ],
    [
      'permission_denied',
      { table: 'ops_eu.crm.accounts' },
      'The query could not be tested. The login of the connection can no longer read the table ops_eu.crm.accounts, or cannot tell whether it exists.',
      'The login of a connection may not read a table of the query. Ask for read access, then test again.',
    ],
  ])('says what stopped the test at a table (%s), and that nothing ran', async (code, at, sentence, hint) => {
    const user = setup();
    const stopped = { ...tooLarge(), problems: [{ code, ...at }] };
    stopped.checks = stopped.checks.map((c) => (c.name === 'runs' ? { ...c, code } : c));
    serve({ 'POST dataset-queries/test': () => ok(stopped) });
    open();
    await toTwoConnections(user);
    write(SQL);
    await user.click(button('Test query'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(sentence);
    expect(alert).toHaveTextContent('so nothing says your query is wrong.');
    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(screen.queryByText('The query did not pass the test')).not.toBeInTheDocument();
    expect(screen.queryByText(/test it again/)).not.toBeInTheDocument();
    expect(screen.getByText('Runs on the database').closest('li')!).toHaveTextContent(`Could not be checked. ${sentence.replace('The query could not be tested. ', '')}`);
    expect(next()).toBeDisabled();
    expect(button('Test query')).toBeEnabled();
  }, 20000);

  it('says the row limit the test answered, in the sentence and in the note, and keeps it while the query is edited', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok({ ...tooLarge(), inputRowCap: 25000 }) });
    open();
    await toTwoConnections(user);
    write(SQL);
    await user.click(button('Test query'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The table ops_eu.crm.accounts has more rows than Knecta reads from one table for a query over several connections (25,000). Nothing ran');
    expect(screen.getByText('Runs on the database').closest('li')!).toHaveTextContent('for a query over several connections (25,000).');
    expect(note()).toHaveTextContent('A table with more than 25,000 rows is not read, and the query then does not run.');
    write(`${SQL} `);
    expect(note()).toHaveTextContent('A table with more than 25,000 rows is not read');
    expect(document.body.textContent).not.toMatch(/unless an administrator changed the limit/);
  }, 20000);

  it('says no number when the answer has none', () => {
    const p = { code: 'input_too_large', table: 'ops_eu.crm.accounts' };
    expect(problemSentence(p, SQL)).toBe(
      'The table ops_eu.crm.accounts has more rows than Knecta reads from one table for a query over several connections. Nothing ran, so nothing says your query is wrong. Read fewer or smaller tables in the query, or filter the rows upstream, in a view on the connection.',
    );
    expect(problemSentence(p, SQL, 10000)).toContain('for a query over several connections (10,000). Nothing ran');
    expect(inconclusiveSentence({ ...tooLarge(), inputRowCap: 500 })).toContain('(500)');
    expect(inputRowCapNote(0)).toBe(inputRowCapNote());
  });

  it('says the same in words without a table name', () => {
    const result = { ...tooLarge(), problems: [] };
    expect(inconclusiveSentence(result)).toContain('A table of the query has more rows than Knecta reads');
    expect(checkSentence(result.checks[2], result)).toContain('Could not be checked. A table of the query has more rows');
    // Any other reason keeps its sentence
    expect(inconclusiveSentence({ ...result, checks: [{ name: 'runs', outcome: 'inconclusive', code: 'timeout' }] })).toBe(
      'The query could not be tested. The database did not answer in time. Nothing says it is wrong: test it again.',
    );
  });

  it('draws the figures in the panel only when the answer has them', () => {
    const { rerender } = render(<QueryTestPanel result={across()} sql={SQL} connectionName={null} sourceNames={{ sales: 'Warehouse' }} />);
    // A key without a name is shown as it is
    expect(screen.getByRole('list', { name: 'Rows read per connection' })).toHaveTextContent('ops-eu · crm.accounts: 1,310 rows read in 1.5 s');
    rerender(<QueryTestPanel result={passed()} sql={SQL} connectionName="Warehouse" />);
    expect(screen.queryByRole('list', { name: 'Rows read per connection' })).not.toBeInTheDocument();
  });
});

describe('why a name is no table of the model, in a query over several connections', () => {
  it.each([
    ['source_missing', 'public.customers', 'The table public.customers does not start with a connection of this query. With several connections, write each table as source.schema.table, the source as it is in "Insert a table".'],
    ['source_not_chosen', 'lake.raw.events', 'The table lake.raw.events is on a connection this query does not read. Add that connection with "+ Connection", or take the table out of the query.'],
    ['not_a_table', "read_csv('s3://bucket/x.csv')", "read_csv('s3://bucket/x.csv') is not a table of a connection of this query. A query over several connections reads tables only: write source.schema.table, not a file, an address or a function."],
    ['table_as_column', 'accounts', 'The table accounts stands where a column is read. Name the columns you need, such as alias.column, not the whole table.'],
  ])('%s', (reason, table, sentence) => {
    expect(problemSentence({ code: 'unknown_table', table, reason }, SQL)).toBe(sentence);
  });

  it('adds the name the API suggests, and keeps the sentence of a query over one connection', () => {
    expect(problemSentence({ code: 'unknown_table', table: 'public.customers', reason: 'source_missing', suggestion: 'sales.public.customers' }, SQL)).toMatch(/Did you mean sales\.public\.customers\?$/);
    expect(problemSentence({ code: 'unknown_table', table: 'public.custmers', suggestion: 'public.customers' }, SQL)).toBe('The table public.custmers was not found. Write it with its schema. Did you mean public.customers?');
    expect(problemSentence({ code: 'unknown_table', table: 'x.y' }, SQL)).toBe('The table x.y was not found. Write it with its schema.');
  });

  it('shows the reason on the failed test, at its line', async () => {
    const user = setup();
    serve({
      'POST dataset-queries/test': () =>
        ok(
          across({
            status: 'failed',
            checks: [
              { name: 'read_only', outcome: 'passed' },
              { name: 'tables_exist', outcome: 'failed', code: 'unknown_table' },
              { name: 'runs', outcome: 'not_run' },
              { name: 'column_names', outcome: 'not_run' },
            ],
            problems: [{ code: 'unknown_table', line: 1, column: 30, table: 'lake.raw.events', reason: 'source_not_chosen' }],
            columns: [],
            rows: [],
            inputs: undefined,
            joinMs: undefined,
          }),
        ),
    });
    open([SALES, OPS, LAKE]);
    await toTwoConnections(user);
    write(SQL);
    await user.click(button('Test query'));
    const problems = within(await screen.findByRole('list', { name: 'Problems of the query' }));
    expect(problems.getByText('Line 1')).toBeInTheDocument();
    expect(problems.getByText(/The table lake\.raw\.events is on a connection this query does not read\. Add that connection with "\+ Connection"/)).toBeInTheDocument();
    expect(next()).toBeDisabled();
  }, 20000);
});

describe('Ask AI over two connections', () => {
  it('sends the chosen sources, and nothing else changes', async () => {
    const user = setup();
    const api = serve({
      'POST dataset-queries/draft': () =>
        ok({ sql: SQL, explanation: 'Joins customers to accounts.', reads: across().reads, changed: [], problems: [], traceId: 't' }),
    });
    open();
    await toTwoConnections(user);
    await user.click(button('Ask AI'));
    fireEvent.change(screen.getByLabelText('Ask for a query or a change'), { target: { value: 'customers with their account owner' } });
    await user.click(button('Send to the AI'));
    await waitFor(() => expect(editor().value).toBe(SQL));
    expect(api.to('POST dataset-queries/draft')[0].body).toEqual({ request: 'customers with their account owner', sourceKeys: ['sales', 'ops-eu'] });
    // The tables the draft reads, as the query writes them
    expect(within(screen.getAllByRole('list', { name: 'Tables the query reads' })[0]).getByText('ops_eu.crm.accounts')).toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  }, 20000);
});

describe('saving a dataset whose query reads two connections', () => {
  it('names both sources in the check and in the save', async () => {
    const user = setup();
    const api = serve({
      'POST dataset-queries/test': () => ok(across()),
      'POST elements/check': () => ok({ valid: true, problems: [], documentProblems: [], warnings: [], check: { status: 'passed', reasonCode: null, evidence: {} } }),
      'POST elements/from-query': created,
    });
    const spies = open();
    await toTwoConnections(user);
    write(SQL);
    await user.click(button('Test query'));
    await waitFor(() => expect(next()).toBeEnabled());
    await user.click(next());
    await screen.findByRole('heading', { name: 'New dataset' });

    // Step 2 shows every connection, "Query", and that Knecta joins
    const source = within(screen.getByRole('region', { name: 'Source' }));
    expect(source.getByText('Query')).toBeInTheDocument();
    expect(source.getByText('Warehouse · PostgreSQL + Operations · Snowflake · joined in Knecta')).toBeInTheDocument();
    expect(source.getByRole('note')).toHaveTextContent('DuckDB SQL over 2 connections.');
    expect(within(source.getByRole('list', { name: 'Tables the query reads' })).getByText('ops_eu.crm.accounts')).toBeInTheDocument();

    fireEvent.change(top().getByLabelText(/^Name/), { target: { value: 'customers_360' } });
    await pick(user, /Primary key/, 'id');
    await user.click(button('Check'));
    await waitFor(() => expect(api.to('POST elements/check').length).toBeGreaterThan(0));
    const { fragment } = api.to('POST elements/check')[0].body;
    expect(knectaValue(fragment, 'source_kind')).toBe('query');
    expect(knectaValue(fragment, 'source_keys')).toEqual(['sales', 'ops-eu']);

    await waitFor(() => expect(button('Save')).toBeEnabled());
    await user.click(button('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(api.to('POST elements/from-query')[0].body).toEqual({ sql: SQL, name: 'customers_360', primaryKey: ['id'], sourceKeys: ['sales', 'ops-eu'] });
  }, 30000);
});

// ------------------------------------------------------------------ the saved dataset

const stored = (keys: string[]) => {
  const dataset: Record<string, unknown> = { name: 'customers_360', source: SQL, primary_key: ['id'], fields: ['id', 'owner'].map((f) => field(f)) };
  setKnectaValue(dataset, 'source_kind', 'query');
  setKnectaValue(dataset, 'source_keys', keys);
  return dataset;
};

describe('a saved dataset whose query reads two connections', () => {
  const ALL = [SALES, OPS, LAKE];

  it('is on each of its connections, in words and for the filter of the Datasets tab', () => {
    expect(datasetSourceLabel(stored(['sales', 'ops-eu']), ALL)).toBe('Warehouse + Operations');
    expect(sourceKeysOfDataset(stored(['sales', 'ops-eu']), ALL)).toEqual(['sales', 'ops-eu']);
    // A query over one connection, and a table, as before
    expect(datasetSourceLabel(stored(['ops-eu']), ALL)).toBe('Operations');
    expect(sourceKeysOfDataset(stored(['ops-eu']), ALL)).toEqual(['ops-eu']);
    expect(datasetSourceLabel({ source: 'retail.public.a' }, ALL)).toBe('Warehouse');
    expect(datasetSourceLabel({ source: 'public.a' }, ALL)).toBe('Not known');
    expect(sourceKeysOfDataset({ source: 'public.a' }, ALL)).toEqual([]);
    // One source: nothing is said
    expect(datasetSourceLabel(stored(['sales', 'ops-eu']), [SALES])).toBeNull();
  });

  it('opens in the editor with all its connections, and a request about it names them', () => {
    const source = modelSourceOfDataset(stored(['sales', 'ops-eu']), ALL);
    expect(source?.connectionName).toBe('Warehouse');
    expect(source?.also?.map((s) => s.connectionName)).toEqual(['Operations']);
    expect(sourceKeysOf(source)).toEqual({ sourceKeys: ['sales', 'ops-eu'] });
    // A source that is gone from the model: the query cannot be run, and nothing is guessed
    expect(modelSourceOfDataset(stored(['sales', 'gone']), ALL)).toBeNull();
    // One connection, as before
    expect(sourceKeysOf(modelSourceOfDataset(stored(['ops-eu']), ALL))).toEqual({ sourceKeys: ['ops-eu'] });
    expect(sourceKeysOf({ ...SOURCE })).toEqual({});
  });

  it('keeps the sources of the dataset the query step makes', () => {
    expect(knectaValue(datasetFromQuery(SQL, across().columns, null, ['sales', 'ops-eu']), 'source_keys')).toEqual(['sales', 'ops-eu']);
    expect(knectaValue(datasetFromQuery(SQL, across().columns, null, 'sales'), 'source_keys')).toEqual(['sales']);
    const plain = datasetFromQuery(SQL, across().columns, null, []);
    expect(knectaValue(plain, 'source_kind')).toBeUndefined();
    expect(readNameOf(across().reads[1], true)).toBe('ops_eu.crm.accounts');
    expect(readNameOf(across().reads[1], true, () => false)).toBe('ops_eu.OPS.crm.accounts');
    expect(readNameOf(across().reads[1], false)).toBe('OPS.crm.accounts');
  });

  it('shows both connections in its editor, tests on both, and does not offer another connection', async () => {
    const user = setup();
    const element = row('dataset', 'customers_360', { reviewStatus: 'accepted' });
    const fragment = stored(['sales', 'ops-eu']);
    const api = serve({ 'GET elements/id-customers_360': detail(element, fragment, VERSION), 'POST dataset-queries/test': () => ok(across()) });
    const document = { semantic_model: [{ name: 'retail', datasets: [fragment], relationships: [] }] };
    render(
      <DatasetEditor modelId={MODEL} modelVersion={VERSION} document={document} source={modelSourceOfDataset(fragment, ALL)} opened={{ element, fragment }} canWrite onSaved={vi.fn()} onClose={vi.fn()} onReload={vi.fn()} />,
    );
    const source = within(await screen.findByRole('region', { name: 'Source' }));
    expect(source.getByText('Query')).toBeInTheDocument();
    expect(source.getByText('Warehouse · PostgreSQL + Operations · Snowflake · joined in Knecta')).toBeInTheDocument();
    await user.click(source.getByRole('button', { name: 'Test query' }));
    await waitFor(() => expect(api.to('POST dataset-queries/test')).toHaveLength(1));
    expect(api.to('POST dataset-queries/test')[0].body).toEqual({ sql: SQL, sourceKeys: ['sales', 'ops-eu'] });
    expect(await source.findByRole('list', { name: 'Rows read per connection' })).toHaveTextContent('Operations · crm.accounts: 1,310 rows read in 1.5 s');

    // "Edit query": the connections of the stored dataset, as chips that stay
    await user.click(source.getByRole('button', { name: 'Edit query' }));
    await screen.findByRole('heading', { name: 'Edit the query of customers_360' });
    expect(within(screen.getByRole('list', { name: 'Connections the query reads' })).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Warehouse · PostgreSQL', 'Operations · Snowflake']);
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument();
    expect(button('Connection')).toBeDisabled();
    expect(screen.getByText('DuckDB SQL · one SELECT')).toBeInTheDocument();
  }, 30000);

  it('names its connections in the ontology graph when the node says them', () => {
    const node = { sourceKind: 'query', source: '', sourceTables: '["sales.public.customers","ops_eu.crm.accounts"]', sourceKeys: ['sales', 'ops-eu'] };
    expect(datasetSourceOf(node)).toEqual({ kind: 'query', tables: ['sales.public.customers', 'ops_eu.crm.accounts'], sources: ['sales', 'ops-eu'] });
    const { unmount } = render(<DatasetSource properties={node} sourceNames={{ sales: 'Warehouse' }} />);
    expect(screen.getByText('Query')).toBeInTheDocument();
    expect(screen.getByText('Connections: Warehouse + ops-eu')).toBeInTheDocument();
    expect(screen.getByText(/Built from a query over several connections\./)).toBeInTheDocument();
    unmount();
    // One connection, or a node that names none: as before
    expect(datasetSourceOf({ sourceKind: 'query', sourceTables: ['public.customers'], sourceKeys: ['sales'] })).toEqual({ kind: 'query', tables: ['public.customers'] });
    render(<DatasetSource properties={{ sourceKind: 'query', sourceTables: ['public.customers'] }} />);
    expect(screen.getByText('Built from a query, not a table. The query is in the semantic model.')).toBeInTheDocument();
    expect(screen.queryByText(/^Connections:/)).not.toBeInTheDocument();
  });

  it('reads the Dataset node as `GET ontologies/:id/graph` returns it', () => {
    // Lists as lists, and no `sourceKey`: a query over several connections is on none of them
    const several = { ontologyId: 'o1', name: 'big_customers', label: '', source: '', sourceKind: 'query', sourceTables: ['main.sales.customers_raw', 'crm.public.accounts'], sourceKeys: ['main', 'crm'], description: '', primaryKey: ['id'], uniqueKeys: '[]' };
    expect(datasetSourceOf(several)).toEqual({ kind: 'query', tables: ['main.sales.customers_raw', 'crm.public.accounts'], sources: ['main', 'crm'] });
    render(<DatasetSource properties={several} sourceNames={{ main: 'Warehouse', crm: 'CRM' }} />);
    expect(screen.getByText('Connections: Warehouse + CRM')).toBeInTheDocument();
    // A query over one connection has no `sourceKeys` property at all (null is not stored), a table neither
    expect(datasetSourceOf({ name: 'one', source: '', sourceKey: 'main', sourceKind: 'query', sourceTables: ['sales.orders'] })).toEqual({ kind: 'query', tables: ['sales.orders'] });
    expect(datasetSourceOf({ name: 'orders', source: 'sales.orders', sourceKey: 'main' })).toEqual({ kind: 'table', source: 'sales.orders' });
  });

  it('has a group of its own in the schema changes, with its connections named', async () => {
    const drift: SchemaDrift = {
      semanticModelId: MODEL,
      modelVersion: VERSION,
      checkedAt: '2026-12-21T10:00:00Z',
      status: 'checked',
      schemas: [],
      newTables: [],
      removedTables: [],
      newColumns: [
        { sourceKind: 'query', sourceKeys: ['sales', 'ops-eu'], table: '', dataset: 'customers_360', column: 'stage', dataType: 'text' },
        { sourceKind: 'query', sourceKey: 'sales', table: '', dataset: 'order_names', column: 'channel', dataType: 'text' },
      ],
      removedColumns: [],
      changedTypes: [],
      inconclusiveTables: [],
      uncheckedFields: 0,
      counts: { newTables: 0, removedTables: 0, newColumns: 2, removedColumns: 0, changedTypes: 0 },
      sources: [
        { key: 'sales', status: 'checked' },
        { key: 'ops-eu', status: 'checked' },
      ],
    };
    server.use(http.get('*/api/semantic-models/:id/drift', () => HttpResponse.json({ data: drift })));
    render(<SchemaDriftDialog open modelId={MODEL} sources={[SALES, OPS]} canGenerate onClose={vi.fn()} onRegenerate={vi.fn()} />);
    const group = within(await screen.findByRole('region', { name: 'Queries over several connections' }));
    expect(group.getByText('customers_360.stage')).toBeInTheDocument();
    expect(group.getByText('Warehouse + Operations')).toBeInTheDocument();
    expect(group.queryByText('order_names.channel')).not.toBeInTheDocument();
    // A query over one connection stays with its connection; the other connection has no change
    expect(within(screen.getByRole('region', { name: 'Warehouse' })).getByText('order_names.channel')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Warehouse' })).queryByText('customers_360.stage')).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Operations' })).getByText('No changes found.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Connection not known' })).not.toBeInTheDocument();
  });

  it('names the connection of each table in the schema changes', async () => {
    const at = { sourceKind: 'query' as const, sourceKeys: ['sales', 'ops-eu'] };
    const drift: SchemaDrift = {
      semanticModelId: MODEL,
      modelVersion: VERSION,
      checkedAt: '2026-12-21T10:00:00Z',
      status: 'partial',
      schemas: [],
      newTables: [],
      // As the API answers: `sourceKeys` of the query, `sourceKey` of the table
      removedTables: [
        { ...at, sourceKey: 'ops-eu', dataset: 'customers_360', table: 'crm.accounts' },
        { sourceKind: 'query', sourceKey: 'sales', dataset: 'order_names', table: 'public.orders' },
      ],
      newColumns: [],
      removedColumns: [],
      changedTypes: [],
      inconclusiveTables: [
        { ...at, sourceKey: 'ops-eu', dataset: 'accounts_360', table: 'crm.events', reasonCode: 'input_too_large' },
        { ...at, dataset: 'slow_360', table: '', reasonCode: 'timeout' },
      ],
      uncheckedFields: 0,
      counts: { newTables: 0, removedTables: 2, newColumns: 0, removedColumns: 0, changedTypes: 0 },
      sources: [
        { key: 'sales', status: 'checked' },
        { key: 'ops-eu', status: 'checked' },
      ],
    };
    server.use(http.get('*/api/semantic-models/:id/drift', () => HttpResponse.json({ data: drift })));
    render(<SchemaDriftDialog open modelId={MODEL} sources={[SALES, OPS]} canGenerate onClose={vi.fn()} onRegenerate={vi.fn()} />);
    const group = within(await screen.findByRole('region', { name: 'Queries over several connections' }));
    const gone = group.getByText('crm.accounts').closest('li')!;
    expect(gone).toHaveTextContent('reads crm.accounts on Operations, which is gone. Its query fails until it is edited.');
    const large = group.getByText('crm.events').closest('li')!;
    expect(large).toHaveTextContent('Not checked: a table the query reads has more rows than Knecta reads for a query over several connections. The table is crm.events on Operations.');
    // A reason about no table names none
    expect(group.getByText('slow_360').closest('li')!).not.toHaveTextContent('The table is');
    // A query over one connection is in the group of its connection, which already says where the table is
    const own = within(screen.getByRole('region', { name: 'Warehouse' })).getByText('public.orders').closest('li')!;
    expect(own).toHaveTextContent('reads public.orders, which is gone.');
    expect(own).not.toHaveTextContent('on Warehouse');
  });
});

describe('two connections on a phone (390 px)', () => {
  let restore: () => void = () => undefined;
  afterEach(() => restore());

  /** The computed height, and (jsdom applies no `@media` rule) the phone value written as `min-width:0px`. */
  const tall = (el: HTMLElement) => {
    const found = [parseInt(getComputedStyle(el).minHeight, 10) || 0, parseInt(getComputedStyle(el).height, 10) || 0];
    const css = Array.from(window.document.querySelectorAll('style'))
      .flatMap((style) => Array.from(style.sheet?.cssRules ?? []))
      .map((rule) => rule.cssText);
    for (const text of css) {
      const rule = /^@media \(min-width:\s*0px\)\s*\{\s*([^{]+?)\s*\{([^}]*)\}/.exec(text);
      const value = rule && /min-height:\s*(\d+)px/.exec(rule[2]);
      // jsdom does not know every pseudo element MUI writes
      if (rule && value && !rule[1].includes('::') && el.matches(rule[1])) found.push(Number(value[1]));
    }
    const name = el.getAttribute('aria-label') ?? el.textContent;
    expect({ element: name, height: Math.max(...found) >= 44 }).toEqual({ element: name, height: true });
  };

  it('keeps 44 px targets on the chips and the menus, and shows the note and the figures', async () => {
    restore = mockViewportWidth(390);
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(across()) });
    open();
    await toQueryStep(user);
    tall(button('Connection'));
    await user.click(button('Connection'));
    tall(await screen.findByRole('menuitem', { name: /Operations/ }));
    await user.click(screen.getByRole('menuitem', { name: /Operations/ }));

    const list = await screen.findByRole('list', { name: 'Connections the query reads' });
    for (const chip of Array.from(list.querySelectorAll<HTMLElement>('.MuiChip-root'))) tall(chip);
    tall(screen.getByRole('button', { name: 'Remove Operations' }));
    tall(button('Connection'));
    tall(button('Insert a table'));
    expect(note()).toHaveTextContent('the query runs in Knecta');

    await user.click(button('Insert a table'));
    for (const item of await screen.findAllByRole('menuitem')) tall(item);
    await user.keyboard('{Escape}');

    write(SQL);
    await user.click(button('Test query'));
    expect(await screen.findByRole('list', { name: 'Rows read per connection' })).toHaveTextContent('Joined in Knecta in 0.2 s');
    // The rows as a list of cards, as on every phone screen of the step
    expect(screen.getByRole('list', { name: 'First rows of the result' })).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'First rows of the result' })).not.toBeInTheDocument();
  }, 30000);
});
