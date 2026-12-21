import { describe, it, expect } from 'vitest';
import { EXPORT_CHOICES, exportMessage } from '../modelExport';
import { elementLink, sourceCheckSentence } from '../../../../services/semanticModelInterchange';

const file = (over = {}) => ({
  text: '',
  fileName: 'm.yaml',
  contentType: 'application/yaml',
  specVersion: '0.1.1',
  specStatus: 'released' as const,
  schemaValid: true,
  lossyMappings: null,
  ...over,
});

describe('export message (SMQ.15, SMQ.17)', () => {
  it('is plain for a valid released export', () => {
    expect(exportMessage(file(), EXPORT_CHOICES[0])).toEqual({ severity: 'success', message: 'Saved m.yaml.' });
  });

  it('marks 0.3 as development and warns about lossy mappings and schema failures', () => {
    const out = exportMessage(file({ specVersion: '0.3.0.dev0', specStatus: 'development', lossyMappings: 1, schemaValid: false }), EXPORT_CHOICES[2]);
    expect(out.severity).toBe('warning');
    expect(out.message).toBe(
      'Saved m.yaml. Note: Ossie 0.3.0.dev0 is a development version and may still change; 1 mapping could not carry all information portably; the document is not valid against the Ossie 0.3.0.dev0 schema.',
    );
  });
});

describe('source check words', () => {
  it('never reads as a pass when the check could not run', () => {
    expect(sourceCheckSentence({ status: 'skipped', checked: 0, missing: [], unchecked: [], reason: 'discovery_unavailable' })).toEqual({
      severity: 'info',
      text: 'Dataset sources were not checked: the connection could not be reached.',
    });
    expect(sourceCheckSentence({ status: 'inconclusive', checked: 3, missing: [], unchecked: [{ dataset: 'a', source: 's.a', pointer: '', reason: 'limit' }] }).severity).toBe('warning');
    expect(sourceCheckSentence({ status: 'checked', checked: 3, missing: [], unchecked: [] })).toEqual({ severity: 'success', text: 'All 3 dataset sources found on the connection.' });
  });
});

describe('element links', () => {
  it('opens the tab of the kind with the key', () => {
    expect(elementLink('m', { kind: 'field', key: 'orders.id' })).toBe('/semantic-models/m/datasets?element=orders.id');
    expect(elementLink('m', { kind: 'relationship', key: 'a b' })).toBe('/semantic-models/m/relationships?element=a%20b');
    expect(elementLink('m', { kind: 'metric', key: 'orders::total' })).toBe('/semantic-models/m/metrics?element=orders%3A%3Atotal');
  });
});
