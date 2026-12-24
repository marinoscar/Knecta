/** Review tests of #672: "Continue" is on only for a passed test of the text in the editor. */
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

const answer = (status: 'failed' | 'inconclusive') =>
  passed({
    status,
    rows: [],
    rowCount: null,
    checks: [
      { name: 'read_only', outcome: 'passed' },
      { name: 'runs', outcome: status === 'failed' ? 'failed' : 'inconclusive', ...(status === 'inconclusive' ? { code: 'timeout' } : {}) },
    ],
    problems: status === 'failed' ? [{ code: 'query_failed' }] : [],
  });

describe('the gate to the dataset step', () => {
  it.each([
    ['failed', () => ok(answer('failed'))],
    ['inconclusive', () => ok(answer('inconclusive'))],
    ['blocked', () => ok(blocked())],
    ['refused', () => fail(429, 'RATE_LIMITED')],
  ] as const)('stays off after a %s test', async (_name, reply) => {
    const user = setup();
    serve({ 'POST dataset-queries/test': reply });
    open();
    await toQueryStep(user);
    await testQuery(user);
    await waitFor(() => expect(screen.queryByText('Running the query read-only...')).not.toBeInTheDocument());
    expect(next()).toBeDisabled();
  });

  it('goes off when a test of the same text, after a pass, fails', async () => {
    const user = setup();
    let n = 0;
    serve({ 'POST dataset-queries/test': () => ok(n++ === 0 ? passed() : answer('inconclusive')) });
    open();
    await toQueryStep(user);
    await testQuery(user);
    await waitFor(() => expect(next()).toBeEnabled());
    await user.click(button('Test query'));
    await waitFor(() => expect(next()).toBeDisabled());
  });

  it('goes off with Format when Format changes the text, and stays on when it changes nothing', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open();
    await toQueryStep(user);
    await testQuery(user, 'SELECT id FROM public.customers');
    await waitFor(() => expect(next()).toBeEnabled());
    await user.click(button('Format'));
    expect(editor().value).toBe('SELECT\n  id\nFROM public.customers');
    expect(next()).toBeDisabled();
    await user.click(button('Test query'));
    await waitFor(() => expect(next()).toBeEnabled());
    await user.click(button('Format'));
    expect(next()).toBeEnabled();
  });

  it('goes off when an AI draft replaces the text; Undo back to the tested text turns it on again', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(passed()), 'POST dataset-queries/draft': () => ok(draft('SELECT 1 AS one')) });
    open();
    await toQueryStep(user);
    await testQuery(user);
    await waitFor(() => expect(next()).toBeEnabled());
    await askAi(user, 'one');
    await waitFor(() => expect(editor().value).toBe('SELECT 1 AS one'));
    expect(next()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(editor().value).toBe(SQL);
    expect(next()).toBeEnabled();
  });

  it('stays off when the answer of a slow test arrives after the text changed', async () => {
    const user = setup();
    const slow = held(() => ok(passed()));
    serve({ 'POST dataset-queries/test': slow.route });
    open();
    await toQueryStep(user);
    await testQuery(user);
    expect(next()).toBeDisabled();
    write(`${SQL} LIMIT 1`);
    await slow.release();
    expect(next()).toBeDisabled();
    expect(screen.getByText('Not checked')).toBeInTheDocument();
    expect(screen.getByText(/The query changed after this test/)).toBeInTheDocument();
  });

  it('sends one request for a double click on Test query', async () => {
    const user = setup();
    const slow = held(() => ok(passed()));
    const api = serve({ 'POST dataset-queries/test': slow.route });
    open();
    await toQueryStep(user);
    write(SQL);
    const test = button('Test query');
    fireEvent.click(test);
    fireEvent.click(test);
    await slow.release();
    expect(api.to('POST dataset-queries/test')).toHaveLength(1);
  });

  it('is reachable by keyboard: Test query, Continue and Ask AI', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open();
    await toQueryStep(user);
    write(SQL);
    const tabTo = async (name: string) => {
      for (let i = 0; i < 40 && document.activeElement !== button(name); i += 1) await user.tab();
      expect(button(name)).toHaveFocus();
    };
    await tabTo('Ask AI');
    await tabTo('Test query');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(next()).toBeEnabled());
    await tabTo('Continue to the dataset');
    expect(next()).toHaveAccessibleDescription(/The query runs and only reads/);
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { name: 'New dataset' })).toBeInTheDocument();
  });
});
