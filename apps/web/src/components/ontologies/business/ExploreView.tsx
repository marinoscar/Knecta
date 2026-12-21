/**
 * Explore (BO.12): the neighbourhood graph of BO.9 with the results of a
 * search by meaning beside it, the depth (1 to 3 hops: the switch beside the
 * "Centred on" chip of BusinessGraph, BO.17), the domain the view is filtered to, "Showing N of M concepts" and "Show more" when the
 * neighbourhood was cut. The canvas never holds more than 150 cards.
 *
 * State lives in the URL (the panel owns it): `centre`, `depth`, `limit`,
 * `domain`, `q`, `rel`.
 */
import { useMemo } from 'react';
import { Box, Button, Chip, Paper, Typography } from '@mui/material';
import { useGraphFullscreenContext, useHoldTools } from './graphFullscreen';
import type { BusinessSearchResult, Neighbourhood } from '../../../services/businessOntology';
import BusinessGraph from './BusinessGraph';
import type { BusinessGraphProps } from './BusinessGraph';
import { SearchResultsPanel, useBusinessSearch } from './SearchResultsPanel';
import {
  EXPLORE_CANVAS_CAP,
  capNeighbourhood,
  exploreCountText,
  filterNeighbourhoodToDomain,
  nextLimit,
} from './exploreModel';
import type { ExploreDepth } from './exploreModel';

export interface ExploreViewProps extends Omit<BusinessGraphProps, 'neighbourhood' | 'countText' | 'highlightRelationship'> {
  ontologyId: string;
  neighbourhood: Neighbourhood;
  /** Entity concepts of the ontology ("of M"). */
  conceptCount: number;
  depth: ExploreDepth;
  onDepthChange: (depth: ExploreDepth) => void;
  /** Cards asked for; "Show more" raises it up to the cap. */
  limit: number;
  onShowMore: (limit: number) => void;
  /** The domain the view is filtered to (from Domains); null for none. */
  domain: string | null;
  onClearDomain: () => void;
  /** The search in the URL ('' for none). */
  q: string;
  onCloseSearch: () => void;
  onPickResult: (result: BusinessSearchResult) => void;
  /** The relationship key of the chosen result. */
  highlightRelationship?: string | null;
  /** The key of the chosen result. */
  activeResultKey?: string | null;
}

export function ExploreView({
  ontologyId,
  neighbourhood,
  conceptCount,
  depth,
  onDepthChange,
  limit,
  onShowMore,
  domain,
  onClearDomain,
  q,
  onCloseSearch,
  onPickResult,
  highlightRelationship,
  activeResultKey,
  ...graphProps
}: ExploreViewProps) {
  const search = useBusinessSearch(ontologyId, q);
  // Full screen (#467): the results are a popover under the search field, and keep the tools open.
  const floatingResults = !!useGraphFullscreenContext()?.active;
  useHoldTools('search-results', !!q);
  const drawn = useMemo(
    () => capNeighbourhood(filterNeighbourhoodToDomain(neighbourhood, domain), EXPLORE_CANVAS_CAP),
    [neighbourhood, domain],
  );
  const shown = drawn.concepts.length;
  const countText = exploreCountText(shown, conceptCount);
  const more = neighbourhood.truncated ? nextLimit(limit) : null;
  const centreName = neighbourhood.concepts.find((c) => c.name === neighbourhood.center)?.displayName || neighbourhood.center;

  return (
    <Box sx={{ position: 'relative', display: 'flex', flexDirection: { xs: 'column', md: 'row' }, width: '100%', height: '100%' }}>
      {q && !floatingResults && (
        <SearchResultsPanel
          q={q}
          search={search}
          conceptCount={conceptCount}
          activeKey={activeResultKey}
          onPick={onPickResult}
          onClose={onCloseSearch}
        />
      )}
      {q && floatingResults && (
        <Paper
          elevation={8}
          data-testid="search-results-popover"
          sx={{
            position: 'absolute',
            top: 4,
            left: { xs: 8, sm: 12 },
            right: { xs: 8, sm: 'auto' },
            width: { sm: 380 },
            maxHeight: 'calc(100% - 24px)',
            display: 'flex',
            zIndex: 4,
            border: 1,
            borderColor: 'divider',
            borderRadius: 2,
            overflow: 'hidden',
          }}
        >
          <SearchResultsPanel
            q={q}
            search={search}
            conceptCount={conceptCount}
            activeKey={activeResultKey}
            onPick={onPickResult}
            onClose={onCloseSearch}
            floating
          />
        </Paper>
      )}
      <Box sx={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {(domain || neighbourhood.truncated) && (
          <Box
            role="group"
            aria-label="Explore options"
            sx={{
              flex: 'none',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 1,
              px: 1.5,
              py: 0.75,
              borderBottom: 1,
              borderColor: 'divider',
              bgcolor: 'background.paper',
            }}
          >
            {domain && (
              <Chip
                size="small"
                label={`Domain: ${domain}`}
                onDelete={onClearDomain}
                sx={{ maxWidth: 240 }}
                aria-label={`Showing the ${domain} domain. Remove the filter`}
              />
            )}
            <Box sx={{ flex: 1 }} />
            {neighbourhood.truncated && (
              <Typography variant="body2" color="text.secondary">
                More around {centreName} not shown
              </Typography>
            )}
            {more !== null && (
              <Button size="small" variant="outlined" onClick={() => onShowMore(more)} sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
                Show more
              </Button>
            )}
          </Box>
        )}
        <Box sx={{ flex: '1 1 0', minHeight: 0, position: 'relative' }}>
          <BusinessGraph
            {...graphProps}
            neighbourhood={drawn}
            countText={countText}
            highlightRelationship={highlightRelationship}
            depth={depth}
            onDepthChange={onDepthChange}
          />
        </Box>
      </Box>
    </Box>
  );
}

export default ExploreView;
