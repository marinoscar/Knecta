import type { ConceptCoverageResult } from '../utils/concept-coverage';
import type { RequiredConcept } from '../types';
import { attribute, CLIENT_NAMES, SUPPLIER_NAMES } from './partial-answer.fixture';
import { dataGapsOf, decidePartialAnswer, gapRefusal, gapsOf, leftOutSentences, type NeededGap, type PartialAnswer, usesLeftOut } from './partial-answer';

const item = (phrase: string, kind: RequiredConcept['kind'] = 'attribute', over: Partial<RequiredConcept> = {}): RequiredConcept => ({ phrase, kind, mappedTo: null, ...over });
const names = (phrase: string, kind: RequiredConcept['kind'], question: string, concepts = [CLIENT_NAMES, SUPPLIER_NAMES]) =>
  gapsOf([item(phrase, kind)], question, concepts).map((g) => g.gap.name);

describe('gapsOf (BF.6, #1233)', () => {
  it('names the attribute, with its title and definition', () => {
    expect(dataGapsOf(gapsOf([item('risk level')], 'List the suppliers with their risk level', [SUPPLIER_NAMES]))).toEqual([
      { kind: 'attribute', name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: 'How likely a supplier is to fail.' },
    ]);
  });

  it('finds a link by another name, and says that it is one', () => {
    expect(gapsOf([item('advisor')], 'Clients with their advisor', [CLIENT_NAMES])[0].gap).toMatchObject({ kind: 'relationship', name: 'Client.advised_by', displayName: 'Client is advised by Employee' });
  });

  it('finds the attribute inside a filter that says its value', () => {
    expect(names('high risk level', 'filter_value', 'Suppliers with a high risk level')).toEqual(['Supplier.risk_level']);
    expect(names('high risk level', 'attribute', 'Suppliers with a high risk level')).toEqual([]);
  });

  it('takes the attribute of the concept the question names', () => {
    expect(names('status', 'attribute', 'Show the status of each supplier')).toEqual(['Supplier.has_status']);
    expect(names('status', 'attribute', 'Show the status of each vendor')).toEqual(['Supplier.has_status']);
    expect(names('status', 'attribute', 'Show the status')).toEqual(['Client.has_status', 'Supplier.has_status']);
  });

  it.each([
    ['has data', 'email', 'attribute', 'The email of each client'],
    ['is not in the business model', 'favourite colour', 'attribute', 'The favourite colour of each client'],
    ['is only a value', 'platinum', 'filter_value', 'Platinum clients'],
    ['is a word that fits everything', 'number', 'attribute', 'The number of each client'],
  ])('is silent when the phrase %s', (_why, phrase, kind, question) => {
    expect(names(phrase, kind as RequiredConcept['kind'], question)).toEqual([]);
  });

  it('is silent when one of the attributes it may mean has data, and for a calculated one', () => {
    const mapped = { ...SUPPLIER_NAMES, attributes: [attribute('Supplier.has_status', 'Status', { status: 'mapped' })] };
    expect(names('status', 'attribute', 'Show the status', [CLIENT_NAMES, mapped])).toEqual([]);
    const calculated = { ...SUPPLIER_NAMES, attributes: [attribute('Supplier.score', 'Score', { status: null })] };
    expect(names('score', 'attribute', 'The score of each supplier', [calculated])).toEqual([]);
  });

  it('is silent when more than three concepts have the attribute and the question names none', () => {
    const many = ['A1', 'B1', 'C1', 'D1'].map((key) => ({ key, title: key, names: [key], attributes: [attribute(`${key}.grade`, 'Grade')] }));
    expect(names('grade', 'attribute', 'Show the grade', many)).toEqual([]);
    expect(names('grade', 'attribute', 'Show the grade', many.slice(0, 3))).toHaveLength(3);
  });

  it('is silent without a business model', () => {
    expect(names('risk level', 'attribute', 'Suppliers by risk level', [])).toEqual([]);
  });

  it('cuts a long definition', () => {
    const long = { ...SUPPLIER_NAMES, attributes: [attribute('Supplier.risk_level', 'Risk level', { definition: 'x'.repeat(900) })] };
    expect(gapsOf([item('risk level')], 'risk level of suppliers', [long])[0].gap.definition).toHaveLength(600);
  });
});

const RISK: NeededGap = {
  phrase: 'risk level',
  kind: 'attribute',
  gap: { kind: 'attribute', name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: null },
};
type Coverage = Pick<ConceptCoverageResult, 'covered' | 'missing' | 'unresolved'>;
const coverage = (over: Partial<Coverage> = {}): Coverage => ({
  covered: [{ phrase: 'suppliers', kind: 'entity', object: 'suppliers' }] as unknown as Coverage['covered'],
  missing: [],
  unresolved: [item('risk level')] as Coverage['unresolved'],
  ...over,
});
const QUESTION = 'List the suppliers with their city and risk level';
const extra = [item('risk level', 'attribute', { essential: false })];

describe('decidePartialAnswer: the one decision of mode on', () => {
  it('leaves a question without gaps as it is', () => {
    expect(decidePartialAnswer(extra, coverage(), [], QUESTION)).toEqual({ kind: 'as_today' });
  });

  it('answers the rest without an extra column', () => {
    expect(decidePartialAnswer(extra, coverage(), [RISK], QUESTION)).toEqual({
      kind: 'answer_the_rest',
      partial: { gaps: [{ ...RISK.gap, leftOut: 'column' }], phrases: ['risk level'], known: ['suppliers'] },
    });
  });

  it('knows a filter: by its kind, or by a value said beside the attribute', () => {
    const filter = { ...RISK, phrase: 'high risk level', kind: 'filter_value' as const };
    expect(decidePartialAnswer([item('high risk level', 'filter_value', { essential: false })], coverage(), [filter], 'Suppliers with a high risk level')).toMatchObject({
      partial: { gaps: [{ leftOut: 'filter' }] },
    });
    const beside = coverage({ unresolved: [item('risk level'), item('high', 'filter_value')] as Coverage['unresolved'] });
    expect(decidePartialAnswer(extra, beside, [RISK], 'Suppliers whose risk level is high')).toMatchObject({
      partial: { gaps: [{ leftOut: 'filter' }], phrases: ['risk level', 'high'] },
    });
    const elsewhere = coverage({ unresolved: [item('risk level'), item('Cartago', 'filter_value')] as Coverage['unresolved'] });
    expect(decidePartialAnswer(extra, elsewhere, [RISK], 'Suppliers from the city of Cartago, with their name, phone and risk level')).toMatchObject({
      partial: { gaps: [{ leftOut: 'column' }], phrases: ['risk level'] },
    });
  });

  it.each<[string, unknown, Coverage]>([
    ['it is essential', [item('risk level', 'attribute', { essential: true })], coverage()],
    ['the mark is missing', [item('risk level')], coverage()],
    ['the mark is not a boolean', [{ ...item('risk level'), essential: 'false' }], coverage()],
    ['two entries disagree', [...extra, item('Risk level', 'attribute', { essential: true })], coverage()],
    ['there is no list', null, coverage()],
    ['a measure is missing', extra, coverage({ missing: [item('spend', 'measure')] as Coverage['missing'] })],
    ['nothing asked has data', extra, coverage({ covered: [] })],
    ['only an attribute has data', extra, coverage({ covered: [{ phrase: 'city', kind: 'attribute', object: 'suppliers.city' }] as unknown as Coverage['covered'] })],
    ['what has data was only taken for granted', extra, coverage({ covered: [{ phrase: 'suppliers', kind: 'entity', object: null }] as unknown as Coverage['covered'] })],
  ])('refuses the whole question when %s', (_why, list, c) => {
    expect(decidePartialAnswer(list, c, [RISK], QUESTION)).toEqual({ kind: 'refuse', gaps: [RISK.gap] });
  });

  it('refuses when one of two gaps is essential', () => {
    const tier = { ...RISK, phrase: 'tier', gap: { ...RISK.gap, name: 'Supplier.tier', displayName: 'Supplier · Tier' } };
    expect(decidePartialAnswer([...extra, item('tier', 'attribute', { essential: true })], coverage(), [RISK, tier], QUESTION).kind).toBe('refuse');
  });
});

const partial = (over: Partial<PartialAnswer> = {}): PartialAnswer => ({
  gaps: [{ ...RISK.gap, leftOut: 'column' }],
  phrases: ['risk level'],
  known: ['suppliers', 'city', 'credit rating'],
  ...over,
});

const ADVISED = gapsOf([item('advisor')], 'Clients with their advisor', [CLIENT_NAMES])[0].gap;

describe('what the answer says', () => {
  it('says what is not shown and what is not filtered, filters first', () => {
    expect(leftOutSentences(partial())).toEqual(['The risk level is not shown: it has no data yet.']);
    const both = partial({ gaps: [{ ...RISK.gap, leftOut: 'column' }, { ...RISK.gap, displayName: 'Supplier · VAT status', leftOut: 'filter' }] });
    expect(leftOutSentences(both)).toEqual([
      'This list is not filtered by VAT status: it has no data yet.',
      'The risk level is not shown: it has no data yet.',
    ]);
    expect(leftOutSentences(null)).toEqual([]);
  });

  it('names a link with its sentence', () => {
    expect(leftOutSentences(partial({ gaps: [{ ...ADVISED, leftOut: 'column' }] }))).toEqual(['"Client is advised by Employee" is not shown: it has no data yet.']);
  });

  it('refuses with the business definition, and says when a query ran', () => {
    const refusal = gapRefusal([RISK.gap], ['risk level'], null);
    expect(refusal).toMatchObject({
      reason: 'no_data_yet',
      missingConcepts: ['risk level'],
      concepts: [{ name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: null }],
    });
    expect(refusal).not.toHaveProperty('queriesRan');
    expect(gapRefusal([RISK.gap], ['risk level'], null, true).queriesRan).toBe(true);
  });
});

describe('usesLeftOut: nothing stands for what was left out', () => {
  const check = (over: Partial<Parameters<typeof usesLeftOut>[0]>, p = partial(), question = QUESTION) =>
    usesLeftOut({ statements: [], columns: [], assumptions: [], ...over }, p, question);
  const filter = partial({ gaps: [{ ...RISK.gap, leftOut: 'filter' }], phrases: ['high risk level'] });

  it.each([
    ['an output column', { columns: ['name', 'risk_level'] }],
    ['an alias', { statements: ['SELECT s.name, s.credit_rating AS "Risk Level" FROM suppliers s'] }],
    ['a placeholder column', { statements: ['SELECT s.name, NULL AS risk_level FROM suppliers s'] }],
    ['an assumption that replaces it', { assumptions: ['Used the credit rating as the risk level'] }],
    ['an assumption that replaces it in other words', { assumptions: ['Risk level is not available, so credit rating was used instead'] }],
  ])('sees %s', (_what, over) => expect(check(over)).toBe(true));

  it('sees a link by its key and by the words of the question, not by its concepts', () => {
    const link = partial({ gaps: [{ ...ADVISED, leftOut: 'column' }], phrases: ['advisor'], known: ['clients'] });
    expect(check({ columns: ['advised_by'] }, link)).toBe(true);
    expect(check({ statements: ['SELECT c.name, c.owner AS advisor FROM clients c'] }, link)).toBe(true);
    expect(check({ columns: ['client', 'employee_count'] }, link)).toBe(false);
  });

  it('sees a filter on the value the question gave', () => {
    const sql = (value: string) => [`SELECT s.name FROM suppliers s WHERE s.credit_rating = '${value}'`];
    expect(check({ statements: sql('High') }, filter, 'Suppliers with a high risk level')).toBe(true);
    // A value of the question that is matched to nothing is not trusted either
    expect(check({ statements: sql('high') }, partial(), 'Suppliers whose risk level is high')).toBe(true);
  });

  it.each([
    ['other columns', { columns: ['name', 'city'], statements: ["SELECT s.name, s.city AS city FROM suppliers s WHERE s.since >= DATE '2026-01-01'"] }],
    ['a value that has data', { statements: ["SELECT s.name FROM suppliers s WHERE s.kind = 'credit rating'"] }],
    ['a format or a constant of the statement', { statements: ["SELECT TO_CHAR(s.since, 'YYYY-MM') AS month, 'Total' AS label FROM suppliers s"] }],
    ['an assumption that it is left out', { assumptions: ['Risk level is left out: no data', 'Cities are the billing cities'] }],
  ])('accepts %s', (_what, over) => expect(check(over)).toBe(false));
});
