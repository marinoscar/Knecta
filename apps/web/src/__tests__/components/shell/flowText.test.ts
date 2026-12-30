import { describe, expect, it } from 'vitest';

import { FLOW, flowSubtitle, kindWord } from '../../../components/shell/flowText';

describe('flowText (#1508)', () => {
  it('gives each part its question and sentence', () => {
    expect(flowSubtitle(FLOW.connection)).toBe('Where is the data? The databases and file stores Knecta may read.');
    expect(flowSubtitle(FLOW.semanticModel)).toBe('What is in the data? The tables, fields, joins and metrics Knecta can query.');
    expect(flowSubtitle(FLOW.ontology)).toBe('What does the business mean? The concepts people talk about, and the data that holds them.');
  });

  it('reads the dataset kind as a table and leaves the others', () => {
    expect(kindWord('dataset')).toBe('table');
    expect(kindWord('datasets')).toBe('tables');
    expect(kindWord('metric')).toBe('metric');
  });
});
