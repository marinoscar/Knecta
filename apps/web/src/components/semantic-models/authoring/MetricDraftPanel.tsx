/**
 * "What should this metric measure?" (#625, mock 07): a sentence and an
 * optional dataset for an AI draft of a new metric. What comes back goes in
 * the form; nothing is stored. What code refused is listed with its reason.
 */
import { useId, useState } from 'react';
import { Alert, Box, MenuItem, TextField, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { AutoAwesome as AiIcon } from '@mui/icons-material';
import { MAX_DRAFT_REQUEST, type DraftElementResult } from '../../../services/semanticModelAuthoring';
import { AiButton } from './EditorParts';

export interface MetricDraftPanelProps {
  datasets: string[];
  onDraft: (request: string, dataset: string) => void;
  loading: boolean;
  /** A save is under way. */
  disabled: boolean;
  error: string | null;
  result: DraftElementResult | null;
}

export function MetricDraftPanel({ datasets, onDraft, loading, disabled, error, result }: MetricDraftPanelProps) {
  const headingId = useId();
  const [request, setRequest] = useState('');
  const [dataset, setDataset] = useState('');
  const ready = request.trim() !== '' && !loading && !disabled;
  const ask = () => {
    if (ready) onDraft(request.trim(), dataset);
  };
  const none = result !== null && result.drafts.length === 0;

  return (
    <Box
      component="section"
      aria-labelledby={headingId}
      aria-busy={loading}
      sx={{ border: 1, borderColor: 'primary.main', borderRadius: 1, p: 2, display: 'flex', flexDirection: 'column', gap: 1.5, bgcolor: (t: Theme) => alpha(t.palette.primary.main, 0.08) }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <AiIcon color="secondary" aria-hidden />
        <Typography id={headingId} component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
          What should this metric measure?
        </Typography>
      </Box>
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, gap: 1.5, alignItems: { xs: 'stretch', md: 'center' } }}>
        <TextField
          value={request}
          onChange={(e) => setRequest(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              ask();
            }
          }}
          placeholder="Share of orders that were returned"
          inputProps={{ 'aria-labelledby': headingId, maxLength: MAX_DRAFT_REQUEST }}
          sx={{ flex: '2 1 0', minWidth: 0 }}
        />
        <TextField
          select
          label="Dataset (optional)"
          value={dataset}
          onChange={(e) => setDataset(e.target.value)}
          SelectProps={{ displayEmpty: true }}
          InputLabelProps={{ shrink: true }}
          sx={{ flex: '1 1 0', minWidth: 0 }}
        >
          <MenuItem value="">Any</MenuItem>
          {datasets.map((d) => (
            <MenuItem key={d} value={d}>
              {d}
            </MenuItem>
          ))}
        </TextField>
        <AiButton label="Draft with AI" active onClick={ask} loading={loading} disabled={!ready} />
      </Box>
      {error && (
        <Alert severity="error" role="alert">
          {error}
        </Alert>
      )}
      {result && (none || result.dropped.length > 0) && (
        <Alert severity={none ? 'warning' : 'info'} role="status">
          {none ? 'No draft came out of this. Say it another way, or choose a dataset.' : 'Left out of the draft:'}
          {result.dropped.length > 0 && (
            <Box component="ul" sx={{ m: 0, pl: 2 }}>
              {result.dropped.map((d, i) => (
                <Box component="li" key={i} sx={{ overflowWrap: 'anywhere' }}>
                  {d.what}: {d.reason}
                </Box>
              ))}
            </Box>
          )}
        </Alert>
      )}
    </Box>
  );
}
