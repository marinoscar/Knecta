// The value index of an ontology (DA2.14): how many text fields have their
// stored values indexed for filter literals and the last refresh time, how far
// a running refresh is or why the last one failed (#825), with a refresh
// button for `ontologies:write`. Shows counts only, never the values.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Button, Chip, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import { Refresh as RefreshIcon } from '@mui/icons-material';
import { getOntologyValueIndex, refreshOntologyValueIndex } from '../../services/api';
import { hasErrorCode } from '../../services/errorCodes';
import type { OntologyValueIndexStatus } from '../../types';
import { joinNames } from './doctor/findingText';
import { refreshErrorText, refreshLine, refreshPercent, VALUES_CONNECTION_LOST } from './valueRefreshText';
import { POLL_MS, usePolling } from '../../hooks/usePolling';
import { ConnectionNotice, JobStatusCompact, formatDateTime, formatRelative, useDisplayTimeZone } from '../../ui';

/** How often it asks while nothing runs: a build or another person may start a refresh. */
export const IDLE_POLL_MS = 15_000;

export interface ValueIndexStatusProps {
  ontologyId: string;
  /** `ontologies:write`: show the refresh button. */
  canRefresh: boolean;
  /** Changes when the graph is rebuilt or the Doctor starts a refresh, so the status is read again. */
  reloadKey?: string;
  onError?: (message: string) => void;
  /** The name of the connection a dataset is on; null when it is not known (#648). */
  connectionOf?: (dataset: string) => string | null;
  /** A connection could not be opened: `connectionOf` is about to be asked for its name. */
  onConnectionsNeeded?: () => void;
}

const isRefreshing = (status: OntologyValueIndexStatus | null) => status?.refresh?.status === 'running';

const fieldCount = (n: number) => `${n} ${n === 1 ? 'field' : 'fields'}`;

/**
 * What a connection that could not be read left out, a sentence per
 * connection, and the datasets whose query reads a table over the row limit
 * (`input_too_large`, #676) or a column that cannot be carried over exactly
 * (`input_type_not_supported`). Only an ontology over several connections has these reasons.
 */
export function connectionProblems(status: OntologyValueIndexStatus, connectionOf?: (dataset: string) => string | null): string[] {
  if (!status.enabled || isRefreshing(status)) return [];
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
  if (!status.lastRefreshedAt) return 'Values: not indexed';
  return `Values: ${status.fieldsIndexed} ${status.fieldsIndexed === 1 ? 'field' : 'fields'} · ${formatRelative(status.lastRefreshedAt)}`;
}

function tooltip(status: OntologyValueIndexStatus): string {
  if (!status.enabled) return 'The value index is switched off in Administration.';
  return (
    'Stored values of low-cardinality text columns, so a filter such as "California" uses the value the column holds. ' +
    `${status.fieldsIndexed} fields indexed, ${status.fieldsSkipped} skipped, ${status.valuesStored} values` +
    (status.lastRefreshedAt ? `, last refreshed ${formatDateTime(status.lastRefreshedAt)}.` : '.')
  );
}

export function ValueIndexStatus({ ontologyId, canRefresh, reloadKey, onError, connectionOf, onConnectionsNeeded }: ValueIndexStatusProps) {
  const [status, setStatus] = useState<OntologyValueIndexStatus | null>(null);
  const [starting, setStarting] = useState(false);
  // The chip and its tooltip are strings in the display zone
  useDisplayTimeZone();
  const refreshRef = useRef<HTMLDivElement>(null);
  /** Raised by every read and change, and when this goes, so an answer that comes too late is dropped. */
  const request = useRef(0);

  /** Rejects when it failed; the last status stays on screen. */
  const load = useCallback(async () => {
    const id = ++request.current;
    const next = await getOntologyValueIndex(ontologyId);
    if (id === request.current) setStatus(next);
  }, [ontologyId]);

  // Another ontology: its status is not known yet.
  useEffect(() => setStatus(null), [ontologyId]);
  useEffect(() => {
    load().catch(() => undefined);
    return () => {
      request.current += 1;
    };
  }, [load, reloadKey]);

  const running = isRefreshing(status);
  const { failing } = usePolling(load, { active: status?.enabled !== false, intervalMs: running ? POLL_MS : IDLE_POLL_MS });

  const unavailable = !!status?.enabled && !running && (status.fields ?? []).some((f) => f.reasonSkipped === 'source_unavailable');
  useEffect(() => {
    if (unavailable) onConnectionsNeeded?.();
  }, [status, unavailable, onConnectionsNeeded]);

  if (!status) return null;

  const handleRefresh = async () => {
    setStarting(true);
    try {
      const next = await refreshOntologyValueIndex(ontologyId);
      request.current += 1;
      setStatus(next);
      // "Try again" is about to go: keep the focus where it was
      refreshRef.current?.focus();
    } catch (err) {
      // Someone else started one: follow it. Any other failure may have started one too, so read what is true.
      if (!hasErrorCode(err, 'VALUE_INDEX_REFRESHING')) onError?.(err instanceof Error ? err.message : 'Failed to refresh the values');
      await load().catch(() => undefined);
    } finally {
      setStarting(false);
    }
  };

  const refresh = status.enabled && (running || status.refresh?.status === 'failed') ? status.refresh : null;
  const canRetry = canRefresh && !running && !!refresh?.canRetry;
  const problems = connectionProblems(status, connectionOf);
  return (
    <>
      <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', maxWidth: '100%' }}>
        <Tooltip title={tooltip(status)}>
          <Chip label={label(status)} variant="outlined" sx={{ maxWidth: '100%' }} />
        </Tooltip>
        {canRefresh && status.enabled && !canRetry && (
          <Tooltip title="Refresh the stored values">
            <span>
              <IconButton
                size="small"
                aria-label="Refresh values"
                onClick={() => void handleRefresh()}
                disabled={running || starting}
                sx={{ minWidth: { xs: 44, sm: 0 }, minHeight: { xs: 44, sm: 0 } }}
              >
                <RefreshIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        )}
      </Stack>
      {/* From here on, lines of their own in the row of chips: a tooltip would hide them on a phone. */}
      {refresh && (
        <Box
          ref={refreshRef}
          tabIndex={-1}
          role="group"
          aria-label="Refresh of the stored values"
          sx={{ order: 1, width: '100%', display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' }, gap: { xs: 1, sm: 2 }, '&:focus': { outline: 'none' } }}
        >
          <Box sx={{ width: '100%', maxWidth: { sm: 480 }, minWidth: 0, overflowWrap: 'anywhere' }}>
            <JobStatusCompact
              status={refresh.status}
              line={running ? refreshLine(refresh) : `The values could not be indexed. ${refreshErrorText(refresh.errorCode)}`}
              percent={running ? refreshPercent(refresh) : undefined}
              percentLabel="Progress of the indexing of the values"
              fullWidth
            />
          </Box>
          {canRetry && (
            <Button variant="outlined" startIcon={<RefreshIcon />} onClick={() => void handleRefresh()} disabled={starting} sx={{ minHeight: 44, flexShrink: 0 }}>
              Try again
            </Button>
          )}
        </Box>
      )}
      {running && failing && <ConnectionNotice sx={{ order: 1, width: '100%', mb: 0 }}>{VALUES_CONNECTION_LOST}</ConnectionNotice>}
      {problems.length > 0 && (
        <Stack component="ul" sx={{ order: 1, width: '100%', m: 0, p: 0, listStyle: 'none' }} aria-label="Values that are not indexed">
          {problems.map((text) => (
            <Typography key={text} component="li" variant="body2" color="warning.main" sx={{ overflowWrap: 'anywhere' }}>
              {text}
            </Typography>
          ))}
        </Stack>
      )}
    </>
  );
}
