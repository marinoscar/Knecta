/**
 * The text of the concept cards in a downloaded picture (#537): what
 * `ConceptCardText` draws as HTML, painted on the canvas from the same card
 * data and measures (`CARD`), one unit per CSS pixel of the card.
 */
import { alpha } from '@mui/material';
import type { Theme } from '@mui/material';
import type { MappingStatus } from '../../../services/businessOntology';
import type { GraphPngPainter } from '../graph/graphPng';
import { paintDot, paintIcon, paintText, roundedRect, textWidth } from '../graph/graphPaint';
import type { Ctx } from '../graph/graphPaint';
import { wrapText } from '../graph/graphLabel';
import { graphFontFamily } from '../graph/graphStyle';
import { CARD, CARD_TEXT_WIDTH, MONO_FONT, statusColors } from './businessGraphStyle';
import type { CardText } from './businessGraphStyle';

type Card = CardText & { width: number; height: number };

/** The widths of the flag chips of one row: at most `maxWidth` each, shrunk together when the row is full. */
export function chipWidths(natural: readonly number[], room: number): number[] {
  const { gap, maxWidth } = CARD.chips;
  const widths = natural.map((w) => Math.min(w, maxWidth));
  const total = widths.reduce((sum, w) => sum + w, 0);
  const free = room - gap * Math.max(0, widths.length - 1);
  return total <= free ? widths : widths.map((w) => (w * Math.max(free, 0)) / total);
}

/** Paint the text of one card whose top-left corner is the origin. */
export function paintConceptCard(ctx: Ctx, data: Record<string, unknown>, theme: Theme): void {
  const card = data.card as Card | undefined;
  if (!card) return;
  const p = theme.palette;
  const family = graphFontFamily(theme);
  const x = CARD.paddingX;
  let y = CARD.paddingY;

  let titleRoom = CARD_TEXT_WIDTH;
  if (data.calculated) {
    const chip = CARD.calculated;
    const font = { size: chip.size, family };
    const label = 'Calculated';
    const w = 2 + 2 * chip.paddingX + chip.iconSize + chip.iconGap + textWidth(ctx, label, font);
    const h = chip.lineHeight + 2;
    const left = card.width - CARD.paddingX - w;
    titleRoom = CARD_TEXT_WIDTH - w - chip.gap;
    roundedRect(ctx, left + 0.5, y + 0.5, w - 1, h - 1, h / 2);
    ctx.strokeStyle = p.secondary.main;
    ctx.lineWidth = 1;
    ctx.stroke();
    paintIcon(ctx, 'functions', left + 1 + chip.paddingX, y + (h - chip.iconSize) / 2, chip.iconSize, p.secondary.main);
    paintText(ctx, label, { ...font, x: left + 1 + chip.paddingX + chip.iconSize + chip.iconGap, top: y + 1, lineHeight: chip.lineHeight, color: p.secondary.main });
  }

  const titleFont = { size: CARD.title.size, weight: CARD.title.weight, family };
  // Beside the Calculated chip the title has less room than the card was sized for: it wraps again, as in HTML.
  const titleLines = data.calculated
    ? card.title.flatMap((line) => wrapText(line, titleRoom, Infinity, (t) => textWidth(ctx, t, titleFont)))
    : card.title;
  const titleHeight = CARD.title.size * CARD.title.lineHeight;
  for (const line of titleLines) {
    paintText(ctx, line, { ...titleFont, x, top: y, lineHeight: titleHeight, color: data.status === 'none' ? p.text.secondary : p.text.primary });
    y += titleHeight;
  }

  if (card.body.length > 0) {
    const body = card.bodyIsSource ? CARD.source : CARD.body;
    const lineHeight = body.size * body.lineHeight;
    y += CARD.gap;
    for (const line of card.body) {
      paintText(ctx, line, { size: body.size, family: card.bodyIsSource ? MONO_FONT : family, x, top: y, lineHeight, color: p.text.secondary });
      y += lineHeight;
    }
  }

  const flags = (data.flags as string[] | undefined) ?? [];
  const moreFlags = Number(data.moreFlags ?? 0);
  if (data.view !== 'mapping' && (flags.length > 0 || moreFlags > 0)) {
    const chip = CARD.chips;
    const font = { size: chip.size, family };
    y += CARD.gap + 2;
    const lead = chip.paddingX + chip.iconSize + chip.iconGap;
    const more = `+${moreFlags}`;
    const moreRoom = moreFlags > 0 ? textWidth(ctx, more, font) + chip.gap : 0;
    const widths = chipWidths(
      flags.map((flag) => lead + textWidth(ctx, flag, font) + chip.paddingX),
      CARD_TEXT_WIDTH - moreRoom,
    );
    let left = x;
    flags.forEach((flag, i) => {
      roundedRect(ctx, left, y, widths[i], chip.height, chip.height / 2);
      ctx.fillStyle = alpha(p.primary.main, chip.tint);
      ctx.fill();
      paintIcon(ctx, 'check', left + chip.paddingX, y + (chip.height - chip.iconSize) / 2, chip.iconSize, p.text.primary);
      // A hair of room, so that rounding never cuts a flag that fits.
      paintText(ctx, flag, { ...font, x: left + lead, top: y, lineHeight: chip.height, color: p.text.primary, maxWidth: widths[i] - lead - chip.paddingX + 0.1 });
      left += widths[i] + chip.gap;
    });
    if (moreFlags > 0) paintText(ctx, more, { ...font, x: left, top: y, lineHeight: chip.height, color: p.text.secondary });
    y += chip.height;
  }

  const status = (data.status as MappingStatus | null) ?? null;
  const label = String(data.statusLabel ?? '');
  if (status && label) {
    const { size, weight, lineHeight, dot, dotBorder, gap } = CARD.status;
    const color = statusColors(theme)[status];
    const height = size * lineHeight;
    y += CARD.gap + 2;
    paintDot(ctx, x + dot / 2, y + height / 2, (dot - dotBorder) / 2, status === 'none' ? null : color, { color, width: dotBorder });
    paintText(ctx, label, { size, weight, family, x: x + dot + gap, top: y, lineHeight: height, color: p.text.primary });
  }
}

const isCard = (data: Record<string, unknown>) => data.kind === 'concept' && !!data.card;

/** The painter of the Business and Mapping views. */
export function conceptCardPainter(theme: Theme): GraphPngPainter {
  return {
    ownsText: isCard,
    fonts: [`${CARD.source.weight} ${CARD.source.size}px ${MONO_FONT}`],
    text: 'Calculated+0123456789',
    paint: (ctx, { cy, area }) => {
      cy.nodes().forEach((node) => {
        const data = node.data() as Record<string, unknown>;
        if (!isCard(data)) return;
        const { width, height } = data.card as Card;
        const at = node.position();
        const left = at.x - width / 2;
        const top = at.y - height / 2;
        if (left > area.x2 || left + width < area.x1 || top > area.y2 || top + height < area.y1) return;
        ctx.save();
        ctx.translate(left, top);
        ctx.beginPath();
        ctx.rect(0, 0, width, height);
        ctx.clip();
        paintConceptCard(ctx, data, theme);
        ctx.restore();
      });
    },
  };
}
