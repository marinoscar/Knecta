/**
 * Regenerated versions of accepted or edited elements (SMQ.16).
 *
 * - `ProposalChip`: "New version available" on a list row or panel.
 * - `ProposalNotice`: the chip, a sentence and "Compare" in a review panel.
 * - `ProposalCompareDialog`: `GET /elements/:elementId` gives the current
 *   fragment and the regenerated one; they are shown side by side from `md`
 *   (one after the other on a phone) with changed lines marked by a sign and
 *   a tint, never colour alone. "Apply new version" and "Keep current" send
 *   `POST .../proposal` with `If-Match`; 409 `MODEL_VERSION_STALE` offers
 *   Reload, 409 `NO_PROPOSAL` says it is gone, 422 lists the problems.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Typography,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import { visuallyHidden } from '@mui/utils';
import {
  AutoAwesomeOutlined as NewVersionIcon,
  CompareArrows as CompareIcon,
} from '@mui/icons-material';
import { ApiError } from '../../../services/api';
import {
  isStaleVersion,
  STALE_VERSION_MESSAGE,
  writeErrorMessage,
  type ModelElement,
} from '../../../services/semanticModelElements';
import {
  getElementDetail,
  resolveProposal,
  type ElementDetail,
  type ProposalAction,
} from '../../../services/semanticModelRegeneration';
import { ErrorBanner, ListSkeleton, useBreakpoint } from '../../../ui';
import { problemsOf } from '../review/ossieProblems';
import { diffCounts, diffLines, fragmentYaml, sideBySide, type DiffLine } from './fragmentDiff';

/** "New version available": a regeneration produced a different version of this element. */
export function ProposalChip({ size = 'small' }: { size?: 'small' | 'medium' }) {
  return (
    <Chip
      size={size}
      color="info"
      variant="outlined"
      icon={<NewVersionIcon aria-hidden />}
      label="New version available"
      data-proposal="regeneration"
    />
  );
}

const KIND_WORD: Record<string, string> = {
  dataset: 'dataset',
  field: 'field',
  relationship: 'relationship',
  metric: 'metric',
};

export interface ProposalNoticeProps {
  modelId: string;
  element: ModelElement;
  modelVersion: number;
  canWrite: boolean;
  /** After apply or dismiss: the message to show. */
  onResolved: (message: string) => void;
  /** Load the latest model (after a stale-version answer). */
  onReload: () => void;
}

/** The notice a review panel shows while a regenerated version waits. Nothing without one. */
export function ProposalNotice({
  modelId,
  element,
  modelVersion,
  canWrite,
  onResolved,
  onReload,
}: ProposalNoticeProps) {
  const [open, setOpen] = useState(false);
  if (!element.regeneratedProposal) return null;
  return (
    <>
      <Alert
        severity="info"
        icon={<NewVersionIcon aria-hidden />}
        action={
          <Button
            color="inherit"
            startIcon={<CompareIcon aria-hidden />}
            onClick={() => setOpen(true)}
            sx={{ minHeight: 44 }}
          >
            Compare
          </Button>
        }
        sx={{ alignItems: 'center' }}
      >
        <AlertTitle sx={{ mb: 0 }}>New version available</AlertTitle>A regeneration produced a
        different version of this {KIND_WORD[element.kind] ?? 'element'}. Yours is kept until you
        choose.
      </Alert>
      {open && (
        <ProposalCompareDialog
          modelId={modelId}
          elementId={element.id}
          title={element.key}
          modelVersion={modelVersion}
          canWrite={canWrite}
          onClose={() => setOpen(false)}
          onResolved={(m) => {
            setOpen(false);
            onResolved(m);
          }}
          onReload={() => {
            setOpen(false);
            onReload();
          }}
        />
      )}
    </>
  );
}

function DiffPane({
  label,
  lines,
  side,
}: {
  label: string;
  lines: DiffLine[];
  side: 'current' | 'regenerated';
}) {
  const changed: DiffLine['kind'] = side === 'current' ? 'removed' : 'added';
  const sign = side === 'current' ? '−' : '+';
  const tint = side === 'current' ? 'error' : 'success';
  return (
    <Paper
      variant="outlined"
      component="figure"
      sx={{ m: 0, minWidth: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}
    >
      <Typography
        component="figcaption"
        variant="subtitle2"
        sx={{ px: 1.5, py: 1, borderBottom: 1, borderColor: 'divider' }}
      >
        {label}
      </Typography>
      <Box
        component="pre"
        aria-label={label}
        sx={{
          m: 0,
          p: 1,
          fontFamily: 'monospace',
          fontSize: '0.8125rem',
          lineHeight: 1.6,
          overflowX: 'auto',
          maxHeight: { xs: 'none', md: '55vh' },
        }}
      >
        {lines.length === 0 ? (
          <Box component="span" sx={{ color: 'text.secondary' }}>
            (empty)
          </Box>
        ) : (
          lines.map((l, i) => {
            const isChanged = l.kind === changed;
            return (
              <Box
                key={i}
                component="span"
                data-diff={isChanged ? changed : 'same'}
                sx={{
                  display: 'block',
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                  px: 0.5,
                  borderRadius: 0.5,
                  bgcolor: isChanged
                    ? (t) => alpha(t.palette[tint].main, t.palette.mode === 'dark' ? 0.22 : 0.12)
                    : undefined,
                }}
              >
                <Box
                  component="span"
                  aria-hidden
                  sx={{
                    display: 'inline-block',
                    width: '1.5ch',
                    color: isChanged ? `${tint}.main` : 'text.disabled',
                    fontWeight: 700,
                  }}
                >
                  {isChanged ? sign : ' '}
                </Box>
                {isChanged && (
                  <Box component="span" sx={visuallyHidden}>
                    {side === 'current' ? 'Changed: ' : 'New: '}
                  </Box>
                )}
                {l.text}
              </Box>
            );
          })
        )}
      </Box>
    </Paper>
  );
}

export interface ProposalCompareDialogProps {
  modelId: string;
  elementId: string;
  /** The element key, for the title. */
  title: string;
  modelVersion: number;
  canWrite: boolean;
  onClose: () => void;
  onResolved: (message: string) => void;
  onReload: () => void;
}

export function ProposalCompareDialog({
  modelId,
  elementId,
  title,
  modelVersion,
  canWrite,
  onClose,
  onResolved,
  onReload,
}: ProposalCompareDialogProps) {
  const { isPhone } = useBreakpoint();
  const [detail, setDetail] = useState<ElementDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<ProposalAction | null>(null);
  const [writeError, setWriteError] = useState<{
    message: string;
    stale?: boolean;
    problems?: string[];
  } | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setDetail(await getElementDetail(modelId, elementId));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'The element could not be loaded');
    }
  }, [modelId, elementId]);

  useEffect(() => {
    void load();
  }, [load]);

  const lines = useMemo(
    () =>
      detail?.regeneratedProposal
        ? diffLines(
            fragmentYaml(detail.fragment),
            fragmentYaml(detail.regeneratedProposal.fragment)
          )
        : [],
    [detail]
  );
  const sides = useMemo(() => sideBySide(lines), [lines]);
  const counts = diffCounts(lines);

  const act = async (action: ProposalAction) => {
    setBusy(action);
    setWriteError(null);
    try {
      // The version the compare view was read at: the person saw the element as it is in it
      await resolveProposal(modelId, elementId, action, detail?.modelVersion ?? modelVersion);
      onResolved(
        action === 'apply' ? `${title}: new version applied` : `${title}: kept your version`
      );
    } catch (err) {
      if (isStaleVersion(err)) setWriteError({ message: STALE_VERSION_MESSAGE, stale: true });
      else if (err instanceof ApiError && err.code === 'NO_PROPOSAL')
        setWriteError({
          message:
            'This new version is no longer waiting: someone applied or dismissed it. Reload to see the element now.',
          stale: true,
        });
      else if (err instanceof ApiError && err.status === 422) {
        setWriteError({
          message: 'The new version would make the model invalid, so it was not applied.',
          problems: problemsOf(err),
        });
      } else if (err instanceof ApiError && err.code === 'ELEMENT_CONFLICT')
        setWriteError({
          message: `${err.message}. The element can no longer be replaced; edit it by hand instead.`,
        });
      else if (err instanceof ApiError && err.code === 'RELATIONSHIP_NOT_PROVEN')
        // Applying accepts the element, and its join is the one whose proof failed
        setWriteError({
          message:
            'The new version has the same join as yours, and the data does not support it, so it cannot be applied. Keep the current version, change its columns and check it again.',
        });
      else setWriteError({ message: writeErrorMessage(err) });
      setBusy(null);
    }
  };

  const proposal = detail?.regeneratedProposal ?? null;
  return (
    <Dialog
      open
      onClose={busy ? undefined : onClose}
      fullWidth
      maxWidth="lg"
      fullScreen={isPhone}
      aria-labelledby="proposal-compare-title"
    >
      <DialogTitle id="proposal-compare-title" sx={{ overflowWrap: 'anywhere' }}>
        Compare versions of{' '}
        <Box component="span" sx={{ fontFamily: 'monospace' }}>
          {title}
        </Box>
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {loadError ? (
          <ErrorBanner error={loadError} onRetry={() => void load()} />
        ) : !detail ? (
          <ListSkeleton rows={4} />
        ) : !proposal ? (
          <Alert severity="info">No new version is waiting for this element any more.</Alert>
        ) : (
          <>
            <Typography variant="body2" color="text.secondary">
              {`Your version is in the model. The new version comes from a regeneration run. ${counts.removed + counts.added === 0 ? 'The two are the same.' : `${counts.removed.toLocaleString('en-US')} ${counts.removed === 1 ? 'line differs' : 'lines differ'} in yours, ${counts.added.toLocaleString('en-US')} in the new one.`}`}
              {detail.kind === 'dataset'
                ? ' Applying a dataset changes its own properties only; its fields and metrics stay as they are.'
                : ''}
            </Typography>
            <Box
              sx={{
                display: 'grid',
                gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
                gap: 2,
                alignItems: 'start',
              }}
            >
              <DiffPane label="Current (in the model)" lines={sides.current} side="current" />
              <DiffPane label="New version" lines={sides.regenerated} side="regenerated" />
            </Box>
          </>
        )}
        {writeError && (
          <Alert
            severity="error"
            role="alert"
            action={
              writeError.stale ? (
                <Button color="inherit" onClick={onReload} sx={{ minHeight: 44 }}>
                  Reload
                </Button>
              ) : undefined
            }
          >
            {writeError.message}
            {writeError.problems && writeError.problems.length > 0 && (
              <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2 }}>
                {writeError.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </Box>
            )}
          </Alert>
        )}
        {!canWrite && proposal && (
          <Alert severity="info">
            Applying a new version needs “Can edit” access and a role that may edit semantic models.
          </Alert>
        )}
      </DialogContent>
      <DialogActions
        sx={{
          flexDirection: { xs: 'column-reverse', sm: 'row' },
          gap: 1,
          px: 3,
          pb: 2,
          '& > :not(style) ~ :not(style)': { ml: { xs: 0, sm: 1 } },
        }}
      >
        <Button
          onClick={onClose}
          disabled={busy !== null}
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
        >
          Close
        </Button>
        {canWrite && proposal && (
          <>
            <Button
              variant="outlined"
              onClick={() => void act('dismiss')}
              disabled={busy !== null}
              sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
            >
              {busy === 'dismiss' ? 'Keeping…' : 'Keep current'}
            </Button>
            <Button
              variant="contained"
              onClick={() => void act('apply')}
              disabled={busy !== null}
              sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
            >
              {busy === 'apply' ? 'Applying…' : 'Apply new version'}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
