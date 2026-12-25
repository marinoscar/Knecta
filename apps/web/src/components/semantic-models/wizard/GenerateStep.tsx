/** Step 3: review and start the run, then follow it (`RunFollow`, #646). */
import { Alert, Box, Button, Card, CardContent, CircularProgress, Paper, Typography } from '@mui/material';
import { ArrowBack as BackIcon, PlayArrow as PlayArrowIcon } from '@mui/icons-material';
import type { RunWithReport } from '../../../services/semanticModelRuns';
import type { ContextPartInput } from '../../../services/semanticModelSuggestions';
import { sourcesOfSelection } from '../runs/runSources';
import { RunFollow } from './RunFollow';
import { runErrorMessage } from './runErrors';
import type { TablePicker } from './useTablePicker';

export interface GenerateStepProps {
  picker: TablePicker;
  modelName: string;
  /** The context the run was given, for its size. */
  context: () => readonly ContextPartInput[];
  runId: string | null;
  /** The run as the reloaded page read it. */
  run: RunWithReport | null;
  isStarting: boolean;
  /** Why the run could not be created. */
  error: unknown;
  onStart: () => void;
  onRetry: () => void;
  onExit: () => void;
  onBack: () => void;
  onChangeTables: () => void;
}

const n = (v: number) => v.toLocaleString('en-US');
const tablesOf = (v: number) => `${n(v)} ${v === 1 ? 'table' : 'tables'}`;

export function GenerateStep({ picker, modelName, context, runId, run, isStarting, error, onStart, onRetry, onExit, onBack, onChangeTables }: GenerateStepProps) {
  const { selection, nameOf } = picker;
  const names = selection.connectionIds.map(nameOf);

  if (runId) {
    return <RunFollow key={runId} runId={runId} run={run} name={modelName.trim()} sources={sourcesOfSelection(selection.tables.values())} nameOf={nameOf} context={context()} onRetry={onRetry} onExit={onExit} />;
  }

  const problem = error ? runErrorMessage(error, nameOf) : null;
  const testing = problem?.testConnectionId ? picker.tests[problem.testConnectionId]?.state : undefined;
  return (
    <>
      <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}>
        {problem && (
          <Alert severity={testing === 'ok' ? 'info' : 'error'} role="alert" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
            {testing === 'ok' ? 'The connection works. Start the agent again.' : problem.message}
            {testing === 'failed' && problem.testConnectionId && ` The test failed: ${picker.tests[problem.testConnectionId]?.message ?? 'no reason given'}`}
            {testing !== 'ok' && (
              <Box sx={{ mt: 0.5 }}>
                {problem.testConnectionId && picker.canTest && (
                  <Button color="inherit" size="small" disabled={testing === 'testing'} onClick={() => void picker.test(problem.testConnectionId as string)} sx={{ minHeight: 44 }}>
                    {testing === 'testing' ? 'Testing...' : 'Test the connection'}
                  </Button>
                )}
                {problem.changeLabel && (
                  <Button color="inherit" size="small" onClick={onBack} sx={{ minHeight: 44 }}>
                    {problem.changeLabel}
                  </Button>
                )}
                {problem.aboutTables && (
                  <Button color="inherit" size="small" onClick={onChangeTables} sx={{ minHeight: 44 }}>
                    Change tables
                  </Button>
                )}
              </Box>
            )}
          </Alert>
        )}
        <Typography component="h2" variant="h6" gutterBottom>
          Review and Generate
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
          Review your selections and start the semantic model generation
        </Typography>
        <Card variant="outlined" sx={{ mb: 3 }}>
          <CardContent>
            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
              Model
            </Typography>
            <Typography variant="body1" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
              {modelName}
            </Typography>
            <Typography variant="subtitle2" color="text.secondary" gutterBottom>
              {names.length === 1 ? 'Connection' : 'Connections'}
            </Typography>
            <Box component="ul" aria-label="Selected tables by connection" sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {selection.connectionIds.map((id) => (
                <Box component="li" key={id} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, typography: 'body2', py: 0.5 }}>
                  <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                    {nameOf(id)}
                  </Box>
                  <Box component="span" sx={{ flexShrink: 0 }}>
                    {tablesOf(selection.counts.get(id) ?? 0)}
                  </Box>
                </Box>
              ))}
            </Box>
          </CardContent>
        </Card>
        <Button
          variant="contained"
          size="large"
          fullWidth
          startIcon={isStarting ? <CircularProgress size={20} /> : <PlayArrowIcon />}
          onClick={onStart}
          disabled={isStarting || !picker.canContinue || modelName.trim().length === 0}
        >
          {isStarting ? 'Starting Agent...' : 'Start Agent'}
        </Button>
      </Paper>
      <Box sx={{ mt: 3 }}>
        <Button startIcon={<BackIcon />} onClick={onBack} disabled={isStarting} sx={{ minHeight: 44 }}>
          Back
        </Button>
      </Box>
    </>
  );
}
