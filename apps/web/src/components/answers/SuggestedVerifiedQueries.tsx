// "Suggested verified queries", the first block of the Questions tab (QU.8,
// #1059; docs/specs/QUESTION-USAGE.md, "Suggestions block"). The API chooses and
// orders them, always over the last 90 days. Nothing here saves a verified
// query: "Review" opens the answer page, where a person does.
import FactCheckOutlinedIcon from '@mui/icons-material/FactCheckOutlined';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import { Box, Button, Chip, Paper, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { useReadAccess } from '../access/useReadAccess';
import { usePermissions } from '../../hooks/usePermissions';
import { dismissQuerySuggestion, listDismissedSuggestions, listQuerySuggestions, restoreQuerySuggestion } from '../../services/answers';
import type { DismissedSuggestion, QuerySuggestion } from '../../types/answers';
import { EmptyState, ErrorBanner, ListSkeleton, useConfirm, RelativeTime, DateTime } from '../../ui';
import { useSaveFeedback } from '../settings/useSaveFeedback';
import { TOUCH_BUTTON } from './FilterButton';
import { Pager } from './Pager';
import { answerPath, type AnswerLinkState } from './paths';
import { Count, pageOf } from './QuestionGroups';
import { Note, Section } from './Section';
import { useAnswersAddress } from './useAnswersAddress';
import { suggestionReasonText } from './usageText';
import { useUsageRead } from './useUsageRead';

/** Few, so that the figures below stay near. */
const PAGE_SIZE = 5;
const number = (n: number) => n.toLocaleString();

/** One row of either list: what it is, and its buttons beside it, or under it on a phone. */
function Row({ actions, first, children }: { actions?: ReactNode; first: boolean; children: ReactNode }) {
  return (
    <Box
      component="li"
      sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, alignItems: { md: 'center' }, justifyContent: 'space-between', gap: 2, py: 2, ...(first ? { pt: 0 } : { borderTop: 1, borderColor: 'divider' }), '&:last-child': { pb: 0 } }}
    >
      <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{children}</Box>
      {actions && (
        <Stack direction="row" sx={{ flexShrink: 0, gap: 1, '& > *': { ...TOUCH_BUTTON, flex: { xs: 1, md: 'none' } } }}>
          {actions}
        </Stack>
      )}
    </Box>
  );
}

const LIST = { listStyle: 'none', m: 0, p: 0 } as const;

function Figures({ row }: { row: QuerySuggestion }) {
  const { dominant, total } = row.sqlAgreement;
  return (
    <Typography variant="body2" color="text.secondary" component="div" sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, mt: 1 }}>
      <Count value={number(row.answers)}>{row.answers === 1 ? 'answer' : 'answers'}</Count>
      <Count value={number(row.people)}>{row.people === 1 ? 'person' : 'people'}</Count>
      <Count value={number(row.helpful)}>helpful</Count>
      {total > 0 && (
        <span>
          the same query {number(dominant)} of {number(total)} {total === 1 ? 'time' : 'times'}
        </span>
      )}
      <span>
        last asked <RelativeTime value={row.lastAskedAt} />
      </span>
    </Typography>
  );
}

const dismissedText = ({ dismissedBy, dismissedAt }: DismissedSuggestion) => (
  <>
    Dismissed {dismissedBy ? `by ${dismissedBy} ` : ''}on <DateTime value={dismissedAt} format="date" />
  </>
);

export interface SuggestedVerifiedQueriesProps {
  ontologyId: string;
  /** The routes answer 404: leave the tab. */
  onMissing: () => void;
}

export function SuggestedVerifiedQueries({ ontologyId, onMissing }: SuggestedVerifiedQueriesProps) {
  const { params, setValues } = useAnswersAddress();
  const canDismiss = useReadAccess('ontology', ontologyId, usePermissions().hasPermission('ontologies:write')).canEdit;
  const confirm = useConfirm();
  const { succeed, fail, feedback } = useSaveFeedback();
  const dismissedId = useId();
  const [open, setOpen] = useState(false);
  const [dismissedPage, setDismissedPage] = useState(1);
  /** The pattern key of the row that is being changed, until the lists are read again. */
  const [busy, setBusy] = useState<string | null>(null);

  const page = pageOf(params.get('suggestionsPage'));
  const readList = useCallback(() => listQuerySuggestions(ontologyId, { page, pageSize: PAGE_SIZE }), [ontologyId, page]);
  const readDismissed = useCallback(() => listDismissedSuggestions(ontologyId, dismissedPage), [ontologyId, dismissedPage]);
  const list = useUsageRead(readList, onMissing, { keep: true });
  const dismissed = useUsageRead(readDismissed, onMissing, { keep: true });
  useEffect(() => setBusy(null), [list.data, list.error, dismissed.data]);

  // A page past the end (its last row was dismissed or saved) goes back to the last one there is.
  const lastPage = Math.max(1, list.data?.totalPages ?? 1);
  const pastEnd = !list.loading && list.data !== null && page > lastPage;
  useEffect(() => {
    if (pastEnd) setValues({ suggestionsPage: lastPage > 1 ? String(lastPage) : null }, true);
  }, [pastEnd, lastPage, setValues]);
  const dismissedLastPage = Math.max(1, dismissed.data?.totalPages ?? 1);
  useEffect(() => {
    if (!dismissed.loading && dismissed.data && dismissedPage > dismissedLastPage) setDismissedPage(dismissedLastPage);
  }, [dismissed.loading, dismissed.data, dismissedPage, dismissedLastPage]);

  const change = async (patternKey: string, write: typeof dismissQuerySuggestion, done: string, failed: string) => {
    setBusy(patternKey);
    try {
      await write(ontologyId, patternKey);
      succeed(done);
      list.refresh();
      dismissed.refresh();
    } catch (err) {
      setBusy(null);
      fail(err, failed);
    }
  };
  const dismiss = async (row: QuerySuggestion) => {
    const agreed = await confirm({
      title: 'Dismiss this suggestion?',
      body: `“${row.label}” is not suggested to anyone until someone restores it from the dismissed list. No answer is changed or deleted.`,
      confirmLabel: 'Dismiss',
    });
    if (agreed) await change(row.patternKey, dismissQuerySuggestion, 'Suggestion dismissed', 'The suggestion could not be dismissed');
  };

  const { data } = list;
  const renderRow = (row: QuerySuggestion, i: number) => {
    const name = row.answer.question ?? row.label;
    return (
      <Row
        key={row.patternKey}
        first={i === 0}
        actions={
          <>
            <Button
              component={RouterLink}
              to={answerPath(ontologyId, row.answer.messageId)}
              state={{ listSearch: params.toString() } satisfies AnswerLinkState}
              variant="contained"
              aria-label={`Review the answer to: ${name}`}
            >
              Review
            </Button>
            {canDismiss && (
              <Button variant="outlined" color="inherit" disabled={busy !== null} aria-label={`Dismiss the suggestion: ${name}`} onClick={() => void dismiss(row)}>
                Dismiss
              </Button>
            )}
          </>
        }
      >
        <Typography variant="body2" component="div" sx={{ fontWeight: 500 }}>
          {row.label}
        </Typography>
        <Typography variant="body2" color="text.secondary" component="div" sx={{ mt: 0.25 }}>
          {row.answer.question ? `“${row.answer.question}”` : 'No question recorded'}
        </Typography>
        {row.reasons.length > 0 && (
          <Stack direction="row" component="ul" aria-label="Why it is suggested" sx={{ ...LIST, flexWrap: 'wrap', gap: 1, mt: 1 }}>
            {row.reasons.map((code) => (
              <li key={code}>
                <Chip size="small" variant="outlined" label={suggestionReasonText(code)} />
              </li>
            ))}
          </Stack>
        )}
        <Figures row={row} />
      </Row>
    );
  };

  const dismissedCount = dismissed.data?.total ?? 0;
  return (
    <Box sx={{ minWidth: 0 }}>
      <Section
        title="Suggested verified queries"
        subtitle={
          <Box component="span" sx={{ display: 'block', maxWidth: '88ch' }}>
            Questions people ask again, or rated helpful, that no verified query covers yet. Review opens the answer, where you can check it and save it as a verified query. Nothing is saved from this list. Covers the last 90 days.
          </Box>
        }
        action={data && data.total > 0 ? <Chip variant="outlined" label={`${number(data.total)} ${data.total === 1 ? 'suggestion' : 'suggestions'}`} sx={{ alignSelf: 'flex-start' }} /> : undefined}
      >
        <ErrorBanner error={list.error} onRetry={list.reload} />
        {list.error ? null : !data || pastEnd ? (
          <ListSkeleton rows={3} />
        ) : data.items.length === 0 ? (
          <EmptyState Icon={FactCheckOutlinedIcon} title="No suggestions yet" body="A question appears here once it is asked again or rated helpful, and has no verified query." />
        ) : (
          <Box aria-busy={list.loading} sx={{ opacity: list.loading ? 0.6 : 1 }}>
            <Box component="ul" aria-label="Suggested verified queries" sx={LIST}>
              {data.items.map(renderRow)}
            </Box>
            {data.totalPages > 1 && <Pager noun="suggestions" list={data} disabled={list.loading} onPage={(next) => setValues({ suggestionsPage: next > 1 ? String(next) : null }, true)} />}
          </Box>
        )}
      </Section>

      {dismissed.error && (
        <Box sx={{ mt: 1.5 }}>
          <ErrorBanner error={`The dismissed suggestions could not be read: ${dismissed.error}`} onRetry={dismissed.reload} />
        </Box>
      )}
      {dismissed.data && dismissedCount > 0 && (
        <>
          <Button aria-expanded={open} aria-controls={open ? dismissedId : undefined} endIcon={open ? <KeyboardArrowUpIcon /> : <KeyboardArrowDownIcon />} onClick={() => setOpen(!open)} sx={{ minHeight: 44, mt: 0.5 }}>
            Dismissed ({number(dismissedCount)})
          </Button>
          {open && (
            <Box id={dismissedId}>
              <Paper variant="outlined" sx={{ p: { xs: 2, sm: 2.5 } }}>
                <Box component="ul" aria-label="Dismissed suggestions" sx={LIST}>
                  {dismissed.data.items.map((row, i) => (
                    <Row
                      key={row.patternKey}
                      first={i === 0}
                      actions={
                        canDismiss && (
                          <Button
                            variant="outlined"
                            color="inherit"
                            disabled={busy !== null}
                            aria-label={`Restore the suggestion: ${row.label ?? dismissedText(row)}`}
                            onClick={() => void change(row.patternKey, restoreQuerySuggestion, 'Suggestion restored', 'The suggestion could not be restored')}
                          >
                            Restore
                          </Button>
                        )
                      }
                    >
                      <Typography variant="body2" component="div" sx={{ fontWeight: 500 }}>
                        {row.label ?? 'A question whose answers are no longer recorded'}
                      </Typography>
                      <Typography variant="body2" color="text.secondary" component="div" sx={{ mt: 0.25 }}>
                        {dismissedText(row)}
                      </Typography>
                    </Row>
                  ))}
                </Box>
                {dismissed.data.totalPages > 1 && <Pager noun="dismissed suggestions" list={dismissed.data} disabled={dismissed.loading} onPage={setDismissedPage} />}
              </Paper>
              <Note>A dismissed question is not suggested again until someone restores it.</Note>
            </Box>
          )}
        </>
      )}
      {feedback}
    </Box>
  );
}
