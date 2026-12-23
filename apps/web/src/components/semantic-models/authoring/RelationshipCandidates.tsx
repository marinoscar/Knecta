/**
 * The AI candidates beside the relationship form (#624, mock 06). Using one
 * only fills the form: nothing is stored until a person presses Save.
 */
import { Alert, Box, Button, Chip, CircularProgress, IconButton, Typography } from '@mui/material';
import { AutoAwesome as AiIcon, Close as CloseIcon } from '@mui/icons-material';
import type { DraftElementResult, Fragment } from '../../../services/semanticModelAuthoring';
import { joinSummary, relationshipValues, sameJoin } from './relationshipFragment';

export interface RelationshipCandidatesProps {
  /** The dataset or datasets the request was about; empty: none was chosen yet. */
  scope: string[];
  loading: boolean;
  error: string | null;
  result: DraftElementResult | null;
  /** The draft on the screen, to mark the candidate it holds. */
  current: Fragment;
  onUse: (fragment: Fragment) => void;
  onRetry: () => void;
  onClose: () => void;
  disabled?: boolean;
}

const Mono = ({ children }: { children: React.ReactNode }) => (
  <Box component="span" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
    {children}
  </Box>
);

export function RelationshipCandidates({ scope, loading, error, result, current, onUse, onRetry, onClose, disabled = false }: RelationshipCandidatesProps) {
  const about = scope.length === 2 ? `between ${scope[0]} and ${scope[1]}` : `that touch ${scope[0]}`;
  const drafts = result?.drafts ?? [];
  const dropped = result?.dropped ?? [];
  return (
    <Box component="section" aria-label="Suggested with AI" aria-busy={loading} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <AiIcon color="secondary" fontSize="small" aria-hidden />
        <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600, flex: '1 1 0' }}>
          Suggested with AI
        </Typography>
        <IconButton aria-label="Close the suggestions" onClick={onClose} sx={{ width: 44, height: 44 }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Box>

      <Box aria-live="polite" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {scope.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            Choose at least one dataset first. With one, the AI proposes up to 5 relationships that touch it; with two, one between them.
          </Typography>
        ) : loading ? (
          <Typography variant="body2" color="text.secondary" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <CircularProgress size={16} aria-hidden /> Looking for relationships {about}...
          </Typography>
        ) : error ? (
          <Alert severity="error" action={<Button color="inherit" size="small" onClick={onRetry}>Try again</Button>}>
            {error}
          </Alert>
        ) : result ? (
          <Typography variant="body2" color="text.secondary">
            {drafts.length === 0 ? `No relationship found ${about}.` : `${drafts.length} ${drafts.length === 1 ? 'candidate' : 'candidates'} ${about}`}
          </Typography>
        ) : null}
      </Box>

      {drafts.length > 0 && (
        <Box component="ul" aria-label="Candidates" sx={{ listStyle: 'none', p: 0, m: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          {drafts.map((d, i) => {
            const v = relationshipValues(d.fragment);
            const join = joinSummary(d.fragment);
            const inForm = sameJoin(d.fragment, current);
            return (
              <Box
                component="li"
                key={i}
                sx={{ border: 1, borderColor: inForm ? 'primary.main' : 'divider', bgcolor: 'background.paper', borderRadius: 1, p: 1.5, minWidth: 0 }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 36 }}>
                  <Typography variant="body2" sx={{ flex: '1 1 0', minWidth: 0, fontWeight: 600 }}>
                    <Mono>{`${v.from} → ${v.to}`}</Mono>
                  </Typography>
                  {inForm ? (
                    <Chip size="small" variant="outlined" color="primary" label="In the form" />
                  ) : (
                    <Button variant="outlined" size="small" onClick={() => onUse(d.fragment)} disabled={disabled} aria-label={`Use ${v.from} to ${v.to}`} sx={{ minHeight: { xs: 44, md: 36 }, textTransform: 'none' }}>
                      Use
                    </Button>
                  )}
                </Box>
                <Typography variant="body2" sx={{ mt: 0.5 }}>
                  <Mono>{join.columns}</Mono>
                  {` · ${join.cardinality}`}
                </Typography>
                {d.reason && (
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
                    {d.reason}
                  </Typography>
                )}
              </Box>
            );
          })}
        </Box>
      )}

      {dropped.length > 0 && (
        <Box>
          <Typography variant="body2" color="text.secondary">
            Left out:
          </Typography>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {dropped.map((d, i) => (
              <Typography component="li" variant="body2" color="text.secondary" key={i} sx={{ overflowWrap: 'anywhere' }}>
                {`${d.what}: ${d.reason.charAt(0).toLowerCase()}${d.reason.slice(1)}`}
              </Typography>
            ))}
          </Box>
        </Box>
      )}
      <Typography variant="body2" color="text.secondary">
        A candidate only fills the form. A column the model does not have is left out. Nothing is saved until you press Save.
      </Typography>
    </Box>
  );
}
