/**
 * History (OD.11): `?view=history`, optionally `&page=<n>`. Every check-up of
 * the ontology, newest first. A row opens that check-up's diagnosis
 * (`?run=<id>`); the latest one, and one that is still running, open the
 * Diagnosis section itself.
 */
import { Box, Card, CardActionArea, LinearProgress, Link, Pagination, Typography } from '@mui/material';
import { History as HistoryIcon } from '@mui/icons-material';
import { Link as RouterLink, useNavigate, useSearchParams } from 'react-router-dom';
import { useDoctorRuns } from '../../../hooks/useDoctorRuns';
import type { DoctorOverview, DoctorRunSummary, DoctorSeverity } from '../../../services/ontologyDoctor';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, StatusChip, isLive, type Column, RelativeTime, TimeZoneNote, formatRelative, useDisplayTimeZone } from '../../../ui';
import { formatDuration } from './doctorTime';
import { num, plural, runFailureReason, runStarterText } from './findingText';
import { doctorPath } from './treatmentLinks';

const TIER = { quick: 'Quick check-up', full: 'Full examination' } as const;

const COUNT_COLOR: Partial<Record<DoctorSeverity, string>> = { breaking: 'error.main', degraded: 'warning.main' };

/** A count of a completed check-up; one that did not complete has none, which is not zero. */
function Count({ run, severity }: { run: DoctorRunSummary; severity: DoctorSeverity }) {
  if (run.status !== 'completed') {
    return (
      <Box component="span" role="img" aria-label="No result" sx={{ color: 'text.secondary' }}>
        –
      </Box>
    );
  }
  const n = run.counts[severity];
  return (
    <Box component="span" sx={n > 0 ? { color: COUNT_COLOR[severity], fontWeight: 600 } : undefined}>
      {num(n)}
    </Box>
  );
}

/** The verdict, or how a check-up without one ended. */
function Result({ run }: { run: DoctorRunSummary }) {
  return <StatusChip status={run.status === 'completed' ? (run.verdict ?? 'inconclusive') : run.status} />;
}

const whenOf = (run: DoctorRunSummary) => run.finishedAt ?? run.startedAt ?? run.createdAt;
/** Inside a link: the exact time is on the page it opens. */
const when = (run: DoctorRunSummary) => <RelativeTime value={whenOf(run)} interactive={false} />;

function RunCard({ run, to }: { run: DoctorRunSummary; to: string }) {
  const reason = run.status === 'failed' ? runFailureReason(run.errorCode) : null;
  return (
    <Card variant="outlined">
      <CardActionArea component={RouterLink} to={to} sx={{ p: 2, minHeight: 44 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
          <Typography variant="subtitle1" component="span" sx={{ fontWeight: 600 }}>
            {when(run)}
          </Typography>
          <Result run={run} />
        </Box>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
          {TIER[run.tier]} · {runStarterText(run)}
          {run.durationMs !== null && ` · ${formatDuration(run.durationMs)}`}
        </Typography>
        {run.status === 'completed' && (
          <Typography variant="body2" sx={{ mt: 1 }}>
            Breaking <Count run={run} severity="breaking" /> · Degraded <Count run={run} severity="degraded" /> · Unknown <Count run={run} severity="inconclusive" />
          </Typography>
        )}
        {reason && (
          <Typography variant="body2" sx={{ mt: 1 }}>
            Did not finish: {reason}.
          </Typography>
        )}
      </CardActionArea>
    </Card>
  );
}

export interface DoctorHistoryProps {
  ontologyId: string;
  /** null while the Doctor's state is not read. */
  overview: DoctorOverview | null;
}

export function DoctorHistory({ ontologyId, overview }: DoctorHistoryProps) {
  const navigate = useNavigate();
  const timeZone = useDisplayTimeZone();
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const latestId = overview?.latest?.id ?? null;
  const { data, loading, error, retry } = useDoctorRuns(ontologyId, page, `${latestId}/${overview?.live?.runId ?? ''}`);

  const target = (run: DoctorRunSummary) => doctorPath(ontologyId, { run: run.id === latestId || isLive(run.status) ? null : run.id });
  const setPage = (next: number) =>
    setParams((cur) => {
      const p = new URLSearchParams(cur);
      if (next > 1) p.set('page', String(next));
      else p.delete('page');
      return p;
    });

  const columns: Column<DoctorRunSummary>[] = [
    {
      key: 'when',
      header: 'When',
      render: (r) => (
        <Link component={RouterLink} to={target(r)} sx={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
          {when(r)}
        </Link>
      ),
    },
    { key: 'type', header: 'Type', render: (r) => TIER[r.tier] },
    {
      key: 'startedBy',
      header: 'Started by',
      grow: true,
      render: runStarterText,
    },
    { key: 'breaking', header: 'Breaking', align: 'right', render: (r) => <Count run={r} severity="breaking" /> },
    { key: 'degraded', header: 'Degraded', align: 'right', render: (r) => <Count run={r} severity="degraded" /> },
    { key: 'unknown', header: 'Unknown', align: 'right', render: (r) => <Count run={r} severity="inconclusive" /> },
    { key: 'result', header: 'Result', render: (r) => <Result run={r} /> },
    { key: 'duration', header: 'Duration', hideBelow: 'lg', render: (r) => (r.durationMs === null ? '' : formatDuration(r.durationMs)) },
  ];

  const pages = data?.totalPages ?? 0;
  return (
    <Box component="section" aria-labelledby="doctor-history">
      <Box sx={{ mb: 2 }}>
        <TimeZoneNote />
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', columnGap: 2, mb: 1.5 }}>
        <Typography id="doctor-history" variant="h6" component="h2">
          Check-ups
        </Typography>
        {data && data.total > 0 && (
          <Typography variant="body2" color="text.secondary">
            {plural(data.total, 'check-up')}, newest first
          </Typography>
        )}
      </Box>
      <ErrorBanner error={error} onRetry={retry} />
      {!data && loading && <ListSkeleton rows={5} />}
      {data && loading && <LinearProgress aria-label="Loading check-ups" sx={{ mb: 1 }} />}
      {data && data.items.length === 0 && !loading && !error && (
        data.total > 0 ? (
          <EmptyState Icon={HistoryIcon} title="No check-ups on this page" body="There are fewer pages than that." action={{ key: 'first', label: 'Show the newest', onClick: () => setPage(1) }} />
        ) : (
          <EmptyState
            Icon={HistoryIcon}
            title="No check-up yet"
            body="Every check-up of this ontology is listed here, with its result."
            action={{ key: 'diagnosis', label: 'Open the diagnosis', to: doctorPath(ontologyId) }}
          />
        )
      )}
      {data && data.items.length > 0 && (
        <Box sx={{ opacity: loading ? 0.6 : 1 }} aria-busy={loading}>
          <ResponsiveList
            aria-label="Check-ups"
            items={data.items}
            columns={columns}
            getKey={(r) => r.id}
            getLabel={(r) => formatRelative(whenOf(r), undefined, { timeZone })}
            renderCard={(r) => <RunCard run={r} to={target(r)} />}
            onRowClick={(r) => navigate(target(r))}
            footer={
              pages > 1 ? (
                <Box sx={{ display: 'flex', justifyContent: 'center', py: 1.5 }}>
                  <Pagination
                    count={pages}
                    page={data.page}
                    onChange={(_e, p) => setPage(p)}
                    siblingCount={0}
                    aria-label="Pages of check-ups"
                    sx={{ '& .MuiPaginationItem-root': { minWidth: { xs: 44, sm: 32 }, height: { xs: 44, sm: 32 } } }}
                  />
                </Box>
              ) : undefined
            }
          />
          <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
            “Unknown” counts what could not be checked; it is never counted as healthy. The latest check-up leaves out acknowledged findings. An older one is shown as it was recorded.
          </Typography>
        </Box>
      )}
    </Box>
  );
}
