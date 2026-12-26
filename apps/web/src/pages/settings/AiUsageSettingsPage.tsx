// `/settings/ai-usage` (AIU.10, #997): a person's own tokens, today against
// their daily cap and over a period kept in the address (`?days=7|30|90`).
// It reads `GET /api/ai-usage/me` only, so it never holds another person's figures.
import { Alert, Box, Divider, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { BudgetMeter } from '../../components/ai-usage/BudgetMeter';
import { HistoryNotice } from '../../components/ai-usage/HistoryNotice';
import { resetText } from '../../components/ai-usage/budgetText';
import { DEFAULT_PERIOD_DAYS, formatPeriod, lastDays } from '../../components/ai-usage/period';
import { StatTile } from '../../components/ai-usage/StatTile';
import { TokenCount } from '../../components/ai-usage/TokenCount';
import { TokensPerDayChart } from '../../components/ai-usage/TokensPerDayChart';
import { TokenTypeTiles } from '../../components/ai-usage/TokenTypeTiles';
import { UsageBreakdownBars } from '../../components/ai-usage/UsageBreakdownBars';
import { PROVIDER_COUNTS_NOTE, featureRows, modelRows } from '../../components/ai-usage/usageLabels';
import { UsagePanel } from '../../components/ai-usage/UsagePanel';
import { changeText, perCallText } from '../../components/ai-usage/UsageTiles';
import { usageErrorText, useMyUsage } from '../../components/ai-usage/useUsageSummary';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { USER_SETTINGS_HUB_PATH, USER_SETTINGS_HUB_TITLE, USER_SETTINGS_SECTIONS } from '../../config/userSettingsSections';
import type { TokenBudget } from '../../types/aiUsage';
import { CardSkeleton, EmptyState, ErrorBanner, useBreakpoint, useDisplayTimeZone } from '../../ui';
import { formatTimeUntil } from '../../utils/timeUntil';

const PERIODS = [7, 30, 90];

function BudgetAlert({ budget: { state, used, limit, resetsAt } }: { budget: TokenBudget }) {
  const timeZone = useDisplayTimeZone();
  if (state === 'warning' && limit) {
    return <Alert severity="warning">You used {Math.floor((used / limit) * 100)}% of today&apos;s AI budget.</Alert>;
  }
  if (state === 'reached') {
    return (
      <Alert severity="error">
        <strong>You reached today&apos;s AI budget.</strong> You can ask again at {resetText(resetsAt, timeZone)}, or when an administrator raises your cap.
      </Alert>
    );
  }
  return null;
}

export default function AiUsageSettingsPage() {
  const { isPhone } = useBreakpoint();
  const [params, setParams] = useSearchParams();
  const asked = Number(params.get('days'));
  const days = PERIODS.includes(asked) ? asked : DEFAULT_PERIOD_DAYS;

  // Each minute, for the time left; a new UTC day also asks for its figures.
  const timeZone = useDisplayTimeZone();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const { from, to } = lastDays(days, now);
  const period = useMemo(() => ({ from, to }), [from, to]);
  const { summary: usage, error, loading, reload } = useMyUsage(period);
  const budget = usage?.budget;

  const choose = (_: unknown, value: number | null) => {
    if (value === null) return;
    const next = new URLSearchParams(params);
    if (value === DEFAULT_PERIOD_DAYS) next.delete('days');
    else next.set('days', String(value));
    setParams(next, { replace: true });
  };

  return (
    <SettingsPage
      card={settingsCard(USER_SETTINGS_SECTIONS, '/settings/ai-usage')}
      back={{ to: USER_SETTINGS_HUB_PATH, label: USER_SETTINGS_HUB_TITLE }}
      width="default"
    >
      <ErrorBanner error={usageErrorText(error)} onRetry={reload} />
      <HistoryNotice startsOn={usage?.historyStartsOn ?? null} />
      <Stack spacing={{ xs: 2, sm: 3 }} aria-busy={loading}>
        {budget && <BudgetAlert budget={budget} />}
        {budget && (
          <UsagePanel title="Today">
            <Box sx={{ maxWidth: 480 }}>
              <BudgetMeter used={budget.used} limit={budget.limit} state={budget.state} suffix="tokens today" noLimitText="No daily limit" variant={isPhone ? 'h6' : 'h5'} />
            </Box>
            {budget.limit !== null && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                <TokenCount value={budget.remaining ?? 0} /> left. The count starts again at {resetText(budget.resetsAt, timeZone)}, in {formatTimeUntil(budget.resetsAt, now)}.
              </Typography>
            )}
          </UsagePanel>
        )}

        <UsagePanel>
          <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1.5, alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
            <Box>
              <Typography variant="h6" component="h2">
                The last {days} days
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {formatPeriod(period)} (UTC)
              </Typography>
            </Box>
            <ToggleButtonGroup exclusive color="primary" value={days} onChange={choose} aria-label="Period">
              {PERIODS.map((n) => (
                <ToggleButton key={n} value={n} sx={{ minHeight: 44, px: 2, textTransform: 'none' }}>
                  {n} days
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </Stack>
          {loading && !usage && <CardSkeleton rows={4} />}
          {usage && (
            <Box sx={{ opacity: loading ? 0.6 : 1 }}>
              {usage.totals.calls === 0 ? (
                <EmptyState title="You have not used any AI tokens in this period" />
              ) : (
                <>
                  <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 2 }}>
                    <StatTile
                      label="Tokens"
                      value={<TokenCount value={usage.totals.totalTokens} />}
                      note={changeText(usage.totals.totalTokens, usage.previousTotalTokens, usage)}
                    />
                    <StatTile label="Model calls" value={usage.totals.calls.toLocaleString()} note={perCallText(usage.totals)} />
                  </Box>
                  <Divider sx={{ my: 3 }} />
                  <TokenTypeTiles totals={usage.totals} />
                </>
              )}
            </Box>
          )}
        </UsagePanel>

        {usage && usage.totals.calls > 0 && (
          <Stack spacing={{ xs: 2, sm: 3 }} sx={{ opacity: loading ? 0.6 : 1 }}>
            <UsagePanel title="Tokens per day">
              <TokensPerDayChart days={usage.byDay} cap={usage.budget.limit} />
            </UsagePanel>
            <UsagePanel title="Where the tokens went">
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }, columnGap: 4, rowGap: 3 }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="subtitle2" component="h3" sx={{ mb: 1.5 }}>
                    By feature
                  </Typography>
                  <UsageBreakdownBars aria-label="Tokens by feature" rows={featureRows(usage.byFeature)} />
                </Box>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="subtitle2" component="h3" sx={{ mb: 1.5 }}>
                    By model
                  </Typography>
                  <UsageBreakdownBars aria-label="Tokens by model" rows={modelRows(usage.byModel)} footnote={PROVIDER_COUNTS_NOTE} />
                </Box>
              </Box>
            </UsagePanel>
          </Stack>
        )}

        <Typography variant="body2" color="text.secondary">
          Your administrator sets the daily limit. Work in the background counts for the person who started it.
        </Typography>
      </Stack>
    </SettingsPage>
  );
}
