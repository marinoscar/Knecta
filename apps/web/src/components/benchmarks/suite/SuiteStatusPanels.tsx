// The suite page's status panels (issue #251, docs/specs/BENCHMARKS.md §4.2, §5):
// - not installed: what Install creates, and the Install button;
// - installing, reloading, restoring: progress, the page polls every 5 s;
// - failed: the error (ErrorBanner) and, when a PostgreSQL privilege is
//   missing, the SQL an administrator runs before Retry (copyable).
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import ReplayIcon from '@mui/icons-material/Replay';
import { Alert, Box, Button, LinearProgress, Paper, Typography } from '@mui/material';

import type { BenchmarkSuiteDetail, BenchmarkSuiteState } from '../../../types/benchmarks';
import { ErrorBanner } from '../../../ui';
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

const PROGRESS: Partial<Record<BenchmarkSuiteState, { title: string; body: string }>> = {
  installing: {
    title: 'Installing',
    body: 'Creating the database, loading the data, then the semantic model, the ontology, the value index and the verified examples.',
  },
  reloading: {
    title: 'Reloading data',
    body: 'Re-creating the data from the suite and rebuilding the value index. The semantic model and ontology are not touched.',
  },
  restoring: {
    title: 'Restoring factory settings',
    body: 'Putting back the semantic model and verified examples, reloading the data, rebuilding the ontology and the value index.',
  },
  uninstalling: {
    title: 'Uninstalling',
    body: 'Deleting the ontology, the semantic model, the connection and the database of the suite. Benchmark results stay.',
  },
};

/** Installing, reloading or restoring: an indeterminate bar (the API reports no steps). */
export function SuiteOperationProgress({ state }: { state: BenchmarkSuiteState }) {
  const p = PROGRESS[state];
  if (!p) return null;
  return (
    <Alert severity="info" role="status" sx={{ '& .MuiAlert-message': { width: '100%', minWidth: 0 } }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {p.title}…
      </Typography>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {p.body} This takes a few minutes; the page updates every 5 seconds.
      </Typography>
      <LinearProgress aria-label={p.title} sx={{ mt: 1, borderRadius: 1 }} />
    </Alert>
  );
}

export interface SuiteFailurePanelProps {
  suite: BenchmarkSuiteDetail;
  canRetry: boolean;
  starting: boolean;
  onRetry: () => void;
}

/** The last operation failed: its message, the admin SQL when a privilege is missing, and Retry. */
export function SuiteFailurePanel({ suite, canRetry, starting, onRetry }: SuiteFailurePanelProps) {
  const install = suite.install;
  const message = install?.errorMessage || 'The last operation on this suite failed.';
  return (
    <Box component="section" aria-label="Suite operation failed">
      <ErrorBanner error={message} />
      {install?.adminSql && (
        <Box sx={{ mb: 2 }}>
          <Typography variant="body2" sx={{ mb: 1 }}>
            The Knecta database login lacks a PostgreSQL privilege. Ask a PostgreSQL administrator to run this SQL, then press Retry.
          </Typography>
          <CodeBlock code={install.adminSql} label="SQL for a PostgreSQL administrator" />
        </Box>
      )}
      {canRetry && (
        <Button variant="contained" startIcon={<ReplayIcon />} onClick={onRetry} disabled={starting} sx={BUTTON_SX}>
          {starting ? 'Starting…' : 'Retry'}
        </Button>
      )}
    </Box>
  );
}
