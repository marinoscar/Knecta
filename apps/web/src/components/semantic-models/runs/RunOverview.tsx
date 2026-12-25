/** What a run covers (#646): its tables per connection, the size of its context and its tokens. How far it is: `RunProgressCard`. */
import { useMemo } from 'react';
import { Box, Paper, Typography } from '@mui/material';
import type { RunWithReport } from '../../../services/semanticModelRuns';
import type { RunContextSummary } from '../../../types';
import type { ContextPartInput } from '../../../services/semanticModelSuggestions';
import { n, plural } from './runReport';
import { runSourceLabel, sourcesOfRun, tablesOfRun, tablesText, type ConnectionNameOf } from './runSources';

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

/** The size of the context of a run; from an older API its parts, or the one text of a run before the parts. */
function contextOf(run: RunWithReport): RunContext {
  if (run.contextSummary) return run.contextSummary;
  if (run.contextParts?.length) return run.contextParts;
  return run.instructions ? [{ kind: 'text' as const, text: run.instructions }] : [];
}

export interface RunOverviewProps {
  run: RunWithReport;
  nameOf: ConnectionNameOf;
}

export function RunOverview({ run, nameOf }: RunOverviewProps) {
  const sources = sourcesOfRun(run);
  const context = useMemo(() => contextText(contextOf(run)), [run]);
  const tokens = run.progress?.tokensUsed;
  const facts: [string, string][] = [
    ['Tables', tablesText(sources, tablesOfRun(run))],
    ['Context', context],
    ...(tokens && tokens.total > 0 ? ([['Tokens in', n(tokens.prompt)], ['Tokens out', n(tokens.completion)]] as [string, string][]) : []),
  ];
  return (
    <Paper variant="outlined" component="section" aria-labelledby="run-summary-title" sx={{ p: { xs: 2, sm: 3 } }}>
      <Typography id="run-summary-title" variant="h6" component="h2" sx={{ mb: 1, overflowWrap: 'anywhere' }}>
        {run.name || 'Generation run'}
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
        {sources.map((s) => (
          <Box component="li" key={`${s.connectionId}/${s.database}`} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, typography: 'body2', py: 0.25 }}>
            <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {runSourceLabel(s, sources, nameOf)}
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
  );
}
