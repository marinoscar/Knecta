/**
 * "N concepts are not mapped to data" (#508): shown above the business views
 * to a user with `ontologies:write` while entity concepts have no mapping.
 *
 * A concept without a mapping has the status "No data yet" and cannot be
 * queried, which reads as "the tables are empty". The action maps each such
 * concept to its dataset of the semantic model (`POST /business/seed` with
 * `mode: "map_unmapped"`; deterministic, a concept that has a mapping never
 * changes) and reports how many were mapped and how many could not be.
 *
 * Someone who can also read semantic models gets the matching screen first
 * (BF.10, #1237), where a person confirms each concept. Mapping all at once
 * stays as the lesser action, and the notice says what it does.
 *
 * After a run the action is not offered again here: what is left could not be
 * mapped from the semantic model, so asking again would change nothing.
 */
import { useState } from 'react';
import { Alert, AlertTitle, Box, Button, CircularProgress, Typography } from '@mui/material';
import { LinkOutlined as MapIcon } from '@mui/icons-material';
import { Link as RouterLink } from 'react-router-dom';
import { mapUnmappedConcepts } from '../../../services/businessOntology';
import type { MapUnmappedResult } from '../../../services/businessOntology';
import { ErrorBanner } from '../../../ui';

const nf = new Intl.NumberFormat('en-US');

export const UNMAPPED_NOTICE_BODY = 'A concept without a mapping cannot be queried, even when its tables hold data.';
export const MAP_UNMAPPED_ACTION = 'Map from the semantic model';
export const CHOOSE_DATA_ACTION = 'Choose the data';
/** What the lesser action does, said beside the choice. */
export const MAP_UNMAPPED_NOTE = `“${MAP_UNMAPPED_ACTION}” maps by name, all at once, without asking you about each one.`;

/** "1 concept is not mapped to data", "14 concepts are not mapped to data". */
export function unmappedNoticeTitle(count: number): string {
  return count === 1 ? '1 concept is not mapped to data' : `${nf.format(count)} concepts are not mapped to data`;
}

const conceptsText = (n: number) => (n === 1 ? '1 concept' : `${nf.format(n)} concepts`);

/** What a run did, in words: "Mapped 12 concepts. 2 could not be mapped: ...". */
export function mapUnmappedSentence(result: Pick<MapUnmappedResult, 'mapped' | 'skipped'>): string {
  const mapped = result.mapped.length;
  const skipped = result.skipped.length;
  const parts: string[] = [];
  if (mapped > 0) parts.push(`Mapped ${conceptsText(mapped)}.`);
  else if (skipped > 0) parts.push('No concept was mapped.');
  else parts.push('Nothing was mapped: no concept without a mapping was found.');
  if (skipped > 0) {
    parts.push(
      `${nf.format(skipped)} could not be mapped: the semantic model has no matching dataset, or the concept's relationships have changed. Map ${skipped === 1 ? 'it' : 'them'} in the Data tab of the concept.`,
    );
  }
  return parts.join(' ');
}

/** The Alert severity of a run's report: mapped all, mapped some, mapped nothing. */
export function mapUnmappedSeverity(result: Pick<MapUnmappedResult, 'mapped' | 'skipped'>): 'success' | 'warning' | 'info' {
  if (result.mapped.length === 0) return 'info';
  return result.skipped.length > 0 ? 'warning' : 'success';
}

export interface UnmappedConceptsNoticeProps {
  ontologyId: string;
  /** Entity concepts with the status `none` (`summary.status.none`). */
  unmapped: number;
  /** The person may open the matching screen (`ontologies:write` and `semantic_models:read`). */
  canConnect?: boolean;
  /** After a run that mapped at least one concept: the host reads its slices again. */
  onMapped?: (result: MapUnmappedResult) => void;
}

export function UnmappedConceptsNotice({ ontologyId, unmapped, canConnect = false, onMapped }: UnmappedConceptsNoticeProps) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<MapUnmappedResult | null>(null);
  /** A run ended in this view: its report replaces the notice, and the action is not offered again. */
  const [ran, setRan] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await mapUnmappedConcepts(ontologyId);
      setResult(outcome);
      setRan(true);
      if (outcome.mapped.length > 0) onMapped?.(outcome);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'The concepts could not be mapped');
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    return (
      <Alert
        severity={mapUnmappedSeverity(result)}
        role="status"
        data-testid="map-unmapped-result"
        onClose={() => setResult(null)}
        sx={{ overflowWrap: 'anywhere' }}
      >
        {mapUnmappedSentence(result)}
      </Alert>
    );
  }
  if (ran || unmapped <= 0) return null;

  return (
    <Box data-testid="unmapped-concepts-notice">
      {/* Compact below `sm`: no icon, small secondary text, the action across the width. From `sm` the action sits beside the text. */}
      <Alert
        severity="warning"
        role="status"
        sx={{
          overflowWrap: 'anywhere',
          py: { xs: 0.25, sm: 0.5 },
          px: { xs: 1.5, sm: 2 },
          alignItems: 'center',
          '& .MuiAlert-icon': { display: { xs: 'none', sm: 'flex' } },
          '& .MuiAlert-message': {
            minWidth: 0,
            flex: 1,
            display: 'flex',
            flexDirection: { xs: 'column', sm: 'row' },
            alignItems: { xs: 'stretch', sm: 'center' },
            columnGap: 2,
            rowGap: 1,
          },
        }}
      >
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <AlertTitle sx={{ m: 0, typography: { xs: 'subtitle2', sm: 'subtitle1' }, fontWeight: 600 }}>{unmappedNoticeTitle(unmapped)}</AlertTitle>
          <Typography component="p" sx={{ typography: { xs: 'caption', sm: 'body2' }, m: 0 }}>
            {UNMAPPED_NOTICE_BODY}
            {canConnect && ` ${MAP_UNMAPPED_NOTE}`}
          </Typography>
        </Box>
        {canConnect && (
          <Button component={RouterLink} to={`/ontologies/${ontologyId}/connect`} variant="contained" startIcon={<MapIcon aria-hidden />} sx={{ flex: 'none', minHeight: 44, width: { xs: '100%', sm: 'auto' }, whiteSpace: 'nowrap' }}>
            {CHOOSE_DATA_ACTION}
          </Button>
        )}
        <Button
          variant={canConnect ? 'text' : 'outlined'}
          color="inherit"
          onClick={() => void run()}
          disabled={busy}
          aria-busy={busy}
          startIcon={busy ? <CircularProgress size={16} color="inherit" aria-hidden /> : canConnect ? undefined : <MapIcon aria-hidden />}
          sx={{ flex: 'none', minHeight: 44, width: { xs: '100%', sm: 'auto' }, whiteSpace: 'nowrap' }}
        >
          {busy ? 'Mapping...' : MAP_UNMAPPED_ACTION}
        </Button>
      </Alert>
      {error && (
        <Box sx={{ mt: 1, '& .MuiAlert-root': { mb: 0 } }}>
          <ErrorBanner error={error} onClose={() => setError(null)} onRetry={() => void run()} />
        </Box>
      )}
    </Box>
  );
}
