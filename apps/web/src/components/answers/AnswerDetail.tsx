// One answer of the Data Agent, for a person who is not in its chat (ANS.6,
// #977; docs/specs/ANSWERS.md, "Save as verified query"): the answer as the
// person saw it, its query, the conversation, the feedback, the run and the
// verified query. Two pages mount it: Administration > Answers, and the Review
// tab of an ontology for someone who only manages that ontology. The page gives
// the way back and the address of the other answers; nothing here links to
// Administration by itself. Nothing is logged.
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import FactCheckOutlinedIcon from '@mui/icons-material/FactCheckOutlined';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import QuestionAnswerOutlinedIcon from '@mui/icons-material/QuestionAnswerOutlined';
import ThumbDownOutlinedIcon from '@mui/icons-material/ThumbDownOutlined';
import ThumbUpOutlinedIcon from '@mui/icons-material/ThumbUpOutlined';
import VerifiedOutlinedIcon from '@mui/icons-material/VerifiedOutlined';
import { Alert, Box, Button, ButtonBase, Chip, Link, Paper, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { useItemAccess } from '../access/useItemAccess';
import { useAuth } from '../../contexts/AuthContext';
import { usePermissions } from '../../hooks/usePermissions';
import { getOntologyAnswer } from '../../services/answers';
import { getAnswerReview, getOntology } from '../../services/api';
import { downloadOntologyMessageDiagnostics } from '../../services/diagnostics';
import { ANSWER_OUTSIDE_HISTORY, hasErrorCode, hasErrorStatus } from '../../services/errorCodes';
import type { AnswerReview, Ontology } from '../../types';
import type { AnswerConversationItem, AnswerDetail as Detail, AnswerFeedbackEntry, CannotSaveReason } from '../../types/answers';
import { CardSkeleton, EmptyState, ErrorBanner, PageHeader, StatusChip, DateTime, RelativeTime } from '../../ui';
import { SqlBlock } from '../benchmarks/trial/SqlBlock';
import { ChatMessage } from '../data-agent/ChatMessage';
import { answerErrorText } from '../data-agent/answerError';
import { useSaveVerifiedQuery } from '../data-agent/useSaveVerifiedQuery';
import { finalSqlOf, verifiedQueryWarnings } from '../data-agent/verifiedQuery';
import { DiagnosticsDownloadMenu } from '../diagnostics/DiagnosticsDownloadMenu';
import { MODE_LABELS, OUTCOME_LABELS } from '../diagnostics/signals';
import { useDiagnosticsDownload } from '../diagnostics/useDiagnosticsDownload';
import { AnswerReviewDialog } from '../ontologies/AnswerReviewDialog';
import { AnswerReviewSummary } from '../ontologies/AnswerReviewSummary';
import { useSaveFeedback } from '../settings/useSaveFeedback';
import { durationText, NOT_RECORDED, OUTCOME_STATUS, personName, RATING_LABELS, REASON_LABELS, tokensText } from './format';
import { useUserNames } from './useUserNames';

export interface AnswerDetailProps {
  ontologyId: string;
  messageId: string;
  back: { to: string; label: string };
  /** The address of another answer of the chat, on the same route family. */
  pathOf: (messageId: string) => string;
  /** Router state carried to the other answers, so that the way back stays the same. */
  linkState?: unknown;
}

/** Why an answer cannot become a verified query, in words. */
const CANNOT_SAVE: Record<CannotSaveReason, string> = {
  not_finished: 'This answer did not finish, so its query cannot be saved.',
  verification_failed: 'The checks of this answer failed, so its query cannot be saved.',
  cross_connection: 'This answer joined data from several connections. No single query gives its result, so it cannot be saved.',
  no_sql: 'This answer ran no query, so there is nothing to save.',
  already_verified: 'A verified query was already saved from this answer.',
};

/**
 * The API's reason, put right where it does not fit the answer: a clarification
 * is no unfinished answer, and Deep research keeps its queries with its findings,
 * so "no query" is not true of it.
 */
function cannotSaveText({ summary, canSaveVerified }: Detail): string {
  const reason = canSaveVerified.reason ?? 'no_sql';
  // True of the answer whatever its outcome or mode (#1062)
  if (reason === 'already_verified') return CANNOT_SAVE.already_verified;
  if (summary.outcome === 'clarification') return 'Knecta asked a question back instead of answering, so there is no query to save.';
  if (summary.mode === 'deep_research' && reason === 'no_sql') {
    if (summary.outcome === 'error') return CANNOT_SAVE.not_finished;
    if (summary.outcome === 'cannot_answer') return 'Knecta could not answer this question, so there is no query to save.';
    return 'A Deep research report can rest on several queries, so there is no single query to save here.';
  }
  return CANNOT_SAVE[reason] ?? CANNOT_SAVE.no_sql;
}

function Section({ title, accent = false, children }: { title: string; accent?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <Paper variant="outlined" component="section" aria-labelledby={id} sx={{ p: { xs: 2, sm: 2.5 }, minWidth: 0, borderColor: accent ? 'secondary.main' : undefined }}>
      <Typography id={id} variant="overline" component="h2" color="text.secondary" sx={{ display: 'block', lineHeight: 1.6, mb: 1 }}>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

/** The page's sentence when the answer cannot be opened; null for a failure that a retry may solve. */
function closedText(error: unknown): { title: string; body: string } | null {
  if (hasErrorCode(error, ANSWER_OUTSIDE_HISTORY)) {
    return { title: 'This answer is older than the history', body: 'Answers are shown for a limited time. This one was given before that.' };
  }
  if (hasErrorStatus(error, 403)) {
    return { title: 'You cannot open this answer', body: 'You can open an answer of this ontology once someone gave feedback on it or reviewed it.' };
  }
  if (hasErrorStatus(error, 404)) {
    return { title: 'This answer is not available', body: 'It may have been deleted, or it is still being written.' };
  }
  return null;
}

function FeedbackEntry({ entry, names }: { entry: AnswerFeedbackEntry; names: ReadonlyMap<string, string> }) {
  const Icon = entry.rating === 'up' ? ThumbUpOutlinedIcon : ThumbDownOutlinedIcon;
  return (
    <Box component="li" sx={{ minWidth: 0 }}>
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
        <Box aria-hidden sx={{ display: 'flex', p: 1, borderRadius: '50%', bgcolor: 'action.hover', color: entry.rating === 'up' ? 'primary.main' : 'secondary.main' }}>
          <Icon fontSize="small" />
        </Box>
        <Box sx={{ minWidth: 0 }}>
          <Typography sx={{ fontWeight: 500 }}>{RATING_LABELS[entry.rating]}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {personName(entry, names)} · <RelativeTime value={entry.createdAt} />
          </Typography>
        </Box>
      </Stack>
      {entry.reason && (
        <Typography variant="body2" sx={{ mt: 1 }}>
          Reason: {REASON_LABELS[entry.reason] ?? entry.reason}
        </Typography>
      )}
      {entry.comment && (
        <Typography variant="body2" sx={{ mt: 0.5, fontStyle: 'italic', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          “{entry.comment}”
        </Typography>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
        {entry.reviewRequested ? 'Review asked' : 'No review asked'}
        {entry.reviewStatus === 'resolved' || entry.reviewStatus === 'dismissed' ? ` · ${entry.reviewStatus}` : ''}
      </Typography>
    </Box>
  );
}

const LIST = { listStyle: 'none', p: 0, m: 0 } as const;

function Conversation({ items, followUp, numbered, pathOf, linkState }: { items: AnswerConversationItem[]; followUp: boolean; numbered: boolean } & Pick<AnswerDetailProps, 'pathOf' | 'linkState'>) {
  return (
    <Stack component="ol" spacing={1} sx={LIST}>
      {items.map((item, i) => {
        const line = [item.current ? 'This answer' : (OUTCOME_LABELS[item.outcome] ?? item.outcome), item.rating ? `rated ${RATING_LABELS[item.rating].toLowerCase()}` : 'no rating'].join(' · ');
        const body = (
          <>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
              <Typography component="span" sx={{ overflowWrap: 'anywhere' }}>
                {numbered ? `${i + 1} · ` : ''}
                {item.question || 'Question not available'}
              </Typography>
              {item.current && followUp && <Chip size="small" variant="outlined" color="warning" label="Follow-up" />}
            </Box>
            <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
              {line}
            </Typography>
          </>
        );
        const box = { display: 'block', width: '100%', textAlign: 'left', px: 2, py: 1.25, border: 1, borderRadius: 1, minWidth: 0 } as const;
        return (
          <li key={item.messageId}>
            {item.current ? (
              <Box aria-current="page" sx={{ ...box, borderColor: 'primary.main', bgcolor: 'action.selected' }}>
                {body}
              </Box>
            ) : (
              <ButtonBase component={RouterLink} to={pathOf(item.messageId)} state={linkState} sx={{ ...box, borderColor: 'divider', '&:hover': { bgcolor: 'action.hover' }, '&.Mui-focusVisible': { borderColor: 'primary.main' } }}>
                {body}
              </ButtonBase>
            )}
          </li>
        );
      })}
    </Stack>
  );
}

function Fact({ label, value, caption }: { label: string; value: string; caption?: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography component="dt" variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography component="dd" sx={{ m: 0, overflowWrap: 'anywhere' }}>
        {value}
        {caption && (
          <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block' }}>
            {caption}
          </Typography>
        )}
      </Typography>
    </Box>
  );
}

function Run({ summary }: { summary: Detail['summary'] }) {
  const { tokens, models, model } = summary;
  return (
    <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 2 }}>
      <Fact label={models.length > 1 ? 'Models' : 'Model'} value={models.length > 0 ? models.join(', ') : (model ?? NOT_RECORDED)} />
      <Fact label="Duration" value={durationText(summary.durationMs)} />
      <Fact label="Tokens" value={tokensText(tokens?.total)} caption={tokens ? `${tokens.prompt.toLocaleString()} in · ${tokens.completion.toLocaleString()} out` : undefined} />
      <Fact label="Model calls" value={summary.llmCalls === null ? NOT_RECORDED : summary.llmCalls.toLocaleString()} />
      <Fact label="Mode" value={MODE_LABELS[summary.mode] ?? summary.mode} />
    </Box>
  );
}

function VerifiedCard({ detail, ontologyId, ontologyName, canWrite, onSave }: { detail: Detail; ontologyId: string; ontologyName: string | null; canWrite?: boolean; onSave: () => void }) {
  const { user } = useAuth();
  const { verifiedQuery: saved, summary, canSaveVerified: can } = detail;
  const link = (
    <Link component={RouterLink} to={`/ontologies/${encodeURIComponent(ontologyId)}?section=verified`} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' }, overflowWrap: 'anywhere' }}>
      {ontologyName ? `${ontologyName} › Verified queries` : 'Verified queries'}
    </Link>
  );

  if (saved?.status === 'active') {
    const by = saved.createdByUserId && saved.createdByUserId === user?.id ? 'you' : saved.createdByUserName;
    return (
      <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <Chip size="small" variant="outlined" color="success" label="Verified" />
          <Typography variant="body2">
            Saved{by ? ` by ${by}` : ''}, <RelativeTime value={saved.createdAt} />
          </Typography>
        </Box>
        {link}
      </Stack>
    );
  }
  if (saved) {
    return (
      <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Typography variant="body2">The verified query saved from this answer is disabled.</Typography>
        {link}
      </Stack>
    );
  }
  if (summary.verified === 'matched') {
    return (
      <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
        <Typography variant="body2">This answer used a verified query.</Typography>
        {link}
      </Stack>
    );
  }
  // `allowed` speaks of the answer only; whether this person may save is their permission
  if (!can.allowed || !can.sql) {
    return <Typography variant="body2">{cannotSaveText(detail)}</Typography>;
  }
  // The access is still being read
  if (canWrite === undefined) return <CardSkeleton />;
  if (!canWrite) {
    return <Typography variant="body2">You need permission to manage this ontology.</Typography>;
  }
  return (
    <Stack spacing={1.5}>
      <Typography variant="body2">Not verified yet. Save it, and Knecta uses this question and query as an example for similar questions.</Typography>
      {verifiedQueryWarnings({ question: detail.question ?? '', sql: can.sql, followUp: summary.followUp }).map((warning) => (
        <Alert key={warning} severity="warning" variant="outlined">
          {warning}
        </Alert>
      ))}
      <Button variant="contained" startIcon={<VerifiedOutlinedIcon />} onClick={onSave} sx={{ minHeight: 44 }}>
        Save as verified query
      </Button>
      <Typography variant="body2" color="text.secondary">
        You can edit the question and query first. Knecta checks that the query is read-only and test-runs it before saving.
      </Typography>
    </Stack>
  );
}

const MENU_ID = 'answer-diagnostics-menu';
const FORMATS = ['json', 'md'] as const;

/** For administrator access (`fullAccess`): the bundle of one answer, whoever asked. */
function DownloadDiagnostics({ ontologyId, messageId }: { ontologyId: string; messageId: string }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { run, busy, feedback } = useDiagnosticsDownload();
  return (
    <>
      <Button
        variant="outlined"
        startIcon={<FileDownloadOutlinedIcon />}
        endIcon={<ArrowDropDownIcon />}
        aria-haspopup="menu"
        aria-controls={anchor ? MENU_ID : undefined}
        aria-expanded={anchor ? 'true' : undefined}
        onClick={(e) => setAnchor(e.currentTarget)}
        disabled={busy}
        sx={{ minHeight: 44 }}
      >
        Download diagnostics
      </Button>
      <DiagnosticsDownloadMenu
        id={MENU_ID}
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
        formats={FORMATS}
        onDownload={(format, level) => void run(() => downloadOntologyMessageDiagnostics(ontologyId, messageId, format, level))}
      />
      {feedback}
    </>
  );
}

/** Mount with a `key` of the two ids: another answer is another page. */
export function AnswerDetail({ ontologyId, messageId, back, pathOf, linkState }: AnswerDetailProps) {
  const { user } = useAuth();
  const { hasPermission } = usePermissions();
  const names = useUserNames();
  const canReadOntology = hasPermission('ontologies:read');

  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** Undefined while it is read; null when that failed or is not needed. */
  const [ontology, setOntology] = useState<Ontology | null | undefined>(canReadOntology ? undefined : null);
  const canWrite = useItemAccess('ontology', ontology).canEdit;
  /** The latest review, read when the dialog opens; null while it is closed. */
  const [recording, setRecording] = useState<{ review: AnswerReview | null } | null>(null);
  const [openingReview, setOpeningReview] = useState(false);
  const { succeed, fail, feedback: notices } = useSaveFeedback();
  const request = useRef(0);

  const load = useCallback(async () => {
    const mine = ++request.current;
    setError(null);
    try {
      const next = await getOntologyAnswer(ontologyId, messageId);
      if (mine === request.current) setDetail(next);
    } catch (err) {
      if (mine === request.current) setError(err);
    }
  }, [ontologyId, messageId]);

  useEffect(() => {
    void load();
    return () => {
      request.current += 1;
    };
  }, [load]);

  // The name and the model only label things: the page works without them
  useEffect(() => {
    if (!canReadOntology) return;
    let cancelled = false;
    getOntology(ontologyId)
      .then((found) => {
        if (!cancelled) setOntology(found);
      })
      .catch(() => {
        if (!cancelled) setOntology(null);
      });
    return () => {
      cancelled = true;
    };
  }, [ontologyId, canReadOntology]);

  const followUp = detail?.summary.followUp ?? false;
  const saveVerified = useSaveVerifiedQuery({
    ontologyId,
    semanticModelId: ontology?.semanticModelId,
    warningsFor: (pair) => verifiedQueryWarnings({ ...pair, followUp }),
    onSaved: (saved) => {
      // Shown at once, so that a failed refresh does not offer to save it again
      setDetail((d) => d && { ...d, verifiedQuery: { id: saved.id, status: 'active', createdAt: saved.createdAt, createdByUserId: user?.id ?? null, createdByUserName: user?.displayName ?? null } });
      void load();
    },
    // Someone else saved one meanwhile: the page reads the answer again and shows it
    onAlreadyVerified: () => void load(),
  });

  // A save replaces the whole shared review, so the form starts from the latest one
  const openReview = async () => {
    if (openingReview) return;
    setOpeningReview(true);
    try {
      setRecording({ review: await getAnswerReview(ontologyId, messageId) });
    } catch (err) {
      fail(err, 'Failed to open the review');
    } finally {
      setOpeningReview(false);
    }
  };
  const closeReview = (message: string) => {
    setRecording(null);
    succeed(message);
    void load();
  };

  if (!detail) {
    const closed = error ? closedText(error) : null;
    return (
      <>
        <PageHeader title="Answer" variant="h5" back={back} />
        {closed ? (
          <EmptyState Icon={hasErrorStatus(error, 403) ? LockOutlinedIcon : QuestionAnswerOutlinedIcon} title={closed.title} body={closed.body} />
        ) : error ? (
          <ErrorBanner error={error instanceof Error ? error.message : 'Could not load the answer'} onRetry={() => void load()} />
        ) : (
          <Stack spacing={2} aria-busy="true" aria-label="Loading the answer">
            <CardSkeleton />
            <CardSkeleton />
          </Stack>
        )}
      </>
    );
  }

  const { summary, message, feedback, review, conversation, fullAccess } = detail;
  const sql = detail.canSaveVerified.sql ?? finalSqlOf(message);
  const failure = summary.outcome === 'error' ? (answerErrorText(message.metadata?.error) ?? 'The answer ended with an error.') : null;
  // The API takes a review only for an answer that has feedback or a review
  const canRecord = canWrite && (feedback.length > 0 || review !== null);
  const facts: [key: string, fact: ReactNode][] = [
    ['by', `Asked by ${personName(summary, names)}`],
    ['at', <DateTime key="at" value={summary.createdAt} />],
    ['mode', MODE_LABELS[summary.mode] ?? summary.mode],
    ...(ontology ? [['ontology', `Ontology: ${ontology.name}`] as [string, ReactNode]] : []),
  ];

  return (
    <>
      <PageHeader title={detail.question || 'Question not available'} variant="h5" back={back}>
        <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', columnGap: 2.5, rowGap: 0.25 }}>
          {facts.map(([key, fact]) => (
            <Typography key={key} variant="body2" color="text.secondary" component="span" sx={{ overflowWrap: 'anywhere' }}>
              {fact}
            </Typography>
          ))}
        </Stack>
      </PageHeader>
      <ErrorBanner error={error ? `This page could not be refreshed. ${error instanceof Error ? error.message : ''}`.trim() : null} onRetry={() => void load()} />

      <Box data-testid="answer-layout" sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 2.4fr) minmax(260px, 1fr)' }, gap: 2, alignItems: 'start' }}>
        <Stack spacing={2} sx={{ minWidth: 0 }}>
          <Section title="Answer">
            {failure && (
              <Alert severity="error" variant="outlined" sx={{ mb: message.content ? 2 : 0 }}>
                {failure}
              </Alert>
            )}
            {(message.content || !failure) && <ChatMessage message={message} readOnly ontologyId={canReadOntology ? ontologyId : undefined} />}
          </Section>
          <Section title="Query">
            {sql ? (
              <SqlBlock code={sql} label="query" />
            ) : (
              <Typography variant="body2" color="text.secondary">
                This answer ran no query.
              </Typography>
            )}
          </Section>
          <Section title={fullAccess ? `Conversation · ${conversation.length} ${conversation.length === 1 ? 'question' : 'questions'}` : 'Conversation'}>
            <Conversation items={conversation} followUp={followUp} numbered={fullAccess} pathOf={pathOf} linkState={linkState} />
            {!fullAccess && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                Only answers with feedback or a review are listed.
              </Typography>
            )}
          </Section>
        </Stack>

        <Stack spacing={2} sx={{ minWidth: 0 }}>
          <Section title="Feedback">
            {feedback.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                No feedback yet
              </Typography>
            ) : (
              <Stack component="ul" spacing={2} sx={LIST}>
                {feedback.map((entry) => (
                  <FeedbackEntry key={entry.userId} entry={entry} names={names} />
                ))}
              </Stack>
            )}
            {review && <AnswerReviewSummary review={review} />}
          </Section>
          <Section title="Verified query" accent>
            <VerifiedCard
              canWrite={ontology === undefined ? undefined : canWrite}
              detail={detail}
              ontologyId={ontologyId}
              ontologyName={ontology?.name ?? null}
              onSave={() => saveVerified.open({ messageId, question: detail.question ?? '', sql: detail.canSaveVerified.sql ?? '' })}
            />
          </Section>
          <Section title="Run">
            {summary.outcome !== 'answer' && (
              <Box sx={{ mb: 1.5 }}>
                <StatusChip status={OUTCOME_STATUS[summary.outcome] ?? summary.outcome} label={OUTCOME_LABELS[summary.outcome]} />
              </Box>
            )}
            <Run summary={summary} />
          </Section>
          <Section title="More">
            <Stack spacing={1}>
              {canRecord && (
                <Button variant="outlined" startIcon={<FactCheckOutlinedIcon />} aria-busy={openingReview || undefined} onClick={() => void openReview()} sx={{ minHeight: 44 }}>
                  {review ? 'Edit review' : 'Record the correct answer'}
                </Button>
              )}
              {fullAccess && <DownloadDiagnostics ontologyId={ontologyId} messageId={messageId} />}
              {canWrite && !canRecord && (
                <Typography variant="body2" color="text.secondary">
                  The correct answer can be recorded once the answer has feedback.
                </Typography>
              )}
              <Typography variant="body2" color="text.secondary">
                Opening this answer is recorded in the audit log.
              </Typography>
            </Stack>
          </Section>
        </Stack>
      </Box>

      {saveVerified.element}
      {notices}
      {recording && (
        <AnswerReviewDialog
          ontologyId={ontologyId}
          item={{ messageId, question: detail.question, sql, review: recording.review, tracesPurged: false }}
          onSaved={() => closeReview('Review saved')}
          onRemoved={() => closeReview('Review removed')}
          onClose={() => setRecording(null)}
        />
      )}
    </>
  );
}
