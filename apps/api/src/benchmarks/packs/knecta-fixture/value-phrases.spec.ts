import { DEFAULT_VALUE_INDEX_DENY_PATTERNS } from '../../../common/schemas/settings.schema';
import { selectFieldCandidates } from '../../../ontologies/value-index/field-selection';
import { normalizeValue, questionPhrases } from '../../../ontologies/value-index/normalize';
import { loadPack } from '../../suites/suite-registry';
import { parseValuePhrasesYaml } from '../../suites/value-phrases';
import { buildFixtureData } from './data';
import { buildOsiModel } from './osi-model';
import { KNECTA_FIXTURE_PACK } from './pack';

describe('knecta-fixture value-phrases.yaml', () => {
  const phrases = loadPack(KNECTA_FIXTURE_PACK).valuePhrases;
  const data = buildFixtureData();
  const { candidates } = selectFieldCandidates(buildOsiModel(), 'bench', { denyPatterns: DEFAULT_VALUE_INDEX_DENY_PATTERNS });

  it('has at least 12 labelled phrases over several fields', () => {
    expect(phrases.length).toBeGreaterThanOrEqual(12);
    expect(new Set(phrases.map((p) => `${p.dataset}.${p.field}`)).size).toBeGreaterThanOrEqual(8);
  });

  it.each(phrases.map((p) => [p.id, p] as const))('%s names a value-index field and a value in the seeded data', (_id, p) => {
    // the field is one the value index holds
    expect(candidates.some((c) => c.dataset === p.dataset && c.field === p.field)).toBe(true);
    // the value exists, exactly as stored
    const table = data[p.dataset as keyof typeof data];
    expect(table).toBeDefined();
    const col = table.columns.indexOf(p.field);
    expect(col).toBeGreaterThanOrEqual(0);
    expect(table.rows.some((r) => r[col] === p.value)).toBe(true);
    // the question yields the phrase, and the phrase reaches the value by an exact or prefix match
    const phrase = normalizeValue(p.phrase);
    expect(questionPhrases(p.question)).toContain(phrase);
    expect(normalizeValue(p.value).startsWith(phrase)).toBe(true);
  });

  it('rejects a phrase missing from its question and duplicate ids', () => {
    const entry = (id: string, phrase: string) =>
      `  - id: ${id}\n    question: Revenue in Texas\n    phrase: ${phrase}\n    dataset: states\n    field: state_name\n    value: Texas\n`;
    expect(() => parseValuePhrasesYaml(`valuePhrases:\n${entry('a', 'Ohio')}`)).toThrow(/does not appear in the question/);
    expect(() => parseValuePhrasesYaml(`valuePhrases:\n${entry('a', 'Texas')}${entry('a', 'Texas')}`)).toThrow(/duplicate id/);
  });
});
