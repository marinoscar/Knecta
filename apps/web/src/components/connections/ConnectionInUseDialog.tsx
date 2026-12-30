import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Link,
  List,
  ListItem,
  Typography,
} from '@mui/material';
import { useId } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { ApiError } from '../../services/api';
import type { ConnectionInUseDetails } from '../../types';
import { HiddenCount } from '../access/HiddenCount';

/** What a refused delete (409 `CONNECTION_IN_USE`) says uses the connection; null for any other error. */
export function connectionInUseDetails(err: unknown): ConnectionInUseDetails | null {
  if (!(err instanceof ApiError) || err.code !== 'CONNECTION_IN_USE') return null;
  const details = err.details as Partial<ConnectionInUseDetails> | undefined;
  return { semanticModels: details?.semanticModels ?? [], activeRuns: details?.activeRuns ?? 0, hidden: details?.hidden ?? 0 };
}

interface ConnectionInUseDialogProps {
  open: boolean;
  connectionName: string;
  semanticModels: ConnectionInUseDetails['semanticModels'];
  /** Semantic models that use it and that the reader cannot see. */
  hidden?: number;
  /** Live generation runs without a model; explained when no model is named. */
  activeRuns?: number;
  /** False without `semantic_models:read`: names and pages show as plain text. */
  canOpenModels: boolean;
  onClose: () => void;
}

/** Why a connection was not deleted: the semantic models that use it, or a run that is generating one. */
export function ConnectionInUseDialog({
  open,
  connectionName,
  semanticModels,
  hidden = 0,
  activeRuns = 0,
  canOpenModels,
  onClose,
}: ConnectionInUseDialogProps) {
  const titleId = useId();
  const bodyId = useId();
  const count = semanticModels.length + hidden;
  const named = semanticModels.length;
  const users = count === 1 ? '1 semantic model uses' : `${count} semantic models use`;

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" aria-labelledby={titleId} aria-describedby={bodyId}>
      <DialogTitle id={titleId}>Connection not deleted</DialogTitle>
      <DialogContent>
        <DialogContentText id={bodyId} sx={{ overflowWrap: 'anywhere' }}>
          {count > 0 ? (
            <>
              {users} “{connectionName}”.{' '}
              {named > 0
                ? `Delete ${count === 1 ? 'it' : 'them'} first, then delete the connection.`
                : `You cannot see ${count === 1 ? 'it' : 'them'}. Ask an administrator who owns ${count === 1 ? 'it' : 'them'}.`}
            </>
          ) : activeRuns > 0 ? (
            <>
              A semantic model is being generated on “{connectionName}”. Wait for the run to end, or cancel it from the
              Runs tab of Semantic models, then delete the connection.
            </>
          ) : (
            <>“{connectionName}” is in use. Try again.</>
          )}
        </DialogContentText>
        {count === 0 && activeRuns > 0 && canOpenModels && (
          <Link
            component={RouterLink}
            to="/semantic-models"
            variant="body2"
            sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' }, mt: 1 }}
          >
            Open Semantic models
          </Link>
        )}
        {named > 0 && (
          <List dense aria-label="Semantic models that use this connection" sx={{ mt: 1 }}>
            {semanticModels.map((model) => (
              <ListItem key={model.id} disableGutters sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
                {canOpenModels ? (
                  <Link
                    component={RouterLink}
                    to={`/semantic-models/${model.id}`}
                    variant="body2"
                    sx={{ display: 'flex', alignItems: 'center', minHeight: { xs: 44, sm: 'auto' }, overflowWrap: 'anywhere' }}
                  >
                    {model.name}
                  </Link>
                ) : (
                  <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                    {model.name}
                  </Typography>
                )}
              </ListItem>
            ))}
          </List>
        )}
        {named > 0 && <HiddenCount hidden={hidden} shown={named} />}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} autoFocus sx={{ width: { xs: '100%', sm: 'auto' }, minHeight: { xs: 44, sm: 'auto' } }}>
          Close
        </Button>
      </DialogActions>
    </Dialog>
  );
}
