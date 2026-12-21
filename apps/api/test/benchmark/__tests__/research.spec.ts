/**
 * Research questions and the curated business layer of the fixture pack
 * (DA4.17, #350; docs/specs/BENCHMARKS.md §4.1, docs/TESTING.md "Benchmarks").
 * Offline: the reference SQL runs on the in-memory DuckDB fixture.
 */
import { DuckFixture } from '../fixture/duckdb-fixture';
import { loadPack } from '../../../src/benchmarks/suites/suite-registry';
import { businessConceptNames, unmappedEntityConcepts } from '../../../src/benchmarks/suites/business-layer';
import { FIXTURE_PACK } from '../lib/pack';
import { buildOsiModel } from '../../../src/benchmarks/packs/knecta-fixture/osi-model';
import { validateBusinessModel } from '../../../src/ontologies/business/business-validator';
import { deriveStatus } from '../../../src/ontologies/business/mapping-status';
import { compareResultSets } from '../../../src/benchmarks/grading/compare';

const suite = loadPack(FIXTURE_PACK);
const layer = suite.businessLayer!;
const research = suite.questions.filter((q) => q.category === 'research');
const answered = research.filter((q) => !q.expect);

/** The four kinds of research question, by id prefix. */
const KINDS: Record<string, RegExp> = {
  period_over_period: /^r_pop_/,
  share_and_rank: /^r_(share|rank)_/,
  multi_fact: /^r_mf_/,
  decomposition: /^r_dec_/,
};

describe('research questions (DA4.17)', () => {
  it('has 16 answerable questions, four of each kind, plus one partial and one unanswerable', () => {
    expect(answered).toHaveLength(16);
    for (const [kind, pattern] of Object.entries(KINDS)) {
      expect({ kind, count: answered.filter((q) => pattern.test(q.id)).length }).toEqual({ kind, count: 4 });
    }
    expect(research.filter((q) => q.expect === 'partial')).toHaveLength(1);
    expect(research.filter((q) => q.expect === 'cannot_answer')).toHaveLength(1);
  });

  it('gives every answerable and partial question a reference SQL and at least one expected finding', () => {
    for (const q of research.filter((r) => r.expect !== 'cannot_answer')) {
      expect({ id: q.id, sql: !!q.referenceSql }).toEqual({ id: q.id, sql: true });
      expect(q.expectFindings).toBeGreaterThanOrEqual(1);
    }
  });

  it('names only concepts the curated layer declares', () => {
    const names = new Set(businessConceptNames(layer));
    for (const q of research) {
      const missing = [...(q.concepts ?? []), ...(q.unansweredConcepts ?? [])].filter((c) => !names.has(c));
      expect({ id: q.id, missing }).toEqual({ id: q.id, missing: [] });
    }
  });

  it('expects as unanswered only concepts with no data mapped', () => {
    const unmapped = unmappedEntityConcepts(layer);
    const partial = research.find((q) => q.expect === 'partial')!;
    expect(partial.unansweredConcepts!.every((c) => unmapped.includes(c))).toBe(true);
    const none = research.find((q) => q.expect === 'cannot_answer')!;
    expect(none.concepts!.some((c) => unmapped.includes(c))).toBe(true);
  });

  describe('reference SQL on the fixture (DuckDB)', () => {
    let db: DuckFixture;
    beforeAll(async () => {
      db = await DuckFixture.create();
    }, 60000);
    afterAll(() => db.close());

    it('runs every research reference query and returns rows that compare equal to themselves', async () => {
      for (const q of research.filter((r) => r.referenceSql)) {
        const res = await db.query(q.referenceSql!);
        expect({ id: q.id, rows: res.rows.length > 0 }).toEqual({ id: q.id, rows: true });
        expect(compareResultSets(res, res, { orderMatters: q.orderMatters, tolerance: q.tolerance }).equal).toBe(true);
      }
    });
  });
});

describe('curated business layer of the fixture (DA4.17)', () => {
  it('validates against the gold semantic model with no problem', () => {
    const result = validateBusinessModel({ ontology: layer.ontology, mapping: layer.mapping, semanticModel: buildOsiModel() });
    expect(result.problems).toEqual([]);
  });

  it('gives every entity concept a description, synonyms and a domain, and its relationships sentences', () => {
    for (const c of layer.ontology.concepts.filter((x) => x.type === 'EntityType')) {
      const ann = (c.annotations ?? {}) as Record<string, unknown>;
      expect({ name: c.name, description: !!c.description }).toEqual({ name: c.name, description: true });
      expect({ name: c.name, synonyms: Array.isArray(ann['knecta:synonyms']) && (ann['knecta:synonyms'] as unknown[]).length > 0 }).toEqual({
        name: c.name,
        synonyms: true,
      });
      expect({ name: c.name, domain: typeof ann['knecta:domain'] }).toEqual({ name: c.name, domain: 'string' });
      for (const r of c.relationships ?? []) {
        expect({ concept: c.name, rel: r.name, sentence: (r.verbalizes ?? []).length > 0 }).toEqual({ concept: c.name, rel: r.name, sentence: true });
      }
    }
  });

  it('has exactly two rules and one entity concept deliberately left without data', () => {
    const rules = layer.ontology.concepts.flatMap((c) => c.requires ?? []);
    expect(rules).toHaveLength(2);
    expect(unmappedEntityConcepts(layer)).toEqual(['CustomerSatisfaction']);
  });

  it('derives "mapped" for every mapped entity concept and "none" for the unmapped one', () => {
    const model = buildOsiModel();
    for (const c of layer.ontology.concepts.filter((x) => x.type === 'EntityType')) {
      const mapping = layer.mapping.concept_mappings.find((m) => m.concept === c.name);
      const status = deriveStatus(c, mapping, model, layer.ontology.concepts).status;
      expect({ name: c.name, status }).toEqual({ name: c.name, status: c.name === 'CustomerSatisfaction' ? 'none' : 'mapped' });
    }
  });
});
