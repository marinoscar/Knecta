import { AI_FEATURES } from '../ai-usage-features';
import { aiUsageSummaryQuerySchema, aiUsageUsersQuerySchema, myAiUsageQuerySchema } from '../dto/ai-usage-query.dto';

const ID = '123e4567-e89b-42d3-a456-426614174000';

describe('the query of the AI usage statistics (#992)', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-25T23:59:59Z') }));
  afterEach(() => jest.useRealTimers());

  it('is the last 30 UTC days when no day is given, and 30 days up to `to` with only that', () => {
    expect(aiUsageSummaryQuerySchema.parse({})).toEqual({ from: '2026-11-26', to: '2026-12-25' });
    expect(aiUsageSummaryQuerySchema.parse({ from: '', to: '2026-03-01', userId: '', feature: '', model: '' })).toEqual({ from: '2026-01-31', to: '2026-03-01' });
    expect(aiUsageSummaryQuerySchema.parse({ from: '2026-12-25' })).toEqual({ from: '2026-12-25', to: '2026-12-25' });
  });

  it('takes up to 366 days, both ends included', () => {
    expect(aiUsageSummaryQuerySchema.safeParse({ from: '2024-01-01', to: '2024-12-31' }).success).toBe(true);
    expect(aiUsageSummaryQuerySchema.safeParse({ from: '2023-12-31', to: '2024-12-31' }).success).toBe(false);
  });

  it.each([
    { from: '2026-02-30' },
    { to: '2026-13-01' },
    { from: '1999-12-31', to: '2000-01-01' },
    { from: '2026-12-01T00:00:00Z' },
    { from: 'yesterday' },
    { from: ['2026-12-01', '2026-12-02'] },
    { from: '2026-12-10', to: '2026-12-09' },
    { from: '2026-12-26' },
    { from: '2025-01-01' },
    { feature: 'chat' },
    { userId: 'nobody' },
    { model: 'm'.repeat(101) },
  ])('refuses %j', (query) => {
    expect(aiUsageSummaryQuerySchema.safeParse(query).success).toBe(false);
  });

  it('takes every feature, a person and a model', () => {
    for (const feature of AI_FEATURES) expect(aiUsageSummaryQuerySchema.parse({ feature }).feature).toBe(feature);
    expect(aiUsageSummaryQuerySchema.parse({ userId: ID, model: 'gpt-5-mini' })).toMatchObject({ userId: ID, model: 'gpt-5-mini' });
  });

  it('drops the person from the query of your own usage and of the list', () => {
    expect(myAiUsageQuerySchema.parse({ userId: ID })).not.toHaveProperty('userId');
    expect(aiUsageUsersQuerySchema.parse({ userId: ID })).not.toHaveProperty('userId');
  });

  it('pages the list by 25, at most 100', () => {
    expect(aiUsageUsersQuerySchema.parse({})).toMatchObject({ page: 1, pageSize: 25 });
    expect(aiUsageUsersQuerySchema.parse({ page: '2', pageSize: '100' })).toMatchObject({ page: 2, pageSize: 100 });
    for (const query of [{ page: '0' }, { pageSize: '101' }, { page: 'x' }]) expect(aiUsageUsersQuerySchema.safeParse(query).success).toBe(false);
  });
});
