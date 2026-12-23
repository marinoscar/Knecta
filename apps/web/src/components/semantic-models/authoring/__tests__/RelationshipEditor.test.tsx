import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import type { ModelElement } from '../../../../services/semanticModelElements';
import { RelationshipEditor, type RelationshipEditorProps } from '../RelationshipEditor';
import { newRelationshipFragment } from '../relationshipFragment';

const field = (name: string) => ({ name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } });
const fields = (...names: string[]) => names.map(field);
const DOCUMENT = {
  version: '0.1.1',
  semantic_model: [
    {
      name: 'retail',
      datasets: [
        { name: 'returns', source: 'db.public.returns', fields: fields('order_id', 'line_no', 'store') },
        { name: 'orders', source: 'db.public.orders', fields: fields('order_id', 'line_no') },
        { name: 'stores', source: 'db.public.stores', fields: fields('code') },
      ],
      relationships: [{ name: 'returns_to_stores', from: 'returns', to: 'stores', from_columns: ['store'], to_columns: ['code'] }],
    },
  ],
};

const rel = (over: Partial<ModelElement> = {}) =>
  ({
    id: 'r-9',
    kind: 'relationship',
    key: 'returns_to_stores',
    name: 'returns_to_stores',
    reviewStatus: 'needs_review',
    checkStatus: 'not_checked',
    reasonCode: null,
    evidence: {},
    ...over,
  }) as ModelElement;

const PASSED_EVIDENCE = {
  uniqueness: { status: 'declared' },
  containment: { ratio: 1, fromRows: 100, fromDistinct: 40, matchedDistinct: 40 },
  orphanRows: 0,
};
const checkOf = (status: string, reasonCode: string | null = null, evidence: unknown = PASSED_EVIDENCE) => ({
  valid: true,
  problems: [],
  documentProblems: [],
  warnings: [],
  check: { status, reasonCode, evidence },
});

const candidate = (from: string, to: string, pairs: [string, string][], reason = 'Names match', name = `${from}_to_${to}`) => ({
  fragment: { name, from, to, from_columns: pairs.map((p) => p[0]), to_columns: pairs.map((p) => p[1]) },
  reason,
});

interface Sent {
  method: string;
  path: string;
  body: any;
  ifMatch: string | null;
}
let sent: Sent[] = [];
let llm: unknown[] = [];
let answers: { check: () => Response; draft: () => Response; write: () => Response; recheck: () => Response; accept: () => Response };

beforeEach(() => {
  sent = [];
  llm = [{ type: 'openai', enabled: true }];
  answers = {
    check: () => HttpResponse.json({ data: checkOf('passed') }),
    draft: () => HttpResponse.json({ data: { drafts: [], dropped: [], contextUsed: 'none', traceId: null } }),
    write: () => HttpResponse.json({ data: { modelVersion: 8, element: rel({ id: 'new', name: 'returns_to_orders' }) } }),
    recheck: () => HttpResponse.json({ data: { modelVersion: 9, element: rel({ id: 'new', name: 'returns_to_orders', checkStatus: 'passed' }) } }),
    accept: () => HttpResponse.json({ data: { modelVersion: 10, changed: 1, keys: [] } }),
  };
  const record = async (request: Request, answer: () => Response) => {
    sent.push({
      method: request.method,
      path: new URL(request.url).pathname.replace('/api/semantic-models/m/', ''),
      body: await request.json(),
      ifMatch: request.headers.get('if-match'),
    });
    return answer();
  };
  server.use(
    http.get('*/api/llm/providers', () => HttpResponse.json({ data: { providers: llm } })),
    http.post('*/api/semantic-models/m/elements/check', ({ request }) => record(request, answers.check)),
    http.post('*/api/semantic-models/m/elements/draft', ({ request }) => record(request, answers.draft)),
    http.post('*/api/semantic-models/m/elements', ({ request }) => record(request, answers.write)),
    http.put('*/api/semantic-models/m/elements/:id', ({ request }) => record(request, answers.write)),
    http.post('*/api/semantic-models/m/elements/:id/recheck', ({ request }) => record(request, answers.recheck)),
    http.patch('*/api/semantic-models/m/elements/:id', ({ request }) => record(request, answers.accept)),
  );
});

function open(over: Partial<RelationshipEditorProps> = {}) {
  const spies = { onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() };
  const props: RelationshipEditorProps = { modelId: 'm', modelVersion: 7, document: DOCUMENT, canWrite: true, ...spies, ...over };
  const view = render(<RelationshipEditor {...props} />);
  return { user: userEvent.setup(), spies, view, props };
}

const dialog = () => screen.getAllByRole('dialog')[0];
const btn = (name: string | RegExp) => within(dialog()).getByRole('button', { name });
const combo = (name: RegExp) => within(dialog()).getByRole('combobox', { name });
const input = (name: RegExp) => within(dialog()).getByRole('textbox', { name }) as HTMLInputElement;
const code = () => within(dialog()).getByTestId('code') as HTMLTextAreaElement;
const tab = (user: UserEvent, name: 'Form' | 'YAML') => user.click(within(dialog()).getByRole('tab', { name }));

async function pick(user: UserEvent, box: RegExp, option: string) {
  await user.click(combo(box));
  await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: option }));
}

/** returns to orders on order_id. */
async function fill(user: UserEvent) {
  await pick(user, /From dataset/, 'returns');
  await pick(user, /To dataset/, 'orders');
  await pick(user, /Column of returns/, 'order_id');
  await pick(user, /Column of orders/, 'order_id');
}

const check = async (user: UserEvent) => {
  await user.click(btn('Check'));
  await within(dialog()).findByRole('region', { name: 'Check result' });
};

describe('RelationshipEditor, adding by hand', () => {
  it('labels its fields and holds Save until complete', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'New relationship' })).toBeInTheDocument();
    expect(within(dialog()).getByRole('group', { name: 'Column pair 1' })).toBeInTheDocument();
    expect(within(dialog()).getByText('Choose the two datasets to save.')).toBeInTheDocument();
    expect(btn('Save')).toBeDisabled();
    for (const box of within(dialog()).getAllByRole('combobox', { name: /^Column/ })) expect(box).toBeDisabled();
  });

  it('proposes the name, follows the datasets, and swaps both ends with their columns', async () => {
    const { user } = open();
    await fill(user);
    expect(input(/Name/)).toHaveValue('returns_to_orders');
    expect(within(dialog()).getByText('Proposed from the two datasets; you can change it')).toBeInTheDocument();
    expect(btn('Save')).toBeEnabled();
    await user.click(btn('Swap the two datasets'));
    expect(combo(/From dataset/)).toHaveValue('orders');
    expect(combo(/To dataset/)).toHaveValue('returns');
    expect(input(/Name/)).toHaveValue('orders_to_returns');
    await user.clear(input(/Name/));
    await user.type(input(/Name/), 'mine');
    await user.click(btn('Swap the two datasets'));
    expect(input(/Name/)).toHaveValue('mine');
  });

  it('takes the next free name and refuses a taken one, ignoring case', async () => {
    const { user } = open();
    await pick(user, /From dataset/, 'returns');
    await pick(user, /To dataset/, 'stores');
    expect(input(/Name/)).toHaveValue('returns_to_stores_2');
    await pick(user, /Column of returns/, 'store');
    await pick(user, /Column of stores/, 'code');
    await user.clear(input(/Name/));
    await user.type(input(/Name/), 'Returns_To_Stores');
    expect(within(dialog()).getByText('Another relationship is named Returns_To_Stores. Choose another name.')).toBeInTheDocument();
    expect(btn('Save')).toBeDisabled();
  });

  it('adds and removes pairs of a composite key and sends them in order', async () => {
    const { user } = open();
    await fill(user);
    expect(btn('Remove column pair 1')).toBeDisabled();
    await user.click(btn('Add pair'));
    expect(btn('Save')).toBeDisabled();
    const second = within(dialog()).getByRole('group', { name: 'Column pair 2' });
    for (const box of [/Column of returns/, /Column of orders/]) {
      await user.click(within(second).getByRole('combobox', { name: box }));
      await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: 'line_no' }));
    }
    await user.click(btn('Save'));
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(sent[0]).toMatchObject({ path: 'elements', ifMatch: '"7"' });
    expect(sent[0].body.fragment).toMatchObject({ from_columns: ['order_id', 'line_no'], to_columns: ['order_id', 'line_no'] });
  });

  it('writes cardinality and description where Ossie 0.1.1 keeps them, and keeps the YAML in step', async () => {
    const { user } = open();
    await fill(user);
    await user.click(combo(/Cardinality/));
    await user.click(await screen.findByRole('option', { name: 'One to one' }));
    await user.type(input(/Description/), 'Order of a return');
    await tab(user, 'YAML');
    expect(code().value).toContain('instructions: Order of a return');
    expect(code().value).toContain('one_to_one');
    fireEvent.change(code(), { target: { value: code().value.replace('name: returns_to_orders', 'name: from_yaml') } });
    await tab(user, 'Form');
    expect(input(/Name/)).toHaveValue('from_yaml');
    expect(input(/Description/)).toHaveValue('Order of a return');
  });

  it('can be written wholly in YAML, with a schema problem on its line and field', async () => {
    const { user } = open();
    answers.check = () =>
      HttpResponse.json({
        data: { ...checkOf('passed'), valid: false, check: null, problems: [{ pointer: '/from_columns/0', message: 'must not be empty' }] },
      });
    await tab(user, 'YAML');
    fireEvent.change(code(), { target: { value: 'name: y\nfrom: returns\nto: orders\nfrom_columns:\n  - ""\nto_columns:\n  - order_id\n' } });
    const panel = await within(dialog()).findByTestId('yaml-problems', {}, { timeout: 4000 });
    expect(panel).toHaveTextContent('1 problem · line 5');
    expect(btn('Save')).toBeDisabled();
    expect(sent[0]).toMatchObject({ path: 'elements/check', body: { run: false, kind: 'relationship' } });
    await tab(user, 'Form');
    expect(combo(/Column of returns/)).toHaveAccessibleDescription('must not be empty');
    expect(combo(/Column of returns/)).toHaveAttribute('aria-invalid', 'true');
  });

  it('places server problems of a refused write on their fields', async () => {
    const { user } = open();
    answers.write = () =>
      HttpResponse.json(
        { code: 'MODEL_INVALID', message: 'invalid', details: { problems: [{ pointer: '/name', message: 'already used', code: 'structural' }, { pointer: '/from_columns', message: 'bad columns' }], fatalIssues: ['already used'] } },
        { status: 422 },
      );
    await fill(user);
    await user.click(btn('Save'));
    await waitFor(() => expect(input(/Name/)).toHaveAccessibleDescription('already used'));
    expect(within(dialog()).getAllByText('/name: already used')).toHaveLength(1);
    expect(within(dialog()).getByText('bad columns')).toBeInTheDocument();
    expect(btn('Save')).toBeDisabled();
  });
});

describe('RelationshipEditor, check and save', () => {
  it('shows the passed counts and saves then rechecks then accepts, in that order', async () => {
    const { user, spies } = open();
    await fill(user);
    await check(user);
    const result = within(dialog()).getByRole('region', { name: 'Check result' });
    expect(result).toHaveTextContent('Check passed');
    expect(result).toHaveTextContent('Every value of returns.order_id exists in orders, and orders.order_id is a declared key.');
    expect(within(result).getByRole('list', { name: 'Counts' }).textContent).toContain('Not counted');
    await user.click(btn('Save and accept'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(sent.map((s) => [s.method, s.path, s.ifMatch])).toEqual([
      ['POST', 'elements/check', '"7"'],
      ['POST', 'elements', '"7"'],
      ['POST', 'elements/new/recheck', '"8"'],
      ['PATCH', 'elements/new', '"9"'],
    ]);
    expect(spies.onSaved.mock.calls[0][0]).toMatchObject({ complete: true, message: 'returns_to_orders saved and accepted' });
  });

  it('a plain save does not accept', async () => {
    const { user, spies } = open();
    await fill(user);
    await user.click(btn('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(sent.map((s) => s.method + ' ' + s.path)).toEqual(['POST elements', 'POST elements/new/recheck']);
    expect(spies.onSaved.mock.calls[0][0]).toMatchObject({ accepted: false, message: 'returns_to_orders saved' });
  });

  it('warns about rows without a match and duplicates, and still offers acceptance', async () => {
    const { user } = open();
    answers.check = () =>
      HttpResponse.json({
        data: checkOf('passed', null, {
          uniqueness: { status: 'unique', keyRows: 10, keyDistinct: 10 },
          containment: { ratio: 0.9, fromRows: 200, fromDistinct: 20, matchedDistinct: 18 },
          orphanRows: 20,
        }),
      });
    await fill(user);
    await check(user);
    const result = within(dialog()).getByRole('region', { name: 'Check result' });
    expect(result).toHaveTextContent('20 rows without a match (10% of returns). Accept it if those rows are expected.');
    expect(result.querySelector('[data-tone="warning"]')).toHaveTextContent('Rows without a match');
    expect(result).toHaveTextContent('90% of the values of returns.order_id exist in orders, and orders.order_id is unique.');
    expect(btn('Save and accept')).toBeEnabled();
  });

  it('a failed check can be saved but not accepted, and says why in a live region', async () => {
    const { user, spies } = open();
    answers.check = () =>
      HttpResponse.json({
        data: checkOf('failed', 'low_containment', { containment: { ratio: 0.31, fromRows: 100, fromDistinct: 100, matchedDistinct: 31 } }),
      });
    answers.recheck = () => HttpResponse.json({ data: { modelVersion: 9, element: rel({ id: 'new', checkStatus: 'failed' }) } });
    await fill(user);
    await check(user);
    expect(within(dialog()).getByRole('region', { name: 'Check result' })).toHaveTextContent('Check failed: only 31% of the values of returns.order_id exist in orders');
    expect(btn('Save and accept')).toBeDisabled();
    const reason = within(dialog()).getByText('Can be saved, cannot be accepted until the check passes.');
    expect(reason.closest('[aria-live="polite"]')).not.toBeNull();
    await user.click(btn('Save'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(sent.some((s) => s.method === 'PATCH')).toBe(false);
  });

  it('words an empty join and a chance match as failed', async () => {
    const { user } = open();
    answers.check = () => HttpResponse.json({ data: checkOf('failed', 'join_empty', {}) });
    await fill(user);
    await check(user);
    expect(within(dialog()).getByRole('region', { name: 'Check result' })).toHaveTextContent('Check failed: join returned no rows');
    expect(btn('Save and accept')).toBeDisabled();
  });

  it('says an inconclusive check could not be finished', async () => {
    const { user } = open();
    answers.check = () => HttpResponse.json({ data: checkOf('inconclusive', 'timeout', {}) });
    await fill(user);
    await check(user);
    const result = within(dialog()).getByRole('region', { name: 'Check result' });
    expect(result).toHaveTextContent('Could not be checked');
    expect(result).toHaveTextContent('The warehouse did not answer in time. The data neither proves nor disproves the join.');
    expect(btn('Save and accept')).toBeDisabled();
    expect(within(dialog()).getByText(/It can be saved, and accepted later/)).toBeInTheDocument();
  });

  it('words a rate limited check', async () => {
    const { user } = open();
    answers.check = () => HttpResponse.json({ message: 'x', details: { retryAfterSeconds: 9 } }, { status: 429 });
    await fill(user);
    await user.click(btn('Check'));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('Too many checks. Try again in 9 seconds.');
  });

  it('reports what was saved when the recheck fails after the write', async () => {
    const { user, spies } = open();
    answers.recheck = () => HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 });
    await fill(user);
    await check(user);
    await user.click(btn('Save and accept'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(spies.onSaved.mock.calls[0][0]).toMatchObject({
      stored: true,
      complete: false,
      message: 'returns_to_orders was saved. The check result of returns_to_orders could not be stored: someone else changed the model in the meantime. It was not accepted.',
    });
  });

  it('handles 409 RELATIONSHIP_NOT_PROVEN on acceptance', async () => {
    const { user, spies } = open();
    answers.accept = () => HttpResponse.json({ code: 'RELATIONSHIP_NOT_PROVEN', message: 'no', details: { keys: ['returns_to_orders'] } }, { status: 409 });
    await fill(user);
    await check(user);
    await user.click(btn('Save and accept'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    expect(spies.onSaved.mock.calls[0][0].message).toContain('The data does not support returns_to_orders');
    expect(spies.onSaved.mock.calls[0][0].accepted).toBe(false);
  });

  it('after a 409 on write reloads and keeps the draft with the new version', async () => {
    const { user, view, props, spies } = open();
    answers.write = () => HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 });
    await fill(user);
    await user.click(btn('Save'));
    await user.click(within(await within(dialog()).findByRole('alert')).getByRole('button', { name: 'Reload' }));
    expect(spies.onReload).toHaveBeenCalled();
    view.rerender(<RelationshipEditor {...props} modelVersion={12} />);
    await waitFor(() => expect(within(dialog()).queryByRole('alert')).not.toBeInTheDocument());
    expect(combo(/From dataset/)).toHaveValue('returns');
    sent = [];
    await user.click(btn('Save'));
    await waitFor(() => expect(sent[0]?.ifMatch).toBe('"12"'));
  });

  it('guards unsaved changes on close', async () => {
    const { user, spies } = open();
    await pick(user, /From dataset/, 'returns');
    await user.click(btn('Cancel'));
    await user.click(within(await screen.findByRole('dialog', { name: 'Discard your changes?' })).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(spies.onClose).toHaveBeenCalled());
  });
});

describe('RelationshipEditor, an existing relationship', () => {
  const existing = () => ({ element: rel(), initialFragment: DOCUMENT.semantic_model[0].relationships[0] });

  it('changes name, from and to with a PUT, without proposing a name', async () => {
    const { user } = open(existing());
    expect(screen.getByRole('dialog', { name: 'Edit returns_to_stores' })).toBeInTheDocument();
    expect(btn('Save')).toBeDisabled();
    await pick(user, /To dataset/, 'orders');
    expect(input(/Name/)).toHaveValue('returns_to_stores');
    await pick(user, /From dataset/, 'stores');
    await pick(user, /Column of stores/, 'code');
    await pick(user, /Column of orders/, 'order_id');
    await user.clear(input(/Name/));
    await user.type(input(/Name/), 'stores_to_orders');
    await user.click(btn('Save'));
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    expect(sent[0]).toMatchObject({ method: 'PUT', path: 'elements/r-9', ifMatch: '"7"' });
    expect(sent[0].body.fragment).toMatchObject({ name: 'stores_to_orders', from: 'stores', to: 'orders', from_columns: ['code'], to_columns: ['order_id'] });
  });

  it('shows the stored check until the draft changes, and can accept an unchanged one after a new check', async () => {
    const { user, spies } = open({ ...existing(), element: rel({ checkStatus: 'passed', evidence: PASSED_EVIDENCE }) });
    expect(within(dialog()).getByText('From the last stored check')).toBeInTheDocument();
    await user.click(btn('Check'));
    await waitFor(() => expect(btn('Save and accept')).toBeEnabled());
    answers.recheck = () => HttpResponse.json({ data: { modelVersion: 8, element: rel({ checkStatus: 'passed' }) } });
    await user.click(btn('Save and accept'));
    await waitFor(() => expect(spies.onSaved).toHaveBeenCalled());
    // Nothing changed, so nothing is written: recheck, then accept
    expect(sent.map((s) => s.method + ' ' + s.path)).toEqual(['POST elements/check', 'POST elements/r-9/recheck', 'PATCH elements/r-9']);
    expect(spies.onSaved.mock.calls[0][0]).toMatchObject({ stored: false, message: 'returns_to_stores accepted' });
  });

  it('keeps its stored check out of sight once edited', async () => {
    const { user } = open({ ...existing(), element: rel({ checkStatus: 'passed', evidence: PASSED_EVIDENCE }) });
    await user.type(input(/Description/), 'x');
    expect(within(dialog()).queryByRole('region', { name: 'Check result' })).not.toBeInTheDocument();
  });

  it('goes on under the name someone else gave it: title, free names and PUT', async () => {
    const theirs = { ...DOCUMENT.semantic_model[0].relationships[0], name: 'returns_by_store' };
    const { summary: _summary, name: _name, ...row } = rel({ key: 'returns_by_store', reviewStatus: 'accepted', inModel: true });
    server.use(http.get('*/api/semantic-models/m/elements/r-9', () => HttpResponse.json({ data: { ...row, fragment: theirs, regeneratedProposal: null, modelVersion: 12 } })));
    answers.write = () => HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 });
    const { user, view, props } = open(existing());
    await user.type(input(/Description/), 'mine');
    await user.click(btn('Save'));
    await user.click(within(await within(dialog()).findByRole('alert')).getByRole('button', { name: 'Keep my draft' }));
    const document = { ...DOCUMENT, semantic_model: [{ ...DOCUMENT.semantic_model[0], relationships: [theirs] }] };
    view.rerender(<RelationshipEditor {...props} document={document} modelVersion={12} />);
    expect(await screen.findByRole('dialog', { name: 'Edit returns_by_store' })).toBeInTheDocument();
    expect(input(/Name/)).toHaveValue('returns_by_store');
    expect(input(/Description/)).toHaveValue('mine');
    expect(within(dialog()).getByText('Accepted')).toBeInTheDocument();
    sent = [];
    await user.click(btn('Save'));
    await waitFor(() => expect(sent[0]).toMatchObject({ method: 'PUT', path: 'elements/r-9', ifMatch: '"12"', body: { fragment: { name: 'returns_by_store' } } }));
  });

  it('is read-only without semantic_models:write', async () => {
    const { user } = open({ ...existing(), canWrite: false });
    expect(screen.getByRole('dialog', { name: 'returns_to_stores' })).toBeInTheDocument();
    for (const name of [/Check/, /Save/, /Suggest with AI/, /Add pair/]) expect(within(dialog()).queryByRole('button', { name })).not.toBeInTheDocument();
    expect(input(/Name/)).toBeDisabled();
    expect(combo(/From dataset/)).toBeDisabled();
    expect(btn('Swap the two datasets')).toBeDisabled();
    await tab(user, 'YAML');
    expect(code()).toHaveAttribute('readonly');
  });
});

describe('RelationshipEditor, AI', () => {
  const ask = async (user: UserEvent) => user.click(await within(dialog()).findByRole('button', { name: 'Suggest with AI' }));
  const answer = (drafts: unknown[], dropped: unknown[] = []) => () =>
    HttpResponse.json({ data: { drafts, dropped, contextUsed: 'none', traceId: null } });
  const panel = () => within(dialog()).findByRole('region', { name: 'Suggested with AI' });

  it('is hidden without an LLM provider', async () => {
    llm = [];
    open();
    await new Promise((r) => setTimeout(r, 50));
    expect(within(dialog()).queryByRole('button', { name: 'Suggest with AI' })).not.toBeInTheDocument();
  });

  it('asks to choose a dataset first, sending nothing', async () => {
    const { user } = open();
    await ask(user);
    expect(await panel()).toHaveTextContent('Choose at least one dataset first');
    expect(sent).toEqual([]);
  });

  it('puts the one draft into an empty form, marks it until edited, and stores nothing', async () => {
    const { user } = open();
    answers.draft = answer([candidate('returns', 'orders', [['order_id', 'order_id']], 'Same key', 'ai_name')]);
    await pick(user, /From dataset/, 'returns');
    await pick(user, /To dataset/, 'orders');
    await ask(user);
    await waitFor(() => expect(input(/Name/)).toHaveValue('ai_name'));
    expect(within(dialog()).getByText('Drafted by AI.')).toBeInTheDocument();
    expect(await panel()).toHaveTextContent('In the form');
    expect(sent.map((s) => s.path)).toEqual(['elements/draft']);
    expect(sent[0].body).toMatchObject({ kind: 'relationship', from: 'returns', to: 'orders' });
    await user.type(input(/Name/), '2');
    expect(within(dialog()).queryByText('Drafted by AI.')).not.toBeInTheDocument();
  });

  it('does not replace columns a person chose: the draft needs Use', async () => {
    const { user } = open();
    answers.draft = answer([candidate('returns', 'orders', [['line_no', 'line_no']])]);
    await fill(user);
    await ask(user);
    const p = await panel();
    await within(p).findByRole('button', { name: 'Use returns to orders' });
    expect(combo(/Column of returns/)).toHaveValue('order_id');
  });

  it('does not replace a description a person typed: the draft needs Use', async () => {
    const { user } = open();
    const drafted = candidate('returns', 'orders', [['order_id', 'order_id']]);
    answers.draft = answer([{ ...drafted, fragment: { ...drafted.fragment, ai_context: { instructions: 'from the AI' } } }]);
    await pick(user, /From dataset/, 'returns');
    await pick(user, /To dataset/, 'orders');
    await user.type(input(/Description/), 'my own words');
    await ask(user);
    await within(await panel()).findByRole('button', { name: 'Use returns to orders' });
    expect(input(/Description/)).toHaveValue('my own words');
  });

  it('does not replace a cardinality a person chose: the draft needs Use', async () => {
    const { user } = open();
    answers.draft = answer([candidate('returns', 'orders', [['order_id', 'order_id']])]);
    await pick(user, /From dataset/, 'returns');
    await pick(user, /To dataset/, 'orders');
    await user.click(combo(/Cardinality/));
    await user.click(await screen.findByRole('option', { name: 'One to one' }));
    await ask(user);
    await within(await panel()).findByRole('button', { name: 'Use returns to orders' });
    expect(combo(/Cardinality/)).toHaveTextContent('One to one');
  });

  it('keeps the typed description when a used candidate brings none', async () => {
    const { user } = open();
    answers.draft = answer([candidate('returns', 'orders', [['order_id', 'order_id']])]);
    await pick(user, /From dataset/, 'returns');
    await user.type(input(/Description/), 'my own words');
    await ask(user);
    await user.click(await within(await panel()).findByRole('button', { name: 'Use returns to orders' }));
    expect(input(/Description/)).toHaveValue('my own words');
    expect(combo(/To dataset/)).toHaveValue('orders');
  });

  it('lists several candidates with reasons and what was left out; only Use fills the form', async () => {
    const { user } = open();
    answers.draft = answer(
      [candidate('returns', 'orders', [['order_id', 'order_id']], 'Same key'), candidate('returns', 'stores', [['store', 'code']], 'Store code', 'r2')],
      [{ what: 'returns to shops', reason: 'Unknown dataset' }],
    );
    await pick(user, /From dataset/, 'returns');
    await ask(user);
    const p = await panel();
    await within(p).findByText('2 candidates that touch returns');
    expect(within(within(p).getByRole('list', { name: 'Candidates' })).getAllByRole('listitem')).toHaveLength(2);
    expect(p).toHaveTextContent('Same key');
    expect(p).toHaveTextContent('returns to shops: unknown dataset');
    expect(combo(/To dataset/)).toHaveValue('');
    expect(sent[0].body).toMatchObject({ dataset: 'returns' });
    expect(sent[0].body).not.toHaveProperty('fragment');
    await user.click(within(p).getByRole('button', { name: 'Use returns to stores' }));
    expect(combo(/To dataset/)).toHaveValue('stores');
    expect(within(p).getByText('In the form')).toBeInTheDocument();
    expect(sent.map((s) => s.path)).toEqual(['elements/draft']);
    await user.click(within(p).getByRole('button', { name: 'Close the suggestions' }));
    expect(within(dialog()).queryByRole('region', { name: 'Suggested with AI' })).not.toBeInTheDocument();
  });

  it('shows the failure with Try again, and no candidates', async () => {
    const { user } = open();
    answers.draft = () => HttpResponse.json({ code: 'LLM_NOT_CONFIGURED', message: 'x' }, { status: 409 });
    await pick(user, /From dataset/, 'returns');
    await ask(user);
    const p = await panel();
    await within(p).findByText(/No AI provider is set up/);
    answers.draft = answer([]);
    await user.click(within(p).getByRole('button', { name: 'Try again' }));
    await within(p).findByText('No relationship found that touch returns.');
  });
});

describe('RelationshipEditor in the dataset editor (apply)', () => {
  const datasetFragment = { name: 'refunds', source: 'db.public.refunds', fields: fields('order_id') };

  it('fixes the new dataset, hands the draft back with its check, and writes nothing', async () => {
    const onApply = vi.fn();
    const { user, spies } = open({
      datasetFragment,
      apply: { label: 'Add to dataset', onApply },
      initialFragment: newRelationshipFragment({ from: 'refunds' }),
      otherDrafts: [newRelationshipFragment({ name: 'refunds_to_orders' })],
    });
    expect(combo(/From dataset/)).toBeDisabled();
    expect(within(dialog()).getByText('The new dataset')).toBeInTheDocument();
    await pick(user, /To dataset/, 'orders');
    await pick(user, /Column of refunds/, 'order_id');
    await pick(user, /Column of orders/, 'order_id');
    await user.clear(input(/Name/));
    await user.type(input(/Name/), 'refunds_to_orders');
    expect(btn('Add to dataset')).toBeDisabled();
    await user.type(input(/Name/), '_x');
    await check(user);
    expect(sent[0].body.datasetFragment).toEqual(datasetFragment);
    await user.click(btn('Add to dataset'));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ name: 'refunds_to_orders_x', from: 'refunds', to: 'orders' }), expect.objectContaining({ valid: true }));
    expect(sent.map((s) => s.path)).toEqual(['elements/check']);
    expect(spies.onSaved).not.toHaveBeenCalled();
    // Swap keeps the new dataset on the other side
    await user.click(btn('Swap the two datasets'));
    expect(combo(/To dataset/)).toHaveValue('refunds');
    expect(combo(/To dataset/)).toBeDisabled();
  });
});

describe('RelationshipEditor on a phone', () => {
  let restore: () => void;
  beforeEach(() => {
    restore = mockViewportWidth(390);
  });
  afterEach(() => restore());

  it('is full screen with a named AI button, 44px targets, and candidates above the form', async () => {
    const { user } = open();
    expect(dialog().className).toContain('MuiDialog-paperFullScreen');
    const ai = await within(dialog()).findByRole('button', { name: 'Suggest with AI' });
    expect(ai).toHaveTextContent('AI');
    expect(btn('Swap the two datasets')).toHaveStyle({ width: '44px', height: '44px' });
    await user.click(ai);
    const region = await within(dialog()).findByRole('region', { name: 'Suggested with AI' });
    expect(region.compareDocumentPosition(input(/Name/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
