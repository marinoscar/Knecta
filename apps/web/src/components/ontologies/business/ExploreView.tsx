/**
 * Explore (BO.12): the neighbourhood graph of BO.9 with the results of a
 * search by meaning beside it, a depth control (1 to 3 hops), the domain the
 * view is filtered to, "Showing N of M concepts" and "Show more" when the
 * neighbourhood was cut. The canvas never holds more than 150 cards.
 *
 * State lives in the URL (the panel owns it): `centre`, `depth`, `limit`,
 * `domain`, `q`, `rel`.
 */
import { useMemo } from 'react';
import { Box, Button, Chip, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import type { BusinessSearchResult, Neighbourhood } from '../../../services/businessOntology';
import BusinessGraph from './BusinessGraph';
import type { BusinessGraphProps } from './BusinessGraph';
import { SearchResultsPanel, useBusinessSearch } from './SearchResultsPanel';
import {
  EXPLORE_CANVAS_CAP,
  EXPLORE_DEPTHS,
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
  const drawn = useMemo(
    () => capNeighbourhood(filterNeighbourhoodToDomain(neighbourhood, domain), EXPLORE_CANVAS_CAP),
    [neighbourhood, domain],
  );
  const shown = drawn.concepts.length;
  const countText = exploreCountText(shown, conceptCount);
  const more = neighbourhood.truncated ? nextLimit(limit) : null;
  const centreName = neighbourhood.concepts.find((c) => c.name === neighbourhood.center)?.displayName || neighbourhood.center;

  return (
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, width: '100%', height: '100%' }}>
      {q && (
        <SearchResultsPanel
          q={q}
          search={search}
          conceptCount={conceptCount}
          activeKey={activeResultKey}
          onPick={onPickResult}
          onClose={onCloseSearch}
        />
      )}
      <Box sx={{ flex: '1 1 0', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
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
          <Typography variant="body2" color="text.secondary" id="explore-depth-label">
            Hops around {centreName}
          </Typography>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={depth}
            aria-labelledby="explore-depth-label"
            onChange={(_e, value: ExploreDepth | null) => value && onDepthChange(value)}
          >
            {EXPLORE_DEPTHS.map((d) => (
              <ToggleButton key={d} value={d} aria-label={`${d} ${d === 1 ? 'hop' : 'hops'}`} sx={{ px: 1.5, minWidth: { xs: 44, sm: 36 } }}>
                {d}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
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
        <Box sx={{ flex: '1 1 0', minHeight: 0, position: 'relative' }}>
          <BusinessGraph {...graphProps} neighbourhood={drawn} countText={countText} highlightRelationship={highlightRelationship} />
        </Box>
      </Box>
    </Box>
  );
}

export default ExploreView;
