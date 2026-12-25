import { z, type ZodTypeAny } from 'zod';
import { MAX_VALIDATION_FIELDS, describeValidationError } from './validation-problems';

function problems(schema: ZodTypeAny, value: unknown) {
  const parsed = schema.safeParse(value);
  if (parsed.success) throw new Error('The value validates');
  return describeValidationError(parsed.error);
}

describe('describeValidationError', () => {
  it('gives the path into nested arrays', () => {
    const schema = z.object({ items: z.array(z.object({ name: z.string() })) });

    expect(problems(schema, { items: [{ name: 'a' }, {}] })).toEqual({
      message: 'Validation failed: items.1.name: Required',
      details: { fields: [{ path: 'items.1.name', message: 'Required', code: 'invalid_type' }] },
    });
  });

  it('gives an empty path for the whole body', () => {
    const schema = z.object({ a: z.string().optional() }).refine((v) => v.a, { message: 'Nothing to update' });

    expect(problems(schema, {})).toEqual({
      message: 'Validation failed: Nothing to update',
      details: { fields: [{ path: '', message: 'Nothing to update', code: 'custom' }] },
    });
    expect(problems(schema, undefined).details.fields).toEqual([{ path: '', message: 'Required', code: 'invalid_type' }]);
  });

  it('names unrecognized keys', () => {
    const { message, details } = problems(z.object({ a: z.object({}).strict() }), { a: { foo: 1, bar: 2 } });

    expect(details.fields).toEqual([{ path: 'a', message: "Unrecognized key(s) in object: 'foo', 'bar'", code: 'unrecognized_keys' }]);
    expect(message).toBe("Validation failed: a: Unrecognized key(s) in object: 'foo', 'bar'");
  });

  it('names the first three problems and counts the rest', () => {
    const schema = z.object({ a: z.string(), b: z.string(), c: z.string(), d: z.string(), e: z.string() });

    const three = problems(schema, { d: '', e: '' });
    expect(three.message).toBe('Validation failed: a: Required; b: Required; c: Required');

    const five = problems(schema, {});
    expect(five.message).toBe('Validation failed: a: Required; b: Required; c: Required; and 2 more');
    expect(five.details.fields).toHaveLength(5);
  });

  it('lists as many problems as the limit, and says when there are more', () => {
    const schema = z.array(z.string());

    const atLimit = problems(schema, Array(MAX_VALIDATION_FIELDS).fill(1));
    expect(atLimit.details.fields).toHaveLength(MAX_VALIDATION_FIELDS);
    expect(atLimit.details).not.toHaveProperty('truncated');

    const over = problems(schema, Array(MAX_VALIDATION_FIELDS + 5).fill(1));
    expect(over.details.fields).toHaveLength(MAX_VALIDATION_FIELDS);
    expect(over.details.truncated).toBe(true);
    expect(over.message).toMatch(/; and 22 more$/);
  });

  it('never repeats the received value, which the text of Zod for an enum does', () => {
    const schema = z.object({ password: z.enum(['a', 'b']), kind: z.union([z.boolean(), z.enum(['c'])]), url: z.string().url(), n: z.literal(1) });
    const value = { password: 'SENTINEL', kind: 'SENTINEL', url: 'SENTINEL', n: 'SENTINEL' };
    expect(JSON.stringify(schema.safeParse(value).error?.issues)).toContain('SENTINEL');

    const described = problems(schema, value);

    expect(JSON.stringify(described)).not.toContain('SENTINEL');
    expect(described.details.fields[0]).toEqual({ path: 'password', message: "Invalid value. Expected 'a' | 'b'", code: 'invalid_enum_value' });
  });

  it('keeps the text a schema gives to an enum', () => {
    const schema = z.enum(['a'], { errorMap: () => ({ message: 'Invalid database type' }) });

    expect(problems(schema, 'x').details.fields[0].message).toBe('Invalid database type');
  });

  it('cuts very long keys sent by the client', () => {
    const [unknown] = problems(z.object({}).strict(), { ['k'.repeat(10_000)]: 1 }).details.fields;
    expect(unknown.message).toHaveLength(500);
    const [path] = problems(z.record(z.string()), { ['k'.repeat(10_000)]: 1 }).details.fields;
    expect(path.path).toHaveLength(200);
  });

  describe('unions', () => {
    it('tells what is wrong inside the alternative the value was meant for', () => {
      const schema = z.object({ table: z.union([z.string(), z.object({ schema: z.string(), table: z.string() })]) });

      expect(problems(schema, { table: { schema: 's' } }).details.fields).toEqual([
        { path: 'table.table', message: 'Required', code: 'invalid_type' },
      ]);
    });

    it('chooses the alternative by its literal', () => {
      const schema = z.union([
        z.object({ kind: z.literal('a'), x: z.string() }),
        z.object({ kind: z.literal('b'), y: z.string(), z: z.string() }),
      ]);

      expect(problems(schema, { kind: 'b' }).details.fields.map((f) => f.path)).toEqual(['y', 'z']);
    });

    it('tells what each alternative expects when the value is none of them', () => {
      expect(problems(z.object({ v: z.union([z.string(), z.array(z.string())]) }), { v: 1 }).details.fields).toEqual([
        { path: 'v', message: 'Expected string, received number or Expected array, received number', code: 'invalid_union' },
      ]);
    });

    it('keeps the text a schema gives to a union', () => {
      const schema = z.union([z.string(), z.number()], { errorMap: () => ({ message: 'Text or number' }) });

      expect(problems(schema, true).details.fields).toEqual([{ path: '', message: 'Text or number', code: 'invalid_union' }]);
    });
  });
});
