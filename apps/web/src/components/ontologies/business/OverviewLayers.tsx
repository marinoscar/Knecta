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
import { ATTRIBUTES_MAX_CONCEPTS, getConceptAttributes } from '../../../services/businessOntology';
import type { BusinessOverview, ConceptAttribute } from '../../../services/businessOntology';
import { domainColour } from '../../../theme/brand';
import { FADED_CLASS, FADED_OPACITY } from '../graph/graphHighlight';
import { canvasMeasure } from '../graph/graphLabel';
import { graphFontFamily } from '../graph/graphStyle';
import { useGraphFullscreenContext } from './graphFullscreen';
import { ATTRIBUTE_CARD } from './overviewLayout';
import type { OverviewBlock, OverviewLayout } from './overviewLayout';
import {
  CARD_MIN_ZOOM,
  MAX_CARDS_IN_VIEW,
  MAX_NAMES_IN_VIEW,
  MAX_NAME_CANDIDATES,
  NAME_MIN_ZOOM,
  cardFooter,
  conceptsInView,
  clampNameToBlock,
  cullLabelOptions,
  cullLabels,
  fitTitle,
  pickCardRows,
  titleRoom,
} from './overviewModel';
import type { ConceptBoxes, ScreenBox } from './overviewModel';

/** Class of a pill or card whose own text is too small: drawn as a block of its domain's colour. */
export const FAR_CLASS = 'far';
/** Class of a card whose content the HTML layer draws (the canvas name hides). */
export const HTML_TEXT_CLASS = 'html-text';

const NAME_FONT = 12;
const NAME_HEIGHT = 16;
const NAME_MAX_WIDTH = 168;
/** A pill or card at least this wide on screen carries its name itself, cut to its width; a smaller one gets a free label, as a dot does. */
export const NAME_ON_BOX_MIN = 48;
/** Space kept between a name and the sides of the pill or card it sits on. */
const NAME_BOX_INSET = 3;
const TITLE_FONT = 13;
const TITLE_HEIGHT = 20;
const COUNT_FONT = 12;
/** A block narrower than this on screen gets no title. */
const TITLE_MIN_BLOCK = 44;
/** The measure can run before the web font has loaded: boxes are sized a little wider than measured. */
const MEASURE_SLACK = 1.12;
/** Debounce of the attributes request after the view moved. */
export const ATTRIBUTES_DEBOUNCE_MS = 200;

const nf = new Intl.NumberFormat('en');
const conceptsText = (n: number) => `${nf.format(n)} ${n === 1 ? 'concept' : 'concepts'}`;

interface PlacedTitle extends ScreenBox {
  key: string;
  name: string;
  count: string;
  showCount: boolean;
  domain: number;
}

interface PlacedName extends ScreenBox {
  i: number;
  faded: boolean;
}

interface PlacedCard {
  i: number;
  left: number;
  top: number;
  faded: boolean;
}

interface Frame {
  zoom: number;
  titles: PlacedTitle[];
  names: PlacedName[];
  /** Cards whose content is drawn; empty unless `detail`. */
  cards: PlacedCard[];
  /** Concepts in view. */
  inView: number;
  /** Attribute cards show their content. */
  detail: boolean;
}

type AttributeState =
  | { status: 'loading' }
  | { status: 'ready'; total: number; attributes: ConceptAttribute[] }
  /** Not a concept the API knows, or the request failed: the name only. */
  | { status: 'none' };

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
function useConceptAttributes(ontologyId: string | undefined, overview: BusinessOverview, wanted: number[], active: boolean): Map<string, AttributeState> {
  const cache = useRef(new Map<string, AttributeState>());
  const owner = useRef(overview);
  if (owner.current !== overview) {
    owner.current = overview;
    cache.current = new Map();
  }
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
      getConceptAttributes(ontologyId, missing)
        .then((res) => {
          const got = new Map(res.items.map((item) => [item.concept, item]));
          for (const name of missing) {
            const item = got.get(name);
            map.set(name, item ? { status: 'ready', total: item.total, attributes: item.attributes } : { status: 'none' });
          }
        })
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
  const picked = state?.status === 'ready' ? pickCardRows(state.attributes, state.total) : null;
  return (
    <Box
      sx={{
        width: ATTRIBUTE_CARD.width,
        height: ATTRIBUTE_CARD.height,
        px: '12px',
        py: '10px',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <Typography component="p" data-part="name" noWrap sx={{ fontSize: 13, fontWeight: 600, lineHeight: '18px', color: 'text.primary' }}>
        {name}
      </Typography>
      {state?.status === 'loading' && <Skeleton variant="text" width="70%" sx={{ mt: '6px', fontSize: 12 }} />}
      {picked && state?.status === 'ready' && (
        <>
          <Box component="ul" sx={{ listStyle: 'none', m: 0, mt: '6px', p: 0, flex: '1 1 0', minHeight: 0 }}>
            {picked.rows.map((row) => (
              <Box component="li" key={row.name} sx={{ display: 'flex', alignItems: 'center', gap: '6px', height: 20, minWidth: 0 }}>
                {row.identifier && (
                  <Box
                    component="span"
                    sx={{
                      flex: 'none',
                      px: '4px',
                      borderRadius: '4px',
                      border: 1,
                      borderColor: 'primary.main',
                      color: 'primary.main',
                      fontSize: 9.5,
                      fontWeight: 700,
                      lineHeight: '13px',
                    }}
                  >
                    ID
                  </Box>
                )}
                <Typography component="span" noWrap sx={{ flex: '1 1 auto', minWidth: 0, fontSize: 12, lineHeight: '20px', color: 'text.primary' }}>
                  {row.name}
                </Typography>
                {row.valueType && (
                  <Typography component="span" noWrap sx={{ flex: '0 1 auto', maxWidth: '45%', fontSize: 11, lineHeight: '20px', color: 'text.secondary' }}>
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
            sx={{ flex: 'none', fontSize: 11.5, lineHeight: '18px', fontWeight: linked ? 400 : 600, color: linked ? 'text.secondary' : 'warning.main' }}
          >
            {cardFooter(state.total, picked.more, linked)}
          </Typography>
        </>
      )}
      {state?.status === 'none' && !linked && (
        <Typography component="p" data-part="footer" noWrap sx={{ mt: 'auto', fontSize: 11.5, lineHeight: '18px', fontWeight: 600, color: 'warning.main' }}>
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
  /** "Zoom in" of the notice: bring 60 concepts or fewer into view. */
  onZoomToCards: () => void;
}

export function OverviewLayers({ cy, overview, layout, live, ontologyId, onZoomToCards }: OverviewLayersProps) {
  const theme = useTheme();
  const mode = theme.palette.mode;
  const font = graphFontFamily(theme);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; i: number } | null>(null);
  const show = layout.show;
  const fullscreen = !!useGraphFullscreenContext()?.active;

  /** Concepts by importance: most connected first, then by name. */
  const order = useMemo(
    () => Array.from({ length: overview.names.length }, (_, i) => i).sort((a, b) => (overview.degree[b] ?? 0) - (overview.degree[a] ?? 0) || a - b),
    [overview],
  );
  const measures = useMemo(
    () => ({
      name: canvasMeasure(`600 ${NAME_FONT}px ${font}`, NAME_FONT),
      title: canvasMeasure(`700 ${TITLE_FONT}px ${font}`, TITLE_FONT),
      count: canvasMeasure(`400 ${COUNT_FONT}px ${font}`, COUNT_FONT),
    }),
    [font],
  );
  /** Width of each name, measured once. */
  const nameWidths = useMemo(() => new Map<number, number>(), [overview, measures]);

  useEffect(() => {
    if (!cy) return undefined;
    let handle = 0;
    let far: boolean | null = null;
    let htmlText: boolean | null = null;
    const n = overview.names.length;
    const blocks: OverviewBlock[] = layout.unconnected ? [...layout.blocks, layout.unconnected] : layout.blocks;
    const blockOf = new Map(layout.blocks.map((b) => [b.domain, b]));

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

      // Domain titles: above the top-left corner of each block; a title may run
      // up to the next title of its row, loses its count first, then is cut.
      const shown = blocks
        .map((b) => ({ b, left: b.x * zoom + pan.x, top: b.y * zoom + pan.y - TITLE_HEIGHT - 2, blockWidth: b.w * zoom }))
        .filter((t) => t.blockWidth >= TITLE_MIN_BLOCK);
      const titleCandidates: PlacedTitle[] = [];
      shown.forEach((t, index) => {
        if (t.top > height || t.top + TITLE_HEIGHT < 0 || t.left > width) return;
        const room = titleRoom(shown, index);
        if (room < TITLE_MIN_BLOCK) return;
        const name = t.b.name.toUpperCase();
        const count = conceptsText(t.b.count);
        // Letter spacing of the title adds about 0.5 px a letter.
        const nameWidth = Math.ceil((measures.title(name) + name.length * 0.5) * MEASURE_SLACK) + 2;
        const fit = fitTitle(nameWidth, Math.ceil(measures.count(count) * MEASURE_SLACK) + 2, room);
        if (t.left + fit.width < 0) return;
        titleCandidates.push({ key: `t:${t.b.domain}`, left: t.left, top: t.top, width: fit.width, height: TITLE_HEIGHT, name, count, showCount: fit.showCount, domain: t.b.domain });
      });
      const titles = cullLabels(titleCandidates, [], titleCandidates.length);

      // Names at a fixed size: most connected first, the ones that fit, each
      // centred on its concept and kept inside its own block.
      let names: PlacedName[] = [];
      if (show === 'dots' || isFar) {
        const visible = new Uint8Array(n);
        for (const i of inView) visible[i] = 1;
        const candidates: PlacedName[][] = [];
        for (const i of order) {
          if (!visible[i]) continue;
          if (candidates.length >= MAX_NAME_CANDIDATES) break;
          let textWidth = nameWidths.get(i);
          if (textWidth === undefined) {
            textWidth = Math.min(NAME_MAX_WIDTH, Math.ceil(measures.name(overview.names[i]) * MEASURE_SLACK) + 10);
            nameWidths.set(i, textWidth);
          }
          const sx = live.x[i] * zoom + pan.x;
          const sy = live.y[i] * zoom + pan.y;
          const d = overview.domain[i];
          const drawn = show === 'dots' ? 0 : live.w[i] * zoom;
          let nameWidth = textWidth;
          let left: number | null;
          if (drawn >= NAME_ON_BOX_MIN) {
            // On its pill or card: never wider than the box, cut with an ellipsis.
            nameWidth = Math.min(textWidth, Math.floor(drawn) - 2 * NAME_BOX_INSET);
            left = sx - nameWidth / 2;
          } else {
            const own = layout.linked[i] === 1 || !layout.unconnected ? blockOf.get(d) : layout.unconnected;
            // A concept dragged out of its block keeps its name on itself.
            const inside = own && live.x[i] >= own.x && live.x[i] <= own.x + own.w && live.y[i] >= own.y && live.y[i] <= own.y + own.h;
            left = clampNameToBlock(sx, textWidth, inside ? { left: own.x * zoom + pan.x, width: own.w * zoom } : null, layout.hubs[d] === i);
          }
          if (left === null) continue;
          const at = left;
          const box = (top: number): PlacedName => ({ i, left: at, top, width: nameWidth, height: NAME_HEIGHT, faded: false });
          const half = (live.h[i] * zoom) / 2;
          // Above a dot, else below it; over the block a pill or card has become.
          candidates.push(show === 'dots' ? [box(sy - half - NAME_HEIGHT - 2), box(sy + half + 2)] : [box(sy - NAME_HEIGHT / 2)]);
        }
        names = cullLabelOptions(candidates, titles, MAX_NAMES_IN_VIEW).map((name) => ({ ...name, faded: isFaded(cy, name.i) }));
      }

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
  const attributes = useConceptAttributes(ontologyId, overview, wanted, !!frame?.detail);

  const surface = alpha(theme.palette.background.default, 0.82);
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
              height: NAME_HEIGHT,
              px: '4px',
              borderRadius: '4px',
              bgcolor: surface,
              color: 'text.primary',
              fontSize: NAME_FONT,
              fontWeight: 600,
              lineHeight: `${NAME_HEIGHT}px`,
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
              height: TITLE_HEIGHT,
              display: 'flex',
              alignItems: 'baseline',
              gap: '8px',
              lineHeight: `${TITLE_HEIGHT}px`,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
            }}
            style={{ transform: `translate(${title.left}px, ${title.top}px)`, maxWidth: title.width }}
          >
            <Box
              component="span"
              sx={{ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', fontSize: TITLE_FONT, fontWeight: 700, letterSpacing: '0.5px' }}
              style={{ color: title.domain >= 0 ? domainColour(mode, title.domain) : theme.palette.text.secondary }}
            >
              {title.name}
            </Box>
            {title.showCount && (
              <Box component="span" sx={{ flex: 'none', fontSize: COUNT_FONT, color: 'text.secondary' }}>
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
            // Bottom centre: clear of the titles of the top row, above the legend
            // (a strip under the canvas on a phone) and beside the zoom group of full screen.
            bottom: fullscreen ? { xs: 72, sm: 68 } : { xs: 12, sm: 68 },
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            justifyContent: 'center',
            columnGap: 1.5,
            px: 1.5,
            py: 0.5,
            width: 'max-content',
            maxWidth: fullscreen ? { xs: 'calc(100% - 24px)', sm: 'calc(100% - 232px)' } : 'calc(100% - 24px)',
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
