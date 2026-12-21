/**
 * SMQ.9 (#317): deterministic consistency checks, sanitising the reviewer's
 * answer, combining two verify passes and the compact view.
 */
import {
  buildElementIndex,
  combinePasses,
  compactView,
  consistencyFindings,
  isRepairable,
  sanitiseReviewerFindings,
  storedFinding,
  VerifyFinding,
} from '../verify-findings';
import type { TableProfile } from '../../profile/table-profile';

const expr = (e: string) => ({ dialects: [{ dialect: 'ANSI_SQL', expression: e }] });

function doc(over: { datasets?: any[]; relationships?: any[]; metrics?: any[] } = {}) {
  return {
    semantic_model: [
      {
        name: 'Shop',
        datasets: over.datasets ?? [
          {
            name: 'orders',
            source: 'shop.public.orders',
            primary_key: ['id'],
            description: 'Customer orders',
            fields: [
              { name: 'id', expression: expr('id'), description: 'Order id' },
              { name: 'status', expression: expr('status'), description: 'Lifecycle state of the order', ai_context: { sample_data: ['SECRET-VALUE'] } },
              { name: 'created', expression: expr('created'), description: 'When created', dimension: { is_time: true } },
            ],
          },
          {
            name: 'customers',
            source: 'shop.public.customers',
            primary_key: ['id'],
            description: 'Customers',
            fields: [{ name: 'id', expression: expr('id'), description: 'Customer id' }],
          },
        ],
        relationships: over.relationships ?? [
          { name: 'orders_to_customers', from: 'orders', to: 'customers', from_columns: ['customer_id'], to_columns: ['id'] },
        ],
        metrics: over.metrics ?? [{ name: 'order_count', expression: expr('COUNT(orders.id)'), description: 'Orders' }],
      },
    ],
  };
}

function profile(table: string, columns: Array<Partial<TableProfile['columns'][number]> & { name: string }>): TableProfile {
  return {
    table: `public.${table}`,
    schema: 'public',
    name: table,
    status: 'profiled',
    comment: null,
    rowCountEstimate: 10,
    sampledRows: 10,
    sampleRowsLimit: 1000,
    columns: columns.map((c) => ({
      dataType: 'text',
      kind: 'text',
      isPrimaryKey: false,
      isNullable: true,
      comment: null,
      status: 'profiled',
      distinctCount: 3,
      emptyCount: 0,
      emptyShare: 0,
      isUnique: false,
      allEmpty: false,
      min: null,
      max: null,
      dateFormat: null,
      sampleValues: [],
      ...c,
    })) as any,
    foreignKeys: [],
    declaredUniqueKeys: [],
    uniqueKeyCandidates: [],
    warehouseQueries: 0,
  } as TableProfile;
}

describe('consistencyFindings (SMQ.9)', () => {
  it('finds nothing in a consistent model with profiles', () => {
    const profiles = [profile('orders', [{ name: 'created', dataType: 'timestamp' }])];
    expect(consistencyFindings(doc(), profiles).findings).toEqual([]);
  });

  it('flags a missing description, a description that repeats the name and duplicate descriptions', () => {
    const d = doc({
      datasets: [
        { name: 'a', source: 's.a', primary_key: ['id'], fields: [{ name: 'order_date', expression: expr('order_date'), description: 'Order date.' }] },
        { name: 'b', source: 's.b', primary_key: ['id'], description: 'Same text', fields: [] },
        { name: 'c', source: 's.c', primary_key: ['id'], description: 'same text', fields: [] },
      ],
      relationships: [
        { name: 'ab', from: 'a', to: 'b', from_columns: ['x'], to_columns: ['id'] },
        { name: 'cb', from: 'c', to: 'b', from_columns: ['x'], to_columns: ['id'] },
      ],
    });
    const kinds = consistencyFindings(d).findings.map((f) => [f.elementKey, f.kind]);
    expect(kinds).toEqual(
      expect.arrayContaining([
        ['a', 'missing_description'],
        ['a.order_date', 'description_repeats_name'],
        ['b', 'duplicate_description'],
        ['c', 'duplicate_description'],
      ]),
    );
  });

  it('flags a time dimension whose profile shows no date, and is inconclusive without a profile', () => {
    const noDate = [profile('orders', [{ name: 'created', dataType: 'text', dateFormat: null }])];
    expect(consistencyFindings(doc(), noDate).findings).toEqual([
      expect.objectContaining({ elementKey: 'orders.created', elementKind: 'field', kind: 'time_without_date', source: 'consistency' }),
    ]);
    const asText = [profile('orders', [{ name: 'created', dataType: 'text', dateFormat: 'YYYY-MM-DD' }])];
    expect(consistencyFindings(doc(), asText).findings).toEqual([]);
    const none = consistencyFindings(doc(), []);
    expect(none.findings).toEqual([]);
    expect(none.inconclusive).toBe(1);
  });

  it('flags a dataset with no key and no unique column, inconclusive without a profile', () => {
    const d = doc({
      datasets: [{ name: 'events', source: 'shop.public.events', description: 'Events', fields: [{ name: 'x', expression: expr('x'), description: 'X value' }] }],
      relationships: [],
    });
    expect(consistencyFindings(d, [profile('events', [{ name: 'x' }])]).findings).toEqual([
      expect.objectContaining({ elementKey: 'events', kind: 'no_key' }),
    ]);
    expect(consistencyFindings(d, [profile('events', [{ name: 'x', isUnique: true }])]).findings).toEqual([]);
    expect(consistencyFindings(d, []).inconclusive).toBe(1);
  });

  it('reports an isolated dataset as informational, never repairable', () => {
    const d = doc({ relationships: [] });
    const f = consistencyFindings(d, [profile('orders', [{ name: 'created', dataType: 'date' }])]).findings;
    expect(f.map((x) => [x.elementKey, x.kind, x.informational])).toEqual([
      ['orders', 'isolated_dataset', true],
      ['customers', 'isolated_dataset', true],
    ]);
    expect(f.some(isRepairable)).toBe(false);
  });
});

describe('sanitiseReviewerFindings (SMQ.9)', () => {
  const index = buildElementIndex(doc());

  it('ties findings to element keys and drops unknown keys, counting them', () => {
    const out = sanitiseReviewerFindings(
      {
        findings: [
          { elementKey: 'orders.status', kind: 'wrong_description', message: 'Thin', suggestedFix: 'Explain values' },
          { elementKey: 'ORDERS', kind: 'missing_instruction', message: 'Needs a filter', suggestedFix: null },
          { elementKey: 'orders_to_customers', kind: 'other', message: 'Odd join' },
          { elementKey: 'order_count', kind: 'ambiguous_name', message: 'Vague' },
          { elementKey: 'invoices', kind: 'other', message: 'Invented' },
          { elementKey: 'orders.nope', kind: 'other', message: 'Invented field' },
        ],
      },
      index,
    );
    expect(out.ok).toBe(true);
    expect(out.dropped).toBe(2);
    expect(out.findings.map((f) => [f.elementKey, f.elementKind, f.kind, !!f.suggestedFix])).toEqual([
      ['orders.status', 'field', 'wrong_description', true],
      ['orders', 'dataset', 'missing_instruction', false],
      ['orders_to_customers', 'relationship', 'other', false],
      ['order_count', 'metric', 'ambiguous_name', false],
    ]);
    // A relationship finding is never repairable, even with a fix
    expect(isRepairable({ ...out.findings[2], suggestedFix: 'x' })).toBe(false);
    expect(isRepairable(out.findings[0])).toBe(true);
  });

  it('counts entries that do not match the schema, drops duplicates, and refuses an answer without a list', () => {
    const out = sanitiseReviewerFindings(
      {
        findings: [
          { elementKey: 'orders', kind: 'made_up_kind', message: 'x' },
          { elementKey: 'orders', kind: 'other' },
          { elementKey: 'orders', kind: 'other', message: 'a' },
          { elementKey: 'orders', kind: 'other', message: 'b' },
        ],
      },
      index,
    );
    expect(out.invalid).toBe(2);
    expect(out.findings).toHaveLength(1);
    expect(sanitiseReviewerFindings({ answer: 'fine' }, index).ok).toBe(false);
    expect(sanitiseReviewerFindings(null, index).ok).toBe(false);
  });

  it('keeps the suggested fix out of the stored finding', () => {
    const [f] = sanitiseReviewerFindings({ findings: [{ elementKey: 'orders', kind: 'other', message: 'm', suggestedFix: 'SECRET-FIX' }] }, index).findings;
    expect(JSON.stringify(storedFinding(f))).not.toContain('SECRET-FIX');
    expect(storedFinding(f).hasSuggestedFix).toBe(true);
  });
});

describe('combinePasses (SMQ.9)', () => {
  const f = (key: string, status: VerifyFinding['status'], pass: number): VerifyFinding => ({
    elementKey: key, elementKind: 'field', source: 'reviewer', kind: 'wrong_description', message: 'm', status, pass,
  });

  it('keeps repaired and open first-pass findings; a finding raised again is open from the second pass', () => {
    const out = combinePasses(
      [f('a.x', 'repaired', 1), f('a.y', 'open', 1), f('a.z', 'repaired', 1)],
      [f('a.z', 'open', 2), f('a.w', 'open', 2)],
    );
    expect(out.map((x) => [x.elementKey, x.status, x.pass])).toEqual([
      ['a.z', 'open', 2],
      ['a.w', 'open', 2],
      ['a.x', 'repaired', 1],
      ['a.y', 'open', 1],
    ]);
  });
});

describe('compactView (SMQ.9)', () => {
  it('holds keys, descriptions and flags, never a sample value', () => {
    const view = compactView(doc());
    const text = JSON.stringify(view);
    expect(text).toContain('"key":"orders.status"');
    expect(text).toContain('"is_time":true');
    expect(text).not.toContain('SECRET-VALUE');
  });

  it('limits a group view to its datasets, their joins and the metrics that use them', () => {
    const view = compactView(doc(), new Set(['customers'])) as any;
    expect(view.datasets.map((d: any) => d.key)).toEqual(['customers']);
    expect(view.relationships).toEqual([]);
    expect(view.metrics).toEqual([]);
  });
});
