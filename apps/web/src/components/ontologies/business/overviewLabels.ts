/**
 * Where the Overview's domain titles and names go, at a fixed text size
 * whatever the zoom (#512): shared by the HTML layers on screen
 * (`OverviewLayers`) and by the picture download (`overviewPaint`), so both
 * place them by the same rules. Also the measures of an attribute card's
 * content and the attributes themselves. Pure apart from the request.
 */
import { ATTRIBUTES_MAX_CONCEPTS, getConceptAttributes } from '../../../services/businessOntology';
import type { BusinessOverview, ConceptAttribute } from '../../../services/businessOntology';
import { canvasMeasure } from '../graph/graphLabel';
import type { MeasureText } from '../graph/graphLabel';
import type { OverviewBlock, OverviewLayout, OverviewShow } from './overviewLayout';
import {
  MAX_NAMES_IN_VIEW,
  MAX_NAME_CANDIDATES,
  clampNameToBlock,
  cullLabelOptions,
  cullLabels,
  fitTitle,
  titleRoom,
} from './overviewModel';
import type { ConceptBoxes, ScreenBox } from './overviewModel';

/** A name: a small label, centred, on a tint of the ground. */
export const NAME_LABEL = { size: 12, weight: 600, height: 16, maxWidth: 168, paddingX: 4, radius: 4, surface: 0.82 } as const;
/** A domain title and its count, on one baseline. */
export const TITLE_LABEL = { size: 13, weight: 700, height: 20, letterSpacing: 0.5, gap: 8, countSize: 12, offset: 2 } as const;
/** A pill or card at least this wide on screen carries its name itself, cut to its width; a smaller one gets a free label, as a dot does. */
export const NAME_ON_BOX_MIN = 48;
/** Space kept between a name and the sides of the pill or card it sits on. */
const NAME_BOX_INSET = 3;
/** A block narrower than this on screen gets no title. */
export const TITLE_MIN_BLOCK = 44;
/** The measure can run before the web font has loaded: boxes are sized a little wider than measured. */
const MEASURE_SLACK = 1.12;

/** The content of an attribute card, in CSS px at zoom 1. */
export const ATTRIBUTE_TEXT = {
  paddingX: 12,
  paddingY: 10,
  name: { size: 13, weight: 600, lineHeight: 18 },
  rowsTop: 6,
  row: { height: 20, gap: 6, size: 12 },
  badge: { size: 9.5, weight: 700, lineHeight: 13, paddingX: 4, radius: 4 },
  /** The value type: at most this share of the row. */
  type: { size: 11, share: 0.45 },
  footer: { size: 11.5, lineHeight: 18 },
} as const;

const nf = new Intl.NumberFormat('en');
const conceptsText = (n: number) => `${nf.format(n)} ${n === 1 ? 'concept' : 'concepts'}`;

export interface PlacedTitle extends ScreenBox {
  key: string;
  name: string;
  count: string;
  showCount: boolean;
  domain: number;
}

export interface PlacedName extends ScreenBox {
  i: number;
}

export interface LabelMeasures {
  name: MeasureText;
  title: MeasureText;
  count: MeasureText;
}

export function labelMeasures(fontFamily: string): LabelMeasures {
  return {
    name: canvasMeasure(`${NAME_LABEL.weight} ${NAME_LABEL.size}px ${fontFamily}`, NAME_LABEL.size),
    title: canvasMeasure(`${TITLE_LABEL.weight} ${TITLE_LABEL.size}px ${fontFamily}`, TITLE_LABEL.size),
    count: canvasMeasure(`400 ${TITLE_LABEL.countSize}px ${fontFamily}`, TITLE_LABEL.countSize),
  };
}

/** Concepts by importance: most connected first, then in their order. */
export function conceptOrder(overview: BusinessOverview): number[] {
  return Array.from({ length: overview.names.length }, (_, i) => i).sort((a, b) => (overview.degree[b] ?? 0) - (overview.degree[a] ?? 0) || a - b);
}

/** The view the labels are placed in: text px per model unit, and where the model's origin is. */
export interface LabelView {
  zoom: number;
  pan: { x: number; y: number };
  width: number;
  height: number;
}

/**
 * Domain titles: above the top-left corner of each block; a title may run up
 * to the next title of its row, loses its count first, then is cut.
 */
export function placeTitles(layout: OverviewLayout, view: LabelView, measures: LabelMeasures, minBlock: number = TITLE_MIN_BLOCK): PlacedTitle[] {
  const { zoom, pan, width, height } = view;
  const blocks: OverviewBlock[] = layout.unconnected ? [...layout.blocks, layout.unconnected] : layout.blocks;
  const shown = blocks
    .map((b) => ({ b, left: b.x * zoom + pan.x, top: b.y * zoom + pan.y - TITLE_LABEL.height - TITLE_LABEL.offset, blockWidth: b.w * zoom }))
    .filter((t) => t.blockWidth >= minBlock);
  const candidates: PlacedTitle[] = [];
  shown.forEach((t, index) => {
    if (t.top > height || t.top + TITLE_LABEL.height < 0 || t.left > width) return;
    const room = titleRoom(shown, index);
    if (room < TITLE_MIN_BLOCK) return;
    const name = t.b.name.toUpperCase();
    const count = conceptsText(t.b.count);
    // Letter spacing of the title adds a little to every letter.
    const nameWidth = Math.ceil((measures.title(name) + name.length * TITLE_LABEL.letterSpacing) * MEASURE_SLACK) + 2;
    const fit = fitTitle(nameWidth, Math.ceil(measures.count(count) * MEASURE_SLACK) + 2, room);
    if (t.left + fit.width < 0) return;
    candidates.push({ key: `t:${t.b.domain}`, left: t.left, top: t.top, width: fit.width, height: TITLE_LABEL.height, name, count, showCount: fit.showCount, domain: t.b.domain });
  });
  return cullLabels(candidates, [], candidates.length);
}

/**
 * Names: most connected first, the ones that overlap no title and no name
 * already placed, each centred on its concept (above or below a dot) and kept
 * inside its own block.
 */
export function placeNames(options: {
  overview: BusinessOverview;
  layout: OverviewLayout;
  /** The positions now. */
  boxes: ConceptBoxes;
  show: OverviewShow;
  view: LabelView;
  /** Indices of the concepts in view. */
  inView: readonly number[];
  /** `conceptOrder(overview)`. */
  order: readonly number[];
  occupied: readonly ScreenBox[];
  measures: LabelMeasures;
  /** Width per concept, kept by the caller between calls. */
  widths?: Map<number, number>;
  max?: number;
  maxCandidates?: number;
}): PlacedName[] {
  const { overview, layout, boxes, show, view, inView, order, occupied, measures, widths, max = MAX_NAMES_IN_VIEW, maxCandidates = MAX_NAME_CANDIDATES } = options;
  const { zoom, pan } = view;
  const blockOf = new Map(layout.blocks.map((b) => [b.domain, b]));
  const visible = new Uint8Array(overview.names.length);
  for (const i of inView) visible[i] = 1;
  const candidates: PlacedName[][] = [];
  for (const i of order) {
    if (!visible[i]) continue;
    if (candidates.length >= maxCandidates) break;
    let textWidth = widths?.get(i);
    if (textWidth === undefined) {
      textWidth = Math.min(NAME_LABEL.maxWidth, Math.ceil(measures.name(overview.names[i]) * MEASURE_SLACK) + 10);
      widths?.set(i, textWidth);
    }
    const sx = boxes.x[i] * zoom + pan.x;
    const sy = boxes.y[i] * zoom + pan.y;
    const d = overview.domain[i];
    const drawn = show === 'dots' ? 0 : boxes.w[i] * zoom;
    let nameWidth = textWidth;
    let left: number | null;
    if (drawn >= NAME_ON_BOX_MIN) {
      // On its pill or card: never wider than the box, cut with an ellipsis.
      nameWidth = Math.min(textWidth, Math.floor(drawn) - 2 * NAME_BOX_INSET);
      left = sx - nameWidth / 2;
    } else {
      const own = layout.linked[i] === 1 || !layout.unconnected ? blockOf.get(d) : layout.unconnected;
      // A concept dragged out of its block keeps its name on itself.
      const inside = own && boxes.x[i] >= own.x && boxes.x[i] <= own.x + own.w && boxes.y[i] >= own.y && boxes.y[i] <= own.y + own.h;
      left = clampNameToBlock(sx, textWidth, inside ? { left: own.x * zoom + pan.x, width: own.w * zoom } : null, layout.hubs[d] === i);
    }
    if (left === null) continue;
    const at = left;
    const box = (top: number): PlacedName => ({ i, left: at, top, width: nameWidth, height: NAME_LABEL.height });
    const half = (boxes.h[i] * zoom) / 2;
    // Above a dot, else below it; over the block a pill or card has become.
    candidates.push(show === 'dots' ? [box(sy - half - NAME_LABEL.height - 2), box(sy + half + 2)] : [box(sy - NAME_LABEL.height / 2)]);
  }
  return cullLabelOptions(candidates, occupied, max);
}

// --- Attributes ---------------------------------------------------------------

export type AttributeState =
  | { status: 'loading' }
  | { status: 'ready'; total: number; attributes: ConceptAttribute[] }
  /** Not a concept the API knows, or the request failed: the name only. */
  | { status: 'none' };

/** Attributes per concept name, kept while the overview lives. */
export type AttributeCache = Map<string, AttributeState>;

/** Ask for the attributes of at most `ATTRIBUTES_MAX_CONCEPTS` concepts. */
export async function fetchAttributes(ontologyId: string, names: readonly string[]): Promise<AttributeCache> {
  const res = await getConceptAttributes(ontologyId, [...names]);
  const got = new Map(res.items.map((item) => [item.concept, item]));
  return new Map(
    names.map((name): [string, AttributeState] => {
      const item = got.get(name);
      return [name, item ? { status: 'ready', total: item.total, attributes: item.attributes } : { status: 'none' }];
    }),
  );
}

/**
 * The attributes of every concept named, for a picture: what the cache holds,
 * the rest asked for, at most 100 names a request. `failed` when a request
 * did not succeed; its concepts are then left out.
 */
export async function loadAttributes(ontologyId: string, names: readonly string[], cache: AttributeCache): Promise<{ states: AttributeCache; failed: boolean }> {
  const states: AttributeCache = new Map();
  const missing: string[] = [];
  for (const name of new Set(names)) {
    const known = cache.get(name);
    if (known?.status === 'ready') states.set(name, known);
    else missing.push(name);
  }
  const requests: Promise<AttributeCache>[] = [];
  for (let k = 0; k < missing.length; k += ATTRIBUTES_MAX_CONCEPTS) {
    requests.push(fetchAttributes(ontologyId, missing.slice(k, k + ATTRIBUTES_MAX_CONCEPTS)));
  }
  let failed = false;
  for (const result of await Promise.allSettled(requests)) {
    if (result.status === 'rejected') {
      failed = true;
      continue;
    }
    for (const [name, state] of result.value) {
      states.set(name, state);
      cache.set(name, state);
    }
  }
  return { states, failed };
}
