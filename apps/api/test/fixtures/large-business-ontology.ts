import type { ConceptDocument, ConceptMapping, OntologyDocument, RelationshipDocument } from '../../src/ontologies/business/business.types';

/**
 * A generated business layer at the scale target of epic #202 (4.9; BO.7):
 * 3,000 concepts and 3,000 relationships, 12 domains, 40 entity concepts with
 * no link, "kind of" hierarchies four levels deep (some concepts with two
 * parents), a hub with a fan-out of 150, three-role relationships, loops,
 * flags, calculated concepts, long descriptions and a mix of mapping
 * statuses. Deterministic: the same call always returns the same layer.
 */
export const LARGE_FIXTURE = {
  concepts: 3000,
  valueTypes: 100,
  entities: 2900,
  relationships: 3000,
  links: 2000,
  attributes: 800,
  flags: 200,
  domains: 12,
  unconnected: 40,
  hierarchyDepth: 4,
  hubFanOut: 150,
} as const;

export const LARGE_DOMAINS = [
  'Wells',
  'Production',
  'Drilling',
  'Reservoir',
  'Maintenance',
  'Safety',
  'Logistics',
  'Supply',
  'Finance',
  'Sales',
  'Customers',
  'People',
] as const;

/** Mulberry32: a small seeded PRNG. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = 'asset volume rate pressure batch order invoice route crew permit sample meter tank line valve contract account ledger lead shift'.split(' ');

function description(rand: () => number, name: string, long: boolean): string {
  const n = long ? 2400 : 120 + Math.floor(rand() * 300);
  let out = `${name} is a business concept.`;
  while (out.length < n) out += ` The ${WORDS[Math.floor(rand() * WORDS.length)]} of the ${WORDS[Math.floor(rand() * WORDS.length)]}.`;
  return out.slice(0, n);
}

export interface LargeBusinessOntology {
  document: OntologyDocument;
  mappings: ConceptMapping[];
  /** Names useful in tests. */
  names: { hub: string; unconnected: string[]; deepest: string; twoParents: string; root: string; ternaryOwner: string };
}

export function buildLargeBusinessOntology(seed = 202): LargeBusinessOntology {
  const rand = prng(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)];

  const valueTypes: ConceptDocument[] = Array.from({ length: LARGE_FIXTURE.valueTypes }, (_, i) => ({
    name: `Value${String(i).padStart(3, '0')}`,
    type: 'ValueType',
    description: `A measured value number ${i}.`,
  }));

  // Entity concepts, spread over the 12 domains in turn.
  const entities: ConceptDocument[] = Array.from({ length: LARGE_FIXTURE.entities }, (_, i) => {
    const domain = LARGE_DOMAINS[i % LARGE_DOMAINS.length];
    const name = `${domain}Concept${String(i).padStart(4, '0')}`;
    return {
      name,
      type: 'EntityType' as const,
      description: description(rand, name, i % 97 === 0),
      annotations: {
        'knecta:domain': domain,
        'knecta:display_name': `${domain} concept ${i}`,
        ...(i % 5 === 0 ? { 'knecta:synonyms': [`${WORDS[i % WORDS.length]} ${i}`] } : {}),
      },
      relationships: [] as RelationshipDocument[],
    };
  });
  const byDomain = LARGE_DOMAINS.map((_, d) => entities.filter((_, i) => i % LARGE_DOMAINS.length === d));

  // Hierarchies: per domain 5 trees of 1 + 3 + 9 + 27 concepts (four levels).
  let deepest = '';
  let twoParents = '';
  for (const members of byDomain) {
    let k = 0;
    for (let t = 0; t < 5; t++) {
      const root = members[k++];
      const level1 = [members[k++], members[k++], members[k++]];
      for (const c of level1) c.extends = [root.name];
      const level2: ConceptDocument[] = [];
      for (const p of level1) for (let j = 0; j < 3; j++) {
        const c = members[k++];
        c.extends = [p.name];
        level2.push(c);
      }
      level2.forEach((p, idx) => {
        for (let j = 0; j < 3; j++) {
          const c = members[k++];
          // Every ninth leaf is also a kind of the next level-2 concept: two parents.
          c.extends = j === 0 && idx % 3 === 0 ? [p.name, level2[(idx + 1) % level2.length].name] : [p.name];
          if (!twoParents && c.extends.length === 2) twoParents = c.name;
          deepest = c.name;
        }
      });
    }
  }

  // 40 entity concepts with no link at all (they may still have attributes).
  const unconnected = entities.slice(entities.length - LARGE_FIXTURE.unconnected);
  const connected = entities.slice(0, entities.length - LARGE_FIXTURE.unconnected);
  const hub = connected[7];

  let links = 0;
  const addLink = (owner: ConceptDocument, roles: Array<{ concept: string; name?: string }>, name: string) => {
    const verbalized = roles.map((r) => (r.name ? `{${r.concept}:${r.name}}` : `{${r.concept}}`)).join(' and ');
    owner.relationships!.push({
      name,
      roles,
      ...(roles.length === 1 ? { multiplicity: 'ManyToOne' as const } : {}),
      verbalizes: [`{${owner.name}} ${name.replace(/_/g, ' ')} ${verbalized}`],
      ...(links % 41 === 0 ? { derived_by: [`${owner.name}.${name}`] } : {}),
    });
    links += 1;
  };

  // 1. Cover every connected concept: a chain of three-role links (i, i+1, i+2), so the graph is one component.
  for (let i = 0; i + 1 < connected.length; i += 2) {
    const roles = [{ concept: connected[i + 1].name }];
    if (i + 2 < connected.length) roles.push({ concept: connected[i + 2].name });
    addLink(connected[i], roles, `relates_to_${i}`);
  }
  // 2. The hub: a fan-out of 150 concepts that all relate to it by the same name.
  for (let i = 0; i < LARGE_FIXTURE.hubFanOut; i++) {
    const owner = connected[(i * 17 + 101) % connected.length];
    if (owner === hub) continue;
    addLink(owner, [{ concept: hub.name }], 'located_at');
  }
  // 3. Three-role relationships and loops.
  const ternaryOwner = connected[11];
  for (let i = 0; i < 60; i++) {
    const owner = i === 0 ? ternaryOwner : pick(connected);
    addLink(owner, [{ concept: pick(connected).name, name: 'party' }, { concept: pick(connected).name, name: 'counterparty' }], `agreement_${i}`);
  }
  for (let i = 0; i < 40; i++) {
    const owner = pick(connected);
    addLink(owner, [{ concept: owner.name, name: 'parent' }], `parent_${i}`);
  }
  // 4. Random links up to 2,000.
  while (links < LARGE_FIXTURE.links) {
    const a = pick(connected);
    const b = pick(connected);
    if (a === b) continue;
    addLink(a, [{ concept: b.name }], `link_${links}`);
  }

  // Attributes (value types and built-ins) and flags, on any entity concept, unconnected ones included.
  for (let i = 0; i < LARGE_FIXTURE.attributes; i++) {
    const owner = i < LARGE_FIXTURE.unconnected ? unconnected[i] : pick(entities);
    const concept = i % 3 === 0 ? 'String' : pick(valueTypes).name;
    owner.relationships!.push({ name: `attr_${i}`, roles: [{ concept }], verbalizes: [`{${owner.name}} has {${concept}}`] });
  }
  for (let i = 0; i < LARGE_FIXTURE.flags; i++) {
    const owner = pick(entities);
    owner.relationships!.push({ name: `flag_${i}`, verbalizes: [`{${owner.name}} is flagged ${i}`] });
  }

  // Calculated concepts.
  entities.forEach((c, i) => {
    if (i % 53 === 0) c.derived_by = [`${c.name}.attr_0`];
  });

  // Mappings: a mix of none, partial, conflicting and mapped.
  const mappings: ConceptMapping[] = [];
  entities.forEach((c, i) => {
    const kind = i % 5;
    if (kind === 0) return; // none
    const ds = `table_${i % 400}`;
    if (kind === 3) {
      mappings.push({ concept: c.name, object_mappings: [{ expression: `${ds}.id` }, { expression: `other_${i % 50}.id` }] });
      return;
    }
    const linkMappings =
      kind === 1
        ? [] // partial when it has members
        : (c.relationships ?? []).filter((r) => (r.roles ?? []).length > 0).map((r) => ({ relationship: r.name, object_mapping: { expression: `${ds}.${r.name}` } }));
    mappings.push({ concept: c.name, object_mappings: [{ expression: `${ds}.id` }], link_mappings: linkMappings });
  });

  return {
    document: { name: 'Large', concepts: [...valueTypes, ...entities] },
    mappings,
    names: {
      hub: hub.name,
      unconnected: unconnected.map((c) => c.name),
      deepest,
      twoParents,
      root: byDomain[0][0].name,
      ternaryOwner: ternaryOwner.name,
    },
  };
}
