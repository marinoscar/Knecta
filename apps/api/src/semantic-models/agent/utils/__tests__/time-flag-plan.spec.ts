import { clearTimeFlagsInDocument, planTimeFlags } from '../time-flag-plan';

const flagged = (name: string, dataType?: string, extra: Record<string, unknown> = {}) => ({
  name,
  expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
  dimension: { is_time: true },
  ...(dataType === undefined
    ? {}
    : { custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { data_type: dataType } }) }] }),
  ...extra,
});
const doc = (fields: unknown[], source = 'lake.main.visits') => ({
  version: '0.1.1',
  semantic_model: [{ name: 'clinic', datasets: [{ name: 'visits', source, fields }] }],
});
const planOne = (field: unknown, source?: string) => planTimeFlags(doc([field], source))[0];

describe('planTimeFlags (#561)', () => {
  it.each(['date', 'timestamp', 'timestamptz', 'timestamp without time zone', 'TIMESTAMP_NTZ(9)', 'timestamp_ns', 'time'])(
    'keeps the flag on a %s field',
    (type) => {
      expect(planOne(flagged('seen_at', type))).toEqual({ key: 'visits.seen_at', field: 'seen_at', decision: 'keep', reason: 'date_type' });
    },
  );

  it.each(['real', 'integer', 'numeric(10,2)', 'boolean', 'json', 'uuid'])('clears the flag on a %s field', (type) => {
    expect(planOne(flagged('discount', type))).toMatchObject({ decision: 'clear', reason: 'not_a_date_type' });
  });

  it.each([undefined, '', '  '])('leaves a field with no recorded type (%p)', (type) => {
    expect(planOne(flagged('x', type))).toMatchObject({ decision: 'left', reason: 'unknown_type' });
  });

  it('asks for a probe of a text field, naming its column in the original case', () => {
    expect(planOne(flagged('SeenOn', 'text'))).toEqual({
      key: 'visits.SeenOn',
      field: 'SeenOn',
      decision: 'probe',
      target: { schema: 'main', table: 'visits', column: 'SeenOn' },
    });
    const renamed = flagged('seen_on', 'text', { expression: { dialects: [{ dialect: 'ANSI_SQL', expression: '"Seen On"' }] } });
    expect(planOne(renamed)).toMatchObject({ decision: 'probe', target: { column: 'Seen On' } });
    const computed = flagged('seen_on', 'text', { expression: { dialects: [{ dialect: 'ANSI_SQL', expression: "a || '-01'" }] } });
    expect(planOne(computed)).toMatchObject({ decision: 'probe', target: null });
  });

  it('reads a data type stored in ai_context (models before SMQ.4)', () => {
    expect(planOne(flagged('discount', undefined, { ai_context: { data_type: 'real' } }))).toMatchObject({ decision: 'clear' });
  });

  it('lists flagged fields only, and nothing for an empty document', () => {
    const plain = { ...flagged('a', 'real'), dimension: undefined };
    const off = { ...flagged('b', 'real'), dimension: { is_time: false } };
    expect(planTimeFlags(doc([plain, off]))).toEqual([]);
    expect(planTimeFlags(null)).toEqual([]);
  });
});

describe('clearTimeFlagsInDocument (#561)', () => {
  it('drops the dimension key, keeps other dimension content and does not change its input', () => {
    const input = doc([flagged('a', 'real'), flagged('b', 'real', { dimension: { is_time: true, note: 'x' } }), flagged('c', 'date')]);
    const before = JSON.stringify(input);
    const { document, cleared } = clearTimeFlagsInDocument(input, ['visits.a', 'visits.b', 'visits.gone']);
    const [a, b, c] = (document as any).semantic_model[0].datasets[0].fields;
    expect(cleared).toEqual(['visits.a', 'visits.b']);
    expect(a).not.toHaveProperty('dimension');
    expect(b.dimension).toEqual({ note: 'x' });
    expect(c.dimension).toEqual({ is_time: true });
    expect(JSON.stringify(input)).toBe(before);
  });
});
