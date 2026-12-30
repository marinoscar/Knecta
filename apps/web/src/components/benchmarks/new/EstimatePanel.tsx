// "Before you start": the new benchmark form's side panel (BM.15, #252; spec §11.2).
// Trials, spend range, time and the basis of the estimate, a warning when the
// high end may pass the budget, and the Start and Cancel buttons. When an arm
// uses generated semantics (BM.19), the generation line, kept apart from the spend.
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import { Alert, Box, Button, CircularProgress, Divider, LinearProgress, Paper, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { ReactNode } from 'react';

import type { BenchmarkEstimate, BenchmarkGenerationEstimate } from '../../../types/benchmarks';
import { NO_PRICE_BUDGET_NOTE, UNKNOWN_COST, armText, formatUsdSmall } from '../format';
import { formatSpendRange, formatTimeRange, trialsText } from './form';

export interface EstimatePanelProps {
  estimate: BenchmarkEstimate | null;
  loading: boolean;
  error: string | null;
  /** Arms in the form (for "× 3 arms" before the first estimate). */
  arms: number;
  /** Why the estimate cannot be computed yet, when it cannot. */
  incomplete: string | null;
  /** The budget as typed, for the warning. */
  budgetUsd: number | null;
  canStart: boolean;
  starting: boolean;
  onStart: () => void;
  cancelTo: string;
}

function Figure({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <Box>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="h5" component="p" sx={{ fontWeight: 600 }}>
        {value}
      </Typography>
      {note && (
        <Typography variant="body2" color="text.secondary">
          {note}
        </Typography>
      )}
    </Box>
  );
}

/** The spend as one figure: a range, "At least" one when a price is missing, or "Unknown" without any. */
export function spendText(e: Pick<BenchmarkEstimate, 'spendUsd' | 'costKnown'>): string {
  return e.spendUsd ? `${e.costKnown ? '' : 'At least '}${formatSpendRange(e.spendUsd.low, e.spendUsd.high)}` : UNKNOWN_COST;
}

/** Which arms have no price, and what follows; null when every price is known. */
export function unpricedText(e: Pick<BenchmarkEstimate, 'spendUsd' | 'costKnown' | 'perArm'>): string | null {
  if (e.costKnown && e.spendUsd) return null;
  const arms = e.perArm.filter((a) => !a.priced).map(armText);
  const missing = arms.length > 0 ? `No price is known for ${arms.join(', ')}` : 'A model has no known price';
  const effect = e.spendUsd ? 'those trials add nothing to the figure, so it is a lower bound' : 'the spend cannot be estimated';
  return `${missing}: ${effect}. ${NO_PRICE_BUDGET_NOTE}`;
}

/** The generation line in words: cached, or what generating would cost. */
export function generationText(g: BenchmarkGenerationEstimate): { value: string; note: string } {
  if (g.cached) return { value: 'Ready', note: 'A current generated model exists: nothing to generate, nothing spent.' };
  const cost = g.usd !== null ? formatUsdSmall(g.usd, !g.known) : null;
  return {
    value: cost ? (g.known ? `About ${cost}` : cost.charAt(0).toUpperCase() + cost.slice(1)) : g.basis === 'none' ? 'No estimate' : UNKNOWN_COST,
    note: `Generate it on the suite page before you start; it is not part of the spend or the budget.${
      g.basis === 'none'
        ? ' No generation has run yet, so there is no figure to base it on.'
        : g.usd === null
          ? ' No price is known for the model of the last generation.'
          : " From the last generation, at today's prices."
    }`,
  };
}

export function EstimatePanel({ estimate, loading, error, arms, incomplete, budgetUsd, canStart, starting, onStart, cancelTo }: EstimatePanelProps) {
  const startLabel = estimate ? `Start ${trialsText(estimate.trials)}` : 'Start benchmark';
  const budget = estimate?.budgetUsd ?? budgetUsd;
  const unpriced = estimate ? unpricedText(estimate) : null;

  return (
    <Paper
      variant="outlined"
      component="aside"
      aria-label="Before you start"
      sx={{ p: { xs: 2, sm: 3 }, position: { md: 'sticky' }, top: { md: 88 }, minWidth: 0 }}
    >
      <Typography variant="h6" component="h2" sx={{ mb: 2 }}>
        Before you start
      </Typography>
      <Box aria-live="polite" aria-busy={loading}>
        {loading && <LinearProgress aria-label="Updating the estimate" sx={{ mb: 2 }} />}
        {error && (
          <Alert severity="error" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
            {error}
          </Alert>
        )}
        {!estimate && !error && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            {incomplete ?? 'Estimating…'}
          </Typography>
        )}
        {estimate && (
          <Stack spacing={2} sx={{ opacity: loading ? 0.6 : 1 }}>
            <Figure
              label="Trials"
              value={estimate.trials.toLocaleString('en-US')}
              note={`${estimate.questions} questions × ${arms} ${arms === 1 ? 'arm' : 'arms'} × ${estimate.trialsPerQuestion} ${estimate.trialsPerQuestion === 1 ? 'trial' : 'trials'}`}
            />
            {/* The basis speaks of prices: it says nothing about an unknown spend. */}
            <Figure label="Estimated spend" value={spendText(estimate)} note={estimate.spendUsd ? estimate.basis.description : undefined} />
            {estimate.generation && (
              <Figure label="Generated semantics" value={generationText(estimate.generation).value} note={generationText(estimate.generation).note} />
            )}
            {unpriced && (
              <Alert severity="info" sx={{ overflowWrap: 'anywhere' }}>
                {unpriced}
              </Alert>
            )}
            {estimate.mayExceedBudget && (
              <Alert severity="warning" sx={{ overflowWrap: 'anywhere' }}>
                The high end of the estimate is above the budget{budget !== null && budget !== undefined ? ` of $${budget}` : ''}. The run stops
                before the trial that would pass it, so some trials may not run.
              </Alert>
            )}
            <Figure
              label="Estimated time"
              value={formatTimeRange(estimate.durationSeconds.low, estimate.durationSeconds.high)}
              note="Trials run one at a time, arms interleaved so drift spreads evenly."
            />
          </Stack>
        )}
      </Box>
      <Divider sx={{ my: 2 }} />
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Uses the LLM providers configured in Administration. Benchmark chats are hidden from the normal chat list and use no saved preferences.
      </Typography>
      <Stack spacing={1.5}>
        <Button
          variant="contained"
          size="large"
          fullWidth
          startIcon={starting ? <CircularProgress size={18} color="inherit" /> : <PlayArrowIcon />}
          disabled={!canStart || starting}
          onClick={onStart}
          sx={{ minHeight: 44 }}
        >
          {startLabel}
        </Button>
        <Button variant="outlined" size="large" fullWidth component={RouterLink} to={cancelTo} sx={{ minHeight: 44 }}>
          Cancel
        </Button>
      </Stack>
    </Paper>
  );
}
