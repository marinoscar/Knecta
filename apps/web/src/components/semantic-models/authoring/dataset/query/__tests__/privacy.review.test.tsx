/** Review tests of #672: the rows of a test stay in the open dialog and nowhere else. */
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

const MARK = 'ROW-VALUE';
const inPage = () => document.body.innerHTML.includes(MARK);

/** Every way out of the component: storage, history, the address and the console. */
function watchLeaks() {
  const seen: string[] = [];
  const keep = (...args: unknown[]) => {
    seen.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : safe(a))).join(' '));
  };
  const safe = (a: unknown) => {
    try {
      return JSON.stringify(a) ?? String(a);
    } catch {
      return String(a);
    }
  };
  // `localStorage` of the test set-up is a plain object, `sessionStorage` is a real Storage
  vi.spyOn(window.localStorage, 'setItem').mockImplementation(keep);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(keep);
  vi.spyOn(window.history, 'pushState').mockImplementation(keep);
  vi.spyOn(window.history, 'replaceState').mockImplementation(keep);
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation(keep);
  return () => [...seen, window.location.href].join('\n');
}

afterEach(() => vi.restoreAllMocks());

describe('privacy of the test rows', () => {
  it('go nowhere but the screen, through a whole flow to the save', async () => {
    const leaked = watchLeaks();
    const user = setup();
    const api = serve({
      'POST dataset-queries/test': () => ok(passed()),
      'POST dataset-queries/draft': () => ok(draft(null)),
      'POST elements/from-query': () => fail(409, 'ELEMENT_EXISTS'),
    });
    open();
    await toQueryStep(user);
    await testQuery(user);
    await screen.findByText('ROW-VALUE-GOLD');
    // The AI is asked with rows on the screen: none goes along
    await askAi(user, 'only gold customers');
    await screen.findByText('An explanation.');
    await user.click(button('Close Ask AI'));
    await user.click(next());
    await screen.findByRole('heading', { name: 'New dataset' });
    expect(inPage()).toBe(false);
    fireEvent.change(top().getByLabelText(/^Name/), { target: { value: 'x' } });
    await pick(user, /Primary key/, 'id');
    await user.click(button('Save'));
    await screen.findByText(/already has an element/);
    expect(JSON.stringify(api.calls.map((c) => c.body))).not.toContain(MARK);
    expect(leaked()).not.toContain(MARK);
  });

  it('are gone after the dialog is closed, and are not there when it is opened again', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(passed()) });
    open();
    await toQueryStep(user);
    await testQuery(user);
    await screen.findByText('ROW-VALUE-GOLD');
    await user.click(button('Close'));
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(inPage()).toBe(false);
    await user.click(button('harness open'));
    await toQueryStep(user);
    expect(editor().value).toBe('');
    expect(inPage()).toBe(false);
  });

  it('are gone when a test answers after the dialog was closed', async () => {
    const leaked = watchLeaks();
    const user = setup();
    const slow = held(() => ok(passed()));
    serve({ 'POST dataset-queries/test': slow.route });
    open();
    await toQueryStep(user);
    await testQuery(user);
    await user.click(button('Close'));
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    await slow.release();
    expect(inPage()).toBe(false);
    expect(leaked()).not.toContain(MARK);
  });

  it.each([
    ['fails', () => ok(passed({ status: 'failed', rows: [], rowCount: null, checks: [{ name: 'runs', outcome: 'failed' }], problems: [{ code: 'query_failed' }] }))],
    ['gets no answer', () => fail(500, 'INTERNAL_ERROR')],
    ['is refused as too many', () => fail(429, 'RATE_LIMITED')],
    ['answers other rows', () => ok(passed({ rows: [[9, '[hidden]', 'SECOND']] }))],
  ] as const)('of the test before are gone when the next test %s', async (_name, second) => {
    const user = setup();
    let n = 0;
    serve({ 'POST dataset-queries/test': () => (n++ === 0 ? ok(passed()) : second()) });
    open();
    await toQueryStep(user);
    await testQuery(user);
    await screen.findByText('ROW-VALUE-GOLD');
    await user.click(button('Test query'));
    await waitFor(() => expect(inPage()).toBe(false));
  });

  it('DEFECT: rows of an earlier test stay on the dataset step when the next test there gets no answer', async () => {
    const user = setup();
    let n = 0;
    serve({ 'POST dataset-queries/test': () => (n++ < 2 ? ok(passed()) : fail(500, 'INTERNAL_ERROR')) });
    open();
    await toDatasetStep(user);
    const again = () => within(screen.getByRole('region', { name: 'Source' })).getByRole('button', { name: 'Test query' });
    await user.click(again());
    await screen.findByText('ROW-VALUE-GOLD');
    await user.click(again());
    await screen.findByText('INTERNAL_ERROR');
    expect(inPage()).toBe(false);
  });

  it('never show the value of a column marked hidden, also when the answer carries one', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(passed({ rows: [[1, 'ana@example.test', 'GOLD']] })) });
    open();
    await toQueryStep(user);
    await testQuery(user);
    await screen.findByRole('table', { name: 'First rows of the result' });
    expect(document.body.innerHTML).not.toContain('ana@example.test');
  });

  it('are drawn as text, whatever they hold, and a huge value or 50 columns do not break the screen', async () => {
    const user = setup();
    const html = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
    const columns = Array.from({ length: 50 }, (_, i) => ({ name: i === 0 ? html : `c${i}`, dataType: 'text' }));
    const cells: unknown[] = columns.map((_, i) => `v${i}`);
    cells[0] = html;
    cells[1] = 'x'.repeat(100_000);
    cells[2] = { nested: ['a', { b: null }] };
    cells[3] = null;
    cells[4] = false;
    cells[5] = 0;
    serve({ 'POST dataset-queries/test': () => ok(passed({ columns, rows: [cells], rowCount: 1 })) });
    open();
    await toQueryStep(user);
    await testQuery(user);
    const table = await screen.findByRole('table', { name: 'First rows of the result' });
    expect(within(table).getAllByText(html).length).toBe(2);
    expect(table.querySelector('img, script')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    for (const text of ['{"nested":["a",{"b":null}]}', 'null', 'false', '0', 'v49']) expect(within(table).getByText(text)).toBeInTheDocument();
  });
});
