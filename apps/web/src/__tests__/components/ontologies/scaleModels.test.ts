import { describe, it, expect } from 'vitest';
import {
  EXPLORE_CANVAS_CAP,
  capNeighbourhood,
  exploreCountText,
  filterNeighbourhoodToDomain,
  groupSearchResults,
  nextLimit,
  parseDepth,
  parseLimit,
  searchSummaryText,
} from '../../../components/ontologies/business/exploreModel';
import { attentionText, BUBBLE_LINE_HEIGHT, BUBBLE_MIN, bubbleTextWidth, buildDomainElements, bubbleSize, domainsCountText, EMPTY_TEXT_WIDTH, layoutDomains } from '../../../components/ontologies/business/domainsModel';
import { computeOverviewLayout, MAX_LABELS } from '../../../components/ontologies/business/overviewLayout';
import { browseQuery, flagCount, rangeText } from '../../../components/ontologies/business/browseModel';
import { groupByLetter, letterOf } from '../../../components/ontologies/business/GlossaryPanel';
import { overviewStatus } from '../../../services/businessOntology';
import type { Neighbourhood } from '../../../services/businessOntology';
import {
  LARGE_CONCEPTS,
  LARGE_DOMAINS,
  largeList,
  largeNeighbourhood,
  largeOverview,
  largeSearch,
  largeSummary,
  largeName,
} from '../../fixtures/largeBusinessOntology';
import { salesNeighbourhood } from '../../fixtures/businessNeighbourhood';

describe('exploreModel', () => {
  it('parses depth and limit from the URL within their ranges', () => {
    expect(parseDepth(null)).toBe(1);
    expect(parseDepth('3')).toBe(3);
    expect(parseDepth('7')).toBe(1);
    expect(parseLimit(null)).toBe(60);
    expect(parseLimit('120')).toBe(120);
    expect(parseLimit('9999')).toBe(EXPLORE_CANVAS_CAP);
    expect(nextLimit(60)).toBe(120);
    expect(nextLimit(120)).toBe(150);
    expect(nextLimit(150)).toBeNull();
  });

  it('never keeps more than 150 cards, centre first and nearest next', () => {
    const big = largeNeighbourhood(largeName(0), { depth: 3, limit: 1000 });
    expect(big.concepts.length).toBeGreaterThan(EXPLORE_CANVAS_CAP);
    const withGroups: Neighbourhood = {
      ...big,
      groups: [{ id: 'g1', around: largeName(0), relationshipKey: 'x', label: '14 kinds', count: 14 }],
    };
    const capped = capNeighbourhood(withGroups);
    expect(capped.concepts.length + capped.groups.length).toBeLessThanOrEqual(EXPLORE_CANVAS_CAP);
    expect(capped.concepts.some((c) => c.name === largeName(0))).toBe(true);
    expect(capped.truncated).toBe(true);
    const kept = new Set(capped.concepts.map((c) => c.name));
    for (const r of capped.relationships) expect(r.roles.some((role) => kept.has(role.concept))).toBe(true);
    // Depth 1 concepts come before depth 2 ones.
    const maxKeptDepth = Math.max(...capped.concepts.map((c) => c.depth ?? 0));
    const dropped = big.concepts.filter((c) => !kept.has(c.name));
    expect(Math.min(...dropped.map((c) => c.depth ?? 0))).toBeGreaterThanOrEqual(maxKeptDepth);
    // A neighbourhood that fits is returned unchanged.
    expect(capNeighbourhood(salesNeighbourhood)).toBe(salesNeighbourhood);
  });

  it('filters a neighbourhood to one domain, keeping the centre', () => {
    const hood = largeNeighbourhood(largeName(0), { depth: 1, limit: 300 });
    const filtered = filterNeighbourhoodToDomain(hood, 'Production');
    expect(filtered.concepts[0].name).toBe(largeName(0));
    expect(filtered.concepts.slice(1).every((c) => c.domain === 'Production')).toBe(true);
    expect(filterNeighbourhoodToDomain(hood, null)).toBe(hood);
  });

  it('says how many of how many concepts are shown', () => {
    expect(exploreCountText(10, 412)).toBe('Showing 10 of 412 concepts');
    expect(exploreCountText(60, 3000)).toBe('Showing 60 of 3,000 concepts');
  });

  it('groups search results by type in a fixed order, ranks kept', () => {
    const groups = groupSearchResults(largeSearch('wells').results);
    expect(groups.map((g) => g.label)).toEqual(['Concepts', 'Relationships', 'KPIs', 'Rules']);
    expect(searchSummaryText(9, 'hybrid', 412)).toBe('9 matches by meaning in 412 concepts');
    expect(searchSummaryText(1, 'lexical', 412)).toBe('1 match by name in 412 concepts');
  });
});

describe('domainsModel', () => {
  it('draws one bubble per domain and one line per pair of linked domains', () => {
    const summary = largeSummary();
    const elements = buildDomainElements(summary);
    expect(elements.filter((e) => e.data.kind === 'domain')).toHaveLength(12);
    const lines = elements.filter((e) => e.data.kind === 'domainLink');
    expect(lines).toHaveLength(summary.domainLinks.length);
    expect(lines.every((l) => Number(l.data.count) > 0 && l.data.label === String(l.data.count))).toBe(true);
    expect(domainsCountText(summary)).toBe('12 domains \u00b7 3,000 concepts');
  });

  it('sizes bubbles by concept count and spreads them without overlap', () => {
    expect(bubbleSize(10, 100)).toBeLessThan(bubbleSize(100, 100));
    const sizes = [200, 150, 150, 120, 100, 90, 90, 90, 84, 84, 84, 84];
    const pos = layoutDomains(sizes);
    for (let i = 0; i < sizes.length; i += 1) {
      for (let j = i + 1; j < sizes.length; j += 1) {
        const d = Math.hypot(pos[i].x - pos[j].x, pos[i].y - pos[j].y);
        expect(d).toBeGreaterThanOrEqual((sizes[i] + sizes[j]) / 2);
      }
    }
    expect(layoutDomains(sizes)).toEqual(pos);
  });

  it('holds "No concepts yet" on one line, inside the smallest bubble (#1296)', () => {
    const size = bubbleSize(0, 40);
    expect(size).toBe(BUBBLE_MIN);
    const width = bubbleTextWidth(size);
    expect(width).toBeGreaterThanOrEqual(EMPTY_TEXT_WIDTH);
    // The corners of the two-line label box stay inside the circle
    expect(Math.hypot(width, 2 * BUBBLE_LINE_HEIGHT)).toBeLessThanOrEqual(size);
  });

  it('flags the concepts needing attention in words', () => {
    expect(attentionText({ none: 4, partial: 0, conflicting: 0 })).toBe('4 without data');
    expect(attentionText({ none: 0, partial: 0, conflicting: 2 })).toBe('2 conflicts');
    expect(attentionText({ none: 0, partial: 0, conflicting: 0 })).toBe('');
  });
});

describe('overviewLayout', () => {
  it('lays out 3,000 concepts in clusters, deterministically and within a time budget', () => {
    const overview = largeOverview();
    const started = performance.now();
    const layout = computeOverviewLayout(overview);
    const ms = performance.now() - started;
    // Recorded budget: the layout of 3,000 dots takes well under 250 ms (typically under 20 ms).
    console.info(`overview layout of ${LARGE_CONCEPTS} concepts: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(250);
    expect(layout.x).toHaveLength(LARGE_CONCEPTS);
    expect(layout.clusters).toHaveLength(12);
    expect(new Set(layout.clusters.map((c) => c.name))).toEqual(new Set(LARGE_DOMAINS));
    expect(layout.labelled.length).toBeLessThanOrEqual(MAX_LABELS);
    expect(computeOverviewLayout(overview)).toEqual(layout);
    // Dots of a cluster sit within its circle.
    for (const c of layout.clusters) {
      overview.domain.forEach((d, i) => {
        if (d === c.domain) expect(Math.hypot(layout.x[i] - c.x, layout.y[i] - c.y)).toBeLessThanOrEqual(c.radius + 1);
      });
    }
  });

  it('maps overview status codes (0 none, 1 partial, 2 conflicting, 3 mapped, -1 none)', () => {
    expect([0, 1, 2, 3, -1].map(overviewStatus)).toEqual(['none', 'partial', 'conflicting', 'mapped', null]);
  });
});

describe('Browse rules', () => {
  it('asks for entity concepts, 50 a page, with each filter', () => {
    const base = { domain: null, flag: null, q: '', page: 1, kind: null } as const;
    expect(browseQuery(base)).toEqual({ page: 1, pageSize: 50, sort: 'name', type: 'entity' });
    expect(browseQuery({ ...base, flag: 'unconnected' })).toMatchObject({ connected: false, type: 'entity' });
    expect(browseQuery({ ...base, flag: 'attention' })).toMatchObject({ status: ['none', 'partial', 'conflicting'] });
    expect(browseQuery({ ...base, flag: 'calculated', domain: 'Wells', q: 'well', kind: 'Asset', page: 3 })).toMatchObject({
      calculated: true,
      domain: 'Wells',
      q: 'well',
      kindOf: 'Asset',
      page: 3,
    });
  });

  it('"Not connected" lists exactly the concepts the summary counts', () => {
    const summary = largeSummary();
    const page = largeList(browseQuery({ domain: null, flag: 'unconnected', q: '', page: 1, kind: null }));
    expect(page.total).toBe(summary.notConnected);
    expect(flagCount('unconnected', summary)).toBe(summary.notConnected);
    expect(rangeText(page)).toBe(`1 to 50 of ${summary.notConnected}`);
  });
});

describe('Glossary rules', () => {
  it('indexes names by letter, accents folded, others under #', () => {
    expect(letterOf('Équipement')).toBe('E');
    expect(letterOf('3D survey')).toBe('#');
    const rows = largeList({ pageSize: 3 }).items;
    const groups = groupByLetter([
      { ...rows[0], name: 'zeta', displayName: 'Zeta' },
      { ...rows[1], name: 'alpha', displayName: null },
      { ...rows[2], name: '42', displayName: null },
    ]);
    expect(groups.map((g) => g.letter)).toEqual(['A', 'Z', '#']);
  });
});
