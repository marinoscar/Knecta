/**
 * Pure view model of the Domains view (epic #202, BO.12): one bubble per
 * domain, sized by its number of concepts, lines between domains labelled with
 * the number of links that cross, and the attention text of a domain whose
 * concepts lack data or disagree. Positions are computed here, deterministic
 * for the same summary, so the drawing is the same on every load.
 */
import type { BusinessSummary } from '../../../services/businessOntology';

export const domainId = (name: string) => `d:${name}`;
export const domainLinkId = (from: string, to: string) => `dl:${from}\u0000${to}`;

/** Width "No concepts yet" takes on one line at the bubbles' font (15 px, semibold). */
export const EMPTY_TEXT_WIDTH = 126;
/** Line height of the two lines of a bubble (name, then count). */
export const BUBBLE_LINE_HEIGHT = 15 * 1.35;
/** Bubble diameters, in model units. The smallest holds a name over "No concepts yet" (#1296). */
export const BUBBLE_MIN = 136;
export const BUBBLE_MAX = 210;
/** Space between two bubbles on a ring. */
const BUBBLE_GAP = 70;

export interface DomainElement {
  group: 'nodes' | 'edges';
  data: Record<string, unknown>;
  classes?: string;
  position?: { x: number; y: number };
}

type Attention = BusinessSummary['domains'][number]['attention'];

/** What a domain without concepts says, everywhere. */
export const NO_CONCEPTS_TEXT = 'No concepts yet';

const nf = new Intl.NumberFormat('en');

function plural(n: number, one: string, many: string): string {
  return `${nf.format(n)} ${n === 1 ? one : many}`;
}

/** "4 without data · 2 conflicts" (nothing when the domain needs no attention). */
export function attentionText(attention: Attention): string {
  const parts: string[] = [];
  if (attention.none > 0) parts.push(`${nf.format(attention.none)} without data`);
  if (attention.conflicting > 0) parts.push(plural(attention.conflicting, 'conflict', 'conflicts'));
  if (attention.partial > 0) parts.push(`${nf.format(attention.partial)} partly mapped`);
  return parts.join(' \u00b7 ');
}

export function needsAttention(attention: Attention): boolean {
  return attention.none + attention.conflicting + attention.partial > 0;
}

/** Diameter of a bubble: the area grows with the number of concepts. */
export function bubbleSize(concepts: number, max: number): number {
  if (max <= 0) return BUBBLE_MIN;
  return Math.round(BUBBLE_MIN + (BUBBLE_MAX - BUBBLE_MIN) * Math.sqrt(Math.max(0, concepts) / max));
}

/** Width the text of a bubble wraps at: never less than "No concepts yet" needs. */
export function bubbleTextWidth(size: number): number {
  return Math.max(EMPTY_TEXT_WIDTH, Math.round(size * 0.82));
}

/**
 * Concentric rings: the largest domain in the middle, then rings of the
 * next ones by size, each ring wide enough for its bubbles. Same input, same
 * positions.
 */
export function layoutDomains(sizes: number[]): Array<{ x: number; y: number }> {
  const order = sizes.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s || a.i - b.i);
  const out: Array<{ x: number; y: number }> = sizes.map(() => ({ x: 0, y: 0 }));
  if (order.length === 0) return out;
  out[order[0].i] = { x: 0, y: 0 };
  let k = 1;
  let radius = order[0].s / 2;
  let ring = 0;
  while (k < order.length) {
    ring += 1;
    // How many fit on this ring: start from the biggest left and the circumference.
    const biggest = order[k].s;
    const r = radius + BUBBLE_GAP + biggest / 2;
    const capacity = Math.max(3, Math.floor((2 * Math.PI * r) / (biggest + BUBBLE_GAP)));
    const members = order.slice(k, k + capacity);
    // Rings alternate their start angle so lines between rings cross less.
    const offset = ring % 2 === 0 ? Math.PI / members.length : -Math.PI / 2;
    members.forEach((m, j) => {
      const angle = offset + (2 * Math.PI * j) / members.length;
      // A slightly elliptical ring suits a wide canvas.
      out[m.i] = { x: Math.round(r * 1.35 * Math.cos(angle)), y: Math.round(r * Math.sin(angle)) };
    });
    k += members.length;
    radius = r + biggest / 2;
  }
  return out;
}

/** Bubbles and lines of a summary. */
export function buildDomainElements(summary: BusinessSummary): DomainElement[] {
  const domains = summary.domains;
  const max = Math.max(0, ...domains.map((d) => d.concepts));
  const sizes = domains.map((d) => bubbleSize(d.concepts, max));
  const positions = layoutDomains(sizes);
  const known = new Set(domains.map((d) => d.name));

  const nodes: DomainElement[] = domains.map((d, i) => {
    const attention = attentionText(d.attention);
    return {
      group: 'nodes',
      data: {
        id: domainId(d.name),
        kind: 'domain',
        name: d.name,
        index: i,
        concepts: d.concepts,
        countText: d.concepts === 0 ? NO_CONCEPTS_TEXT : plural(d.concepts, 'concept', 'concepts'),
        attentionText: attention,
        size: sizes[i],
      },
      classes: ['domain', attention ? 'attention' : '', d.concepts === 0 ? 'empty' : ''].filter(Boolean).join(' '),
      position: positions[i],
    };
  });

  const maxLinks = Math.max(1, ...summary.domainLinks.map((l) => l.count));
  const edges: DomainElement[] = summary.domainLinks
    .filter((l) => l.from !== l.to && known.has(l.from) && known.has(l.to) && l.count > 0)
    .map((l) => ({
      group: 'edges',
      data: {
        id: domainLinkId(l.from, l.to),
        kind: 'domainLink',
        source: domainId(l.from),
        target: domainId(l.to),
        count: l.count,
        label: nf.format(l.count),
        width: 1.5 + 4.5 * (l.count / maxLinks),
      },
      classes: 'domainLink',
    }));

  return [...nodes, ...edges];
}

/** "12 domains · 412 concepts" */
export function domainsCountText(summary: BusinessSummary): string {
  return `${plural(summary.domains.length, 'domain', 'domains')} \u00b7 ${plural(summary.concepts, 'concept', 'concepts')}`;
}
