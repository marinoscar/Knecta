import { readFileSync } from 'fs';
import { join } from 'path';
import { load } from 'js-yaml';
import {
  affectedConcepts,
  buildBusinessProjection,
  conceptEmbeddingText,
  embeddingHash,
  relationshipEmbeddingText,
  type BusinessProjection,
  type ProjectionInput,
} from './business-projection-plan';
import { conceptReferences } from './business-edit';
import type { ConceptDocument, ConceptMapping, MappingDocument, OntologyDocument } from './business.types';
import { buildLargeBusinessOntology } from '../../../test/fixtures/large-business-ontology';
import { SMALL_BUSINESS_MAPPINGS, SMALL_BUSINESS_ONTOLOGY } from '../../../test/fixtures/small-business-ontology';

const FIXTURES = join(__dirname, '../../../test/fixtures/ossie');
const yaml = <T>(file: string) => load(readFileSync(join(FIXTURES, file), 'utf8')) as T;

function example(name: string): ProjectionInput {
  return {
    document: yaml<OntologyDocument>(`${name}.ontology.yaml`),
    mappings: yaml<MappingDocument>(`${name}.mapping.yaml`).concept_mappings,
    semanticModel: yaml<unknown>(`${name}.semantic_model.yaml`),
  };
}

function tally<T>(items: T[], key: (t: T) => string): Record<string, number> {
  return items.reduce<Record<string, number>>((acc, t) => ({ ...acc, [key(t)]: (acc[key(t)] ?? 0) + 1 }), {});
}

function summary(p: BusinessProjection) {
  return {
    concepts: tally(p.concepts, (c) => c.type),
    relationships: tally(p.relationships, (r) => r.kind),
    arity: tally(p.relationships, (r) => String(r.arity)),
    plays: p.plays.length,
    extends: p.extends.length,
    mapsTo: p.mapsTo.length,
  };
}

describe('buildBusinessProjection on the Ossie examples (epic 4.4)', () => {
  it('flights: 44 concepts, 58 relationships incl. two with three roles and two flags', () => {
    const p = buildBusinessProjection(example('flights'));
    expect(summary(p)).toEqual({
      concepts: { value: 32, entity: 12 },
      relationships: { attribute: 43, link: 13, flag: 2 },
      arity: { '1': 2, '2': 54, '3': 2 },
      plays: 105,
      extends: 5,
      mapsTo: 11,
    });
    const series = p.relationships.find((r) => r.key === 'Flight.registers_longitude_series')!;
    expect(series).toMatchObject({ arity: 3, roleConcepts: ['Flight', 'DateTime', 'DegreesLongitude'], kind: 'attribute' });
    // DateTime is built in (no node): PLAYS for the owner and DegreesLongitude only.
    expect(p.plays.filter((x) => x.key === series.key)).toEqual([
      { concept: 'Flight', key: series.key, position: 0, roleName: null },
      { concept: 'DegreesLongitude', key: series.key, position: 2, roleName: null },
    ]);
    const canceled = p.relationships.find((r) => r.key === 'Flight.canceled')!;
    expect(canceled).toMatchObject({ arity: 1, kind: 'flag', roleConcepts: ['Flight'] });
    expect(p.plays.filter((x) => x.key === canceled.key)).toHaveLength(1);
  });

  it('flights: statuses and reasons', () => {
    const p = buildBusinessProjection(example('flights'));
    const entities = p.concepts.filter((c) => c.type === 'entity');
    expect(tally(entities, (c) => `${c.status}/${c.statusReason}`)).toEqual({
      'mapped/null': 10,
      'none/no_object_mapping': 1,
      'partial/unmapped_members': 1,
    });
    expect(p.concepts.find((c) => c.name === 'CancelationReason')).toMatchObject({ status: 'none', statusReason: 'no_object_mapping' });
    expect(p.concepts.find((c) => c.name === 'Flight')).toMatchObject({ status: 'partial', statusReason: 'unmapped_members', attributeCount: 12, linkCount: 4, degree: 4 });
    expect(p.concepts.filter((c) => c.type === 'value').every((c) => c.status === null)).toBe(true);
    // Calculated relationships (average delays) take no status.
    expect(p.relationships.find((r) => r.key === 'Airport.average_departure_delay')).toMatchObject({ calculated: true, status: null });
    expect(p.mapsTo.find((m) => m.concept === 'Airport')).toMatchObject({ dataset: 'AIRPORT' });
  });

  it('people: a loop (Employee reports to Employee) and a flag', () => {
    const p = buildBusinessProjection(example('people'));
    expect(summary(p)).toEqual({
      concepts: { value: 4, entity: 3 },
      relationships: { attribute: 5, link: 4, flag: 1 },
      arity: { '1': 1, '2': 9 },
      plays: 18,
      extends: 0,
      mapsTo: 3,
    });
    expect(p.plays.filter((x) => x.key === 'Employee.reports_to')).toEqual([
      { concept: 'Employee', key: 'Employee.reports_to', position: 0, roleName: null },
      { concept: 'Employee', key: 'Employee.reports_to', position: 1, roleName: 'manager' },
    ]);
    // The loop does not count the concept as its own neighbour.
    expect(p.concepts.find((c) => c.name === 'Employee')).toMatchObject({ status: 'mapped', linkCount: 4, degree: 2 });
    expect(p.concepts.filter((c) => c.type === 'entity').every((c) => c.status === 'mapped')).toBe(true);
  });

  it('sap_business_partner: a calculated subtype has no status; EXTENDS is projected', () => {
    const p = buildBusinessProjection(example('sap_business_partner'));
    expect(summary(p)).toEqual({
      concepts: { value: 8, entity: 3 },
      relationships: { attribute: 8, link: 1, flag: 1 },
      arity: { '1': 1, '2': 9 },
      plays: 19,
      extends: 1,
      mapsTo: 3,
    });
    expect(p.extends).toEqual([{ from: 'Customer', to: 'BusinessPartner' }]);
    expect(p.concepts.find((c) => c.name === 'Customer')).toMatchObject({ calculated: true, status: null });
  });

  it('only: projects the given concepts, with counts over the whole layer', () => {
    const input = example('people');
    const whole = buildBusinessProjection(input);
    const part = buildBusinessProjection(input, new Set(['Department']));
    expect(part.concepts.map((c) => c.name)).toEqual(['Department']);
    expect(part.relationships.every((r) => r.owner === 'Department')).toBe(true);
    expect(part.concepts[0]).toEqual(whole.concepts.find((c) => c.name === 'Department'));
  });
});

describe('affectedConcepts', () => {
  it('returns the named concept and its referrers; missing names are removed', () => {
    const input = example('people');
    expect(affectedConcepts(input, ['Department'])).toEqual({ project: ['Department', 'Employee'], removed: [] });
    expect(affectedConcepts(input, ['Gone', 'ExitEvent'])).toEqual({ project: ['ExitEvent'], removed: ['Gone'] });
    expect(affectedConcepts(input, ['EmployeeNumber']).project).toEqual(['EmployeeNumber', 'Employee']);
  });
});

/** The definition of `affectedConcepts`: one `conceptReferences` scan per name (its code before #692). */
function affectedByScan(input: Pick<ProjectionInput, 'document' | 'mappings'>, names: string[]) {
  const declared = new Set(input.document.concepts.map((c) => c.name));
  const project = new Set<string>();
  const removed: string[] = [];
  for (const name of new Set(names)) {
    if (declared.has(name)) project.add(name);
    else removed.push(name);
    for (const ref of conceptReferences(input.document as OntologyDocument, input.mappings, name)) {
      if (ref.concept && declared.has(ref.concept)) project.add(ref.concept);
    }
  }
  return { project: input.document.concepts.map((c) => c.name).filter((n) => project.has(n)), removed };
}

describe('affectedConcepts finds what one conceptReferences scan per name finds (#692)', () => {
  type Layer = Pick<ProjectionInput, 'document' | 'mappings'>;
  const large = buildLargeBusinessOntology();
  const small: Layer = { document: SMALL_BUSINESS_ONTOLOGY, mappings: SMALL_BUSINESS_MAPPINGS };
  const without = (layer: Layer, gone: string[]): Layer => ({
    ...layer,
    document: { ...layer.document, concepts: layer.document.concepts.filter((c) => !gone.includes(c.name)) },
  });
  const expectSame = (layer: Layer, names: string[]) => expect(affectedConcepts(layer, names)).toEqual(affectedByScan(layer, names));

  it.each<[string, Layer]>([
    ['small fixture', small],
    ['flights', example('flights')],
    ['people', example('people')],
    ['sap_business_partner', example('sap_business_partner')],
  ])('%s: every single name, every pair of neighbours, removed names and all names', (_name, layer) => {
    const names = layer.document.concepts.map((c) => c.name);
    names.forEach((name, i) => {
      expectSame(layer, [name]);
      expectSame(layer, [name, names[(i + 1) % names.length]]);
      expectSame(without(layer, [name]), [name]);
    });
    expectSame(layer, ['Gone', names[0], 'Gone', names[0]]);
    expectSame(layer, []);
    expectSame(layer, names);
  });

  it('large fixture: single names, several names, removed names and all names', () => {
    const layer: Layer = { document: large.document, mappings: large.mappings };
    const names = large.document.concepts.map((c) => c.name);
    const { hub, root, twoParents, deepest, ternaryOwner, unconnected } = large.names;
    const singles = [hub, root, twoParents, deepest, ternaryOwner, unconnected[0], ...names.filter((_n, i) => i % 150 === 0)];
    for (const name of singles) expectSame(layer, [name]);
    expect(affectedConcepts(layer, [hub]).project.length).toBeGreaterThan(1);
    expectSame(layer, singles);
    expectSame(without(layer, [hub, root]), [root, 'Gone', deepest, hub]);
    expectSame(layer, [...names, 'Gone']);
  });

  // One referrer per place a name can appear in, for names that are hard to match.
  const NAMES = ['Well', 'Well Site', 'Well (US)', 'Well.Log', 'Cost+', '$Rate', 'a|b', '[x]*', 'Línea', '(Unit)'];
  const places: Array<[string, (n: string) => { doc?: Partial<ConceptDocument>; mapping?: Partial<ConceptMapping> }]> = [
    ['extends', (n) => ({ doc: { extends: [n] } })],
    ['role', (n) => ({ doc: { relationships: [{ name: 'r', roles: [{ concept: n }], verbalizes: [] }] } })],
    ['verbalizes', (n) => ({ doc: { relationships: [{ name: 'r', verbalizes: [`a {${n}} b`] }] } })],
    ['verbalizes role', (n) => ({ doc: { relationships: [{ name: 'r', verbalizes: [`{{${n}:owner}`] }] } })],
    ['derived_by', (n) => ({ doc: { derived_by: [`${n}.x > 1`] } })],
    ['requires', (n) => ({ doc: { requires: [`COUNT(${n}) > 0`] } })],
    ['relationship derived_by', (n) => ({ doc: { relationships: [{ name: 'r', derived_by: [`'it''s' = ${n}`], verbalizes: [] }] } })],
    ['relationship requires', (n) => ({ doc: { relationships: [{ name: 'r', requires: [n], verbalizes: [] }] } })],
    ['mapping concept', (n) => ({ mapping: { link_mappings: [{ object_mapping: { concept: n, expression: 't.id' } }] } })],
    ['mapping relationship', (n) => ({ mapping: { link_mappings: [{ children: [{ relationship: `${n}.has`, object_mapping: { expression: 't.id' } }] }] } as Partial<ConceptMapping> })],
    ['mapping referent', (n) => ({ mapping: { object_mappings: [{ referent_mappings: [{ relationship: `${n}.has`, expression: 't.id' }] }] } as Partial<ConceptMapping> })],
    // Not a reference: a literal, a longer identifier, a member, a name without its dot.
    ['literal', (n) => ({ doc: { requires: [`x = '${n}'`] } })],
    ['longer', (n) => ({ doc: { requires: [`${n}s = 1`, `My${n} = 1`, `x_${n} = 1`] } })],
    ['member', (n) => ({ doc: { requires: [`X.${n} = 1`] } })],
    ['plain verbalizes', (n) => ({ doc: { relationships: [{ name: 'r', verbalizes: [`${n} is {${n}`, `{ ${n}}`] }] } })],
    ['bare mapping relationship', (n) => ({ mapping: { link_mappings: [{ relationship: n, object_mapping: { expression: 't.id' } }] } as Partial<ConceptMapping> })],
  ];

  it('names with spaces, dots and regex characters, and names that are prefixes of others', () => {
    const concepts: ConceptDocument[] = NAMES.map((name) => ({ name, type: 'EntityType' }));
    const mappings: ConceptMapping[] = [];
    for (const n of NAMES) {
      for (const [place, make] of places) {
        const { doc, mapping } = make(n);
        const name = `Ref ${place} of ${NAMES.indexOf(n)}`;
        concepts.push({ name, type: 'EntityType', ...doc });
        if (mapping) mappings.push({ concept: name, ...mapping });
      }
    }
    const layer: Layer = { document: { name: 'Hard names', concepts }, mappings };
    for (const n of NAMES) {
      expectSame(layer, [n]);
      expectSame(without(layer, [n]), [n]);
      // Every place that is a reference is found.
      const found = affectedConcepts(layer, [n]).project;
      for (const [place] of places.slice(0, 5)) expect(found).toContain(`Ref ${place} of ${NAMES.indexOf(n)}`);
    }
    expectSame(layer, NAMES);
    expectSame(layer, NAMES.slice(1));
    // The longer name does not refer to its prefix in a role, a supertype or a placeholder, nor the reverse.
    expect(affectedConcepts(layer, ['Well']).project).not.toContain('Ref verbalizes of 1');
    expect(affectedConcepts(layer, ['Well']).project).not.toContain('Ref role of 1');
    expect(affectedConcepts(layer, ['Well Site']).project).not.toContain('Ref derived_by of 0');
    expect(affectedConcepts(layer, ['Well']).project).not.toContain('Ref literal of 0');
  });

  it('takes under 1 s for all 10,500 names of a seeded layer', () => {
    const concepts: ConceptDocument[] = [];
    const mappings: ConceptMapping[] = [];
    for (let t = 0; t < 500; t++) {
      const owner = `Table${t}`;
      const values = Array.from({ length: 20 }, (_, f) => `Table${t}Attr${f}`);
      for (const name of values) concepts.push({ name, type: 'ValueType' });
      concepts.push({
        name: owner,
        type: 'EntityType',
        requires: [`${owner}.attr_1 > 0`],
        relationships: [...values, `Table${Math.floor(t / 4)}`].map((v) => ({ name: `has_${v}`, roles: [{ concept: v }], verbalizes: [`{${owner}} has {${v}}`] })),
      });
      mappings.push({
        concept: owner,
        object_mappings: [{ expression: `table_${t}.id` }],
        link_mappings: values.map((v) => ({ relationship: `${owner}.has_${v}`, object_mapping: { concept: v, expression: `table_${t}.a` } })),
      });
    }
    const names = concepts.map((c) => c.name);
    expect(names).toHaveLength(10_500);
    const layer: Layer = { document: { name: 'Seeded', concepts }, mappings };
    const started = performance.now();
    const all = affectedConcepts(layer, names);
    // All but the owners: here every owner's document and mapping has to be read.
    const values = affectedConcepts(layer, names.filter((n) => n.includes('Attr')));
    const elapsed = performance.now() - started;
    expect(all).toEqual({ project: names, removed: [] });
    expect(values).toEqual({ project: names, removed: [] });
    expect(elapsed).toBeLessThan(1000);
  });
});

describe('embedding texts (epic L6)', () => {
  it('concept: display name, name, synonyms, description cut at 2,000 characters', () => {
    const text = conceptEmbeddingText({
      name: 'Well',
      type: 'EntityType',
      description: 'x'.repeat(2500),
      annotations: { 'knecta:display_name': 'Oil well', 'knecta:synonyms': ['borehole', 'wellbore'] },
    });
    expect(text.split('\n').slice(0, 3)).toEqual(['Oil well', 'Well', 'borehole, wellbore']);
    expect(text.split('\n')[3]).toHaveLength(2000);
  });

  it('relationship: verbalizations with display names and role names substituted, then the description', () => {
    const text = relationshipEmbeddingText(
      { name: 'reports_to', description: 'Direct line.', roles: [{ concept: 'Employee', name: 'line_manager' }], verbalizes: ['{Employee} reports to {Employee:line_manager}'] },
      new Map([['Employee', 'Staff member']]),
    );
    expect(text).toBe('Staff member reports to line manager\nDirect line.');
  });

  it('hash changes with the text and with the provider', () => {
    expect(embeddingHash('a', 'openai', 1536)).toBe(embeddingHash('a', 'openai', 1536));
    expect(embeddingHash('a', 'openai', 1536)).not.toBe(embeddingHash('b', 'openai', 1536));
    expect(embeddingHash('a', 'openai', 1536)).not.toBe(embeddingHash('a', 'other', 1536));
  });
});
