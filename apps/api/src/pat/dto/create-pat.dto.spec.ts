import { createPatSchema } from './create-pat.dto';

describe('createPatSchema', () => {
  const valid = { name: '  CI token  ', durationValue: 30, durationUnit: 'days' };

  it('accepts a valid body and trims the name', () => {
    const r = createPatSchema.safeParse(valid);
    expect(r.success).toBe(true);
    expect(r.success && r.data.name).toBe('CI token');
  });

  it.each([
    ['empty name after trim', { ...valid, name: '   ' }],
    ['name over 100 characters', { ...valid, name: 'x'.repeat(101) }],
    ['durationValue 0', { ...valid, durationValue: 0 }],
    ['durationValue 1000', { ...valid, durationValue: 1000 }],
    ['fractional durationValue', { ...valid, durationValue: 1.5 }],
    ['string durationValue', { ...valid, durationValue: '5' }],
    ['unknown unit', { ...valid, durationUnit: 'years' }],
    ['missing unit', { name: 'x', durationValue: 1 }],
  ])('rejects %s', (_label, body) => {
    expect(createPatSchema.safeParse(body).success).toBe(false);
  });

  it('accepts the bounds 1 and 999 and a 100-character name', () => {
    expect(createPatSchema.safeParse({ ...valid, durationValue: 1, durationUnit: 'minutes' }).success).toBe(true);
    expect(createPatSchema.safeParse({ ...valid, durationValue: 999, durationUnit: 'months' }).success).toBe(true);
    expect(createPatSchema.safeParse({ ...valid, name: 'y'.repeat(100) }).success).toBe(true);
  });
});
