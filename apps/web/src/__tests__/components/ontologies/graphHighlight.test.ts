import { describe, it, expect } from 'vitest';
import type { Core } from 'cytoscape';
import {
  applyHighlight,
  closedNeighbourhood,
  FADED_CLASS,
  FADED_OPACITY,
  HIGHLIGHTED_CLASS,
  highlightStyles,
} from '../../../components/ontologies/graph/graphHighlight';
import { FakeCy } from '../../helpers/cytoscapeMock';

const nodes = ['a', 'b', 'c', 'd', 'r'];
const edges = [
  { id: 'ab', source: 'a', target: 'b' },
  { id: 'cb', source: 'c', target: 'b' },
  { id: 'cd', source: 'c', target: 'd' },
  // a relationship node joined to each role player
  { id: 'ra', source: 'r', target: 'a' },
  { id: 'rc', source: 'c', target: 'r' },
  { id: 'rd', source: 'r', target: 'd' },
];

function fakeCy(): FakeCy {
  const cy = new FakeCy({});
  cy.add([
    ...nodes.map((id) => ({ group: 'nodes', data: { id } })),
    ...edges.map((e) => ({ group: 'edges', data: { ...e }, classes: 'link' })),
  ]);
  return cy;
}

function classed(cy: FakeCy, name: string): string[] {
  return cy.store.filter((el) => String(el.classes ?? '').split(/\s+/).includes(name)).map((el) => String(el.data.id));
}

describe('closedNeighbourhood', () => {
  it('holds the node, its edges in either direction and the nodes at their other ends', () => {
    expect([...closedNeighbourhood(nodes, edges, 'b')].sort()).toEqual(['a', 'ab', 'b', 'c', 'cb']);
  });

  it('holds every role player of a relationship node', () => {
    expect([...closedNeighbourhood(nodes, edges, 'r')].sort()).toEqual(['a', 'c', 'd', 'r', 'ra', 'rc', 'rd']);
  });

  it('is the node alone when it has no edges, and empty for an unknown node', () => {
    expect([...closedNeighbourhood(['x'], [], 'x')]).toEqual(['x']);
    expect(closedNeighbourhood(nodes, edges, 'nope').size).toBe(0);
  });

  it('keeps a self loop once', () => {
    expect([...closedNeighbourhood(['a'], [{ id: 'aa', source: 'a', target: 'a' }], 'a')].sort()).toEqual(['a', 'aa']);
  });
});

describe('applyHighlight', () => {
  it('fades the complement of the neighbourhood and marks its edges', () => {
    const cy = fakeCy();
    applyHighlight(cy as unknown as Core, 'b');
    expect(classed(cy, FADED_CLASS).sort()).toEqual(['cd', 'd', 'r', 'ra', 'rc', 'rd']);
    expect(classed(cy, HIGHLIGHTED_CLASS).sort()).toEqual(['ab', 'cb']);
    // the kind classes stay
    expect(cy.store.find((el) => el.data.id === 'ab')!.classes).toMatch(/\blink\b/);
  });

  it('moves the highlight, and clears it with null or an unknown id', () => {
    const cy = fakeCy();
    applyHighlight(cy as unknown as Core, 'b');
    applyHighlight(cy as unknown as Core, 'r');
    expect(classed(cy, FADED_CLASS).sort()).toEqual(['ab', 'b', 'cb', 'cd']);
    applyHighlight(cy as unknown as Core, null);
    expect(classed(cy, FADED_CLASS)).toEqual([]);
    expect(classed(cy, HIGHLIGHTED_CLASS)).toEqual([]);
    applyHighlight(cy as unknown as Core, 'nope');
    expect(classed(cy, FADED_CLASS)).toEqual([]);
  });

  it('never replaces the elements (no re-layout)', () => {
    const cy = fakeCy();
    applyHighlight(cy as unknown as Core, 'b');
    expect(cy.calls.add).toHaveLength(1);
    expect(cy.calls.layout).toHaveLength(0);
  });
});

describe('highlightStyles', () => {
  it('fades to 0.18 and thickens highlighted edges', () => {
    expect(highlightStyles(2.2)).toEqual([
      { selector: '.faded', style: { opacity: FADED_OPACITY } },
      { selector: 'edge.highlighted', style: { width: 2.2 } },
    ]);
    expect(FADED_OPACITY).toBe(0.18);
  });
});
