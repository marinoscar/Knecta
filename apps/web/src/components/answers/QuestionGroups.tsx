// "What people ask" on the Questions tab (QU.7, #1058): the questions that
// computed the same thing, as one row each. A row opens its latest answer.
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { Box, Button, MenuItem, Stack, TextField, Tooltip, Typography } from '@mui/material';
import { useCallback, useEffect } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { listUsagePatterns } from '../../services/answers';
import type { UsagePatternGroup, UsagePatternSort } from '../../types/answers';
import { ErrorBanner, ListSkeleton, ResponsiveList, StatusChip, useBreakpoint, type Column, RelativeTime } from '../../ui';
import { tokensText } from './format';
import { Pager } from './Pager';
import { answerPath, type AnswerLinkState } from './paths';
import { Section } from './Section';
import { useAnswersAddress } from './useAnswersAddress';
import { PATTERN_SORT_LABELS, patternStatusText } from './usageText';
import { useUsageRead } from './useUsageRead';

const PAGE_SIZE = 10;
const number = (n: number) => n.toLocaleString();

export interface QuestionsBlockProps {
  ontologyId: string;
  /** Days of `timeZone`, both included; none for all time. */
  from?: string;
  to?: string;
  /** The zone `from` and `to` are days of. */
  timeZone: string;
  /** The routes answer 404: leave the tab. */
  onMissing: () => void;
}

/** A page number of the address; 1 when it is absent or not one. */
export const pageOf = (value: string | null): number => Math.max(1, Math.floor(Number(value)) || 1);

/** A figure and what it counts, in a card on a phone: "24 answers". */
export function Count({ value, children }: { value: string; children: string }) {
  return (
    <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
      <Box component="strong" sx={{ color: 'text.primary', fontWeight: 600 }}>
        {value}
      </Box>{' '}
      {children}
    </Box>
  );
}

/** One item of a list on a phone, under a line. */
export const PHONE_ITEM = { borderTop: 1, borderColor: 'divider', pt: 1.5, minWidth: 0, overflowWrap: 'anywhere' } as const;

export function PatternChip({ status }: { status: string }) {
  return (
    <Tooltip title={patternStatusText(status)} describeChild>
      <Box component="span" tabIndex={0} sx={{ display: 'inline-flex', borderRadius: 4 }}>
        <StatusChip status={status} />
      </Box>
    </Tooltip>
  );
}

export function QuestionGroups({ ontologyId, from, to, timeZone, onMissing }: QuestionsBlockProps) {
  const { params, setValues } = useAnswersAddress();
  const { isDesktop } = useBreakpoint();
  const asked = params.get('sort');
  const sort: UsagePatternSort = asked === 'people' || asked === 'tokens' ? asked : 'answers';
  const page = pageOf(params.get('page'));
  const read = useCallback(() => listUsagePatterns(ontologyId, { from, to, timeZone, sort, page, pageSize: PAGE_SIZE }), [ontologyId, from, to, timeZone, sort, page]);
  const { data, loading, error, reload } = useUsageRead(read, onMissing, { keep: true });

  // A page past the end (an old link, or records since deleted) goes back to the first one.
  const pastEnd = !loading && page > 1 && data !== null && data.items.length === 0 && data.total > 0;
  useEffect(() => {
    if (pastEnd) setValues({ page: null }, true);
  }, [pastEnd, setValues]);

  const question = (group: UsagePatternGroup) => (
    <>
      <Typography variant="body2" component="div" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
        {group.label}
      </Typography>
      <Typography variant="body2" color="text.secondary" component="div" sx={{ mt: 0.25, overflowWrap: 'anywhere' }}>
        {group.example ? (group.example.question ? `“${group.example.question}”` : 'No question recorded') : 'No answer to open: its chats were deleted or are older than the history'}
      </Typography>
    </>
  );
  const open = (group: UsagePatternGroup) =>
    group.example && (
      <Button
        component={RouterLink}
        to={answerPath(ontologyId, group.example.messageId)}
        state={{ listSearch: params.toString() } satisfies AnswerLinkState}
        endIcon={<ChevronRightIcon />}
        aria-label={`Open the latest answer to: ${group.example.question ?? group.label}`}
        sx={{ minHeight: { xs: 44, md: 32 }, mt: { md: -0.75 } }}
      >
        Open
      </Button>
    );

  const columns: Column<UsagePatternGroup>[] = [
    { key: 'question', header: 'Question', grow: true, render: (g) => <Box sx={{ minWidth: 220 }}>{question(g)}</Box> },
    { key: 'answers', header: 'Answers', align: 'right', render: (g) => number(g.answers) },
    { key: 'people', header: 'People', align: 'right', render: (g) => number(g.people) },
    { key: 'ratings', header: 'Helpful / Not right', align: 'right', render: (g) => `${number(g.helpful)} / ${number(g.notRight)}` },
    { key: 'tokens', header: 'Tokens per answer', align: 'right', render: (g) => tokensText(g.tokensPerAnswer) },
    { key: 'last', header: 'Last asked', align: 'right', render: (g) => <RelativeTime value={g.lastAskedAt} /> },
    { key: 'pattern', header: 'Pattern', render: (g) => <PatternChip status={g.patternStatus} /> },
    { key: 'open', header: <span aria-hidden />, align: 'right', render: open },
  ];

  const renderCard = (g: UsagePatternGroup) => (
    <Box sx={PHONE_ITEM}>
      {question(g)}
      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1, mt: 1 }}>
        <PatternChip status={g.patternStatus} />
        <Typography variant="body2" color="text.secondary">
          last asked <RelativeTime value={g.lastAskedAt} />
        </Typography>
      </Stack>
      <Typography variant="body2" color="text.secondary" component="div" sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, mt: 1 }}>
        <Count value={number(g.answers)}>{g.answers === 1 ? 'answer' : 'answers'}</Count>
        <Count value={number(g.people)}>{g.people === 1 ? 'person' : 'people'}</Count>
        <Count value={number(g.helpful)}>helpful</Count>
        <Count value={number(g.notRight)}>not right</Count>
        {g.tokensPerAnswer === null ? <span>tokens not recorded</span> : <Count value={number(g.tokensPerAnswer)}>tokens per answer</Count>}
      </Typography>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>{open(g)}</Box>
    </Box>
  );

  return (
    <Section
      title="What people ask"
      subtitle={`Questions with the same metrics, groupings and filtered fields are one ${isDesktop ? 'row' : 'card'}, whatever the dates or filter values. Open one to read its latest answer.`}
      action={
        <TextField
          select
          size="small"
          label="Sort by"
          value={sort}
          onChange={(e) => setValues({ sort: e.target.value === 'answers' ? null : e.target.value, page: null }, true)}
          sx={{ width: { xs: '100%', sm: 180 }, flexShrink: 0, '& .MuiInputBase-root': { minHeight: { xs: 44, md: 0 } } }}
        >
          {Object.entries(PATTERN_SORT_LABELS).map(([key, label]) => (
            <MenuItem key={key} value={key} sx={{ minHeight: 44 }}>
              {label}
            </MenuItem>
          ))}
        </TextField>
      }
    >
      <ErrorBanner error={error} onRetry={reload} />
      {error ? null : !data || pastEnd ? (
        <ListSkeleton rows={6} />
      ) : data.items.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No answer of this period has a pattern, so there is nothing to group.
        </Typography>
      ) : (
        // Tighter cells below `xl`, so that every column fits beside the admin rail at 1280 px.
        <Box aria-busy={loading} sx={{ opacity: loading ? 0.6 : 1, '& .MuiTableCell-root': { px: { md: 1, xl: 2 }, py: 1.5, verticalAlign: 'top' } }}>
          <ResponsiveList
            items={data.items}
            columns={columns}
            renderCard={renderCard}
            getKey={(g) => g.patternKey}
            aria-label="What people ask"
            footer={<Pager noun="questions" list={data} disabled={loading} onPage={(next) => setValues({ page: next > 1 ? String(next) : null }, true)} />}
          />
        </Box>
      )}
    </Section>
  );
}
