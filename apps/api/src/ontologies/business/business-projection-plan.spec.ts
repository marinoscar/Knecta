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
import type { MappingDocument, OntologyDocument } from './business.types';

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
