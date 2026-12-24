/** Review tests of #672: the read-only layers, the blocked state and the phone layout. */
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

import { mockViewportWidth } from '../../../../../../__tests__/utils/viewport';
import { readOnlyLayers } from '../queryProblems';
import type { QueryTestResult } from '../../../../../../services/semanticModelDatasetQueries';

const states = (r: QueryTestResult) => readOnlyLayers(r, 'Warehouse').map((l) => l.state);

describe('the three read-only layers show what really happened', () => {
  it.each([
    ['blocked by the rules', blocked(), ['Blocked', 'Not reached', 'Not checked']],
    ['passed with a read-only login', passed(), ['Passed', 'In place', 'Read-only login']],
    ['a login that can write', passed({ readOnlyLogin: false }), ['Passed', 'In place', 'The login can write']],
    ['a login that is not known', passed({ readOnlyLogin: 'unknown' }), ['Passed', 'In place', 'Not checked']],
    ['no read-only session', passed({ readOnlySession: 'not_offered', readOnlyLogin: 'unknown' }), ['Passed', 'Not offered by this database', 'Not checked']],
    ['no session opened', passed({ status: 'failed', readOnlySession: 'not_checked', readOnlyLogin: 'unknown', checks: [{ name: 'read_only', outcome: 'passed' }] }), ['Passed', 'Not checked', 'Not checked']],
    ['no check at all', passed({ status: 'inconclusive', readOnlySession: 'not_checked', readOnlyLogin: 'unknown', checks: [] }), ['Not checked', 'Not checked', 'Not checked']],
    ['refused by the session', { ...blocked(), problems: [{ code: 'write_refused' }], readOnlySession: 'in_place' as const }, ['Passed', 'Blocked', 'Not checked']],
  ] as const)('%s', (_name, result, expected) => {
    expect(states(result)).toEqual(expected);
  });

  it('a refusal by the database is not said to be "not sent"', async () => {
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok({ ...blocked(), problems: [{ code: 'write_refused' }], readOnlySession: 'in_place' }) });
    open();
    await toQueryStep(user);
    await testQuery(user);
    expect(await screen.findByText('The database refused this query')).toBeInTheDocument();
    expect(screen.queryByText('This query was not sent to the database')).not.toBeInTheDocument();
    expect(next()).toBeDisabled();
  });
});

describe('the query step on a phone (390 px)', () => {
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
    expect({ element: el.getAttribute('aria-label') ?? el.textContent, height: Math.max(...found) >= 44 }).toEqual({ element: el.getAttribute('aria-label') ?? el.textContent, height: true });
  };

  it('keeps 44 px targets, shows the rows as a list and opens Ask AI as a sheet', async () => {
    restore = mockViewportWidth(390);
    const user = setup();
    serve({ 'POST dataset-queries/test': () => ok(passed()), 'POST dataset-queries/draft': () => ok(draft('SELECT 1 AS one')) });
    open();
    await toQueryStep(user);
    write(SQL);
    for (const label of ['Test query', 'Continue to the dataset', 'Insert a table', 'Format']) tall(button(label));
    tall(button('Close'));
    await user.click(button('Test query'));
    expect(await screen.findByRole('list', { name: 'First rows of the result' })).toHaveTextContent('[hidden]');
    expect(screen.queryByRole('table', { name: 'First rows of the result' })).not.toBeInTheDocument();
    await askAi(user, 'one');
    await waitFor(() => expect((screen.getByTestId('code') as HTMLTextAreaElement).value).toBe('SELECT 1 AS one'));
    tall(screen.getByRole('button', { name: 'Undo' }));
    tall(button('Send to the AI'));
    tall(button('Close Ask AI'));
  });
});
