import { Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { clearAiBudgetGate, setAiBudgetGate } from './ai-usage-context';
import { effectiveCap, tokenBudget, utcToday, type TokenBudget } from './token-budget';
import { TokenBudgetExceededException } from './token-budget.exception';

/** The daily token cap of a person and what they used of it today, UTC (#991, `docs/specs/AI-USAGE.md`). */
@Injectable()
export class TokenBudgetService implements OnModuleInit, OnModuleDestroy {
  /** What `startAiUsage` and the model calls of background jobs ask, without dependency injection. */
  private readonly gate = (userId: string) => this.assertWithinBudget(userId);

  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  onModuleInit(): void {
    setAiBudgetGate(this.gate);
  }

  onModuleDestroy(): void {
    clearAiBudgetGate(this.gate);
  }

  async getBudget(userId: string): Promise<TokenBudget> {
    const now = new Date();
    const [user, settings] = await this.capOf(userId);
    if (!user) throw new NotFoundException(`User with ID ${userId} not found`);
    const cap = effectiveCap(user.dailyTokenCap, settings.defaultDailyTokenCap);
    return tokenBudget(cap, await this.usedOn(userId, utcToday(now)), settings.warnAtPercent, now);
  }

  /** Throws {@link TokenBudgetExceededException} at the cap. Without a cap it never reads the usage. */
  async assertWithinBudget(userId: string): Promise<void> {
    const now = new Date();
    const [user, settings] = await this.capOf(userId);
    const cap = effectiveCap(user?.dailyTokenCap, settings.defaultDailyTokenCap);
    if (cap.limit === null) return;
    const { state, used, resetsAt } = tokenBudget(cap, await this.usedOn(userId, utcToday(now)), settings.warnAtPercent, now);
    if (state === 'reached') throw new TokenBudgetExceededException({ limit: cap.limit, used, resetsAt }, now);
  }

  private capOf(userId: string) {
    return Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { dailyTokenCap: true } }),
      this.systemSettings.getAiUsageSettings(),
    ]);
  }

  /** The tokens of one UTC day that count toward the cap. */
  private async usedOn(userId: string, usageDate: Date): Promise<number> {
    const { _sum } = await this.prisma.aiUsageEvent.aggregate({
      where: { userId, usageDate, countsTowardCap: true },
      _sum: { totalTokens: true },
    });
    return _sum.totalTokens ?? 0;
  }
}
