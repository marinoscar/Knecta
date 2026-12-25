import {
  applyCardinality,
  isMarkedSensitive,
  looksNonText,
  selectFieldCandidates,
} from './field-selection';
import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../common/schemas/settings.schema';
import { prepareOssieDocument } from '../../semantic-models/agent/osi/ossie-document';

const text = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  ai_context: { data_type: 'character varying', ...extra },
});

const MODEL = {
  semantic_model: [
    {
      name: 'Shop',
      datasets: [
        {
          name: 'customers',
          source: 'shop.public.customers',
          primary_key: ['customer_code'],
          fields: [
            text('customer_code'),
            text('state'),
            text('segment'),
            text('email'),
            text('customer_name'),
            text('region_id'),
            { ...text('signup_date'), dimension: { is_time: true } },
            text('created_on', { data_type: 'timestamp without time zone' }),
            text('loyalty_tier', { sensitive: true }),
            text('notes', { classification: 'PII' }),
            { name: 'age', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'age' }] }, ai_context: { data_type: 'integer' } },
            { name: 'legacy', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'legacy' }] } },
            { name: 'full_label', expression: { dialects: [{ dialect: 'ANSI_SQL', expression: "first || ' ' || last" }] }, ai_context: { data_type: 'text' } },
            text('country', { is_primary_key: false }),
            text('ext_marked'),
          ],
        },
        {
          name: 'orders',
          source: 'public.orders',
          fields: [text('order_ref'), text('status')],
        },
      ],
      relationships: [
        { name: 'orders_customers', from: 'orders', to: 'customers', from_columns: ['order_ref'], to_columns: ['customer_code'] },
      ],
    },
  ],
};
// A custom extension can mark a field sensitive too
(MODEL.semantic_model[0].datasets[0].fields.find((f: any) => f.name === 'ext_marked') as any).custom_extensions = [
  { vendor_name: 'COMMON', data: JSON.stringify({ pii: true }) },
];

describe('value index field selection', () => {
  const { candidates, skipped, timeFields } = selectFieldCandidates(MODEL, 'shopdb', { denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS });
  const reason = (field: string) => skipped.find((s) => s.field === field)?.reason;

  it('keeps plain text fields with their warehouse location', () => {
    expect(candidates.map((c) => `${c.dataset}.${c.field}`)).toEqual([
      'customers.state',
      'customers.segment',
      'customers.legacy',
      'customers.country',
      'orders.order_ref',
      'orders.status',
    ]);
    expect(candidates[0]).toMatchObject({ database: 'shop', schema: 'public', table: 'customers', column: 'state', typeKnown: true });
    expect(candidates[5]).toMatchObject({ database: 'shopdb', schema: 'public', table: 'orders' });
  });

  it('skips keys: primary key and id-like names, but keeps foreign-key codes', () => {
    expect(reason('customer_code')).toBe('key');
    expect(reason('region_id')).toBe('key');
    // order_ref is a relationship column, not a key of its dataset: a code a filter can name
    expect(reason('order_ref')).toBeUndefined();
  });

  it('skips time fields, non-text and calculated fields; a field without a type is left to its values', () => {
    expect(reason('signup_date')).toBe('time');
    expect(reason('created_on')).toBe('time');
    expect(reason('age')).toBe('not_text');
    expect(reason('full_label')).toBe('calculated');
    expect(reason('legacy')).toBeUndefined();
    expect(candidates.find((c) => c.field === 'legacy')!.typeKnown).toBe(false);
  });

  it('tells number, date and boolean values from text', () => {
    expect(looksNonText(['1', '2.5', '-3'])).toBe(true);
    expect(looksNonText(['2024-01-31', '2024-02-01 10:00:00'])).toBe(true);
    expect(looksNonText(['true', 'false'])).toBe(true);
    expect(looksNonText(['CA', '12'])).toBe(false);
    expect(looksNonText([])).toBe(false);
  });

  it('skips deny-pattern names and fields marked sensitive', () => {
    expect(reason('email')).toBe('deny_pattern');
    expect(reason('customer_name')).toBe('deny_pattern');
    expect(reason('loyalty_tier')).toBe('sensitive');
    expect(reason('notes')).toBe('sensitive');
    expect(reason('ext_marked')).toBe('sensitive');
  });

  it('skips a name or a label written with spaces, hyphens or dots, whatever its letter case (#738)', () => {
    const names = ['E-Mail', 'Full Name', 'full.name', 'EMAIL', 'full_name', 'Order Status', 'Product Name'];
    const labelled = { ...text('contact'), label: 'E-Mail' };
    const model = { semantic_model: [{ datasets: [{ name: 'people', source: 'shop.public.people', fields: [...names.map((n) => text(n)), labelled] }] }] };
    const { skipped } = selectFieldCandidates(model, 'shop', { denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS });
    expect(skipped.filter((s) => s.reason === 'deny_pattern').map((s) => s.field)).toEqual(['E-Mail', 'Full Name', 'full.name', 'EMAIL', 'full_name', 'contact']);
  });

  it('still matches a pattern written for a label with `_` for its spaces only (#738)', () => {
    const model = { semantic_model: [{ datasets: [{ name: 'd', source: 'a.b.d', fields: [{ ...text('x'), label: 'Part-time Reason' }] }] }] };
    expect(selectFieldCandidates(model, 'a', { denyPatterns: ['^part-time_reason$'] }).skipped).toEqual([{ dataset: 'd', field: 'x', reason: 'deny_pattern' }]);
  });

  it('uses the deny patterns of the setting', () => {
    const result = selectFieldCandidates(MODEL, 'shopdb', { denyPatterns: ['^state$', 'segment'] });
    expect(result.skipped.find((s) => s.field === 'state')?.reason).toBe('deny_pattern');
    expect(result.skipped.find((s) => s.field === 'email')).toBeUndefined();
    expect(result.candidates.map((c) => c.field)).toContain('email');
  });

  it('skips every field of a dataset marked sensitive', () => {
    expect(isMarkedSensitive({ ai_context: { tags: ['finance', 'Restricted'] } })).toBe(true);
    expect(isMarkedSensitive({ ai_context: 'plain text' })).toBe(false);
    const model = { semantic_model: [{ datasets: [{ name: 'hr', source: 'a.b.hr', ai_context: { sensitive: true }, fields: [text('dept')] }] }] };
    expect(selectFieldCandidates(model, 'a', { denyPatterns: [] }).skipped).toEqual([{ dataset: 'hr', field: 'dept', reason: 'sensitive' }]);
  });

  it('reads data_type and is_primary_key from the Knecta extension too (SMQ.4): same selection', () => {
    const { document, normalization } = prepareOssieDocument(MODEL);
    expect(normalization.knectaValuesMoved.values).toBeGreaterThan(0);
    const moved = (document as any).semantic_model[0].datasets[0].fields.find((f: any) => f.name === 'age');
    expect(moved.ai_context).toEqual({});
    expect(selectFieldCandidates(document, 'shopdb', { denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS })).toEqual({ candidates, skipped, timeFields });
  });

  it('parses one-, two- and three-part sources', () => {
    const located = (source: string) => {
      const model = { semantic_model: [{ name: 'm', datasets: [{ name: 'd', source, fields: [text('status')] }] }] };
      const [c] = selectFieldCandidates(model as any, 'x', { denyPatterns: [] }).candidates;
      return c && { database: c.database, schema: c.schema, table: c.table };
    };
    expect(located('"db"."s"."t"')).toEqual({ database: 'db', schema: 's', table: 't' });
    expect(located('s.t')).toEqual({ database: 'x', schema: 's', table: 't' });
    expect(located('t')).toEqual({ database: 'x', schema: '', table: 't' });
    expect(located('')).toBeUndefined();
  });

  describe('cardinality', () => {
    const c = (field: string) => ({ dataset: 'd', field, database: 'db', schema: 's', table: 't', column: field, typeKnown: true });

    it('caps values per field and fields per ontology, lowest distinct count first', () => {
      const { selected, skipped: out } = applyCardinality(
        [
          { candidate: c('a'), distinctCount: 50 },
          { candidate: c('b'), distinctCount: 1001 },
          { candidate: c('c'), distinctCount: 3 },
          { candidate: c('d'), distinctCount: 0 },
          { candidate: c('e'), distinctCount: 10 },
          { candidate: c('f'), distinctCount: 1000 },
        ],
        { maxValuesPerField: 1000, maxFieldsPerOntology: 3 },
      );
      expect(selected.map((s) => [s.candidate.field, s.distinctCount])).toEqual([
        ['c', 3],
        ['e', 10],
        ['a', 50],
      ]);
      expect(out).toEqual(
        expect.arrayContaining([
          { dataset: 'd', field: 'b', distinctCount: 1001, reason: 'too_many_values' },
          { dataset: 'd', field: 'd', distinctCount: 0, reason: 'no_values' },
          { dataset: 'd', field: 'f', distinctCount: 1000, reason: 'field_cap' },
        ]),
      );
    });
  });
});
