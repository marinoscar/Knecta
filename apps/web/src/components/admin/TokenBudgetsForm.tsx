// Token budgets (mock 05 of docs/ux/mocks/ai-usage, #995): the `aiUsage` group
// of the system settings. No default cap is the default: nobody is limited
// until an administrator sets one.
import { Alert, Box, Button, Link, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import {
  AI_USAGE_DEFAULTS,
  DAILY_TOKEN_CAP_RANGE,
  RETENTION_DAYS_RANGE,
  WARN_AT_PERCENT_RANGE,
  dailyTokenCapError,
  parseWholeNumber,
  usageRetentionError,
  warnAtPercentError,
} from '../../config/aiUsageLimits';
import { AI_USAGE_PATH } from '../../config/adminSections';
import type { AiUsageSystemSettings } from '../../types';
import { formatTokensFull } from '../../utils/formatTokens';
import { WholeNumberField } from './WholeNumberField';

export interface TokenBudgetsFormProps {
  settings: Partial<AiUsageSystemSettings> | undefined;
  onSave: (value: AiUsageSystemSettings) => Promise<void>;
  disabled?: boolean;
}

const FIELDS = { display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }, gap: 2 };

const textOf = (cap: number | null) => (cap === null ? '' : String(cap));

export function TokenBudgetsForm({ settings, onSave, disabled }: TokenBudgetsFormProps) {
  const current: AiUsageSystemSettings = { ...AI_USAGE_DEFAULTS, ...settings };
  const [cap, setCap] = useState(textOf(current.defaultDailyTokenCap));
  const [warnAt, setWarnAt] = useState(String(current.warnAtPercent));
  const [days, setDays] = useState(String(current.retentionDays));
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setCap(textOf(current.defaultDailyTokenCap));
    setWarnAt(String(current.warnAtPercent));
    setDays(String(current.retentionDays));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  const capError = dailyTokenCapError(cap);
  const warnError = warnAtPercentError(warnAt);
  const daysError = usageRetentionError(days);
  const valid = capError === null && warnError === null && daysError === null;
  const next: AiUsageSystemSettings = {
    // Empty is null: no limit.
    defaultDailyTokenCap: parseWholeNumber(cap),
    warnAtPercent: parseWholeNumber(warnAt) ?? current.warnAtPercent,
    retentionDays: parseWholeNumber(days) ?? current.retentionDays,
  };
  const hasChanges =
    next.defaultDailyTokenCap !== current.defaultDailyTokenCap || next.warnAtPercent !== current.warnAtPercent || next.retentionDays !== current.retentionDays;

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSave(next);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Box component="section" aria-labelledby="token-budgets-title">
      <Typography id="token-budgets-title" variant="h6" component="h2" gutterBottom>
        Token budgets
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        A daily cap stops one person from using more than their share of the AI models. With no cap, a person is not limited. This is how
        Knecta starts.
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        The cap of one person is set on{' '}
        <Link component={RouterLink} to="/admin/settings/users">
          Users
        </Link>
        . What everyone used is on{' '}
        <Link component={RouterLink} to={AI_USAGE_PATH}>
          AI usage
        </Link>
        .
      </Typography>
      <Alert severity="info">
        Every token type counts toward a cap: input, cached input, output, reasoning and embeddings. Administrators are capped like anyone
        else. Benchmarks keep their own spend limit and do not count.
      </Alert>

      <Typography variant="subtitle1" component="h3" sx={{ mt: 3, fontWeight: 600 }}>
        Daily cap
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Work in the background counts for the person who started it. The count starts again at 12:00 AM UTC.
      </Typography>
      <Box sx={FIELDS}>
        <WholeNumberField
          label="Default daily cap (tokens)"
          placeholder="No limit"
          value={cap}
          onChange={setCap}
          disabled={disabled}
          error={capError !== null}
          helperText={capError ?? `For everyone without a cap of their own. Empty means no limit (${formatTokensFull(DAILY_TOKEN_CAP_RANGE.min)} or more)`}
          InputLabelProps={{ shrink: true }}
          fullWidth
        />
        <WholeNumberField
          label="Warn people at (% of the cap)"
          value={warnAt}
          onChange={setWarnAt}
          disabled={disabled}
          error={warnError !== null}
          helperText={warnError ?? `They see a notice once a day when they pass it (${WARN_AT_PERCENT_RANGE.min} to ${WARN_AT_PERCENT_RANGE.max})`}
          fullWidth
        />
      </Box>

      <Typography variant="subtitle1" component="h3" sx={{ mt: 3, fontWeight: 600 }}>
        Retention
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Usage rows older than this are deleted every night. Today&apos;s count, and so the caps, are never affected.
      </Typography>
      <Box sx={FIELDS}>
        <WholeNumberField
          label="Keep usage for (days)"
          value={days}
          onChange={setDays}
          disabled={disabled}
          error={daysError !== null}
          helperText={daysError ?? `0 keeps everything (0, or ${RETENTION_DAYS_RANGE.min} to ${RETENTION_DAYS_RANGE.max})`}
          fullWidth
        />
      </Box>

      <Box sx={{ mt: 3 }}>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          disabled={disabled || !hasChanges || !valid || isSaving}
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
        >
          {isSaving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>
    </Box>
  );
}
