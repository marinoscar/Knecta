// The sections of the trial page (issue #254, docs/specs/BENCHMARKS.md §8.2,
// §8.3, §11.5; mock docs/benchmarks/mocks/05-trial-drill-down.html): the named
// checks, reference SQL beside the generated SQL with row counts (never a row),
// grounding (context-pack recall and guards), model calls with the full trace,
// and the same question across arms and attempts.
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { useEffect, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { ApiError } from '../../../services/api';
import { getBenchmarkTrialTraces } from '../../../services/benchmarks';
import type { BenchmarkArmSummary, BenchmarkTrialDetail, BenchmarkTrialTrace } from '../../../types/benchmarks';
import { StatusChip, useBreakpoint } from '../../../ui';
import { LlmTracesSection } from '../../data-agent/LlmTracesSection';
import { trialChip } from '../detail/BenchmarkTrialsList';
import { armTextOf, formatLatency, formatShare, reasonText, trialCostText } from '../format';
import { visuallyHidden } from '../visuallyHidden';
import { benchmarkTrialPath } from '../paths';
import { SqlBlock } from './SqlBlock';
import { checkView, expectText, guardViews, mismatchText, modelViews, rowsText, words, type TrialCheckView } from './trialFormat';

export function Section({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-labelledby={id} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' }, mb: 2 }}>
        <Typography id={id} variant="h6" component="h2">
          {title}
        </Typography>
        {aside}
      </Stack>
      {children}
    </Paper>
  );
}

const TILE_GRID = { display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', lg: 'repeat(4, 1fr)' } } as const;

function OutcomeChip({ outcome }: { outcome: TrialCheckView['outcome'] | 'partial' }) {
  if (outcome === 'passed') return <Chip size="small" color="success" icon={<CheckCircleOutlineIcon aria-hidden />} label="Passed" />;
  if (outcome === 'failed') return <Chip size="small" color="error" icon={<ErrorOutlineIcon aria-hidden />} label="Failed" />;
  if (outcome === 'partial') return <Chip size="small" color="warning" icon={<ErrorOutlineIcon aria-hidden />} label="Missed some" />;
  return <Chip size="small" variant="outlined" icon={<HelpOutlineIcon aria-hidden />} label="Not recorded" />;
}

function Tile({ title, outcome, detail }: { title: string; outcome: TrialCheckView['outcome'] | 'partial'; detail: string | null }) {
  return (
    <Paper variant="outlined" component="li" sx={{ p: 2, minWidth: 0, listStyle: 'none' }}>
      <Typography variant="body2" color="text.secondary">
        {title}
      </Typography>
      <Box sx={{ mt: 1 }}>
        <OutcomeChip outcome={outcome} />
      </Box>
      {detail && (
        <Typography variant="body2" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
          {detail}
        </Typography>
      )}
    </Paper>
  );
}

/** The named checks as tiles, plus context-pack recall for an ontology arm. */
export function ChecksSection({ trial }: { trial: BenchmarkTrialDetail }) {
  const checks = trial.checks.map(checkView);
  const recall = trial.metrics.retrievalRecall;
  const showRecall = trial.armMode === 'ontology' && typeof recall === 'number';
  return (
    <Section id="trial-checks" title="Checks">
      {checks.length === 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: showRecall ? 2 : 0 }}>
          {trial.status === 'completed' ? 'No check was recorded: the trial stopped before it was graded.' : 'Not graded yet.'}
        </Typography>
      )}
      {(checks.length > 0 || showRecall) && (
        <Box component="ul" aria-label="Checks" sx={{ ...TILE_GRID, p: 0, m: 0 }}>
          {checks.map((c) => (
            <Tile key={c.name} title={c.label} outcome={c.outcome} detail={c.detail} />
          ))}
          {showRecall && (
            <Tile
              title="Context pack held every needed dataset"
              outcome={recall >= 1 ? 'passed' : 'partial'}
              detail={`Recall ${formatShare(recall)}`}
            />
          )}
        </Box>
      )}
    </Section>
  );
}

function SqlColumn({ title, sql, rows, empty }: { title: string; sql: string | null; rows: string | null; empty: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between', alignItems: 'baseline', mb: 1 }}>
        <Typography variant="subtitle2" component="h3">
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {rows ? `Returns ${rows}` : 'Row count not recorded'}
        </Typography>
      </Stack>
      {sql ? (
        <SqlBlock code={sql} label={title} />
      ) : (
        <Typography variant="body2" color="text.secondary">
          {empty}
        </Typography>
      )}
    </Box>
  );
}

/** Reference SQL beside the generated SQL, with the row counts and the kind of mismatch. Never a row. */
export function SqlSection({ trial }: { trial: BenchmarkTrialDetail }) {
  const summary = trial.resultSummary ?? {};
  const expected = rowsText(summary.expectedRowCount);
  const actual = rowsText(summary.actualRowCount);
  const mismatch = mismatchText(typeof summary.mismatchKind === 'string' ? summary.mismatchKind : null);
  const expectation = expectText(trial.question?.expect);
  const reference = trial.question?.referenceSql ?? null;
  return (
    <Section id="trial-sql" title="SQL">
      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' } }}>
        <SqlColumn
          title="Reference SQL"
          sql={reference}
          rows={expected}
          empty={
            trial.question
              ? `No reference SQL: this question expects ${expectation ?? 'another outcome'}.`
              : 'The suite no longer has this question, so its reference SQL is not available.'
          }
        />
        <SqlColumn title="Generated SQL" sql={trial.finalSql} rows={actual} empty="The agent sent no query." />
      </Box>
      {mismatch && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          {mismatch}
          {expected && actual ? ` (expected ${expected}, got ${actual}).` : '.'} Result rows are compared in memory and never stored.
        </Alert>
      )}
      {trial.question?.orderMatters && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          Row order matters for this question.
        </Typography>
      )}
    </Section>
  );
}

const PLAIN_LIST = { padding: 0, margin: 0, listStyle: 'none' } as const;

/**
 * The context pack's datasets (needed ones marked with a chip, not colour
 * alone) and the join path the resolver returned (BM.27, #293). Names only.
 */
function ContextPackAndJoins({ grounding }: { grounding: BenchmarkTrialDetail['grounding'] }) {
  if (!grounding) {
    return (
      <Box sx={{ mb: 2 }}>
        <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
          Context pack and join path
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Not recorded
        </Typography>
      </Box>
    );
  }
  const { datasets, neededKnown, joinPath } = grounding;
  const neededCount = datasets.filter((d) => d.needed).length;
  return (
    <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, mb: 2 }}>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
          Context pack
        </Typography>
        {datasets.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            No dataset was recorded in the context pack.
          </Typography>
        ) : (
          <>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
              {neededKnown
                ? `${datasets.length} ${datasets.length === 1 ? 'dataset' : 'datasets'} in pack order · ${neededCount} needed by the reference SQL`
                : `${datasets.length} ${datasets.length === 1 ? 'dataset' : 'datasets'} in pack order · needed datasets are unknown: the question has no reference SQL`}
            </Typography>
            <Stack component="ol" spacing={0.5} style={PLAIN_LIST} aria-label="Context-pack datasets">
              {datasets.map((d, i) => (
                <Stack key={`${d.name}-${i}`} component="li" direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 0 }}>
                  <Typography variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere', minWidth: 0 }}>
                    {d.name}
                  </Typography>
                  {neededKnown && d.needed && (
                    <Chip size="small" variant="outlined" color="success" icon={<CheckCircleOutlineIcon aria-hidden />} label="Needed" />
                  )}
                </Stack>
              ))}
            </Stack>
          </>
        )}
      </Box>
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
          Join path
        </Typography>
        {joinPath === null ? (
          <Typography variant="body2" color="text.secondary">
            Not recorded
          </Typography>
        ) : joinPath.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            Single dataset, no joins
          </Typography>
        ) : (
          <Stack component="ol" spacing={0.5} style={{ margin: 0, paddingLeft: 20 }} aria-label="Join path">
            {joinPath.map((j, i) => (
              <li key={`${j.from}-${j.to}-${j.relationship}-${i}`}>
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  <Box component="span" sx={{ fontFamily: 'monospace' }}>
                    {j.from} → {j.to}
                  </Box>{' '}
                  <Box component="span" sx={{ color: 'text.secondary' }}>
                    via {j.relationship}
                  </Box>
                </Typography>
              </li>
            ))}
          </Stack>
        )}
      </Box>
    </Box>
  );
}

/** Context pack, join path, guards and the other answer-time signals of §8.3. */
export function GroundingSection({ trial }: { trial: BenchmarkTrialDetail }) {
  const m = trial.metrics;
  const guards = guardViews(m.guards);
  const facts: string[] = [];
  if (trial.armMode === 'ontology' && typeof m.retrievalRecall === 'number') facts.push(`Context-pack recall ${formatShare(m.retrievalRecall)}`);
  if (typeof m.revisionsUsed === 'number') facts.push(`${m.revisionsUsed} ${m.revisionsUsed === 1 ? 'revision' : 'revisions'}`);
  if (typeof m.caveatCount === 'number') facts.push(`${m.caveatCount} ${m.caveatCount === 1 ? 'caveat' : 'caveats'} shown`);
  if (m.fallbackOccurred === true) facts.push('A fallback occurred');
  return (
    <Section id="trial-grounding" title="Grounding">
      {facts.length > 0 && (
        <Typography variant="body2" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
          {facts.join(' · ')}
        </Typography>
      )}
      {trial.armMode === 'schema_only' ? (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Schema-only control arm: it has no ontology grounding, so there is no context pack and no join path.
        </Typography>
      ) : (
        <ContextPackAndJoins grounding={trial.grounding} />
      )}
      <Typography variant="subtitle2" component="h3" sx={{ mb: 1 }}>
        Guards
      </Typography>
      {guards.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No guard recorded an outcome on this answer.
        </Typography>
      ) : (
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }} component="ul" style={PLAIN_LIST} aria-label="Guards">
          {guards.map((g) => (
            <li key={g.key}>
              <Chip
                size="small"
                variant="outlined"
                color={g.fired ? 'warning' : 'default'}
                label={`${g.label} · ${g.fired ? 'acted' : 'did not act'}${g.detail ? ` · ${g.detail}` : ''}`}
                sx={{ maxWidth: '100%' }}
              />
            </li>
          ))}
        </Stack>
      )}
    </Section>
  );
}

function TraceDialog({ open, onClose, benchmarkId, trialId }: { open: boolean; onClose: () => void; benchmarkId: string; trialId: string }) {
  const { isPhone } = useBreakpoint();
  const [traces, setTraces] = useState<BenchmarkTrialTrace[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || traces) return;
    let live = true;
    setError(null);
    getBenchmarkTrialTraces(benchmarkId, trialId)
      .then((t) => live && setTraces(t))
      .catch((err) => {
        if (!live) return;
        setError(
          err instanceof ApiError && err.status === 404
            ? 'The trial’s chat was removed, so its trace is gone.'
            : err instanceof Error && err.message
              ? err.message
              : 'Could not load the trace',
        );
      });
    return () => {
      live = false;
    };
  }, [open, traces, benchmarkId, trialId]);

  return (
    <Dialog open={open} onClose={onClose} fullScreen={isPhone} fullWidth maxWidth="md" aria-labelledby="trial-trace-title">
      <DialogTitle id="trial-trace-title">Full trace</DialogTitle>
      <DialogContent dividers>
        {error ? (
          <Alert severity="error">{error}</Alert>
        ) : traces ? (
          <LlmTracesSection streamEvents={[]} isLiveMode={false} historyTraces={traces} />
        ) : (
          <Typography variant="body2" color="text.secondary">
            Loading the trace…
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} sx={{ minHeight: 44 }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** Time, tokens and cost per phase and model; "Open full trace" needs `data_agent:read` too. */
export function ModelCallsSection({ trial, canReadTraces }: { trial: BenchmarkTrialDetail; canReadTraces: boolean }) {
  const [open, setOpen] = useState(false);
  const m = trial.metrics;
  const models = modelViews(m.models);
  const phases = Object.entries(m.phaseDurationsMs ?? {}).filter(([, ms]) => typeof ms === 'number');
  const tokens = m.promptTokens !== null || m.completionTokens !== null ? `${(m.promptTokens ?? 0).toLocaleString('en-US')} in · ${(m.completionTokens ?? 0).toLocaleString('en-US')} out` : null;
  const figures: Array<[string, string | null]> = [
    ['Duration', formatLatency(m.durationMs)],
    ['Time to first text', formatLatency(m.timeToFirstTextMs)],
    ['Model calls', m.llmCalls === null ? null : String(m.llmCalls)],
    ['Tokens', tokens],
    ['Cost', trialCostText(m)],
  ];

  let traceArea: ReactNode;
  if (trial.trace) {
    traceArea = (
      <Button variant="outlined" onClick={() => setOpen(true)} sx={{ minHeight: 44 }}>
        Open full trace
      </Button>
    );
  } else if (!canReadTraces) {
    traceArea = (
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 420 }}>
        The full trace also needs the data_agent:read permission, because prompts can hold indexed values.
      </Typography>
    );
  } else if (!trial.traceAvailable && trial.status === 'completed') {
    traceArea = (
      <Typography variant="body2" color="text.secondary">
        Chat removed: no trace
      </Typography>
    );
  } else {
    traceArea = null;
  }

  return (
    <Section id="trial-model-calls" title="Model calls" aside={traceArea}>
      <Box component="dl" sx={{ ...TILE_GRID, gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(3, 1fr)', lg: 'repeat(5, 1fr)' }, m: 0 }}>
        {figures.map(([label, value]) => (
          <Box key={label} sx={{ minWidth: 0 }}>
            <Typography component="dt" variant="body2" color="text.secondary">
              {label}
            </Typography>
            <Typography component="dd" variant="subtitle1" sx={{ m: 0, overflowWrap: 'anywhere' }}>
              {value ?? 'Not recorded'}
            </Typography>
          </Box>
        ))}
      </Box>
      {(models.length > 0 || phases.length > 0) && (
        <Box sx={{ display: 'grid', gap: 2, mt: 2, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' } }}>
          {models.length > 0 && (
            <TableContainer>
              <Table size="small" aria-label="Models that served the trial">
                <TableHead>
                  <TableRow>
                    <TableCell>Provider</TableCell>
                    <TableCell>Model</TableCell>
                    <TableCell align="right">Calls</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {models.map((x) => (
                    <TableRow key={`${x.provider}/${x.model}`}>
                      <TableCell>{x.provider}</TableCell>
                      <TableCell sx={{ overflowWrap: 'anywhere' }}>{x.model}</TableCell>
                      <TableCell align="right">{x.calls}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
          {phases.length > 0 && (
            <TableContainer>
              <Table size="small" aria-label="Time per phase">
                <TableHead>
                  <TableRow>
                    <TableCell>Phase</TableCell>
                    <TableCell align="right">Time</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {phases.map(([phase, ms]) => (
                    <TableRow key={phase}>
                      <TableCell>{words(phase)}</TableCell>
                      <TableCell align="right">{formatLatency(ms)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Box>
      )}
      {trial.trace && <TraceDialog open={open} onClose={() => setOpen(false)} benchmarkId={trial.benchmarkId} trialId={trial.id} />}
    </Section>
  );
}

/** The same question on every arm and attempt; the open trial is marked, the others link. */
export function SiblingsSection({ trial, arms: configured }: { trial: BenchmarkTrialDetail; arms?: readonly BenchmarkArmSummary[] }) {
  const byArm = new Map<string, { label: string; trials: BenchmarkTrialDetail['siblings'] }>();
  for (const s of trial.siblings) {
    const entry = byArm.get(s.armRef) ?? { label: armTextOf(configured, s.armRef, s.armLabel), trials: [] };
    entry.trials.push(s);
    byArm.set(s.armRef, entry);
  }
  const arms = [...byArm.entries()];
  return (
    <Section id="trial-siblings" title="This question across the benchmark">
      {arms.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No other trial of this question.
        </Typography>
      ) : (
        <Stack spacing={1.5} component="ul" sx={{ p: 0, m: 0, listStyle: 'none' }} aria-label="Trials of this question">
          {arms.map(([ref, a]) => {
            const sorted = [...a.trials].sort((x, y) => x.trialIndex - y.trialIndex);
            const judged = sorted.filter((t) => t.verdict === 'pass' || t.verdict === 'fail');
            const passed = judged.filter((t) => t.verdict === 'pass').length;
            return (
              <Box component="li" key={ref} sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600, minWidth: { sm: 220 }, overflowWrap: 'anywhere' }}>
                  {a.label}
                </Typography>
                {sorted.map((t) => {
                  const chip = trialChip(t);
                  const name = `Trial ${t.trialIndex + 1}`;
                  return t.id === trial.id ? (
                    <Box key={t.id} aria-current="page" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, border: 2, borderColor: 'primary.main', borderRadius: 4, px: 0.5 }}>
                      <Typography variant="caption">{name} (this trial)</Typography>
                      <StatusChip status={chip.status} label={chip.label} />
                    </Box>
                  ) : (
                    <Link
                      key={t.id}
                      component={RouterLink}
                      to={benchmarkTrialPath(trial.benchmarkId, t.id)}
                      underline="none"
                      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, minHeight: 44 }}
                    >
                      <Typography variant="caption" color="text.secondary">
                        {name}
                      </Typography>
                      <StatusChip status={chip.status} label={chip.label} />
                      {/* After the visible words, so the link's name starts with them (WCAG 2.5.3). */}
                      <Box component="span" sx={visuallyHidden}>
                        {`, ${a.label}${t.failureReason ? `, ${reasonText(t.failureReason)}` : ''}`}
                      </Box>
                    </Link>
                  );
                })}
                <Typography variant="body2" color="text.secondary" sx={{ ml: { sm: 'auto' } }}>
                  {judged.length > 0 ? `${passed} of ${judged.length} passed` : 'Not judged'}
                </Typography>
              </Box>
            );
          })}
        </Stack>
      )}
    </Section>
  );
}
