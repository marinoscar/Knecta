import { describe, it, expect } from 'vitest';
import { EXPORT_CHOICES, exportMessage } from '../modelExport';
import { isOssie03Text, leftOutGroups } from '../ossie03';
import { unmappedSources } from '../importSources';
import { ApiError } from '../../../../services/api';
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

describe('Ossie 0.3 left-out words (#768)', () => {
  // Ossie03ImportFindingCode of the API's ossie-03/import-0.3.ts, without the not lossy is_time_made_explicit
  const CODES = [
    'dialect_dropped',
    'ansi_sql_dialect_dropped',
    'vendor_extension_dropped',
    'label_dropped',
    'datatype_opaque',
    'metric_datatype_dropped',
    'extension_value_kept',
    'dataset_metric_dropped',
    'metric_agg_dropped',
    'hidden_dropped',
    'group_labels_dropped',
    'desired_direction_dropped',
    'default_time_granularity_dropped',
  ];
  const sentenceOf = (code: string) => leftOutGroups([{ pointer: '', code, element: null }])[0].sentence;
  const fallback = sentenceOf('something_new');

  it('has its own sentence for every code, and a fallback for an unknown one', () => {
    const sentences = CODES.map(sentenceOf);
    expect(new Set(sentences).size).toBe(CODES.length);
    expect(sentences).not.toContain(fallback);
    expect(fallback).toBe('Other details that Ossie 0.1.1 has no place for.');
    expect(sentenceOf('constructor')).toBe(fallback);
  });

  it('groups by reason and detail, and names each element once', () => {
    const element = { kind: 'field' as const, key: 'orders.a' };
    const groups = leftOutGroups([
      { pointer: '/0', code: 'dialect_dropped', detail: 'DAX', element },
      { pointer: '/1', code: 'dialect_dropped', detail: 'DAX', element },
      { pointer: '/2', code: 'dialect_dropped', detail: 'MDX', element },
    ]);
    expect(groups.map((g) => g.names)).toEqual([['orders.a'], ['orders.a']]);
    expect(groups[0].sentence).toContain('the DAX dialect');
  });
});

describe('isOssie03Text (#768)', () => {
  it.each([
    ['version: 0.3.0.dev0\nname: m\n', true],
    ['name: m\nversion: "0.3.0.dev0"\n', true],
    ["'version': '0.3'\n", true],
    ['{"version": "0.3.0.dev0"}', true],
    ['version: 0.1.1\nsemantic_model: []\n', false],
    ['{"version": "0.1.1"}', false],
    ['semantic_model:\n  - version: 0.3.0\n', false],
    ['{"meta": {"version": "0.3.0"}}', false],
    ['{"version": "0.3.0",', false],
    ['', false],
  ])('%j is %s', (text, expected) => {
    expect(isOssie03Text(text)).toBe(expected);
  });
});

describe('unmapped sources of a 0.3 document (#768)', () => {
  it('reads the database of an identifier and the source key of the KNECTA extension', () => {
    const document = `version: 0.3.0.dev0
datasets:
  - name: orders
    source:
      kind: table
      identifier: [old_retail, public, orders]
  - name: ledger
    source:
      kind: table
      identifier: [books, public, ledger]
    nonportable_extensions:
      - vendor_name: KNECTA
        data:
          source_key: finance
  - name: loose
    source:
      kind: table
      identifier: [public, loose]
`;
    const err = new ApiError('unmapped', 422, 'IMPORT_SOURCE_UNMAPPED', {
      unmapped: ['orders', 'ledger', 'loose'].map((dataset) => ({ dataset, source: dataset })),
    });
    expect(unmappedSources(err, document, 'yaml')).toEqual({
      sources: [
        { name: 'old_retail', datasets: ['orders'] },
        { name: 'finance', datasets: ['ledger'] },
      ],
      nameless: ['loose'],
    });
  });
});
