import { useEffect, useRef, useState } from 'react';
import { Box, Button, ButtonBase, Popover, Stack, Typography } from '@mui/material';
import type { LLMProviderInfo, LlmProviderTestChecks as TestChecks, LlmTestCheckStatus } from '../../types';
import { structuredOutputLabel } from './llmProviderTypes';
import { StatusChip, type KnownStatus, RelativeTime } from '../../ui';

/** `whenFailed` is what a failure means for a provider; `forModel` what to do about it before the model can be used (#1391). */
const CHECKS: { key: keyof TestChecks; label: string; whenFailed?: string; forModel: string }[] = [
  { key: 'connection', label: 'Connection', forModel: 'Check the name of the model, and the address and key of its provider.' },
  {
    key: 'structuredOutput',
    label: 'Structured output',
    forModel: 'The Data Agent needs replies in a fixed form. Choose another model.',
  },
  {
    key: 'toolCalling',
    label: 'Tool calling',
    whenFailed: 'Deep research cannot explore business concepts with this model',
    forModel: 'Deep research needs a model that can call tools. Choose another model.',
  },
];

const CHECK_CHIP: Record<LlmTestCheckStatus, { status: KnownStatus; label: string }> = {
  passed: { status: 'completed', label: 'Passed' },
  failed: { status: 'failed', label: 'Failed' },
  skipped: { status: 'cancelled', label: 'Skipped' },
};

/** What the API says of a check of a server without a model (`provider-test.ts`): there was nothing to ask, which is no problem. */
const NO_MODEL_YET = 'Not run: the provider has no model yet.';

export type LlmTestOutcome = 'passed' | 'partial' | 'failed';

/** The outcome of a whole test: a provider that connects but fails another check has not simply passed (#849). */
export function testOutcome(success: boolean, checks?: TestChecks | null): LlmTestOutcome {
  if (!success) return 'failed';
  return checks && CHECKS.some(({ key }) => checks[key].status !== 'passed' && checks[key].message !== NO_MODEL_YET) ? 'partial' : 'passed';
}

/** The outcome of a test of a model: only three passed checks let it be used. */
export function modelTestOutcome({ success, checks }: { success: boolean; checks?: TestChecks | null }): LlmTestOutcome {
  return testOutcome(checks ? checks.connection.status === 'passed' : success, checks);
}

export interface LlmProviderTestChecksProps {
  checks?: TestChecks | null;
  /** The test of one model: a failure says what to do, and the connection's own message is in the list. */
  forModel?: boolean;
  /** The messages say what to do: the API adds that for a server of one's own. */
  advised?: boolean;
}

/** The three checks of a test, one line each. Nothing for a test made before the checks existed. */
export function LlmProviderTestChecks({ checks, forModel = false, advised = false }: LlmProviderTestChecksProps) {
  if (!checks) return null;
  return (
    <Stack component="ul" aria-label="Test checks" spacing={1} sx={{ listStyle: 'none', m: 0, mt: 1, p: 0 }}>
      {CHECKS.map(({ key, label, whenFailed, forModel: advice }) => {
        const { status, message } = checks[key];
        const meaning = !forModel ? whenFailed : advised && message ? undefined : advice;
        return (
          <Box component="li" key={key}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Typography variant="body2" sx={{ flex: '0 1 128px' }}>
                {label}
              </Typography>
              <StatusChip {...CHECK_CHIP[status]} />
            </Box>
            {status === 'failed' && meaning && <Typography variant="body2">{meaning}</Typography>}
            {/* The connection's message is the message of the whole test, shown above the list. A pass can carry one: what it depended on. */}
            {message && (key !== 'connection' || (forModel && status === 'failed')) && (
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

/** Brings the result of a test into view: in a dialog it can stand below what is on the screen. */
export function useShowResult<T extends HTMLElement>(result: unknown) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (result) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [result]);
  return ref;
}

/** Leads from a failed structured output check to the way that works: it changes the provider, then the test runs again. */
export function StructuredOutputProposal({ way, othersAffected, onUse, disabled }: { way: string; othersAffected: boolean; onUse: () => void; disabled?: boolean }) {
  const label = structuredOutputLabel(way);
  return (
    <Box sx={{ mt: 1.5 }}>
      <Typography variant="body2">
        This server gives structured replies in another way: {label}. The change is saved for the whole provider.
        {othersAffected && ' Its other models then need a new test.'}
      </Typography>
      <Button color="inherit" variant="outlined" size="small" onClick={onUse} disabled={disabled} sx={{ minHeight: 44, mt: 1 }}>
        Use {label} and test again
      </Button>
    </Box>
  );
}

const OUTCOME_CHIP: Record<LlmTestOutcome, { status: KnownStatus; label: string }> = {
  passed: { status: 'completed', label: 'Passed' },
  partial: { status: 'partial', label: 'Partly passed' },
  failed: { status: 'failed', label: 'Failed' },
};

export interface LlmProviderLastTestProps {
  /** The provider, or the model, that was tested. */
  provider: Pick<LLMProviderInfo, 'name' | 'lastTestedAt' | 'lastTestResult' | 'lastTestMessage' | 'lastTestChecks'>;
  forModel?: boolean;
  advised?: boolean;
}

/** The last test of a provider or a model as a button: its details open on a click or a tap, not only on hover. */
export function LlmProviderLastTest({ provider, forModel = false, advised }: LlmProviderLastTestProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  if (provider.lastTestedAt == null) {
    return (
      <Typography variant="body2" color="text.disabled">
        —
      </Typography>
    );
  }

  // The stored result of a model says whether all checks passed; its connection check says whether it answered.
  const connected = forModel && provider.lastTestChecks ? provider.lastTestChecks.connection.status === 'passed' : Boolean(provider.lastTestResult);
  const outcome = testOutcome(connected, provider.lastTestChecks);
  // A model needs all three checks: one that failed is a failed test.
  const chip = OUTCOME_CHIP[forModel && outcome === 'partial' ? 'failed' : outcome];
  return (
    <>
      <ButtonBase
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        aria-label={`Last test of ${provider.name}: ${chip.label}. Show details`}
        sx={{ minHeight: { xs: 44, md: 32 }, borderRadius: 4 }}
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
          {connected ? 'Connection test passed' : 'Connection test failed'}
          {provider.lastTestMessage && !forModel ? `: ${provider.lastTestMessage}` : ''}
        </Typography>
        <Typography variant="caption" color="text.secondary">
          <RelativeTime value={provider.lastTestedAt} />
        </Typography>
        <LlmProviderTestChecks checks={provider.lastTestChecks} forModel={forModel} advised={advised} />
      </Popover>
    </>
  );
}
