import { describe, it, expect } from 'vitest';
import { lightTheme, darkTheme } from '../../../theme';
import { buildElements, legendEntries } from '../../../components/ontologies/graph/graphModel';
import {
  CARD_MAX_TEXT_WIDTH,
  CARD_PADDING,
  buildGraphLegend,
  buildGraphStylesheet,
  toCardElements,
} from '../../../components/ontologies/graph/graphStyle';
import type { OntologyGraph } from '../../../types';

type Block = { selector: string; style: Record<string, unknown> };

function block(sheet: unknown, selector: string): Record<string, unknown> {
  const found = (sheet as Block[]).find((b) => b.selector === selector);
  if (!found) throw new Error(`no ${selector}`);
  return found.style;
}

const graph: OntologyGraph = {
  nodes: [
    { id: 'd1', label: 'Dataset', name: 'orders', properties: { label: 'Customer orders and their lines' } },
    { id: 'd2', label: 'Dataset', name: 'customers', properties: {} },
    { id: 'm1', label: 'Metric', name: 'total_revenue', properties: {} },
    { id: 'f1', label: 'Field', name: 'id', properties: {} },
  ],
  edges: [
    { id: 'r', source: 'd1', target: 'd2', type: 'RELATES_TO', properties: {} },
    { id: 'u', source: 'm1', target: 'd1', type: 'USES', properties: {} },
    { id: 'h', source: 'd1', target: 'f1', type: 'HAS_FIELD', properties: {} },
  ],
};

describe('graphStyle', () => {
  describe('buildGraphStylesheet', () => {
    it.each([
      ['light', lightTheme],
      ['dark', darkTheme],
    ])('takes every colour from the %s theme', (_mode, theme) => {
      const sheet = buildGraphStylesheet(theme);
      const p = theme.palette;
      expect(block(sheet, 'node')['background-color']).toBe(p.background.paper);
      expect(block(sheet, 'node').color).toBe(p.text.primary);
      expect(block(sheet, 'node.dataset')['border-color']).toBe(p.primary.main);
      expect(block(sheet, 'node.metric')['border-color']).toBe(p.secondary.main);
      expect(block(sheet, 'node.field')['border-color']).toBe(p.divider);
      expect(block(sheet, 'node:selected')['border-color']).toBe(p.text.primary);
      expect(block(sheet, 'edge')['line-color']).toBe(p.text.disabled);
      expect(block(sheet, 'edge.relates')['line-color']).toBe(p.text.secondary);
      expect(block(sheet, 'edge.uses')['line-color']).toBe(p.secondary.main);
      expect(block(sheet, 'edge.hasField')['line-color']).toBe(p.divider);
    });

    it('draws cards: rounded rectangles sized to their text, wrapped, in the body font', () => {
      const sheet = buildGraphStylesheet(lightTheme);
      const node = block(sheet, 'node');
      expect(node.shape).toBe('round-rectangle');
      expect(node.width).toBe('data(cardWidth)');
      expect(node.height).toBe('data(cardHeight)');
      expect(node.label).toBe('data(label)');
      expect(node['text-wrap']).toBe('wrap');
      expect(node['font-family']).toBe(lightTheme.typography.fontFamily);
      expect(block(sheet, 'node.dataset')['border-width']).toBe(2);
      expect(block(sheet, 'node.dataset')['font-weight']).toBe(600);
    });

    it('gives metrics a different shape so they are told apart without colour', () => {
      const sheet = buildGraphStylesheet(lightTheme);
      expect(block(sheet, 'node.metric').shape).not.toBe(block(sheet, 'node').shape);
      expect(block(sheet, 'edge.uses')['line-style']).toBe('dashed');
      expect(block(sheet, 'edge.hasField')['target-arrow-shape']).toBe('none');
      expect(block(sheet, 'edge')['curve-style']).toBe('bezier');
    });
  });

  describe('toCardElements', () => {
    const model = buildElements(graph, { showFields: false, showMetrics: true });
    const cards = toCardElements(model, 'Inter', () => (text: string) => text.length * 7);

    it('keeps ids, classes and the graph node, and adds the card size', () => {
      const orders = cards.find((c) => c.data.id === 'd1')!;
      expect(orders.classes).toBe('dataset');
      expect(orders.data.graphNode).toBe(graph.nodes[0]);
      expect(orders.data.cardWidth).toBeGreaterThan(0);
      expect(orders.data.cardWidth).toBeLessThanOrEqual(CARD_MAX_TEXT_WIDTH + 2 * CARD_PADDING);
      expect(orders.data.cardHeight).toBeGreaterThan(0);
    });

    it('shows the display name, then the technical name when it differs', () => {
      const orders = cards.find((c) => c.data.id === 'd1')!;
      const lines = String(orders.data.label).split('\n');
      expect(lines[lines.length - 1]).toBe('orders');
      expect(lines.slice(0, -1).join(' ')).toBe('Customer orders and their lines');
      expect(cards.find((c) => c.data.id === 'd2')!.data.label).toBe('customers');
    });

    it('passes edges through untouched', () => {
      const edge = cards.find((c) => c.data.id === 'u')!;
      expect(edge.group).toBe('edges');
      expect(edge.classes).toBe('uses');
      expect(edge.data.source).toBe('m1');
    });
  });

  describe('buildGraphLegend', () => {
    it('lists the entries given, with swatches in the stylesheet colours', () => {
      const model = buildElements(graph, { showFields: false, showMetrics: true });
      const legend = buildGraphLegend(legendEntries(model), lightTheme);
      expect(legend.map((l) => l.label)).toEqual(['Dataset', 'Metric', 'Join', 'Uses']);
      const p = lightTheme.palette;
      expect(legend[0].swatch).toMatchObject({ type: 'node', shape: 'round', borderColor: p.primary.main });
      expect(legend[1].swatch).toMatchObject({ type: 'node', shape: 'cut', borderColor: p.secondary.main });
      expect(legend[3].swatch).toMatchObject({ type: 'edge', color: p.secondary.main, dashed: true });
    });
  });
});
