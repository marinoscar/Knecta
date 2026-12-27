// One element before and after, field by field (#1174): two panes of lines for
// a text or a list, stacked below `sm`, and chips for the review status and the
// check. A changed line has a tint, a sign and hidden words: never colour alone.
// Shared by the version page, the compare page and the history of one element.
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import { Box, Button, Chip, Paper, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { visuallyHidden } from '@mui/utils';
import { useMemo, useState } from 'react';

import type { ChangedField, HistoryElementState, HistoryKind } from '../../services/changeHistory';
import { CheckOutcome, ReviewStatusChip } from '../semantic-models/review/ReviewParts';
import { reasonSentence } from '../semantic-models/review/reasonSentences';
import { fieldDiffs, standingStatuses, type FieldDiff } from './elementFields';
import { folded, lineDiff, type DiffLine, type ShownLine } from './lineDiff';
import { kindNoun, num } from './versionSentence';

export interface DiffViewProps {
  kind: HistoryKind;
  /** Null: the element was not there. */
  before: HistoryElementState | null;
  after: HistoryElementState | null;
  /** The fields the API names; without them, those that read differently. */
  fields?: readonly ChangedField[];
  /** "version 47", after the name of the field. */
  beforeTitle: string;
  afterTitle: string;
  /** `single`: one pane with both sides, for a narrow place. */
  layout?: 'panes' | 'single';
}

/** The sides that have the element. */
type Sides = 'both' | 'before' | 'after';

/** Lines drawn at once: a text can have many thousand. */
const LINE_STEP = 400;

const SIGN: Record<DiffLine['kind'], string> = { same: ' ', removed: '−', added: '+' };
const SAID: Record<DiffLine['kind'], string> = { same: '', removed: 'Removed: ', added: 'Added: ' };

function Line({ line, list }: { line: ShownLine; list: boolean }) {
  if ('folded' in line) {
    return (
      <Box component={list ? 'li' : 'div'} sx={{ px: 1.5, py: 0.25, color: 'text.secondary', bgcolor: 'action.hover', fontFamily: (t) => t.typography.fontFamily, fontStyle: 'italic' }}>
        {num(line.folded)} lines without a change
      </Box>
    );
  }
  const { kind, text } = line;
  return (
    <Box
      component={list ? 'li' : 'div'}
      data-diff={kind}
      sx={(t) => ({
        display: 'flex',
        gap: 1,
        px: 1.5,
        py: 0.125,
        ...(kind === 'same' ? {} : { bgcolor: alpha(t.palette[kind === 'removed' ? 'error' : 'success'].main, t.palette.mode === 'dark' ? 0.22 : 0.12) }),
      })}
    >
      <Box component="span" aria-hidden sx={{ flex: 'none', width: '1ch', fontFamily: 'monospace', fontWeight: 700, color: kind === 'removed' ? 'error.main' : kind === 'added' ? 'success.main' : 'inherit' }}>
        {SIGN[kind]}
      </Box>
      <Box component="span" sx={{ minWidth: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {SAID[kind] && (
          <Box component="span" sx={visuallyHidden}>
            {SAID[kind]}
          </Box>
        )}
        {text || '\u00a0'}
      </Box>
    </Box>
  );
}

function Pane({ title, lines, diff, limit }: { title: string; lines: readonly ShownLine[]; diff: FieldDiff; limit: number }) {
  const list = diff.form === 'list';
  return (
    <Paper variant="outlined" component="figure" aria-label={title} sx={{ m: 0, minWidth: 0, overflow: 'hidden' }}>
      <Typography variant="body2" component="figcaption" color="text.secondary" sx={{ px: 1.5, py: 0.75, borderBottom: 1, borderColor: 'divider', fontWeight: 600 }}>
        {title}
      </Typography>
      {lines.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ px: 1.5, py: 1 }}>
          None
        </Typography>
      ) : (
        <Box component={list ? 'ul' : 'div'} sx={{ listStyle: 'none', m: 0, p: 0, py: 0.75, fontSize: '0.875rem', lineHeight: 1.6, ...(diff.mono ? { fontFamily: 'monospace', fontSize: '0.8125rem' } : {}) }}>
          {lines.slice(0, limit).map((line, i) => (
            <Line key={i} line={line} list={list} />
          ))}
        </Box>
      )}
    </Paper>
  );
}

function LinesDiff({ diff, sides, beforeTitle, afterTitle, layout }: { diff: FieldDiff; sides: Sides } & Pick<DiffViewProps, 'beforeTitle' | 'afterTitle' | 'layout'>) {
  const [limit, setLimit] = useState(LINE_STEP);
  const [unfolded, setUnfolded] = useState(false);
  const { lines, matched } = useMemo(() => lineDiff(diff.before.lines, diff.after.lines), [diff]);
  const short = useMemo(() => folded(lines), [lines]);
  const shown: readonly ShownLine[] = unfolded ? lines : short;

  const without = (kind: DiffLine['kind']) => shown.filter((l) => 'folded' in l || l.kind !== kind);
  const panes =
    layout === 'single'
      ? [{ title: diff.label, lines: shown }]
      : [
          ...(sides === 'after' ? [] : [{ title: `${diff.label} · ${beforeTitle}`, lines: without('added') }]),
          ...(sides === 'before' ? [] : [{ title: `${diff.label} · ${afterTitle}`, lines: without('removed') }]),
        ];
  const longest = Math.max(...panes.map((p) => p.lines.length));

  return (
    <Box data-field={diff.field}>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: `repeat(${panes.length}, minmax(0, 1fr))` }, gap: 1.5 }}>
        {panes.map((p) => (
          <Pane key={p.title} {...p} diff={diff} limit={limit} />
        ))}
      </Box>
      {!matched && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
          Too many lines changed to match them one by one. All the old lines are marked as removed and all the new ones as added.
        </Typography>
      )}
      {diff.note && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
          {diff.note}
        </Typography>
      )}
      {(short.length < lines.length || longest > limit) && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 0.5 }}>
          {short.length < lines.length && (
            <Button size="small" onClick={() => setUnfolded((v) => !v)} aria-expanded={unfolded} sx={{ minHeight: 44 }}>
              {unfolded ? 'Show only what changed' : 'Show every line'}
            </Button>
          )}
          {longest > limit && (
            <Button size="small" onClick={() => setLimit((n) => n + LINE_STEP)} sx={{ minHeight: 44 }}>
              Show more lines ({num(longest - limit)} left)
            </Button>
          )}
        </Box>
      )}
    </Box>
  );
}

function StatusValue({ side }: { side: FieldDiff['before'] }) {
  const { review, check } = side;
  if (check) return <CheckOutcome status={check.status} />;
  if (review?.layer === 'model') return <ReviewStatusChip reviewStatus={review.reviewStatus} checkStatus={review.checkStatus} />;
  if (review?.layer === 'business') return <Chip size="small" variant="outlined" color={review.reviewed ? 'success' : 'default'} label={review.reviewed ? 'Reviewed' : 'Draft'} />;
  return (
    <Typography component="span" variant="body2" color="text.secondary">
      None
    </Typography>
  );
}

/** What the status after means, when its words alone do not say it. */
function statusNote(diff: FieldDiff): string | null {
  const { before, after } = diff;
  if (after.check) return after.check.status === 'passed' ? null : reasonSentence(after.check.reasonCode);
  const [was, is] = [before.review, after.review];
  if (was?.layer !== 'model' || is?.layer !== 'model' || was.inModel === is.inModel) return null;
  return is.inModel ? 'It came back into the model.' : 'It left the model. What it was is kept with the rejected element.';
}

/** `titles`: each status says of which version it is, where no pane does. */
function StatusDiff({ diff, sides, titles }: { diff: FieldDiff; sides: Sides | 'standing'; titles?: { before: string; after: string } }) {
  const note = sides === 'both' && !titles ? statusNote(diff) : null;
  const title = (words: string) => (
    <Typography component="span" variant="body2" color="text.secondary">
      {words}
    </Typography>
  );
  return (
    <Box data-field={diff.field} role="group" aria-label={diff.label} sx={{ minWidth: 0 }}>
      <Typography variant="caption" component="p" color="text.secondary" sx={{ mb: 0.5 }}>
        {diff.label}
      </Typography>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        {(sides === 'both' || sides === 'before') && <StatusValue side={diff.before} />}
        {sides === 'both' && titles && title(titles.before)}
        {sides === 'both' && !titles && (
          <>
            <ArrowForwardIcon aria-hidden fontSize="small" sx={{ color: 'text.secondary' }} />
            <Box component="span" sx={visuallyHidden}>
              changed to
            </Box>
          </>
        )}
        {sides !== 'before' && <StatusValue side={diff.after} />}
        {sides === 'both' && titles && title(titles.after)}
      </Box>
      {note && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          {note}
        </Typography>
      )}
    </Box>
  );
}

const isStatus = (d: FieldDiff) => d.form === 'review' || d.form === 'check';

export function DiffView({ kind, before, after, fields, beforeTitle, afterTitle, layout = 'panes' }: DiffViewProps) {
  const diffs = useMemo(() => fieldDiffs(kind, before, after, fields), [kind, before, after, fields]);
  const standing = useMemo(() => (before && after ? standingStatuses(kind, after, diffs) : []), [kind, before, after, diffs]);
  const sides: Sides = before && after ? 'both' : before ? 'before' : 'after';
  const statuses: { diff: FieldDiff; sides: Sides | 'standing' }[] = [...diffs.filter(isStatus).map((diff) => ({ diff, sides })), ...standing.map((diff) => ({ diff, sides: 'standing' as const }))];

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      {diffs.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          {before && after ? `This ${kindNoun(kind)} reads the same in both.` : 'Nothing of it was recorded.'}
        </Typography>
      )}
      {diffs
        .filter((d) => !isStatus(d))
        .map((diff) => (
          <LinesDiff key={diff.field} diff={diff} sides={sides} beforeTitle={beforeTitle} afterTitle={afterTitle} layout={layout} />
        ))}
      {statuses.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 4, rowGap: 1.5 }}>
          {statuses.map(({ diff, sides: of }) => (
            <StatusDiff key={diff.field} diff={diff} sides={of} titles={layout === 'single' ? { before: beforeTitle, after: afterTitle } : undefined} />
          ))}
        </Box>
      )}
    </Box>
  );
}
