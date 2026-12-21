/**
 * The business graph (BO.9): the neighbourhood of a concept drawn as concept
 * cards, relationships as sentences, KPIs and a data status on every card,
 * in the Business or the Mapping view. A view over the view-agnostic
 * `GraphCanvas` (BO.16) with the business stylesheet, the layered layout,
 * an HTML text layer for the cards and a hover card for relationships.
 *
 * Lazy-loaded by the ontology page (the graph library is its own chunk).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Button, Divider, Paper, Typography, useTheme } from '@mui/material';
import { AccountTreeOutlined as GraphIcon, Autorenew as RelayoutIcon } from '@mui/icons-material';
import type { Core, EventObject } from 'cytoscape';
import type { ConceptListRow, Neighbourhood } from '../../../services/businessOntology';
import type { OntologyGraph } from '../../../types';
import { EmptyState } from '../../../ui';
import { GraphCanvas } from '../graph/GraphCanvas';
import { runSchemaLayout } from '../graph/graphLayout';
import { graphFontFamily } from '../graph/graphStyle';
import { fitGraph, zoomBy, ZOOM_STEP } from '../graph/graphCamera';
import {
  attachKpis,
  buildBusinessElements,
  businessCountText,
  businessLegendEntries,
  conceptId,
  countBusinessElements,
} from './businessGraphModel';
import type { BusinessView } from './businessGraphModel';
import { FAR_ZOOM, buildBusinessLegend, buildBusinessStylesheet, toBusinessCardElements } from './businessGraphStyle';
import { CardLabelLayer } from './CardLabelLayer';
import { GraphToolbar } from './GraphToolbar';
import type { GraphEntry, GraphViewMode, ToolbarAction } from './GraphToolbar';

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
  /** The dataset graph, used to attach KPIs to concepts through the mapping. */
  physicalGraph?: OntologyGraph | null;
  /** The selected concept (URL `?concept=`); null for none. */
  selectedConcept?: string | null;
  onSelectConcept?: (name: string | null) => void;
  /** Double tap on a card: recentre the neighbourhood on it. */
  onRecentre?: (name: string) => void;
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
        maxHeight: { xs: 220, md: 'none' },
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
  physicalGraph,
  selectedConcept,
  onSelectConcept,
  onRecentre,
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
  const fontFamily = graphFontFamily(theme);
  const [cy, setCy] = useState<Core | null>(null);
  const [hover, setHover] = useState<HoverCard | null>(null);

  const kpis = useMemo(() => attachKpis(neighbourhood.concepts, physicalGraph), [neighbourhood, physicalGraph]);
  const model = useMemo(() => buildBusinessElements(neighbourhood, { view, kpis }), [neighbourhood, view, kpis]);
  const elements = useMemo(() => toBusinessCardElements(model, fontFamily), [model, fontFamily]);
  const stylesheet = useMemo(() => buildBusinessStylesheet(theme), [theme]);
  const legend = useMemo(() => buildBusinessLegend(businessLegendEntries(model), theme), [model, theme]);
  const counts = countBusinessElements(model);
  const countText = countTextOverride ?? businessCountText(counts, view, neighbourhood.truncated);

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
      if (data.kind === 'concept') onSelectConcept?.(String(data.name));
      else if (data.kind === 'group') onExpandGroup?.(String(data.groupId));
    },
    [onSelectConcept, onExpandGroup],
  );

  const handleDoubleTap = useCallback(
    (data: Record<string, unknown>) => {
      if (data.kind === 'concept') onRecentre?.(String(data.name));
    },
    [onRecentre],
  );

  const relayout = useCallback(() => {
    if (!cy) return;
    runSchemaLayout(cy, cy.width() / Math.max(cy.height(), 1));
    fitGraph(cy);
  }, [cy]);

  const ariaLabel = `Business graph centred on ${neighbourhood.center}: ${countText}`;

  return (
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, width: '100%', height: '100%' }}>
      <Box sx={{ flex: '1 1 0', minWidth: 0, minHeight: 0, position: 'relative' }}>
        <GraphCanvas
          elements={elements}
          stylesheet={stylesheet}
          layout={runSchemaLayout}
          legend={legend}
          legendPlacement="bottom-left"
          onNodeTap={handleNodeTap}
          onNodeDoubleTap={handleDoubleTap}
          onBackgroundTap={() => onSelectConcept?.(null)}
          selectedId={selectedConcept ? conceptId(selectedConcept) : null}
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
              actions={[{ key: 'relayout', label: 'Re-arrange', Icon: RelayoutIcon, onClick: relayout }, ...toolbarActions]}
              countText={countText}
            />
          }
          overlay={
            <>
              <CardLabelLayer cy={cy} version={elements} />
              {hover && <HoverDetails hover={hover} />}
            </>
          }
          emptyState={<EmptyState Icon={GraphIcon} title="Nothing to draw" body="This concept has nothing around it to show." />}
        />
      </Box>
      {unconnected && unconnected.total > 0 && (
        <Shelf shelf={unconnected} onOpen={onRecentre} onShowAll={onShowAllUnconnected} />
      )}
    </Box>
  );
}

export default BusinessGraph;
