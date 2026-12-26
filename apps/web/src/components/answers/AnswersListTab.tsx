// The Answers tab (ANS.5, #976): the figures of the period, the filters, the
// Download menu and one row per answer with its question. No cost anywhere.
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import FilterListIcon from '@mui/icons-material/FilterList';
import ManageSearchOutlinedIcon from '@mui/icons-material/ManageSearchOutlined';
import QuestionAnswerOutlinedIcon from '@mui/icons-material/QuestionAnswerOutlined';
import { Alert, Box, Button, Chip, Paper, Stack, TablePagination, Typography } from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { getOntologyAnswers } from '../../services/answers';
import type { AnswersFilters, AnswersListResponse, AnswerSummary } from '../../types/answers';
import { DateTime, EmptyState, ErrorBanner, formatDateTime, ListSkeleton, RelativeTime, ResponsiveList, TimeZoneNote, useBreakpoint, useDisplayTimeZone, type Column } from '../../ui';
import { MODE_LABELS, OUTCOME_LABELS, SIGNAL_CODES, signalLabel } from '../diagnostics/signals';
import { useDiagnosticsDownload } from '../diagnostics/useDiagnosticsDownload';
import { ModelName, OutcomeChip, Rating, VerifiedState } from './AnswerCells';
import { AnswersDownloadMenu } from './AnswersDownloadMenu';
import { AnswersTiles } from './AnswersTiles';
import { FilterButton, TOUCH_BUTTON } from './FilterButton';
import { durationText, personName, RATING_LABELS, tokensText } from './format';
import { answerPath, type AnswerLinkState } from './paths';
import type { AnswersTabProps } from './tabs';
import { filtersFromParams, LIST_FILTER_KEYS, TO_VERIFY, useAnswersAddress, type ListFilterKey } from './useAnswersAddress';
import { useUserNames } from './useUserNames';

const PAGE_SIZES = [25, 50, 100];
const DEFAULT_PAGE_SIZE = 25;

/** Keeps a header's text for assistive technology without showing it. */
const VISUALLY_HIDDEN = { position: 'absolute', width: '1px', height: '1px', m: '-1px', p: 0, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 } as const;

/** At most three lines; the answer's own page shows all of it. */
const THREE_LINES = { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' } as const;

const NO_QUESTION = 'No question recorded';

export function AnswersListTab({ ontologyId, ontologyName }: AnswersTabProps) {
  const { params, period, setValues } = useAnswersAddress();
  const { isDesktop } = useBreakpoint();
  const { from, to, error: rangeError } = period;
  const listFilters = useMemo(() => filtersFromParams(params), [params]);
  const filters = useMemo<AnswersFilters>(() => ({ ...listFilters, from, to }), [listFilters, from, to]);
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const pageSizeParam = Number(params.get('pageSize'));
  const pageSize = PAGE_SIZES.includes(pageSizeParam) ? pageSizeParam : DEFAULT_PAGE_SIZE;
  const activeFilters = LIST_FILTER_KEYS.filter((key) => Boolean(listFilters[key]));

  // ─── The list ─────────────────────────────────────────────────────────────
  const [list, setList] = useState<AnswersListResponse | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The people and models seen so far: what the filters offer.
  const [people, setPeople] = useState<ReadonlyMap<string, string>>(new Map());
  const [models, setModels] = useState<readonly string[]>([]);
  useEffect(() => {
    if (rangeError) {
      setList(null);
      setListError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setListError(null);
    getOntologyAnswers(ontologyId, { ...filters, page, pageSize })
      .then((res) => {
        if (cancelled) return;
        // A page past the end (an old link, or answers since deleted) goes back to the first page.
        if (page > 1 && res.items.length === 0 && res.total > 0) {
          setValues({ page: null });
          return;
        }
        setList(res);
        setPeople((prev) => new Map([...prev, ...res.items.map((row) => [row.userId, row.userName ?? ''] as const)]));
        setModels((prev) => [...new Set([...prev, ...res.items.flatMap((row) => (row.model ? [row.model] : []))])].sort());
      })
      .catch((err) => {
        if (cancelled) return;
        setList(null);
        setListError(err instanceof Error && err.message ? err.message : 'Failed to load the answers');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ontologyId, filters, page, pageSize, rangeError, attempt, setValues]);

  // ─── Filters ──────────────────────────────────────────────────────────────
  const userNames = useUserNames();
  const asked = useMemo(() => {
    const names = new Map(userNames);
    for (const [id, name] of people) names.set(id, personName({ userId: id, userName: name }, userNames));
    if (listFilters.userId && !names.has(listFilters.userId)) names.set(listFilters.userId, personName({ userId: listFilters.userId }, userNames));
    return [...names].sort((a, b) => a[1].localeCompare(b[1]));
  }, [userNames, people, listFilters.userId]);

  const filterDefs: Record<ListFilterKey, { label: string; options: ReadonlyArray<readonly [string, string]>; freeText?: boolean }> = {
    outcome: { label: 'Outcome', options: Object.entries(OUTCOME_LABELS) },
    rating: { label: 'Rating', options: Object.entries(RATING_LABELS) },
    verified: { label: 'Verified', options: [['yes', 'Yes'], ['no', 'Not yet']] },
    savable: { label: 'Can be saved', options: [['yes', 'Yes'], ['no', 'No']] },
    mode: { label: 'Mode', options: Object.entries(MODE_LABELS) },
    userId: { label: 'Asked by', options: asked },
    signal: { label: 'Signal', options: SIGNAL_CODES.map((code) => [code, signalLabel(code)] as const) },
    model: { label: 'Model', options: models.map((m) => [m, m] as const), freeText: true },
  };
  // Below `md` only the filters in use show, until "Filters" is pressed.
  const [expanded, setExpanded] = useState(false);
  // "Can be saved" cannot be chosen here: it shows only while the address holds it, so that it can be seen and removed.
  const shownFilters = (isDesktop || expanded ? LIST_FILTER_KEYS : activeFilters).filter((key) => key !== 'savable' || listFilters.savable);
  const clearFilters = () => setValues(Object.fromEntries(LIST_FILTER_KEYS.map((key) => [key, null])));

  // The shortcut shows exactly the answers its figure counts, so it clears the other filters.
  const toVerifyKeys = Object.keys(TO_VERIFY) as (keyof typeof TO_VERIFY)[];
  const toVerifyActive = activeFilters.length === toVerifyKeys.length && toVerifyKeys.every((key) => listFilters[key] === TO_VERIFY[key]);
  const toggleToVerify = () =>
    setValues({ ...Object.fromEntries(LIST_FILTER_KEYS.map((key) => [key, null])), ...(toVerifyActive ? {} : TO_VERIFY) });

  const { run, busy, feedback } = useDiagnosticsDownload();
  const [note, setNote] = useState<string | null>(null);
  // The note is about the file of the filters it was made with.
  useEffect(() => setNote(null), [ontologyId, filters]);

  // ─── Rows ─────────────────────────────────────────────────────────────────
  const timeZone = useDisplayTimeZone();
  // Plain text, for the name of the row's link.
  const askedBy = (row: AnswerSummary) => `${personName(row, userNames)} · ${formatDateTime(row.createdAt, { timeZone })}`;

  const openLink = (row: AnswerSummary) => (
    <Button
      component={RouterLink}
      to={answerPath(ontologyId, row.messageId)}
      state={{ listSearch: params.toString() } satisfies AnswerLinkState}
      endIcon={<ChevronRightIcon />}
      aria-label={`Open the answer to: ${row.question ?? NO_QUESTION}, ${askedBy(row)}`}
      sx={{ minHeight: { xs: 44, md: 32 } }}
    >
      Open
    </Button>
  );

  const question = (row: AnswerSummary, clamp: boolean) => (
    <>
      <Typography variant="body2" component="div" color={row.question ? 'text.primary' : 'text.secondary'} sx={{ fontWeight: 500, overflowWrap: 'anywhere', ...(clamp ? THREE_LINES : {}) }}>
        {row.question ?? NO_QUESTION}
      </Typography>
      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1, rowGap: 0.5, mt: 0.25 }}>
        <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {personName(row, userNames)} · <RelativeTime value={row.createdAt} />
        </Typography>
        {row.followUp && <Chip size="small" variant="outlined" color="warning" label="Follow-up" />}
      </Stack>
    </>
  );

  const columns: Column<AnswerSummary>[] = [
    { key: 'question', header: 'Question', grow: true, render: (row) => <Box sx={{ minWidth: 200 }}>{question(row, true)}</Box> },
    { key: 'outcome', header: 'Outcome', render: (row) => <OutcomeChip outcome={row.outcome} /> },
    { key: 'rating', header: 'Rating', render: (row) => <Box sx={{ minWidth: 96, maxWidth: 130 }}><Rating row={row} /></Box> },
    { key: 'verified', header: 'Verified', render: (row) => <VerifiedState row={row} /> },
    { key: 'model', header: 'Model', render: (row) => <Box sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere', width: 'max-content', maxWidth: 180 }}><ModelName row={row} /></Box> },
    { key: 'tokens', header: 'Tokens', align: 'right', render: (row) => tokensText(row.tokens?.total) },
    { key: 'duration', header: 'Duration', align: 'right', render: (row) => durationText(row.durationMs) },
    { key: 'open', header: <Box component="span" sx={VISUALLY_HIDDEN}>Open</Box>, align: 'right', render: openLink },
  ];

  const renderCard = (row: AnswerSummary) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      {question(row, false)}
      <Stack direction="row" sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1.5, rowGap: 1, mt: 1.5 }}>
        <OutcomeChip outcome={row.outcome} />
        {row.rating && <Rating row={row} />}
        {row.outcome === 'answer' && <VerifiedState row={row} pending="Not verified yet" />}
      </Stack>
      <Typography variant="body2" color="text.secondary" component="div" sx={{ mt: 1.5, overflowWrap: 'anywhere' }}>
        {row.model ? <ModelName row={row} /> : 'Model not recorded'} · {row.tokens ? `${tokensText(row.tokens.total)} tokens` : 'tokens not recorded'} ·{' '}
        {row.durationMs !== null ? durationText(row.durationMs) : 'duration not recorded'}
      </Typography>
      <Box sx={{ display: 'flex', justifyContent: 'flex-end', mt: 0.5 }}>{openLink(row)}</Box>
    </Paper>
  );

  return (
    <>
      <AnswersTiles ontologyId={ontologyId} period={period} toVerifyActive={toVerifyActive} onToVerify={toggleToVerify} />

      {/* Below `md` the filters and Download flow as one row of buttons. */}
      <Stack direction="row" sx={{ alignItems: 'flex-start', justifyContent: { md: 'space-between' }, flexWrap: { xs: 'wrap', md: 'nowrap' }, gap: 1, mb: 2 }}>
        <Box component="section" aria-label="Filters" id="answers-filters" sx={{ display: { xs: 'contents', md: 'flex' }, flexWrap: 'wrap', gap: 1, minWidth: 0 }}>
          {shownFilters.map((key) => {
            const { label, options, freeText } = filterDefs[key];
            return <FilterButton key={key} label={label} value={listFilters[key]} options={options} freeText={freeText} onChange={(value) => setValues({ [key]: value })} />;
          })}
          {!isDesktop && (
            <Button
              variant="outlined"
              color="inherit"
              startIcon={<FilterListIcon />}
              aria-expanded={expanded}
              aria-controls="answers-filters"
              onClick={() => setExpanded((open) => !open)}
              sx={{ ...TOUCH_BUTTON, borderColor: 'divider' }}
            >
              {expanded ? 'Fewer filters' : 'Filters'}
            </Button>
          )}
          {(isDesktop || expanded) && activeFilters.length > 1 && (
            <Button onClick={clearFilters} sx={TOUCH_BUTTON}>
              Clear filters
            </Button>
          )}
        </Box>
        <AnswersDownloadMenu
          ontologyId={ontologyId}
          filters={filters}
          total={loading ? null : (list?.total ?? null)}
          historyFrom={loading || !list ? undefined : (list.historyFrom ?? null)}
          disabled={busy || Boolean(rangeError) || (list !== null && list.total === 0)}
          run={run}
          onNote={setNote}
        />
      </Stack>

      {list?.historyFrom && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          History starts on <DateTime value={list.historyFrom} format="date" />
        </Typography>
      )}
      {note && (
        <Alert severity="info" onClose={() => setNote(null)} sx={{ mb: 2 }}>
          {note}
        </Alert>
      )}

      {list && list.items.length > 0 && (
        <Box sx={{ mb: 2 }}>
          <TimeZoneNote />
        </Box>
      )}

      <ErrorBanner error={listError} onRetry={() => setAttempt((n) => n + 1)} />
      {loading && !list ? (
        <ListSkeleton rows={6} />
      ) : list && list.items.length === 0 ? (
        activeFilters.length > 0 ? (
          <EmptyState
            Icon={ManageSearchOutlinedIcon}
            title="No answers match"
            body="Change or clear the filters."
            action={{ key: 'clear', label: 'Clear filters', onClick: clearFilters }}
          />
        ) : period.key === 'all' ? (
          <EmptyState Icon={QuestionAnswerOutlinedIcon} title="No answers yet" body={`Nobody has asked the Data Agent about ${ontologyName} yet.`} />
        ) : (
          <EmptyState
            Icon={QuestionAnswerOutlinedIcon}
            title="No answers in this period"
            body={`Nobody asked the Data Agent about ${ontologyName} ${period.phrase}.`}
            action={{ key: 'all', label: 'Show all time', onClick: () => setValues({ period: 'all', from: null, to: null }) }}
          />
        )
      ) : list ? (
        // Tighter cells below `xl`, so that every column fits beside the admin rail at 1280 px.
        <Box sx={{ opacity: loading ? 0.6 : 1, '& .MuiTableCell-root': { px: { md: 1, xl: 2 }, py: 1.5, verticalAlign: 'top' } }} aria-busy={loading}>
          <ResponsiveList
            items={list.items}
            columns={columns}
            renderCard={renderCard}
            getKey={(row) => row.messageId}
            aria-label="Answers"
            footer={
              <TablePagination
                component="div"
                count={list.total}
                page={Math.min(page - 1, Math.max(0, Math.ceil(list.total / pageSize) - 1))}
                onPageChange={(_, next) => setValues({ page: next > 0 ? String(next + 1) : null }, true)}
                rowsPerPage={pageSize}
                onRowsPerPageChange={(e) => setValues({ pageSize: e.target.value === String(DEFAULT_PAGE_SIZE) ? null : e.target.value })}
                rowsPerPageOptions={PAGE_SIZES}
                labelRowsPerPage="Rows"
              />
            }
          />
          <Typography variant="body2" color="text.secondary" sx={{ textAlign: { md: 'right' }, mt: 1 }}>
            Opening an answer is recorded in the audit log.
          </Typography>
        </Box>
      ) : null}
      {feedback}
    </>
  );
}
