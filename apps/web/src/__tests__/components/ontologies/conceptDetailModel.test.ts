import { describe, it, expect } from 'vitest';
import {
  attributeLabel,
  conceptDerivations,
  conceptRules,
  dataCounts,
  howMany,
  humanize,
  isUnconnected,
  kindOfValue,
  mappingDocumentName,
  mappingSources,
  parseConceptTab,
  reasonText,
  sentenceParts,
} from '../../../components/ontologies/business/conceptDetailModel';
import { weatherDetail, wellDetail, wellMapping } from '../../fixtures/conceptDetail';

const types = {
  Uwi: { displayName: 'Unique well identifier', builtin: 'String' },
  SpudDate: { displayName: 'Spud date', builtin: 'Date' },
  Flagged: { displayName: null, builtin: 'Boolean' },
};

describe('conceptDetailModel', () => {
  it('parses the tab of the URL, defaulting to overview', () => {
    expect(parseConceptTab('data')).toBe('data');
    expect(parseConceptTab('nope')).toBe('overview');
    expect(parseConceptTab(null)).toBe('overview');
  });

  it('says how many in words', () => {
    expect(howMany('OneToOne', 'Well')).toBe('One each way');
    expect(howMany('ManyToOne', 'Production Volume')).toBe('One per production volume');
    expect(howMany(null, 'Well')).toBe('Many');
    expect(howMany(null, 'Well', 'flag')).toBe('—');
  });

  it('names the kind of value with its built-in in words', () => {
    const [uwi, spud, , depth] = wellDetail.attributes;
    expect(kindOfValue(uwi, types)).toBe('Uwi · text');
    expect(kindOfValue(spud, types)).toBe('SpudDate · date');
    expect(kindOfValue(depth, types)).toBe('number');
    expect(kindOfValue(wellDetail.flags[0], types)).toBe('Yes or no');
    expect(kindOfValue({ ...uwi, concepts: ['Flagged'] }, types)).toBe('Flagged · yes or no');
    expect(kindOfValue({ ...uwi, concepts: ['Unknown'] }, types)).toBe('Unknown');
  });

  it('labels an attribute by its value type, else its name in words', () => {
    expect(attributeLabel(wellDetail.attributes[0], types)).toBe('Unique well identifier');
    expect(attributeLabel(wellDetail.attributes[2], types)).toBe('Status');
    expect(humanize('spud_date')).toBe('Spud date');
    expect(humanize('WellStatus')).toBe('Well status');
  });

  it('splits a sentence into text and concepts with roles', () => {
    expect(sentenceParts('{Well} is near {Well:neighbour}')).toEqual([{ concept: 'Well' }, { text: ' is near ' }, { concept: 'Well', role: 'neighbour' }]);
  });

  it('gives every reason in words, and none for a mapped item', () => {
    for (const reason of ['no_object_mapping', 'no_link_mapping', 'unmapped_members', 'unknown_dataset', 'unknown_field', 'several_sources'] as const) {
      expect(reasonText('partial', reason)).toMatch(/\w+/);
    }
    expect(reasonText('none', null)).toMatch(/Nothing in the data/);
    expect(reasonText('mapped', null)).toBeNull();
  });

  it('counts what has data, leaving calculated relationships out', () => {
    expect(dataCounts(wellDetail)).toEqual({ attributes: 5, attributesWithData: 4, relationships: 2, relationshipsWithData: 2 });
  });

  it('finds the expressions of the concept and of each relationship', () => {
    const s = mappingSources(wellMapping.mapping);
    expect(s.object).toEqual(['well_master.uwi']);
    expect(s.relationships.uwi).toEqual(['well_master.uwi']);
    expect(s.relationships.spud_date).toEqual(['well_master.spud_dt']);
    expect(s.relationships.drilled_by).toEqual(['drill_jobs.operator_id', 'drill_jobs.rig_id']);
    expect(mappingSources(null)).toEqual({ object: [], relationships: {} });
  });

  it('collects the rules and derivations of the concept and its relationships', () => {
    expect(conceptRules(wellDetail).map((r) => r.relationship)).toEqual([null, null, null, 'drilled_by']);
    expect(conceptDerivations(wellDetail)).toEqual([{ expression: 'distance(Well, neighbour) < 1km', relationship: 'neighbour_of' }]);
  });

  it('knows when a concept is connected to nothing', () => {
    expect(isUnconnected(weatherDetail)).toBe(true);
    expect(isUnconnected(wellDetail)).toBe(false);
    // Mentioned by another concept: connected.
    expect(isUnconnected({ ...weatherDetail, referencedBy: ['Site'] })).toBe(false);
    // Only its own subtypes mention it: still not connected.
    expect(isUnconnected({ ...weatherDetail, referencedBy: ['Forecast'], subtypes: ['Forecast'] })).toBe(true);
  });

  it('names the mapping document as the export does', () => {
    expect(mappingDocumentName('Upstream operations')).toBe('upstream_operations_mapping');
  });
});
