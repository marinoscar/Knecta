/** The editor of a stored dataset (#623): rename with its dependents, stored fields, relationships, YAML and read-only. */
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// CodeMirror measures text, which jsdom cannot: an editable textarea stands in.
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { mockViewportWidth } from '../../../../../__tests__/utils/viewport';
import { ConfirmProvider } from '../../../../../ui';
import { RELOAD_TIMEOUT_MS } from '../../useElementEditor';
import { DatasetEditor } from '../DatasetEditor';
import { MODEL, SOURCE, VERSION, button, dataset, detail, fail, field, gone, input, makeDocument, ok, pick, relationship, row, serve, type, type Call, type Route } from './datasetKit';

const setup = () => userEvent.setup({ delay: null, pointerEventsCheck: 0 });
const STORED = relationship('items_to_orders', 'items', 'order_id', 'orders', 'id');

/** What the model holds after a reload; the dataset keeps its id under another name. */
let next: { name: string; fields: string[] };
/** The next reload fails: the page keeps the version it has. */
let failReload = false;

function Host({ canWrite = true, spies }: { canWrite?: boolean; spies: Record<'onSaved' | 'onClose' | 'onReload', ReturnType<typeof vi.fn>> }) {
  const [model, setModel] = useState({ version: VERSION, name: 'orders', fields: ['id', 'status'] });
  const document = makeDocument(model.fields, [STORED]);
  document.semantic_model[0].datasets[0].name = model.name;
  return (
    <MemoryRouter>
      <ConfirmProvider>
        <DatasetEditor
          modelId={MODEL}
          modelVersion={model.version}
          document={document}
          source={SOURCE}
          opened={{ element: row('dataset', 'orders', { reviewStatus: 'accepted' }), fragment: document.semantic_model[0].datasets[0] }}
          canWrite={canWrite}
          onSaved={spies.onSaved}
          onClose={spies.onClose}
          onReload={() => {
            spies.onReload();
            if (failReload) failReload = false;
            else setTimeout(() => setModel({ version: model.version + 1, ...next }), 20);
          }}
        />
      </ConfirmProvider>
    </MemoryRouter>
  );
}

const elements: Route = ({ query }) => {
  const items =
    query.get('kind') === 'field'
      ? [row('field', `orders.${query.get('q')}`, { reviewStatus: 'accepted' })]
      : [row('relationship', 'items_to_orders', { reviewStatus: 'accepted', summary: { from: 'items', to: 'orders', fromColumns: ['order_id'], toColumns: ['id'], cardinality: 'many_to_one' } })];
  return ok({ items, total: items.length, page: 1, pageSize: 100, totalPages: 1, modelVersion: VERSION });
};

/** `PUT` of an element: the dry run names one dependent. */
const replaced = (kind: 'dataset' | 'field', key: (name: string) => string): Route => (call: Call) =>
  ok({
    modelVersion: call.body.dryRun ? VERSION : VERSION + 1,
    element: row(kind, key(call.body.fragment.name)),
    dependents: [{ kind: 'metric', key: 'revenue', change: 'rewritten', needsEdit: false }],
  });

function open(routes: Record<string, Route> = {}, { canWrite = true, name = 'orders', fields = ['id', 'status'] } = {}) {
  next = { name, fields };
  const api = serve({
    'GET elements': elements,
    'GET elements/id-orders': detail(row('dataset', name, { id: 'id-orders', reviewStatus: 'accepted' }), dataset(name, fields)),
    ...routes,
  });
  const spies = { onSaved: vi.fn(), onClose: vi.fn(), onReload: vi.fn() };
  render(<Host canWrite={canWrite} spies={spies} />);
  return { api, ...spies };
}

const yaml = () => screen.getByTestId('code') as HTMLTextAreaElement;
const editYaml = (change: (text: string) => string) => fireEvent.change(yaml(), { target: { value: change(yaml().value) } });

let restoreViewport: (() => void) | null = null;
afterEach(() => {
  restoreViewport?.();
  restoreViewport = null;
  failReload = false;
  vi.useRealTimers();
});

describe('name, source and keys of a stored dataset', () => {
  it('shows the dependents of a rename before anything is written, and writes nothing when refused', async () => {
    const { api, onSaved } = open({ 'PUT elements/id-orders': replaced('dataset', (n) => n) });
    const user = setup();
    type(/^Name/, 'sales_orders');
    await user.click(button('Save'));
    const ask = await screen.findByRole('dialog', { name: 'Rename orders to sales_orders?' });
    expect(within(ask).getByText('revenue').closest('li')).toHaveTextContent('metric revenue is rewritten for the new name');
    expect(api.to('PUT elements/id-orders').map((c) => c.body.dryRun)).toEqual([true]);
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(button('Save')).toBeEnabled());
    expect(api.to('PUT elements/id-orders')).toHaveLength(1);

    await user.click(button('Save'));
    await user.click(await screen.findByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.to('PUT elements/id-orders').map((c) => [c.body.dryRun ?? false, c.ifMatch])).toEqual([
      [true, '"7"'],
      [true, '"7"'],
      [false, '"7"'],
    ]);
  }, 20000);

  it('changes the source and the primary key without a dry run', async () => {
    const { api, onSaved } = open({ 'PUT elements/id-orders': replaced('dataset', (n) => n) });
    const user = setup();
    type(/^Source/, 'retail.public.orders_v2');
    await pick(user, /Primary key/, 'id');
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const puts = api.to('PUT elements/id-orders');
    expect(puts).toHaveLength(1);
    expect(puts[0].body).not.toHaveProperty('dryRun');
    expect(puts[0].body.fragment).toMatchObject({ source: 'retail.public.orders_v2', primary_key: ['id'] });
  }, 20000);

  it('says which stored fields the server refused to drop (422 FIELDS_REMOVED)', async () => {
    const { onSaved } = open({ 'PUT elements/id-orders': () => fail(422, 'FIELDS_REMOVED', { fields: ['channel'] }) });
    const user = setup();
    type(/^Display name/, 'Orders');
    await user.click(button('Save'));
    expect(await screen.findByText(/The stored field channel cannot be removed or renamed here/)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('shows a source that is neither a table name nor a query at the Source field (422 MODEL_INVALID, #676)', async () => {
    const message = 'the source is neither the name of a table nor a read-only query; a name that reads as SQL is written in quotes';
    const { onSaved } = open({ 'PUT elements/id-orders': () => fail(422, 'MODEL_INVALID', { problems: [{ pointer: '/source', message }], documentProblems: [] }) });
    const user = setup();
    type(/^Source/, 'DELETE FROM shop.decoy');
    await user.click(button('Save'));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(input(/^Source/)).toHaveAttribute('aria-invalid', 'true');
    expect(input(/^Source/)).toHaveAccessibleDescription(message);
    expect(onSaved).not.toHaveBeenCalled();
  }, 20000);

  it('says the same when the check finds it (valid: false)', async () => {
    const message = 'the source is neither the name of a table nor a query';
    open({ 'POST elements/check': () => ok({ valid: false, problems: [{ pointer: '/source', message }], documentProblems: [], warnings: [], check: null }) });
    const user = setup();
    type(/^Source/, 'orders;;');
    await user.click(button('Check'));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(input(/^Source/)).toHaveAttribute('aria-invalid', 'true');
    expect(button('Save')).toBeDisabled();
  }, 20000);

  it('keeps the draft or takes the stored one after a stale 409', async () => {
    open({ 'PUT elements/id-orders': () => fail(409, 'MODEL_VERSION_STALE') });
    const user = setup();
    type(/^Display name/, 'Orders');
    await user.click(button('Save'));
    expect(await screen.findByRole('button', { name: 'Keep my draft' })).toBeInTheDocument();
    await user.click(button('Reload'));
    await gone('Keep my draft');
    await waitFor(() => expect(input(/^Display name/)).toHaveValue(''));
  });

  it('keeps the new name of a dataset renamed elsewhere after "Keep my draft"', async () => {
    const { api, onSaved } = open(
      { 'PUT elements/id-orders': (c) => (c.ifMatch === '"7"' ? fail(409, 'MODEL_VERSION_STALE') : replaced('dataset', (n) => n)(c)) },
      { name: 'sales_orders' },
    );
    const user = setup();
    type(/^Display name/, 'Orders');
    await user.click(button('Save'));
    await user.click(await screen.findByRole('button', { name: 'Keep my draft' }));
    expect(await screen.findByRole('dialog', { name: 'Edit sales_orders' })).toBeInTheDocument();
    expect(input(/^Name/)).toHaveValue('sales_orders');
    expect(input(/^Display name/)).toHaveValue('Orders');
    // Its relationships are asked for under the name it has now
    await waitFor(() => expect(api.to('GET elements').at(-1)!.query.get('dataset')).toBe('sales_orders'));
    await waitFor(() => expect(button('Save')).toBeEnabled());
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    // The name is not a change, so there is no dry run and no question
    expect(api.to('PUT elements/id-orders').map((c) => [c.body.dryRun ?? false, c.ifMatch, c.body.fragment.name])).toEqual([
      [false, '"7"', 'orders'],
      [false, '"8"', 'sales_orders'],
    ]);
  }, 20000);

  it('still refuses to drop a stored field after "Keep my draft", also one added elsewhere', async () => {
    const { api } = open({ 'PUT elements/id-orders': () => fail(409, 'MODEL_VERSION_STALE') }, { name: 'sales_orders', fields: ['id', 'status', 'channel'] });
    const user = setup();
    type(/^Display name/, 'Orders');
    await user.click(button('Save'));
    await user.click(await screen.findByRole('button', { name: 'Keep my draft' }));
    expect(await screen.findByText(/The stored field channel is missing from the draft/)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'YAML' }));
    editYaml((t) => t.replace('name: status', 'name: channel'));
    expect(await screen.findByText(/The stored field status is missing from the draft/)).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
    expect(api.to('PUT elements/id-orders')).toHaveLength(1);
  }, 20000);
});

describe('the field list of the dataset', () => {
  /** The `min-width` of each breakpoint that the element's own styles set. jsdom does no layout, so the rules are read. */
  const minWidths = (element: Element): Record<string, string> => {
    const found: Record<string, string> = {};
    const read = (rules: CSSRuleList, media: string) => {
      for (const rule of Array.from(rules)) {
        if ('media' in rule) read((rule as CSSMediaRule).cssRules, (rule as CSSMediaRule).media.mediaText);
        else {
          const { selectorText, style } = rule as CSSStyleRule;
          const width = style?.getPropertyValue('min-width');
          if (width && element.matches(selectorText)) found[media] = width;
        }
      }
    };
    for (const sheet of Array.from(document.styleSheets)) read(sheet.cssRules, '');
    return found;
  };

  it('gives the field name cell a minimum width from md, so a name keeps its line', async () => {
    open();
    const edit = await screen.findByRole('button', { name: 'Edit status' });
    const cell = edit.closest('tr')!.querySelector('td')!;
    expect(cell).toHaveTextContent('status');
    expect(minWidths(cell.firstElementChild!)).toMatchObject({ '(min-width:0px)': '0', '(min-width:900px)': '170px' });
  });
});

describe('typing while the AI providers are still asked for', () => {
  /** The form is open, and the providers answer only when `answer` is called. */
  const held = () => {
    let answer!: () => void;
    const waiting = new Promise<void>((resolve) => (answer = resolve));
    const providers = { providers: [{ type: 'test', name: 'Test provider', enabled: true, isDefault: true }] };
    open({ 'GET llm/providers': () => waiting.then(() => ok(providers)) });
    return answer;
  };

  it('keeps a half-typed synonym and the focus when the Suggest buttons arrive', async () => {
    const answer = held();
    const user = setup();
    await user.type(input(/^Synonyms/), 'sales ord');
    expect(screen.queryByRole('button', { name: 'Suggest synonyms' })).not.toBeInTheDocument();
    answer();
    expect(await screen.findByRole('button', { name: 'Suggest synonyms' })).toBeInTheDocument();
    expect(input(/^Synonyms/)).toHaveValue('sales ord');
    expect(input(/^Synonyms/)).toHaveFocus();
    await user.keyboard('ers{Enter}');
    expect(screen.getByRole('button', { name: 'sales orders' })).toBeInTheDocument();
    expect(input(/^Synonyms/)).toHaveValue('');
  });

  it('keeps the focus in the description, so typing goes on', async () => {
    const answer = held();
    const user = setup();
    await user.type(input(/^Description/), 'One row');
    answer();
    await screen.findByRole('button', { name: /^Suggest.*description/i });
    expect(input(/^Description/)).toHaveFocus();
    await user.keyboard(' per order');
    expect(input(/^Description/)).toHaveValue('One row per order');
  });
});

describe('stored fields', () => {
  it('renames a field on its own, after its dependents, and keeps its expression', async () => {
    const { api } = open({ 'PUT elements/id-orders.status': replaced('field', (n) => `orders.${n}`), 'PUT elements/id-orders': replaced('dataset', (n) => n) }, { fields: ['id', 'state'] });
    const user = setup();
    await user.click(button('Edit status'));
    await screen.findByRole('dialog', { name: 'Edit status' });
    type(/^Name/, 'state');
    await user.click(button('Save'));
    expect(await screen.findByRole('dialog', { name: 'Rename status to state?' })).toBeInTheDocument();
    expect(api.to('PUT elements/id-orders.status').map((c) => c.body.dryRun)).toEqual([true]);
    await user.click(button('Rename'));
    // The dataset goes on from the version the field's write made
    expect(await screen.findByRole('button', { name: 'Edit state' })).toBeInTheDocument();
    expect(api.to('PUT elements/id-orders.status').map((c) => [c.body.dryRun ?? false, c.ifMatch, c.body.fragment.expression.dialects[0].expression])).toEqual([
      [true, '"7"', 'status'],
      [false, '"7"', 'status'],
    ]);
    type(/^Display name/, 'X');
    await user.click(button('Save'));
    await waitFor(() => expect(api.to('PUT elements/id-orders')).toHaveLength(1));
    expect(api.to('PUT elements/id-orders')[0].ifMatch).toBe('"8"');
  }, 30000);

  it('with unsaved edits, edits a stored field as part of the draft with its name locked, and blocks removal and relationships', async () => {
    const { api } = open();
    const user = setup();
    await screen.findByRole('button', { name: 'Edit relationship items_to_orders' });
    type(/^Display name/, 'Orders');
    expect(button('Remove status')).toBeDisabled();
    expect(button('Add relationship')).toBeDisabled();
    expect(button('Edit relationship items_to_orders')).toBeDisabled();
    expect(screen.getByText(/Save the dataset first to rename or remove a field/)).toBeInTheDocument();
    await user.click(button('Edit status'));
    expect(input(/^Name/)).toHaveAttribute('readonly');
    expect(screen.getByText('Save the dataset first to rename this field')).toBeInTheDocument();
    type(/^Description/, 'Where the order is.');
    await user.click(button('Apply'));
    await gone('Apply');
    expect(api.writes()).toEqual([]);
    expect(screen.getByText('Where the order is.')).toBeInTheDocument();
  }, 20000);

  it('rejects a stored field with the trash action, and shows a refusal', async () => {
    let used = true;
    const { api } = open(
      {
        'PATCH elements/id-orders.status': () =>
          used ? fail(409, 'ELEMENT_REFERENCED', { conflicts: [{ key: 'orders.status', keys: ['open_orders'] }] }, 'In use') : ok({ changed: 1, modelVersion: 8, keys: [] }),
      },
      { fields: ['id'] },
    );
    const user = setup();
    await user.click(button('Remove status'));
    await user.click(await screen.findByRole('button', { name: 'Reject field' }));
    expect(await screen.findByText(/used by open_orders/)).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Remove status' })).toBeInTheDocument();
    used = false;
    await user.click(await screen.findByRole('button', { name: 'Remove status' }));
    await user.click(await screen.findByRole('button', { name: 'Reject field' }));
    expect(await screen.findByText(/status was rejected/)).toBeInTheDocument();
    await gone('Remove status');
    expect(api.to('PATCH elements/id-orders.status').map((c) => [c.body, c.ifMatch])).toEqual([
      [{ reviewStatus: 'rejected' }, '"7"'],
      [{ reviewStatus: 'rejected' }, '"7"'],
    ]);
  }, 20000);

  it('adds a new field to the draft and saves it with the dataset; it can be removed before that', async () => {
    const { api, onSaved } = open({ 'PUT elements/id-orders': replaced('dataset', (n) => n) });
    const user = setup();
    for (const name of ['channel', 'dropped']) {
      await user.click(button('Add field'));
      type(/^Name/, name);
      await user.click(button('Add to the dataset'));
      await screen.findByRole('button', { name: `Edit ${name}` });
    }
    await user.click(button('Remove dropped'));
    expect(screen.queryByRole('dialog', { name: /Reject/ })).not.toBeInTheDocument();
    expect(api.writes()).toEqual([]);
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(api.writes()).toEqual(['PUT elements/id-orders']);
    expect(api.to('PUT elements/id-orders')[0].body.fragment.fields.map((f: { name: string }) => f.name)).toEqual(['id', 'status', 'channel']);
  }, 20000);

  it('offers Reload in the field editor after a stale 409, and keeps what was typed', async () => {
    let stale = true;
    const { api, onReload } = open({
      'GET elements/id-orders.status': detail(row('field', 'orders.status'), field('status')),
      'PUT elements/id-orders.status': (c) => (stale ? fail(409, 'MODEL_VERSION_STALE') : replaced('field', (n) => `orders.${n}`)(c)),
    });
    const user = setup();
    await user.click(button('Edit status'));
    await screen.findByRole('dialog', { name: 'Edit status' });
    type(/^Description/, 'Mine.');
    await user.click(button('Save'));
    await user.click(await screen.findByRole('button', { name: 'Keep my draft' }));
    expect(onReload).toHaveBeenCalled();
    await gone('Keep my draft');
    expect(input(/^Description/)).toHaveValue('Mine.');
    await waitFor(() => expect(button('Save')).toBeEnabled());
    stale = false;
    await user.click(button('Save'));
    await waitFor(() => expect(api.to('PUT elements/id-orders.status').at(-1)!.ifMatch).toBe('"8"'));
  }, 20000);

  it('after a stale 409, saves a field renamed elsewhere under its new name', async () => {
    const { api } = open(
      {
        'GET elements/id-orders.status': detail(row('field', 'orders.state', { id: 'id-orders.status' }), field('state', 'status')),
        'PUT elements/id-orders.status': (c) => (c.ifMatch === '"7"' ? fail(409, 'MODEL_VERSION_STALE') : replaced('field', (n) => `orders.${n}`)(c)),
      },
      { fields: ['id', 'state'] },
    );
    const user = setup();
    await user.click(button('Edit status'));
    await screen.findByRole('dialog', { name: 'Edit status' });
    type(/^Description/, 'Mine.');
    await user.click(button('Save'));
    await user.click(await screen.findByRole('button', { name: 'Keep my draft' }));
    expect(await screen.findByRole('dialog', { name: 'Edit state' })).toBeInTheDocument();
    // Its own name is not "already taken", and is no rename
    await waitFor(() => expect(button('Save')).toBeEnabled());
    await user.click(button('Save'));
    await waitFor(() => expect(api.to('PUT elements/id-orders.status')).toHaveLength(2));
    expect(api.to('PUT elements/id-orders.status').map((c) => [c.body.dryRun ?? false, c.ifMatch, c.body.fragment.name])).toEqual([
      [false, '"7"', 'status'],
      [false, '"8"', 'state'],
    ]);
  }, 20000);

  it.each(['Edit status', 'Remove status'])('%s on a field that is not in the model any more offers Reload and opens nothing', async (action) => {
    const { api, onReload } = open(
      { 'GET elements': (c) => (c.query.get('kind') === 'field' ? ok({ items: [], total: 0, page: 1, pageSize: 100, totalPages: 0, modelVersion: VERSION + 1 }) : elements(c)) },
      { fields: ['id', 'state'] },
    );
    const user = setup();
    await user.click(button(action));
    if (action === 'Remove status') await user.click(await screen.findByRole('button', { name: 'Reject field' }));
    expect(await screen.findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
    // The question about the rejection closes with an animation
    await screen.findByRole('button', { name: 'Reload' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await user.click(button('Reload'));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button', { name: 'Edit state' })).toBeInTheDocument();
    expect(screen.queryByText(/Someone changed this model/)).not.toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  }, 20000);

  it('after its own write, a reload that failed can be tried again, and blames nobody', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { onReload } = open({ 'PATCH elements/id-orders.status': () => ok({ changed: 1, modelVersion: 8, keys: [] }) }, { fields: ['id'] });
    failReload = true;
    fireEvent.click(button('Remove status'));
    fireEvent.click(await screen.findByRole('button', { name: 'Reject field' }));
    expect(await screen.findByText(/status was rejected/)).toBeInTheDocument();
    await act(async () => void (await vi.advanceTimersByTimeAsync(RELOAD_TIMEOUT_MS + 100)));
    expect(screen.getByText(/The latest version could not be loaded, so the editor still shows the one before it/)).toBeInTheDocument();
    expect(screen.getByText(/This is not the latest version of the model. Reload to load it/)).toBeInTheDocument();
    expect(screen.queryByText(/Someone changed/)).not.toBeInTheDocument();
    // Nothing is unsaved, and keeping the old fields would put the rejected one back
    expect(screen.queryByRole('button', { name: 'Keep my draft' })).not.toBeInTheDocument();
    fireEvent.click(button('Reload'));
    await gone('Reload');
    // The form is open again, on the fields of the new version
    expect(await screen.findByRole('button', { name: 'Remove id' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove status' })).not.toBeInTheDocument();
    expect(onReload).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  }, 20000);

  it('loads the model again when a field write it asked for itself is stale', async () => {
    const { onReload } = open({ 'PATCH elements/id-orders.status': () => fail(409, 'MODEL_VERSION_STALE') });
    const user = setup();
    await user.click(button('Remove status'));
    await user.click(await screen.findByRole('button', { name: 'Reject field' }));
    expect(await screen.findByText(/changed in the meantime and was loaded again/)).toBeInTheDocument();
    expect(onReload).toHaveBeenCalled();
  });
});

describe('relationships of a stored dataset', () => {
  it('lists them, adds one through the relationship editor and reloads the dataset', async () => {
    const { api } = open({
      'POST elements': () => ok({ modelVersion: 8, element: row('relationship', 'orders_to_items') }),
      'POST elements/id-orders_to_items/recheck': () => ok({ modelVersion: 9, element: row('relationship', 'orders_to_items', { checkStatus: 'passed' }) }),
    });
    const user = setup();
    const list = await screen.findByRole('list', { name: 'Relationships of the dataset' });
    expect(list).toHaveTextContent('items.order_id = orders.id · Many to one');
    expect(api.to('GET elements')[0].query.get('dataset')).toBe('orders');
    await user.click(button('Add relationship'));
    await pick(user, /To dataset/, 'items');
    await pick(user, /Column of orders/, 'id');
    await pick(user, /Column of items/, 'order_id');
    await user.click(button('Save'));
    expect(await screen.findByText(/orders_to_items saved/)).toBeInTheDocument();
    expect(api.to('POST elements')[0].body).toMatchObject({ kind: 'relationship', fragment: { from: 'orders', to: 'items' } });
    expect(screen.getByRole('dialog', { name: 'Edit orders' })).toBeInTheDocument();
  }, 30000);

  it('edits a stored one, and offers Reload after a stale 409', async () => {
    const { api } = open({
      'GET elements/id-items_to_orders': detail(row('relationship', 'items_to_orders'), STORED),
      'PUT elements/id-items_to_orders': () => fail(409, 'MODEL_VERSION_STALE'),
    });
    const user = setup();
    await user.click(await screen.findByRole('button', { name: 'Edit relationship items_to_orders' }));
    await screen.findByRole('dialog', { name: 'Edit items_to_orders' });
    type(/^Description/, 'The order of the line.');
    await user.click(button('Save'));
    expect(await screen.findByRole('button', { name: 'Keep my draft' })).toBeInTheDocument();
    expect(api.to('PUT elements/id-items_to_orders')[0].ifMatch).toBe('"7"');
    await user.click(button('Reload'));
    await gone('Keep my draft');
    await waitFor(() => expect(input(/^Description/)).toHaveValue(''));
  }, 20000);

  it('offers Reload for one that is not in the loaded document, and opens nothing', async () => {
    const { api, onReload } = open({
      'GET elements': ({ query }) =>
        ok({
          items: query.get('kind') === 'relationship' ? [row('relationship', 'lines_to_orders', { summary: { from: 'items', to: 'orders', fromColumns: ['order_id'], toColumns: ['id'] } })] : [],
          total: 1,
          page: 1,
          pageSize: 50,
          totalPages: 1,
          modelVersion: VERSION + 1,
        }),
    });
    const user = setup();
    await user.click(await screen.findByRole('button', { name: 'Edit relationship lines_to_orders' }));
    expect(await screen.findByText(/Someone changed this model since you opened it/)).toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await user.click(button('Reload'));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(api.writes()).toEqual([]);
  });
});

describe('YAML', () => {
  const invalid = { valid: false, problems: [{ pointer: '/description', message: 'must be string' }], documentProblems: [], warnings: [], check: null };

  it('marks a schema problem on its line and blocks Save', async () => {
    const { api } = open({ 'POST elements/check': (c) => ok(typeof c.body.fragment.description === 'number' ? invalid : { ...invalid, valid: true, problems: [] }) });
    const user = setup();
    await user.click(screen.getByRole('tab', { name: 'YAML' }));
    editYaml((t) => `${t}description: 5\n`);
    const line = yaml().value.split('\n').indexOf('description: 5') + 1;
    expect(await screen.findByText(`1 problem · line ${line}`, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText(`Fix the problem on line ${line} to save.`)).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
    expect(button('Save and accept')).toBeDisabled();
    // The typed check runs no statement on the warehouse
    expect(api.to('POST elements/check').map((c) => c.body.run)).toEqual([false]);
    expect(api.writes()).toEqual([]);
  }, 20000);

  it('blocks Save on text that cannot be read', async () => {
    open();
    const user = setup();
    await user.click(screen.getByRole('tab', { name: 'YAML' }));
    editYaml(() => 'name: [');
    expect(screen.getByText('The YAML cannot be read. Fix it to save.')).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
  });

  it('is the same draft as the form, and refuses a stored field that was taken out', async () => {
    const { api } = open();
    const user = setup();
    await user.click(screen.getByRole('tab', { name: 'YAML' }));
    editYaml((t) => t.replace('name: status', 'name: state'));
    expect(screen.getByText(/The stored field status is missing from the draft/)).toBeInTheDocument();
    expect(button('Save')).toBeDisabled();
    await user.click(screen.getByRole('tab', { name: 'Form' }));
    expect(screen.getByRole('button', { name: 'Edit state' })).toBeInTheDocument();
    expect(api.writes()).toEqual([]);
  }, 20000);
});

describe('read-only and phone', () => {
  it('shows the dataset without any way to change it', async () => {
    const { api, onClose } = open({}, { canWrite: false });
    const user = setup();
    await screen.findByRole('list', { name: 'Relationships of the dataset' });
    expect(screen.getByText(/You can read this dataset/)).toBeInTheDocument();
    expect(input(/^Name/)).toHaveAttribute('readonly');
    expect(input(/^Source/)).toHaveAttribute('readonly');
    for (const name of [/^Add/, /^Remove/, /^Save/, 'Check', /with AI/, /^Edit relationship/]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    await user.click(screen.getByRole('tab', { name: 'YAML' }));
    expect(yaml()).toHaveAttribute('readonly');
    await user.click(screen.getAllByRole('button', { name: 'Close' }).slice(-1)[0]);
    expect(onClose).toHaveBeenCalled();
    expect(api.writes()).toEqual([]);
  });

  it('is full screen on a phone, with stored fields as cards', async () => {
    restoreViewport = mockViewportWidth(390);
    open();
    await screen.findByRole('list', { name: 'Relationships of the dataset' });
    expect(screen.getByRole('dialog', { name: 'Edit orders' }).className).toContain('MuiDialog-paperFullScreen');
    expect(getComputedStyle(button('Edit status')).height).toBe('44px');
    expect(getComputedStyle(button('Edit relationship items_to_orders')).height).toBe('44px');
    expect(screen.queryByRole('table', { name: 'Fields of the dataset' })).not.toBeInTheDocument();
  });
});
