import { useEffect, useId, useState, type ReactNode } from 'react';
import {
  Box,
  Button,
  Checkbox,
  Collapse,
  FormControl,
  IconButton,
  FormControlLabel,
  FormLabel,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  RateReviewOutlined as ReviewIcon,
  ThumbDownOutlined as ThumbDownIcon,
  ThumbUpOutlined as ThumbUpIcon,
} from '@mui/icons-material';
import { deleteAnswerFeedback, putAnswerFeedback } from '../../services/api';
import type { AnswerFeedbackRating, AnswerFeedbackReason } from '../../types';

/** The current user's feedback on one answer, as the message carries it. */
export interface AnswerFeedbackValue {
  rating: AnswerFeedbackRating;
  reason?: AnswerFeedbackReason | null;
  reviewRequested?: boolean;
}

export interface AnswerFeedbackProps {
  chatId: string;
  messageId: string;
  /** What the user said before (`message.feedback`), or nothing. */
  initial?: AnswerFeedbackValue | null;
  /**
   * Inside the answer card's status row (DA4.21): no divider or margin of its
   * own, and 44 px icon buttons with their names as tooltips, so the row stays
   * on one line where it fits. The form opens below the buttons.
   */
  inline?: boolean;
}

export const FEEDBACK_REASONS: { value: AnswerFeedbackReason; label: string }[] = [
  { value: 'wrong_number', label: 'A number is wrong' },
  { value: 'wrong_data', label: 'It used the wrong data' },
  { value: 'misunderstood', label: 'It misunderstood the question' },
  { value: 'incomplete', label: 'The answer is incomplete' },
  { value: 'other', label: 'Something else' },
];

export const COMMENT_MAX = 1000;

const BUTTON_SX = { minHeight: { xs: 44, sm: 32 }, textTransform: 'none' } as const;
const ICON_BUTTON_SX = { width: 44, height: 44 } as const;

interface FeedbackButtonProps {
  inline: boolean;
  label: string;
  icon: ReactNode;
  active: boolean;
  disabled: boolean;
  onClick: () => void;
  expanded?: boolean;
  controls?: string;
}

/** One feedback action: a labelled button, or in the inline row a 44 px icon button with the same name. */
function FeedbackButton({ inline, label, icon, active, disabled, onClick, expanded, controls }: FeedbackButtonProps) {
  const aria = {
    'aria-pressed': active,
    ...(expanded !== undefined ? { 'aria-expanded': expanded, 'aria-controls': controls } : {}),
  };
  if (inline) {
    return (
      <Tooltip title={label}>
        <span>
          <IconButton
            aria-label={label}
            {...aria}
            color={active ? 'primary' : 'default'}
            disabled={disabled}
            onClick={onClick}
            sx={{ ...ICON_BUTTON_SX, ...(active ? { bgcolor: 'action.selected' } : {}) }}
          >
            {icon}
          </IconButton>
        </span>
      </Tooltip>
    );
  }
  return (
    <Button
      size="small"
      variant={active ? 'contained' : 'outlined'}
      color={active ? 'primary' : 'inherit'}
      startIcon={icon}
      {...aria}
      disabled={disabled}
      onClick={onClick}
      sx={BUTTON_SX}
    >
      {label}
    </Button>
  );
}

/**
 * The feedback row at the foot of a completed answer (DA4.18): "Helpful",
 * "Not right" and "Request review". "Not right" and "Request review" open a
 * small form: a reason, an optional comment and "Ask for a review". The
 * feedback is the signed-in owner's own; reviewers see it in the ontology's
 * Review tab. Clicking "Helpful" again, or "Remove feedback" in the form,
 * removes it.
 */
export function AnswerFeedback({ chatId, messageId, initial = null, inline = false }: AnswerFeedbackProps) {
  const formId = useId();
  const [saved, setSaved] = useState<AnswerFeedbackValue | null>(initial);
  const [formOpen, setFormOpen] = useState(false);
  const [rating, setRating] = useState<AnswerFeedbackRating>('down');
  const [reason, setReason] = useState<AnswerFeedbackReason>('wrong_number');
  const [comment, setComment] = useState('');
  const [reviewRequested, setReviewRequested] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Another message (or a reload) brings its own feedback.
  useEffect(() => {
    setSaved(initial);
    setFormOpen(false);
    setError(null);
    setNotice(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageId]);

  const send = async (next: AnswerFeedbackValue & { comment?: string }) => {
    setSaving(true);
    setError(null);
    try {
      await putAnswerFeedback(chatId, messageId, {
        rating: next.rating,
        ...(next.rating === 'down' && next.reason ? { reason: next.reason } : {}),
        // A comment goes with "Not right" only (the API refuses one on "Helpful").
        ...(next.rating === 'down' && next.comment ? { comment: next.comment } : {}),
        reviewRequested: Boolean(next.reviewRequested),
      });
      setSaved({ rating: next.rating, reason: next.rating === 'down' ? next.reason ?? null : null, reviewRequested: Boolean(next.reviewRequested) });
      setFormOpen(false);
      setNotice(next.reviewRequested ? 'Thanks. A reviewer will look at this answer.' : 'Thanks for the feedback.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the feedback');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setSaving(true);
    setError(null);
    try {
      await deleteAnswerFeedback(chatId, messageId);
      setSaved(null);
      setFormOpen(false);
      setNotice('Feedback removed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove the feedback');
    } finally {
      setSaving(false);
    }
  };

  const openForm = (withReview: boolean) => {
    const nextRating: AnswerFeedbackRating = withReview && saved?.rating === 'up' ? 'up' : 'down';
    setRating(nextRating);
    setReason(saved?.reason ?? 'wrong_number');
    setComment('');
    setReviewRequested(withReview || Boolean(saved?.reviewRequested));
    setNotice(null);
    setFormOpen(true);
  };

  const handleHelpful = () => {
    if (saved?.rating === 'up') void remove();
    else void send({ rating: 'up', reviewRequested: false });
  };

  const handleNotRight = () => openForm(false);

  const isUp = saved?.rating === 'up';
  const isDown = saved?.rating === 'down';

  return (
    // Clicks here must not select the message in the chat list.
    <Box
      data-testid="answer-feedback"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      data-variant={inline ? 'inline' : undefined}
      sx={
        inline
          ? { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', width: { xs: '100%', sm: 'auto' } }
          : { mt: 1.5, pt: 1, borderTop: 1, borderColor: 'divider' }
      }
    >
      <Stack
        direction="row"
        spacing={inline ? 0.5 : 1}
        useFlexGap
        sx={{ flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end' }}
        role="group"
        aria-label="Feedback on this answer"
      >
        <FeedbackButton
          inline={inline}
          label="Helpful"
          icon={<ThumbUpIcon fontSize={inline ? 'small' : undefined} />}
          active={isUp}
          disabled={saving}
          onClick={handleHelpful}
        />
        <FeedbackButton
          inline={inline}
          label="Not right"
          icon={<ThumbDownIcon fontSize={inline ? 'small' : undefined} />}
          active={isDown}
          expanded={formOpen}
          controls={formId}
          disabled={saving}
          onClick={handleNotRight}
        />
        <FeedbackButton
          inline={inline}
          label={saved?.reviewRequested ? 'Review requested' : 'Request review'}
          icon={<ReviewIcon fontSize={inline ? 'small' : undefined} />}
          active={Boolean(saved?.reviewRequested)}
          disabled={saving}
          onClick={() => openForm(true)}
        />
      </Stack>

      {(notice || error) && !formOpen && (
        <Typography
          variant="caption"
          component="p"
          role={error ? 'alert' : 'status'}
          color={error ? 'error' : 'text.secondary'}
          sx={{ mt: 0.75, textAlign: 'right' }}
        >
          {error ?? notice}
        </Typography>
      )}

      <Collapse in={formOpen} unmountOnExit sx={inline ? { width: { xs: '100%', sm: 420 }, maxWidth: '100%' } : undefined}>
        <Box
          id={formId}
          component="form"
          aria-label={rating === 'down' ? 'What is not right' : 'Request a review'}
          onSubmit={(e) => {
            e.preventDefault();
            void send({ rating, reason, comment: comment.trim(), reviewRequested });
          }}
          sx={{ mt: 1.5, p: 1.5, borderRadius: 1, bgcolor: 'action.hover' }}
        >
          {rating === 'down' && (
            <FormControl component="fieldset" sx={{ mb: 1 }}>
              <FormLabel component="legend" sx={{ typography: 'body2', fontWeight: 600, color: 'text.primary' }}>
                What is not right?
              </FormLabel>
              <RadioGroup value={reason} onChange={(e) => setReason(e.target.value as AnswerFeedbackReason)}>
                {FEEDBACK_REASONS.map((r) => (
                  <FormControlLabel
                    key={r.value}
                    value={r.value}
                    control={<Radio size="small" />}
                    label={<Typography variant="body2">{r.label}</Typography>}
                  />
                ))}
              </RadioGroup>
            </FormControl>
          )}
          {rating === 'down' && (
            <TextField
              label="Comment (optional)"
              value={comment}
              onChange={(e) => setComment(e.target.value.slice(0, COMMENT_MAX))}
              fullWidth
              multiline
              minRows={2}
              size="small"
              inputProps={{ maxLength: COMMENT_MAX }}
              helperText={`${comment.length} / ${COMMENT_MAX}. Reviewers of this ontology can read it.`}
            />
          )}
          {rating === 'up' && (
            <Typography variant="body2" color="text.secondary">
              You marked this answer helpful. A reviewer of this ontology can check it and save it as a verified query.
            </Typography>
          )}
          <FormControlLabel
            sx={{ mt: 0.5 }}
            control={<Checkbox checked={reviewRequested} onChange={(e) => setReviewRequested(e.target.checked)} />}
            label={<Typography variant="body2">Ask for a review</Typography>}
          />
          {error && (
            <Typography variant="caption" component="p" role="alert" color="error">
              {error}
            </Typography>
          )}
          <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end', mt: 1 }}>
            {saved && (
              <Button color="inherit" onClick={() => void remove()} disabled={saving} sx={{ ...BUTTON_SX, mr: 'auto' }}>
                Remove feedback
              </Button>
            )}
            <Button onClick={() => setFormOpen(false)} disabled={saving} sx={BUTTON_SX}>
              Cancel
            </Button>
            <Button type="submit" variant="contained" disabled={saving} sx={BUTTON_SX}>
              {saving ? 'Sending…' : 'Send feedback'}
            </Button>
          </Stack>
        </Box>
      </Collapse>
    </Box>
  );
}

/** The user's own rating as text, with nothing to press: what is left of the row while feedback is switched off (ANS.9). */
export function GivenFeedback({ feedback }: { feedback: AnswerFeedbackValue }) {
  const up = feedback.rating === 'up';
  const Icon = up ? ThumbUpIcon : ThumbDownIcon;
  const reason = up ? undefined : FEEDBACK_REASONS.find((r) => r.value === feedback.reason)?.label;
  const said = [`Your rating: ${up ? 'Helpful' : 'Not right'}`, reason, feedback.reviewRequested ? 'Review requested' : undefined].filter(Boolean);
  return (
    <Stack direction="row" spacing={0.75} data-testid="given-feedback" sx={{ alignItems: 'center', justifyContent: 'flex-end', minHeight: 32, ml: 'auto', color: 'text.secondary' }}>
      <Icon aria-hidden fontSize="small" />
      <Typography variant="body2">{said.join(' · ')}</Typography>
    </Stack>
  );
}
