// Suites on the Benchmarks page (docs/specs/BENCHMARKS.md §4, §5, §11.1):
// each suite with its install state or how far its operation is (#829), an
// Install or Retry action, and a link to its page.
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import ReplayIcon from '@mui/icons-material/Replay';
import { Box, Button, Link, Paper, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import type { BenchmarkSuite } from '../../types/benchmarks';
import { JobStatusCompact } from '../../ui';
import { suiteJobStatus } from './jobs/benchmarkJobText';
import { suiteRetry, type SuiteRetry } from './jobs/retrySuiteJob';

export const SUITES_PATH = '/admin/settings/benchmarks/suites';

/** "83 questions on a 13-table warehouse." */
function countsLine(suite: BenchmarkSuite): string {
  const { questions, tables } = suite.counts;
  return `${questions} questions on a ${tables}-table warehouse.`;
}

export interface SuitesSectionProps {
  suites: readonly BenchmarkSuite[];
  /** The viewer has `benchmarks:run`. */
  canRun: boolean;
  /** And `ontologies:write`, which an install needs too. */
  canInstall: boolean;
  /** The key of a suite whose request is in flight. */
  installing: string | null;
  onInstall: (key: string) => void;
  /** The operation that failed, again. */
  onRetry: (key: string, retry: SuiteRetry) => void;
}

export function SuitesSection({ suites, canRun, canInstall, installing, onInstall, onRetry }: SuitesSectionProps) {
  return (
    <Box
      component="ul"
      aria-label="Suites"
      sx={{ m: 0, p: 0, display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' } }}
    >
      {suites.map((suite) => {
        const retry = suiteRetry(suite, { run: canRun, writeOntology: canInstall });
        const installable = canInstall && suite.state === 'not_installed';
        return (
          <Paper key={suite.key} variant="outlined" component="li" aria-label={suite.title} sx={{ p: 2, minWidth: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
              <Link component={RouterLink} to={`${SUITES_PATH}/${encodeURIComponent(suite.key)}`} underline="hover">
                {suite.title}
              </Link>
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {suite.kind === 'public' ? 'Public pack' : 'Built in'} · v{suite.version}
            </Typography>
            {/* The card is a column: without this box a chip alone is as wide as the card. */}
            <Box>
              <JobStatusCompact {...suiteJobStatus(suite)} fullWidth />
            </Box>
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {countsLine(suite)} {suite.description}
            </Typography>
            {suite.state === 'failed' && suite.install?.errorMessage && (
              <Typography variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>
                {suite.install.errorMessage}
              </Typography>
            )}
            {(installable || retry) && (
              <Stack direction="row" sx={{ mt: 'auto', pt: 1 }}>
                <Button
                  variant="outlined"
                  startIcon={retry ? <ReplayIcon /> : <DownloadOutlinedIcon />}
                  onClick={() => (retry ? onRetry(suite.key, retry) : onInstall(suite.key))}
                  disabled={installing !== null}
                  aria-label={`${retry ? `Retry ${retry.noun} of` : 'Install'} ${suite.title}`}
                  sx={{ minHeight: { xs: 44, sm: 'auto' } }}
                >
                  {retry ? 'Retry' : 'Install'}
                </Button>
              </Stack>
            )}
          </Paper>
        );
      })}
    </Box>
  );
}
