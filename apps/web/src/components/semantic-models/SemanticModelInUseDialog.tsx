import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Link, List, ListItem, Typography } from '@mui/material';
import { useId } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { hasErrorCode } from '../../services/errorCodes';
import type { SemanticModelInUseDetails } from '../../types';

/** What a refused delete (409 `SEMANTIC_MODEL_IN_USE`) says uses the model; null for any other error. */
export function semanticModelInUseOntologies(err: unknown): SemanticModelInUseDetails['ontologies'] | null {
  if (!hasErrorCode(err, 'SEMANTIC_MODEL_IN_USE')) return null;
  return (err as { details?: Partial<SemanticModelInUseDetails> }).details?.ontologies ?? [];
}

/** What the confirmation of a semantic model's deletion says goes with it. */
export const deleteModelBody = (name: string): string =>
  `“${name}” will be deleted, with its review state (what was accepted, rejected or edited), its generation context, and its runs with their traces. This cannot be undone.`;

interface SemanticModelInUseDialogProps {
  open: boolean;
  modelName: string;
  ontologies: SemanticModelInUseDetails['ontologies'];
  /** False without `ontologies:read`: names show as plain text. */
  canOpenOntologies: boolean;
  onClose: () => void;
}

/** Why a semantic model was not deleted: the ontologies built from it, each a link to its page (#746). */
export function SemanticModelInUseDialog({ open, modelName, ontologies, canOpenOntologies, onClose }: SemanticModelInUseDialogProps) {
  const titleId = useId();
  const bodyId = useId();
  const count = ontologies.length;

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" aria-labelledby={titleId} aria-describedby={bodyId}>
      <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
        “{modelName}” was not deleted
      </DialogTitle>
      <DialogContent>
        <DialogContentText id={bodyId}>
          {count === 0
            ? 'This semantic model is in use. Try again.'
            : `This semantic model is used by ${count} ${count === 1 ? 'ontology' : 'ontologies'}. Delete ${count === 1 ? 'it' : 'them'} first.`}
        </DialogContentText>
        {count > 0 && (
          <List dense aria-label="Ontologies that use this semantic model" sx={{ mt: 1 }}>
            {ontologies.map((o) => (
              <ListItem key={o.id} disableGutters sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
                {canOpenOntologies ? (
                  <Link
                    component={RouterLink}
                    to={`/ontologies/${o.id}`}
                    variant="body2"
                    sx={{ display: 'flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' }, overflowWrap: 'anywhere' }}
                  >
                    {o.name}
                  </Link>
                ) : (
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {o.name}
                  </Typography>
                )}
              </ListItem>
            ))}
          </List>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} autoFocus sx={{ width: { xs: '100%', sm: 'auto' }, minHeight: { xs: 44, sm: 'auto' } }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
