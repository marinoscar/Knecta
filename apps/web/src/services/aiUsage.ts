// API functions of AI usage and token budgets (epic #984, docs/specs/AI-USAGE.md).
import { api } from './api';
import { errorFromResponse, fetchWithSession, readBody } from './http';
import type {
  MyUsage,
  TokenBudget,
  UsageExportDetail,
  UsageExportFile,
  UsageExportFormat,
  UsageFilters,
  UsageSummary,
  UsageUsersPage,
} from '../types/aiUsage';

/** Reads everyone's usage and downloads it; Admin only. */
export const AI_USAGE_PERMISSION = 'ai_usage:read';

const enc = encodeURIComponent;

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(name, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** The caller's own budget. */
export function getMyBudget(): Promise<TokenBudget> {
  return api.get<TokenBudget>('/ai-usage/me/budget');
}

/** One person's budget (`ai_usage:read`). */
export function getUserBudget(userId: string): Promise<TokenBudget> {
  return api.get<TokenBudget>(`/ai-usage/users/${enc(userId)}/budget`);
}

/** The caller's own usage; the last 30 days without a period. */
export function getMyUsage(period: Pick<UsageFilters, 'from' | 'to'> = {}): Promise<MyUsage> {
  return api.get<MyUsage>(`/ai-usage/me${query({ from: period.from, to: period.to })}`);
}

/** Everyone's usage, or one person's with `userId` (`ai_usage:read`). */
export function getUsageSummary(filters: UsageFilters = {}): Promise<UsageSummary> {
  return api.get<UsageSummary>(`/ai-usage/summary${query({ ...filters })}`);
}

/** Usage by person, largest first (`ai_usage:read`); `userId` is not a filter here. */
export function getUsageUsers(filters: Omit<UsageFilters, 'userId'> & { page?: number; pageSize?: number } = {}): Promise<UsageUsersPage> {
  const { from, to, feature, model, page, pageSize } = filters;
  return api.get<UsageUsersPage>(`/ai-usage/users${query({ from, to, feature, model, page, pageSize })}`);
}

/** The export file (`ai_usage:read`). A 429 rejects with the API's sentence. */
export async function downloadUsageExport(
  filters: UsageFilters,
  detail: UsageExportDetail,
  format: UsageExportFormat,
): Promise<UsageExportFile> {
  const response = await fetchWithSession(api, `/ai-usage/export${query({ ...filters, detail, format })}`, { method: 'GET' });
  if (!response.ok) throw await errorFromResponse(response, 'Download failed');
  const numberOf = (name: string) => {
    const value = response.headers.get(name);
    return value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  };
  const named = response.headers.get('Content-Disposition')?.match(/filename="?([^";]+)"?/i)?.[1];
  return {
    blob: await readBody(() => response.blob()),
    filename: named ?? `knecta-ai-usage-${detail}.${format}`,
    truncated: response.headers.get('X-AI-Usage-Truncated') === 'true',
    count: numberOf('X-AI-Usage-Count'),
    total: numberOf('X-AI-Usage-Total'),
  };
}
