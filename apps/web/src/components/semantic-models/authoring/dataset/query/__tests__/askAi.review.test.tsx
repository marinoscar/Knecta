/** Review tests of #672: Ask AI in the query step. */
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

const request = () => screen.getByLabelText('Ask for a query or a change');

describe('Ask AI', () => {
  it('forgets the conversation when the dialog is closed, and keeps it in no storage', async () => {
    const stored = vi.spyOn(Storage.prototype, 'setItem');
    const local = vi.spyOn(window.localStorage, 'setItem');
    const user = setup();
    serve({ 'POST dataset-queries/draft': () => ok(draft('SELECT 1 AS one')) });
    open();
    await toQueryStep(user);
    await askAi(user, 'SECRET-REQUEST');
    await waitFor(() => expect(editor().value).toBe('SELECT 1 AS one'));
    await user.click(button('Close'));
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    await user.click(await screen.findByRole('button', { name: 'harness open' }));
    await toQueryStep(user);
    await user.click(button('Ask AI'));
    expect(document.body.textContent).not.toContain('SECRET-REQUEST');
    expect(JSON.stringify([stored.mock.calls, local.mock.calls])).not.toContain('SECRET-REQUEST');
    vi.restoreAllMocks();
  });

  it('keeps the conversation through the dataset step and back', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(passed()), 'POST dataset-queries/draft': () => ok(draft(SQL)) });
    open();
    await toQueryStep(user);
    await askAi(user, 'customers');
    await waitFor(() => expect(editor().value).toBe(SQL));
    await user.click(button('Test query'));
    await waitFor(() => expect(next()).toBeEnabled());
    await user.click(next());
    await screen.findByRole('heading', { name: 'New dataset' });
    await user.click(button('Edit query'));
    await screen.findByRole('heading', { name: 'New dataset from a query' });
    await user.click(button('Ask AI'));
    expect(within(screen.getByRole('log')).getByText('customers')).toBeInTheDocument();
  });

  it('inserts nothing when the request asks to change data', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/draft': () => ok(draft(null, { explanation: 'I only write queries that read.', problems: [{ code: 'write_requested' }] })) });
    open();
    await toQueryStep(user);
    await askAi(user, 'drop the customers');
    expect(await screen.findByText(/The request asks to change data/)).toBeInTheDocument();
    expect(screen.getByText('I only write queries that read.')).toBeInTheDocument();
    expect(editor().value).toBe('');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.queryByText('Drafted by AI.')).not.toBeInTheDocument();
  });

  it('puts back exactly the text of before with Undo, also after two drafts', async () => {
    const user = setup();
    const typed = "  select  *\nfrom public.t   -- mine\n\n";
    let n = 0;
    serve({ 'POST dataset-queries/draft': () => ok(draft(`SELECT ${++n} AS n`)) });
    open();
    await toQueryStep(user);
    write(typed);
    await askAi(user, 'a');
    await waitFor(() => expect(editor().value).toBe('SELECT 1 AS n'));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(editor().value).toBe(typed);
    await askAi(user, 'b');
    await waitFor(() => expect(editor().value).toBe('SELECT 2 AS n'));
    await askAi(user, 'c');
    await waitFor(() => expect(editor().value).toBe('SELECT 3 AS n'));
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(editor().value).toBe('SELECT 2 AS n');
  });

  it('leaves what the person typed while the AI was writing', async () => {
    const user = setup();
    const slow = held(() => ok(draft('SELECT 1 AS one')));
    serve({ 'POST dataset-queries/draft': slow.route });
    open();
    await toQueryStep(user);
    await askAi(user, 'one');
    write('SELECT mine FROM public.t');
    await slow.release();
    expect(editor().value).toBe('SELECT mine FROM public.t');
    expect(screen.getByText(/its draft was left out/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('closing only the panel lets the draft still arrive, marked and with Undo', async () => {
    const user = setup();
    const slow = held(() => ok(draft('SELECT 1 AS one')));
    serve({ 'POST dataset-queries/draft': slow.route });
    open();
    await toQueryStep(user);
    await askAi(user, 'one');
    await user.click(button('Close Ask AI'));
    await slow.release();
    expect(editor().value).toBe('SELECT 1 AS one');
    expect(screen.getByText('Drafted by AI.')).toBeInTheDocument();
    await user.click(button('Ask AI'));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(editor().value).toBe('');
  });

  it('does nothing with a draft that arrives after the dialog was closed', async () => {
    const errors = vi.spyOn(console, 'error');
    const user = setup();
    const slow = held(() => ok(draft('SELECT 1 AS one')));
    serve({ 'POST dataset-queries/draft': slow.route });
    open();
    await toQueryStep(user);
    await askAi(user, 'one');
    await user.click(button('Close'));
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    await slow.release();
    await user.click(await screen.findByRole('button', { name: 'harness open' }));
    await toQueryStep(user);
    expect(editor().value).toBe('');
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('sends one request for Enter pressed twice', async () => {
    const user = setup();
    const slow = held(() => ok(draft(null)));
    const api = serve({ 'POST dataset-queries/draft': slow.route });
    open();
    await toQueryStep(user);
    await user.click(button('Ask AI'));
    fireEvent.change(request(), { target: { value: 'x' } });
    fireEvent.keyDown(request(), { key: 'Enter' });
    fireEvent.keyDown(request(), { key: 'Enter' });
    await slow.release();
    expect(api.to('POST dataset-queries/draft')).toHaveLength(1);
  });

  it('sends the request, the query and the words only: never a row, a column or the test', async () => {
    const user = setup();
    const api = serve({ 'POST dataset-queries/test': () => ok(passed()), 'POST dataset-queries/draft': () => ok(draft(null)) });
    open();
    await toQueryStep(user);
    await testQuery(user);
    await screen.findByText('ROW-VALUE-GOLD');
    await askAi(user, 'first');
    await screen.findByText('An explanation.');
    await askAi(user, 'second');
    await waitFor(() => expect(api.to('POST dataset-queries/draft')).toHaveLength(2));
    for (const call of api.to('POST dataset-queries/draft')) {
      expect(Object.keys(call.body).every((k) => ['request', 'currentSql', 'history'].includes(k))).toBe(true);
      expect(JSON.stringify(call.body)).not.toMatch(/ROW-VALUE|rowCount|columns/);
    }
  });

  it('keeps the history within ten turns', async () => {
    const user = setup();
    let n = 0;
    const api = serve({ 'POST dataset-queries/draft': () => ok(draft(null, { explanation: `answer ${++n}` })) });
    open();
    await toQueryStep(user);
    for (let i = 1; i <= 7; i += 1) {
      await askAi(user, `ask ${i}`);
      await screen.findByText(`answer ${i}`);
    }
    const last = api.to('POST dataset-queries/draft')[6].body.history;
    expect(last).toHaveLength(10);
    expect(last[9]).toEqual({ role: 'assistant', text: 'answer 6' });
  });

  it.each(['LLM_NOT_CONFIGURED', 'QUERY_DRAFT_DISABLED'])('hides itself on %s and leaves the editor usable', async (code) => {
    const user = setup();
    serve({ 'POST dataset-queries/draft': () => fail(code === 'LLM_NOT_CONFIGURED' ? 409 : 403, code) });
    open();
    await toQueryStep(user);
    write(SQL);
    await askAi(user, 'x');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ask AI' })).not.toBeInTheDocument());
    expect(screen.queryByRole('log')).not.toBeInTheDocument();
    expect(editor().value).toBe(SQL);
    expect(button('Test query')).toBeEnabled();
  });

  it('is not offered when an administrator switched the draft off', async () => {
    const user = setup();
    const api = serve({ 'GET system-settings': () => ok({ semanticModel: { queryDatasets: { enabled: true, ai: { enabled: false } } } }) });
    open({}, true);
    await waitFor(() => expect(api.to('GET system-settings')).toHaveLength(1));
    await toQueryStep(user);
    expect(screen.queryByRole('button', { name: 'Ask AI' })).not.toBeInTheDocument();
  });

  it.each([
    [429, 'RATE_LIMITED', { retryAfterSeconds: 12 }, /Too many requests to the AI\. Try again in 12 seconds/],
    [502, 'DRAFT_FAILED', undefined, /The AI could not be reached/],
    [503, 'CATALOG_UNAVAILABLE', undefined, /tables of the connection could not be read/],
  ] as const)('says a %i %s in words and keeps the panel', async (status, code, details, words) => {
    const user = setup();
    serve({ 'POST dataset-queries/draft': () => fail(status, code, details) });
    open();
    await toQueryStep(user);
    await askAi(user, 'x');
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(request()).toBeInTheDocument();
  });
});
