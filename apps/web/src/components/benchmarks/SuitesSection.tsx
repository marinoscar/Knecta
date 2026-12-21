// Suites on the Benchmarks page (docs/specs/BENCHMARKS.md §4, §5, §11.1):
// each suite with its install state, an Install (or Retry) action when it is
// not installed, and a link to its page.
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import ReplayIcon from '@mui/icons-material/Replay';
import { Box, Button, Link, Paper, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import type { BenchmarkSuite } from '../../types/benchmarks';
import { StatusChip } from '../../ui';
import { suiteStateChip } from './format';

export const SUITES_PATH = '/admin/settings/benchmarks/suites';

/** "83 questions on a 13-table warehouse." */
function countsLine(suite: BenchmarkSuite): string {
  const { questions, tables } = suite.counts;
  return `${questions} questions on a ${tables}-table warehouse.`;
}

export interface SuitesSectionProps {
  suites: readonly BenchmarkSuite[];
  /** The viewer has `benchmarks:run` and `ontologies:write` (what install needs). */
  canInstall: boolean;
  /** The key of a suite whose install request is in flight. */
  installing: string | null;
  onInstall: (key: string) => void;
}

export function SuitesSection({ suites, canInstall, installing, onInstall }: SuitesSectionProps) {
  return (
    <Box
      component="ul"
      aria-label="Suites"
      sx={{ m: 0, p: 0, display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' } }}
    >
      {suites.map((suite) => {
        const chip = suiteStateChip(suite.state);
        const installable = suite.state === 'not_installed' || suite.state === 'failed';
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
            <Box>
              <StatusChip status={chip.status} label={chip.label} />
            </Box>
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {countsLine(suite)} {suite.description}
            </Typography>
            {suite.state === 'failed' && suite.install?.errorMessage && (
              <Typography variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>
                {suite.install.errorMessage}
              </Typography>
            )}
            {canInstall && installable && (
              <Stack direction="row" sx={{ mt: 'auto', pt: 1 }}>
                <Button
                  variant="outlined"
                  startIcon={suite.state === 'failed' ? <ReplayIcon /> : <DownloadOutlinedIcon />}
                  onClick={() => onInstall(suite.key)}
                  disabled={installing !== null}
                  aria-label={`${suite.state === 'failed' ? 'Retry install of' : 'Install'} ${suite.title}`}
                  sx={{ minHeight: { xs: 44, sm: 'auto' } }}
                >
                  {suite.state === 'failed' ? 'Retry' : 'Install'}
                </Button>
              </Stack>
            )}
          </Paper>
        );
      })}
    </Box>
  );
}
