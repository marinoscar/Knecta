/**
 * HTML drawn over the Overview's canvas (#512), following every render and
 * viewport change of the Cytoscape instance, once per frame at most:
 *
 * - Domain titles at a fixed screen size, above the top-left corner of each
 *   domain's block, with the number of concepts.
 * - Names at a fixed screen size, most connected first; a name whose box
 *   would overlap a title or a name already placed is left out (at most 60).
 *   Each is centred on its concept (above or below a dot) and kept inside
 *   its own domain block. Drawn for dots, and for pills and cards when their
 *   own text is too small: that text is hidden then (class `far`), so a name
 *   is never drawn twice. On a pill or card wide enough to carry it, the name
 *   is cut to the width of that box.
 * - The content of the attribute cards in view (name, up to 4 attributes,
 *   what is left out), scaled with the zoom, while 60 or fewer concepts are
 *   in view and the zoom is readable. Otherwise a notice says so.
 *
 * Only what is in view is handled, from the layout arrays (never by walking
 * the Cytoscape collections per frame). The layers take no pointer events:
 * taps, drags and hovers reach the canvas. Attributes are asked only for the
 * concepts in view, debounced, and kept per concept while the overview lives.
 */
import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Box, Button, Paper, Skeleton, Typography, alpha, useTheme } from '@mui/material';
import type { Core, EventObject } from 'cytoscape';
import { ATTRIBUTES_MAX_CONCEPTS } from '../../../services/businessOntology';
import type { BusinessOverview } from '../../../services/businessOntology';
import { domainColour } from '../../../theme/brand';
import { FADED_CLASS, FADED_OPACITY } from '../graph/graphHighlight';
import { graphFontFamily } from '../graph/graphStyle';
import { useGraphFullscreenContext } from './graphFullscreen';
import { ATTRIBUTE_CARD } from './overviewLayout';
import type { OverviewLayout } from './overviewLayout';
import {
  CARD_MIN_ZOOM,
  MAX_CARDS_IN_VIEW,
  NAME_MIN_ZOOM,
  cardFooter,
  conceptsInView,
  pickCardRows,
} from './overviewModel';
import type { ConceptBoxes } from './overviewModel';
import { ATTRIBUTE_TEXT, NAME_LABEL, TITLE_LABEL, conceptOrder, fetchAttributes, labelMeasures, placeNames, placeTitles } from './overviewLabels';
import type { AttributeCache, AttributeState, PlacedName, PlacedTitle } from './overviewLabels';

export { NAME_ON_BOX_MIN } from './overviewLabels';

/** Class of a pill or card whose own text is too small: drawn as a block of its domain's colour. */
export const FAR_CLASS = 'far';
/** Class of a card whose content the HTML layer draws (the canvas name hides). */
export const HTML_TEXT_CLASS = 'html-text';

/** Debounce of the attributes request after the view moved. */
export const ATTRIBUTES_DEBOUNCE_MS = 200;

const nf = new Intl.NumberFormat('en');
/** A name on screen; it fades with its concept. */
type ShownName = PlacedName & { faded: boolean };

interface PlacedCard {
  i: number;
  left: number;
  top: number;
  faded: boolean;
}

interface Frame {
  zoom: number;
  titles: PlacedTitle[];
  names: ShownName[];
  /** Cards whose content is drawn; empty unless `detail`. */
  cards: PlacedCard[];
  /** Concepts in view. */
  inView: number;
  /** Attribute cards show their content. */
  detail: boolean;
}

function isFaded(cy: Core, i: number): boolean {
  const node = cy.getElementById(`o:${i}`) as unknown as { hasClass?: (name: string) => boolean };
  return node.hasClass?.(FADED_CLASS) ?? false;
}

function setConceptClass(cy: Core, name: string, on: boolean): void {
  cy.batch(() => {
    const concepts = cy.nodes().filter((n) => n.hasClass('concept'));
    if (on) concepts.addClass(name);
    else concepts.removeClass(name);
  });
}

/**
 * The attributes of the concepts in view, per concept name. Asked only while
 * `active`, 200 ms after the set last changed, at most 100 names a request;
 * kept until the overview object changes.
 */
function useConceptAttributes(
  ontologyId: string | undefined,
  overview: BusinessOverview,
  wanted: number[],
  active: boolean,
  shared: AttributeCache | undefined,
): AttributeCache {
  const own = useMemo<AttributeCache>(() => new Map(), [overview]);
  const cache = useRef(own);
  cache.current = shared ?? own;
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const key = active && ontologyId ? wanted.join(',') : '';
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;

  useEffect(() => {
    if (!key || !ontologyId) return undefined;
    const timer = setTimeout(() => {
      const map = cache.current;
      const missing = wantedRef.current
        .map((i) => overview.names[i])
        .filter((name) => name !== undefined && !map.has(name))
        .slice(0, ATTRIBUTES_MAX_CONCEPTS);
      if (missing.length === 0) return;
      for (const name of missing) map.set(name, { status: 'loading' });
      rerender();
      fetchAttributes(ontologyId, missing)
        .then((got) => got.forEach((state, name) => map.set(name, state)))
        .catch(() => {
          // The view keeps working: these cards show their name only.
          for (const name of missing) map.set(name, { status: 'none' });
        })
        .finally(() => {
          if (cache.current === map) rerender();
        });
    }, ATTRIBUTES_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [key, ontologyId, overview]);

  return cache.current;
}

/** The content of one attribute card at zoom 1 (the layer scales it). */
export function AttributeCardBody({ name, state, linked }: { name: string; state: AttributeState | undefined; linked: boolean }) {
  const text = ATTRIBUTE_TEXT;
  const picked = state?.status === 'ready' ? pickCardRows(state.attributes, state.total) : null;
  return (
    <Box
      sx={{
        width: ATTRIBUTE_CARD.width,
        height: ATTRIBUTE_CARD.height,
        px: `${text.paddingX}px`,
        py: `${text.paddingY}px`,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <Typography component="p" data-part="name" noWrap sx={{ fontSize: text.name.size, fontWeight: text.name.weight, lineHeight: `${text.name.lineHeight}px`, color: 'text.primary' }}>
        {name}
      </Typography>
      {state?.status === 'loading' && <Skeleton variant="text" width="70%" sx={{ mt: '6px', fontSize: 12 }} />}
      {picked && state?.status === 'ready' && (
        <>
          <Box component="ul" sx={{ listStyle: 'none', m: 0, mt: `${text.rowsTop}px`, p: 0, flex: '1 1 0', minHeight: 0 }}>
            {picked.rows.map((row) => (
              <Box component="li" key={row.name} sx={{ display: 'flex', alignItems: 'center', gap: `${text.row.gap}px`, height: text.row.height, minWidth: 0 }}>
                {row.identifier && (
                  <Box
                    component="span"
                    sx={{
                      flex: 'none',
                      px: `${text.badge.paddingX}px`,
                      borderRadius: `${text.badge.radius}px`,
                      border: 1,
                      borderColor: 'primary.main',
                      color: 'primary.main',
                      fontSize: text.badge.size,
                      fontWeight: text.badge.weight,
                      lineHeight: `${text.badge.lineHeight}px`,
                    }}
                  >
                    ID
                  </Box>
                )}
                <Typography component="span" noWrap sx={{ flex: '1 1 auto', minWidth: 0, fontSize: text.row.size, lineHeight: `${text.row.height}px`, color: 'text.primary' }}>
                  {row.name}
                </Typography>
                {row.valueType && (
                  <Typography component="span" noWrap sx={{ flex: '0 1 auto', maxWidth: `${text.type.share * 100}%`, fontSize: text.type.size, lineHeight: `${text.row.height}px`, color: 'text.secondary' }}>
                    {row.valueType}
                  </Typography>
                )}
              </Box>
            ))}
          </Box>
          <Typography
            component="p"
            data-part="footer"
            noWrap
            sx={{ flex: 'none', fontSize: text.footer.size, lineHeight: `${text.footer.lineHeight}px`, fontWeight: linked ? 400 : 600, color: linked ? 'text.secondary' : 'warning.main' }}
          >
            {cardFooter(state.total, picked.more, linked)}
          </Typography>
        </>
      )}
      {state?.status === 'none' && !linked && (
        <Typography component="p" data-part="footer" noWrap sx={{ mt: 'auto', fontSize: text.footer.size, lineHeight: `${text.footer.lineHeight}px`, fontWeight: 600, color: 'warning.main' }}>
          Not connected
        </Typography>
      )}
    </Box>
  );
}

export interface OverviewLayersProps {
  cy: Core | null;
  overview: BusinessOverview;
  layout: OverviewLayout;
  /** The positions now (the layout's, changed by drags) and the boxes. */
  live: ConceptBoxes;
  /** For the attributes of the cards; without it the cards show names only. */
  ontologyId?: string;
  /** Attributes already loaded, shared with the picture download; without it the layers keep their own. */
  attributeCache?: AttributeCache;
  /** "Zoom in" of the notice: bring 60 concepts or fewer into view. */
  onZoomToCards: () => void;
}

export function OverviewLayers({ cy, overview, layout, live, ontologyId, attributeCache, onZoomToCards }: OverviewLayersProps) {
  const theme = useTheme();
  const mode = theme.palette.mode;
  const font = graphFontFamily(theme);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; i: number } | null>(null);
  const show = layout.show;
  const fullscreen = !!useGraphFullscreenContext()?.active;

  const order = useMemo(() => conceptOrder(overview), [overview]);
  const measures = useMemo(() => labelMeasures(font), [font]);
  /** Width of each name, measured once. */
  const nameWidths = useMemo(() => new Map<number, number>(), [overview, measures]);

  useEffect(() => {
    if (!cy) return undefined;
    let handle = 0;
    let far: boolean | null = null;
    let htmlText: boolean | null = null;

    const update = () => {
      handle = 0;
      const zoom = cy.zoom();
      const pan = cy.pan();
      const width = cy.width();
      const height = cy.height();
      const inView = conceptsInView(live, cy.extent());
      const detail = show === 'attributes' && inView.length <= MAX_CARDS_IN_VIEW && zoom >= CARD_MIN_ZOOM;
      const isFar = show !== 'dots' && zoom < NAME_MIN_ZOOM;
      if (isFar !== far) {
        far = isFar;
        setConceptClass(cy, FAR_CLASS, isFar);
      }
      if (detail !== htmlText) {
        htmlText = detail;
        setConceptClass(cy, HTML_TEXT_CLASS, detail);
      }

      const view = { zoom, pan, width, height };
      const titles = placeTitles(layout, view, measures);
      const names: ShownName[] =
        show === 'dots' || isFar
          ? placeNames({ overview, layout, boxes: live, show, view, inView, order, occupied: titles, measures, widths: nameWidths }).map((name) => ({
              ...name,
              faded: isFaded(cy, name.i),
            }))
          : [];

      const cards: PlacedCard[] = detail
        ? inView.map((i) => ({
            i,
            left: (live.x[i] - live.w[i] / 2) * zoom + pan.x,
            top: (live.y[i] - live.h[i] / 2) * zoom + pan.y,
            faded: isFaded(cy, i),
          }))
        : [];
      setFrame({ zoom, titles, names, cards, inView: inView.length, detail });
    };
    const schedule = () => {
      if (handle) return;
      handle = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(update) : (setTimeout(update, 16) as unknown as number);
    };
    const showHover = (evt: EventObject) => {
      const i = Number((evt.target.data() as Record<string, unknown>).i);
      const pos = evt.renderedPosition ?? { x: 0, y: 0 };
      if (Number.isInteger(i)) setHover({ x: pos.x, y: pos.y, i });
    };
    const hideHover = () => setHover(null);
    cy.on('render viewport resize', schedule);
    cy.on('mouseover', 'node.concept', showHover);
    cy.on('mouseout', 'node.concept', hideHover);
    cy.on('viewport grab', hideHover);
    // After the canvas has added the elements (its effect runs before this one).
    schedule();
    return () => {
      if (handle) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
        else clearTimeout(handle);
      }
      cy.off?.('render viewport resize', schedule);
      cy.off?.('mouseover', 'node.concept', showHover);
      cy.off?.('mouseout', 'node.concept', hideHover);
      cy.off?.('viewport grab', hideHover);
    };
  }, [cy, overview, layout, live, show, order, measures, nameWidths]);

  const wanted = useMemo(() => (frame?.detail ? frame.cards.map((c) => c.i) : []), [frame]);
  const attributes = useConceptAttributes(ontologyId, overview, wanted, !!frame?.detail, attributeCache);

  const surface = alpha(theme.palette.background.default, NAME_LABEL.surface);
  const hoverName = hover ? overview.names[hover.i] : undefined;
  const hoverDomain = hover ? overview.domains[overview.domain[hover.i]] : undefined;

  return (
    <>
      <Box aria-hidden data-testid="overview-layers" sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
        {frame?.cards.map((card) => {
          const name = overview.names[card.i];
          const state = attributes.get(name) ?? (ontologyId ? { status: 'loading' as const } : undefined);
          return (
            <Box
              key={card.i}
              data-card={name}
              sx={{ position: 'absolute', left: 0, top: 0, transformOrigin: '0 0' }}
              style={{ transform: `translate(${card.left}px, ${card.top}px) scale(${frame.zoom})`, opacity: card.faded ? FADED_OPACITY : undefined }}
            >
              <AttributeCardBody name={name} state={state} linked={layout.linked[card.i] === 1} />
            </Box>
          );
        })}
        {frame?.names.map((name) => (
          <Box
            key={name.i}
            data-name={overview.names[name.i]}
            sx={{
              position: 'absolute',
              left: 0,
              top: 0,
              height: NAME_LABEL.height,
              px: `${NAME_LABEL.paddingX}px`,
              borderRadius: `${NAME_LABEL.radius}px`,
              bgcolor: surface,
              color: 'text.primary',
              fontSize: NAME_LABEL.size,
              fontWeight: NAME_LABEL.weight,
              lineHeight: `${NAME_LABEL.height}px`,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            style={{ transform: `translate(${name.left}px, ${name.top}px)`, width: name.width, textAlign: 'center', opacity: name.faded ? 0.35 : undefined }}
          >
            {overview.names[name.i]}
          </Box>
        ))}
        {frame?.titles.map((title) => (
          <Box
            key={title.key}
            data-title={title.name}
            sx={{
              position: 'absolute',
              left: 0,
              top: 0,
              height: TITLE_LABEL.height,
              display: 'flex',
              alignItems: 'baseline',
              gap: `${TITLE_LABEL.gap}px`,
              lineHeight: `${TITLE_LABEL.height}px`,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
            }}
            style={{ transform: `translate(${title.left}px, ${title.top}px)`, maxWidth: title.width }}
          >
            <Box
              component="span"
              sx={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: TITLE_LABEL.size, fontWeight: TITLE_LABEL.weight, letterSpacing: `${TITLE_LABEL.letterSpacing}px` }}
              style={{ color: title.domain >= 0 ? domainColour(mode, title.domain) : theme.palette.text.secondary }}
            >
              {title.name}
            </Box>
            {title.showCount && (
              <Box component="span" sx={{ flex: 'none', fontSize: TITLE_LABEL.countSize, color: 'text.secondary' }}>
                {title.count}
              </Box>
            )}
          </Box>
        ))}
        {hover && hoverName !== undefined && (
          <Paper
            elevation={4}
            data-testid="overview-hover"
            sx={{ position: 'absolute', left: 0, top: 0, px: 1, py: 0.5, maxWidth: 320, border: 1, borderColor: 'divider' }}
            style={{ transform: `translate(${Math.max(8, hover.x + 12)}px, ${hover.y + 14}px)` }}
          >
            <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
              {hoverName}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {[hoverDomain, layout.linked[hover.i] === 1 ? null : 'Not connected'].filter(Boolean).join(' \u00b7 ')}
            </Typography>
          </Paper>
        )}
      </Box>
      {show === 'attributes' && frame && !frame.detail && (
        <Paper
          role="status"
          variant="outlined"
          sx={{
            position: 'absolute',
            // Bottom centre: clear of the titles of the top row, and beside the zoom group of
            // full screen (from the left edge on a phone, where the centre has no room for both).
            bottom: 12,
            left: fullscreen ? { xs: 12, sm: '50%' } : '50%',
            transform: fullscreen ? { xs: 'none', sm: 'translateX(-50%)' } : 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            justifyContent: 'center',
            columnGap: 1.5,
            px: 1.5,
            py: 0.5,
            width: 'max-content',
            maxWidth: fullscreen ? { xs: 'calc(100% - 92px)', sm: 'calc(100% - 232px)' } : 'calc(100% - 24px)',
            bgcolor: alpha(theme.palette.background.paper, 0.96),
          }}
        >
          <Typography variant="body2">
            {frame.inView > MAX_CARDS_IN_VIEW
              ? `Attributes appear at ${MAX_CARDS_IN_VIEW} concepts or fewer in view. ${nf.format(frame.inView)} in view now.`
              : 'Zoom in to read the attributes.'}
          </Typography>
          <Button size="small" onClick={onZoomToCards} sx={{ minHeight: { xs: 44, sm: 32 }, whiteSpace: 'nowrap' }}>
            Zoom in
          </Button>
        </Paper>
      )}
    </>
  );
}

export default OverviewLayers;
