// The value index of an ontology (DA2.14): how many text fields have their
// stored values indexed for filter literals, the build's progress and the
// last refresh time, with a refresh button for `ontologies:write`. Shows
// counts only, never the values.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Chip, CircularProgress, IconButton, Stack, Tooltip } from '@mui/material';
import { Refresh as RefreshIcon } from '@mui/icons-material';
import { getOntologyValueIndex, refreshOntologyValueIndex } from '../../services/api';
import type { OntologyValueIndexStatus } from '../../types';
import { formatRelativeTime } from '../../utils/formatRelativeTime';

/** How often the status is read while a build runs. */
export const VALUE_INDEX_POLL_MS = 3000;

export interface ValueIndexStatusProps {
  ontologyId: string;
  /** `ontologies:write`: show the refresh button. */
  canRefresh: boolean;
  /** Changes when the graph is rebuilt, so the status is read again. */
  reloadKey?: string;
  onError?: (message: string) => void;
}

function label(status: OntologyValueIndexStatus): string {
  if (!status.enabled) return 'Values: off';
  if (status.state === 'running') {
    const p = status.progress;
    return p && p.fieldsTotal > 0 ? `Values: indexing ${p.fieldsDone}/${p.fieldsTotal}` : 'Values: indexing';
  }
  if (!status.lastRefreshedAt) return 'Values: not indexed';
  return `Values: ${status.fieldsIndexed} ${status.fieldsIndexed === 1 ? 'field' : 'fields'} · ${formatRelativeTime(status.lastRefreshedAt)}`;
}

function tooltip(status: OntologyValueIndexStatus): string {
  if (!status.enabled) return 'The value index is switched off in Administration.';
  return (
    'Stored values of low-cardinality text columns, so a filter such as "California" uses the value the column holds. ' +
    `${status.fieldsIndexed} fields indexed, ${status.fieldsSkipped} skipped, ${status.valuesStored} values` +
    (status.lastRefreshedAt ? `, last refreshed ${new Date(status.lastRefreshedAt).toLocaleString()}.` : '.')
  );
}

export function ValueIndexStatus({ ontologyId, canRefresh, reloadKey, onError }: ValueIndexStatusProps) {
  const [status, setStatus] = useState<OntologyValueIndexStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await getOntologyValueIndex(ontologyId));
    } catch {
      setStatus(null);
    }
  }, [ontologyId]);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  // Poll while a build runs
  useEffect(() => {
    if (status?.state !== 'running') return;
    timer.current = setTimeout(() => void load(), VALUE_INDEX_POLL_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [status, load]);

  if (!status) return null;

  const handleRefresh = async () => {
    setStarting(true);
    try {
      setStatus(await refreshOntologyValueIndex(ontologyId));
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Failed to refresh the values');
    } finally {
      setStarting(false);
    }
  };

  const running = status.state === 'running';
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', maxWidth: '100%' }}>
      <Tooltip title={tooltip(status)}>
        <Chip
          label={label(status)}
          variant="outlined"
          icon={running ? <CircularProgress size={14} aria-label="Indexing values" /> : undefined}
          sx={{ maxWidth: '100%' }}
        />
      </Tooltip>
      {canRefresh && status.enabled && (
        <Tooltip title="Refresh the stored values">
          <span>
            <IconButton size="small" aria-label="Refresh values" onClick={() => void handleRefresh()} disabled={running || starting}>
              <RefreshIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      )}
    </Stack>
  );
}
