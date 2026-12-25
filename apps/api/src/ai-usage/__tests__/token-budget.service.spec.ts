import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import type { SystemSettingsService } from '../../settings/system-settings/system-settings.service';
import { TokenBudgetExceededException } from '../token-budget.exception';
import { TokenBudgetService } from '../token-budget.service';

describe('TokenBudgetService (#991)', () => {
  const findUnique = jest.fn();
  const aggregate = jest.fn();
  const getAiUsageSettings = jest.fn();
  const service = new TokenBudgetService(
    { user: { findUnique }, aiUsageEvent: { aggregate } } as unknown as PrismaService,
    { getAiUsageSettings } as unknown as SystemSettingsService,
  );
  const given = (own: number | null, defaultDailyTokenCap: number | null, used: number | null = 0) => {
    findUnique.mockResolvedValue({ dailyTokenCap: own });
    getAiUsageSettings.mockResolvedValue({ defaultDailyTokenCap, warnAtPercent: 80, retentionDays: 365 });
    aggregate.mockResolvedValue({ _sum: { totalTokens: used } });
  };
  const at = (now: string) => jest.useFakeTimers({ now: new Date(now), doNotFake: ['nextTick', 'setImmediate'] });

  beforeEach(() => jest.clearAllMocks());
  afterEach(() => jest.useRealTimers());

  it('without a cap: nobody is refused and the usage is not read', async () => {
    given(null, null, 5_000_000);
    await expect(service.assertWithinBudget('user-1')).resolves.toBeUndefined();
    expect(aggregate).not.toHaveBeenCalled();
    expect(await service.getBudget('user-1')).toMatchObject({ limit: null, source: 'none', used: 5_000_000, remaining: null, state: 'none' });
  });

  it('counts the rows of the person, of today, that count toward the cap', async () => {
    at('2026-12-25T23:59:59.999Z');
    given(10_000, null, null);
    expect(await service.getBudget('user-1')).toMatchObject({ used: 0, remaining: 10_000, state: 'ok', resetsAt: '2026-12-26T00:00:00.000Z' });
    expect(aggregate.mock.calls[0][0].where).toEqual({
      userId: 'user-1', usageDate: new Date('2026-12-25T00:00:00Z'), countsTowardCap: true,
    });
    at('2026-12-26T00:00:00.000Z');
    expect((await service.getBudget('user-1')).resetsAt).toBe('2026-12-27T00:00:00.000Z');
    expect(aggregate.mock.calls[1][0].where.usageDate).toEqual(new Date('2026-12-26T00:00:00Z'));
  });

  it('lets a person work until the cap, also past the warning level', async () => {
    given(null, 10_000, 9_999);
    await expect(service.assertWithinBudget('user-1')).resolves.toBeUndefined();
    expect(await service.getBudget('user-1')).toMatchObject({ source: 'default', state: 'warning', remaining: 1 });
  });

  it('refuses at the cap with 429, the figures and the seconds until midnight UTC', async () => {
    at('2026-12-25T23:58:59.500Z');
    given(10_000, 50_000, 10_000);
    const error = await service.assertWithinBudget('user-1').catch((e) => e);
    expect(error).toBeInstanceOf(TokenBudgetExceededException);
    expect(error.getStatus()).toBe(429);
    expect(error.retryAfterSeconds).toBe(61);
    expect(error.getResponse()).toEqual({
      code: 'TOKEN_BUDGET_EXCEEDED',
      message: "You reached today's AI budget. You can try again at 12:00 AM UTC.",
      details: { limit: 10_000, used: 10_000, resetsAt: '2026-12-26T00:00:00.000Z' },
    });
  });

  it('answers 404 for an unknown person', async () => {
    given(null, null);
    findUnique.mockResolvedValue(null);
    await expect(service.getBudget('nobody')).rejects.toBeInstanceOf(NotFoundException);
  });
});
