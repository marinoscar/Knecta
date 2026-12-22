/**
 * The Overview's HTML layers in a downloaded picture (#537): domain titles,
 * the names of dots and the content of the attribute cards, painted as vector
 * text by the placement rules of the screen (`overviewLabels`), at the size of
 * the file and without the screen's limit of 60 names.
 */
import { alpha } from '@mui/material';
import type { Theme } from '@mui/material';
import type { Core, StylesheetJson } from 'cytoscape';
import type { BusinessOverview } from '../../../services/businessOntology';
import { domainColour } from '../../../theme/brand';
import type { GraphPngPainter, ModelBox, PaintInfo } from '../graph/graphPng';
import { paintDot, paintText, roundedRect, textWidth } from '../graph/graphPaint';
import type { Ctx } from '../graph/graphPaint';
import { graphFontFamily } from '../graph/graphStyle';
import { ATTRIBUTE_CARD, PILL } from './overviewLayout';
import type { OverviewLayout, OverviewShow } from './overviewLayout';
import { cardFooter, conceptsInView, pickCardRows } from './overviewModel';
import type { ConceptBoxes } from './overviewModel';
import { ATTRIBUTE_TEXT, NAME_LABEL, TITLE_LABEL, conceptOrder, labelMeasures, placeNames, placeTitles } from './overviewLabels';
import type { AttributeCache, AttributeState, LabelView, PlacedName, PlacedTitle } from './overviewLabels';

/** Attribute cards list their attributes in a file for at most this many concepts. */
export const MAX_EXPORT_ATTRIBUTE_CARDS = 150;

/**
 * File px per text px of the fixed-size text. Never smaller than readable in
 * the file; larger when the drawing is, as the screen shows it at 100% (titles)
 * or fully zoomed in (names of dots). On a very wide drawing the titles shrink
 * a little so that they still fit over their blocks.
 */
export function labelUnits(scale: number, longEdge: number, show: OverviewShow): { title: number; name: number } {
  const readable = longEdge / 2560;
  return {
    title: Math.max(longEdge / 3840, Math.min(2 * scale, Math.max(readable, show === 'dots' ? scale / 2 : scale))),
    name: Math.max(readable, scale / 3),
  };
}

/** Where every concept of the drawing is (its data `i`, `w`, `h`). */
export function boxesOf(cy: Core, count: number): ConceptBoxes {
  const boxes = { x: new Array<number>(count).fill(NaN), y: new Array<number>(count).fill(NaN), w: new Array<number>(count).fill(0), h: new Array<number>(count).fill(0) };
  cy.nodes().forEach((node) => {
    const data = node.data() as Record<string, unknown>;
    const i = Number(data.i);
    if (data.kind === 'block' || !Number.isInteger(i) || i < 0 || i >= count) return;
    const at = node.position();
    boxes.x[i] = at.x;
    boxes.y[i] = at.y;
    boxes.w[i] = Number(data.w);
    boxes.h[i] = Number(data.h);
  });
  return boxes;
}

interface PlacedLabels {
  titles: PlacedTitle[];
  names: PlacedName[];
  /** Model units per text px. */
  titleSize: number;
  nameSize: number;
  boxes: ConceptBoxes;
}

/** Titles and names of a picture, in text px from the model's origin. */
export function placeExportLabels(overview: BusinessOverview, layout: OverviewLayout, info: PaintInfo, fontFamily: string): PlacedLabels {
  const { area, scale, longEdge, cy } = info;
  const units = labelUnits(scale, longEdge, layout.show);
  const titleSize = units.title / scale;
  const nameSize = units.name / scale;
  const measures = labelMeasures(fontFamily);
  const view = (size: number): LabelView => ({
    zoom: 1 / size,
    pan: { x: -area.x1 / size, y: -area.y1 / size },
    width: (area.x2 - area.x1) / size,
    height: (area.y2 - area.y1) / size,
  });
  const boxes = boxesOf(cy, overview.names.length);
  const titles = placeTitles(layout, view(titleSize), measures, 0);
  let names: PlacedName[] = [];
  if (layout.show === 'dots') {
    const ratio = titleSize / nameSize;
    names = placeNames({
      overview,
      layout,
      boxes,
      show: 'dots',
      view: view(nameSize),
      inView: conceptsInView(boxes, area),
      order: conceptOrder(overview),
      occupied: titles.map((t) => ({ left: t.left * ratio, top: t.top * ratio, width: t.width * ratio, height: t.height * ratio })),
      measures,
      max: Infinity,
      maxCandidates: Infinity,
    });
  }
  return { titles, names, titleSize, nameSize, boxes };
}

/**
 * Widths of an attribute's name and value type in a row, as flexbox shares
 * them: the type takes at most its share, and both shrink when they do not fit.
 */
export function rowWidths(room: number, rowWidth: number, name: number, type: number): { name: number; type: number } {
  const cap = rowWidth * ATTRIBUTE_TEXT.type.share;
  const typeWidth = name + Math.min(type, cap) <= room ? Math.min(type, cap) : Math.min(cap, (type * room) / Math.max(name + type, 1));
  return { name: Math.max(room - typeWidth, 0), type: typeWidth };
}

/** Paint the content of one attribute card whose top-left corner is the origin. */
export function paintAttributeCard(ctx: Ctx, name: string, state: AttributeState | undefined, linked: boolean, theme: Theme): void {
  const p = theme.palette;
  const family = graphFontFamily(theme);
  const t = ATTRIBUTE_TEXT;
  const x = t.paddingX;
  const width = ATTRIBUTE_CARD.width - 2 * t.paddingX;
  paintText(ctx, name, { ...t.name, family, x, top: t.paddingY, color: p.text.primary, maxWidth: width });

  const ready = state?.status === 'ready' ? state : null;
  const picked = ready ? pickCardRows(ready.attributes, ready.total) : null;
  picked?.rows.forEach((row, k) => {
    const top = t.paddingY + t.name.lineHeight + t.rowsTop + k * t.row.height;
    let left = x;
    if (row.identifier) {
      const badge = { size: t.badge.size, weight: t.badge.weight, family };
      const w = 2 + 2 * t.badge.paddingX + textWidth(ctx, 'ID', badge);
      const h = t.badge.lineHeight + 2;
      const y = top + (t.row.height - h) / 2;
      roundedRect(ctx, left + 0.5, y + 0.5, w - 1, h - 1, t.badge.radius);
      ctx.strokeStyle = p.primary.main;
      ctx.lineWidth = 1;
      ctx.stroke();
      paintText(ctx, 'ID', { ...badge, x: left + 1 + t.badge.paddingX, top: y + 1, lineHeight: t.badge.lineHeight, color: p.primary.main });
      left += w + t.row.gap;
    }
    const nameFont = { size: t.row.size, family };
    const typeFont = { size: t.type.size, family };
    const room = x + width - left - (row.valueType ? t.row.gap : 0);
    const widths = rowWidths(room, width, textWidth(ctx, row.name, nameFont), row.valueType ? textWidth(ctx, row.valueType, typeFont) : 0);
    paintText(ctx, row.name, { ...nameFont, x: left, top, lineHeight: t.row.height, color: p.text.primary, maxWidth: widths.name + 0.1 });
    if (row.valueType) {
      paintText(ctx, row.valueType, { ...typeFont, x: x + width - widths.type, top, lineHeight: t.row.height, color: p.text.secondary, maxWidth: widths.type + 0.1 });
    }
  });

  const footer = ready && picked ? cardFooter(ready.total, picked.more, linked) : linked ? '' : 'Not connected';
  if (footer) {
    paintText(ctx, footer, {
      ...t.footer,
      weight: linked ? 400 : 600,
      family,
      x,
      top: ATTRIBUTE_CARD.height - t.paddingY - t.footer.lineHeight,
      color: linked ? p.text.secondary : p.warning.main,
      maxWidth: width,
    });
  }
}

function paintTitle(ctx: Ctx, title: PlacedTitle, theme: Theme): void {
  const p = theme.palette;
  const family = graphFontFamily(theme);
  const { size, weight, letterSpacing, height, gap, countSize } = TITLE_LABEL;
  const color = title.domain >= 0 ? domainColour(p.mode, title.domain) : p.text.secondary;
  const name = paintText(ctx, title.name, {
    size,
    weight,
    letterSpacing,
    family,
    x: title.left,
    top: title.top,
    lineHeight: height,
    color,
    // With its count the title was given its whole width; without, it may have to be cut.
    maxWidth: title.showCount ? undefined : title.width - title.name.length * letterSpacing,
  });
  if (!title.showCount) return;
  const width = textWidth(ctx, name, { size, weight, family }) + name.length * letterSpacing;
  // Half the difference of the sizes puts both on one baseline.
  paintText(ctx, title.count, { size: countSize, family, x: title.left + width + gap, top: title.top + (size - countSize) * 0.365, lineHeight: height, color: p.text.secondary });
}

/**
 * The painter of the Overview. `attributes` is given when the cards show
 * their attributes; without it the canvas draws each card's name.
 */
export function overviewPainter(overview: BusinessOverview, layout: OverviewLayout, theme: Theme, attributes?: AttributeCache | null): GraphPngPainter {
  const family = graphFontFamily(theme);
  const p = theme.palette;
  const cards = layout.show === 'attributes' && !!attributes;
  const attributeText = attributes
    ? [...attributes.values()].flatMap((s) => (s.status === 'ready' ? s.attributes.map((a) => a.name + (a.valueType ?? '')) : [])).join('')
    : '';
  return {
    ownsText: cards ? (data) => data.kind === 'card' : undefined,
    // The dot of a pill is an image the canvas loads late: painted here instead.
    extraStyle: layout.show === 'names' ? ([{ selector: 'node.pill', style: { 'background-image': 'none' } }] as StylesheetJson) : undefined,
    text: attributeText + overview.domains.join('').toUpperCase(),
    extraBounds: (info) => {
      // Room around the elements, so that no title at their edge counts as out of view.
      const w = info.area.x2 - info.area.x1;
      const h = info.area.y2 - info.area.y1;
      const area: ModelBox = { x1: info.area.x1 - w, y1: info.area.y1 - h, x2: info.area.x2 + w, y2: info.area.y2 + h };
      const { titles, names, titleSize, nameSize } = placeExportLabels(overview, layout, { ...info, area }, family);
      const box: ModelBox = { x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity };
      const add = (label: { left: number; top: number; width: number; height: number }, size: number) => {
        box.x1 = Math.min(box.x1, area.x1 + label.left * size);
        box.y1 = Math.min(box.y1, area.y1 + label.top * size);
        box.x2 = Math.max(box.x2, area.x1 + (label.left + label.width) * size);
        box.y2 = Math.max(box.y2, area.y1 + (label.top + label.height) * size);
      };
      titles.forEach((title) => add(title, titleSize));
      names.forEach((name) => add(name, nameSize));
      return Number.isFinite(box.x1) ? box : null;
    },
    paint: (ctx, info) => {
      const { area } = info;
      const { titles, names, titleSize, nameSize, boxes } = placeExportLabels(overview, layout, info, family);
      if (layout.show !== 'dots') {
        for (const i of conceptsInView(boxes, area)) {
          ctx.save();
          ctx.translate(boxes.x[i] - boxes.w[i] / 2, boxes.y[i] - boxes.h[i] / 2);
          if (layout.show === 'names') paintDot(ctx, PILL.dotX, PILL.height / 2, PILL.dotRadius, domainColour(p.mode, overview.domain[i] ?? 0));
          else if (cards) paintAttributeCard(ctx, overview.names[i], attributes?.get(overview.names[i]), layout.linked[i] === 1, theme);
          ctx.restore();
        }
      }
      ctx.save();
      ctx.translate(area.x1, area.y1);
      ctx.scale(nameSize, nameSize);
      for (const name of names) {
        roundedRect(ctx, name.left, name.top, name.width, name.height, NAME_LABEL.radius);
        ctx.fillStyle = alpha(p.background.default, NAME_LABEL.surface);
        ctx.fill();
        paintText(ctx, overview.names[name.i], {
          size: NAME_LABEL.size,
          weight: NAME_LABEL.weight,
          family,
          x: name.left + name.width / 2,
          align: 'center',
          top: name.top,
          lineHeight: name.height,
          color: p.text.primary,
          maxWidth: name.width - 2 * NAME_LABEL.paddingX,
        });
      }
      ctx.restore();
      ctx.save();
      ctx.translate(area.x1, area.y1);
      ctx.scale(titleSize, titleSize);
      titles.forEach((title) => paintTitle(ctx, title, theme));
      ctx.restore();
    },
  };
}
