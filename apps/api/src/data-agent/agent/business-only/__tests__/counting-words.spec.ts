import type { ConceptDocument } from '../../../../ontologies/business/business.types';
import { itemTitle, matchNeeds, matchWords } from '../match';
import { readTerms } from '../terms';
import { ask, attribute, entity, needs } from './purchasing.fixture';

/**
 * A question names an attribute only with a word the name has beyond the name
 * of its concept; a word that counts the concept ("number of contracts") is
 * no such word (#1232).
 */
const termsOf = (documents: ConceptDocument[]) =>
  readTerms({ loadStoredConcepts: async (_id: string, names: string[]) => documents.filter((d) => names.includes(d.name)).map((document) => ({ name: document.name, document })) } as any, 'ont-1', documents.map((d) => d.name));

const called = (rel: string, name: string, synonyms: string[] = []) => attribute(rel, 'Text', { annotations: { 'knecta:display_name': name, ...(synonyms.length ? { 'knecta:synonyms': synonyms } : {}) } as any });

const ENGLISH = [
  entity('Supplier', 'Who sells to us.', [attribute('supplier_number', 'Text'), attribute('risk_level', 'Text')], { synonyms: ['vendor'] }),
  entity('Contract', 'A signed agreement.', [
    attribute('contract_number', 'Text', { description: 'The number printed on it.' }),
    attribute('contract_total', 'Decimal'),
    attribute('end_date', 'Date'),
    attribute('total_value', 'Decimal'),
  ]),
  entity('PurchaseOrder', 'An order.', [attribute('order_count', 'Integer'), called('category', 'Category', ['top group'])], { display_name: 'Purchase order' }),
];
const SPANISH = [
  entity('Proveedor', 'Quien nos vende.', [called('numero_proveedor', 'Número de proveedor'), called('riesgo', 'Nivel de riesgo')]),
  entity('Contrato', 'Un acuerdo firmado.', [called('numero_contrato', 'Número de contrato'), called('fin', 'Fecha de fin')]),
];
/** Names that are counting or generic words as a whole, and names that count. */
const BARE = [
  entity('Supplier', 'Who sells to us.', [attribute('number_of_contracts', 'Integer'), attribute('name', 'Text')]),
  entity('Contract', 'A signed agreement.', [attribute('total', 'Decimal'), attribute('number', 'Text'), attribute('status', 'Text')]),
];
/** A noun without a plural, a one-letter word and names in other scripts. */
const STAFF = [entity('Staff', 'Who works here.', [attribute('staff_total', 'Integer'), called('class_a', 'Class A'), called('class_b', 'Class B'), called('ru', 'Номер договора'), called('zh', '合同编号')])];
/** A name that ends in a counting word and does not hold the concept, and a measure. */
const PHONE = [entity('Supplier', 'Who sells to us.', [attribute('phone_number', 'Text'), attribute('quantity', 'Decimal')])];
/** The counted thing is no concept of its own. */
const NO_CONTRACT = [entity('Supplier', 'Who sells to us.', [attribute('contract_number', 'Text'), attribute('total_value', 'Decimal')])];

describe('Words that count are no name (#1232)', () => {
  afterEach(() => jest.restoreAllMocks());

  describe('a phrase of a data question', () => {
    it.each<[string, ConceptDocument[], string[]]>([
      ['contracts', ENGLISH, ['Contract']],
      ['how many contracts', ENGLISH, ['Contract']],
      ['the number of contracts', ENGLISH, ['Contract']],
      ['number of the contracts', ENGLISH, ['Contract']],
      ['total contracts', ENGLISH, ['Contract']],
      ['total number of contracts', ENGLISH, ['Contract']],
      ['list of contracts', ENGLISH, ['Contract']],
      ['top 10 contracts', ENGLISH, ['Contract']],
      ['vendors', ENGLISH, ['Supplier']],
      ['number of vendors', ENGLISH, ['Supplier']],
      ['orders', ENGLISH, ['Purchase order']],
      ['contract number', ENGLISH, ['Contract · Contract number']],
      ['contract numbers', ENGLISH, ['Contract · Contract number']],
      ["contract's number", ENGLISH, ['Contract · Contract number']],
      ['number of the contract', ENGLISH, ['Contract · Contract number']],
      ['number of each contract', ENGLISH, ['Contract · Contract number']],
      ['numbers of the contracts', ENGLISH, ['Contract · Contract number']],
      ['total per contract', ENGLISH, ['Contract · Contract total']],
      ['total contract value', ENGLISH, ['Contract · Total value']],
      ['total values', ENGLISH, ['Contract · Total value']],
      ['value', ENGLISH, ['Contract · Total value']],
      ['order counts', ENGLISH, ['Purchase order · Order count']],
      ['order count of the suppliers', ENGLISH, ['Purchase order · Order count', 'Supplier']],
      ['order_count of orders', ENGLISH, ['Purchase order · Order count']],
      ['phone number of suppliers', PHONE, ['Supplier · Phone number']],
      ['number of suppliers', PHONE, ['Supplier']],
      ['quantity of suppliers', PHONE, ['Supplier · Quantity']],
      ['categories', ENGLISH, ['Purchase order · Category']],
      ['top groups', ENGLISH, ['Purchase order · Category']],
      ['risk', ENGLISH, ['Supplier · Risk level']],
      ['contratos', SPANISH, ['Contrato']],
      ['cuántos contratos', SPANISH, ['Contrato']],
      ['el número de contratos', SPANISH, ['Contrato']],
      ['numero de contratos', SPANISH, ['Contrato']],
      ['total de contratos', SPANISH, ['Contrato']],
      ['número de contrato', SPANISH, ['Contrato · Número de contrato']],
      ['números de contrato', SPANISH, ['Contrato · Número de contrato']],
      ['número del contrato', SPANISH, ['Contrato · Número de contrato']],
      ['número de cada contrato', SPANISH, ['Contrato · Número de contrato']],
      ['nivel de riesgo', SPANISH, ['Proveedor · Nivel de riesgo']],
      ['total', BARE, ['Contract · Total']],
      ['contract total', BARE, ['Contract · Total']],
      ['total of each contract', BARE, ['Contract · Total']],
      ['total contracts', BARE, ['Contract']],
      ['number of contracts', BARE, ['Supplier · Number of contracts', 'Contract']],
      ['status of each contract', BARE, ['Contract · Status']],
      ['number of contracts', NO_CONTRACT, ['Supplier · Contract number']],
      ['total staff', STAFF, ['Staff']],
      ['number of staff', STAFF, ['Staff']],
      ['staff total', STAFF, ['Staff · Staff total']],
      ['class b', STAFF, ['Staff · Class B']],
      ['номер договора', STAFF, ['Staff · Номер договора']],
      ['合同编号', STAFF, ['Staff · 合同编号']],
      ['contract number', NO_CONTRACT, ['Supplier · Contract number']],
    ])('"%s"', async (phrase, documents, expected) => {
      const result = matchNeeds(needs('data', [phrase, null]) as any, phrase, '', await termsOf(documents));
      expect(result.items.map(itemTitle).sort()).toEqual([...expected].sort());
    });
  });

  describe('the words of a question', () => {
    it.each<[string, ConceptDocument[], string[]]>([
      ['How many contracts does each supplier hold?', ENGLISH, ['Supplier', 'Contract']],
      ['What is the number of contracts per supplier?', ENGLISH, ['Supplier', 'Contract']],
      ['Show total contracts by supplier', ENGLISH, ['Supplier', 'Contract']],
      ['What is the contract number of each supplier?', ENGLISH, ['Supplier', 'Contract', 'Contract · Contract number']],
      ['What is the contract number of all suppliers?', ENGLISH, ['Supplier', 'Contract', 'Contract · Contract number']],
      ['What is the phone number of the suppliers?', PHONE, ['Supplier', 'Supplier · Phone number']],
      ["What is each supplier's number of contracts?", ENGLISH, ['Supplier', 'Contract']],
      ['¿Cuántos contratos tiene cada proveedor?', SPANISH, ['Proveedor', 'Contrato']],
      ['¿Cuál es el número de contratos de cada proveedor?', SPANISH, ['Proveedor', 'Contrato']],
      ['¿Cuál es el número de contrato de cada proveedor?', SPANISH, ['Proveedor', 'Contrato', 'Contrato · Número de contrato']],
      ['What is the number of contracts of each supplier?', BARE, ['Supplier', 'Supplier · Number of contracts', 'Contract']],
      ['Which status has each contract?', BARE, ['Contract', 'Contract · Status']],
    ])('%s', async (question, documents, expected) => {
      expect(matchWords(question, await termsOf(documents)).map(itemTitle)).toEqual(expected);
    });
  });

  it('does not take the attribute the model chose for a word that counts', async () => {
    const english = await termsOf(ENGLISH);
    const bare = await termsOf(BARE);
    const spanish = await termsOf(SPANISH);
    const titles = (question: string, need: [string, string | null], terms: typeof english) => matchNeeds(needs('data', need) as any, question, '', terms).items.map(itemTitle);
    expect(titles('What is the number of contracts?', ['number', 'Contract.contract_number'], english)).toEqual(['Contract']);
    expect(titles('What is the total number of contracts?', ['number', null], bare)).not.toContain('Contract · Number');
    expect(titles('¿Cuál es el número de proveedores?', ['número de proveedores', 'Proveedor.numero_proveedor'], spanish)).toEqual(['Proveedor']);
    expect(titles('What is the number of each contract?', ['number', 'Contract.number'], bare)).toEqual(['Contract · Number']);
    const alone = matchNeeds(needs('data', ['número', null], ['contratos', 'Contrato']) as any, '¿Cuál es el número de contratos?', '', spanish);
    expect(alone).toMatchObject({ items: [{ concept: { key: 'Contrato' } }], unmatched: [] });
  });

  it('reads a pasted text once, not once per name', async () => {
    const documents = Array.from({ length: 20 }, (_, i) => entity(`Process${i}`, 'x', Array.from({ length: 30 }, (_a, a) => attribute(`measure_${a}`, 'Text'))));
    const terms = await termsOf(documents);
    const question = 'What is the total number of lines of each supplier? '.repeat(150);
    const started = Date.now();
    matchNeeds(needs('data', ...Array.from({ length: 10 }, (_, i): [string, null] => [`total lines ${i}`, null])) as any, question, '', terms);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  describe('the whole refusal', () => {
    const missing = async (question: string, first: unknown, documents = ENGLISH) => {
      const r = await ask({ question, documents, script: { first } });
      const { missingConcepts, concepts } = r.answer.metadata.cannotAnswer;
      expect(concepts.map((c: any) => c.displayName)).toEqual(missingConcepts);
      return { missingConcepts, content: r.answer.content };
    };

    const question = 'How many contracts does each supplier hold, and what is its risk level?';
    it.each<[string, unknown]>([
      ['the needs', needs('data', ['contracts', 'Contract'], ['supplier', 'Supplier'], ['risk level', 'Supplier.risk_level'])],
      ['no usable reply', new Error('down')],
    ])('names and records only what was asked for, with %s', async (_n, first) => {
      const r = await missing(question, first);
      expect([...r.missingConcepts].sort()).toEqual(['Contract', 'Supplier', 'Supplier · Risk level']);
      expect(r.content).not.toMatch(/number|total/i);
    });

    it('names the number when it was asked for', async () => {
      const r = await missing('What is the contract number of each supplier?', needs('data', ['contract number', 'Contract.contract_number'], ['supplier', 'Supplier']));
      expect([...r.missingConcepts].sort()).toEqual(['Contract · Contract number', 'Supplier']);
      expect(r.content).toContain('**Contract · Contract number** (business model): The number printed on it.');
    });

    it('in Spanish', async () => {
      const asked = needs('data', ['contratos', 'Contrato'], ['proveedor', 'Proveedor']);
      expect((await missing('¿Cuántos contratos tiene cada proveedor?', asked, SPANISH)).missingConcepts).toEqual(['Contrato', 'Proveedor']);
      const number = needs('data', ['el número de contratos', 'Contrato.numero_contrato'], ['proveedor', 'Proveedor']);
      expect((await missing('¿Cuál es el número de contratos de cada proveedor?', number, SPANISH)).missingConcepts).toEqual(['Contrato', 'Proveedor']);
    });
  });

  describe('a definition', () => {
    it.each<[string, string, ConceptDocument[]]>([
      ['What is the contract number?', 'contract number', ENGLISH],
      ['What is the number of a contract?', 'number of a contract', ENGLISH],
    ])('%s is the whole name', async (question, phrase, documents) => {
      const r = await ask({ question, documents, script: { first: needs('definition', [phrase, null]) } });
      expect(r.calls[1].messages[1]).toContain('The number printed on it.');
    });

    it('of a count is not explained with the number of one', async () => {
      const question = 'What is the number of contracts?';
      const none = await ask({ question, documents: ENGLISH, script: { first: needs('definition', ['number of contracts', null]) } });
      expect(none.calls).toHaveLength(1);
      expect(none.answer.content).toMatch(/^The business model does not define "number of contracts"\..*\n\nTerms with a similar name: Contract\.\n/);
      const chosen = await ask({ question, documents: ENGLISH, script: { first: needs('definition', ['number of contracts', 'Contract.contract_number']) } });
      expect(chosen.answer.content).toContain('The closest term it has:\n\n- **Contract** (business model): A signed agreement.');
      expect(chosen.answer.content).not.toContain('printed on it');
    });
  });
});
