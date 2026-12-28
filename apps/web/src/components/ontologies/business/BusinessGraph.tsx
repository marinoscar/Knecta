/**
 * The business graph (BO.9): the neighbourhood of a concept drawn as concept
 * cards, relationships as sentences, KPIs and a data status on every card,
 * in the Business or the Mapping view. A view over the view-agnostic
 * `GraphCanvas` (BO.16) with the business stylesheet, the layout around the
 * centre that keeps lines and names readable (`businessGraphLayout`),
 * an HTML text layer for the cards and a hover card for relationships.
 *
 * Lazy-loaded by the ontology page (the graph library is its own chunk).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Button, Chip, Divider, Paper, ToggleButton, ToggleButtonGroup, Typography, alpha, useMediaQuery, useTheme } from '@mui/material';
import { useGraphFullscreenContext } from './graphFullscreen';
import {
  AccountTreeOutlined as GraphIcon,
  Autorenew as RelayoutIcon,
  CenterFocusStrong as CentreIcon,
} from '@mui/icons-material';
import type { Core, EventObject } from 'cytoscape';
import type { ConceptListRow, MappingStatus, Neighbourhood } from '../../../services/businessOntology';
import { EmptyState } from '../../../ui';
import { GraphCanvas } from '../graph/GraphCanvas';
import { graphFontFamily } from '../graph/graphStyle';
import { fitGraph, zoomBy, ZOOM_STEP } from '../graph/graphCamera';
import {
  STATUS_HELP,
  STATUS_LABELS,
  attachKpis,
  buildBusinessElements,
  businessCountText,
  businessLegendEntries,
  conceptId,
  countBusinessElements,
} from './businessGraphModel';
import type { BusinessView, KpiSource } from './businessGraphModel';
import { CARD, FAR_ZOOM, buildBusinessLegend, buildBusinessStylesheet, toBusinessCardElements } from './businessGraphStyle';
import { layoutBusinessGraph, placeRelationshipNames } from './businessGraphLayout';
import { useGraphPng } from '../graph/useGraphPng';
import { CardLabelLayer } from './CardLabelLayer';
import { conceptCardPainter } from './conceptCardPaint';
import { GraphToolbar } from './GraphToolbar';
import type { GraphEntry, GraphViewMode, ToolbarAction } from './GraphToolbar';

export type NeighbourhoodDepth = 1 | 2 | 3;
export const NEIGHBOURHOOD_DEPTHS: NeighbourhoodDepth[] = [1, 2, 3];

export interface UnconnectedShelf {
  total: number;
  items: ConceptListRow[];
}

export interface BusinessGraphProps {
  neighbourhood: Neighbourhood;
  view: BusinessView;
  onViewChange?: (view: GraphViewMode) => void;
  entry?: GraphEntry;
  onEntryChange?: (entry: GraphEntry) => void;
  /** The overview of the dataset graph, used to attach KPIs to concepts through the mapping. */
  kpiSource?: KpiSource | null;
  /** The selected concept (URL `?concept=`); null for none. */
  selectedConcept?: string | null;
  onSelectConcept?: (name: string | null) => void;
  /** Double tap on a card, or "Centre here": recentre the neighbourhood on it. */
  onRecentre?: (name: string) => void;
  /** Hops around the centre (1 to 3); with `onDepthChange`, a depth switch shows beside the chip. */
  depth?: NeighbourhoodDepth;
  onDepthChange?: (depth: NeighbourhoodDepth) => void;
  /** Tap on a group card: fetch its members (`?expand=`). */
  onExpandGroup?: (groupId: string) => void;
  /** Concepts not connected to anything (BO.7 list with `connected=false`). */
  unconnected?: UnconnectedShelf | null;
  /** "Show all" in the shelf: the Browse filter (BO.12). Hidden when absent. */
  onShowAllUnconnected?: () => void;
  // --- BO.12 (scale views) ---
  /** Entries enabled on the entry switch. */
  availableEntries?: GraphEntry[];
  /** The toolbar's search control (search by meaning). */
  search?: ReactNode;
  /** Replaces the count text ("Showing 10 of 412 concepts"). */
  countText?: string;
  /** Extra toolbar buttons, after "Re-arrange". */
  toolbarActions?: ToolbarAction[];
  /** A relationship key (`Owner.name`) to highlight: the search result chosen. */
  highlightRelationship?: string | null;
}

/** Mark relationship elements of `key` (lines and relationship nodes) as the search hit. */
export function markSearchHit(cy: Core, key: string | null | undefined): void {
  cy.elements().removeClass('search-hit');
  if (!key) return;
  cy.elements()
    .filter((el) => (el.data() as Record<string, unknown>).relationshipKey === key)
    .addClass('search-hit');
}

/** Concepts become dots below FAR_ZOOM (the level of detail of BO.12). */
export function applyLevelOfDetail(cy: Core): void {
  const far = cy.zoom() < FAR_ZOOM;
  const concepts = cy.nodes().filter((el) => (el.data() as Record<string, unknown>).kind === 'concept');
  if (far) concepts.addClass('far');
  else concepts.removeClass('far');
}

interface HoverCard {
  x: number;
  y: number;
  data: Record<string, unknown>;
}

function HoverDetails({ hover }: { hover: HoverCard }) {
  const d = hover.data;
  const kind = d.kind;
  const sentences = (d.sentences as string[] | undefined) ?? [];
  return (
    <Paper
      role="tooltip"
      elevation={6}
      sx={{
        position: 'absolute',
        left: hover.x + 14,
        top: hover.y + 14,
        maxWidth: 320,
        p: 1.5,
        pointerEvents: 'none',
        zIndex: 2,
      }}
    >
      {kind === 'concept' ? (
        <>
          <Typography variant="subtitle2">{String(d.title ?? '')}</Typography>
          {d.domain ? (
            <Typography variant="caption" color="text.secondary" component="p">
              {String(d.domain)}
            </Typography>
          ) : null}
          {d.description ? (
            <Typography variant="body2" sx={{ mt: 0.5 }}>
              {String(d.description)}
            </Typography>
          ) : null}
          {!d.calculated && STATUS_HELP[d.status as MappingStatus] ? (
            <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
              {STATUS_LABELS[d.status as MappingStatus]}: {STATUS_HELP[d.status as MappingStatus]}
            </Typography>
          ) : null}
        </>
      ) : (
        <>
          {sentences.map((s) => (
            <Typography key={s} variant="body2" sx={{ fontStyle: 'italic' }}>
              {s}
            </Typography>
          ))}
          {d.multiplicityText ? (
            <>
              <Divider sx={{ my: 1 }} />
              <Typography variant="body2" color="text.secondary">
                {String(d.multiplicityText)}
              </Typography>
            </>
          ) : null}
          {d.calculated ? (
            <Typography variant="caption" color="secondary.main" component="p" sx={{ mt: 0.5 }}>
              Calculated, not stored
            </Typography>
          ) : null}
          {d.inheritedFrom ? (
            <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
              Inherited from {String(d.inheritedFrom)}
            </Typography>
          ) : null}
        </>
      )}
    </Paper>
  );
}

function Shelf({
  shelf,
  onOpen,
  onShowAll,
}: {
  shelf: UnconnectedShelf;
  onOpen?: (name: string) => void;
  onShowAll?: () => void;
}) {
  return (
    <Box
      component="aside"
      aria-label="Not connected to anything"
      sx={{
        flex: 'none',
        width: { xs: '100%', md: 280 },
        maxHeight: { xs: 180, md: 'none' },
        overflowY: 'auto',
        borderTop: { xs: 1, md: 0 },
        borderLeft: { xs: 0, md: 1 },
        borderColor: 'divider',
        bgcolor: 'background.paper',
        p: 1.5,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}>
        <Typography variant="subtitle2" sx={{ flex: 1 }}>
          Not connected to anything · {shelf.total}
        </Typography>
      </Box>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mb: 1 }}>
        No relationship mentions these concepts. They are still part of the ontology and still searchable.
      </Typography>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
        {shelf.items.map((row) => (
          <Box component="li" key={row.name}>
            <Button
              fullWidth
              variant="outlined"
              onClick={() => onOpen?.(row.name)}
              sx={{ display: 'block', textAlign: 'left', textTransform: 'none', py: 1, minHeight: 44 }}
            >
              <Typography variant="body2" sx={{ fontWeight: 600 }} color="text.primary" noWrap>
                {row.displayName || row.name}
              </Typography>
              {row.summary ? (
                <Typography variant="caption" color="text.secondary" noWrap component="p">
                  {row.summary}
                </Typography>
              ) : null}
            </Button>
          </Box>
        ))}
      </Box>
      {onShowAll && shelf.total > shelf.items.length && (
        <Button size="small" onClick={onShowAll} sx={{ mt: 1 }}>
          Show all {shelf.total}
        </Button>
      )}
    </Box>
  );
}

export function BusinessGraph({
  neighbourhood,
  view,
  onViewChange,
  entry = 'explore',
  onEntryChange,
  kpiSource,
  selectedConcept,
  onSelectConcept,
  onRecentre,
  depth = 1,
  onDepthChange,
  onExpandGroup,
  unconnected,
  onShowAllUnconnected,
  availableEntries,
  search,
  countText: countTextOverride,
  toolbarActions = [],
  highlightRelationship,
}: BusinessGraphProps) {
  const theme = useTheme();
  const fullscreen = useGraphFullscreenContext();
  const fontFamily = graphFontFamily(theme);
  const [cy, setCy] = useState<Core | null>(null);
  const [hover, setHover] = useState<HoverCard | null>(null);
  /**
   * A tapped relationship node (three or more roles): highlighted with its
   * role players. It is not a concept, so it is not in the URL; selecting a
   * concept or tapping the background clears it.
   */
  const [relationshipNode, setRelationshipNode] = useState<string | null>(null);
  useEffect(() => {
    if (selectedConcept) setRelationshipNode(null);
  }, [selectedConcept]);
  useEffect(() => setRelationshipNode(null), [neighbourhood]);

  const kpis = useMemo(() => attachKpis(neighbourhood.concepts, kpiSource), [neighbourhood, kpiSource]);
  const model = useMemo(() => buildBusinessElements(neighbourhood, { view, kpis }), [neighbourhood, view, kpis]);
  const elements = useMemo(() => toBusinessCardElements(model, fontFamily), [model, fontFamily]);
  const stylesheet = useMemo(() => buildBusinessStylesheet(theme), [theme]);
  const legend = useMemo(() => buildBusinessLegend(businessLegendEntries(model), theme), [model, theme]);
  const counts = countBusinessElements(model);
  const countText = countTextOverride ?? businessCountText(counts, view, neighbourhood.truncated);

  const png = useGraphPng({
    cy,
    view,
    viewLabel: view === 'mapping' ? 'Mapping view' : 'Business view',
    stylesheet,
    legend,
    ready: elements.some((el) => el.group === 'nodes'),
    smallestText: view === 'mapping' ? CARD.source.size : CARD.body.size,
    prepare: () => ({ painter: conceptCardPainter(theme) }),
  });

  const handleCy = useCallback((instance: Core | null) => {
    setCy(instance);
    if (!instance) return;
    const show = (evt: EventObject) => {
      const pos = evt.renderedPosition ?? { x: 0, y: 0 };
      setHover({ x: pos.x, y: pos.y, data: evt.target.data() });
    };
    const hide = () => setHover(null);
    instance.on('mouseover', 'edge.link, edge.loop, edge.role, node.relationshipNode, node.concept', show);
    instance.on('mouseout', 'edge, node', hide);
    instance.on('viewport', hide);
    // A moved card moves its lines: names that are now in the way take another place, the others stay.
    instance.on('dragfree', 'node', () => placeRelationshipNames(instance, true));
    instance.on('zoom', () => applyLevelOfDetail(instance));
  }, []);

  // After every redraw: the search hit and the level of detail.
  useEffect(() => {
    if (!cy) return;
    markSearchHit(cy, highlightRelationship);
    applyLevelOfDetail(cy);
  }, [cy, elements, highlightRelationship]);

  const handleNodeTap = useCallback(
    (data: Record<string, unknown>) => {
      if (data.kind === 'concept') {
        setRelationshipNode(null);
        onSelectConcept?.(String(data.name));
      } else if (data.kind === 'relationshipNode') {
        setRelationshipNode(String(data.id));
        if (selectedConcept) onSelectConcept?.(null);
      } else if (data.kind === 'group') onExpandGroup?.(String(data.groupId));
    },
    [onSelectConcept, onExpandGroup, selectedConcept],
  );

  const handleBackgroundTap = useCallback(() => {
    setRelationshipNode(null);
    onSelectConcept?.(null);
  }, [onSelectConcept]);

  const handleDoubleTap = useCallback(
    (data: Record<string, unknown>) => {
      if (data.kind === 'concept') onRecentre?.(String(data.name));
    },
    [onRecentre],
  );

  const centreId = conceptId(neighbourhood.center);
  const layout = useCallback((instance: Core, aspect: number) => layoutBusinessGraph(instance, aspect, centreId), [centreId]);

  const relayout = useCallback(() => {
    if (!cy) return;
    layout(cy, cy.width() / Math.max(cy.height(), 1));
    applyLevelOfDetail(cy);
    fitGraph(cy);
  }, [cy, layout]);

  // Full screen below md (#467): the shelf would sit under the drawing and take half the screen;
  // the concepts stay in Browse ("Not connected") and search.
  const stacked = useMediaQuery(theme.breakpoints.down('md'));
  const hideShelf = !!fullscreen?.active && stacked;
  const ariaLabel = `Business graph centred on ${neighbourhood.center}: ${countText}`;
  const nameOf = (name: string) => neighbourhood.concepts.find((c) => c.name === name)?.displayName || name;
  const centreName = nameOf(neighbourhood.center);
  // "Centre here": the selected concept, when it is drawn and not already the centre.
  const canCentre =
    !!onRecentre && !!selectedConcept && selectedConcept !== neighbourhood.center && neighbourhood.concepts.some((c) => c.name === selectedConcept);
  const selectedId = selectedConcept ? conceptId(selectedConcept) : relationshipNode;

  return (
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, width: '100%', height: '100%' }}>
      <Box sx={{ flex: '1 1 0', minWidth: 0, minHeight: 0, position: 'relative' }}>
        <GraphCanvas
          elements={elements}
          stylesheet={stylesheet}
          layout={layout}
          legend={legend}
          legendPlacement="bottom-left"
          onNodeTap={handleNodeTap}
          onNodeDoubleTap={handleDoubleTap}
          onBackgroundTap={handleBackgroundTap}
          selectedId={selectedId}
          onCy={handleCy}
          ariaLabel={ariaLabel}
          toolbar={
            <GraphToolbar
              view={view}
              onViewChange={onViewChange}
              entry={entry}
              onEntryChange={onEntryChange}
              availableEntries={availableEntries}
              search={search}
              onFit={() => fitGraph(cy)}
              onZoomIn={() => zoomBy(cy, ZOOM_STEP)}
              onZoomOut={() => zoomBy(cy, 1 / ZOOM_STEP)}
              actions={[
                ...(onRecentre
                  ? [
                      {
                        key: 'centre',
                        label: selectedConcept && canCentre ? `Centre here: ${nameOf(selectedConcept)}` : 'Centre here (select a concept)',
                        Icon: CentreIcon,
                        disabled: !canCentre,
                        onClick: () => selectedConcept && onRecentre(selectedConcept),
                      },
                    ]
                  : []),
                { key: 'relayout', label: 'Re-arrange', Icon: RelayoutIcon, onClick: relayout },
                ...toolbarActions,
                png.action,
              ]}
              countText={countText}
            />
          }
          overlay={
            <>
              <CardLabelLayer cy={cy} version={elements} />
              <Box
                sx={{
                  position: 'absolute',
                  top: 8,
                  left: 8,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 1,
                  flexWrap: 'wrap',
                  zIndex: 1,
                  maxWidth: 'calc(100% - 16px)',
                }}
              >
                <Chip
                  size="small"
                  icon={<CentreIcon aria-hidden />}
                  label={`Centred on ${centreName}`}
                  sx={{ bgcolor: alpha(theme.palette.background.paper, 0.92), border: 1, borderColor: 'divider', maxWidth: 320 }}
                />
                {onDepthChange && (
                  <ToggleButtonGroup
                    size="small"
                    exclusive
                    value={depth}
                    onChange={(_e, next: NeighbourhoodDepth | null) => next && next !== depth && onDepthChange(next)}
                    aria-label="Hops around the centre"
                    sx={{ bgcolor: alpha(theme.palette.background.paper, 0.92) }}
                  >
                    {NEIGHBOURHOOD_DEPTHS.map((d) => (
                      <ToggleButton key={d} value={d} aria-label={`${d} ${d === 1 ? 'hop' : 'hops'}`} sx={{ py: 0.25, px: 1, minWidth: 32 }}>
                        {d}
                      </ToggleButton>
                    ))}
                  </ToggleButtonGroup>
                )}
              </Box>
              {hover && <HoverDetails hover={hover} />}
            </>
          }
          emptyState={<EmptyState Icon={GraphIcon} title="Nothing to draw" body="This concept has nothing around it to show." />}
        />
      </Box>
      {png.dialog}
      {unconnected && unconnected.total > 0 && !hideShelf && (
        <Shelf shelf={unconnected} onOpen={onRecentre} onShowAll={onShowAllUnconnected} />
      )}
    </Box>
  );
}

export default BusinessGraph;
