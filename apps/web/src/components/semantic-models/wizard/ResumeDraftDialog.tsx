/** Offered when "New semantic model" opens and the person has unfinished ones (#1340). */
import { useId, useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, FormControlLabel, Radio, RadioGroup, Typography } from '@mui/material';
import type { ModelDraftSummary } from '../../../services/semanticModelDrafts';
import { RelativeTime } from '../../../ui';

const counted = (v: number, word: string) => `${v.toLocaleString('en-US')} ${word}${v === 1 ? '' : 's'}`;

function DraftFacts({ draft }: { draft: ModelDraftSummary }) {
  const facts = [draft.tables > 0 && counted(draft.tables, 'table'), draft.files > 0 && counted(draft.files, 'file')].filter(Boolean);
  return (
    <>
      <Typography component="span" sx={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>
        {draft.name || 'Without a name'}
      </Typography>
      <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block' }}>
        {facts.map((fact) => `${fact} · `).join('')}
        changed <RelativeTime value={draft.updatedAt} interactive={false} />
      </Typography>
    </>
  );
}

export interface ResumeDraftDialogProps {
  /** At least one, the last changed first. */
  drafts: readonly ModelDraftSummary[];
  onContinue: (draftId: string) => void;
  onStartAgain: () => void;
}

export function ResumeDraftDialog({ drafts, onContinue, onStartAgain }: ResumeDraftDialogProps) {
  const [chosen, setChosen] = useState(drafts[0].id);
  const title = useId();
  const text = useId();
  const one = drafts.length === 1;
  return (
    <Dialog open onClose={onStartAgain} fullWidth maxWidth="xs" aria-labelledby={title} aria-describedby={text}>
      <DialogTitle id={title}>{one ? 'You have an unfinished model' : `You have ${drafts.length} unfinished models`}</DialogTitle>
      <DialogContent>
        {one ? (
          <DraftFacts draft={drafts[0]} />
        ) : (
          <RadioGroup aria-label="Drafts" value={chosen} onChange={(e) => setChosen(e.target.value)}>
            {drafts.map((draft) => (
              <FormControlLabel key={draft.id} value={draft.id} control={<Radio />} label={<DraftFacts draft={draft} />} sx={{ minHeight: 56, mr: 0, alignItems: 'center' }} />
            ))}
          </RadioGroup>
        )}
        <DialogContentText id={text} variant="body2" sx={{ mt: 2 }}>
          If you start again, {one ? 'this draft stays' : 'your drafts stay'} here. A draft is deleted 7 days after its last change.
        </DialogContentText>
      </DialogContent>
      <DialogActions sx={{ flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1, px: 3, pb: 2, '& > .MuiButton-root': { minHeight: 44, m: 0, width: { xs: '100%', sm: 'auto' } } }}>
        <Button onClick={onStartAgain}>Start again</Button>
        <Button variant="contained" autoFocus onClick={() => onContinue(chosen)}>
          Continue your draft
        </Button>
      </DialogActions>
    </Dialog>
  );
}
