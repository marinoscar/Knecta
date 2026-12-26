import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Box,
  Button,
  Card,
  CardActions,
  CardContent,
  FormControl,
  InputLabel,
  MenuItem,
  Pagination,
  Select,
  Stack,
  Typography,
} from '@mui/material';
import {
  FactCheckOutlined as RecordIcon,
  OpenInNew as OpenIcon,
  RateReviewOutlined as ReviewIcon,
  ThumbDownOutlined as ThumbDownIcon,
  ThumbUpOutlined as ThumbUpIcon,
  Verified as VerifiedIcon,
} from '@mui/icons-material';
import { Link as RouterLink } from 'react-router-dom';
import { ApiError, createVerifiedQuery, getAnswerFeedbackQueue, getAnswerReview, updateAnswerFeedbackReview } from '../../services/api';
import type { AnswerEvidenceSummary, AnswerFeedbackQueueItem, AnswerFeedbackRating, AnswerFeedbackReviewStatus, AnswerReview } from '../../types';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, StatusChip, type Column } from '../../ui';
import { ontologyAnswerPath } from '../answers/paths';
import { FEEDBACK_REASONS } from '../data-agent/AnswerFeedback';
import { AnswerReviewDialog } from './AnswerReviewDialog';
import { AnswerReviewSummary } from './AnswerReviewSummary';
import { VerifiedQueryDialog, type VerifiedQueryFormValues } from './VerifiedQueryDialog';

export interface AnswerFeedbackReviewPanelProps {
  ontologyId: string;
  /** The model of the ontology: gives the connections their names. */
  semanticModelId?: string | null;
  /** A short message for the page's snackbar. */
  onNotify?: (message: string, severity: 'success' | 'error') => void;
  /** Called after a verified query is saved from the queue, so the Verified queries tab reloads. */
  onVerifiedQuerySaved?: () => void;
}

type StatusFilter = AnswerFeedbackReviewStatus | 'all';
type RatingFilter = AnswerFeedbackRating | 'all';

const PAGE_SIZE = 20;

/** The review status as a chip, with the kit's tone for each. */
const REVIEW_CHIP: Record<AnswerFeedbackReviewStatus, { status: string; label: string }> = {
  none: { status: 'draft', label: 'No review asked' },
  open: { status: 'pending', label: 'Open' },
  resolved: { status: 'completed', label: 'Resolved' },
  dismissed: { status: 'cancelled', label: 'Dismissed' },
};

const REASON_LABEL = Object.fromEntries(FEEDBACK_REASONS.map((r) => [r.value, r.label])) as Record<string, string>;

const formatDate = (value: string) => new Date(value).toLocaleString();

/** When, and by whom when the API names them. */
const givenLine = (i: AnswerFeedbackQueueItem) =>
  i.user?.displayName ? `${formatDate(i.createdAt)} by ${i.user.displayName}` : formatDate(i.createdAt);

function ReviewStatus({ status }: { status: AnswerFeedbackReviewStatus }) {
  const chip = REVIEW_CHIP[status] ?? { status, label: status };
  return <StatusChip status={chip.status} label={chip.label} />;
}

function Rating({ rating }: { rating: AnswerFeedbackRating }) {
  return rating === 'up' ? (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', color: 'success.main' }}>
      <ThumbUpIcon fontSize="small" aria-hidden />
      <Typography variant="body2">Helpful</Typography>
    </Stack>
  ) : (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', color: 'error.main' }}>
      <ThumbDownIcon fontSize="small" aria-hidden />
      <Typography variant="body2">Not right</Typography>
    </Stack>
  );
}

/** The evidence summary in one line: data, rows, queries and checks. */
function evidenceText(summary: AnswerEvidenceSummary | null): string | null {
  if (!summary) return null;
  const parts: string[] = [];
  if (summary.datasets?.length) parts.push(`Data: ${summary.datasets.join(', ')}`);
  if (summary.timeWindow) parts.push(summary.timeWindow);
  if (summary.queryCount) parts.push(`${summary.queryCount} ${summary.queryCount === 1 ? 'query' : 'queries'}`);
  if (summary.rowCount != null) parts.push(`${summary.rowCount} ${summary.rowCount === 1 ? 'row' : 'rows'}`);
  if (summary.verification) parts.push(`Checks: ${summary.verification}`);
  if (summary.findings?.length) parts.push(`Findings: ${summary.findings.join(', ')}`);
  return parts.length ? parts.join(' · ') : null;
}

/**
 * The ontology's "Review" tab (DA4.18): feedback users left on answers over
 * this ontology, for users with `ontologies:write`. A reviewer sets the review
 * status and can turn a question and its SQL into a verified query through the
 * existing verified-query dialog and endpoint; nothing is created automatically.
 * A reviewer can also record the correct answer and the cause (DIAG2.3), which
 * changes neither the review status nor a verified query.
 */
export function AnswerFeedbackReviewPanel({ ontologyId, semanticModelId, onNotify, onVerifiedQuerySaved }: AnswerFeedbackReviewPanelProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('open');
  const [ratingFilter, setRatingFilter] = useState<RatingFilter>('all');
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<AnswerFeedbackQueueItem[]>([]);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [verifyFrom, setVerifyFrom] = useState<AnswerFeedbackQueueItem | null>(null);
  const [recordFor, setRecordFor] = useState<AnswerFeedbackQueueItem | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const opening = useRef(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const result = await getAnswerFeedbackQueue(ontologyId, {
        page,
        pageSize: PAGE_SIZE,
        reviewStatus: statusFilter === 'all' ? undefined : statusFilter,
        rating: ratingFilter === 'all' ? undefined : ratingFilter,
      });
      setItems(result.items);
      setTotal(result.total);
      setTotalPages(Math.max(1, result.totalPages));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load the review queue');
    } finally {
      setLoaded(true);
    }
  }, [ontologyId, page, statusFilter, ratingFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const setReview = async (item: AnswerFeedbackQueueItem, reviewStatus: AnswerFeedbackReviewStatus) => {
    setBusyId(item.id);
    try {
      const updated = await updateAnswerFeedbackReview(ontologyId, item.id, reviewStatus);
      const next = { ...item, ...updated, reviewStatus };
      // An item that no longer matches the status filter leaves the list.
      setItems((list) =>
        statusFilter !== 'all' && statusFilter !== reviewStatus
          ? list.filter((i) => i.id !== item.id)
          : list.map((i) => (i.id === item.id ? next : i)),
      );
      if (statusFilter !== 'all' && statusFilter !== reviewStatus) setTotal((t) => Math.max(0, t - 1));
      onNotify?.(`Marked ${REVIEW_CHIP[reviewStatus].label.toLowerCase()}`, 'success');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Could not update the review', 'error');
    } finally {
      setBusyId(null);
    }
  };

  /** Reviews belong to the answer: every item of the same message shows the change. */
  const showReview = (messageId: string, review: AnswerReview | null) =>
    setItems((list) => list.map((i) => (i.messageId === messageId ? { ...i, review } : i)));

  // A save replaces the whole shared review, so the form starts from the latest one, not from the loaded list.
  const openRecord = async (item: AnswerFeedbackQueueItem) => {
    if (opening.current) return;
    opening.current = true;
    setOpeningId(item.id);
    try {
      const review = await getAnswerReview(ontologyId, item.messageId);
      showReview(item.messageId, review);
      setRecordFor({ ...item, review });
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Failed to open the review', 'error');
    } finally {
      opening.current = false;
      setOpeningId(null);
    }
  };

  const closeRecord = (message: string, messageId: string, review: AnswerReview | null) => {
    showReview(messageId, review);
    setRecordFor(null);
    onNotify?.(message, 'success');
  };

  /** An answer takes one verified query (#1062): every item of the same message stops offering the save. */
  const showVerified = (messageId: string) =>
    setItems((list) =>
      list.map((i) => (i.messageId === messageId ? { ...i, canSaveVerified: { allowed: false, reason: 'already_verified', sql: null } } : i)),
    );

  const handleSaveVerified = async (values: VerifiedQueryFormValues) => {
    const messageId = verifyFrom?.messageId ?? null;
    try {
      await createVerifiedQuery(ontologyId, {
        question: values.question,
        sql: values.sql,
        notes: values.notes || null,
        // The link by which the answer counts as verified (#1017).
        sourceMessageId: messageId,
        ...(values.sourceKey ? { sourceKey: values.sourceKey } : {}),
      });
    } catch (err) {
      // Someone saved one meanwhile; the dialog stays open and says so
      if (messageId && err instanceof ApiError && err.code === 'ANSWER_ALREADY_VERIFIED') showVerified(messageId);
      throw err;
    }
    if (messageId) showVerified(messageId);
    setVerifyFrom(null);
    onNotify?.('Verified query saved', 'success');
    onVerifiedQuerySaved?.();
  };

  const actions = (item: AnswerFeedbackQueueItem) => {
    const busy = busyId === item.id;
    return (
      <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        <Button component={RouterLink} to={ontologyAnswerPath(ontologyId, item.messageId)} size="small" startIcon={<OpenIcon />} sx={{ minHeight: { xs: 44, sm: 32 } }}>
          Open the answer
        </Button>
        <Button size="small" startIcon={<RecordIcon />} disabled={busy} aria-busy={openingId === item.id || undefined} onClick={() => void openRecord(item)} sx={{ minHeight: { xs: 44, sm: 32 } }}>
          {item.review ? 'Edit review' : 'Record the correct answer'}
        </Button>
        {item.canSaveVerified.allowed && (
          <Button size="small" startIcon={<VerifiedIcon />} disabled={busy} onClick={() => setVerifyFrom(item)} sx={{ minHeight: { xs: 44, sm: 32 } }}>
            Save as verified query
          </Button>
        )}
        {item.reviewStatus !== 'resolved' && (
          <Button size="small" disabled={busy} onClick={() => void setReview(item, 'resolved')} sx={{ minHeight: { xs: 44, sm: 32 } }}>
            Resolve
          </Button>
        )}
        {item.reviewStatus !== 'dismissed' && (
          <Button size="small" color="inherit" disabled={busy} onClick={() => void setReview(item, 'dismissed')} sx={{ minHeight: { xs: 44, sm: 32 } }}>
            Dismiss
          </Button>
        )}
        {(item.reviewStatus === 'resolved' || item.reviewStatus === 'dismissed') && (
          <Button size="small" color="inherit" disabled={busy} onClick={() => void setReview(item, 'open')} sx={{ minHeight: { xs: 44, sm: 32 } }}>
            Reopen
          </Button>
        )}
      </Box>
    );
  };

  const details = (item: AnswerFeedbackQueueItem) => {
    const evidence = evidenceText(item.evidenceSummary);
    return (
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
          {item.question || 'Question not available'}
        </Typography>
        {item.reason && (
          <Typography variant="caption" component="p" sx={{ mt: 0.5 }}>
            Reason: {REASON_LABEL[item.reason] ?? item.reason}
          </Typography>
        )}
        {item.comment && (
          <Typography variant="caption" component="p" color="text.secondary" sx={{ overflowWrap: 'anywhere', fontStyle: 'italic' }}>
            “{item.comment}”
          </Typography>
        )}
        {evidence && (
          <Typography variant="caption" component="p" color="text.secondary">
            {evidence}
          </Typography>
        )}
        {item.sql && (
          <Typography
            variant="caption"
            component="pre"
            sx={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', m: 0, mt: 0.5, color: 'text.secondary', maxHeight: 96, overflow: 'hidden' }}
          >
            {item.sql}
          </Typography>
        )}
        {item.review && <AnswerReviewSummary review={item.review} />}
      </Box>
    );
  };

  const columns: Column<AnswerFeedbackQueueItem>[] = [
    { key: 'status', header: 'Review', width: 150, render: (i) => <ReviewStatus status={i.reviewStatus} /> },
    { key: 'rating', header: 'Rating', width: 120, render: (i) => <Rating rating={i.rating} /> },
    { key: 'question', header: 'Question and feedback', grow: true, render: details },
    {
      key: 'created',
      header: 'Given',
      width: 170,
      render: (i) => (
        <Typography variant="caption" color="text.secondary">
          {givenLine(i)}
        </Typography>
      ),
    },
    { key: 'actions', header: 'Actions', align: 'right', width: 300, render: actions },
  ];

  const renderCard = (i: AnswerFeedbackQueueItem) => (
    <Card variant="outlined">
      <CardContent sx={{ pb: 1 }}>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
          <Rating rating={i.rating} />
          <ReviewStatus status={i.reviewStatus} />
        </Stack>
        {details(i)}
        <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
          {givenLine(i)}
        </Typography>
      </CardContent>
      <CardActions sx={{ justifyContent: 'flex-end', pt: 0 }}>{actions(i)}</CardActions>
    </Card>
  );

  const filtered = statusFilter !== 'all' || ratingFilter !== 'all';

  return (
    <Box>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ mb: 2, alignItems: { md: 'center' }, justifyContent: 'space-between' }}>
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 640 }}>
          Feedback people left on Data Agent answers over this ontology. You see the question, the SQL and the comment
          because you administer this ontology. Save a corrected answer as a verified query to improve similar answers.
        </Typography>
        <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
          <FormControl size="small" sx={{ minWidth: 150 }}>
            <InputLabel id="review-status-filter">Review</InputLabel>
            <Select
              labelId="review-status-filter"
              label="Review"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as StatusFilter);
                setPage(1);
              }}
            >
              <MenuItem value="open">Open</MenuItem>
              <MenuItem value="none">No review asked</MenuItem>
              <MenuItem value="resolved">Resolved</MenuItem>
              <MenuItem value="dismissed">Dismissed</MenuItem>
              <MenuItem value="all">All</MenuItem>
            </Select>
          </FormControl>
          <FormControl size="small" sx={{ minWidth: 140 }}>
            <InputLabel id="review-rating-filter">Rating</InputLabel>
            <Select
              labelId="review-rating-filter"
              label="Rating"
              value={ratingFilter}
              onChange={(e) => {
                setRatingFilter(e.target.value as RatingFilter);
                setPage(1);
              }}
            >
              <MenuItem value="all">All</MenuItem>
              <MenuItem value="down">Not right</MenuItem>
              <MenuItem value="up">Helpful</MenuItem>
            </Select>
          </FormControl>
        </Stack>
      </Stack>

      <ErrorBanner error={error} onRetry={() => void load()} />

      {!loaded ? (
        <ListSkeleton rows={3} />
      ) : items.length === 0 && !error ? (
        <EmptyState
          Icon={ReviewIcon}
          title={filtered ? 'Nothing matches these filters' : 'No feedback yet'}
          body={
            filtered
              ? 'Change the review or rating filter to see other feedback.'
              : 'When someone marks an answer “Not right” or asks for a review, it appears here.'
          }
        />
      ) : (
        <ResponsiveList
          aria-label="Answer feedback"
          items={items}
          columns={columns}
          renderCard={renderCard}
          getKey={(i) => i.id}
          getLabel={(i) => i.question ?? i.id}
          footer={
            <Stack direction="row" spacing={2} sx={{ alignItems: 'center', justifyContent: 'space-between', py: 1.5, px: { md: 2 } }}>
              <Typography variant="caption" color="text.secondary">
                {total} {total === 1 ? 'item' : 'items'}
              </Typography>
              {totalPages > 1 && <Pagination size="small" page={page} count={totalPages} onChange={(_e, p) => setPage(p)} />}
            </Stack>
          }
        />
      )}

      <VerifiedQueryDialog
        open={verifyFrom !== null}
        title="Save as verified query"
        initial={{ question: verifyFrom?.question ?? '', sql: verifyFrom?.canSaveVerified.sql ?? '', notes: '' }}
        onSubmit={handleSaveVerified}
        onClose={() => setVerifyFrom(null)}
        semanticModelId={semanticModelId}
      />
      {recordFor && (
        <AnswerReviewDialog
          key={recordFor.id}
          ontologyId={ontologyId}
          item={recordFor}
          onSaved={(review) => closeRecord('Review saved', recordFor.messageId, review)}
          onRemoved={() => closeRecord('Review removed', recordFor.messageId, null)}
          onClose={() => setRecordFor(null)}
        />
      )}
    </Box>
  );
}
