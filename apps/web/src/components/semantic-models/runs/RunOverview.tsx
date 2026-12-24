/**
 * A run while it works (#646), the same in step 3 of the wizard (fed by the
 * stream) and on the run page (fed by polling): what it covers, its phases,
 * and, over several connections, the relationships it has checked.
 */
import { failedCountWords, runTableName, runTableWords } from '../queryEntries';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, Box, CircularProgress, LinearProgress, Paper, Typography } from '@mui/material';
import { Block as StoppedIcon, CheckCircle as DoneIcon, RadioButtonUnchecked as WaitingIcon } from '@mui/icons-material';
import type { RunProgressState } from '../../../services/semanticModelRunProgress';
import type { RunContextSummary } from '../../../types';
import type { ContextPartInput } from '../../../services/semanticModelSuggestions';
import { HowAcrossIsFound, RelationshipsFound } from './RelationshipsFound';
import { runPhases, type PhaseState } from './runPhases';
import { formatDuration, n, plural } from './runReport';
import { runSourceLabel, tablesText, type ConnectionNameOf, type RunSource } from './runSources';

/** The context of a run: its size from the API, or its parts. */
export type RunContext = Pick<RunContextSummary, 'files' | 'characters'> | readonly Pick<ContextPartInput, 'kind' | 'text'>[];

/** The size and files of a context. The text of the parts is counted here and never shown. */
export function contextText(context: RunContext): string {
  const { characters, files } =
    'characters' in context ? context : { characters: context.reduce((sum, p) => sum + p.text.length, 0), files: context.filter((p) => p.kind === 'file').length };
  if (characters === 0) return 'None';
  const tokens = Math.ceil(characters / 4);
  const size = `about ${n(tokens < 1000 ? tokens : Number(tokens.toPrecision(3)))} ${tokens === 1 ? 'token' : 'tokens'}`;
  return files ? `${size}, ${n(files)} ${files === 1 ? 'file' : 'files'}` : size;
}

const STATE_WORDS: Record<PhaseState, string> = { done: 'Done', active: 'In progress', waiting: 'Waiting', stopped: 'Stopped' };

function PhaseIcon({ state }: { state: PhaseState }) {
  if (state === 'active') return <CircularProgress size={18} aria-hidden sx={{ m: '3px' }} />;
  if (state === 'done') return <DoneIcon aria-hidden color="success" />;
  if (state === 'stopped') return <StoppedIcon aria-hidden color="disabled" />;
  return <WaitingIcon aria-hidden color="disabled" />;
}

/** Ticks by itself, so that a second renders one number and not the whole run. */
function Elapsed({ since, running }: { since: number; running: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return <>{formatDuration(Math.max(0, now - since))}</>;
}

export interface RunOverviewProps {
  name: string;
  sources: readonly RunSource[];
  /** The tables of the run. */
  tables: number;
  nameOf: ConnectionNameOf;
  /** The context of the run; null when it is not known. */
  context: RunContext | null;
  /** Who started it; null when the name is not known. */
  startedBy: string | null;
  /** When it started (ms). */
  startedAt: number;
  progress: RunProgressState;
  outcome: 'running' | 'completed' | 'stopped';
  /** Under the phases: Cancel run and what went wrong with it. */
  children?: ReactNode;
}

export function RunOverview({ name, sources, tables, nameOf, context, startedBy, startedAt, progress, outcome, children }: RunOverviewProps) {
  const several = sources.length > 1;
  const labels = sources.map((s) => runSourceLabel(s, sources, nameOf));
  const contextLine = useMemo(() => (context ? contextText(context) : null), [context]);
  const phases = runPhases(progress, {
    sources: sources.length,
    between: labels.length === 2 ? [labels[0], labels[1]] : null,
    tables,
    outcome,
  });
  const running = outcome === 'running';
  const percent = outcome === 'completed' ? 100 : Math.max(0, Math.min(100, progress.percentComplete ?? 0));
  const tokens = progress.tokensUsed;
  const failed = progress.failedTables ?? [];

  const facts: [string, ReactNode][] = [
    ['Tables', tablesText(sources, tables)],
    ...(contextLine ? ([['Context', contextLine]] as [string, ReactNode][]) : []),
    ...(startedBy ? ([['Started by', startedBy]] as [string, ReactNode][]) : []),
    ['Elapsed', <Elapsed key="elapsed" since={startedAt} running={running} />],
    ...(tokens && tokens.total > 0 ? ([['Tokens in', n(tokens.prompt)], ['Tokens out', n(tokens.completion)]] as [string, ReactNode][]) : []),
  ];

  const left = (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <Paper variant="outlined" component="section" aria-labelledby="run-summary-title" sx={{ p: { xs: 2, sm: 3 } }}>
        <Typography id="run-summary-title" variant="h6" component="h2" sx={{ mb: 1, overflowWrap: 'anywhere' }}>
          {name}
        </Typography>
        <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', rowGap: 0.75, columnGap: 2 }}>
          {facts.map(([k, v]) => (
            <Box key={k} sx={{ display: 'contents' }}>
              <Typography component="dt" variant="body2" color="text.secondary">
                {k}
              </Typography>
              <Typography component="dd" variant="body2" sx={{ m: 0, textAlign: 'right', overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
                {v}
              </Typography>
            </Box>
          ))}
        </Box>
        <Box component="ul" aria-label="Tables by connection" sx={{ listStyle: 'none', m: 0, mt: 1.5, p: 0, pt: 1, borderTop: 1, borderColor: 'divider' }}>
          {sources.map((s, i) => (
            <Box component="li" key={`${s.connectionId}/${s.database}`} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, typography: 'body2', py: 0.25 }}>
              <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {labels[i]}
              </Box>
              {s.tables !== null && (
                <Box component="span" sx={{ flexShrink: 0 }}>
                  {plural(s.tables, 'table', 'tables')}
                </Box>
              )}
            </Box>
          ))}
        </Box>
      </Paper>

      <Paper variant="outlined" component="section" aria-labelledby="run-progress-title" sx={{ p: { xs: 2, sm: 3 } }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 1, mb: 1 }}>
          <Typography id="run-progress-title" variant="h6" component="h2">
            Progress
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {`${percent}%`}
          </Typography>
        </Box>
        <LinearProgress variant="determinate" value={percent} aria-label="Progress of the run" sx={{ height: 8, borderRadius: 4 }} />
        <Typography aria-live="polite" variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {running ? progress.currentStepLabel || 'Waiting to start' : outcome === 'completed' ? 'Completed' : 'Stopped'}
        </Typography>
        <Box component="ul" aria-label="Phases of the run" sx={{ listStyle: 'none', m: 0, mt: 1.5, p: 0, display: 'flex', flexDirection: 'column', gap: 1.25 }}>
          {phases.map((p) => (
            <Box component="li" key={p.key} data-state={p.state} sx={{ display: 'flex', gap: 1.25, alignItems: 'flex-start' }}>
              <PhaseIcon state={p.state} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: p.state === 'active' ? 600 : 400, color: p.state === 'waiting' ? 'text.secondary' : 'text.primary' }}>
                  {p.label}
                </Typography>
                {p.detail && (
                  <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                    {p.detail}
                  </Typography>
                )}
              </Box>
              <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0, lineHeight: '24px' }}>
                {STATE_WORDS[p.state]}
              </Typography>
            </Box>
          ))}
        </Box>
        {failed.length > 0 && (
          <Alert severity="warning" sx={{ mt: 2, overflowWrap: 'anywhere' }}>
            {`${failed.some((t) => runTableName(t) !== t) ? failedCountWords(failed) : `${failed.length} table(s)`} failed so far: ${failed.map(runTableWords).join(', ')}`}
          </Alert>
        )}
        {children}
      </Paper>
    </Box>
  );

  if (!several) return left;
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: '380px minmax(0, 1fr)' }, gap: 2, alignItems: 'start' }}>
      {left}
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        <RelationshipsFound relationships={progress.relationships ?? []} />
        <HowAcrossIsFound />
      </Box>
    </Box>
  );
}
