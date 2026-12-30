/**
 * The side panel of one relationship (SMQ.13, mock 3): the join, cardinality,
 * how it was found, the proof list run against the warehouse, a plain
 * sentence that explains the verdict, the note for AI (`ai_context`), and
 * Accept, Reject, Reopen (SMS.7), Edit and "Run the proof again". A relationship
 * whose proof failed cannot be accepted (409 `RELATIONSHIP_NOT_PROVEN`), so its
 * Accept is off and the verdict says why. Write buttons only with
 * `semantic_models:write`. Beside the list from `md` up, a full-screen drawer
 * on a phone.
 */
import { useId } from 'react';
import { Box, Button, Chip, CircularProgress, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import {
  CheckCircleOutline as PassedIcon,
  Close as CloseIcon,
  ErrorOutline as FailedIcon,
  Block as RejectedIcon,
  HelpOutline as NotProvenIcon,
  HourglassEmpty as WaitingIcon,
  RemoveCircleOutline as NotCheckedIcon,
} from '@mui/icons-material';
import type { CheckStatus, ModelElement, ReviewStatus } from '../../../services/semanticModelElements';
import { AcrossConnectionsChip } from '../AcrossConnectionsChip';
import { WarehouseAction } from '../../access/WarehouseAccess';
import { isCrossSource } from './crossSourceProof';
import { CheckOutcome, CodeText, PanelField, PanelStatus, ReopenButton } from './ReviewParts';
import { cardinalityLabel, foundLabel, joinConditions, proofSteps, relationshipStatus, relationshipVerdict, relationshipEvidence } from './relationshipEvidence';
import { WhereFrom } from './WhereFrom';

export interface RelationshipPanelProps {
  modelId: string;
  relationship: ModelElement;
  canWrite: boolean;
  /** A write is in flight: the buttons wait. */
  busy?: boolean;
  /** The proof is running again. */
  rechecking?: boolean;
  onAccept: () => void;
  onReject: () => void;
  /** SMS.7: back to "needs review"; shown for an accepted or rejected relationship. */
  onReopen?: () => void;
  onEdit: () => void;
  onRecheck: () => void;
  /** The proof cannot run: no access to a connection of the two datasets. */
  recheckBlocked?: boolean;
  onClose: () => void;
  headingId?: string;
  /** The two datasets are in different connections (#646). */
  acrossConnections?: boolean;
  /** SMQ.16: the "New version available" notice, when a regenerated version waits. */
  proposalSlot?: React.ReactNode;
  /** #1174: "History of this relationship". */
  historySlot?: React.ReactNode;
}

/** The status of a relationship as a chip: words and an icon, coloured from the theme. */
export function RelationshipStatusChip({ reviewStatus, checkStatus }: { reviewStatus: ReviewStatus; checkStatus: CheckStatus }) {
  const chip = relationshipStatus(reviewStatus, checkStatus);
  const Icon =
    reviewStatus === 'accepted'
      ? PassedIcon
      : reviewStatus === 'rejected'
        ? checkStatus === 'failed'
          ? FailedIcon
          : RejectedIcon
        : checkStatus === 'inconclusive'
          ? NotProvenIcon
          : checkStatus === 'failed'
            ? FailedIcon
            : checkStatus === 'not_checked'
              ? NotCheckedIcon
              : WaitingIcon;
  return <Chip size="small" color={chip.color} icon={<Icon aria-hidden />} label={chip.label} data-review={reviewStatus} data-check={checkStatus} sx={{ maxWidth: '100%' }} />;
}

/** "orders to stores". */
export function relationshipTitle(r: Pick<ModelElement, 'summary' | 'name'>): string {
  return r.summary.from && r.summary.to ? `${r.summary.from} to ${r.summary.to}` : r.name;
}

export function RelationshipPanel({ modelId, relationship: r, canWrite, busy = false, rechecking = false, onAccept, onReject, onReopen, onEdit, onRecheck, recheckBlocked = false, onClose, headingId, acrossConnections = false, proposalSlot, historySlot }: RelationshipPanelProps) {
  const steps = proofSteps(r);
  const ev = relationshipEvidence(r);
  const notInModel = !r.inModel;
  const notProven = r.checkStatus === 'failed';
  const verdictId = useId();

  return (
    <Stack spacing={2} sx={{ p: { xs: 2, sm: 2.5 }, minWidth: 0 }} aria-busy={rechecking}>
      <Box sx={{ display: 'flex', flexWrap: { xs: 'wrap', sm: 'nowrap' }, gap: 1, alignItems: 'flex-start' }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <Typography id={headingId} variant="h6" component="h2" sx={{ overflowWrap: 'anywhere' }}>
            {relationshipTitle(r)}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
            {r.name}
          </Typography>
        </Box>
        <PanelStatus>
          <RelationshipStatusChip reviewStatus={r.reviewStatus} checkStatus={r.checkStatus} />
        </PanelStatus>
        <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44, mt: -1, mr: -1 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      {acrossConnections && (
        <Box>
          <AcrossConnectionsChip />
        </Box>
      )}
      {proposalSlot}

      <PanelField label={<>Join (Ossie <code>from_columns</code>, <code>to_columns</code>)</>}>
        <CodeText block>{joinConditions(r).join('\nAND ') || 'No columns'}</CodeText>
      </PanelField>

      <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2 }}>
        <PanelField label="Cardinality">
          <Typography variant="body2">{cardinalityLabel(r)}</Typography>
        </PanelField>
        <PanelField label="How it was found">
          <Typography variant="body2">{foundLabel(r)}</Typography>
        </PanelField>
      </Box>

      <PanelField label={isCrossSource(ev) ? 'Proof, on samples of the keys compared in DuckDB' : 'Proof, run against the warehouse'}>
        {r.checkStatus === 'not_checked' && !ev.containment && typeof ev.sampledKeys !== 'number' ? (
          <Typography variant="body2" color="text.secondary">
            {ev.joinEdited ? 'Not checked since the join was edited.' : 'Not checked yet.'}
          </Typography>
        ) : (
          <Box component="ul" aria-label="Proof" sx={{ listStyle: 'none', p: 0, m: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            {steps.map((s) => (
              <Box component="li" key={s.id} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1.5 }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {s.label}
                  </Typography>
                  {s.outcome.kind === 'check' && s.outcome.note && (
                    <Typography variant="caption" component="p" color="text.secondary" sx={{ lineHeight: 1.4 }}>
                      {s.outcome.note}
                    </Typography>
                  )}
                </Box>
                {s.outcome.kind === 'check' ? (
                  <CheckOutcome status={s.outcome.status} />
                ) : (
                  <Typography variant="body2" sx={{ fontWeight: 600, flexShrink: isCrossSource(ev) ? 1 : 0, textAlign: 'right', color: s.outcome.text === 'Not run' ? 'text.secondary' : 'text.primary' }}>
                    {s.outcome.text}
                  </Typography>
                )}
              </Box>
            ))}
          </Box>
        )}
      </PanelField>

      <Box id={verdictId} role="note" data-reason={r.reasonCode ?? undefined} sx={{ bgcolor: 'action.hover', border: 1, borderColor: 'divider', borderRadius: 1, px: 1.5, py: 1 }}>
        <Typography variant="body2">{relationshipVerdict(r)}</Typography>
      </Box>

      <PanelField label={<>Note for AI (Ossie <code>ai_context</code>)</>}>
        <Typography variant="body2" color={r.summary.note ? 'text.primary' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
          {r.summary.note ?? 'None'}
        </Typography>
      </PanelField>

      <WhereFrom modelId={modelId} element={r} />

      {canWrite && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
          {r.reviewStatus !== 'accepted' && (
            <Button variant="contained" onClick={onAccept} disabled={busy || rechecking || notProven} aria-describedby={notProven ? verdictId : undefined}>
              Accept
            </Button>
          )}
          {r.reviewStatus !== 'rejected' && (
            <Button variant="outlined" color="error" onClick={onReject} disabled={busy || rechecking}>
              Reject
            </Button>
          )}
          {onReopen && <ReopenButton reviewStatus={r.reviewStatus} onClick={onReopen} disabled={busy || rechecking} />}
          <WarehouseAction blocked={recheckBlocked}>
            <Button
              variant="outlined"
              onClick={onRecheck}
              disabled={busy || rechecking}
              startIcon={rechecking ? <CircularProgress size={16} aria-hidden /> : undefined}
            >
              {rechecking ? 'Running the proof…' : 'Run the proof again'}
            </Button>
          </WarehouseAction>
          <Tooltip title={notInModel ? 'A rejected relationship is not in the model. Reopen it before editing.' : ''}>
            <span>
              <Button variant="outlined" onClick={onEdit} disabled={busy || rechecking || notInModel}>
                Edit
              </Button>
            </span>
          </Tooltip>
        </Box>
      )}
      {historySlot}
    </Stack>
  );
}
