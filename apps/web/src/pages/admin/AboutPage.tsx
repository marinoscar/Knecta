// `/admin/settings/about`: which commit of the source code is deployed here.
// The git commit is the version: there is no product or semantic version.
// The API's facts come from GET /api/admin/about; the web bundle's own from
// its build (config/buildInfo.ts), so that card renders even when the API fails.
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import RefreshIcon from '@mui/icons-material/Refresh';
import { Alert, Box, IconButton, Link, Paper, Stack, Tooltip, Typography } from '@mui/material';
import { Fragment, useState, type ReactNode } from 'react';

import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { ADMIN_SECTIONS } from '../../config/adminSections';
import { buildInfo, commitUrl } from '../../config/buildInfo';
import { useAbout } from '../../hooks/useAbout';
import { CardSkeleton, ErrorBanner, StatusChip, type PageAction } from '../../ui';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { ADMIN_BACK } from './AdminSettingsPage';

export const ABOUT_PATH = '/admin/settings/about';

export const MISMATCH_MESSAGE =
  'The page and the API come from different commits. Reload the page; if it persists, the web or API image was not rebuilt.';

const SHA = /^[0-9a-f]{7,40}$/i;
const MONO = { fontFamily: 'monospace', overflowWrap: 'anywhere' } as const;

/** A sha, or null when missing or malformed. */
function sha(value: string | null | undefined): string | null {
  return value && SHA.test(value) ? value.toLowerCase() : null;
}

/** Whether two commits are the same; a short sha matches the full one it starts. */
export function sameCommit(a: string, b: string): boolean {
  return a.length <= b.length ? b.startsWith(a) : a.startsWith(b);
}

function formatAbsolute(iso: string): string | null {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(time);
}

/** "12 Dec 2026, 10:04 (3h ago)", or null for a missing or malformed time. */
function formatWhen(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const absolute = formatAbsolute(iso);
  return absolute ? `${absolute} (${formatRelativeTime(iso)})` : null;
}

/** 93784 → "1d 2h 3m"; under a minute, seconds. */
export function formatUptime(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return null;
  const s = Math.floor(seconds);
  if (s < 60) return `${s}s`;
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  return [days ? `${days}d` : '', hours ? `${hours}h` : '', minutes ? `${minutes}m` : ''].filter(Boolean).join(' ') || '0m';
}

/** A missing value. */
function NotRecorded() {
  return (
    <Typography component="span" variant="body2" color="text.disabled">
      Not recorded
    </Typography>
  );
}

/** A commit: the short sha linked to the repository, and a button that copies the full sha. */
function Commit({ commit, short }: { commit: string | null; short?: string | null }) {
  const [copied, setCopied] = useState(false);
  if (!commit) return <NotRecorded />;
  const label = short && commit.startsWith(short) ? short : commit.slice(0, 7);
  const href = commitUrl(commit);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(commit);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', minWidth: 0, flexWrap: 'wrap' }}>
      {href ? (
        <Link href={href} target="_blank" rel="noopener noreferrer" variant="body2" sx={MONO} title={commit}>
          {label}
        </Link>
      ) : (
        <Typography component="span" variant="body2" sx={MONO}>
          {label}
        </Typography>
      )}
      <Tooltip title={copied ? 'Copied' : 'Copy full commit sha'}>
        <IconButton size="small" aria-label="Copy full commit sha" onClick={copy} sx={{ width: { xs: 44, sm: 32 }, height: { xs: 44, sm: 32 } }}>
          <ContentCopyIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Stack>
  );
}

interface Fact {
  label: string;
  /** The value; null or an empty string renders "Not recorded". */
  value: ReactNode;
  mono?: boolean;
}

/** One outlined card: a heading and a definition list, two columns from `sm` up, stacked on a phone. */
function FactsCard({ title, facts }: { title: string; facts: Fact[] }) {
  return (
    <Paper variant="outlined" component="section" aria-label={title} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1.5 }}>
        {title}
      </Typography>
      <Box
        component="dl"
        sx={{
          m: 0,
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(8rem, max-content) minmax(0, 1fr)' },
          columnGap: 3,
          rowGap: { xs: 0.25, sm: 1.25 },
          alignItems: 'baseline',
        }}
      >
        {facts.map((f) => {
          const empty = f.value === null || f.value === undefined || f.value === '';
          return (
            <Fragment key={f.label}>
              <Typography component="dt" variant="body2" color="text.secondary" sx={{ mt: { xs: 1, sm: 0 } }}>
                {f.label}
              </Typography>
              <Box component="dd" sx={{ m: 0, minWidth: 0 }}>
                {empty ? (
                  <NotRecorded />
                ) : typeof f.value === 'string' || typeof f.value === 'number' ? (
                  <Typography component="span" variant="body2" sx={f.mono ? MONO : { overflowWrap: 'anywhere' }}>
                    {f.value}
                  </Typography>
                ) : (
                  f.value
                )}
              </Box>
            </Fragment>
          );
        })}
      </Box>
    </Paper>
  );
}

export default function AboutPage() {
  const { about, isLoading, error, refresh } = useAbout();
  const api = about?.api ?? null;
  const database = about?.database ?? null;

  const apiCommit = sha(api?.commit);
  const webCommit = buildInfo.commit;
  const compared = apiCommit && webCommit ? sameCommit(apiCommit, webCommit) : null;

  const actions: PageAction[] = [{ key: 'refresh', label: 'Refresh', Icon: RefreshIcon, onClick: () => void refresh(), disabled: isLoading }];
  const firstLoad = isLoading && !about;

  const dbStatus =
    database?.status === 'up' ? (
      <StatusChip status="ready" label="Up" />
    ) : database?.status === 'down' ? (
      <StatusChip status="error" label="Down" />
    ) : null;

  return (
    <SettingsPage
      card={settingsCard(ADMIN_SECTIONS, ABOUT_PATH)}
      back={ADMIN_BACK}
      width="default"
      actions={actions}
      meta={compared === true ? <Box sx={{ mt: 1 }}><StatusChip status="succeeded" label="Web and API match" /></Box> : undefined}
    >
      <ErrorBanner error={error} onRetry={() => void refresh()} />
      {compared === false && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {MISMATCH_MESSAGE}
        </Alert>
      )}
      <Stack spacing={2}>
        {firstLoad ? (
          <CardSkeleton rows={1} />
        ) : (
          about && (
            <FactsCard
              title="This deployment"
              facts={[
                { label: 'Commit', value: <Commit commit={apiCommit} short={api?.commitShort} /> },
                { label: 'Branch', value: api?.ref ?? null, mono: true },
                { label: 'Built', value: formatWhen(api?.builtAt) },
              ]}
            />
          )
        )}
        <FactsCard
          title="This page (web bundle)"
          facts={[
            { label: 'Commit', value: <Commit commit={webCommit} short={buildInfo.commitShort} /> },
            { label: 'Branch', value: buildInfo.ref, mono: true },
            { label: 'Built', value: formatWhen(buildInfo.builtAt) },
          ]}
        />
        {firstLoad ? (
          <CardSkeleton rows={2} />
        ) : (
          about && (
            <>
              <FactsCard
                title="API process"
                facts={[
                  { label: 'Started', value: formatWhen(api?.startedAt) },
                  { label: 'Uptime', value: formatUptime(api?.uptimeSeconds) },
                  { label: 'Node.js', value: api?.nodeVersion ?? null, mono: true },
                  { label: 'Environment', value: api?.environment ?? null },
                ]}
              />
              <FactsCard
                title="Database"
                facts={[
                  { label: 'Status', value: dbStatus },
                  { label: 'Latest migration', value: database?.latestMigration ?? null, mono: true },
                  {
                    label: 'Applied migrations',
                    value: typeof database?.appliedMigrations === 'number' ? String(database.appliedMigrations) : null,
                  },
                ]}
              />
            </>
          )
        )}
      </Stack>
    </SettingsPage>
  );
}
