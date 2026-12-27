import * as lexical from '../../../ontologies/grounding/lexical';
import type { ConceptCoverageResult } from '../utils/concept-coverage';
import type { RequiredConcept } from '../types';
import { attribute, CLIENT_NAMES, SUPPLIER_NAMES } from './partial-answer.fixture';
import {
  askedText,
  dataGapsOf,
  decidePartialAnswer,
  gapRefusal,
  leftOutSentences,
  matchAttributes,
  matchingAttributes,
  mergedConcepts,
  mergedCoverage,
  type NeededGap,
  type PartialAnswer,
  unmatchedRefusal,
  usesLeftOut,
  wantsData,
} from './partial-answer';

/** As it is, but open to a spy. */
jest.mock('../../../ontologies/grounding/lexical', () => ({ __esModule: true, ...jest.requireActual('../../../ontologies/grounding/lexical') }));

const item = (phrase: string, kind: RequiredConcept['kind'] = 'attribute', over: Partial<RequiredConcept> = {}): RequiredConcept => ({ phrase, kind, mappedTo: null, ...over });
const gapsOf = (...args: Parameters<typeof matchAttributes>) => matchAttributes(...args).gaps;
const names = (phrase: string, kind: RequiredConcept['kind'], question: string, concepts = [CLIENT_NAMES, SUPPLIER_NAMES]) =>
  gapsOf([item(phrase, kind)], question, concepts).map((g) => g.gap.name);

describe('matchAttributes (BF.6, #1233)', () => {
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
    // Listed as an attribute it says the same
    expect(names('high risk level', 'attribute', 'Suppliers with a high risk level')).toEqual(['Supplier.risk_level']);
    expect(names('high risk', 'attribute', 'Suppliers with high risk')).toEqual(['Supplier.risk_level']);
    expect(names('advisor phone', 'attribute', 'Clients with their advisor phone')).toEqual([]);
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
    const many = ['A1', 'B1', 'C1', 'D1'].map((key) => ({ key, title: key, names: [key], fields: [], attributes: [attribute(`${key}.grade`, 'Grade')] }));
    expect(names('grade', 'attribute', 'Show the grade', many)).toEqual([]);
    expect(names('grade', 'attribute', 'Show the grade', many.slice(0, 3))).toHaveLength(3);
  });

  describe('a filter names an attribute only with its whole name', () => {
    const supplier = (...titles: string[]) => [{ ...SUPPLIER_NAMES, attributes: titles.map((t) => attribute(`Supplier.${t}`, t)) }];
    const ask = (phrase: string, question: string, ...titles: string[]) => names(phrase, 'filter_value', question, supplier(...titles));

    it.each([
      ['active', 'List active suppliers', 'Active since'],
      ['preferred', 'List preferred suppliers', 'Preferred currency'],
      ['contract', 'Suppliers with a contract', 'Contract end date'],
      ['level', 'Suppliers on a level', 'Risk level'],
    ])('"%s" in "%s" is not "%s"', (phrase, question, title) => expect(ask(phrase, question, title)).toEqual([]));

    it.each([
      ['high risk', 'Which suppliers are high risk?', 'Risk level'],
      ['riesgo alto', 'List the supplier list with riesgo alto', 'Nivel de riesgo'],
      ['riesgo crítico', 'supplier con riesgo crítico', 'Clasificación de riesgo'],
      ['severe risk', 'suppliers at severe risk', 'Risk category'],
    ])('but its generic word may be missing: "%s" in "%s" is "%s"', (phrase, question, title) =>
      expect(ask(phrase, question, title)).toEqual([`Supplier.${title}`]));

    it.each([
      ['credit card', 'Suppliers that pay by credit card', 'Credit rating'],
      ['cancelled orders', 'Suppliers with cancelled orders', 'Order type'],
      ['annual contract', 'Suppliers with an annual contract', 'Contract type'],
      ['delayed shipping', 'Suppliers with delayed shipping', 'Shipping class'],
      ['active', 'List active suppliers', 'Active status'],
      ['top supplier', 'Revenue of the top supplier', 'Supplier rank'],
      ['high risk country', 'Suppliers in a high risk country', 'Risk level'],
    ])('only beside a word for a level: "%s" in "%s" is not "%s"', (phrase, question, title) => {
      expect(ask(phrase, question, title)).toEqual([]);
      // One word of a name is enough for an attribute that the question asks to see
      if (phrase !== 'active') expect(names(phrase, 'attribute', question, supplier(title))).toEqual([]);
    });

    it('not when two attributes fit, the question names no concept, or the rest is the concept itself', () => {
      expect(ask('high risk', 'Which suppliers are high risk?', 'Risk level', 'Risk category')).toEqual([]);
      expect(ask('high risk', 'Which are high risk?', 'Risk level')).toEqual([]);
      expect(ask('supplier', 'Which clients have a supplier?', 'Supplier type')).toEqual([]);
      expect(matchAttributes([item('high risk', 'filter_value')], 'Which suppliers are high risk?', supplier('Risk level', 'Risk category')).uncertain).toEqual(['high risk']);
    });
  });

  it('is not sure of an attribute whose field only the context pack left out', () => {
    const withField = { ...SUPPLIER_NAMES, fields: ['id', 'Risk Level'] };
    expect(matchAttributes([item('risk level')], 'risk level of suppliers', [withField])).toEqual({ gaps: [], uncertain: ['risk level'] });
  });

  it('is silent without a business model', () => {
    expect(names('risk level', 'attribute', 'Suppliers by risk level', [])).toEqual([]);
  });

  it('cuts a long definition', () => {
    const long = { ...SUPPLIER_NAMES, attributes: [attribute('Supplier.risk_level', 'Risk level', { definition: 'x'.repeat(900) })] };
    expect(gapsOf([item('risk level')], 'risk level of suppliers', [long])[0].gap.definition).toHaveLength(600);
  });
});

describe('matchAttributes at the largest size one answer looks up', () => {
  const ITEMS = 10;
  const concepts = Array.from({ length: 200 }, (_, i) => ({
    key: `E${i}`,
    title: `Entity ${i}`,
    names: [`Entity ${i}`, `Thing ${i}`],
    fields: Array.from({ length: 40 }, (_f, j) => `field_${j}`),
    attributes: Array.from({ length: 15 }, (_a, j) => attribute(`E${i}.a${j}`, `Risk level ${j}`, { names: [`Risk level ${j}`, `measure ${i} ${j}`] })),
  }));
  const items = (n: number) => Array.from({ length: n }, (_, i) => item(`high risk level ${i}`, i % 2 ? 'attribute' : 'filter_value'));
  const splits = (n: number) => {
    const spies = [jest.spyOn(lexical, 'questionTerms'), jest.spyOn(lexical, 'tokenize')];
    matchAttributes(items(n), 'entities with a high risk level 3', concepts);
    const count = spies.reduce((sum, s) => sum + s.mock.calls.length, 0);
    spies.forEach((s) => s.mockRestore());
    return count;
  };

  it('splits each name once, however many items there are', () => {
    const NAMES = 200 * 2 + 200 * 15 * 2;
    const [one, all] = [splits(1), splits(ITEMS)];
    expect(one).toBeLessThan(NAMES + 50);
    expect(all - one).toBeLessThan(ITEMS * 5);
  });

  it('is done in many short steps, with the same result', () => {
    const steps = matchingAttributes(items(ITEMS), 'entities with a high risk level 3', concepts);
    let count = 0;
    let step = steps.next();
    while (!step.done) {
      count += 1;
      step = steps.next();
    }
    expect(count).toBeGreaterThan(ITEMS);
    expect(step.value).toEqual(matchAttributes(items(ITEMS), 'entities with a high risk level 3', concepts));
  });
});

const RISK: NeededGap = {
  phrase: 'risk level',
  kind: 'attribute',
  gap: { kind: 'attribute', name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: null },
};
type Coverage = Pick<ConceptCoverageResult, 'covered' | 'missing' | 'unresolved'>;
const matched = (...gaps: NeededGap[]) => ({ gaps, uncertain: [] as string[] });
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
    expect(decidePartialAnswer([], coverage({ unresolved: [] }), matched(), QUESTION)).toEqual({ kind: 'as_today' });
  });

  it('answers the rest without an extra column', () => {
    expect(decidePartialAnswer(extra, coverage(), matched(RISK), QUESTION)).toEqual({
      kind: 'answer_the_rest',
      partial: { gaps: [{ ...RISK.gap, leftOut: 'column' }], phrases: ['risk level'], known: ['suppliers'], things: ['suppliers'], asked: QUESTION },
    });
  });

  it('knows a filter: by its kind, or by a value said beside the attribute', () => {
    const filter = { ...RISK, phrase: 'high risk level', kind: 'filter_value' as const };
    expect(decidePartialAnswer([item('high risk level', 'filter_value', { essential: false })], coverage(), matched(filter), 'Suppliers with a high risk level')).toMatchObject({
      partial: { gaps: [{ leftOut: 'filter' }] },
    });
    const beside = coverage({ unresolved: [item('risk level'), item('high', 'filter_value')] as Coverage['unresolved'] });
    expect(decidePartialAnswer(extra, beside, matched(RISK), 'Suppliers whose risk level is high')).toMatchObject({
      partial: { gaps: [{ leftOut: 'filter' }], phrases: ['risk level', 'high'] },
    });
  });

  it('a value is about something else only when its own words say so', () => {
    const asked = 'Suppliers in Cartago city, with their name, phone and risk level';
    const city = { phrase: 'city', kind: 'attribute', object: 'suppliers.city' };
    const own = coverage({ covered: [...coverage().covered, city, { phrase: 'Cartago city', kind: 'filter_value', object: 'suppliers.city' }] as unknown as Coverage['covered'] });
    expect(decidePartialAnswer(extra, own, matched(RISK), asked)).toMatchObject({ partial: { gaps: [{ leftOut: 'column' }], phrases: ['risk level'], known: ['suppliers', 'city', 'Cartago city'] } });
    // Alone, without data: it may be a value of the attribute that is left out
    const alone = coverage({ unresolved: [item('risk level'), item('Cartago', 'filter_value')] as Coverage['unresolved'] });
    expect(decidePartialAnswer(extra, alone, matched(RISK), asked)).toMatchObject({ partial: { gaps: [{ leftOut: 'filter' }], phrases: ['risk level'], doubtful: ['Cartago'] } });
    // Alone, with data: refused
    const stored = coverage({ covered: [...coverage().covered, { phrase: 'Cartago', kind: 'filter_value', object: 'suppliers.city' }] as unknown as Coverage['covered'] });
    expect(decidePartialAnswer(extra, stored, matched(RISK), asked)).toEqual({ kind: 'refuse', gaps: [RISK.gap] });
  });

  it('is a filter when the question does not say the name as an attribute has it', () => {
    for (const phrase of ['risk', 'risk level']) {
      const list = [item(phrase, 'attribute', { essential: false })];
      const c = coverage({ unresolved: [item(phrase)] as Coverage['unresolved'] });
      expect(decidePartialAnswer(list, c, matched({ ...RISK, phrase }), 'Spend of suppliers at risk')).toMatchObject({ partial: { gaps: [{ leftOut: 'filter' }] } });
    }
  });

  it('a period is about the time of the data, unless the attribute is a date itself', () => {
    const asked = 'Spend of suppliers in 2025, with their risk level';
    const year = coverage({ unresolved: [item('risk level'), item('2025', 'filter_value')] as Coverage['unresolved'] });
    expect(decidePartialAnswer(extra, year, matched(RISK), asked)).toMatchObject({ partial: { gaps: [{ leftOut: 'column' }] } });
    const end: NeededGap = { ...RISK, phrase: 'contract end date', gap: { ...RISK.gap, name: 'Supplier.end', displayName: 'Supplier · Contract end date' } };
    const list = [item('contract end date', 'attribute', { essential: false })];
    const c = coverage({ unresolved: [item('contract end date')] as Coverage['unresolved'] });
    expect(decidePartialAnswer(list, c, matched(end), 'Suppliers whose contract end date is in 2025').kind).toBe('refuse');
    expect(decidePartialAnswer(list, c, matched(end), 'Suppliers with their contract end date').kind).toBe('answer_the_rest');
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
    expect(decidePartialAnswer(list, c, matched(RISK), QUESTION)).toEqual({ kind: 'refuse', gaps: [RISK.gap] });
  });

  it('refuses when one of two gaps is essential', () => {
    const tier = { ...RISK, phrase: 'tier', gap: { ...RISK.gap, name: 'Supplier.tier', displayName: 'Supplier · Tier' } };
    expect(decidePartialAnswer([...extra, item('tier', 'attribute', { essential: true })], coverage(), matched(RISK, tier), QUESTION).kind).toBe('refuse');
  });
});

describe('nothing is left out without a word', () => {
  const colour = item('favourite colour', 'attribute', { essential: false } as object);
  const decide = (c: RequiredConcept, read: Parameters<typeof decidePartialAnswer>[2], covered: Partial<Coverage> = {}) =>
    decidePartialAnswer([c], coverage({ unresolved: [c] as Coverage['unresolved'], ...covered }), read, QUESTION);
  const refused = (...phrases: string[]) => ({ kind: 'refuse_unmatched', phrases });

  it('refuses an extra that code cannot name: not in the business model, not certain, or not read', () => {
    expect(decide(colour, matched())).toEqual(refused('favourite colour'));
    expect(decide(colour, { gaps: [], uncertain: ['favourite colour'] })).toEqual(refused('favourite colour'));
    expect(decide(colour, null)).toEqual(refused('favourite colour'));
  });

  it('refuses one the model found no data for, although the data has it', () => {
    const covered = [...coverage().covered, { ...colour, coveredBy: 'term', object: 'suppliers.colour' }] as Coverage['covered'];
    expect(decide(colour, matched(), { unresolved: [], covered })).toEqual(refused('favourite colour'));
    const mapped = { ...colour, mappedTo: 'suppliers.colour' };
    expect(decide(mapped, matched(), { unresolved: [], covered })).toEqual({ kind: 'as_today' });
  });

  it('treats an essential one, and one without a mark, as today: the models do not leave it out', () => {
    for (const essential of [true, undefined]) expect(decide({ ...colour, essential } as RequiredConcept, matched())).toEqual({ kind: 'as_today' });
  });

  it('treats a value alone as today, also unread; a filter that says an attribute is refused', () => {
    const gold = item('gold', 'filter_value', { essential: false } as object);
    for (const read of [matched(), null]) expect(decide(gold, read)).toEqual({ kind: 'as_today' });
    const high = item('high risk', 'filter_value', { essential: false } as object);
    expect(decide(high, matched())).toEqual({ kind: 'as_today' });
    expect(decide(high, { gaps: [], uncertain: ['high risk'] })).toEqual(refused('high risk'));
    expect(decide(high, null)).toEqual(refused('high risk'));
  });

  it('a period is left out only when the query keeps to it, or is not written yet', () => {
    const month = item('last month', 'attribute', { essential: false } as object);
    const run = (dated: boolean | null, c = month) => decidePartialAnswer([c], coverage({ unresolved: [] }), matched(), 'Spend of suppliers last month', [], dated);
    expect(run(true)).toEqual({ kind: 'as_today' });
    expect(run(null)).toEqual({ kind: 'as_today' });
    expect(run(false)).toEqual(refused('last month'));
    // Listed as a value too
    expect(run(false, { ...month, kind: 'filter_value' })).toEqual(refused('last month'));
    // One the model keeps is as today
    expect(run(false, { ...month, essential: true } as RequiredConcept)).toEqual({ kind: 'as_today' });
  });

  it('refuses one in words that are not the question\'s: the coverage check passes over it', () => {
    const list = [colour] as RequiredConcept[];
    const passedOver = mergedCoverage([list, undefined], null, QUESTION);
    expect(passedOver.unresolved).toEqual([]);
    expect(decidePartialAnswer(list, passedOver, matched(), QUESTION)).toEqual(refused('favourite colour'));
  });

  it('says "not filtered" when a value without data is somewhere else in the question', () => {
    const c = coverage({ unresolved: [item('risk level'), item('high')] as Coverage['unresolved'] });
    c.unresolved[1].kind = 'filter_value';
    const asked = 'List the suppliers with a city and a risk level that must for now be high';
    expect(decidePartialAnswer([...extra, item('high', 'filter_value', { essential: false } as object)], c, matched(RISK), asked)).toMatchObject({ kind: 'answer_the_rest', partial: { gaps: [{ leftOut: 'filter' }] } });
  });

  it('names what has no data too when another extra cannot be matched', () => {
    const both = coverage({ unresolved: [item('risk level'), colour] as Coverage['unresolved'] });
    expect(decidePartialAnswer([...extra, colour], both, matched(RISK), QUESTION)).toEqual(refused('favourite colour', 'risk level'));
  });

  it('says that it was not matched, not that there is no data', () => {
    expect(unmatchedRefusal(['favourite colour'], null)).toMatchObject({ reason: 'no_matching_data', missingConcepts: ['favourite colour'], unmatched: true });
  });
});

describe('the lists of the Router and the Planner', () => {
  const pack = { datasets: [{ name: 'suppliers', yaml: 'name: suppliers\nfields:\n  - name: city', description: '' }], metrics: [], relationships: [], valueMatches: [], retrieval: [] } as any;
  const main = item('suppliers', 'entity', { mappedTo: 'suppliers' });
  const mark = (phrase: string, essential: boolean) => item(phrase, 'attribute', { essential } as object);
  const over = (router: unknown, planner: unknown) => {
    const lists = [router, planner];
    const c = mergedCoverage(lists, pack, 'List the suppliers with their risk level and grade');
    const grade = { ...RISK, phrase: 'grade', gap: { ...RISK.gap, name: 'Supplier.grade', displayName: 'Supplier · Grade' } };
    const gaps = [RISK, grade].filter((g) => c.unresolved.some((u) => u.phrase === g.phrase));
    return decidePartialAnswer(mergedConcepts(...lists), c, matched(...gaps), QUESTION);
  };

  it('keeps an item only one of them lists', () => {
    const both = over([main, mark('risk level', false)], [main, mark('grade', false)]);
    expect(both).toMatchObject({ kind: 'answer_the_rest', partial: { phrases: ['risk level', 'grade'], gaps: [{ name: 'Supplier.risk_level' }, { name: 'Supplier.grade' }] } });
    expect(over([main, mark('risk level', false)], undefined).kind).toBe('answer_the_rest');
    expect(over(null, [main, mark('risk level', false)]).kind).toBe('answer_the_rest');
  });

  it('refuses when one of them says that it is essential', () => {
    expect(over([main, mark('risk level', false)], [main, mark('risk level', true)]).kind).toBe('refuse');
    expect(over([main, mark('risk level', true)], [main, mark('grade', false)]).kind).toBe('refuse');
  });

  it('looks in the turns before only for an item whose words are not in the question', () => {
    expect(askedText([mark('risk level', false)], 'and for 2025?', 'Question: List the risk level\nResult: 5 rows\n\nUser: List the risk level\n\nAssistant: VIP')).toBe('and for 2025?\nList the risk level');
    expect(askedText([mark('risk level', false)], 'the risk level', 'User: before')).toBe('the risk level');
    expect(askedText([mark('risk level', false)], 'and for 2025?', '')).toBe('and for 2025?');
  });
});

describe('wantsData: the same rule for the record and for mode on', () => {
  it.each<[string, Parameters<typeof wantsData>[0], boolean]>([
    ['a simple question', { plan: { complexity: 'simple' }, routing: { tier: 'simple' } }, true],
    ['a question on its way to the Planner', { plan: null, routing: { tier: 'analytical' } }, true],
    ['a plan without a Router', { plan: { complexity: 'analytical' }, routing: null }, true],
    ['a definition', { plan: { complexity: 'information' }, routing: { tier: 'information' } }, false],
    ['a definition that is refused', { plan: { complexity: 'simple' }, routing: { tier: 'information' } }, false],
    ['a definition the Planner sees', { plan: { complexity: 'information' }, routing: { tier: 'analytical' } }, false],
    ['a talk', { plan: { complexity: 'conversational' }, routing: { tier: 'conversational' } }, false],
    ['a question back', { plan: { complexity: 'simple', shouldClarify: true }, routing: null }, false],
    ['nothing known', { plan: null, routing: null }, false],
  ])('%s: %#', (_what, state, expected) => expect(wantsData(state)).toBe(expected));
});

const partial = (over: Partial<PartialAnswer> = {}): PartialAnswer => ({
  gaps: [{ ...RISK.gap, leftOut: 'column' }],
  phrases: ['risk level'],
  known: ['suppliers', 'city', 'credit rating'],
  things: ['suppliers', 'city'],
  asked: QUESTION,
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

  it('says both of an attribute that was asked for and that a value may filter', () => {
    const both = { ...RISK.gap, leftOut: 'filter' as const, notShown: true as const };
    expect(leftOutSentences(partial({ gaps: [both] }))).toEqual(['The risk level is not shown, and this list is not filtered by it: it has no data yet.']);
    expect(leftOutSentences(partial({ gaps: [{ ...ADVISED, leftOut: 'filter', notShown: true }] }))).toEqual([
      '"Client is advised by Employee" is not shown, and this list is not filtered by it: it has no data yet.',
    ]);
  });

  it.each<[string, string, Array<[string, RequiredConcept['kind']]>, boolean]>([
    ['Suppliers in Cartago, with their risk level', 'risk level', [['Cartago', 'filter_value']], true],
    ['Suppliers with a high risk level, and show the risk level', 'risk level', [['high', 'filter_value']], true],
    ['Suppliers whose risk level is high', 'risk level', [['high', 'filter_value']], false],
    ['Which suppliers are high risk?', 'risk level', [['high', 'filter_value']], false],
    ['Suppliers at risk', 'risk level', [], false],
  ])('"%s": %#', (asked, phrase, values, shown) => {
    const c = coverage({ unresolved: [item(phrase), ...values.map(([p, k]) => item(p, k))] as Coverage['unresolved'] });
    const decision = decidePartialAnswer(extra, c, matched(RISK), asked) as { partial: PartialAnswer };
    expect(decision.partial.gaps[0].leftOut).toBe('filter');
    expect(decision.partial.gaps[0].notShown).toBe(shown || undefined);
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
    usesLeftOut({ statements: [], columns: [], assumptions: [], ...over }, { ...p, asked: question });
  const filter = partial({ gaps: [{ ...RISK.gap, leftOut: 'filter' }], phrases: ['high risk level'] });

  it.each([
    ['an output column', { columns: ['name', 'risk_level'] }],
    ['an alias', { statements: ['SELECT s.name, s.credit_rating AS "Risk Level" FROM suppliers s'] }],
    ['a placeholder column', { statements: ['SELECT s.name, NULL AS risk_level FROM suppliers s'] }],
    ['an assumption that replaces it', { assumptions: ['Used the credit rating as the risk level'] }],
    ['an assumption that replaces it in other words', { assumptions: ['Risk level is not available, so credit rating was used instead'] }],
  ])('sees %s', (_what, over) => expect(check(over)).toBe(true));

  it.each(['risk', 'risk_rating', 'risk_score', 'riskiness', 'risk_band', 'level', 'Risk'])('sees a column under a name like it: %s', (name) => {
    expect(check({ columns: ['name', name] })).toBe(true);
    expect(check({ statements: [`SELECT s.name, s.x AS "${name}" FROM suppliers s`] })).toBe(true);
  });

  it('but not a column of something else the question names', () => {
    const type = partial({ gaps: [{ ...RISK.gap, name: 'Supplier.contract_type', displayName: 'Supplier · Contract type', leftOut: 'column' }], phrases: ['contract type'], known: ['suppliers', 'contracts', 'category'] });
    for (const name of ['contract_count', 'contract_id', 'contracts', 'category', 'city', 'revenue']) expect(check({ columns: [name] }, type)).toBe(false);
    for (const name of ['contract_kind', 'type', 'contract_type']) expect(check({ columns: [name] }, type)).toBe(true);
  });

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
