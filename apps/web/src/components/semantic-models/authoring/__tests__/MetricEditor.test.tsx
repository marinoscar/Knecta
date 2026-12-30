/**
 * The metric editor (#625) as a person uses it: add and edit, check and its
 * staleness, the save rules, the field insertion, the form and YAML views of
 * one draft, the AI draft, read-only and phone. The API is msw; every request
 * that could store something is recorded, so "nothing is written before Save"
 * is asserted, not assumed. The shared editor (tabs, save sequence, AI hook)
 * has its own tests (#624).
 */
import { useState, type ComponentProps } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';

// CodeMirror measures text, which jsdom cannot: a textarea stands in.
vi.mock('@uiw/react-codemirror', () => ({
  default: ({ value, onChange, readOnly }: { value: string; onChange?: (v: string) => void; readOnly?: boolean }) => (
    <textarea data-testid="code" value={value} readOnly={readOnly} onChange={(e) => onChange?.(e.target.value)} />
  ),
}));
vi.mock('@codemirror/lang-yaml', () => ({ yaml: () => [] }));

import { load } from 'js-yaml';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import { mockViewportWidth } from '../../../../__tests__/utils/viewport';
import { MetricEditor, type MetricEditorProps } from '../MetricEditor';
import { MetricsReviewTab } from '../../review/MetricsReviewTab';
import type { ModelElement } from '../../../../services/semanticModelElements';

// Long form flows: the machine is shared with other builds, which more than doubles their time
vi.setConfig({ testTimeout: 30_000 });

const MODEL = 'model-1';
const VERSION = 7;
const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });
const knecta = (data: Record<string, unknown>) => ({ vendor_name: 'COMMON', data: JSON.stringify({ knecta: data }) });
const FOREIGN = { vendor_name: 'SNOWFLAKE', data: '{"keep":"me"}' };

const STORED = {
  name: 'total_revenue',
  expression: {
    dialects: [
      { dialect: 'ANSI_SQL', expression: 'SUM(orders.amount)' },
      { dialect: 'SNOWFLAKE', expression: 'SUM(ORDERS.AMOUNT)' },
    ],
  },
  ai_context: { instructions: 'Money in, before tax.', synonyms: ['sales'], examples: ['What was revenue?', 'Revenue by store?'] },
  custom_extensions: [FOREIGN],
};

const DOCUMENT = {
  version: '0.1.1',
  semantic_model: [
    {
      name: 'retail_sales',
      datasets: [
        {
          name: 'orders',
          source: 'db.public.orders',
          fields: [
            { name: 'amount', expression: expr('amount'), custom_extensions: [knecta({ label: 'Order amount' })] },
            { name: 'status', expression: expr('status') },
          ],
        },
        { name: 'order items', source: 'db.public.order_items', fields: [{ name: 'unit price', expression: expr('unit_price') }] },
      ],
      metrics: [STORED],
    },
  ],
};

function element(over: Partial<ModelElement> = {}): ModelElement {
  return {
    id: 'm-1',
    kind: 'metric',
    key: 'total_revenue',
    name: 'total_revenue',
    dataset: null,
    summary: { expression: 'SUM(orders.amount)', question: 'What was revenue?' },
    origin: 'generated',
    reviewStatus: 'needs_review',
    checkStatus: 'not_checked',
    reasonCode: null,
    evidence: {},
    inModel: true,
    editedByUser: false,
    decidedByUserId: null,
    decidedAt: null,
    runId: null,
    updatedAt: '2026-12-23T10:00:00.000Z',
    ...over,
  };
}

const CHECK_IDS = ['parses', 'columns_exist', 'join_path', 'not_key', 'not_code', 'not_plain_aggregate', 'not_duplicate', 'dry_run', 'fan_out', 'filter_values'];
const CHECK_NAMES = [
  'Formula parses',
  'Columns exist',
  'Join path declared',
  'Not a sum or average of a key',
  'Not a sum or average of a code',
  'Not a plain aggregate of one column',
  'Not a duplicate',
  'Dry run on the warehouse',
  'Joins repeat no rows',
  'Filter values exist in the data',
];
const checkMap = (over: Record<string, string> = {}) => Object.fromEntries(CHECK_IDS.map((c) => [c, over[c] ?? 'passed']));

function checkAnswer(status: 'passed' | 'failed' | 'inconclusive' = 'passed', evidence: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    valid: true,
    problems: [],
    documentProblems: [],
    warnings: [],
    check: { status, reasonCode: null, evidence: { checks: checkMap(), datasetsUsed: ['orders'], dryRun: { outcome: 'passed', ms: 42 }, ...evidence } },
    ...extra,
  };
}

interface Sent {
  method: string;
  path: string;
  body: any;
  ifMatch: string | null;
}
let sent: Sent[] = [];
/** The requests that store something (a check and a draft store nothing). */
const writes = () => sent.filter((s) => !/\/elements\/(check|draft)$|\/suggestions$/.test(s.path));
const of = (suffix: string) => sent.filter((s) => s.path.endsWith(suffix));

async function record(request: Request) {
  const body = request.method === 'GET' ? null : await request.clone().json().catch(() => null);
  sent.push({ method: request.method, path: new URL(request.url).pathname, body, ifMatch: request.headers.get('if-match') });
}

const providers = (list: unknown[]) =>
  http.get('*/api/llm/providers', () => HttpResponse.json({ data: { providers: list } }));
const PROVIDER = { id: 'p1', type: 'openai', name: 'OpenAI', enabled: true, isDefault: true };

/** A server that answers each write as the API does: the element of the kind asked, and the next version. */
function serve(over: { check?: () => unknown; recheck?: Partial<ModelElement> } = {}) {
  let version = VERSION;
  let stored = element();
  server.use(
    providers([PROVIDER]),
    http.post('*/api/semantic-models/:id/elements/check', async ({ request }) => {
      await record(request);
      return HttpResponse.json({ data: over.check ? over.check() : checkAnswer() });
    }),
    http.post('*/api/semantic-models/:id/elements', async ({ request }) => {
      await record(request);
      const body = (await request.json()) as any;
      stored = element({ id: 'm-new', key: body.fragment.name, name: body.fragment.name, origin: 'user' });
      return HttpResponse.json({ data: { modelVersion: ++version, element: stored } }, { status: 201 });
    }),
    http.put('*/api/semantic-models/:id/elements/:elementId', async ({ request }) => {
      await record(request);
      return HttpResponse.json({ data: { modelVersion: ++version, element: stored, dependents: [] } });
    }),
    http.post('*/api/semantic-models/:id/elements/:elementId/recheck', async ({ request }) => {
      await record(request);
      stored = { ...stored, checkStatus: 'passed', evidence: { checks: checkMap() }, ...over.recheck };
      return HttpResponse.json({ data: { modelVersion: ++version, element: stored } });
    }),
    http.patch('*/api/semantic-models/:id/elements/:elementId', async ({ request }) => {
      await record(request);
      stored = { ...stored, reviewStatus: 'accepted' };
      return HttpResponse.json({ data: { changed: 1, modelVersion: ++version, keys: [] } });
    }),
  );
}

const onSaved = vi.fn();
const onClose = vi.fn();
const onReload = vi.fn();

function open(props: Partial<MetricEditorProps> = {}) {
  render(
    <MetricEditor
      modelId={MODEL}
      document={DOCUMENT}
      modelVersion={VERSION}
      opened={null}
      canWrite
      onSaved={onSaved}
      onClose={onClose}
      onReload={onReload}
      {...props}
    />,
  );
}
const edit = ({ row = element(), ...props }: Partial<MetricEditorProps> & { row?: ModelElement } = {}) => open({ opened: { element: row, fragment: STORED }, ...props });

/** The stored metric as `GET elements/m-1` answers after someone else changed the model. */
const detail = (fragment: Record<string, unknown> = STORED, over: Partial<ModelElement> = {}) => {
  const { name: _n, dataset: _d, summary: _s, ...row } = element({ key: String(fragment.name), ...over });
  return http.get('*/api/semantic-models/:id/elements/m-1', () => HttpResponse.json({ data: { ...row, inModel: true, fragment, regeneratedProposal: null, modelVersion: 12 } }));
};
/** The editor on a page whose reload brings version 12; the first PUT is stale. Returns what each PUT sent. */
function editStale() {
  const puts: { ifMatch: string | null; fragment: any }[] = [];
  server.use(
    http.put('*/api/semantic-models/:id/elements/m-1', async ({ request }) => {
      puts.push({ ifMatch: request.headers.get('if-match'), fragment: ((await request.json()) as any).fragment });
      return puts.length === 1
        ? HttpResponse.json({ code: 'MODEL_VERSION_STALE', message: 'stale' }, { status: 409 })
        : HttpResponse.json({ data: { modelVersion: 13, element: element(), dependents: [] } });
    }),
  );
  function Page() {
    const [version, setVersion] = useState(VERSION);
    return (
      <MetricEditor
        modelId={MODEL}
        document={DOCUMENT}
        modelVersion={version}
        opened={{ element: element(), fragment: STORED }}
        canWrite
        onSaved={onSaved}
        onClose={onClose}
        onReload={() => setVersion(12)}
      />
    );
  }
  render(<Page />);
  return puts;
}

const editor = () => screen.getByRole('dialog', { name: /^(New metric|Edit total_revenue|Edit gross_revenue|total_revenue)$/ });
const button = (name: string | RegExp) => within(editor()).getByRole('button', { name });
const queryButton = (name: string | RegExp) => within(editor()).queryByRole('button', { name });
const input = (label: string | RegExp) => within(editor()).getByRole('textbox', { name: label });
const NAME = /^Name/;
const FORMULA = /^Formula/;
const checkList = () => within(editor()).getByRole('list', { name: 'Checks' });
const rows = () => within(checkList()).getAllByRole('listitem');
const yamlBox = () => within(editor()).getByTestId('code') as HTMLTextAreaElement;
const yamlDoc = () => load(yamlBox().value) as any;
const toTab = (user: ReturnType<typeof userEvent.setup>, name: 'Form' | 'YAML') => user.click(within(editor()).getByRole('tab', { name }));
const extensionLabel = (fragment: any) =>
  (fragment.custom_extensions ?? []).map((e: any) => JSON.parse(e.data).knecta?.label).find((l: unknown) => l !== undefined);

async function fillNew(user: ReturnType<typeof userEvent.setup>, name = 'net_revenue', formula = 'SUM(orders.amount) / 2') {
  await user.type(input(NAME), name);
  await user.type(input(FORMULA), formula);
}

beforeEach(() => {
  sent = [];
  onSaved.mockReset();
  onClose.mockReset();
  onReload.mockReset();
  serve();
});

describe('MetricEditor: add a metric', () => {
  it('cannot be saved or accepted without a name and a formula, and says which is missing', async () => {
    const user = userEvent.setup();
    open();
    expect(button('Save')).toBeDisabled();
    expect(button('Save and accept')).toBeDisabled();
    expect(editor()).toHaveTextContent('Give the metric a name and a formula to save it.');
    await user.type(input(NAME), 'net_revenue');
    expect(editor()).toHaveTextContent('Write a formula to save the metric.');
    await user.type(input(FORMULA), 'SUM(orders.amount) / 2');
    expect(button('Save')).toBeEnabled();
    // No check yet on this draft
    expect(button('Save and accept')).toBeDisabled();
    expect(sent).toEqual([]);
  });

  it('writes nothing until Save, then creates the metric with every form value and stores its check', async () => {
    const user = userEvent.setup();
    open();
    await fillNew(user);
    await user.type(input('Display name'), 'Net revenue');
    await user.type(input('Description'), 'Half of revenue');
    await user.type(input('Business question'), 'What did we keep?');
    await user.type(within(editor()).getByRole('combobox', { name: 'Synonyms' }), 'net sales{Enter}take');
    await user.click(button('Check'));
    await within(editor()).findByRole('region', { name: 'Check result' });
    expect(writes()).toEqual([]);
    expect(of('/elements/check')[0].body).toMatchObject({ kind: 'metric', run: true });

    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(writes().map((s) => [s.method, s.path.replace(/.*\/model-1/, ''), s.ifMatch])).toEqual([
      ['POST', '/elements', '"7"'],
      ['POST', '/elements/m-new/recheck', '"8"'],
    ]);
    const { kind, fragment, dataset } = writes()[0].body;
    expect([kind, dataset]).toEqual(['metric', undefined]);
    expect(fragment).toMatchObject({
      name: 'net_revenue',
      expression: expr('SUM(orders.amount) / 2'),
      description: 'Half of revenue',
      ai_context: { examples: ['What did we keep?'], synonyms: ['net sales', 'take'] },
    });
    expect(extensionLabel(fragment)).toBe('Net revenue');
    // "Save" leaves it at Needs review
    expect(onSaved.mock.calls[0][0]).toMatchObject({ accepted: false, message: 'net_revenue saved' });
  });

  it('saves and accepts after a passed check, each step with the version of the one before', async () => {
    const user = userEvent.setup();
    open();
    await fillNew(user);
    await user.click(button('Check'));
    await waitFor(() => expect(button('Save and accept')).toBeEnabled());
    await user.click(button('Save and accept'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(writes().map((s) => [s.method, s.ifMatch])).toEqual([
      ['POST', '"7"'],
      ['POST', '"8"'],
      ['PATCH', '"9"'],
    ]);
    expect(writes()[2].body).toEqual({ reviewStatus: 'accepted' });
    expect(onSaved.mock.calls[0][0]).toMatchObject({ accepted: true, message: 'net_revenue saved and accepted' });
  });

  it('from the Metrics tab: a hand-added metric is "Needs review" and can then be accepted', async () => {
    const user = userEvent.setup();
    const listed: ModelElement[] = [];
    let patched: Sent | undefined;
    server.use(
      http.get('*/api/semantic-models/:id/elements', () =>
        HttpResponse.json({ data: { items: listed, total: listed.length, page: 1, pageSize: 50, totalPages: 1, modelVersion: VERSION } }),
      ),
    );
    function Tab() {
      const [version, setVersion] = useState(VERSION);
      const props: ComponentProps<typeof MetricsReviewTab> = {
        modelId: MODEL,
        document: DOCUMENT,
        modelVersion: version,
        counts: null,
        canWrite: true,
        // The page reloads the model: POST raised it to 8, the check to 9
        onChanged: () => {
          if (listed.length === 0) listed.push(element({ id: 'm-new', key: 'net_revenue', name: 'net_revenue', origin: 'user', checkStatus: 'passed', evidence: { checks: checkMap() } }));
          setVersion(9);
        },
        onReload: vi.fn(),
      };
      return <MetricsReviewTab {...props} />;
    }
    render(<Tab />);
    await user.click((await screen.findAllByRole('button', { name: 'Add metric' }))[0]);
    await fillNew(user);
    await user.click(button('Save'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    const panel = await screen.findByRole('complementary');
    expect(within(panel).getByRole('heading', { name: 'net_revenue' })).toBeInTheDocument();
    expect(within(panel).getByText('Needs review')).toBeInTheDocument();
    expect(of('/elements/m-new/recheck')).toHaveLength(1);
    expect(sent.some((s) => s.method === 'PATCH')).toBe(false);

    await user.click(within(panel).getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect((patched = sent.find((s) => s.method === 'PATCH'))).toBeDefined());
    expect(patched).toMatchObject({ body: { reviewStatus: 'accepted' }, ifMatch: '"9"' });
  });

  it('asks before closing over unsaved changes, and closes at once without any', async () => {
    const user = userEvent.setup();
    open();
    await user.click(button('Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.type(input(NAME), 'x');
    await user.click(button('Cancel'));
    const confirm = await screen.findByRole('dialog', { name: 'Discard your changes?' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });
});

describe('MetricEditor: edit a metric', () => {
  it('replaces it with PUT under If-Match, keeping what the form does not show, and checks it again', async () => {
    const user = userEvent.setup();
    edit();
    expect(input(NAME)).toHaveValue('total_revenue');
    expect(input(FORMULA)).toHaveValue('SUM(orders.amount)');
    // Nothing changed: nothing to save
    expect(button('Save')).toBeDisabled();
    await user.clear(input(FORMULA));
    await user.type(input(FORMULA), 'SUM(orders.amount) - 1');
    await user.type(input('Display name'), 'Revenue');
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());

    const [put, recheck] = writes();
    expect([put.method, put.path.endsWith('/elements/m-1'), put.ifMatch]).toEqual(['PUT', true, '"7"']);
    expect([recheck.path.endsWith('/elements/m-1/recheck'), recheck.ifMatch]).toEqual([true, '"8"']);
    const { fragment } = put.body;
    expect(fragment.expression.dialects).toEqual([
      { dialect: 'ANSI_SQL', expression: 'SUM(orders.amount) - 1' },
      STORED.expression.dialects[1],
    ]);
    expect(fragment.ai_context).toEqual(STORED.ai_context);
    expect(fragment.custom_extensions).toContainEqual(FOREIGN);
    expect(extensionLabel(fragment)).toBe('Revenue');
  });

  it('shows a 422 at the field its pointer names and keeps the draft', async () => {
    const user = userEvent.setup();
    server.use(
      http.put('*/api/semantic-models/:id/elements/m-1', () =>
        HttpResponse.json(
          { code: 'OSSIE_SCHEMA_INVALID', message: 'Invalid', details: { problems: [{ pointer: '/name', message: 'must match the name pattern' }] } },
          { status: 422 },
        ),
      ),
    );
    edit();
    await user.clear(input(NAME));
    await user.type(input(NAME), 'total revenue');
    await user.click(button('Save'));
    await waitFor(() => expect(input(NAME)).toBeInvalid());
    expect(input(NAME)).toHaveAccessibleDescription('must match the name pattern');
    expect(input(NAME)).toHaveValue('total revenue');
    expect(button('Save')).toBeDisabled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(of('/recheck')).toHaveLength(0);
    // A change allows another try
    await user.type(input(NAME), '2');
    expect(input(NAME)).not.toBeInvalid();
    expect(button('Save')).toBeEnabled();
  });

  it('shows a name that is taken (409) and keeps the draft', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/semantic-models/:id/elements', () =>
        HttpResponse.json({ code: 'ELEMENT_EXISTS', message: 'A metric named total_revenue already exists' }, { status: 409 }),
      ),
    );
    open();
    await fillNew(user, 'total_revenue');
    await user.click(button('Save'));
    expect(await within(editor()).findByRole('alert')).toHaveTextContent('The model already has an element with this name');
    expect(input(NAME)).toHaveValue('total_revenue');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('keeps the draft on a stale version (409), and "Keep my draft" saves it over the latest version', async () => {
    const user = userEvent.setup();
    server.use(detail());
    const puts = editStale();
    await user.clear(input('Business question'));
    await user.type(input('Business question'), 'What did we sell?');
    await user.click(button('Save'));
    const alert = await within(editor()).findByRole('alert');
    expect(alert).toHaveTextContent('Someone changed this model since you opened it');
    expect(input('Business question')).toHaveValue('What did we sell?');
    expect(button('Save')).toBeDisabled();
    expect(button('Check')).toBeDisabled();

    await user.click(within(alert).getByRole('button', { name: 'Keep my draft' }));
    expect(input('Business question')).toHaveValue('What did we sell?');
    await waitFor(() => expect(button('Save')).toBeEnabled());
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(puts.map((p) => p.ifMatch)).toEqual(['"7"', '"12"']);
  });

  it('keeps the new name of a metric renamed elsewhere after "Keep my draft", and stores the trimmed formula', async () => {
    const user = userEvent.setup();
    server.use(detail({ ...STORED, name: 'gross_revenue' }, { reviewStatus: 'accepted' }));
    const puts = editStale();
    await user.type(input(FORMULA), ' - 1 ');
    await user.click(button('Save'));
    await user.click(within(await within(editor()).findByRole('alert')).getByRole('button', { name: 'Keep my draft' }));

    expect(await within(editor()).findByText(/was renamed from total_revenue to gross_revenue in the meantime. Your draft uses the new name/)).toBeInTheDocument();
    // The title, the status and the form follow the row that was read
    expect(screen.getByRole('dialog', { name: 'Edit gross_revenue' })).toBeInTheDocument();
    expect(within(editor()).getByText('Accepted')).toBeInTheDocument();
    expect(input(NAME)).toHaveValue('gross_revenue');
    expect(input(FORMULA)).toHaveValue('SUM(orders.amount) - 1 ');
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(puts[1]).toMatchObject({
      ifMatch: '"12"',
      fragment: { name: 'gross_revenue', expression: { dialects: [{ expression: 'SUM(orders.amount) - 1' }, STORED.expression.dialects[1]] } },
    });
  });

  it('has nothing to save after "Keep my draft" when only spaces around the formula differ from what is stored now', async () => {
    const user = userEvent.setup();
    server.use(detail({ ...STORED, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'SUM(orders.amount) - 1' }, STORED.expression.dialects[1]] } }));
    editStale();
    await user.type(input(FORMULA), ' - 1 ');
    await user.click(button('Save'));
    await user.click(within(await within(editor()).findByRole('alert')).getByRole('button', { name: 'Keep my draft' }));
    await waitFor(() => expect(button('Check')).toBeEnabled());
    expect(input(FORMULA)).toHaveValue('SUM(orders.amount) - 1 ');
    expect(button('Save')).toBeDisabled();
  });

  it.each(['Edit', 'View YAML'])('from the Metrics tab: %s on a metric missing from the loaded document offers Reload, not a blank editor', async (action) => {
    const user = userEvent.setup();
    const row = element({ key: 'gross_revenue', name: 'gross_revenue' });
    server.use(
      http.get('*/api/semantic-models/:id/elements', () =>
        HttpResponse.json({ data: { items: [row], total: 1, page: 1, pageSize: 50, totalPages: 1, modelVersion: 12 } }),
      ),
    );
    render(<MetricsReviewTab modelId={MODEL} document={DOCUMENT} modelVersion={VERSION} counts={null} canWrite onChanged={vi.fn()} onReload={onReload} />);
    await user.click(await screen.findByText('gross_revenue'));
    await user.click(within(await screen.findByRole('complementary')).getByRole('button', { name: action }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Someone changed this model since you opened it');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });
});

describe('MetricEditor: the checks', () => {
  it('lists all ten checks by name, before and after Check, and never a value', async () => {
    const user = userEvent.setup();
    open();
    expect(rows().map((r) => r.textContent)).toEqual(CHECK_NAMES.map((n) => `${n}Not checked`));
    await fillNew(user);
    await user.click(button('Check'));
    const card = await within(editor()).findByRole('region', { name: 'Check result' });
    expect(card).toHaveTextContent('Check passed');
    expect(card).toHaveTextContent('10 of 10 passed');
    CHECK_NAMES.forEach((n, i) => {
      expect(rows()[i]).toHaveTextContent(n);
      expect(within(rows()[i]).getByText('Passed')).toBeInTheDocument();
    });
    expect(rows()[7]).toHaveTextContent('Ran read-only in 42 ms. The result is not shown.');
    // #1345: one dataset and no text filter
    expect(rows()[8]).toHaveTextContent('One dataset, so no row is repeated.');
    expect(rows()[9]).toHaveTextContent('It filters on no text value.');
  });

  it('reports a formula with an unknown column with its reason, and blocks "Save and accept"', async () => {
    const user = userEvent.setup();
    serve({
      check: () =>
        checkAnswer('failed', {
          checks: checkMap({ columns_exist: 'failed', join_path: 'not_run', dry_run: 'not_run' }),
          missingColumns: ['orders.amt'],
          dryRun: undefined,
        }),
    });
    open();
    await fillNew(user, 'net_revenue', 'SUM(orders.amt)');
    await user.click(button('Check'));
    await within(editor()).findByRole('region', { name: 'Check result' });
    expect(rows()[1]).toHaveTextContent('A column it names does not exist: orders.amt.');
    expect(within(rows()[1]).getByText('Failed')).toBeInTheDocument();
    expect(within(rows()[7]).getByText('Not checked')).toBeInTheDocument();
    expect(button('Save and accept')).toBeDisabled();
    expect(button('Save')).toBeEnabled();
  });

  it('counts a plain aggregate as a warning: said, and still acceptable', async () => {
    const user = userEvent.setup();
    serve({
      check: () =>
        checkAnswer(
          'passed',
          { checks: checkMap({ not_plain_aggregate: 'warning' }), defaultAggregation: { field: 'orders.amount', aggregation: 'sum' } },
          { warnings: [{ code: 'plain_aggregate', message: 'API wording' }] },
        ),
    });
    open();
    await fillNew(user, 'all_amount', 'SUM(orders.amount)');
    await user.click(button('Check'));
    const card = await within(editor()).findByRole('region', { name: 'Check result' });
    expect(card).toHaveTextContent('10 of 10 passed, 1 with a warning');
    expect(rows()[5]).toHaveTextContent('This is a plain total of one column (orders.amount).');
    expect(within(rows()[5]).getByText('Warning')).toBeInTheDocument();
    // Said once, in the list
    expect(editor()).not.toHaveTextContent('API wording');
    expect(button('Save and accept')).toBeEnabled();
  });

  it('saves a failed dry run but never accepts it', async () => {
    const user = userEvent.setup();
    serve({
      check: () => checkAnswer('failed', { checks: checkMap({ dry_run: 'failed' }), dryRun: { outcome: 'failed', reason: 'query_failed' } }),
      recheck: { checkStatus: 'failed', reasonCode: 'dry_run_failed' },
    });
    open();
    await fillNew(user);
    await user.click(button('Check'));
    await within(editor()).findByRole('region', { name: 'Check result' });
    expect(rows()[7]).toHaveTextContent('The dry run on the warehouse failed.');
    expect(button('Save and accept')).toBeDisabled();
    expect(editor()).toHaveTextContent('Can be saved, cannot be accepted until the check passes.');
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(writes().map((s) => s.method)).toEqual(['POST', 'POST']);
  });

  it.each([
    ['the formula', async (user: ReturnType<typeof userEvent.setup>) => user.type(input(FORMULA), ' + 1')],
    ['the description', async (user: ReturnType<typeof userEvent.setup>) => user.type(input('Description'), 'x')],
  ])('forgets a passed check when %s changes', async (_what, change) => {
    const user = userEvent.setup();
    open();
    await fillNew(user);
    await user.click(button('Check'));
    await waitFor(() => expect(button('Save and accept')).toBeEnabled());
    await change(user);
    expect(button('Save and accept')).toBeDisabled();
    expect(within(editor()).queryByRole('region', { name: 'Check result' })).not.toBeInTheDocument();
    expect(editor()).toHaveTextContent('Not checked yet');
    expect(rows().every((r) => r.textContent!.endsWith('Not checked'))).toBe(true);
  });

  it('shows the stored checks of an unchanged metric, and drops them once it is edited', async () => {
    const user = userEvent.setup();
    edit({ row: element({ checkStatus: 'passed', evidence: { checks: checkMap() } }) });
    expect(within(editor()).getByRole('region', { name: 'Check result' })).toHaveTextContent('When it was last checked');
    await user.type(input(FORMULA), ' + 1');
    expect(within(editor()).queryByRole('region', { name: 'Check result' })).not.toBeInTheDocument();
    expect(rows().every((r) => r.textContent!.endsWith('Not checked'))).toBe(true);
  });
});

describe('MetricEditor: insert a field', () => {
  async function insert(user: ReturnType<typeof userEvent.setup>, field: RegExp) {
    await user.click(button('Insert a field'));
    const popover = await screen.findByRole('dialog', { name: 'Insert a field' });
    await user.type(within(popover).getByRole('combobox', { name: 'Search fields' }), 'a');
    await user.clear(within(popover).getByRole('combobox', { name: 'Search fields' }));
    await user.click(await screen.findByRole('option', { name: field }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Insert a field' })).not.toBeInTheDocument());
  }

  it('writes dataset.field at the caret and returns the focus after it', async () => {
    const user = userEvent.setup();
    open();
    const formula = input(FORMULA) as HTMLTextAreaElement;
    await user.type(formula, 'SUM() * 2');
    await user.type(formula, '{ArrowLeft}', { initialSelectionStart: 5, initialSelectionEnd: 5 });
    await insert(user, /^amount/);
    expect(formula).toHaveValue('SUM(orders.amount) * 2');
    await waitFor(() => expect(formula).toHaveFocus());
    expect(formula.selectionStart).toBe('SUM(orders.amount'.length);
  });

  it('appends when the formula was never touched, and quotes names that need it', async () => {
    const user = userEvent.setup();
    open();
    await insert(user, /^unit price/);
    expect(input(FORMULA)).toHaveValue('"order items"."unit price"');
  });

  it('keeps the space typed before the caret', async () => {
    const user = userEvent.setup();
    open();
    await user.type(input(FORMULA), 'SUM(CASE WHEN ');
    await insert(user, /^status/);
    expect(input(FORMULA)).toHaveValue('SUM(CASE WHEN orders.status');
  });

  it('inserts at a caret in the middle of a formula with spaces around it, and leaves the caret after it', async () => {
    const user = userEvent.setup();
    open();
    const formula = input(FORMULA) as HTMLTextAreaElement;
    await user.type(formula, ' SUM(CASE WHEN  = 1 THEN 1 END) ');
    const at = ' SUM(CASE WHEN '.length;
    formula.setSelectionRange(at, at);
    await insert(user, /^status/);
    expect(formula).toHaveValue(' SUM(CASE WHEN orders.status = 1 THEN 1 END) ');
    await waitFor(() => expect(formula).toHaveFocus());
    expect(formula.selectionStart).toBe(at + 'orders.status'.length);
    expect(formula.selectionEnd).toBe(formula.selectionStart);
  });

  it('checks and stores the formula without the spaces around it, and keeps the check when the field is left', async () => {
    const user = userEvent.setup();
    open();
    await fillNew(user, 'net_revenue', ' SUM(orders.amount) / 2 ');
    await user.click(button('Check'));
    await waitFor(() => expect(button('Save and accept')).toBeEnabled());
    await user.click(input(FORMULA));
    await user.tab();
    expect(input(FORMULA)).toHaveValue(' SUM(orders.amount) / 2 ');
    expect(button('Save and accept')).toBeEnabled();
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(of('/elements/check')[0].body.fragment.expression).toEqual(expr('SUM(orders.amount) / 2'));
    expect(writes()[0].body.fragment.expression).toEqual(expr('SUM(orders.amount) / 2'));
  });

  it('does not count spaces around a stored formula as a change', async () => {
    const user = userEvent.setup();
    edit();
    await user.type(input(FORMULA), ' ');
    expect(button('Save')).toBeDisabled();
    await user.click(button('Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('MetricEditor: form and YAML are one draft', () => {
  it('carries changes both ways and keeps keys the form does not know', async () => {
    const user = userEvent.setup();
    edit();
    await user.clear(input('Business question'));
    await user.type(input('Business question'), 'What did we sell?');
    await toTab(user, 'YAML');
    expect(yamlDoc().ai_context.examples).toEqual(['What did we sell?', 'Revenue by store?']);
    expect(yamlDoc().custom_extensions).toEqual([FOREIGN]);

    fireEvent.change(yamlBox(), {
      target: { value: yamlBox().value.replace('name: total_revenue', 'name: gross_revenue\nfuture_key:\n  nested: 1') },
    });
    await toTab(user, 'Form');
    expect(input(NAME)).toHaveValue('gross_revenue');
    await user.type(input('Description'), 'All of it');
    await toTab(user, 'YAML');
    expect(yamlDoc()).toMatchObject({ name: 'gross_revenue', future_key: { nested: 1 }, description: 'All of it' });
    expect(yamlDoc().expression).toEqual(STORED.expression);

    await waitFor(() => expect(button('Save')).toBeEnabled(), { timeout: 4000 });
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(writes()[0].body.fragment).toMatchObject({ name: 'gross_revenue', future_key: { nested: 1 }, description: 'All of it' });
  });

  it('marks a schema problem of typed YAML on its line, without a warehouse statement or a write', async () => {
    serve({
      check: () => ({
        valid: false,
        problems: [{ pointer: '/expression/dialects/0/dialect', message: 'must be one of the allowed dialects', code: 'ossie_schema' }],
        documentProblems: [],
        warnings: [],
        check: null,
      }),
    });
    const user = userEvent.setup();
    edit({ initialTab: 'yaml' });
    const text = yamlBox().value.replace('dialect: ANSI_SQL', 'dialect: NOPE');
    const line = text.split('\n').findIndex((l) => l.includes('dialect: NOPE')) + 1;
    fireEvent.change(yamlBox(), { target: { value: text } });
    const problems = await within(editor()).findByTestId('yaml-problems', {}, { timeout: 4000 });
    expect(problems).toHaveTextContent('must be one of the allowed dialects');
    expect(problems).toHaveTextContent(`line ${line}`);
    expect(editor()).toHaveTextContent(`Fix the problem on line ${line} to save.`);
    expect(button('Save')).toBeDisabled();
    expect(of('/elements/check').map((s) => s.body.run)).toEqual([false]);
    expect(writes()).toEqual([]);
    await toTab(user, 'Form');
    expect(button('Save')).toBeDisabled();
  });
});

const DRAFT = {
  name: 'return_rate',
  expression: expr('AVG(CASE WHEN orders.status = 1 THEN 1 ELSE 0 END)'),
  description: 'Share of returned orders',
  ai_context: { synonyms: ['returns share'], examples: ['How many orders came back?'] },
  custom_extensions: [knecta({ label: 'Return rate' })],
};

function serveDraft(answer: () => Response | Promise<Response>) {
  server.use(
    http.post('*/api/semantic-models/:id/elements/draft', async ({ request }) => {
      await record(request);
      return answer();
    }),
  );
}
const drafted = (drafts: unknown[] = [{ fragment: DRAFT, reason: 'Uses orders.' }], dropped: unknown[] = []) => () =>
  HttpResponse.json({ data: { drafts, dropped, contextUsed: 'none', traceId: null } });

const askBox = () => within(editor()).findByRole('textbox', { name: 'What should this metric measure?' });
async function ask(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await askBox(), 'Share of orders that were returned');
  await user.click(button('Draft with AI'));
}

describe('MetricEditor: AI draft', () => {
  it('fills the form from a sentence, says so until edited, and stores nothing before Save', async () => {
    const user = userEvent.setup();
    serveDraft(drafted());
    open();
    await ask(user);
    await waitFor(() => expect(input(NAME)).toHaveValue('return_rate'));
    expect(input('Display name')).toHaveValue('Return rate');
    expect(input(FORMULA)).toHaveValue(DRAFT.expression.dialects[0].expression);
    expect(input('Description')).toHaveValue('Share of returned orders');
    expect(input('Business question')).toHaveValue('How many orders came back?');
    expect(within(editor()).getByText('returns share')).toBeInTheDocument();
    expect(within(editor()).getByRole('status')).toHaveTextContent('Drafted by AI.');
    expect(of('/elements/draft')[0].body).toMatchObject({ kind: 'metric', request: 'Share of orders that were returned' });
    expect(of('/elements/draft')[0].body.dataset).toBeUndefined();
    expect(writes()).toEqual([]);

    await user.type(input('Description'), '.');
    expect(within(editor()).queryByText('Drafted by AI.')).not.toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it('sends the chosen dataset', async () => {
    const user = userEvent.setup();
    serveDraft(drafted());
    open();
    await askBox();
    await user.click(within(editor()).getByRole('combobox', { name: /Dataset \(optional\)/ }));
    await user.click(await screen.findByRole('option', { name: 'orders' }));
    await ask(user);
    await waitFor(() => expect(of('/elements/draft')[0]?.body.dataset).toBe('orders'));
  });

  it.each([
    ['formula', FORMULA],
    ['display name', 'Display name' as const],
    ['description', 'Description' as const],
    ['business question', 'Business question' as const],
  ])('asks before replacing a typed %s, and keeps it on Cancel', async (_what, label) => {
    const user = userEvent.setup();
    serveDraft(drafted());
    open();
    await askBox();
    await user.type(input(label), 'mine');
    await ask(user);
    const confirm = await screen.findByRole('dialog', { name: 'Replace what you wrote?' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Replace what you wrote?' })).not.toBeInTheDocument());
    expect(of('/elements/draft')).toHaveLength(0);
    expect(input(label)).toHaveValue('mine');

    await user.click(button('Draft with AI'));
    await user.click(within(await screen.findByRole('dialog', { name: 'Replace what you wrote?' })).getByRole('button', { name: 'Draft with AI' }));
    await waitFor(() => expect(input(NAME)).toHaveValue('return_rate'));
  });

  it('keeps a typed name and synonyms without asking, also when the API numbered the name', async () => {
    const user = userEvent.setup();
    serveDraft(drafted([{ fragment: { ...DRAFT, name: 'my_metric_2' }, reason: 'Uses orders.' }]));
    open();
    await askBox();
    await user.type(input(NAME), 'my_metric');
    await user.type(within(editor()).getByRole('combobox', { name: 'Synonyms' }), 'my word{Enter}');
    await ask(user);
    await waitFor(() => expect(input('Display name')).toHaveValue('Return rate'));
    expect(input(NAME)).toHaveValue('my_metric');
    expect(within(editor()).getByText('my word')).toBeInTheDocument();
    expect(within(editor()).getByText('returns share')).toBeInTheDocument();
  });

  it('does not use a draft when the form changed while it was written', async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    serveDraft(async () => {
      await held;
      return drafted()();
    });
    open();
    await ask(user);
    await waitFor(() => expect(of('/elements/draft')).toHaveLength(1));
    await user.type(input(NAME), 'my_metric');
    release();
    expect(await within(editor()).findByText(/its draft was not used/)).toBeInTheDocument();
    expect(input(NAME)).toHaveValue('my_metric');
    expect(input(FORMULA)).toHaveValue('');
    expect(within(editor()).queryByText('Drafted by AI.')).not.toBeInTheDocument();
  });

  it('says what was left out and why when no draft comes back', async () => {
    const user = userEvent.setup();
    serveDraft(drafted([], [{ what: 'orders.margin', reason: 'The model has no such column' }]));
    open();
    await ask(user);
    expect(await within(editor()).findByText('No draft came out of this. Say it another way, or choose a dataset.')).toBeInTheDocument();
    expect(editor()).toHaveTextContent('orders.margin: The model has no such column');
    expect(input(FORMULA)).toHaveValue('');
  });

  it('explains a missing provider the API reports', async () => {
    const user = userEvent.setup();
    serveDraft(() => HttpResponse.json({ code: 'LLM_NOT_CONFIGURED', message: 'No provider' }, { status: 409 }));
    open();
    await ask(user);
    expect(await within(editor()).findByRole('alert')).toHaveTextContent('No AI provider is set up');
  });

  it('is not offered without a provider, nor is Suggest', async () => {
    let asked = false;
    server.use(
      http.get('*/api/llm/providers', () => {
        asked = true;
        return HttpResponse.json({ data: { providers: [] } });
      }),
    );
    open();
    await waitFor(() => expect(asked).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(editor()).queryByRole('textbox', { name: 'What should this metric measure?' })).not.toBeInTheDocument();
    expect(queryButton('Draft with AI')).not.toBeInTheDocument();
    expect(queryButton('Suggest synonyms')).not.toBeInTheDocument();
  });
});

describe('MetricEditor: Suggest', () => {
  it('is not offered on a metric that is not stored yet', async () => {
    open();
    await askBox();
    expect(queryButton('Suggest synonyms')).not.toBeInTheDocument();
    expect(queryButton('Suggest a description')).not.toBeInTheDocument();
  });

  it('fills the form of a stored metric from a suggestion, without writing', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/semantic-models/:id/elements/m-1/suggestions', async ({ request }) => {
        await record(request);
        return HttpResponse.json({ data: { suggestions: [{ text: 'turnover', kind: 'grounded', reason: 'A common word.' }], contextUsed: 'none', traceId: null } });
      }),
    );
    edit();
    expect(queryButton('Draft with AI')).not.toBeInTheDocument();
    await user.click(await within(editor()).findByRole('button', { name: 'Suggest synonyms' }));
    await user.click(await within(editor()).findByRole('checkbox', { name: /turnover/ }));
    await user.click(button(/Add selected/));
    expect(within(editor()).getByText('turnover')).toBeInTheDocument();
    expect(of('/suggestions')[0].body).toMatchObject({ target: 'synonyms' });
    expect(writes()).toEqual([]);
  });
});

describe('MetricEditor: read-only', () => {
  it('shows the metric and offers only Close', async () => {
    const user = userEvent.setup();
    edit({ canWrite: false, row: element({ checkStatus: 'passed', evidence: { checks: checkMap() } }) });
    expect(editor()).toHaveTextContent('Changing it needs “Can edit” access');
    for (const label of [NAME, FORMULA, 'Display name', 'Description', 'Business question']) {
      expect(input(label)).toHaveAttribute('readonly');
    }
    await user.type(input(FORMULA), 'zzz');
    expect(input(FORMULA)).toHaveValue('SUM(orders.amount)');
    for (const name of ['Check', 'Save', 'Save and accept', 'Cancel', 'Insert a field', 'Draft with AI', 'Suggest synonyms', 'Suggest a description']) {
      expect(queryButton(name)).not.toBeInTheDocument();
    }
    expect(within(editor()).queryByRole('button', { name: /Remove sales/ })).not.toBeInTheDocument();
    expect(rows()).toHaveLength(10);
    await toTab(user, 'YAML');
    expect(yamlBox()).toHaveAttribute('readonly');
    await user.click(within(editor()).getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(onClose).toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});

describe('MetricEditor: phone', () => {
  let restore: () => void;
  beforeEach(() => {
    restore = mockViewportWidth(390);
  });
  afterEach(() => restore());

  it('is full screen; the AI panel opens from the header and the footer says the outcome of the check', async () => {
    const user = userEvent.setup();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    serveDraft(drafted());
    open();
    expect(editor()).toHaveClass('MuiDialog-paperFullScreen');
    const ai = await within(editor()).findByRole('button', { name: 'Draft with AI' });
    expect(ai).toHaveTextContent('AI');
    expect(within(editor()).queryByRole('textbox', { name: 'What should this metric measure?' })).not.toBeInTheDocument();
    await user.click(ai);
    await user.type(await askBox(), 'Share of orders that were returned');
    // The header button and the one of the panel
    await user.click(within(editor()).getAllByRole('button', { name: 'Draft with AI' }).at(-1)!);
    await waitFor(() => expect(input(NAME)).toHaveValue('return_rate'));
    // A clean draft closes the panel again
    expect(within(editor()).queryByRole('textbox', { name: 'What should this metric measure?' })).not.toBeInTheDocument();

    await user.click(button('Check'));
    await user.click(await within(editor()).findByRole('button', { name: 'See the checks' }));
    expect(editor()).toHaveTextContent('10 of 10 checks passed');
    expect(scroll).toHaveBeenCalled();
  });

  it('says in the footer that the version is old, not the outcome of the check, after a stale save', async () => {
    const user = userEvent.setup();
    editStale();
    await user.type(input(FORMULA), ' - 1');
    await user.click(button('Check'));
    await within(editor()).findByRole('button', { name: 'See the checks' });
    await user.click(button('Save'));
    expect(await within(editor()).findByText('Load the latest version to save.')).toBeInTheDocument();
    expect(queryButton('See the checks')).not.toBeInTheDocument();
  });

  it('draws the suggestions sheet above the editor dialog, and it can be used there', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/semantic-models/:id/elements/m-1/suggestions', () =>
        HttpResponse.json({ data: { suggestions: [{ text: 'turnover', kind: 'grounded', reason: 'A common word.' }], contextUsed: 'none', traceId: null } }),
      ),
    );
    edit();
    const dialogRoot = editor().closest('.MuiDialog-root')!;
    await user.click(await within(editor()).findByRole('button', { name: 'Suggest synonyms' }));
    // The sheet's paper carries the name
    const sheet = await waitFor(() => {
      const paper = document.querySelector<HTMLElement>('.MuiDrawer-paper[aria-label="Suggested synonyms"]');
      expect(paper).not.toBeNull();
      return paper!;
    });
    const sheetRoot = sheet.closest('.MuiDrawer-root')!;
    expect(Number(getComputedStyle(sheetRoot).zIndex)).toBeGreaterThanOrEqual(Number(getComputedStyle(dialogRoot).zIndex));
    // Same layer: the later one in the page is drawn on top
    expect(dialogRoot.compareDocumentPosition(sheetRoot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(await within(sheet).findByRole('checkbox', { name: /turnover/ }));
    await user.click(within(sheet).getByRole('button', { name: /Add selected/ }));
    expect(within(editor()).getByText('turnover')).toBeInTheDocument();
  });
});

describe('MetricEditor: number format (#1489)', () => {
  const choose = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
    await user.click(within(editor()).getByRole('combobox', { name: 'Kind' }));
    await user.click(await screen.findByRole('option', { name }));
  };

  it('stores the chosen format and keeps the other entries', async () => {
    const user = userEvent.setup();
    edit();
    await choose(user, 'Amount');
    await user.click(button('Save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const extensions = writes().find((s) => s.method === 'PUT')!.body.fragment.custom_extensions;
    expect(extensions[0]).toEqual(FOREIGN);
    expect(JSON.parse(extensions[1].data)).toEqual({ knecta: { number_format: { kind: 'amount', decimals: 2 } } });
  });

  it('cannot save a percent until the person says how it is stored', async () => {
    const user = userEvent.setup();
    edit();
    await choose(user, 'Percent');
    expect(button('Save')).toBeDisabled();
    expect(editor()).toHaveTextContent('Choose how the value is stored to save.');
    await user.click(within(editor()).getByRole('radio', { name: '0.125 means 12.5%' }));
    expect(button('Save')).toBeEnabled();
  });

  it('shows a number_format problem at its section, not at the display name', async () => {
    const user = userEvent.setup();
    serve({
      check: () => ({
        valid: false,
        problems: [{ pointer: '/custom_extensions', message: 'number_format: "currency" must be three capital letters' }],
        documentProblems: [],
        warnings: [],
        check: null,
      }),
    });
    edit();
    await user.click(button('Check'));
    const section = within(editor()).getByRole('region', { name: 'Number format' });
    await waitFor(() => expect(section).toHaveTextContent('must be three capital letters'));
    expect(input('Display name')).toHaveAttribute('aria-invalid', 'false');
  });
});
