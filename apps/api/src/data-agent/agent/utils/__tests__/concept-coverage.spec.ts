/**
 * DA3.1 (#168, absorbs #146) — concept coverage: a pure check that the
 * context pack holds every measure and entity of the question.
 */
import {
  buildNoMatchingDataAnswer,
  checkConceptCoverage,
  conceptCoverageCaveats,
  conceptCoverageInfo,
  MAX_RELATED_DATASETS,
  NO_DATA_YET,
  NO_MATCHING_DATA,
  noMatchingDataArtifact,
  normalizeRequiredConcepts,
  phraseMatchesTerm,
  relatedDatasets,
} from '../concept-coverage';
import { noDataYetCaveats } from '../result-caveats';
import type { ContextPack } from '../../../../ontologies/grounding/grounding.types';
import type { RequiredConcept } from '../../types';

const ORDERS_YAML = [
  'name: orders',
  'source: shop.orders',
  'label: orders',
  'fields:',
  '  - name: order_id',
  '    label: order id',
  '  - name: customer_id',
  '  - name: amount',
  '    label: order amount',
  '    ai_context:',
  '      synonyms: [sales, turnover]',
  '  - name: status',
  'ai_context:',
  '  synonyms: [purchases]',
].join('\n');

const CUSTOMERS_YAML = 'name: customers\nfields:\n  - name: customer_id\n  - name: state\n';

function pack(overrides: Partial<ContextPack> = {}): ContextPack {
  return {
    ontologyId: 'ont-1',
    datasets: [
      { name: 'orders', source: 'shop.orders', description: 'Orders', yaml: ORDERS_YAML, role: 'candidate', matchedFields: [], score: 0.9, reasons: ['retrieved'], trimmed: false },
      { name: 'customers', source: 'shop.customers', description: 'Customers who place orders', yaml: CUSTOMERS_YAML, role: 'candidate', matchedFields: [], score: 0.5, reasons: ['retrieved'], trimmed: false },
    ],
    metrics: [
      { name: 'gross_margin', description: 'Gross margin', expressions: {}, synonyms: ['profitability'], aiContext: '', datasets: ['orders'], unresolved: false, expression: 'x', matched: false },
    ],
    retrieval: [],
    valueMatches: [],
    ...overrides,
  } as unknown as ContextPack;
}

const c = (phrase: string, kind: RequiredConcept['kind'], mappedTo: string | null = null): RequiredConcept => ({ phrase, kind, mappedTo });

describe('checkConceptCoverage (DA3.1)', () => {
  it('covers a concept by mappedTo: dataset, dataset.field, source.field and metric', () => {
    const r = checkConceptCoverage(
      [
        c('customers', 'entity', 'customers'),
        c('revenue', 'measure', 'orders.amount'),
        c('state', 'attribute', 'shop.customers.state'),
        c('margin', 'measure', 'gross_margin'),
      ],
      pack(),
    );
    expect(r.missing).toEqual([]);
    expect(r.covered.map((x) => [x.coveredBy, x.object])).toEqual([
      ['mapped', 'customers'],
      ['mapped', 'orders.amount'],
      ['mapped', 'customers.state'],
      ['mapped', 'gross_margin'],
    ]);
  });

  it('treats a mappedTo that names no pack object as unmapped', () => {
    const r = checkConceptCoverage([c('customer satisfaction score', 'measure', 'stores.satisfaction_score')], pack());
    expect(r.covered).toEqual([]);
    expect(r.missing.map((x) => x.phrase)).toEqual(['customer satisfaction score']);
  });

  it('covers a concept by a lexical retrieval hit', () => {
    const r = checkConceptCoverage(
      [c('loyalty tier', 'measure')],
      pack({ retrieval: [{ node: 'members.loyalty_tier', type: 'field', score: 1, source: 'lexical', dataset: 'members', field: 'loyalty_tier' }] }),
    );
    expect(r.missing).toEqual([]);
    expect(r.covered[0]).toMatchObject({ coveredBy: 'lexical_hit', object: 'members.loyalty_tier' });
  });

  it('does not count a vector-only retrieval hit', () => {
    const r = checkConceptCoverage(
      [c('loyalty tier', 'measure')],
      pack({ retrieval: [{ node: 'members.loyalty_tier', type: 'field', score: 1, source: 'vector', dataset: 'members', field: 'loyalty_tier' }] }),
    );
    expect(r.missing.map((x) => x.phrase)).toEqual(['loyalty tier']);
  });

  it('covers a concept by a field synonym, a label, a dataset synonym and a metric synonym', () => {
    const r = checkConceptCoverage(
      [c('sales', 'measure'), c('order amount', 'measure'), c('purchases', 'entity'), c('profitability', 'measure')],
      pack(),
    );
    expect(r.missing).toEqual([]);
    expect(r.covered.map((x) => x.object)).toEqual(['orders.amount', 'orders.amount', 'orders', 'gross_margin']);
    expect(r.covered.every((x) => x.coveredBy === 'term')).toBe(true);
  });

  it('covers a concept by the name of a pack field (plural and case)', () => {
    const r = checkConceptCoverage([c('States', 'attribute'), c('Customers', 'entity')], pack());
    expect(r.missing).toEqual([]);
    expect(r.unresolved).toEqual([]);
  });

  it('an uncovered measure is missing', () => {
    const r = checkConceptCoverage([c('employee salary', 'measure'), c('customers', 'entity', 'customers')], pack());
    expect(r.missing).toEqual([c('employee salary', 'measure')]);
    expect(r.covered).toHaveLength(1);
  });

  it('an uncovered entity is missing', () => {
    const r = checkConceptCoverage([c('supplier', 'entity')], pack());
    expect(r.missing.map((x) => x.phrase)).toEqual(['supplier']);
  });

  it('an uncovered attribute or filter value alone does not make the question unanswerable', () => {
    const r = checkConceptCoverage([c('revenue', 'measure', 'orders.amount'), c('loyalty tier', 'attribute'), c('Gold', 'filter_value')], pack());
    expect(r.missing).toEqual([]);
    expect(r.unresolved.map((x) => x.phrase)).toEqual(['loyalty tier', 'Gold']);
  });

  it('covers a filter value with an entry in valueMatches', () => {
    const r = checkConceptCoverage(
      [c('Texas', 'filter_value')],
      pack({ valueMatches: [{ phrase: 'texas', dataset: 'customers', field: 'state', value: 'TX', matchType: 'exact' }] as any }),
    );
    expect(r.covered[0]).toMatchObject({ coveredBy: 'value_match', object: 'customers.state' });
    expect(r.unresolved).toEqual([]);
  });

  it('a partial word overlap does not cover: "employee salary" is not "employee id"', () => {
    expect(phraseMatchesTerm('employee salary', 'employee id')).toBe(false);
    expect(phraseMatchesTerm('satisfaction', 'satisfaction score')).toBe(true);
    expect(phraseMatchesTerm('id', 'order id')).toBe(false);
  });

  it('ignores concepts that share no word with the question (phrases are the user\'s words)', () => {
    const r = checkConceptCoverage([c('advertising spend', 'measure')], pack(), 'What is revenue by state?');
    expect(r.missing).toEqual([]);
    expect(r.ignored).toBe(1);
  });

  it('drops malformed concepts and duplicates', () => {
    const { concepts, ignored } = normalizeRequiredConcepts([
      { phrase: ' revenue ', kind: 'measure', mappedTo: '' },
      { phrase: 'revenue', kind: 'measure', mappedTo: null },
      { phrase: '', kind: 'measure' },
      { phrase: 'x', kind: 'nonsense' },
      null,
    ]);
    expect(concepts).toEqual([{ phrase: 'revenue', kind: 'measure', mappedTo: null }]);
    expect(ignored).toBe(3);
    expect(normalizeRequiredConcepts(undefined)).toEqual({ concepts: [], ignored: 0 });
  });

  it('with no pack every measure is missing', () => {
    expect(checkConceptCoverage([c('revenue', 'measure')], null).missing).toHaveLength(1);
  });

  it('unparseable dataset YAML still counts the dataset by name', () => {
    const p = pack();
    p.datasets[0].yaml = ': : not yaml [';
    const r = checkConceptCoverage([c('orders', 'entity')], p);
    expect(r.missing).toEqual([]);
  });
});

describe('no_matching_data refusal (DA3.1)', () => {
  const manyDatasets = () =>
    pack({
      datasets: Array.from({ length: 8 }, (_, i) => ({
        name: `ds_${i}`,
        source: `s.ds_${i}`,
        description: `Dataset ${i}`,
        yaml: '',
        role: i === 0 ? 'bridge' : 'candidate',
        matchedFields: [],
        score: i / 10,
        reasons: ['retrieved'],
        trimmed: false,
      })) as any,
    });

  it('builds the artifact with the reason code, the missing concepts and at most 5 related datasets', () => {
    const p = manyDatasets();
    const result = checkConceptCoverage([c('website visitors', 'measure')], p);
    const artifact = noMatchingDataArtifact(result, p);
    expect(artifact.reason).toBe(NO_MATCHING_DATA);
    expect(artifact.missingConcepts).toEqual(['website visitors']);
    expect(artifact.availableDatasets).toHaveLength(MAX_RELATED_DATASETS);
    // Candidates first, by score; the bridge comes last
    expect(artifact.availableDatasets).toEqual(['ds_7', 'ds_6', 'ds_5', 'ds_4', 'ds_3']);
    expect(relatedDatasets(p, 10).at(-1)?.name).toBe('ds_0');
  });

  it('writes the refusal in the user\'s words and lists the related data', () => {
    const p = pack();
    const artifact = noMatchingDataArtifact(checkConceptCoverage([c('loyalty program', 'entity')], p), p);
    const { narrative, caveats } = buildNoMatchingDataAnswer(artifact, p);
    expect(narrative).toContain('"loyalty program"');
    expect(narrative).toContain('No query was run');
    expect(narrative).toContain('- **orders**: Orders');
    expect(narrative).toContain('- **customers**: Customers who place orders');
    expect(caveats).toEqual(['The ontology has no data for "loyalty program"; no query was run.']);
  });

  it('records the check in metadata form, and a caveat only when it did not run', () => {
    const result = checkConceptCoverage([c('supplier', 'entity'), c('customers', 'entity')], pack());
    expect(conceptCoverageInfo(result)).toEqual({ checked: true, missing: ['supplier'] });
    expect(conceptCoverageCaveats({ checked: true, missing: [] })).toEqual([]);
    expect(conceptCoverageCaveats(null)).toEqual([]);
    expect(conceptCoverageCaveats({ checked: false, missing: [] })).toHaveLength(1);
  });
});

describe('business concepts in coverage (BO.13)', () => {
  const supplier = {
    name: 'Supplier',
    displayName: 'Supplier',
    description: 'A company we buy goods from.',
    synonyms: ['vendor'],
    status: 'none' as const,
    mapsTo: [],
    matchedBy: 'lexical' as const,
  };
  const client = { ...supplier, name: 'Customer', displayName: 'Customer', synonyms: ['client'], status: 'mapped' as const, mapsTo: ['customers'] };

  it('a phrase naming a concept with status none is missing and recorded as no data yet', () => {
    const p = pack({ concepts: [supplier] });
    const r = checkConceptCoverage([c('vendors', 'entity')], p);
    expect(r.missing.map((m) => m.phrase)).toEqual(['vendors']);
    expect(r.noDataYet).toEqual([{ phrase: 'vendors', concept: supplier }]);
    expect(conceptCoverageInfo(r)).toEqual({ checked: true, missing: ['vendors'], noDataYet: ['Supplier'] });
    const a = noMatchingDataArtifact(r, p);
    expect(a).toMatchObject({
      reason: NO_DATA_YET,
      detail: 'The business model defines Supplier, but no data is mapped to it yet.',
      missingConcepts: ['vendors'],
      concepts: [{ name: 'Supplier', displayName: 'Supplier', definition: 'A company we buy goods from.' }],
    });
    const answer = buildNoMatchingDataAnswer(a, p);
    expect(answer.narrative).toContain('The business model defines Supplier, but no data is mapped to it yet.');
    expect(answer.narrative).toContain('**Supplier** (business model): A company we buy goods from.');
    expect(answer.caveats).toEqual(noDataYetCaveats(a));
  });

  it('one missing concept with no data and one that matches nothing: no_matching_data that still names the concept', () => {
    const p = pack({ concepts: [supplier] });
    const a = noMatchingDataArtifact(checkConceptCoverage([c('suppliers', 'entity'), c('warehouses', 'entity')], p), p);
    expect(a.reason).toBe(NO_MATCHING_DATA);
    expect(a.concepts?.map((x) => x.name)).toEqual(['Supplier']);
    const answer = buildNoMatchingDataAnswer(a, p);
    expect(answer.caveats).toHaveLength(2);
    expect(answer.narrative).toContain('"warehouses"');
    expect(answer.narrative).toContain('The business model defines Supplier');
  });

  it('a mapped concept whose dataset is in the pack covers its synonyms', () => {
    const r = checkConceptCoverage([c('clients', 'entity')], pack({ concepts: [client] }));
    expect(r.covered).toEqual([expect.objectContaining({ phrase: 'clients', coveredBy: 'concept', object: 'customers' })]);
    expect(r.missing).toEqual([]);
  });

  it('a definition question is covered by any matched concept, whatever its status', () => {
    const r = checkConceptCoverage([c('suppliers', 'entity')], pack({ concepts: [supplier] }), undefined, { definitionsOnly: true });
    expect(r.covered).toEqual([expect.objectContaining({ coveredBy: 'concept', object: 'Supplier' })]);
    expect(r.missing).toEqual([]);
  });

  it('without concepts in the pack (switch off) the result is unchanged', () => {
    const r = checkConceptCoverage([c('vendors', 'entity')], pack());
    expect(r.noDataYet).toBeUndefined();
    expect(noMatchingDataArtifact(r, pack())).not.toHaveProperty('concepts');
  });
});
