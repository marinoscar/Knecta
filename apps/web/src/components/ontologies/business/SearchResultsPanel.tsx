/**
 * The results panel of Explore (BO.12): what search by meaning found, grouped
 * by type (Concepts, Relationships, KPIs, Rules) in rank order, each with a
 * "matched by" hint and a relevance bar. Choosing a result centres the graph
 * on its concept (and highlights the relationship when it is one). When the
 * API answers in lexical mode the panel says so.
 */
import { useEffect, useState } from 'react';
import { Alert, Box, ButtonBase, IconButton, LinearProgress, Skeleton, Stack, Tooltip, Typography } from '@mui/material';
import { Close as CloseIcon, SearchOff as NoResultsIcon } from '@mui/icons-material';
import { ApiError } from '../../../services/api';
import { isTooManyRequests } from '../../../services/errorCodes';
import { searchBusiness } from '../../../services/businessOntology';
import type { BusinessSearchResponse, BusinessSearchResult } from '../../../services/businessOntology';
import { EmptyState, ErrorBanner } from '../../../ui';
import { MATCHED_BY_LABELS, groupSearchResults, searchSummaryText } from './exploreModel';

/** Results asked for in one search. */
export const SEARCH_LIMIT = 30;

export interface BusinessSearchState {
  loading: boolean;
  response: BusinessSearchResponse | null;
  error: string | null;
}

/** Run the search for `q` (already debounced); a newer query cancels the older one. */
export function useBusinessSearch(ontologyId: string, q: string): BusinessSearchState {
  const [state, setState] = useState<BusinessSearchState>({ loading: false, response: null, error: null });
  useEffect(() => {
    if (!q) {
      setState({ loading: false, response: null, error: null });
      return undefined;
    }
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    searchBusiness(ontologyId, { q, limit: SEARCH_LIMIT }, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted) setState({ loading: false, response, error: null });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        let message = err instanceof Error ? err.message : 'Search failed';
        if (err instanceof ApiError && isTooManyRequests(err)) {
          const retry = Number((err.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds);
          message = Number.isFinite(retry) && retry > 0
            ? `Too many searches. Try again in ${retry} ${retry === 1 ? 'second' : 'seconds'}.`
            : 'Too many searches. Try again in a minute.';
        }
        setState({ loading: false, response: null, error: message });
      });
    return () => controller.abort();
  }, [ontologyId, q]);
  return state;
}

export interface SearchResultsPanelProps {
  q: string;
  search: BusinessSearchState;
  /** Entity concepts of the ontology, for the header. */
  conceptCount: number;
  /** The key of the result whose concept is drawn (shown chosen). */
  activeKey?: string | null;
  onPick: (result: BusinessSearchResult) => void;
  onClose: () => void;
  /** Drawn as a popover under the search field (full screen, #467), not as a side panel. */
  floating?: boolean;
}

function ResultButton({ result, active, onPick }: { result: BusinessSearchResult; active: boolean; onPick: () => void }) {
  const disabled = !result.concept;
  const hint = MATCHED_BY_LABELS[result.matchedBy];
  return (
    <ButtonBase
      onClick={onPick}
      disabled={disabled}
      aria-current={active ? 'true' : undefined}
      aria-label={`${result.title}${result.subtitle ? `, ${result.subtitle}` : ''}. ${hint}${disabled ? '. Not tied to one concept' : ''}`}
      sx={{
        width: '100%',
        display: 'flex',
        alignItems: 'flex-start',
        gap: 1,
        textAlign: 'left',
        p: 1.25,
        minHeight: 44,
        borderRadius: 1,
        border: 1,
        borderColor: active ? 'primary.main' : 'divider',
        bgcolor: active ? 'action.selected' : 'background.paper',
        '&:hover': { bgcolor: 'action.hover' },
        '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.main', outlineStyle: 'solid', outlineOffset: 1 },
        '&.Mui-disabled': { opacity: 0.75 },
      }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }} color="text.primary">
          {result.title}
        </Typography>
        {result.subtitle && (
          <Typography variant="caption" color="text.secondary" component="p" noWrap>
            {result.subtitle}
          </Typography>
        )}
        {result.snippet && result.snippet !== result.title && (
          <Typography
            variant="caption"
            color="text.secondary"
            component="p"
            sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
          >
            {result.snippet}
          </Typography>
        )}
        <Typography variant="caption" color="primary.main" component="p">
          {hint}
        </Typography>
      </Box>
      <Tooltip title={`Relevance ${Math.round(result.score * 100)}%`}>
        <Box sx={{ width: 48, flex: 'none', pt: 0.75 }}>
          <LinearProgress
            variant="determinate"
            value={Math.max(4, Math.min(100, result.score * 100))}
            aria-label="Relevance"
            sx={{ height: 4, borderRadius: 2 }}
          />
        </Box>
      </Tooltip>
    </ButtonBase>
  );
}

export function SearchResultsPanel({ q, search, conceptCount, activeKey, onPick, onClose, floating = false }: SearchResultsPanelProps) {
  const { response, loading, error } = search;
  const groups = response ? groupSearchResults(response.results) : [];

  return (
    <Box
      component="section"
      aria-label="Search results"
      sx={
        floating
          ? { width: '100%', maxHeight: '100%', overflowY: 'auto', bgcolor: 'background.paper', p: 1.5 }
          : {
              flex: 'none',
              width: { xs: '100%', md: 340 },
              maxHeight: { xs: 260, md: 'none' },
              overflowY: 'auto',
              borderRight: { xs: 0, md: 1 },
              borderBottom: { xs: 1, md: 0 },
              borderColor: 'divider',
              bgcolor: 'background.paper',
              p: 1.5,
            }
      }
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
        <Typography variant="body2" color="text.secondary" aria-live="polite" sx={{ flex: 1 }}>
          {loading && !response
            ? 'Searching\u2026'
            : response
              ? searchSummaryText(response.results.length, response.mode, conceptCount)
              : `Results for \u201c${q}\u201d`}
        </Typography>
        <Tooltip title="Close the results">
          <IconButton size="small" aria-label="Close the results" onClick={onClose} sx={{ minWidth: { xs: 44, sm: 'auto' }, minHeight: { xs: 44, sm: 'auto' } }}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>

      {response?.mode === 'lexical' && (
        <Alert severity="info" variant="outlined" sx={{ mb: 1.5, py: 0 }}>
          Showing name matches only. Search by meaning is not available right now.
        </Alert>
      )}

      {error && <ErrorBanner error={error} />}

      {loading && !response && (
        <Stack spacing={1} role="status" aria-label="Loading results" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} variant="rounded" height={56} />
          ))}
        </Stack>
      )}

      {response && response.results.length === 0 && (
        <EmptyState Icon={NoResultsIcon} title="Nothing matches" body="Try other words, or browse the concepts by kind." />
      )}

      {groups.map((group) => (
        <Box key={group.type} component="section" aria-label={group.label} sx={{ mb: 1.5 }}>
          <Typography variant="overline" color="text.secondary" component="h3" sx={{ lineHeight: 2 }}>
            {group.label}
          </Typography>
          <Stack component="ul" spacing={1} sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {group.results.map((r) => (
              <li key={`${r.type}:${r.key}`}>
                <ResultButton result={r} active={activeKey === r.key} onPick={() => onPick(r)} />
              </li>
            ))}
          </Stack>
        </Box>
      ))}
    </Box>
  );
}
