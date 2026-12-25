// The suite page's status panels (issue #251, docs/specs/BENCHMARKS.md §4.2, §5):
// - not installed: what Install creates, and the Install button;
// - an operation under way or failed: its steps (#829), and, when a PostgreSQL
//   privilege is missing, the SQL an administrator runs first (copyable).
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import ReplayIcon from '@mui/icons-material/Replay';
import { Box, Button, Paper, Typography } from '@mui/material';
import { type ReactNode } from 'react';

import type { BenchmarkSuiteDetail } from '../../../types/benchmarks';
import { ErrorBanner, JobStatusCompact } from '../../../ui';
import { BenchmarkJobCard } from '../jobs/BenchmarkJobCard';
import { jobOfState, suiteJobStatus } from '../jobs/benchmarkJobText';
import { CodeBlock } from './CodeBlock';

const fmt = (n: number) => n.toLocaleString('en-US');
const BUTTON_SX = { minHeight: { xs: 44, sm: 'auto' } } as const;

export interface SuiteInstallPanelProps {
  suite: BenchmarkSuiteDetail;
  canInstall: boolean;
  starting: boolean;
  onInstall: () => void;
}

/** Not installed: what Install creates. */
export function SuiteInstallPanel({ suite, canInstall, starting, onInstall }: SuiteInstallPanelProps) {
  const c = suite.counts;
  // A suite over several connections names them (#649)
  const sources = suite.sources ?? [];
  const items = [
    ...(sources.length > 0
      ? [
          `${sources.length} separate PostgreSQL databases on the Knecta server with ${fmt(c.tables)} tables and ${fmt(c.rows)} rows of sample data: ${sources
            .map((s) => `${s.title} (${fmt(s.tables)} ${s.tables === 1 ? 'table' : 'tables'})`)
            .join(', ')}.`,
          'A read-only login and a connection for each of them.',
        ]
      : [
          `A separate PostgreSQL database on the Knecta server with ${fmt(c.tables)} tables and ${fmt(c.rows)} rows of sample data.`,
          'A read-only login for that database and a connection that uses it.',
        ]),
    `The gold semantic model: ${fmt(c.datasets)} datasets, ${fmt(c.relationships)} relationships, ${fmt(c.metrics)} metrics.`,
    'An ontology built from it, hidden from the Data Agent until you switch it on.',
    `The value index and ${fmt(c.verifiedQueries)} verified examples.`,
  ];
  return (
    <Paper variant="outlined" component="section" aria-label="Install this suite" sx={{ p: { xs: 2, sm: 3 } }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
        Install this suite
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Nothing to download. Install creates:
      </Typography>
      <Box component="ul" sx={{ m: 0, pl: 3, mb: 2 }}>
        {items.map((text) => (
          <Typography key={text} component="li" variant="body2" sx={{ mb: 0.5 }}>
            {text}
          </Typography>
        ))}
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {fmt(c.questions)} questions in {fmt(c.categories)} categories come with it. Nothing outside the suite is touched.
      </Typography>
      {canInstall ? (
        <Button variant="contained" startIcon={<DownloadOutlinedIcon />} onClick={onInstall} disabled={starting} sx={BUTTON_SX}>
          {starting ? 'Starting…' : `Install ${suite.title}`}
        </Button>
      ) : (
        <Typography variant="body2" color="text.secondary">
          Installing needs the benchmarks:run and ontologies:write permissions.
        </Typography>
      )}
    </Paper>
  );
}

export interface SuiteOperationProgressProps {
  suite: BenchmarkSuiteDetail;
  /** The page cannot reach Knecta: the notice, and when it last could. */
  notice?: ReactNode;
  lastUpdateAt?: number | null;
}

/** Installing, reloading, restoring or uninstalling: the steps of the operation. */
export function SuiteOperationProgress({ suite, notice, lastUpdateAt }: SuiteOperationProgressProps) {
  const job = jobOfState(suite.progress, suite.state);
  if (job) return <BenchmarkJobCard progress={job} notice={notice} lastUpdateAt={lastUpdateAt} />;
  // A version before #829 started it, so there are no steps to show
  const { status, statusLabel, ...rest } = suiteJobStatus(suite);
  return (
    <Paper variant="outlined" sx={{ p: { xs: 2, sm: 3 } }}>
      {notice}
      <JobStatusCompact {...rest} status={status} statusLabel={`${statusLabel}…`} percentLabel={statusLabel} fullWidth />
    </Paper>
  );
}

export interface SuiteFailurePanelProps {
  suite: BenchmarkSuiteDetail;
  /** The same operation again; left out when this person may not. */
  onRetry?: () => void;
  starting: boolean;
}

/** The last operation failed: where it stopped and why, the admin SQL when a privilege is missing, and Try again. */
export function SuiteFailurePanel({ suite, onRetry, starting }: SuiteFailurePanelProps) {
  const install = suite.install;
  const job = jobOfState(suite.progress, suite.state);
  const adminSql = install?.adminSql && (
    <Box sx={{ my: 2 }}>
      <Typography variant="body2" sx={{ mb: 1 }}>
        The Knecta database login lacks a PostgreSQL privilege. Ask a PostgreSQL administrator to run this SQL, then try again.
      </Typography>
      <CodeBlock code={install.adminSql} label="SQL for a PostgreSQL administrator" />
    </Box>
  );
  if (job) {
    return (
      <BenchmarkJobCard progress={job} message={install?.errorMessage} onRetry={onRetry} retrying={starting}>
        {adminSql}
      </BenchmarkJobCard>
    );
  }
  return (
    <Box component="section" aria-label="Suite operation failed">
      <ErrorBanner error={install?.errorMessage || 'The last operation on this suite failed.'} />
      {adminSql}
      {onRetry && (
        <Button variant="contained" startIcon={<ReplayIcon />} onClick={onRetry} disabled={starting} sx={BUTTON_SX}>
          {starting ? 'Starting…' : 'Retry'}
        </Button>
      )}
    </Box>
  );
}
