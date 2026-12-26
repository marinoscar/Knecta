// Public packs on the Benchmarks page (BM.21, #258; docs/specs/BENCHMARKS.md §4.6).
// Each downloadable pack is listed as an available suite. Nothing is
// downloaded until an administrator opens "Download and install", reads the
// source, the licence and the size, and confirms. A pack that installs or
// uninstalls, or failed to, takes the whole row and shows its steps (#829).
import CloudDownloadOutlinedIcon from '@mui/icons-material/CloudDownloadOutlined';
import ReplayIcon from '@mui/icons-material/Replay';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Link,
  Paper,
  Radio,
  RadioGroup,
  Stack,
  Typography,
} from '@mui/material';
import { useId, useState } from 'react';

import type { PublicPack, PublicPackState } from '../../types/benchmark-public-packs';
import { StatusChip, useBreakpoint } from '../../ui';
import { formatDownloadSize } from './format';
import { BenchmarkJobCard } from './jobs/BenchmarkJobCard';
import { jobOfState } from './jobs/benchmarkJobText';
import { CodeBlock } from './suite/CodeBlock';

function stateChip(state: PublicPackState): { status: string; label: string } {
  switch (state) {
    case 'installing':
      return { status: 'running', label: 'Installing' };
    case 'uninstalling':
      return { status: 'running', label: 'Uninstalling' };
    case 'ready':
      return { status: 'ready', label: 'Installed' };
    case 'failed':
      return { status: 'failed', label: 'Install failed' };
    default:
      return { status: 'draft', label: 'Not downloaded' };
  }
}

function hosts(pack: PublicPack): string {
  return [...new Set(pack.artifacts.map((a) => a.host))].join(', ');
}

export interface PublicPacksSectionProps {
  packs: readonly PublicPack[];
  /** `benchmarks:run`: what an uninstall needs. */
  canRun: boolean;
  /** The viewer may install (`benchmarks:run` and `ontologies:write`). */
  canInstall: boolean;
  /** The key of a pack whose request is in flight. */
  installing: string | null;
  onInstall: (key: string, sampleSize: number | null) => void;
  onRetryUninstall: (key: string) => void;
}

export function PublicPacksSection({ packs, canRun, canInstall, installing, onInstall, onRetryUninstall }: PublicPacksSectionProps) {
  const [confirming, setConfirming] = useState<PublicPack | null>(null);
  return (
    <>
      <Box
        component="ul"
        aria-label="Public packs"
        sx={{ m: 0, p: 0, display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' } }}
      >
        {packs.map((pack) => {
          const job = jobOfState(pack.progress, pack.state);
          const uninstallFailed = pack.state === 'failed' && job?.kind === 'pack_uninstall';
          const chip = uninstallFailed ? { status: 'failed', label: 'Uninstall failed' } : stateChip(pack.state);
          const installable = pack.state === 'not_installed' || (pack.state === 'failed' && !uninstallFailed);
          // A blocker (a supplied file not yet in the pack folder, a checksum not pinned) stops the install: §4.6.
          const blocked = pack.blockers.length > 0;
          const action = pack.state === 'failed' ? 'Retry download and install' : 'Download and install';
          const blockersId = `pack-${pack.key}-blockers`;
          return (
            <Paper key={pack.key} variant="outlined" component="li" aria-label={pack.title} sx={{ p: 2, minWidth: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1, ...(job && { gridColumn: '1 / -1' }) }}>
              <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                {pack.title}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Public pack · {pack.source.publisher} · {pack.source.licence.name} · {formatDownloadSize(pack.downloadBytes)}
              </Typography>
              <Box>
                <StatusChip status={chip.status} label={chip.label} />
              </Box>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {pack.installed
                  ? `${pack.installed.questions} questions installed (${pack.installed.excluded} excluded). `
                  : `${pack.expected.usableQuestions} usable questions on ${pack.expected.tables} tables. `}
                {pack.description}
              </Typography>
              {job && (
                <BenchmarkJobCard
                  progress={job}
                  subject={pack.title}
                  message={pack.install?.errorMessage}
                  // An install is tried again below, where the licence is shown first
                  onRetry={uninstallFailed && canRun && job.canRetry ? () => onRetryUninstall(pack.key) : undefined}
                  retrying={installing !== null}
                />
              )}
              {!job && pack.state === 'failed' && pack.install?.errorMessage && (
                <Typography variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>
                  {pack.install.errorMessage}
                </Typography>
              )}
              {pack.state === 'failed' && pack.install?.adminSql && (
                <CodeBlock code={pack.install.adminSql} label="SQL for a PostgreSQL administrator" />
              )}
              {installable && blocked && (
                <Box id={blockersId}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    Cannot be installed yet:
                  </Typography>
                  <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                    {pack.blockers.map((b) => (
                      <Typography key={b} component="li" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                        {b}
                      </Typography>
                    ))}
                  </Box>
                </Box>
              )}
              {canInstall && installable && (
                <Stack direction="row" sx={{ mt: 'auto', pt: 1 }}>
                  <Button
                    variant="outlined"
                    startIcon={pack.state === 'failed' ? <ReplayIcon /> : <CloudDownloadOutlinedIcon />}
                    onClick={() => setConfirming(pack)}
                    disabled={installing !== null || blocked}
                    // The name starts with the visible words (WCAG 2.5.3); the pack's title follows.
                    aria-label={`${action} ${pack.title}`}
                    aria-describedby={blocked ? blockersId : undefined}
                    sx={{ minHeight: { xs: 44, sm: 'auto' } }}
                  >
                    {action}
                  </Button>
                </Stack>
              )}
            </Paper>
          );
        })}
      </Box>
      {confirming && (
        <DownloadDialog
          pack={confirming}
          onCancel={() => setConfirming(null)}
          onConfirm={(sampleSize) => {
            setConfirming(null);
            onInstall(confirming.key, sampleSize);
          }}
        />
      )}
    </>
  );
}

interface DownloadDialogProps {
  pack: PublicPack;
  onCancel: () => void;
  onConfirm: (sampleSize: number | null) => void;
}

/** Source, licence and size, then an explicit "Download and install". */
export function DownloadDialog({ pack, onCancel, onConfirm }: DownloadDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const [scope, setScope] = useState<'sample' | 'all'>(pack.sampling ? 'sample' : 'all');
  const blocked = pack.blockers.length > 0;
  const { licence } = pack.source;
  return (
    <Dialog open onClose={onCancel} aria-labelledby={titleId} fullWidth maxWidth="sm">
      <DialogTitle id={titleId}>Download {pack.title}?</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5}>
          <Typography variant="body2">
            Knecta does not ship this pack. It is downloaded from the publisher, checked against a pinned SHA-256 checksum and loaded into
            its own database, <strong>{pack.databaseName}</strong>.
          </Typography>
          <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'auto 1fr' }, columnGap: 2, rowGap: 0.5 }}>
            <Typography component="dt" variant="body2" color="text.secondary">Source</Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0, overflowWrap: 'anywhere' }}>
              {pack.source.publisher} (
              <Link href={pack.source.homepage} target="_blank" rel="noopener noreferrer">
                {pack.source.homepage}
              </Link>
              ), from {hosts(pack)}
            </Typography>
            <Typography component="dt" variant="body2" color="text.secondary">Licence</Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0, overflowWrap: 'anywhere' }}>
              <Link href={licence.url} target="_blank" rel="noopener noreferrer">
                {licence.name}
              </Link>
              . {licence.note}
            </Typography>
            <Typography component="dt" variant="body2" color="text.secondary">Download size</Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0 }}>
              {formatDownloadSize(pack.downloadBytes)} in {pack.artifacts.length} {pack.artifacts.length === 1 ? 'file' : 'files'}
            </Typography>
            <Typography component="dt" variant="body2" color="text.secondary">Grading</Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0 }}>
              {pack.gradingRule.title}
            </Typography>
            <Typography component="dt" variant="body2" color="text.secondary">Checked on</Typography>
            <Typography component="dd" variant="body2" sx={{ m: 0 }}>
              {pack.source.verifiedOn}
            </Typography>
          </Box>
          {pack.sampling && (
            <RadioGroup value={scope} onChange={(e) => setScope(e.target.value as 'sample' | 'all')} aria-label="Questions to install">
              <FormControlLabel value="sample" control={<Radio />} label={`A sample of ${pack.sampling.defaultSize} questions, stratified by ${pack.sampling.strata}`} />
              <FormControlLabel value="all" control={<Radio />} label={`All ${pack.expected.usableQuestions} questions`} />
            </RadioGroup>
          )}
          {blocked && (
            <Box role="alert">
              <Typography variant="body2" color="error" sx={{ fontWeight: 600 }}>
                The install cannot start yet:
              </Typography>
              {pack.blockers.map((b) => (
                <Typography key={b} variant="body2" color="error" sx={{ overflowWrap: 'anywhere' }}>
                  {b}
                </Typography>
              ))}
            </Box>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={isPhone ? { flexDirection: 'column-reverse', alignItems: 'stretch', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } } : undefined}>
        <Button onClick={onCancel} fullWidth={isPhone}>
          Cancel
        </Button>
        <Button
          variant="contained"
          startIcon={<CloudDownloadOutlinedIcon />}
          disabled={blocked}
          fullWidth={isPhone}
          onClick={() => onConfirm(pack.sampling && scope === 'sample' ? pack.sampling.defaultSize : null)}
        >
          Download and install
        </Button>
      </DialogActions>
    </Dialog>
  );
}
