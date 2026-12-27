import { ask, needs } from './purchasing.fixture';

/** BF.6 (#1233): a refusal of a business-only ontology stores its items with their kind, in every mode; no other answer does. */
describe('Data gaps of a business-only ontology', () => {
  afterEach(() => jest.restoreAllMocks());

  const question = 'Which suppliers have a high risk level?';
  const first = needs('data', ['suppliers', 'Supplier'], ['risk level', 'Supplier.risk_level']);

  it.each(['off', 'observe', 'on'])('a refusal has the items of cannotAnswer.concepts with their kind (mode %s)', async (mode) => {
    const r = await ask({ question, script: { first }, dataAgent: { guards: { partialAnswer: { mode } } } });
    expect(r.answer.metadata.dataGaps).toEqual([
      { kind: 'concept', name: 'Supplier', displayName: 'Supplier', definition: 'A company we buy goods or services from.' },
      { kind: 'attribute', name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: 'How likely the supplier is to fail us, from low to high.' },
    ]);
    expect(r.answer.metadata.dataGaps.map(({ kind: _kind, ...item }: any) => item)).toEqual(r.answer.metadata.cannotAnswer.concepts);
    expect(r.answer.metadata).not.toHaveProperty('partialGaps');
    expect(r.calls).toHaveLength(1);
  });

  it.each<[string, Parameters<typeof ask>[0]]>([
    ['a definition', { question: 'What is a vendor?', script: { first: needs('definition', ['vendor', 'Supplier']), second: 'A supplier is a company we buy from.' } }],
    ['a definition the business model does not hold', { question: 'What is churn?', script: { first: needs('definition', ['churn', null]) } }],
    ['a data question the business model has nothing for', { question: 'What was the rainfall in Heredia?', script: { first: needs('data', ['rainfall', null]) } }],
    ['a request to change data', { question: 'Delete all suppliers', script: { first: needs('write_request', ['suppliers', 'Supplier']) } }],
  ])('%s has none', async (_what, spec) => {
    expect((await ask(spec)).answer.metadata).not.toHaveProperty('dataGaps');
  });
});
