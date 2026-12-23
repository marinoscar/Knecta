/**
 * HTML text of the concept cards, drawn over the Cytoscape canvas.
 *
 * A canvas label is one block of text in one font; a business card needs a
 * bold title, a muted two-line description (or monospace sources), flag
 * chips and a coloured status line with an icon. This layer draws that text
 * for the concept cards in view, scaled with the zoom, and follows every
 * render and viewport change of the instance. Below `CARD_LAYER_MIN_ZOOM`
 * it hides and the canvas shows each card's title instead.
 *
 * The layer never takes pointer events: taps and hovers reach the canvas.
 * The text is clamped in code (`conceptCard`), so the HTML never overflows
 * the box the layout sized.
 */
import { useEffect, useState } from 'react';
import { Box, Typography, alpha, useTheme } from '@mui/material';
import { Check as CheckIcon, Functions as CalculatedIcon } from '@mui/icons-material';
import type { Core } from 'cytoscape';
import type { MappingStatus } from '../../../services/businessOntology';
import { CARD, CARD_LAYER_MIN_ZOOM, MONO_FONT, statusColors } from './businessGraphStyle';
import type { CardText } from './businessGraphStyle';
import { FADED_CLASS, FADED_OPACITY } from '../graph/graphHighlight';

interface PlacedCard {
  id: string;
  x: number;
  y: number;
  data: Record<string, unknown>;
  /** Outside the highlighted neighbourhood (BO.17): the text fades with its card. */
  faded: boolean;
}

interface LayerState {
  zoom: number;
  cards: PlacedCard[];
}

/** Concept cards inside (or touching) the visible model box, with their rendered top-left corner. */
export function placeCards(cy: Core): LayerState {
  const zoom = cy.zoom();
  if (zoom < CARD_LAYER_MIN_ZOOM) return { zoom, cards: [] };
  const ext = cy.extent();
  const cards: PlacedCard[] = [];
  cy.nodes().forEach((node) => {
    if (!node.hasClass('concept')) return;
    const bb = node.renderedBoundingBox({ includeLabels: false, includeOverlays: false } as never);
    const z = zoom;
    const pan = cy.pan();
    const model = { x1: (bb.x1 - pan.x) / z, y1: (bb.y1 - pan.y) / z, x2: (bb.x2 - pan.x) / z, y2: (bb.y2 - pan.y) / z };
    if (model.x2 < ext.x1 || model.x1 > ext.x2 || model.y2 < ext.y1 || model.y1 > ext.y2) return;
    const data = node.data() as Record<string, unknown>;
    const width = Number(data.cardWidth ?? CARD.width) * z;
    const height = Number(data.cardHeight ?? 0) * z;
    // The rendered box includes the border; centre the card box on it.
    cards.push({
      id: node.id(),
      x: (bb.x1 + bb.x2) / 2 - width / 2,
      y: (bb.y1 + bb.y2) / 2 - height / 2,
      data,
      faded: node.hasClass(FADED_CLASS),
    });
  });
  return { zoom, cards };
}

function StatusLine({ status, label }: { status: MappingStatus | null; label: string }) {
  const theme = useTheme();
  const colors = statusColors(theme);
  if (!label) return null;
  if (!status) {
    // Calculated: no status of its own.
    return null;
  }
  const color = colors[status];
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: `${CARD.status.gap}px`, mt: `${CARD.gap + 2}px`, height: CARD.status.size * CARD.status.lineHeight }}>
      <Box
        component="span"
        aria-hidden
        sx={{
          width: CARD.status.dot,
          height: CARD.status.dot,
          borderRadius: '50%',
          flex: 'none',
          bgcolor: status === 'none' ? 'transparent' : color,
          border: `${CARD.status.dotBorder}px solid ${color}`,
        }}
      />
      <Typography component="span" sx={{ fontSize: CARD.status.size, fontWeight: CARD.status.weight, lineHeight: CARD.status.lineHeight, color: 'text.primary' }}>
        {label}
      </Typography>
    </Box>
  );
}

/** The text of one concept card, at zoom 1 (the layer scales it). */
export function ConceptCardText({ data }: { data: Record<string, unknown> }) {
  const theme = useTheme();
  const card = data.card as (CardText & { width: number; height: number }) | undefined;
  if (!card) return null;
  const flags = (data.flags as string[] | undefined) ?? [];
  const moreFlags = Number(data.moreFlags ?? 0);
  const muted = data.status === 'none';
  const lineBody = card.bodyIsSource ? CARD.source : CARD.body;
  return (
    <Box sx={{ px: `${CARD.paddingX}px`, py: `${CARD.paddingY}px`, width: card.width, height: card.height, overflow: 'hidden' }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: `${CARD.calculated.gap}px` }}>
        <Typography
          component="p"
          data-part="title"
          sx={{
            flex: 1,
            minWidth: 0,
            fontSize: CARD.title.size,
            fontWeight: CARD.title.weight,
            lineHeight: CARD.title.lineHeight,
            color: muted ? 'text.secondary' : 'text.primary',
            whiteSpace: 'pre-line',
          }}
        >
          {card.title.join('\n')}
        </Typography>
        {Boolean(data.calculated) && (
          <Box
            component="span"
            sx={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: `${CARD.calculated.iconGap}px`,
              px: `${CARD.calculated.paddingX}px`,
              borderRadius: 999,
              border: 1,
              borderColor: 'secondary.main',
              color: 'secondary.main',
              fontSize: CARD.calculated.size,
              lineHeight: `${CARD.calculated.lineHeight}px`,
              whiteSpace: 'nowrap',
            }}
          >
            <CalculatedIcon sx={{ fontSize: CARD.calculated.iconSize }} aria-hidden />
            Calculated
          </Box>
        )}
      </Box>
      {card.body.length > 0 && (
        <Typography
          component="p"
          data-part="body"
          sx={{
            mt: `${CARD.gap}px`,
            fontSize: lineBody.size,
            lineHeight: lineBody.lineHeight,
            color: 'text.secondary',
            fontFamily: card.bodyIsSource ? MONO_FONT : undefined,
            whiteSpace: 'pre-line',
          }}
        >
          {card.body.join('\n')}
        </Typography>
      )}
      {data.view !== 'mapping' && (flags.length > 0 || moreFlags > 0) && (
        <Box sx={{ display: 'flex', gap: `${CARD.chips.gap}px`, mt: `${CARD.gap + 2}px`, height: CARD.chips.height, overflow: 'hidden' }}>
          {flags.map((flag) => (
            <Box
              key={flag}
              component="span"
              sx={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: `${CARD.chips.iconGap}px`,
                px: `${CARD.chips.paddingX}px`,
                borderRadius: 999,
                fontSize: CARD.chips.size,
                bgcolor: alpha(theme.palette.primary.main, CARD.chips.tint),
                color: 'text.primary',
                whiteSpace: 'nowrap',
                maxWidth: CARD.chips.maxWidth,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              <CheckIcon sx={{ fontSize: CARD.chips.iconSize }} aria-hidden />
              {flag}
            </Box>
          ))}
          {moreFlags > 0 && (
            <Box component="span" sx={{ fontSize: CARD.chips.size, color: 'text.secondary', alignSelf: 'center' }}>
              +{moreFlags}
            </Box>
          )}
        </Box>
      )}
      <StatusLine status={(data.status as MappingStatus | null) ?? null} label={String(data.statusLabel ?? '')} />
    </Box>
  );
}

/**
 * The layer: listens to the instance and re-places the cards once per frame
 * at most. Adds `html-text` to the concept nodes while it draws their text,
 * so the canvas title does not show through.
 */
export function CardLabelLayer({ cy, version }: { cy: Core | null; /** Changes when the elements change. */ version?: unknown }) {
  const [state, setState] = useState<LayerState>({ zoom: 1, cards: [] });

  useEffect(() => {
    if (!cy) return undefined;
    let frame = 0;
    let shown: boolean | null = null;
    const update = () => {
      frame = 0;
      const next = placeCards(cy);
      const visible = next.zoom >= CARD_LAYER_MIN_ZOOM;
      if (visible !== shown) {
        shown = visible;
        const concepts = cy.nodes().filter((n) => n.hasClass('concept'));
        if (visible) concepts.addClass('html-text');
        else concepts.removeClass('html-text');
      }
      setState(next);
    };
    const schedule = () => {
      if (frame) return;
      frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(update) : (setTimeout(update, 16) as unknown as number);
    };
    cy.on('render viewport resize add remove position class', schedule);
    // After the canvas has added and laid out the elements (its effect runs after this one).
    schedule();
    return () => {
      if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      cy.off?.('render viewport resize add remove position class', schedule);
    };
  }, [cy, version]);

  return (
    <Box aria-hidden data-testid="card-label-layer" sx={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
      {state.cards.map((card) => (
        <Box
          key={card.id}
          data-card={card.id}
          data-faded={card.faded ? 'true' : undefined}
          sx={{ position: 'absolute', left: 0, top: 0, transformOrigin: '0 0' }}
          style={{ transform: `translate(${card.x}px, ${card.y}px) scale(${state.zoom})`, opacity: card.faded ? FADED_OPACITY : undefined }}
        >
          <ConceptCardText data={card.data} />
        </Box>
      ))}
    </Box>
  );
}
