import { randomUUID } from 'crypto';
import { attachKnectaValues, detachKnectaValues, setKnectaValues } from '../../semantic-models/agent/osi/knecta-extensions';
import { writeDomains } from '../../semantic-models/domains/domain-document';
import { ELEMENT_KINDS, extractElements } from '../../semantic-models/elements/element-document';
import { shopModel } from '../../semantic-models/elements/__tests__/fixtures';
import { HistoryStateError } from '../change-types';
import { blobHash, blobHashesOf, contextFromState, documentFromState, MAX_ITEM_KEY } from '../model-state';
import { copy, field, itemByKey, read, rejectedRow, roundTrip, row, rowsFor, salesDocument } from './fixtures';

const definition = (document: any) => document.semantic_model[0];

describe('the state of a semantic model', () => {
  it.each([
    ['a document with everything', salesDocument()],
    ['a document stored before SMQ.4', shopModel()],
    ['an empty model', { semantic_model: [{ name: 'empty' }] }],
    ['empty lists', { semantic_model: [{ name: 'empty', datasets: [], relationships: [], metrics: [] }] }],
    ['no entry in semantic_model', { semantic_model: [], note: 'x' }],
    ['no semantic_model', { name: 'not Ossie', datasets: [{ name: 'a' }] }],
    ['an entry that is not an object', { semantic_model: ['x', { name: 'second' }] }],
    ['lists that are not lists', { semantic_model: [{ name: 'm', datasets: { name: 'x' }, metrics: null, relationships: 'none' }] }],
  ])('gives back %s', (_what, document) => {
    const before = copy(document);
    const { expected, actual, back } = roundTrip(document);
    expect(actual).toBe(expected);
    // Not only for the comparison: absent and null keys, and the order of every list
    expect(back).toEqual(before);
    expect(document).toEqual(before);
  });

  it('gives back a document whose entries cannot all be elements, and keeps their place', () => {
    const document = salesDocument();
    const def = definition(document);
    const [customers, orders] = def.datasets;
    customers.fields.splice(1, 0, { expression: expr0 }, null, field('id', { description: 'Twice' }));
    orders.metrics.unshift({ name: '' }, 'text');
    def.datasets.splice(1, 0, { ...copy(customers), description: 'Another with the same name' }, 7, { source: 'no name' });
    def.metrics.push({ name: 'net_revenue', expression: expr0 }, { name: 'm'.repeat(MAX_ITEM_KEY + 1) }, { name: 'last' });
    def.relationships = [null, ...def.relationships, { from: 'a' }];
    const { expected, actual } = roundTrip(document);
    expect(actual).toBe(expected);

    const state = read({ document, rows: rowsFor(document), parts: [] });
    expect(state.order.datasets).toEqual([itemByKey(state, 'dataset', 'customers').lineageId, '#0', '#1', '#2', ...state.order.datasets.slice(4)]);
    expect(itemByKey(state, 'dataset', 'customers').side.fragment).not.toHaveProperty('description');
    expect(itemByKey(state, 'metric', 'last').side.fragment).toEqual({ name: 'last' });
  });

  it('tells apart two elements with one key: the first is the element, as everywhere', () => {
    // The field "b.c" of "a", and the field "c" of "a.b"
    const document = { semantic_model: [{ name: 'm', datasets: [{ name: 'a', fields: [field('b.c')] }, { name: 'a.b', fields: [field('c')] }] }] };
    const { expected, actual } = roundTrip(document);
    expect(actual).toBe(expected);
  });

  it('refuses a document that is not an object', () => {
    for (const document of ['text', 7, [salesDocument()]]) {
      expect(() => read({ document, rows: [], parts: [] })).toThrow(HistoryStateError);
    }
  });

  it('knows a model without a document', () => {
    const state = read({ document: null, rows: [], parts: [] });
    expect(state.items.size).toBe(0);
    expect(documentFromState(state)).toBeNull();
  });

  it('has the elements of extractElements, each with its own row and nothing of another element', () => {
    const document = salesDocument();
    const rows = rowsFor(document);
    const state = read({ document, rows, parts: [] });
    const elements = [...state.items.values()].filter((i) => (ELEMENT_KINDS as readonly string[]).includes(i.kind));
    expect(elements.map((i) => `${i.kind}:${i.key}`)).toEqual(extractElements(document).map((e) => `${e.kind}:${e.key}`));
    for (const item of elements) expect(item.elementId).toBe(rows.find((r) => r.kind === item.kind && r.key === item.key)!.id);

    const orders = itemByKey(state, 'dataset', 'orders');
    expect(orders.side.fragment).toEqual({
      name: 'orders',
      source: 'ventas.public.orders',
      primary_key: ['id'],
      ai_context: { synonyms: ['orders list'] },
      unique_keys: [['id', 'line']],
    });
    expect(itemByKey(state, 'field', 'orders.amount').parentLineageId).toBe(orders.lineageId);
    expect(itemByKey(state, 'metric', 'orders::average_order').parentLineageId).toBe(orders.lineageId);
    expect(itemByKey(state, 'metric', 'net_revenue').parentLineageId).toBeNull();
    const model = itemByKey(state, 'model', 'model').side.fragment as any;
    expect(Object.keys(definition(model)).sort()).toEqual(['ai_context', 'custom_extensions', 'description', 'name']);
    expect(definition(model).custom_extensions).toEqual([{ vendor_name: 'DBT', data: '{"project":"ventas"}' }]);
    expect(itemByKey(state, 'domains', 'domains').side.fragment).toEqual({
      domains: [
        { name: 'Sales', description: '', origin: 'ai', status: 'accepted' },
        { name: 'People', description: 'Persons', origin: 'user', status: 'edited' },
      ],
      assignments: [
        { dataset: 'customers', domain: 'People', reason: 'Who buys' },
        { dataset: 'orders', domain: 'Sales' },
      ],
    });
  });

  it('keeps the rows of elements that are not in the document, under their dataset', () => {
    const document = salesDocument();
    document.semantic_model[0].datasets.push({ name: 'a.b', fields: [] });
    const rows = [
      rejectedRow('field', 'orders.discount', field('discount'), 'orders'),
      rejectedRow('field', 'old.total', field('total'), 'old'),
      rejectedRow('dataset', 'old', { name: 'old', source: 'ventas.public.old', fields: [field('total')] }),
      rejectedRow('metric', 'net_margin', { name: 'net_margin' }),
      rejectedRow('field', 'gone.id', field('id'), 'gone'),
      row('field', 'a.b.lost', { inModel: false }),
      row('metric', 'orders::lost', { inModel: false }),
      ...rowsFor(document),
    ];
    const state = read({ document, rows, parts: [] });
    expect(state.items.size).toBe(rows.length + 2);
    const old = itemByKey(state, 'dataset', 'old');
    expect(old.side).toEqual({ fragment: null, row: expect.objectContaining({ inModel: false, proposal: expect.objectContaining({ key: 'old' }) }) });
    expect(itemByKey(state, 'field', 'old.total').parentLineageId).toBe(old.lineageId);
    expect(itemByKey(state, 'field', 'orders.discount').parentLineageId).toBe(itemByKey(state, 'dataset', 'orders').lineageId);
    expect(itemByKey(state, 'field', 'a.b.lost').parentLineageId).toBe(itemByKey(state, 'dataset', 'a.b').lineageId);
    expect(itemByKey(state, 'metric', 'orders::lost').parentLineageId).toBe(itemByKey(state, 'dataset', 'orders').lineageId);
    expect(itemByKey(state, 'field', 'gone.id').parentLineageId).toBeNull();
    expect(documentFromState(state)).toEqual(document);
  });

  it('has the whole row in the side of an element, times as ISO text', () => {
    const document = salesDocument();
    const rows = rowsFor(document);
    const decidedByUserId = randomUUID();
    Object.assign(rows[0], { reviewStatus: 'accepted', evidence: { matched: 12 }, decidedByUserId, decidedAt: new Date('2026-12-26T15:14:00.120Z') });
    expect(itemByKey(read({ document, rows, parts: [] }), rows[0].kind, rows[0].key).side.row).toEqual({
      origin: 'generated',
      reviewStatus: 'accepted',
      checkStatus: 'not_checked',
      reasonCode: null,
      inModel: true,
      editedByUser: false,
      proposal: null,
      evidence: { matched: 12 },
      decidedByUserId,
      decidedAt: '2026-12-26T15:14:00.120Z',
    });
  });

  it('has a context item for each part, with the hash of its text and not the text', () => {
    const parts = [
      { id: randomUUID(), kind: 'text', title: '', text: 'Revenue is net' },
      { id: randomUUID(), kind: 'file', title: 'glosario.md', text: 'Cliente: quien compra' },
      { id: randomUUID(), kind: 'text', title: '', text: 'Revenue is net' },
    ];
    const state = read({ document: null, rows: [], parts });
    expect(contextFromState(state)).toEqual(
      parts.map((p) => ({ lineageId: expect.any(String), elementId: p.id, kind: p.kind, title: p.title, blob: blobHash(p.text) })),
    );
    expect(new Set(state.order.context).size).toBe(3);
    expect([...state.items.values()].map((i) => i.key)).toEqual(['Text', 'glosario.md', 'Text']);
    expect(JSON.stringify([...state.items])).not.toContain('Revenue');
    expect(blobHashesOf(state.items.values())).toEqual([blobHash('Revenue is net'), blobHash('Cliente: quien compra')].sort());
  });

  it('refuses a state whose lists and items do not agree', () => {
    const state = () => read({ document: salesDocument(), rows: [], parts: [] });
    const [unlisted, unknown, twice, left] = [state(), state(), state(), state()];
    unlisted.order.metrics.pop();
    unknown.order.metrics[0] = randomUUID();
    twice.order.metrics.push(twice.order.metrics[0]);
    left.order.metrics.push('#0');
    for (const broken of [unlisted, unknown, twice, left]) expect(() => documentFromState(broken)).toThrow(HistoryStateError);
  });
});

const expr0 = { dialects: [] };

describe('domains in and out of an extension', () => {
  const entry = (knecta: Record<string, unknown>, extra: Record<string, unknown> = {}, vendor_name = 'COMMON') => ({
    vendor_name,
    data: JSON.stringify({ knecta, ...extra }),
  });
  const dbt = { vendor_name: 'DBT', data: '{"a":1}' };

  it.each([
    ['nothing else', [entry({ domain: 'Sales' })]],
    ['other Knecta values', [entry({ label: 'Orders', domain: 'Sales', domain_reason: 'Why' }), dbt]],
    ['another extension after it', [entry({ domain: 'Sales' }), dbt]],
    ['another extension before it', [dbt, entry({ domain: 'Sales' })]],
    ['the old vendor name', [entry({ domain: 'Sales' }, {}, 'KNECTA')]],
    ['more in the same data', [entry({ domain: 'Sales' }, { more: [1] })]],
    ['a second Knecta extension', [entry({ domain: 'Sales' }), entry({ domain: 'Old' })]],
    ['an empty domain', [entry({ domain: '', domain_reason: 'Left' })]],
    ['a domain that is not text', [entry({ domain: 4 })]],
    ['a reason without a domain', [entry({ domain_reason: 'Left' })]],
  ])('gives back a dataset with %s', (_what, custom_extensions) => {
    const document = { semantic_model: [{ name: 'm', datasets: [{ name: 'orders', custom_extensions }] }] };
    const { expected, actual } = roundTrip(document);
    expect(actual).toBe(expected);
  });

  it.each([[[]], [null], ['text'], [[{ name: 'Sales' }, 3, { description: 'no name' }]]])('gives back the domain list %j', (domains) => {
    const { expected, actual } = roundTrip({ semantic_model: [{ name: 'm', custom_extensions: [entry({ domains, other: 1 })] }] });
    expect(actual).toBe(expected);
  });

  it('a dataset is the same element with and without a domain', () => {
    const document = salesDocument();
    const moved = writeDomains(document, definition(document).custom_extensions && [], {});
    const [a, b] = [document, moved].map((d) => itemByKey(read({ document: d, rows: [], parts: [] }), 'dataset', 'orders').side.fragment);
    expect(b).toEqual(a);
  });

  it('attaching puts back what detaching took, and setKnectaValues writes the same', () => {
    const element = { name: 'x', custom_extensions: [dbt, entry({ label: 'X' })] };
    const written = copy(element);
    setKnectaValues(written, { domain: 'Sales' });
    expect(attachKnectaValues(element, { domain: 'Sales' })).toEqual(written);
    expect(detachKnectaValues(written, ['domain'])).toEqual({ element, values: { domain: 'Sales' } });
    expect(detachKnectaValues(element, ['domain'])).toEqual({ element, values: {} });
  });
});
