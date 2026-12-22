/**
 * SMQ.9 (#317): the repair whitelist. A repair changes only a description,
 * a label, synonyms, instructions and `is_time`; it never changes a key, a
 * relationship or a metric expression, and an edit that would is not applied.
 */
import { applyRepairEdits, markRepaired, structureSignature } from '../repair-edits';
import { buildElementIndex, VerifyFinding } from '../verify-findings';
import { checkOssieDocument } from '../../osi/ossie-document';
import { datasetLabel } from '../../osi/knecta-extensions';
import type { TableProfile } from '../../profile/table-profile';

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

function doc(): Record<string, any> {
  const raw = {
    semantic_model: [
      {
        name: 'Shop',
        datasets: [
          {
            name: 'orders',
            source: 'shop.public.orders',
            primary_key: ['id'],
            label: 'Orders',
            description: 'Orders',
            ai_context: 'Use for sales',
            fields: [
              { name: 'id', expression: expr('id'), description: 'Order id' },
              { name: 'created', expression: expr('created'), description: 'Created', dimension: { is_time: false }, ai_context: { data_type: 'timestamp without time zone' } },
              { name: 'discount', expression: expr('discount'), description: 'Discount', ai_context: { data_type: 'real' } },
              { name: 'comment', expression: expr('comment'), description: 'Comment', ai_context: { data_type: 'text' } },
              { name: 'shipped_on', expression: expr('shipped_on'), description: 'Shipped', ai_context: { data_type: 'text' } },
              { name: 'paid_on', expression: expr('paid_on'), description: 'Paid', dimension: { is_time: true }, ai_context: { data_type: 'date' } },
            ],
          },
          { name: 'customers', source: 'shop.public.customers', primary_key: ['id'], description: 'Customers', fields: [{ name: 'id', expression: expr('id'), description: 'Id' }] },
        ],
        relationships: [
          { name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] },
        ],
        metrics: [{ name: 'order_count', expression: expr('COUNT(orders.id)'), description: 'Orders' }],
      },
    ],
  };
  // The repair runs on the normalized document verify_model produced
  return checkOssieDocument(raw).document as Record<string, any>;
}

const finding = (elementKey: string, elementKind: VerifyFinding['elementKind'], suggestedFix: string | null = 'fix it'): VerifyFinding => ({
  elementKey, elementKind, source: 'reviewer', kind: 'wrong_description', message: 'm', ...(suggestedFix ? { suggestedFix } : {}), status: 'open', pass: 1,
});

const edit = (elementKey: string, values: Record<string, unknown>) => ({
  elementKey, description: null, label: null, synonyms: null, instructions: null, is_time: null, ...values,
});

function run(document: Record<string, any>, edits: unknown[], targets: VerifyFinding[], profiles: TableProfile[] = []) {
  return applyRepairEdits(document, { edits }, buildElementIndex(document), targets, profiles);
}

/** The profile of `orders`: only what the time-flag rule reads. */
function ordersProfile(): TableProfile[] {
  const col = (name: string, dataType: string, dateFormat: string | null = null) => ({ name, dataType, dateFormat, status: 'profiled' });
  return [
    {
      table: 'public.orders',
      name: 'orders',
      columns: [
        col('id', 'integer'),
        col('created', 'timestamp without time zone'),
        col('discount', 'real'),
        col('comment', 'text'),
        col('shipped_on', 'text', 'YYYY-MM-DD'),
        col('paid_on', 'date'),
      ],
    },
  ] as unknown as TableProfile[];
}

const field = (document: any, name: string) => document.semantic_model[0].datasets[0].fields.find((f: any) => f.name === name);

describe('applyRepairEdits (SMQ.9)', () => {
  it('applies the five repairable properties in code, leaving the structure unchanged', () => {
    const d = doc();
    const before = JSON.stringify(d);
    const out = run(
      d,
      [
        edit('orders', { description: 'Sales orders', label: 'Sales orders', synonyms: ['sales', 'sales'], instructions: 'Exclude test orders' }),
        edit('orders.created', { is_time: true, label: 'Created at' }),
        edit('order_count', { description: 'Number of orders', synonyms: ['orders'] }),
      ],
      [finding('orders', 'dataset'), finding('orders.created', 'field'), finding('order_count', 'metric')],
    );
    expect(JSON.stringify(d)).toBe(before); // the input is not mutated
    expect(out.records.map((r) => [r.elementKey, r.status, r.fields])).toEqual([
      ['orders', 'applied', ['description', 'label', 'synonyms', 'instructions']],
      ['orders.created', 'applied', ['label', 'is_time']],
      ['order_count', 'applied', ['description', 'synonyms']],
    ]);
    const def = (out.document as any).semantic_model[0];
    const orders = def.datasets[0];
    expect(orders.description).toBe('Sales orders');
    expect(datasetLabel(orders)).toBe('Sales orders');
    // A string ai_context keeps its text as the instructions it was
    expect(orders.ai_context).toEqual({ instructions: 'Exclude test orders', synonyms: ['sales'] });
    // `created` is a timestamp column: the flag agrees with its data type
    expect(orders.fields[1]).toMatchObject({ label: 'Created at', dimension: { is_time: true } });
    expect(def.metrics[0]).toMatchObject({ description: 'Number of orders', ai_context: { synonyms: ['orders'] } });
    expect(structureSignature(out.document)).toBe(structureSignature(d));
    expect(checkOssieDocument(out.document).schema.valid).toBe(true);
  });

  it('never changes a key, a name, an expression or a relationship', () => {
    const d = doc();
    const out = run(
      d,
      [
        edit('order_count', { description: 'x', expression: 'SUM(orders.id)' }),
        edit('orders', { description: 'x', name: 'sales', primary_key: ['other'] }),
        edit('orders_to_customers', { description: 'joins orders' }),
      ],
      [finding('order_count', 'metric'), finding('orders', 'dataset'), finding('orders_to_customers', 'relationship')],
    );
    expect(out.records.map((r) => [r.elementKey, r.status, r.reason, r.fields])).toEqual([
      ['order_count', 'not_applied', 'forbidden_property', ['description', 'expression']],
      ['orders', 'not_applied', 'forbidden_property', ['description', 'name', 'primary_key']],
      ['orders_to_customers', 'not_applied', 'not_repairable', ['description']],
    ]);
    expect(JSON.stringify(out.document)).toBe(JSON.stringify(d));
  });

  it('refuses a property that does not apply to the kind, an invalid value, and an edit with no finding', () => {
    const d = doc();
    const out = run(
      d,
      [
        edit('order_count', { label: 'Order count' }),
        edit('orders', { is_time: true }),
        edit('orders.id', { description: '   ' }),
        edit('customers', { description: 'Buyers' }),
        edit('ghost', { description: 'x' }),
        'not an object',
      ],
      [finding('order_count', 'metric'), finding('orders', 'dataset'), finding('orders.id', 'field'), finding('customers', 'dataset', null)],
    );
    expect(out.records.map((r) => [r.elementKey, r.status, r.reason])).toEqual([
      ['order_count', 'not_applied', 'not_applicable'],
      ['orders', 'not_applied', 'not_applicable'],
      ['orders.id', 'not_applied', 'invalid_value'],
      ['customers', 'not_applied', 'no_finding'],
    ]);
    expect(out.dropped).toBe(1);
    expect(out.invalid).toBe(1);
    expect(JSON.stringify(out.document)).toBe(JSON.stringify(d));
  });

  it('records a target the answer did not address and an edit that changes nothing', () => {
    const d = doc();
    const out = run(d, [edit('orders', { description: 'Orders' })], [finding('orders', 'dataset'), finding('orders.created', 'field')]);
    expect(out.records.map((r) => [r.elementKey, r.status, r.reason])).toEqual([
      ['orders', 'not_applied', 'no_change'],
      ['orders.created', 'not_applied', 'no_edit'],
    ]);
  });

  it('an over-long value is not applied', () => {
    const d = doc();
    const out = run(d, [edit('orders.id', { synonyms: [] , description: 'x'.repeat(2001) })], [finding('orders.id', 'field')]);
    expect(out.records[0]).toMatchObject({ status: 'not_applied', reason: 'invalid_value' });
  });

  describe('is_time follows the evidence (#511)', () => {
    it('does not flag a numeric or plain text column as time, and still applies the description', () => {
      const d = doc();
      const out = run(
        d,
        [
          edit('orders.discount', { description: 'Discount applied to the unit price', is_time: true }),
          edit('orders.comment', { description: 'Free text comment', is_time: true }),
        ],
        [finding('orders.discount', 'field'), finding('orders.comment', 'field')],
        ordersProfile(),
      );
      expect(out.records).toEqual([
        { elementKey: 'orders.discount', elementKind: 'field', status: 'applied', fields: ['description'], notAppliedFields: ['is_time'], reason: 'not_supported_by_evidence' },
        { elementKey: 'orders.comment', elementKind: 'field', status: 'applied', fields: ['description'], notAppliedFields: ['is_time'], reason: 'not_supported_by_evidence' },
      ]);
      expect(field(out.document, 'discount').description).toBe('Discount applied to the unit price');
      expect(field(out.document, 'discount').dimension).toBeUndefined();
      expect(field(out.document, 'comment').description).toBe('Free text comment');
      expect(field(out.document, 'comment').dimension).toBeUndefined();
    });

    it('an edit that only sets an unsupported is_time is not applied', () => {
      const d = doc();
      const out = run(d, [edit('orders.discount', { is_time: true })], [finding('orders.discount', 'field')], ordersProfile());
      expect(out.records).toEqual([
        { elementKey: 'orders.discount', elementKind: 'field', status: 'not_applied', fields: ['is_time'], reason: 'not_supported_by_evidence' },
      ]);
      expect(JSON.stringify(out.document)).toBe(JSON.stringify(d));
    });

    it('flags a text column with a detected date format', () => {
      const d = doc();
      const out = run(d, [edit('orders.shipped_on', { is_time: true })], [finding('orders.shipped_on', 'field')], ordersProfile());
      expect(out.records).toEqual([{ elementKey: 'orders.shipped_on', elementKind: 'field', status: 'applied', fields: ['is_time'] }]);
      expect(field(out.document, 'shipped_on').dimension).toEqual({ is_time: true });
    });

    it('without a profile a text column is not flagged: there is no evidence of a date', () => {
      const d = doc();
      const out = run(d, [edit('orders.shipped_on', { is_time: true })], [finding('orders.shipped_on', 'field')]);
      expect(out.records[0]).toMatchObject({ status: 'not_applied', reason: 'not_supported_by_evidence' });
      expect(field(out.document, 'shipped_on').dimension).toBeUndefined();
    });

    it('does not unflag a date-typed column', () => {
      const d = doc();
      const out = run(
        d,
        [edit('orders.paid_on', { is_time: false, description: 'Date the order was paid' })],
        [finding('orders.paid_on', 'field')],
        ordersProfile(),
      );
      expect(out.records).toEqual([
        { elementKey: 'orders.paid_on', elementKind: 'field', status: 'applied', fields: ['description'], notAppliedFields: ['is_time'], reason: 'not_supported_by_evidence' },
      ]);
      expect(field(out.document, 'paid_on')).toMatchObject({ description: 'Date the order was paid', dimension: { is_time: true } });
    });
  });

  it('marks only open repairable findings of applied elements as repaired', () => {
    const records = [
      { elementKey: 'orders', elementKind: 'dataset' as const, status: 'applied' as const, fields: ['description'] },
      { elementKey: 'customers', elementKind: 'dataset' as const, status: 'not_applied' as const, fields: [], reason: 'no_edit' as const },
    ];
    const out = markRepaired(
      [finding('orders', 'dataset'), finding('orders', 'dataset', null), finding('customers', 'dataset')],
      records,
    );
    expect(out.map((f) => f.status)).toEqual(['repaired', 'open', 'open']);
  });
});
