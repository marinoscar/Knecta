// `/admin/settings/ai-usage/users/:userId` (AIU.9, #996): the usage of one
// person, today against their daily cap, and "Set daily cap" (`users:write`).
// The period comes from the address and goes back with the back link.
import PersonOffOutlinedIcon from '@mui/icons-material/PersonOffOutlined';
import SpeedOutlinedIcon from '@mui/icons-material/SpeedOutlined';
import { Alert, Box, Divider, Stack, Typography } from '@mui/material';
import { useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';

import { DailyTokenCapDialog } from '../../components/admin/users/DailyTokenCapDialog';
import { BudgetMeter, BudgetStateChip } from '../../components/ai-usage/BudgetMeter';
import { HistoryNotice } from '../../components/ai-usage/HistoryNotice';
import { resetText } from '../../components/ai-usage/budgetText';
import { formatPeriod, periodDays, periodError, periodFromParams, periodSearch } from '../../components/ai-usage/period';
import { StatTile } from '../../components/ai-usage/StatTile';
import { TokenCount } from '../../components/ai-usage/TokenCount';
import { TokensPerDayChart } from '../../components/ai-usage/TokensPerDayChart';
import { TokenTypeTiles } from '../../components/ai-usage/TokenTypeTiles';
import { UsageBreakdownBars } from '../../components/ai-usage/UsageBreakdownBars';
import { personName } from '../../components/ai-usage/UsageByPersonList';
import { PROVIDER_COUNTS_NOTE, featureRows, modelRows } from '../../components/ai-usage/usageLabels';
import { UsagePanel } from '../../components/ai-usage/UsagePanel';
import { changeText, perCallText } from '../../components/ai-usage/UsageTiles';
import { useUsageExport } from '../../components/ai-usage/useUsageExport';
import { usageErrorText, useUsageSummary } from '../../components/ai-usage/useUsageSummary';
import { AI_USAGE_PATH } from '../../config/adminSections';
import { usePermissions } from '../../hooks/usePermissions';
import { ApiError } from '../../services/http';
import { CardSkeleton, EmptyState, ErrorBanner, PageContainer, PageHeader, useBreakpoint, useDisplayTimeZone } from '../../ui';
import { formatTimeUntil } from '../../utils/timeUntil';

export default function AiUsagePersonPage() {
  const timeZone = useDisplayTimeZone();
  const { userId = '' } = useParams();
  const { hasPermission } = usePermissions();
  const { isPhone } = useBreakpoint();
  const [params] = useSearchParams();
  const [capOpen, setCapOpen] = useState(false);

  // A period the API would refuse (an edited address) falls back to the last 30 days.
  const asked = periodFromParams(params);
  const { from, to } = periodError(asked) === null ? asked : periodFromParams(new URLSearchParams());
  const filters = useMemo(() => ({ from, to, userId }), [from, to, userId]);
  const { summary, error, loading, reload } = useUsageSummary(filters);
  const person = summary?.person ?? null;
  // The period is checked above, so a 400 is about the id, as a 404 is.
  const missing = (summary !== null && person === null) || (error instanceof ApiError && (error.status === 404 || error.status === 400));

  const exporter = useUsageExport(filters, !person || summary?.totals.calls === 0);
  const back = { to: `${AI_USAGE_PATH}${periodSearch(params)}`, label: 'AI usage' };

  if (missing) {
    return (
      <PageContainer width="wide">
        <PageHeader title="AI usage" back={back} />
        <EmptyState
          Icon={PersonOffOutlinedIcon}
          title="Person not found"
          body="The account may have been deleted."
          action={{ key: 'back', label: 'Back to AI usage', to: back.to }}
        />
      </PageContainer>
    );
  }

  const name = person ? personName(person) : 'AI usage';
  const budget = person?.budget;
  const days = periodDays(filters);

  return (
    <PageContainer width="wide">
      <PageHeader
        title={name}
        subtitle={person ? [person.displayName ? person.email : null, `${formatPeriod(filters)} (UTC)`].filter(Boolean).join(' · ') : undefined}
        back={back}
        actions={[exporter.action]}
        primary={{ key: 'cap', label: 'Set daily cap', Icon: SpeedOutlinedIcon, onClick: () => setCapOpen(true), disabled: !person, hidden: !hasPermission('users:write') }}
      >
        {budget && <BudgetStateChip state={budget.state} />}
      </PageHeader>

      {exporter.note}
      <ErrorBanner error={usageErrorText(error)} onRetry={reload} />
      <HistoryNotice startsOn={summary?.historyStartsOn ?? null} />
      {budget?.state === 'reached' && (
        <Alert severity="error" sx={{ mb: 2 }}>
          <strong>{name} reached today&apos;s cap.</strong> New AI requests are refused until {resetText(budget.resetsAt, timeZone)}, in {formatTimeUntil(budget.resetsAt)}. A higher cap takes effect at once.
        </Alert>
      )}

      {loading && !summary && <CardSkeleton rows={6} />}
      {summary && person && budget && (
        <Stack spacing={{ xs: 2, sm: 3 }} sx={{ opacity: loading ? 0.6 : 1 }} aria-busy={loading}>
          <UsagePanel>
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' }, gap: 2 }}>
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
                  Today
                </Typography>
                <BudgetMeter used={budget.used} limit={budget.limit} state={budget.state} variant={isPhone ? 'h6' : 'h5'} noLimitText="No daily limit" />
              </Box>
              <StatTile
                label={`Tokens, ${days} ${days === 1 ? 'day' : 'days'}`}
                value={<TokenCount value={summary.totals.totalTokens} />}
                note={changeText(summary.totals.totalTokens, summary.previousTotalTokens, filters)}
              />
              <StatTile label="Model calls" value={summary.totals.calls.toLocaleString()} note={perCallText(summary.totals)} />
              <StatTile label="Days at the cap" value={person.daysAtCap.toLocaleString()} note="in this period" />
            </Box>
            {summary.totals.calls > 0 && (
              <>
                <Divider sx={{ my: 3 }} />
                <TokenTypeTiles totals={summary.totals} />
              </>
            )}
          </UsagePanel>

          {summary.totals.calls === 0 ? (
            <UsagePanel>
              <EmptyState title="No AI usage in this period" />
            </UsagePanel>
          ) : (
            <>
              <UsagePanel title="Tokens per day">
                <TokensPerDayChart days={summary.byDay} cap={budget.limit} />
              </UsagePanel>
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }, gap: { xs: 2, sm: 3 } }}>
                <UsagePanel title="By feature">
                  <UsageBreakdownBars aria-label="Tokens by feature" rows={featureRows(summary.byFeature)} />
                </UsagePanel>
                <UsagePanel title="By model">
                  <UsageBreakdownBars aria-label="Tokens by model" rows={modelRows(summary.byModel)} footnote={PROVIDER_COUNTS_NOTE} />
                </UsagePanel>
              </Box>
            </>
          )}
        </Stack>
      )}

      {person && budget && (
        <DailyTokenCapDialog
          open={capOpen}
          user={{ id: person.userId, email: person.email, displayName: person.displayName, dailyTokenCap: budget.source === 'user' ? budget.limit : null }}
          onClose={() => setCapOpen(false)}
          onSaved={() => {
            setCapOpen(false);
            // The cap also decides the days at the cap and the line of the chart.
            reload();
          }}
        />
      )}
      {exporter.feedback}
    </PageContainer>
  );
}
