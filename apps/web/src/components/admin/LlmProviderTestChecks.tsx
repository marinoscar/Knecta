import { useState } from 'react';
import { Box, ButtonBase, Popover, Stack, Typography } from '@mui/material';
import type { LLMProviderInfo, LlmProviderTestChecks as TestChecks, LlmTestCheckStatus } from '../../types';
import { StatusChip, type KnownStatus, RelativeTime } from '../../ui';

const CHECKS: { key: keyof TestChecks; label: string; whenFailed?: string }[] = [
  { key: 'connection', label: 'Connection' },
  { key: 'structuredOutput', label: 'Structured output' },
  { key: 'toolCalling', label: 'Tool calling', whenFailed: 'Deep research cannot explore business concepts with this model' },
];

const CHECK_CHIP: Record<LlmTestCheckStatus, { status: KnownStatus; label: string }> = {
  passed: { status: 'completed', label: 'Passed' },
  failed: { status: 'failed', label: 'Failed' },
  skipped: { status: 'cancelled', label: 'Skipped' },
};

export type LlmTestOutcome = 'passed' | 'partial' | 'failed';

/** The outcome of a whole test: a provider that connects but fails another check has not simply passed (#849). */
export function testOutcome(success: boolean, checks?: TestChecks | null): LlmTestOutcome {
  if (!success) return 'failed';
  return checks && CHECKS.some(({ key }) => checks[key].status !== 'passed') ? 'partial' : 'passed';
}

/** The three checks of a provider test, one line each. Nothing for a test made before the checks existed. */
export function LlmProviderTestChecks({ checks }: { checks?: TestChecks | null }) {
  if (!checks) return null;
  return (
    <Stack component="ul" aria-label="Test checks" spacing={1} sx={{ listStyle: 'none', m: 0, mt: 1, p: 0 }}>
      {CHECKS.map(({ key, label, whenFailed }) => {
        const { status, message } = checks[key];
        return (
          <Box component="li" key={key}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Typography variant="body2" sx={{ flex: '0 1 128px' }}>
                {label}
              </Typography>
              <StatusChip {...CHECK_CHIP[status]} />
            </Box>
            {status === 'failed' && whenFailed && <Typography variant="body2">{whenFailed}</Typography>}
            {/* The connection's message is the message of the whole test, shown above the list. A pass can carry one: what it depended on. */}
            {message && key !== 'connection' && (
              <Typography variant="caption" component="div" sx={{ overflowWrap: 'anywhere' }}>
                {message}
              </Typography>
            )}
          </Box>
        );
      })}
    </Stack>
  );
}

const OUTCOME_CHIP: Record<LlmTestOutcome, { status: KnownStatus; label: string }> = {
  passed: { status: 'completed', label: 'Passed' },
  partial: { status: 'partial', label: 'Partly passed' },
  failed: { status: 'failed', label: 'Failed' },
};

/** The last test of a provider as a button: its details open on a click or a tap, not only on hover. */
export function LlmProviderLastTest({ provider }: { provider: LLMProviderInfo }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  if (provider.lastTestedAt == null) {
    return (
      <Typography variant="body2" color="text.disabled">
        —
      </Typography>
    );
  }

  const chip = OUTCOME_CHIP[testOutcome(Boolean(provider.lastTestResult), provider.lastTestChecks)];
  return (
    <>
      <ButtonBase
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        aria-label={`Last test of ${provider.name}: ${chip.label}. Show details`}
        sx={{ minHeight: { xs: 44, sm: 32 }, borderRadius: 4 }}
      >
        <StatusChip {...chip} />
      </ButtonBase>
      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': `Last test of ${provider.name}`, sx: { p: 2, width: 360 } } }}
      >
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
          {provider.lastTestResult ? 'Connection test passed' : 'Connection test failed'}
          {provider.lastTestMessage ? `: ${provider.lastTestMessage}` : ''}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          <RelativeTime value={provider.lastTestedAt} />
        </Typography>
        <LlmProviderTestChecks checks={provider.lastTestChecks} />
      </Popover>
    </>
  );
}
