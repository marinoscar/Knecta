import { conceptAttributesQuerySchema } from './business-slices.dto';

describe('conceptAttributesQuerySchema (#512)', () => {
  const parse = (query: object) => conceptAttributesQuerySchema.safeParse(query);
  const names = (n: number) => Array.from({ length: n }, (_, i) => `C${i}`);

  it('rejects no concept: absent, empty or blank', () => {
    for (const query of [{}, { concept: [] }, { concept: '' }, { concept: ['  ', ''] }]) {
      const result = parse(query);
      expect(result.success).toBe(false);
      expect(result.error!.issues[0].message).toBe('Name at least one concept');
    }
  });

  it('turns a single string into a one-item array and trims names', () => {
    expect(parse({ concept: ' Well ' }).data).toEqual({ concept: ['Well'] });
  });

  it('accepts 100 names and rejects 101', () => {
    expect(parse({ concept: names(100) }).data!.concept).toHaveLength(100);
    const result = parse({ concept: names(101) });
    expect(result.success).toBe(false);
    expect(result.error!.issues[0].message).toBe('Name at most 100 concepts');
  });

  it('collapses duplicates (after trimming) before the cap, keeping the first position', () => {
    expect(parse({ concept: ['B', 'A', ' B', 'A'] }).data!.concept).toEqual(['B', 'A']);
    expect(parse({ concept: [...names(100), ...names(100)] }).data!.concept).toHaveLength(100);
  });

  it('never splits a name on commas', () => {
    expect(parse({ concept: 'Sales, net' }).data!.concept).toEqual(['Sales, net']);
  });

  it('accepts a name of 200 characters and rejects a longer one', () => {
    expect(parse({ concept: 'x'.repeat(200) }).success).toBe(true);
    expect(parse({ concept: 'x'.repeat(201) }).success).toBe(false);
  });
});
