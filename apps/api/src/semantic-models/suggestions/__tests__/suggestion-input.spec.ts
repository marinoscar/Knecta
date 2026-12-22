import { buildDatasetFacts, buildFieldFacts, profileFromEvidence } from '../suggestion-input';
import { buildBulkSynonymPrompt, buildElementSuggestionPrompt } from '../suggestion-prompt';

const knecta = (data: Record<string, unknown>) => [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: data }) }];

const statusField = {
  name: 'sts_cd',
  label: 'Status Code',
  description: 'Order status code.',
  ai_context: { synonyms: ['status'] },
  custom_extensions: knecta({ data_type: 'character varying', sample_data: ['A', 'C', 'P', 'X', 'Y', 'Z'] }),
};

const evidence = { profileStatus: 'profiled', sampledRows: 1000, distinctCount: 3, emptyShare: 0.05, isUnique: false, allEmpty: false };

describe('suggestion facts', () => {
  it('takes the type, synonyms, profile counts and at most maxSampleValues stored sample values', () => {
    const f = buildFieldFacts('orders', statusField, evidence, { maxSampleValues: 3, denyPatterns: [] });
    expect(f).toMatchObject({
      dataset: 'orders',
      name: 'sts_cd',
      label: 'Status Code',
      dataType: 'character varying',
      description: 'Order status code.',
      synonyms: ['status'],
      profile: { distinctCount: 3, emptyShare: 0.05, sampledRows: 1000, isUnique: false, allEmpty: false },
      sampleValues: ['A', 'C', 'P'],
    });
  });

  it('sends no values with maxSampleValues 0 or for a deny-pattern column', () => {
    expect(buildFieldFacts('orders', statusField, evidence, { maxSampleValues: 0, denyPatterns: [] }).sampleValues).toEqual([]);
    expect(buildFieldFacts('orders', statusField, evidence, { maxSampleValues: 5, denyPatterns: ['^sts_'] }).sampleValues).toEqual([]);
  });

  it('reads values stored inline in ai_context by older models', () => {
    const old = { name: 'region', ai_context: { synonyms: [], data_type: 'text', sample_data: ['North', 'South'] } };
    expect(buildFieldFacts('c', old, undefined, { maxSampleValues: 5, denyPatterns: [] })).toMatchObject({
      dataType: 'text',
      sampleValues: ['North', 'South'],
    });
  });

  it('profile facts are counts only', () => {
    expect(profileFromEvidence({ distinctCount: 4, min: 'secret', sampleValues: ['x'] })).toEqual({ distinctCount: 4 });
    expect(profileFromEvidence({})).toBeUndefined();
  });

  it('dataset facts list the field names', () => {
    const d = buildDatasetFacts(
      { name: 'orders', source: 'db.public.orders', label: 'Orders', primary_key: ['id'], ai_context: { synonyms: ['sales'] }, fields: [{ name: 'id' }, statusField] },
      { rowCountEstimate: 5000, sampledRows: 1000 },
    );
    expect(d).toMatchObject({ name: 'orders', label: 'Orders', synonyms: ['sales'], primaryKey: ['id'], rowCountEstimate: 5000, fieldNames: ['id', 'sts_cd'] });
  });
});

describe('suggestion prompts', () => {
  const dataset = buildDatasetFacts({ name: 'orders', fields: [{ name: 'id' }, statusField] }, undefined);
  const field = buildFieldFacts('orders', statusField, evidence, { maxSampleValues: 2, denyPatterns: [] });

  it('holds the facts, the neighbours and the context; grounded mode asks for no creative items', () => {
    const p = buildElementSuggestionPrompt({ target: 'synonyms', mode: 'grounded', count: 8, dataset, field, neighbours: ['id'], context: 'Codes come from the ERP.' });
    expect(p).toContain('"values":["A","C"]');
    expect(p).not.toContain('"P"');
    expect(p).toContain('Other fields of the dataset: id');
    expect(p).toContain('Codes come from the ERP.');
    expect(p).toContain('Existing synonyms (do not repeat them): status');
    expect(p).toContain('Do not give creative ones');
  });

  it('creative mode asks for creative items after the grounded ones; no context block without context', () => {
    const p = buildElementSuggestionPrompt({ target: 'description', mode: 'creative', count: 3, dataset, field, neighbours: [], context: null });
    expect(p).toContain('"kind": "creative"');
    expect(p).toContain('never leave out a grounded one');
    expect(p).toContain('Current description (give different alternatives): Order status code.');
    expect(p).not.toContain('Context from the user');
  });

  it('a dataset prompt has no field block', () => {
    const p = buildElementSuggestionPrompt({ target: 'synonyms', mode: 'grounded', count: 8, dataset, neighbours: [], context: null });
    expect(p).toContain('the dataset "orders"');
    expect(p).not.toContain('## Field');
  });

  it('the bulk prompt lists one line per field', () => {
    const p = buildBulkSynonymPrompt({ mode: 'grounded', count: 5, dataset, fields: [field], context: null });
    expect(p).toContain('"name":"sts_cd"');
    expect(p).toContain('The count is per field');
  });
});
