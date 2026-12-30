import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ModelNamesService, type ModelNames, type NamesOf } from '../llm/model-names.service';
import { totalPagesOf } from '../common/utils/paging';
import { PrismaService } from '../prisma/prisma.service';
import { SystemSettingsService } from '../settings/system-settings/system-settings.service';
import { featureCountsTowardCap, type AiFeature } from './ai-usage-features';
import type { AiUsageFilters, AiUsageUsersQuery } from './dto/ai-usage-query.dto';
import { budgetState, effectiveCap, utcToday, type TokenBudget, type TokenBudgetState } from './token-budget';
import { TokenBudgetService } from './token-budget.service';
import { addDays, daysBetween, usageDayOf } from './usage-day';

/** The five token types never overlap; their sum is `totalTokens`. */
export interface UsageTotals {
  calls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  embeddingTokens: number;
  totalTokens: number;
}

export interface UsageFigures {
  from: string;
  to: string;
  historyStartsOn: string | null;
  totals: UsageTotals;
  previousTotalTokens: number;
  byDay: ({ date: string } & UsageTotals)[];
  byFeature: { feature: string; calls: number; totalTokens: number; countsTowardCap: boolean }[];
  byModel: {
    provider: string;
    model: string;
    kind: 'chat' | 'embedding';
    calls: number;
    totalTokens: number;
    displayName: string | null;
    providerName: string | null;
  }[];
}

export interface UsageSummary extends UsageFigures {
  activeUsers: number;
  totalUsers: number;
  capsToday: { reached: number; warning: number };
  person: { userId: string; email: string; displayName: string | null; budget: TokenBudget; daysAtCap: number } | null;
}

export interface MyUsage extends UsageFigures {
  budget: TokenBudget;
}

export interface UsageUserRow extends UsageTotals {
  userId: string | null;
  email: string | null;
  displayName: string | null;
  today: { used: number; limit: number | null; state: TokenBudgetState };
}

export interface UsageUsersPage {
  items: UsageUserRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** Counts the rows of a group and sums each of its token types. */
const TOTALS = {
  _count: { _all: true },
  _sum: { inputTokens: true, cachedInputTokens: true, outputTokens: true, reasoningTokens: true, embeddingTokens: true, totalTokens: true },
} as const;

const PERSON = { id: true, email: true, displayName: true, providerDisplayName: true, dailyTokenCap: true } as const;

const NO_USAGE: UsageTotals = {
  calls: 0,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  embeddingTokens: 0,
  totalTokens: 0,
};

/** The usage rows that match the filters. Without `userId`, everyone's. */
export function usageWhere({ from, to, userId, feature, model }: AiUsageFilters): Prisma.AiUsageEventWhereInput {
  return { usageDate: { gte: new Date(from), lte: new Date(to) }, userId, feature, model };
}

/** The token statistics of the ledger (#992, `docs/specs/AI-USAGE.md`). Reads only; days are UTC days. */
@Injectable()
export class AiUsageStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly systemSettings: SystemSettingsService,
    private readonly budgets: TokenBudgetService,
    private readonly modelNames: ModelNamesService,
  ) {}

  /** The figures of everyone, or of one person with `userId`. */
  async getSummary(filters: AiUsageFilters): Promise<UsageSummary> {
    // First: an unknown person is a 404
    const person = filters.userId ? await this.person(filters.userId, filters) : null;
    const [figures, active, totalUsers, capsToday] = await Promise.all([
      this.figures(filters),
      this.prisma.aiUsageEvent.groupBy({ by: ['userId'], where: { AND: [usageWhere(filters), { userId: { not: null } }] } }),
      this.prisma.user.count({ where: { isActive: true } }),
      this.capsToday(),
    ]);
    return { ...figures, activeUsers: active.length, totalUsers, capsToday, person };
  }

  /** One person's own figures. */
  async getOwnUsage(userId: string, filters: Omit<AiUsageFilters, 'userId'>): Promise<MyUsage> {
    // Prisma reads an undefined id as no condition: everyone's rows
    if (!userId) throw new Error('The usage of a person was asked for without the person');
    const [figures, budget] = await Promise.all([this.figures({ ...filters, userId }), this.budgets.getBudget(userId)]);
    return { ...figures, budget };
  }

  /** People with usage in the period, most tokens first; the calls without a person are one last item. */
  async getUsers({ page, pageSize, ...filters }: AiUsageUsersQuery): Promise<UsageUsersPage> {
    // One group per person, so the page is cut here
    const groups = await this.prisma.aiUsageEvent.groupBy({ by: ['userId'], where: usageWhere(filters), ...TOTALS });
    const rows = groups
      .map((group) => ({ userId: group.userId, ...totalsOf(group) }))
      .sort((a, b) => Number(a.userId === null) - Number(b.userId === null) || largestFirst(a, b) || compare(a.userId ?? '', b.userId ?? ''));
    const shown = rows.slice((page - 1) * pageSize, page * pageSize);
    const ids = shown.flatMap(({ userId }) => userId ?? []);
    const [people, usedToday, settings] = await Promise.all([
      this.prisma.user.findMany({ where: { id: { in: ids } }, select: PERSON }),
      this.usedToday({ in: ids }),
      this.systemSettings.getAiUsageSettings(),
    ]);
    const personOf = new Map(people.map((person) => [person.id, person]));
    const items = shown.map(({ userId, ...totals }): UsageUserRow => {
      const person = userId === null ? undefined : personOf.get(userId);
      // Calls without a person count toward no cap
      const limit = person ? effectiveCap(person.dailyTokenCap, settings.defaultDailyTokenCap).limit : null;
      const used = userId === null ? 0 : (usedToday.get(userId) ?? 0);
      return {
        userId,
        email: person?.email ?? null,
        displayName: person ? nameOf(person) : null,
        ...totals,
        today: { used, limit, state: budgetState(used, limit, settings.warnAtPercent) },
      };
    });
    return { items, total: rows.length, page, pageSize, totalPages: totalPagesOf(rows.length, pageSize) };
  }

  /** What every summary has. One query gives the totals and all breakdowns, so they always agree. */
  private async figures(filters: AiUsageFilters): Promise<UsageFigures> {
    const { from, to } = filters;
    const previous = { ...filters, from: addDays(from, -daysBetween(from, to)), to: addDays(from, -1) };
    const [groups, before, oldest, namesOf] = await Promise.all([
      this.prisma.aiUsageEvent.groupBy({ by: ['usageDate', 'feature', 'provider', 'model', 'kind'], where: usageWhere(filters), ...TOTALS }),
      this.prisma.aiUsageEvent.aggregate({ where: usageWhere(previous), _sum: { totalTokens: true } }),
      // Not `_min`: this one reads a single entry of the index
      this.prisma.aiUsageEvent.findFirst({ orderBy: { usageDate: 'asc' }, select: { usageDate: true } }),
      this.modelNames.read(),
    ]);
    const rows = groups.map((group) => ({ ...group, ...totalsOf(group) }));
    const byDate = new Map(rolledUp(rows, (row) => usageDayOf(row.usageDate)).map(({ first, totals }) => [usageDayOf(first.usageDate), totals]));
    const historyStart = oldest && usageDayOf(oldest.usageDate);
    return {
      from,
      to,
      historyStartsOn: historyStart && from < historyStart ? historyStart : null,
      totals: rows.reduce(sum, NO_USAGE),
      previousTotalTokens: before._sum.totalTokens ?? 0,
      byDay: Array.from({ length: daysBetween(from, to) }, (_, i) => {
        const date = addDays(from, i);
        return { date, ...(byDate.get(date) ?? NO_USAGE) };
      }),
      byFeature: rolledUp(rows, (row) => row.feature).map(({ first: { feature }, totals: { calls, totalTokens } }) => ({
        feature,
        calls,
        totalTokens,
        countsTowardCap: featureCountsTowardCap(feature as AiFeature),
      })),
      byModel: rolledUp(rows, (row) => JSON.stringify([row.provider, row.model, row.kind])).map(({ first, totals: { calls, totalTokens } }) => ({
        provider: first.provider,
        model: first.model,
        kind: first.kind as 'chat' | 'embedding',
        calls,
        totalTokens,
        ...namesOfRow(namesOf, first),
      })),
    };
  }

  /** One person with their budget and the days of the period on which they were at today's cap. */
  private async person(userId: string, { from, to }: AiUsageFilters): Promise<UsageSummary['person']> {
    const budget = await this.budgets.getBudget(userId);
    const { limit } = budget;
    const [user, days] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: PERSON }),
      limit === null
        ? []
        : this.prisma.aiUsageEvent.groupBy({
            by: ['usageDate'],
            where: { ...usageWhere({ from, to, userId }), countsTowardCap: true },
            _sum: { totalTokens: true },
          }),
    ]);
    const daysAtCap = days.filter((day) => budgetState(day._sum.totalTokens ?? 0, limit, budget.warnAtPercent) === 'reached').length;
    return { userId, email: user.email, displayName: nameOf(user), budget, daysAtCap };
  }

  /** How many people are at their cap today, and how many are past the warning level. No filter narrows it. */
  private async capsToday(): Promise<UsageSummary['capsToday']> {
    const [usedToday, settings] = await Promise.all([this.usedToday({ not: null }), this.systemSettings.getAiUsageSettings()]);
    const people = await this.prisma.user.findMany({ where: { id: { in: [...usedToday.keys()] } }, select: { id: true, dailyTokenCap: true } });
    const states = people.map(({ id, dailyTokenCap }) =>
      budgetState(usedToday.get(id) ?? 0, effectiveCap(dailyTokenCap, settings.defaultDailyTokenCap).limit, settings.warnAtPercent),
    );
    const count = (state: TokenBudgetState) => states.filter((s) => s === state).length;
    return { reached: count('reached'), warning: count('warning') };
  }

  /** The tokens counted toward the cap today, by person. */
  private async usedToday(userId: Prisma.UuidNullableFilter<'AiUsageEvent'>): Promise<Map<string, number>> {
    const groups = await this.prisma.aiUsageEvent.groupBy({
      by: ['userId'],
      where: { userId, usageDate: utcToday(), countsTowardCap: true },
      _sum: { totalTokens: true },
    });
    return new Map(groups.flatMap((group) => (group.userId === null ? [] : [[group.userId, group._sum.totalTokens ?? 0] as const])));
  }
}

/** The registered model of a group of calls. An embedding model is never one, whatever its name. */
export function namesOfRow(namesOf: NamesOf, { kind, provider, model }: { kind: string; provider: string; model: string }): { [K in keyof ModelNames]: string | null } {
  return (kind === 'chat' && namesOf(provider, model)) || { displayName: null, providerName: null };
}

function totalsOf(group: { _count: { _all: number }; _sum: { [K in keyof (typeof TOTALS)['_sum']]: number | null } }): UsageTotals {
  const { inputTokens, cachedInputTokens, outputTokens, reasoningTokens, embeddingTokens, totalTokens } = group._sum;
  return {
    calls: group._count._all,
    inputTokens: inputTokens ?? 0,
    cachedInputTokens: cachedInputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    reasoningTokens: reasoningTokens ?? 0,
    embeddingTokens: embeddingTokens ?? 0,
    totalTokens: totalTokens ?? 0,
  };
}

function sum(a: UsageTotals, b: UsageTotals): UsageTotals {
  return {
    calls: a.calls + b.calls,
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    embeddingTokens: a.embeddingTokens + b.embeddingTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

/** The rows added up by `keyOf`, most tokens first. `first`: a row of the group. */
function rolledUp<R extends UsageTotals>(rows: R[], keyOf: (row: R) => string): { first: R; totals: UsageTotals }[] {
  const groups = new Map<string, { key: string; first: R; totals: UsageTotals }>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.totals = sum(group.totals, row);
    else groups.set(key, { key, first: row, totals: sum(NO_USAGE, row) });
  }
  return [...groups.values()].sort((a, b) => largestFirst(a.totals, b.totals) || compare(a.key, b.key));
}

const largestFirst = (a: UsageTotals, b: UsageTotals) => b.totalTokens - a.totalTokens || b.calls - a.calls;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function nameOf(user: { displayName: string | null; providerDisplayName: string | null }): string | null {
  return user.displayName || user.providerDisplayName || null;
}
