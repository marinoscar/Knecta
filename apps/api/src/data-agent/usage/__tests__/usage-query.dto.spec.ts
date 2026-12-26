import { usageElementsQuerySchema, usageExportQuerySchema, usagePatternsQuerySchema, usageSummaryQuerySchema } from '../dto/usage-query.dto';

const FROM = '2026-12-01T00:00:00Z';

describe('usage queries', () => {
  it('have defaults', () => {
    expect(usageSummaryQuerySchema.parse({})).toEqual({});
    expect(usagePatternsQuerySchema.parse({})).toEqual({ sort: 'answers', page: 1, pageSize: 50 });
    expect(usageElementsQuerySchema.parse({ kind: 'metric' })).toEqual({ kind: 'metric', used: true, page: 1, pageSize: 50 });
    expect(usageExportQuerySchema.parse({})).toEqual({ format: 'csv' });
  });

  it('read `used=false` as false', () => {
    expect(usageElementsQuerySchema.parse({ kind: 'field', used: 'false' }).used).toBe(false);
  });

  it.each([
    [usageSummaryQuerySchema, { from: '2026-12-01' }],
    [usageSummaryQuerySchema, { from: FROM, to: FROM }],
    [usagePatternsQuerySchema, { status: 'none' }],
    [usagePatternsQuerySchema, { sort: 'cost' }],
    [usagePatternsQuerySchema, { pageSize: '101' }],
    [usagePatternsQuerySchema, { page: '0' }],
    [usageElementsQuerySchema, {}],
    [usageElementsQuerySchema, { kind: 'table' }],
    [usageElementsQuerySchema, { kind: 'field', used: '1' }],
    [usageExportQuerySchema, { format: 'xlsx' }],
  ])('refuse a bad value (%#)', (schema, query) => {
    expect(schema.safeParse(query).success).toBe(false);
  });
});
