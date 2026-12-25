/**
 * The outcome of "Test query" in the Source block of a query dataset (#951):
 * a line under the buttons, a live region, and the result scrolled into view.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, readOnly }: { value: string; readOnly?: boolean }) => <textarea data-testid="code" value={value} readOnly={readOnly} onChange={() => {}} />,
}));

import { render } from '../../../../../../__tests__/utils/test-utils';
import type { QueryTestResult } from '../../../../../../services/semanticModelDatasetQueries';
import { QuerySourceBlock, type QuerySourceBlockProps } from '../QuerySourceBlock';
import { MODEL, SOURCE, fail, ok, serve, type Reply } from '../../__tests__/datasetKit';
import { SQL, blocked, passed } from './queryKit';

/** What each scroll was asked to bring into view, as it was at that moment. */
let scrolls: { target: Element; options: unknown; hadResult: boolean; hadAlert: boolean }[] = [];
const scrollBefore = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
const matchMediaBefore = window.matchMedia;

beforeEach(() => {
  scrolls = [];
  // jsdom has no scrollIntoView
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value(this: Element, options: unknown) {
      scrolls.push({
        target: this,
        options,
        hadResult: this.querySelector('[aria-label="Test result"]') !== null,
        hadAlert: this.querySelector('[role="alert"]') !== null,
      });
    },
  });
});

afterEach(() => {
  if (scrollBefore) Object.defineProperty(Element.prototype, 'scrollIntoView', scrollBefore);
  else delete (Element.prototype as Partial<Element>).scrollIntoView;
  window.matchMedia = matchMediaBefore;
});

const reducedMotion = () => {
  window.matchMedia = vi.fn((query: string) => ({ ...matchMediaBefore(query), matches: query === '(prefers-reduced-motion: reduce)' }));
};

const failed = (): QueryTestResult => ({
  ...passed(),
  status: 'failed',
  problems: [{ code: 'query_failed', line: 1, column: 1 }],
  columns: [],
  rows: [],
  rowCount: null,
});
const inconclusive = (): QueryTestResult => ({
  ...failed(),
  status: 'inconclusive',
  checks: [{ name: 'runs', outcome: 'inconclusive' }],
  problems: [],
});

const props: QuerySourceBlockProps = {
  modelId: MODEL,
  sql: SQL,
  reads: [],
  source: { ...SOURCE, dbType: 'postgresql' },
  readOnly: false,
  onEditQuery: () => {},
  onTested: () => {},
};

/** An answer of the test route that arrives when the test says so. */
function held() {
  let answer!: (reply: Reply) => void;
  const promise = new Promise<Reply>((resolve) => (answer = resolve));
  return { route: () => promise, answer };
}

function setup(route: () => Reply | Promise<Reply>) {
  const api = serve({ 'POST dataset-queries/test': route });
  const onTested = vi.fn();
  const user = userEvent.setup({ delay: null, pointerEventsCheck: 0 });
  const view = render(<QuerySourceBlock {...props} onTested={onTested} />);
  const change = (over: Partial<QuerySourceBlockProps>) => view.rerender(<QuerySourceBlock {...props} onTested={onTested} {...over} />);
  return { api, user, onTested, change };
}

const runTest = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Test query' }));
const viewResults = () => screen.queryByRole('button', { name: 'View results' });
const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
/** Lets an answer that was just released reach the component. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 100)));

describe('the outcome of a test, under the buttons', () => {
  const cases: [string, () => Reply, string][] = [
    ['passed, with its counts', () => ok(passed({ rowCount: 1204 })), 'Passed1,204 rows · 3 columns'],
    ['passed, one row and one column', () => ok(passed({ rowCount: 1, columns: [{ name: 'id', dataType: 'integer' }], rows: [[1]] })), 'Passed1 row · 1 column'],
    ['passed, rows not counted', () => ok(passed({ rowCount: null, rowCountReason: 'timeout' })), 'Passed3 columns'],
    ['passed, no rows', () => ok(passed({ rowCount: 0, rows: [] })), 'Passed0 rows · 3 columns'],
    ['failed', () => ok(failed()), 'Failed'],
    ['blocked', () => ok(blocked()), 'Blocked'],
    ['inconclusive', () => ok(inconclusive()), 'Could not be checked'],
    ['a request that got no answer', () => fail(503, 'CONNECTION_UNAVAILABLE'), 'The test could not be run'],
  ];

  it.each(cases)('%s: said in the live region, above the query', async (_name, route, text) => {
    const { user } = setup(route);
    // The region a screen reader listens to is there, and empty, before the test
    const live = screen.getByRole('status');
    expect(live).toBeEmptyDOMElement();
    expect(viewResults()).not.toBeInTheDocument();

    await runTest(user);

    await waitFor(() => expect(live).toHaveTextContent(text));
    expect(live.textContent).toBe(text);
    expect(live).toBeInTheDocument();
    const query = screen.getByTestId('code');
    expect(before(screen.getByRole('button', { name: 'Test query' }), live)).toBe(true);
    expect(before(live, query)).toBe(true);
    expect(before(viewResults()!, query)).toBe(true);
  });

  it('never holds a value of a row', async () => {
    const { user } = setup(() => ok(passed()));
    await runTest(user);
    await screen.findByRole('button', { name: 'View results' });
    // The values are on the page, in the result, and not in the line
    expect(screen.getByText('ROW-VALUE-GOLD')).toBeInTheDocument();
    const line = screen.getByRole('status').parentElement!;
    expect(line).not.toHaveTextContent(/ROW-VALUE/);
    expect(line.textContent).toBe('Passed2 rows · 3 columnsView results');
  });
});

describe('bringing the result into view', () => {
  it.each([
    ['passed', () => ok(passed())],
    ['failed', () => ok(failed())],
    ['blocked', () => ok(blocked())],
    ['inconclusive', () => ok(inconclusive())],
  ] as [string, () => Reply][])('scrolls once to a %s result, when it is rendered', async (_name, route) => {
    const { user } = setup(route);
    expect(scrolls).toHaveLength(0);
    await runTest(user);
    await waitFor(() => expect(scrolls).toHaveLength(1));
    expect(scrolls[0].options).toEqual({ behavior: 'smooth', block: 'start' });
    const result = screen.getByRole('region', { name: /Test result|blocked/i });
    expect(scrolls[0].target).toContainElement(result);
    // It is the result that is scrolled to, not the whole block with the buttons
    expect(scrolls[0].target).not.toContainElement(screen.getByRole('button', { name: 'Test query' }));
  });

  it('scrolls once to the error of a test that got no answer', async () => {
    const { user } = setup(() => fail(503, 'CONNECTION_UNAVAILABLE'));
    await runTest(user);
    await waitFor(() => expect(scrolls).toHaveLength(1));
    expect(scrolls[0].hadAlert).toBe(true);
    expect(scrolls[0].target).toContainElement(screen.getByRole('alert'));
    expect(scrolls[0].target).not.toContainElement(screen.getByRole('button', { name: 'Test query' }));
  });

  it('jumps without animation for a person who asked for less motion', async () => {
    reducedMotion();
    const { user } = setup(() => ok(passed()));
    await runTest(user);
    await waitFor(() => expect(scrolls).toHaveLength(1));
    expect(scrolls[0].options).toEqual({ behavior: 'auto', block: 'start' });
    await user.click(viewResults()!);
    expect(scrolls[1].options).toEqual({ behavior: 'auto', block: 'start' });
  });

  it('does not scroll again when the block or the result renders again', async () => {
    const { user, change } = setup(() => ok(passed()));
    await runTest(user);
    await waitFor(() => expect(scrolls).toHaveLength(1));
    change({ reads: ['retail.public.customers'] });
    change({ readOnly: true });
    change({ problem: 'A problem of the check' });
    await user.click(screen.getByRole('tab', { name: /^Checks/ }));
    expect(screen.getByRole('status')).toHaveTextContent('Passed');
    expect(scrolls).toHaveLength(1);
  });

  it('scrolls again for the next test', async () => {
    const { user } = setup(() => ok(passed()));
    await runTest(user);
    await waitFor(() => expect(scrolls).toHaveLength(1));
    await runTest(user);
    await waitFor(() => expect(scrolls).toHaveLength(2));
  });

  it.each([
    ['the result', () => ok(passed())],
    ['the error', () => fail(503, 'CONNECTION_UNAVAILABLE')],
  ] as [string, () => Reply][])('"View results" scrolls to %s again and moves the focus there', async (_name, route) => {
    const { user } = setup(route);
    await runTest(user);
    await waitFor(() => expect(scrolls).toHaveLength(1));
    const answer = scrolls[0].target;

    await user.click(viewResults()!);

    expect(scrolls).toHaveLength(2);
    expect(scrolls[1].target).toBe(answer);
    expect(document.activeElement).toBe(answer);
  });
});

describe('the keyboard after "View results"', () => {
  it('goes on from the result, not from the line', async () => {
    const { user } = setup(() => ok(passed()));
    await runTest(user);
    await user.click(await screen.findByRole('button', { name: 'View results' }));
    await user.tab();
    expect(screen.getByRole('region', { name: 'Test result' })).toContainElement(document.activeElement as HTMLElement);
  });
});

describe('an outcome that is no longer about the query', () => {
  it('is cleared by a new test, until its own answer is there', async () => {
    const second = held();
    let calls = 0;
    const { user } = setup(() => (++calls === 1 ? ok(passed()) : second.route()));
    await runTest(user);
    const live = screen.getByRole('status');
    await waitFor(() => expect(live).toHaveTextContent('Passed'));

    await runTest(user);

    expect(live).toBeEmptyDOMElement();
    expect(viewResults()).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Test result' })).not.toBeInTheDocument();
    expect(scrolls).toHaveLength(1);
    second.answer(ok(failed()));
    await waitFor(() => expect(live).toHaveTextContent('Failed'));
    expect(scrolls).toHaveLength(2);
  });

  it('is cleared when the query changes', async () => {
    const { user, change } = setup(() => ok(passed()));
    await runTest(user);
    const live = screen.getByRole('status');
    await waitFor(() => expect(live).toHaveTextContent('Passed'));

    change({ sql: 'SELECT c.id FROM public.customers c' });

    await waitFor(() => expect(live).toBeEmptyDOMElement());
    expect(viewResults()).not.toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Source' })).queryByRole('region', { name: 'Test result' })).not.toBeInTheDocument();
    expect(scrolls).toHaveLength(1);
  });

  it.each([
    ['an answer', ok(passed())],
    ['an error', fail(503, 'CONNECTION_UNAVAILABLE')],
  ] as [string, Reply][])('stays empty when %s arrives after the query changed: nothing is shown or scrolled', async (_name, reply) => {
    const first = held();
    const { user, change, onTested, api } = setup(first.route);
    await runTest(user);
    await waitFor(() => expect(api.to('POST dataset-queries/test')).toHaveLength(1));
    change({ sql: 'SELECT c.id FROM public.customers c' });

    first.answer(reply);
    await settle();

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(viewResults()).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Test result' })).not.toBeInTheDocument();
    expect(scrolls).toHaveLength(0);
    expect(onTested).not.toHaveBeenCalled();
  });

  it('keeps the newer outcome when an older test answers late', async () => {
    const first = held();
    let calls = 0;
    const { user, change, api } = setup(() => (++calls === 1 ? first.route() : ok(failed())));
    await runTest(user);
    await waitFor(() => expect(api.to('POST dataset-queries/test')).toHaveLength(1));
    change({ sql: 'SELECT c.id FROM public.customers c' });
    await runTest(user);
    const live = screen.getByRole('status');
    await waitFor(() => expect(live).toHaveTextContent('Failed'));

    first.answer(ok(passed()));
    await settle();

    expect(live.textContent).toBe('Failed');
    expect(scrolls).toHaveLength(1);
  });
});
