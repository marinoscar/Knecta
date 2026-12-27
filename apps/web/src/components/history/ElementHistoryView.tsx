/**
 * One element through time (#1174; docs/specs/CHANGE-HISTORY.md, "The history
 * of one element"): its versions, newest first, beside a comparison of one of
 * them with the element as it is now. Below `md` the comparison opens as a
 * sheet. For either layer. Restoring comes in through `renderEntryAction`
 * (`useRestore`).
 */
import CloseIcon from '@mui/icons-material/Close';
import { Alert, Box, Button, Chip, Dialog, DialogContent, DialogTitle, IconButton, Link, Paper, Typography } from '@mui/material';
import { Fragment, useCallback, useId, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { getElementTimeline, type HistorySubject, type HistoryTimeline, type HistoryTimelineEntry } from '../../services/changeHistory';
import { CardSkeleton, PageHeader, RelativeTime, TimeZoneNote, useBreakpoint } from '../../ui';
import { Pager } from '../answers/Pager';
import { DiffView } from './DiffView';
import { fieldDiffs } from './elementFields';
import { capitalised, displayNameOf, entrySentence } from './elementText';
import { HistoryProblem } from './HistoryProblem';
import type { HistoryPaths } from './historyPaths';
import { canRestoreEntry } from './restoreText';
import { useHistoryRead } from './useHistoryRead';
import { SUBJECT_NOUN, actorName, kindNoun, num } from './versionSentence';

export interface ElementHistoryPlace {
  page: number;
  /** The version compared with the current one; null: the one before it. */
  version: number | null;
}

export interface ElementHistoryViewProps {
  subject: HistorySubject;
  subjectName?: string;
  lineageId: string;
  paths: HistoryPaths;
  place: ElementHistoryPlace;
  onPlace: (place: Partial<ElementHistoryPlace>) => void;
  /** More actions of one version of the element. */
  renderEntryAction?: (entry: HistoryTimelineEntry, timeline: HistoryTimeline) => ReactNode;
  /** Entries can be restored here: the comparison then says what a restore does with its lines. */
  canRestore?: boolean;
  /** Another one reads the element again. */
  reloadKey?: number;
}

interface Read {
  timeline: HistoryTimeline;
  /** The newest entry, whatever the page: how the element is now. */
  newest: HistoryTimelineEntry | undefined;
}

/** Versions named in the note; the rest are counted. */
const NAMED_OMITTED = 5;

/** Versions with too many changed elements to list do not say what they did to this one. */
function OmittedNote({ timeline, paths }: { timeline: HistoryTimeline; paths: HistoryPaths }) {
  const { omittedVersions } = timeline;
  if (omittedVersions.length === 0) return null;
  const named = omittedVersions.slice(0, NAMED_OMITTED);
  const more = omittedVersions.length - named.length;
  return (
    <Alert severity="info" sx={{ mb: 2 }}>
      {omittedVersions.length === 1 ? 'One version' : 'Some versions'} changed too many elements to list them one by one, so a change to this one can be missing here:{' '}
      {named.map((v, i) => (
        <Fragment key={v}>
          {i > 0 && ', '}
          <Link component={RouterLink} to={paths.version(v)}>
            version {v}
          </Link>
        </Fragment>
      ))}
      {more > 0 && ` and ${num(more)} more`}.
    </Alert>
  );
}

export function ElementHistoryView({ subject, subjectName, lineageId, paths, place, onPlace, renderEntryAction, canRestore = false, reloadKey }: ElementHistoryViewProps) {
  const { layer, id } = subject;
  const { page, version } = place;
  const { isDesktop, isPhone } = useBreakpoint();
  const timelineId = useId();
  const comparisonId = useId();

  const read = useCallback(async (): Promise<Read> => {
    const [timeline, first] = await Promise.all([
      getElementTimeline({ layer, id }, lineageId, { page }),
      page > 1 ? getElementTimeline({ layer, id }, lineageId, { pageSize: 1 }) : null,
    ]);
    return { timeline, newest: (first ?? timeline).items[0] };
  }, [layer, id, lineageId, page]);
  const { data, loading, error, reload } = useHistoryRead(`${layer} ${id} ${lineageId}`, read, reloadKey);

  const back = { to: paths.list, label: 'History' };
  if (!data) {
    return (
      <>
        <PageHeader title="Element history" back={back} subtitle={subjectName} />
        {error !== null && <HistoryProblem error={error} listPath={paths.list} onRetry={reload} />}
        {loading && <CardSkeleton rows={6} />}
      </>
    );
  }

  const { timeline, newest } = data;
  const { items, total, kind, exists } = timeline;
  const noun = kindNoun(kind);
  const nameSx = { fontFamily: layer === 'model' ? 'monospace' : undefined, overflowWrap: 'anywhere' } as const;
  // A version after the newest entry that lists nothing: how the element is now is not in the timeline
  const nowKnown = newest !== undefined && !timeline.omittedVersions.some((v) => v > newest.version);
  const isNow = (e: HistoryTimelineEntry) => nowKnown && e.version === newest.version;
  const comparable = items.filter((e) => nowKnown && !isNow(e));
  const chosen = comparable.find((e) => e.version === version) ?? (isDesktop ? comparable[0] : undefined);
  const displayName = displayNameOf(kind, newest?.after ?? items.find((e) => e.after)?.after ?? null);
  const current = nowKnown && exists ? newest.after : null;

  const someLines = chosen !== undefined && fieldDiffs(kind, current, chosen.after).some((d) => d.form === 'text' || d.form === 'list');
  const restorable = canRestore && chosen !== undefined && canRestoreEntry(chosen, timeline);
  const comparison = chosen && (
    <>
      {(current || chosen.after) && (
        <DiffView key={chosen.version} kind={kind} before={current} after={chosen.after} beforeTitle="now" afterTitle={`in version ${chosen.version}`} layout="single" />
      )}
      <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
        {current && chosen.after
          ? someLines &&
            (restorable
              ? `Red lines, marked −, are how it is now: a restore takes them away. Green lines, marked +, are how it was in version ${chosen.version}: a restore brings them back.`
              : `Red lines, marked −, are how it is now. Green lines, marked +, are how it was in version ${chosen.version}.`)
          : current
            ? `The ${noun} was not there in version ${chosen.version}. The lines marked − are how it is now.`
            : chosen.after
              ? `The ${noun} is not there now. The lines marked + are how it was in version ${chosen.version}${restorable ? ': a restore brings them back' : ''}.`
              : `The ${noun} was not there in version ${chosen.version}, and is not there now.`}
      </Typography>
    </>
  );
  const comparisonTitle = chosen && `Version ${chosen.version} compared with current`;

  return (
    <>
      <PageHeader title={<Box component="span" sx={nameSx}>{timeline.key}</Box>} back={back} subtitle={[subjectName, `${capitalised(noun)} history`].filter(Boolean).join(' · ')}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          {displayName && displayName !== timeline.key && <Typography variant="body2">{displayName}</Typography>}
          {!exists && <Chip size="small" variant="outlined" color="error" label="Deleted" />}
        </Box>
      </PageHeader>
      {error !== null && <HistoryProblem error={error} listPath={paths.list} onRetry={reload} />}
      <OmittedNote timeline={timeline} paths={paths} />

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 5fr) minmax(0, 7fr)' }, gap: 2, alignItems: 'start' }}>
        <Paper variant="outlined" component="section" aria-labelledby={timelineId} aria-busy={loading} sx={{ p: { xs: 2, sm: 2.5 }, opacity: loading ? 0.6 : 1 }}>
          <Typography id={timelineId} variant="h6" component="h2">
            Versions
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {`${num(total)} ${total === 1 ? 'version' : 'versions'} of this ${noun} in the history`}
          </Typography>
          <TimeZoneNote />
          <Box component="ol" aria-labelledby={timelineId} sx={{ listStyle: 'none', m: 0, mt: 2, p: 0 }}>
            {items.map((entry, i) => {
              const picked = entry === chosen;
              return (
                <Box
                  component="li"
                  key={entry.version}
                  sx={{
                    position: 'relative',
                    pl: 3,
                    pb: i === items.length - 1 ? 0 : 2.5,
                    '&::before': { content: '""', position: 'absolute', left: 0, top: 6, width: 12, height: 12, borderRadius: '50%', border: 2, borderColor: isNow(entry) || picked ? 'primary.main' : 'divider', bgcolor: picked ? 'primary.main' : 'background.paper', zIndex: 1 },
                    ...(i === items.length - 1 ? {} : { '&::after': { content: '""', position: 'absolute', left: 5, top: 18, bottom: -6, width: 2, bgcolor: 'divider' } }),
                  }}
                >
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                    <Typography component="h3" variant="subtitle2">
                      Version {entry.version}
                    </Typography>
                    {isNow(entry) && exists && <Chip size="small" variant="outlined" color="primary" label="Current" />}
                  </Box>
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {entrySentence(entry)}
                  </Typography>
                  <Typography variant="body2" color="text.secondary" component="div">
                    {actorName(entry)} · <RelativeTime value={entry.createdAt} />
                  </Typography>
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, ml: -1, '& .MuiButton-root': { minHeight: 44 } }}>
                    {nowKnown && !isNow(entry) && (
                      <Button size="small" onClick={() => onPlace({ version: entry.version })} aria-pressed={isDesktop ? picked : undefined} aria-label={`Compare version ${entry.version} with current`}>
                        Compare with current
                      </Button>
                    )}
                    <Button size="small" component={RouterLink} to={paths.version(entry.version, entry.change === 'unchanged' ? undefined : lineageId)} aria-label={`View version ${entry.version}`}>
                      View version
                    </Button>
                    {renderEntryAction?.(entry, timeline)}
                  </Box>
                </Box>
              );
            })}
          </Box>
          {timeline.totalPages > 1 && <Pager noun="versions" list={timeline} disabled={loading} onPage={(to) => onPlace({ page: to, version: null })} />}
        </Paper>

        {isDesktop && (
          <Paper variant="outlined" component="section" aria-labelledby={comparisonId} sx={{ p: 2.5 }}>
            <Typography id={comparisonId} variant="h6" component="h2" sx={{ mb: 2 }}>
              {comparisonTitle ?? 'Compare with current'}
            </Typography>
            {comparison ?? (
              <Typography variant="body2" color="text.secondary">
                {nowKnown
                  ? `The history has no other version of this ${noun} to compare with.`
                  : `How this ${noun} is now is not in its own history, because a later version does not list its elements. Compare two versions of the ${SUBJECT_NOUN[layer]} instead.`}
              </Typography>
            )}
          </Paper>
        )}
      </Box>

      {!isDesktop && (
        <Dialog open={chosen !== undefined} onClose={() => onPlace({ version: null })} fullScreen={isPhone} fullWidth maxWidth="sm" aria-labelledby={comparisonId}>
          <DialogTitle id={comparisonId} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Box component="span" sx={{ flexGrow: 1 }}>
              {comparisonTitle}
            </Box>
            <IconButton aria-label="Close" onClick={() => onPlace({ version: null })} sx={{ width: 44, height: 44 }}>
              <CloseIcon />
            </IconButton>
          </DialogTitle>
          <DialogContent>{comparison}</DialogContent>
        </Dialog>
      )}
    </>
  );
}
