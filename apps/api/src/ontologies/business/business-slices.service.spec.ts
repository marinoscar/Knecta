import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { buildBusinessProjection } from './business-projection-plan';
import { BusinessSlicesService, SLICE_CYPHER } from './business-slices.service';
import {
  ATTRIBUTES_PER_CONCEPT,
  GROUP_THRESHOLD,
  SliceIndex,
  conceptAttributes,
  groupId,
  neighbourhood,
  pickAttributes,
  type SliceConceptRow,
  type SliceRelationshipRow,
} from './business-slices';
import { fakeBusinessGraph, type FakeBusinessGraph } from '../../../test/helpers/business-graph.fake';
import { SMALL_BUSINESS_MAPPINGS, SMALL_BUSINESS_ONTOLOGY } from '../../../test/fixtures/small-business-ontology';

const ONTOLOGY = '11111111-1111-4111-8111-111111111111';

const attribute = (owner: string, name: string, valueType = 'String', kind: SliceRelationshipRow['kind'] = 'attribute'): SliceRelationshipRow => ({
  key: `${owner}.${name}`,
  owner,
  name,
  kind,
  verbalizes: ['x'],
  multiplicity: null,
  calculated: false,
  status: null,
  statusReason: null,
  roles: [
    { concept: owner, roleName: null, position: 0 },
    ...(kind === 'flag' ? [] : [{ concept: valueType, roleName: null, position: 1 }]),
  ],
});

const concept = (name: string, attributeCount: number): SliceConceptRow => ({
  name, type: 'entity', displayName: null, summary: null, domain: null, synonyms: [], extends: [], calculated: false,
  status: null, statusReason: null, attributeCount, linkCount: 0, degree: 0, sources: [],
});

describe('pickAttributes (#512)', () => {
  const owned = ['delta', 'bravo', 'echo', 'alpha', 'charlie'].map((n) => attribute('A', n));

  it('puts identifiers first, then the rest, each group by name', () => {
    expect(pickAttributes(owned, ['echo', 'bravo']).map((a) => [a.name, a.identifier])).toEqual([
      ['bravo', true],
      ['echo', true],
      ['alpha', false],
      ['charlie', false],
      ['delta', false],
    ]);
  });

  it('orders by name without identifiers, and returns the value type of the additional role', () => {
    const rows = [attribute('A', 'b', 'Depth'), attribute('A', 'a', 'Integer')];
    expect(pickAttributes(rows)).toEqual([
      { name: 'a', valueType: 'Integer', identifier: false },
      { name: 'b', valueType: 'Depth', identifier: false },
    ]);
    const noRole = { ...attribute('A', 'c'), roles: [{ concept: 'A', roleName: null, position: 0 }] };
    expect(pickAttributes([noRole])).toEqual([{ name: 'c', valueType: null, identifier: false }]);
  });

  it('leaves out links and flags, and ignores an identifier that is not an owned attribute', () => {
    const rows = [attribute('A', 'code'), attribute('A', 'linked', 'B', 'link'), attribute('A', 'is_on', '', 'flag')];
    expect(pickAttributes(rows, ['linked', 'is_on', 'missing'])).toEqual([{ name: 'code', valueType: 'String', identifier: false }]);
  });

  it(`returns at most ${ATTRIBUTES_PER_CONCEPT}, keeping an identifier that sorts last by name`, () => {
    const many = Array.from({ length: 12 }, (_, i) => attribute('A', `a${String(i).padStart(2, '0')}`));
    const picked = pickAttributes(many, ['a11']);
    expect(ATTRIBUTES_PER_CONCEPT).toBe(8);
    expect(picked.map((a) => a.name)).toEqual(['a11', 'a00', 'a01', 'a02', 'a03', 'a04', 'a05', 'a06']);
    expect(pickAttributes(many, [], 2)).toHaveLength(2);
    expect(pickAttributes(many, [], -1)).toEqual([]);
  });
});

describe('conceptAttributes (#512)', () => {
  const many = Array.from({ length: 10 }, (_, i) => attribute('Big', `f${i}`));
  const index = new SliceIndex(
    [concept('Big', 10), concept('Small', 1), concept('Bare', 0)],
    [...many, attribute('Small', 'code'), attribute('Small', 'is_on', '', 'flag')],
  );

  it('keeps the order asked and reports the owned count as total, above the cap', () => {
    const items = conceptAttributes(index, ['Small', 'Bare', 'Big']);
    expect(items.map((i) => [i.concept, i.total, i.attributes.length])).toEqual([
      ['Small', 1, 1],
      ['Bare', 0, 0],
      ['Big', 10, ATTRIBUTES_PER_CONCEPT],
    ]);
  });

  it('leaves out unknown names and collapses duplicates at their first position', () => {
    expect(conceptAttributes(index, ['Nope', 'Small', 'Big', 'Small', 'small']).map((i) => i.concept)).toEqual(['Small', 'Big']);
    expect(conceptAttributes(index, ['Nope'])).toEqual([]);
    expect(conceptAttributes(index, [])).toEqual([]);
  });

  it('asks for the identifiers of each known concept', () => {
    const identifiersOf = jest.fn((name: string) => (name === 'Big' ? ['f9'] : undefined));
    const [big, small] = conceptAttributes(index, ['Big', 'Small', 'Nope'], identifiersOf);
    expect(big.attributes[0]).toEqual({ name: 'f9', valueType: 'String', identifier: true });
    expect(small.attributes.every((a) => !a.identifier)).toBe(true);
    expect(identifiersOf.mock.calls.map((c) => c[0])).toEqual(['Big', 'Small']);
  });
});

describe('BusinessSlicesService (BO.7) on a small fixture', () => {
  let graph: FakeBusinessGraph;
  let prisma: any;
  let projection: { retryIfStale: jest.Mock; generation: jest.Mock; isRefreshing: jest.Mock };
  let service: BusinessSlicesService;
  let model: { version: number; projectionStale: boolean } | null;

  beforeEach(() => {
    graph = fakeBusinessGraph({
      [ONTOLOGY]: buildBusinessProjection({ document: SMALL_BUSINESS_ONTOLOGY, mappings: SMALL_BUSINESS_MAPPINGS, semanticModel: null }),
    });
    model = { version: 3, projectionStale: false };
    prisma = {
      ontology: { findUnique: jest.fn(async ({ where }: any) => (where.id === ONTOLOGY ? { id: ONTOLOGY } : null)) },
      ontologyBusinessModel: { findUnique: jest.fn(async () => model) },
      ontologyConcept: { findMany: jest.fn(async () => [{ name: 'Well', identifyBy: ['name'] }]) },
    };
    projection = {
      retryIfStale: jest.fn().mockResolvedValue(true),
      generation: jest.fn().mockReturnValue(0),
      isRefreshing: jest.fn().mockReturnValue(false),
    };
    service = new BusinessSlicesService(prisma, { readTransaction: graph.readTransaction } as any, projection as any);
  });

  describe('Cypher', () => {
    it('every statement filters by ontologyId, has an explicit LIMIT and never reads an embedding or a whole description', () => {
      for (const cypher of Object.values(SLICE_CYPHER)) {
        expect(cypher).toMatch(/\{ontologyId: \$ontologyId\}/);
        expect(cypher).toMatch(/\bLIMIT \$limit\s*$/);
        expect(cypher).not.toMatch(/embedding/i);
        expect(cypher).not.toMatch(/\.description(?!,\s*\$summaryChars)/);
      }
    });
  });

  describe('summary', () => {
    it('counts concepts, domains, links between domains, status, not connected and calculated', async () => {
      const s = await service.summary(ONTOLOGY);
      expect(s.concepts).toBe(30); // entity concepts
      expect(s.valueTypes).toBe(1);
      expect(s.attributes).toBe(3); // Well.depth, Well.name, Lonely.code
      expect(s.links).toBe(24); // 20 located_at, owned_by, belongs_to, parent_well, agreement
      expect(s.domains.map((d) => [d.name, d.concepts])).toEqual([
        ['Operations', 24],
        ['Wells', 3],
        ['Commercial', 2],
        ['Unassigned', 1],
      ]);
      expect(s.domains.find((d) => d.name === 'Commercial')!.attention).toEqual({ none: 1, partial: 0, conflicting: 1 });
      expect(s.domainLinks).toEqual([
        { from: 'Commercial', to: 'Operations', count: 1 },
        { from: 'Commercial', to: 'Wells', count: 1 },
      ]);
      expect(s.status).toEqual({ mapped: 2, partial: 0, conflicting: 1, none: 26 });
      // Lonely (no link), Tracked, Equipment, ProductiveWell: no link to another concept.
      expect(s.notConnected).toBe(4);
      expect(s.calculated).toBe(1);
    });
  });

  describe('overview', () => {
    it('returns parallel arrays of entity concepts and link pairs as indices', async () => {
      const o = await service.overview(ONTOLOGY);
      expect(o.names).not.toContain('Depth');
      expect(o.names).toHaveLength(30);
      expect(o.domain).toHaveLength(30);
      expect(o.degree).toHaveLength(30);
      expect(o.status).toHaveLength(30);
      expect(o.domains).toEqual(['Operations', 'Wells', 'Commercial', 'Unassigned']);
      const at = (n: string) => o.names.indexOf(n);
      expect(o.domains[o.domain[at('Lonely')]]).toBe('Unassigned');
      expect(o.status[at('Company')]).toBe(2);
      expect(o.status[at('Well')]).toBe(3);
      expect(o.status[at('ProductiveWell')]).toBe(-1);
      expect(o.degree[at('Site')]).toBe(20);
      expect(o.links.length % 2).toBe(0);
      const pairs = new Set<string>();
      for (let i = 0; i < o.links.length; i += 2) pairs.add(`${o.names[o.links[i]]}-${o.names[o.links[i + 1]]}`);
      // The three-role relationship gives three pairs; the loop gives none.
      expect(pairs).toEqual(expect.any(Set));
      expect([...pairs].filter((p) => p.includes('Supply'))).toHaveLength(2);
      expect(pairs.has('Company-Field')).toBe(true);
      expect([...pairs].some((p) => p === 'Well-Well')).toBe(false);
      expect(pairs.size).toBe(25); // 20 pumps + owned_by + belongs_to + 3 for agreement
    });

    it('is cached per layer version and projection generation', async () => {
      await service.overview(ONTOLOGY);
      await service.summary(ONTOLOGY);
      expect(graph.readTransaction).toHaveBeenCalledTimes(1);
      model = { version: 4, projectionStale: false };
      await service.summary(ONTOLOGY);
      expect(graph.readTransaction).toHaveBeenCalledTimes(2);
      projection.generation.mockReturnValue(1); // re-projected (a rebuild) without a version change
      await service.summary(ONTOLOGY);
      expect(graph.readTransaction).toHaveBeenCalledTimes(3);
      await service.summary(ONTOLOGY);
      expect(graph.readTransaction).toHaveBeenCalledTimes(3);
    });

    it('does not cache while a refresh runs', async () => {
      projection.isRefreshing.mockReturnValue(true);
      await service.summary(ONTOLOGY);
      await service.summary(ONTOLOGY);
      expect(graph.readTransaction).toHaveBeenCalledTimes(2);
    });
  });

  describe('stale projection and errors', () => {
    it('retries a stale projection before reading, and does not cache while it stays stale', async () => {
      model = { version: 3, projectionStale: true };
      projection.retryIfStale.mockResolvedValue(false);
      await service.summary(ONTOLOGY);
      expect(projection.retryIfStale).toHaveBeenCalledWith(ONTOLOGY, true);
      await service.summary(ONTOLOGY);
      expect(graph.readTransaction).toHaveBeenCalledTimes(2);
    });

    it('does not retry a fresh projection', async () => {
      await service.summary(ONTOLOGY);
      expect(projection.retryIfStale).not.toHaveBeenCalled();
    });

    it('answers 404 for an unknown ontology and 503 when Neo4j fails', async () => {
      await expect(service.summary('22222222-2222-4222-8222-222222222222')).rejects.toBeInstanceOf(NotFoundException);
      graph.failing = true;
      await expect(service.summary(ONTOLOGY)).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('answers empty slices before the first write', async () => {
      model = null;
      graph.projections.clear();
      const s = await service.summary(ONTOLOGY);
      expect(s).toMatchObject({ concepts: 0, valueTypes: 0, links: 0, domains: [], notConnected: 0 });
      expect((await service.overview(ONTOLOGY)).names).toEqual([]);
      expect(await service.list(ONTOLOGY, {})).toMatchObject({ items: [], total: 0 });
    });
  });

  describe('list', () => {
    it('pages, defaults to 50 and caps the page size at 100', async () => {
      const first = await service.list(ONTOLOGY, { pageSize: 10 });
      expect(first).toMatchObject({ total: 31, page: 1, pageSize: 10, totalPages: 4 });
      expect(first.items.map((r) => r.name).slice(0, 3)).toEqual(['Asset', 'Company', 'Depth']);
      expect((await service.list(ONTOLOGY, {})).pageSize).toBe(50);
      expect((await service.list(ONTOLOGY, { pageSize: 500 })).pageSize).toBe(100);
      const last = await service.list(ONTOLOGY, { pageSize: 10, page: 4 });
      expect(last.items).toHaveLength(1);
    });

    it('returns the row shape with a 160-character summary and status', async () => {
      const { items } = await service.list(ONTOLOGY, { q: 'oil well' });
      expect(items).toHaveLength(1);
      expect(items[0]).toEqual({
        name: 'Well',
        type: 'entity',
        displayName: 'Oil well',
        domain: 'Wells',
        kindOf: ['Asset'],
        summary: 'W'.repeat(160),
        linkCount: 2, // belongs_to and the loop; the inherited owned_by is Asset's
        attributeCount: 2,
        degree: 1,
        status: 'mapped',
        statusReason: null,
        calculated: false,
      });
      const { items: company } = await service.list(ONTOLOGY, { q: 'company' });
      expect(company[0]).toMatchObject({ status: 'conflicting', statusReason: 'several_sources' });
    });

    it('filters by q on name, display name and synonyms, prefix matches first', async () => {
      expect((await service.list(ONTOLOGY, { q: 'machin' })).items.map((r) => r.name)).toEqual(['Equipment']);
      expect((await service.list(ONTOLOGY, { q: 'BOREHOLE' })).items.map((r) => r.name)).toEqual(['Well']);
      // "well" is a prefix of Well, contained in ProductiveWell.
      expect((await service.list(ONTOLOGY, { q: 'well' })).items.map((r) => r.name)).toEqual(['Well', 'ProductiveWell']);
    });

    it('filters by domain, status, kindOf (transitive), calculated, connected and type', async () => {
      const names = async (q: object) => (await service.list(ONTOLOGY, q)).items.map((r) => r.name);
      expect(await names({ domain: 'Unassigned' })).toEqual(['Depth', 'Lonely']);
      expect(await names({ domain: 'Wells' })).toEqual(['Field', 'ProductiveWell', 'Well']);
      expect(await names({ status: ['mapped', 'conflicting'] })).toEqual(['Company', 'Field', 'Well']);
      expect((await names({ kindOf: 'Asset' })).length).toBe(23); // Equipment, Well, ProductiveWell, 20 pumps
      expect(await names({ kindOf: 'Tracked', pageSize: 3 })).toEqual(['Equipment', 'Pump01', 'Pump02']);
      expect(await names({ calculated: true })).toEqual(['ProductiveWell']);
      expect(await names({ connected: false })).toEqual(['Equipment', 'Lonely', 'ProductiveWell', 'Tracked']);
      expect(await names({ type: 'value' })).toEqual(['Depth']);
    });

    it('sorts by degree and attributes descending, name ascending', async () => {
      expect((await service.list(ONTOLOGY, { sort: 'degree', pageSize: 3 })).items.map((r) => [r.name, r.degree])).toEqual([
        ['Site', 20],
        ['Company', 3],
        ['Field', 3],
      ]);
      expect((await service.list(ONTOLOGY, { sort: 'attributes', pageSize: 2 })).items.map((r) => r.name)).toEqual(['Well', 'Lonely']);
    });
  });

  describe('hierarchy', () => {
    it('lists the roots with counts', async () => {
      const { rows } = await service.hierarchy(ONTOLOGY);
      const asset = rows.find((r) => r.name === 'Asset')!;
      expect(asset).toEqual({ name: 'Asset', displayName: null, children: 2, descendants: 23, parents: [] });
      expect(rows.find((r) => r.name === 'Tracked')).toMatchObject({ children: 1, descendants: 21 });
      expect(rows.map((r) => r.name)).not.toContain('Equipment');
      expect(rows.map((r) => r.name)).not.toContain('Depth');
    });

    it('lists a concept with two parents under each', async () => {
      const underAsset = (await service.hierarchy(ONTOLOGY, 'Asset')).rows;
      const underTracked = (await service.hierarchy(ONTOLOGY, 'Tracked')).rows;
      expect(underAsset.map((r) => r.name)).toEqual(['Equipment', 'Well']);
      expect(underTracked.map((r) => r.name)).toEqual(['Equipment']);
      expect(underTracked[0]).toEqual({ name: 'Equipment', displayName: null, children: 20, descendants: 20, parents: ['Asset', 'Tracked'] });
    });

    it('caps the rows and reports the total, 404 for an unknown parent', async () => {
      const { rows, total } = await service.hierarchy(ONTOLOGY, 'Equipment', 5);
      expect(rows).toHaveLength(5);
      expect(total).toBe(20);
      await expect(service.hierarchy(ONTOLOGY, 'Nope')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('neighbourhood', () => {
    it('returns the centre with attributes and flags inside, links as relationships', async () => {
      const n = await service.neighbourhood(ONTOLOGY, 'Well', {});
      expect(n.center).toBe('Well');
      expect(n.truncated).toBe(false);
      const well = n.concepts[0];
      expect(well).toMatchObject({ name: 'Well', depth: 0, status: 'mapped', statusReason: null, summary: 'W'.repeat(160) });
      expect(well.sources).toEqual(['well_master']);
      expect(well.attributes.map((a) => [a.name, a.valueType])).toEqual([
        ['depth', 'Depth'],
        ['name', 'String'],
      ]);
      expect(well.flags.map((f) => f.name)).toEqual(['is_active']);
      expect(n.relationships.every((r) => r.kind === 'link')).toBe(true);
      expect(n.concepts.map((c) => c.name).sort()).toEqual(['Company', 'Field', 'Well']);
      expect(JSON.stringify(n)).not.toMatch(/embedding/);
    });

    it('returns the loop with its role name, and the inherited link with inheritedFrom', async () => {
      const n = await service.neighbourhood(ONTOLOGY, 'Well', {});
      const loop = n.relationships.find((r) => r.key === 'Well.parent_well')!;
      expect(loop.roles).toEqual([
        { concept: 'Well', roleName: null, position: 0, valueType: false },
        { concept: 'Well', roleName: 'parent', position: 1, valueType: false },
      ]);
      const inherited = n.relationships.find((r) => r.key === 'Asset.owned_by')!;
      expect(inherited.inheritedFrom).toBe('Asset');
      expect(n.relationships.find((r) => r.key === 'Well.belongs_to')!.inheritedFrom).toBeUndefined();
    });

    it('returns a three-role relationship with every role', async () => {
      const n = await service.neighbourhood(ONTOLOGY, 'Supply', {});
      expect(n.concepts.map((c) => c.name)).toEqual(['Supply', 'Company', 'Field']);
      const rel = n.relationships.find((r) => r.key === 'Supply.agreement')!;
      expect(rel.roles.map((r) => [r.concept, r.roleName, r.position])).toEqual([
        ['Supply', null, 0],
        ['Company', 'supplier', 1],
        ['Field', 'field', 2],
      ]);
    });

    it('marks roles played by a value type or a built-in', async () => {
      const n = await service.neighbourhood(ONTOLOGY, 'Supply', {});
      expect(n.relationships[0].roles.every((r) => r.valueType === false)).toBe(true);

      // A link with an entity role, a declared value type role and a built-in role.
      const row = (name: string, type: 'entity' | 'value') => ({
        name, type, displayName: null, summary: null, domain: null, synonyms: [], extends: [], calculated: false,
        status: null, statusReason: null, attributeCount: 0, linkCount: 1, degree: 1, sources: [],
      });
      const index = new SliceIndex(
        [row('Reading', 'entity'), row('Meter', 'entity'), row('Depth', 'value')],
        [{
          key: 'Reading.taken', owner: 'Reading', name: 'taken', kind: 'link', verbalizes: ['x'], multiplicity: null,
          calculated: false, status: 'none', statusReason: 'no_link_mapping',
          roles: [
            { concept: 'Reading', roleName: null, position: 0 },
            { concept: 'Meter', roleName: 'by', position: 1 },
            { concept: 'Depth', roleName: null, position: 2 },
            { concept: 'Date', roleName: null, position: 3 },
          ],
        }],
      );
      const roles = neighbourhood(index, 'Reading')!.relationships[0].roles;
      expect(roles.map((r) => [r.concept, r.valueType])).toEqual([
        ['Reading', false],
        ['Meter', false],
        ['Depth', true],
        ['Date', true],
      ]);
      expect(neighbourhood(index, 'Reading')!.relationships[0].statusReason).toBe('no_link_mapping');
    });

    it('returns a concept with no link alone', async () => {
      const n = await service.neighbourhood(ONTOLOGY, 'Lonely', { depth: 3 });
      expect(n.concepts.map((c) => c.name)).toEqual(['Lonely']);
      expect(n.relationships).toEqual([]);
      expect(n.total).toBe(1);
      expect(n.concepts[0].attributes.map((a) => a.name)).toEqual(['code']);
    });

    it(`collapses a fan-out of 20 (more than ${GROUP_THRESHOLD}) into a group, and expands it on request`, async () => {
      const n = await service.neighbourhood(ONTOLOGY, 'Site', {});
      expect(n.concepts.map((c) => c.name)).toEqual(['Site']);
      expect(n.groups).toEqual([
        { id: groupId('Site', 'located_at', 1), around: 'Site', relationshipKey: '*.located_at', label: '20 concepts · located at', count: 20 },
      ]);
      expect(n.total).toBe(21);
      expect(n.truncated).toBe(false);

      const open = await service.neighbourhood(ONTOLOGY, 'Site', { expand: [n.groups[0].id] });
      expect(open.groups).toEqual([]);
      expect(open.concepts).toHaveLength(21);
      expect(open.relationships).toHaveLength(20);
    });

    it('never returns more than limit concepts and sets truncated when it cut', async () => {
      const open = await service.neighbourhood(ONTOLOGY, 'Site', { expand: [groupId('Site', 'located_at', 1)], limit: 5 });
      expect(open.concepts).toHaveLength(5);
      expect(open.truncated).toBe(true);
      expect(open.relationships).toHaveLength(4);
      for (const rel of open.relationships) {
        expect(rel.roles.some((r) => open.concepts.some((c) => c.name === r.concept && c.name !== 'Site'))).toBe(true);
      }
      for (const depth of [1, 2, 3]) {
        const n = await service.neighbourhood(ONTOLOGY, 'Company', { depth, limit: 4 });
        expect(n.concepts.length).toBeLessThanOrEqual(4);
      }
    });

    it('walks further with depth', async () => {
      const one = await service.neighbourhood(ONTOLOGY, 'Field', { depth: 1 });
      const two = await service.neighbourhood(ONTOLOGY, 'Field', { depth: 2 });
      expect(one.concepts.map((c) => c.name).sort()).toEqual(['Company', 'Field', 'Supply', 'Well']);
      expect(two.concepts.map((c) => [c.name, c.depth])).toContainEqual(['Asset', 2]);
      expect(two.total).toBeGreaterThan(one.total);
    });

    it('answers 404 for an unknown concept', async () => {
      await expect(service.neighbourhood(ONTOLOGY, 'Nope', {})).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('attributes (#512)', () => {
    it('returns the items in the order asked with the layer version, identifiers first', async () => {
      const result = await service.attributes(ONTOLOGY, ['Lonely', 'Nope', 'Well']);
      expect(result).toEqual({
        layerVersion: 3,
        items: [
          { concept: 'Lonely', total: 1, attributes: [{ name: 'code', valueType: 'String', identifier: false }] },
          {
            concept: 'Well',
            total: 2,
            attributes: [
              { name: 'name', valueType: 'String', identifier: true },
              { name: 'depth', valueType: 'Depth', identifier: false },
            ],
          },
        ],
      });
    });

    it('reports the same total as the list slice, inherited attributes not counted', async () => {
      const { items } = await service.attributes(ONTOLOGY, ['Well', 'ProductiveWell']);
      expect(items.map((i) => [i.concept, i.total, i.attributes.length])).toEqual([
        ['Well', 2, 2],
        ['ProductiveWell', 0, 0],
      ]);
      const list = await service.list(ONTOLOGY, { q: 'oil well' });
      expect(list.items[0].attributeCount).toBe(items[0].total);
    });

    it('reads identify_by once per cached index, filtered by ontologyId, and again after the version changes', async () => {
      await service.attributes(ONTOLOGY, ['Well']);
      await service.attributes(ONTOLOGY, ['Lonely']);
      expect(prisma.ontologyConcept.findMany).toHaveBeenCalledTimes(1);
      expect(graph.readTransaction).toHaveBeenCalledTimes(1);

      model = { version: 4, projectionStale: false };
      prisma.ontologyConcept.findMany.mockResolvedValue([{ name: 'Well', identifyBy: ['depth'] }]);
      const after = await service.attributes(ONTOLOGY, ['Well']);
      expect(after.layerVersion).toBe(4);
      expect(after.items[0].attributes.map((a) => [a.name, a.identifier])).toEqual([
        ['depth', true],
        ['name', false],
      ]);
      expect(prisma.ontologyConcept.findMany).toHaveBeenCalledTimes(2);

      for (const [args] of prisma.ontologyConcept.findMany.mock.calls) {
        expect(args.where.ontologyId).toBe(ONTOLOGY);
        expect(args.select).toEqual({ name: true, identifyBy: true });
        expect(args.take).toBeGreaterThan(0);
      }
      expect(prisma.ontology.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: ONTOLOGY } }));
      expect(prisma.ontologyBusinessModel.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { ontologyId: ONTOLOGY } }));
      expect(graph.runs.every((r) => r.params.ontologyId === ONTOLOGY)).toBe(true);
    });

    it('does not read identify_by for the other slices', async () => {
      await service.summary(ONTOLOGY);
      await service.list(ONTOLOGY, {});
      expect(prisma.ontologyConcept.findMany).not.toHaveBeenCalled();
    });

    it('shares one identify_by read between concurrent requests on a cached index', async () => {
      await service.summary(ONTOLOGY);
      await Promise.all([service.attributes(ONTOLOGY, ['Well']), service.attributes(ONTOLOGY, ['Well'])]);
      expect(prisma.ontologyConcept.findMany).toHaveBeenCalledTimes(1);
    });

    it('does not cache a failed identify_by read, and keeps the index', async () => {
      prisma.ontologyConcept.findMany.mockRejectedValueOnce(new Error('connection lost'));
      await expect(service.attributes(ONTOLOGY, ['Well'])).rejects.toThrow('connection lost');
      const result = await service.attributes(ONTOLOGY, ['Well']);
      expect(result.items[0].attributes[0]).toMatchObject({ name: 'name', identifier: true });
      expect(prisma.ontologyConcept.findMany).toHaveBeenCalledTimes(2);
      expect(graph.readTransaction).toHaveBeenCalledTimes(1);
    });

    it('answers 404 for an unknown ontology without reading concepts, and version 0 before the first write', async () => {
      await expect(service.attributes('22222222-2222-4222-8222-222222222222', ['Well'])).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.ontologyConcept.findMany).not.toHaveBeenCalled();
      model = null;
      graph.projections.clear();
      prisma.ontologyConcept.findMany.mockResolvedValue([]);
      expect(await service.attributes(ONTOLOGY, ['Well'])).toEqual({ items: [], layerVersion: 0 });
    });
  });
});
