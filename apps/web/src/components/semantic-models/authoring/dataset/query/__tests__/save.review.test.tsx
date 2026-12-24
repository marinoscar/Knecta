/** Review tests of #672: saving a new query dataset, and what is lost when the flow is closed. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { mockAdminUser, render } from '../../../../../../__tests__/utils/test-utils';
import { AddDatasetFlow, type AddDatasetFlowProps } from '../../AddDatasetFlow';
import { MODEL, SOURCE, VERSION, button, fail, makeDocument, ok, pick, row, serve, top, type Reply, type Route } from '../../__tests__/datasetKit';
import { SQL, blocked, passed } from './queryKit';

const setup = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });
const PG = { ...SOURCE, dbType: 'postgresql' };
const spiesOf = () => ({ onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() });

/** The flow as its caller holds it: closing it unmounts it, and it can be opened again. */
function Harness({ spies, props }: { spies: ReturnType<typeof spiesOf>; props: Partial<AddDatasetFlowProps> }) {
  const [open, setOpen] = useState(true);
  const close = () => {
    spies.onClose();
    setOpen(false);
  };
  return (
    <>
      <button onClick={() => setOpen(true)}>harness open</button>
      {open && <AddDatasetFlow modelId={MODEL} modelVersion={VERSION} document={makeDocument()} modelName="Retail" source={PG} {...props} onSaved={spies.onSaved} onClose={close} onReload={spies.onReload} />}
    </>
  );
}

function open(props: Partial<AddDatasetFlowProps> = {}, admin = false) {
  const spies = spiesOf();
  const view = render(<Harness spies={spies} props={props} />, admin ? { wrapperOptions: { user: mockAdminUser } } : {});
  return { ...spies, view };
}

const editor = () => top().getAllByTestId('code')[0] as HTMLTextAreaElement;
const write = (sql: string) => fireEvent.change(editor(), { target: { value: sql } });
const next = () => button('Continue to the dataset');

async function toQueryStep(user: ReturnType<typeof setup>) {
  await user.click(await screen.findByRole('radio', { name: /From a query/ }));
  await user.click(button('Continue'));
  await screen.findByRole('heading', { name: 'New dataset from a query' });
}

async function testQuery(user: ReturnType<typeof setup>, sql = SQL) {
  write(sql);
  await user.click(button('Test query'));
}

async function toDatasetStep(user: ReturnType<typeof setup>) {
  await toQueryStep(user);
  await testQuery(user);
  await waitFor(() => expect(next()).toBeEnabled());
  await user.click(next());
  await screen.findByRole('heading', { name: 'New dataset' });
}

/** An answer held back until the test lets it go. */
function held(reply: () => Reply) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const route: Route = async () => {
    await gate;
    return reply();
  };
  return { route, release: () => act(async () => { release(); await new Promise((r) => setTimeout(r, 50)); }) };
}

const draft = (sql: string | null, over: object = {}) => ({ sql, explanation: 'An explanation.', reads: [], changed: [], problems: [], traceId: 't', ...over });

async function askAi(user: ReturnType<typeof setup>, text: string) {
  if (!screen.queryByLabelText('Ask for a query or a change')) await user.click(button('Ask AI'));
  fireEvent.change(screen.getByLabelText('Ask for a query or a change'), { target: { value: text } });
  await user.click(button('Send to the AI'));
}

const created = (over: object = {}): Route => (call) =>
  ok({
    modelVersion: VERSION + 1,
    element: row('dataset', call.body.name),
    fields: ['id', 'email', 'segment'].map((f) => row('field', `${call.body.name}.${f}`)),
    relationships: [],
    fragment: { name: call.body.name, source: call.body.sql, primary_key: call.body.primaryKey, fields: [] },
    warnings: [],
    check: { status: 'passed', reasonCode: null, evidence: {} },
    ...over,
  });

const name = () => top().getByLabelText(/^Name/) as HTMLInputElement;
const describeIt = (text: string) => fireEvent.change(top().getByLabelText(/^Description/), { target: { value: text } });

async function ready(user: ReturnType<typeof setup>) {
  await toDatasetStep(user);
  fireEvent.change(name(), { target: { value: 'customers_360' } });
  await pick(user, /Primary key/, 'id');
  await waitFor(() => expect(button('Save')).toBeEnabled());
}

const run = (routes: Record<string, Route>) => serve({ 'POST dataset-queries/test': () => ok(passed()), ...routes });

describe('a refused create', () => {
  it.each([
    [409, 'ELEMENT_EXISTS', undefined, /already has an element with this name/],
    [422, 'PRIMARY_KEY_REQUIRED', undefined, /needs a primary key\. Nothing was saved/],
    [422, 'PRIMARY_KEY_REQUIRED', { unknownColumns: ['nope'] }, /primary key names nope/],
    [422, 'QUERY_NOT_READ_ONLY', { problems: [{ code: 'writes_data', line: 1 }] }, /not one SELECT that only reads\. It did not pass/],
    [422, 'QUERY_TABLE_NOT_FOUND', { problems: [{ code: 'unknown_table' }] }, /A table the query names was not found/],
    [422, 'QUERY_FAILS', { problems: [{ code: 'query_failed' }] }, /The database could not run the query\. It did not pass/],
    [503, 'CONNECTION_UNAVAILABLE', undefined, /connection could not be reached.*nothing was saved/],
    [429, 'RATE_LIMITED', { retryAfterSeconds: 7 }, /Try again in 7 seconds\. Nothing was saved/],
    [403, 'QUERY_DATASETS_DISABLED', undefined, /switched off/],
  ] as const)('%i %s is said in words; nothing is stored and the step keeps the draft', async (status, code, details, words) => {
    const user = setup();
    const api = run({ 'POST elements/from-query': () => fail(status, code, details) });
    const spies = open();
    await ready(user);
    describeIt('kept');
    await user.click(button('Save'));
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(spies.onSaved).not.toHaveBeenCalled();
    expect(spies.onClose).not.toHaveBeenCalled();
    expect(api.writes()).toEqual(['POST elements/from-query']);
    expect(name().value).toBe('customers_360');
    expect(screen.getByRole('heading', { name: 'New dataset' })).toBeInTheDocument();
    // It can be tried again
    expect(button('Save')).toBeEnabled();
  });

  it('409 MODEL_VERSION_STALE says to reload, and Save is off until then', async () => {
    const user = setup();
    run({ 'POST elements/from-query': () => fail(409, 'MODEL_VERSION_STALE') });
    const spies = open();
    await ready(user);
    await user.click(button('Save'));
    expect(await screen.findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
    expect(spies.onSaved).not.toHaveBeenCalled();
  });
});

describe('the second write', () => {
  it.each([
    [409, 'MODEL_VERSION_STALE', /texts you wrote were not stored: Someone changed this model/],
    [500, 'INTERNAL_ERROR', /texts you wrote were not stored: INTERNAL_ERROR/],
  ] as const)('%i %s: reported as saved, with a warning', async (status, code, words) => {
    const user = setup();
    run({ 'POST elements/from-query': created(), 'PUT elements/id-customers_360': () => fail(status, code) });
    const spies = open();
    await ready(user);
    describeIt('One row per customer.');
    await user.click(button('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalledTimes(1));
    const outcome = spies.onSaved.mock.calls[0][0];
    expect(outcome.complete).toBe(false);
    expect(outcome.stored).toBe(true);
    expect(outcome.message).toMatch(/customers_360 (was )?saved/);
    expect(outcome.message).toMatch(words);
    expect(outcome.modelVersion).toBe(VERSION + 1);
  });

  it('is sent once for a double click on Save, after one create', async () => {
    const user = setup();
    const slow = held(() => ok({ modelVersion: VERSION + 1, element: row('dataset', 'customers_360'), fields: [], relationships: [], fragment: { name: 'customers_360', source: SQL }, warnings: [], check: { status: 'passed', reasonCode: null, evidence: {} } }));
    const api = run({ 'POST elements/from-query': slow.route });
    const spies = open();
    await ready(user);
    const save = button('Save');
    fireEvent.click(save);
    fireEvent.click(save);
    await slow.release();
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalledTimes(1));
    expect(api.to('POST elements/from-query')).toHaveLength(1);
  });

  it('a create whose check failed is reported with a warning', async () => {
    const user = setup();
    run({ 'POST elements/from-query': created({ check: { status: 'failed', reasonCode: 'KEY_NOT_UNIQUE', evidence: {} } }) });
    const spies = open();
    await ready(user);
    await user.click(button('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(spies.onSaved.mock.calls[0][0]).toMatchObject({ complete: false, message: expect.stringMatching(/Two rows of the result have the same primary key/) });
  });

  it('DEFECT: "Save and accept" accepts a dataset whose check failed when it was stored', async () => {
    const user = setup();
    const api = run({
      'POST elements/from-query': created({ element: row('dataset', 'customers_360', { checkStatus: 'failed' }), check: { status: 'failed', reasonCode: 'KEY_NOT_UNIQUE', evidence: {} } }),
      'POST elements/bulk': () => ok({ modelVersion: VERSION + 2, counts: {}, excluded: {} }),
    });
    const spies = open();
    await ready(user);
    await user.click(button('Check'));
    await waitFor(() => expect(button('Save and accept')).toBeEnabled());
    await user.click(button('Save and accept'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(api.to('POST elements/bulk')).toEqual([]);
    expect(spies.onSaved.mock.calls[0][0].accepted).toBe(false);
  });
});

describe('closing with work that is not stored', () => {
  const asked = () => waitFor(() => expect(screen.getByText('Discard your changes?')).toBeInTheDocument(), { timeout: 1000 });

  it('DEFECT: Cancel on the dataset step closes without asking, and the written query is lost', async () => {
    const user = setup();
    run({});
    open();
    await toDatasetStep(user);
    await user.click(button('Cancel'));
    await asked();
  });

  it('DEFECT: after "Edit query", Close discards the query and the dataset draft without asking', async () => {
    const user = setup();
    run({});
    open();
    await toDatasetStep(user);
    fireEvent.change(name(), { target: { value: 'customers_360' } });
    await user.click(button('Edit query'));
    await screen.findByRole('heading', { name: 'New dataset from a query' });
    await user.click(button('Close'));
    await asked();
  });

  it('DEFECT: a query changed in the YAML tab is silently reverted by "Edit query"', async () => {
    const user = setup();
    run({});
    open();
    await toDatasetStep(user);
    await user.click(screen.getByRole('tab', { name: 'YAML' }));
    const yaml = () => top().getAllByTestId('code').slice(-1)[0] as HTMLTextAreaElement;
    await waitFor(() => expect(yaml().value).toContain('customer_details'));
    fireEvent.change(yaml(), { target: { value: yaml().value.replace('d.customer_id = c.id', 'd.customer_id = c.id WHERE c.id > 5') } });
    await user.click(screen.getByRole('tab', { name: 'Form' }));
    await user.click(await screen.findByRole('button', { name: 'Edit query' }));
    await screen.findByRole('heading', { name: 'New dataset from a query' });
    expect(editor().value).toContain('WHERE c.id > 5');
  });
});
