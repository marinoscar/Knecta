// `/admin/settings/ai-usage` (AIU.9, #996): the tokens every model call used,
// by person, feature, model and token type, and their export. Needs
// `ai_usage:read` (the card's gate in `ADMIN_SECTIONS`, which the API enforces).
//
// The filters and the page of the list live in the address, so a filtered page
// can be reloaded and shared. Days are UTC days. Tokens only, never money.
import BarChartOutlinedIcon from '@mui/icons-material/BarChartOutlined';
import { Box, Divider, Stack } from '@mui/material';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { HistoryNotice } from '../../components/ai-usage/HistoryNotice';
import { periodError, periodFromParams, periodSearch } from '../../components/ai-usage/period';
import { TokensPerDayChart } from '../../components/ai-usage/TokensPerDayChart';
import { TokenTypeTiles } from '../../components/ai-usage/TokenTypeTiles';
import { UsageBreakdownBars } from '../../components/ai-usage/UsageBreakdownBars';
import { UsageByPersonList, USAGE_PAGE_SIZES, personName } from '../../components/ai-usage/UsageByPersonList';
import { UsageFilters } from '../../components/ai-usage/UsageFilters';
import { FEATURE_LABELS, PROVIDER_COUNTS_NOTE, featureRows, modelRows } from '../../components/ai-usage/usageLabels';
import { UsagePanel } from '../../components/ai-usage/UsagePanel';
import { UsageTiles } from '../../components/ai-usage/UsageTiles';
import { useUsageExport } from '../../components/ai-usage/useUsageExport';
import { usageErrorText, useUsageSummary } from '../../components/ai-usage/useUsageSummary';
import { settingsCard } from '../../components/settings/registry';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { ADMIN_SECTIONS } from '../../config/adminSections';
import { usePermissions } from '../../hooks/usePermissions';
import { getMyBudget, getUsageUsers } from '../../services/aiUsage';
import { getUsers } from '../../services/api';
import type { UsageSummary, UsageUserRow, UsageUsersPage } from '../../types/aiUsage';
import { CardSkeleton, EmptyState, ErrorBanner, ListSkeleton } from '../../ui';
import { ADMIN_BACK } from './AdminSettingsPage';

export const AI_USAGE_PATH = '/admin/settings/ai-usage';

/** The one row of "By person" when a person is chosen: the list route has no such filter. */
function personRow({ person, totals }: UsageSummary): UsageUserRow[] {
  if (!person) return [];
  const { used, limit, state } = person.budget;
  return [{ ...totals, userId: person.userId, email: person.email, displayName: person.displayName, today: { used, limit, state } }];
}

export default function AiUsagePage() {
  const { hasPermission } = usePermissions();
  const canReadUsers = hasPermission('users:read');
  const [params, setParams] = useSearchParams();

  const { from, to } = periodFromParams(params);
  const userId = params.get('userId') || undefined;
  const featureParam = params.get('feature') ?? '';
  const feature = Object.keys(FEATURE_LABELS).includes(featureParam) ? featureParam : undefined;
  const model = params.get('model') || undefined;
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const pageSizeParam = Number(params.get('pageSize'));
  const pageSize = USAGE_PAGE_SIZES.includes(pageSizeParam) ? pageSizeParam : USAGE_PAGE_SIZES[0];

  const filters = useMemo(() => ({ from, to, userId, feature, model }), [from, to, userId, feature, model]);
  const invalid = periodError(filters) !== null;

  /** Change address values; anything but a page change goes back to the first page. */
  const setValues = useCallback(
    (values: Record<string, string | null | undefined>, keepPage = false) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (!keepPage) next.delete('page');
          for (const [key, value] of Object.entries(values)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const { summary, error, loading, reload } = useUsageSummary(invalid ? null : filters);
  const empty = summary !== null && summary.totals.calls === 0;

  // ─── What the filters offer ───────────────────────────────────────────────
  const [users, setUsers] = useState<Array<[string, string]>>([]);
  useEffect(() => {
    if (!canReadUsers) return;
    let cancelled = false;
    getUsers({ pageSize: 100 })
      .then((res) => {
        // An invitation is not a person yet.
        if (!cancelled) setUsers(res.items.filter((u) => !u.id.startsWith('invite:')).map((u) => [u.id, u.displayName || u.providerDisplayName || u.email]));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [canReadUsers]);

  // With a model chosen the summary names that one alone: remember the others.
  const [models, setModels] = useState<string[]>([]);
  useEffect(() => {
    if (summary) setModels((known) => [...new Set([...known, ...summary.byModel.map((row) => row.model)])].sort());
  }, [summary]);

  const people = canReadUsers || userId ? [...users] : null;
  if (people && userId && !people.some(([id]) => id === userId)) {
    people.unshift([userId, summary?.person?.userId === userId ? personName(summary.person) : 'One person']);
  }

  // The summary does not carry the warning level; everyone's own budget does.
  const [warnAtPercent, setWarnAtPercent] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    getMyBudget()
      .then((budget) => {
        if (!cancelled) setWarnAtPercent(budget.warnAtPercent);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // ─── By person ────────────────────────────────────────────────────────────
  const [list, setList] = useState<UsageUsersPage | null>(null);
  const [listError, setListError] = useState<unknown>(null);
  const [listAttempt, setListAttempt] = useState(0);
  useEffect(() => {
    setListError(null);
    if (invalid || userId) {
      setList(null);
      return;
    }
    let cancelled = false;
    getUsageUsers({ from, to, feature, model, page, pageSize })
      .then((res) => {
        if (cancelled) return;
        // A page past the end (an old link) goes back to the first page.
        if (page > 1 && res.items.length === 0 && res.total > 0) setValues({ page: null });
        else setList(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setList(null);
        setListError(err ?? new Error());
      });
    return () => {
      cancelled = true;
    };
  }, [from, to, userId, feature, model, page, pageSize, invalid, listAttempt, setValues]);

  const exporter = useUsageExport(filters, invalid || empty);
  const personPath = (id: string) => `${AI_USAGE_PATH}/users/${encodeURIComponent(id)}${periodSearch(params)}`;

  return (
    <SettingsPage card={settingsCard(ADMIN_SECTIONS, AI_USAGE_PATH)} back={ADMIN_BACK} width="wide" actions={[exporter.action]}>
      {exporter.note}
      <ErrorBanner error={usageErrorText(error)} onRetry={reload} />
      <HistoryNotice startsOn={summary?.historyStartsOn ?? null} />

      <Stack spacing={{ xs: 2, sm: 3 }}>
        <UsagePanel>
          <UsageFilters filters={filters} people={people} models={model && !models.includes(model) ? [model, ...models] : models} onChange={setValues} />
          {loading && !summary && (
            <Box sx={{ mt: 3 }}>
              <CardSkeleton rows={3} />
            </Box>
          )}
          {summary && !empty && (
            <Box sx={{ mt: 3, opacity: loading ? 0.6 : 1 }} aria-busy={loading}>
              <UsageTiles summary={summary} period={filters} warnAtPercent={warnAtPercent} />
              <Divider sx={{ my: 3 }} />
              <TokenTypeTiles totals={summary.totals} />
            </Box>
          )}
          {empty && <EmptyState Icon={BarChartOutlinedIcon} title="No AI usage in this period" />}
        </UsagePanel>

        {summary && !empty && (
          <>
            <UsagePanel title="Tokens per day">
              <TokensPerDayChart days={summary.byDay} />
            </UsagePanel>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }, gap: { xs: 2, sm: 3 } }}>
              <UsagePanel title="By feature">
                <UsageBreakdownBars aria-label="Tokens by feature" rows={featureRows(summary.byFeature)} />
              </UsagePanel>
              <UsagePanel title="By model">
                <UsageBreakdownBars aria-label="Tokens by model" rows={modelRows(summary.byModel)} footnote={PROVIDER_COUNTS_NOTE} />
              </UsagePanel>
            </Box>
            <UsagePanel title="By person">
              <ErrorBanner error={usageErrorText(listError)} onRetry={() => setListAttempt((n) => n + 1)} />
              {userId ? (
                <UsageByPersonList rows={personRow(summary)} everyone={null} personPath={personPath} paging={null} />
              ) : list ? (
                <UsageByPersonList
                  rows={list.items}
                  everyone={{ people: summary.activeUsers, totals: summary.totals }}
                  personPath={personPath}
                  paging={{
                    page,
                    pageSize,
                    total: list.total,
                    onPage: (next) => setValues({ page: next > 1 ? String(next) : null }, true),
                    onPageSize: (size) => setValues({ pageSize: size === USAGE_PAGE_SIZES[0] ? null : String(size) }),
                  }}
                />
              ) : (
                listError === null && <ListSkeleton rows={5} />
              )}
            </UsagePanel>
          </>
        )}
      </Stack>
      {exporter.feedback}
    </SettingsPage>
  );
}
