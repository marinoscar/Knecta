import { describe, it, expect } from 'vitest';
import { load } from 'js-yaml';
import { lineOfPointer, syntaxErrorLine } from '../../../components/ontologies/business/yamlPointer';
import { toYaml } from '../../../components/ontologies/business/ConceptYamlTab';
import { wellDetail } from '../../fixtures/conceptDetail';

const WELL = `name: Well
type: EntityType
description: >-
  A hole drilled into the earth to find or produce oil, gas or
  water.
extends: [Asset]
identify_by: [uwi]
iri: osdu:Well
annotations:
  knecta:domain: Wells
  "knecta:synonyms": [borehole, producer]
relationships:
  - name: uwi
    roles:
      - concept: Uwi
    multiplicity: OneToOne
    verbalizes: ["{Well} is identified by {Uwi}"]
  # the link to the field
  - name: belongs_to
    roles:
      - concept: Feild
    multiplicity: ManyToOne
    verbalizes:
      - "{Well} belongs to {Field}"
      - "{Field} contains {Well}"
`;

describe('lineOfPointer', () => {
  it('finds top-level keys, block scalars and flow values', () => {
    expect(lineOfPointer(WELL, '/name')).toBe(1);
    expect(lineOfPointer(WELL, '/description')).toBe(3);
    expect(lineOfPointer(WELL, '/extends/0')).toBe(6);
    expect(lineOfPointer(WELL, '/iri')).toBe(8);
  });

  it('finds keys with a colon and quoted keys', () => {
    expect(lineOfPointer(WELL, '/annotations/knecta:domain')).toBe(10);
    expect(lineOfPointer(WELL, '/annotations/knecta:synonyms')).toBe(11);
  });

  it('walks sequences of mappings, skipping comments', () => {
    expect(lineOfPointer(WELL, '/relationships/0/name')).toBe(13);
    expect(lineOfPointer(WELL, '/relationships/0/roles/0/concept')).toBe(15);
    expect(lineOfPointer(WELL, '/relationships/1')).toBe(19);
    expect(lineOfPointer(WELL, '/relationships/1/roles/0/concept')).toBe(21);
    expect(lineOfPointer(WELL, '/relationships/1/verbalizes/1')).toBe(25);
  });

  it('stops at the deepest line it finds', () => {
    expect(lineOfPointer(WELL, '/relationships/0/verbalizes/0')).toBe(17);
    expect(lineOfPointer(WELL, '/relationships/7/name')).toBe(12);
    expect(lineOfPointer(WELL, '/missing')).toBeNull();
    expect(lineOfPointer(WELL, '')).toBe(1);
  });

  it('handles compact sequences under a key', () => {
    const text = 'relationships:\n- name: a\n- name: b\n  roles:\n  - concept: X\n';
    expect(lineOfPointer(text, '/relationships/1/roles/0/concept')).toBe(5);
  });

  it('maps every path of a dumped concept to the line that holds it', () => {
    const text = toYaml(wellDetail.document);
    const lines = text.split('\n');
    const at = (ptr: string) => lines[(lineOfPointer(text, ptr) ?? 0) - 1];
    expect(at('/relationships/5/roles/0/concept')).toContain('concept: Field');
    expect(at('/relationships/6/roles/1/concept')).toContain('concept: Rig');
    expect(at('/relationships/7/derived_by/0')).toContain('distance(Well, neighbour)');
    expect(at('/requires/1')).toContain('TotalDepth > 0');
    expect(load(text)).toEqual(wellDetail.document);
  });
});

describe('syntaxErrorLine', () => {
  it('gives the 1-based line of a js-yaml error', () => {
    let error: unknown;
    try {
      load('name: Well\ntype: [EntityType\nrelationships: []\n');
    } catch (e) {
      error = e;
    }
    expect(syntaxErrorLine(error)).toBeGreaterThanOrEqual(2);
    expect(syntaxErrorLine(new Error('x'))).toBeNull();
  });
});
