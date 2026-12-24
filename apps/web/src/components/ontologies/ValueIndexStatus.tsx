// The value index of an ontology (DA2.14): how many text fields have their
// stored values indexed for filter literals, the build's progress and the
// last refresh time, with a refresh button for `ontologies:write`. Shows
// counts only, never the values.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Chip, CircularProgress, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import { Refresh as RefreshIcon } from '@mui/icons-material';
import { getOntologyValueIndex, refreshOntologyValueIndex } from '../../services/api';
import type { OntologyValueIndexStatus } from '../../types';
import { joinNames } from './doctor/findingText';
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
  /** The name of the connection a dataset is on; null when it is not known (#648). */
  connectionOf?: (dataset: string) => string | null;
  /** A connection could not be opened: `connectionOf` is about to be asked for its name. */
  onConnectionsNeeded?: () => void;
}

const fieldCount = (n: number) => `${n} ${n === 1 ? 'field' : 'fields'}`;

/**
 * What a connection that could not be read left out, a sentence per
 * connection, and the datasets whose query reads a table over the row limit
 * (`input_too_large`, #676) or a column that cannot be carried over exactly
 * (`input_type_not_supported`). Only an ontology over several connections has these reasons.
 */
export function connectionProblems(status: OntologyValueIndexStatus, connectionOf?: (dataset: string) => string | null): string[] {
  if (!status.enabled || status.state === 'running') return [];
  const skipped = (reason: string) => (status.fields ?? []).filter((f) => f.reasonSkipped === reason);
  const unavailable = new Map<string | null, number>();
  for (const f of skipped('source_unavailable')) {
    const name = connectionOf?.(f.dataset) ?? null;
    unavailable.set(name, (unavailable.get(name) ?? 0) + 1);
  }
  const unresolved = skipped('source_unresolved');
  const datasets = [...new Set(unresolved.map((f) => f.dataset))].sort();
  // #676: a dataset whose query reads several connections, and a table it reads is over the row limit
  const tooLarge = skipped('input_too_large');
  const large = [...new Set(tooLarge.map((f) => f.dataset))].sort();
  // #676: such a query reads a column whose type or value cannot be carried exactly into the join; no value was read
  const notCarried = skipped('input_type_not_supported');
  const typed = [...new Set(notCarried.map((f) => f.dataset))].sort();
  return [
    ...[...unavailable].map(
      ([name, n]) => `${name ? `The connection ${name}` : 'A connection of the semantic model'} could not be opened, so the values of ${fieldCount(n)} are not indexed.`,
    ),
    ...(unresolved.length > 0
      ? [
          `The semantic model does not say which connection the ${datasets.length === 1 ? 'dataset' : 'datasets'} ${joinNames(datasets)} ${datasets.length === 1 ? 'is' : 'are'} on, so the values of ${fieldCount(unresolved.length)} are not indexed.`,
        ]
      : []),
    ...(tooLarge.length > 0
      ? [
          `The ${large.length === 1 ? 'dataset' : 'datasets'} ${joinNames(large)} ${large.length === 1 ? 'has a query' : 'have queries'} over several connections, and a table ${large.length === 1 ? 'its query reads' : 'their queries read'} is over the row limit, so the values of ${fieldCount(tooLarge.length)} are not indexed.`,
        ]
      : []),
    ...(notCarried.length > 0
      ? [
          `The ${typed.length === 1 ? 'dataset' : 'datasets'} ${joinNames(typed)} ${typed.length === 1 ? 'has a query' : 'have queries'} over several connections, and a column of a table ${typed.length === 1 ? 'its query reads' : 'their queries read'} has a type or a value that Knecta cannot carry exactly into the join, so the values of ${fieldCount(notCarried.length)} are not indexed. Leave the column out of the query, or create a view in that database that casts it.`,
        ]
      : []),
  ];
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

export function ValueIndexStatus({ ontologyId, canRefresh, reloadKey, onError, connectionOf, onConnectionsNeeded }: ValueIndexStatusProps) {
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

  const unavailable = !!status?.enabled && status.state !== 'running' && (status.fields ?? []).some((f) => f.reasonSkipped === 'source_unavailable');
  useEffect(() => {
    if (unavailable) onConnectionsNeeded?.();
  }, [status, unavailable, onConnectionsNeeded]);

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
  const problems = connectionProblems(status, connectionOf);
  const chip = (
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
  if (problems.length === 0) return chip;
  return (
    <>
      {chip}
      {/* A line of its own in the row of chips: a tooltip would hide it on a phone. */}
      <Stack component="ul" sx={{ order: 1, width: '100%', m: 0, p: 0, listStyle: 'none' }} aria-label="Values that are not indexed">
        {problems.map((text) => (
          <Typography key={text} component="li" variant="body2" color="warning.main" sx={{ overflowWrap: 'anywhere' }}>
            {text}
          </Typography>
        ))}
      </Stack>
    </>
  );
}
