/** BF.7 (#1234): what an answer missed, from its stored metadata, and what it never changes. */
import { deriveAnswerUsage } from '../derive-usage';
import { missingElements, missingNames } from '../missing-elements';
import type { MissingElement } from '../usage.types';
import { answerMetadata, baseSql, MODEL } from './usage.fixture';

const ITEMS = new Map<string, Pick<MissingElement, 'kind' | 'name'>>([
  ['Supplier', { kind: 'concept', name: 'Supplier' }],
  ['Supplier.risk_level', { kind: 'attribute', name: 'Supplier.risk_level' }],
  ['Supplier.rated_by', { kind: 'relationship', name: 'Supplier.rated_by' }],
  // The value type of one attribute
  ['RiskLevel', { kind: 'attribute', name: 'Supplier.risk_level' }],
]);
const missing = (kind: string, name: string) => ({ kind, name, role: 'missing' });
const gap = (kind: string, name: string, over = {}) => ({ kind, name, displayName: name, definition: null, ...over });
const derive = (metadata: unknown, businessItems: typeof ITEMS | null = ITEMS) =>
  deriveAnswerUsage({ metadata, status: 'complete', question: null, model: MODEL, businessItems });

describe('missing elements', () => {
  it('a refusal gives the concepts and attributes it names, with the kind of the business model', () => {
    const metadata = {
      cannotAnswer: {
        reason: 'no_data_yet',
        concepts: [{ name: 'Supplier', displayName: 'Supplier', definition: 'x' }, { name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: null }],
        missing: ['the moon'],
      },
    };
    const usage = derive(metadata);
    expect(usage).toMatchObject({ outcome: 'cannot_answer', elements: [], missing: [missing('concept', 'Supplier'), missing('attribute', 'Supplier.risk_level')] });
    expect(derive(metadata)).toEqual(usage);
  });

  it('a term the business model does not have is no gap, also when the answer names a similar one', () => {
    const refusal = { businessOnly: true, cannotAnswer: { reason: 'no_matching_data', missingConcepts: ['Supplier', 'danger'] }, caveats: ['Terms with a similar name: Supplier.'] };
    expect(missingNames(refusal)).toEqual([]);
    expect(derive(refusal)).not.toHaveProperty('missing');
  });

  it('an observed attribute and a partial answer give theirs, each once', () => {
    expect(derive(answerMetadata(baseSql(), { extra: { dataGaps: [gap('attribute', 'Supplier.risk_level')] } })).missing).toEqual([missing('attribute', 'Supplier.risk_level')]);
    const partial = {
      dataGaps: [gap('attribute', 'Supplier.risk_level')],
      partialGaps: [gap('attribute', 'Supplier.risk_level', { leftOut: 'column' }), gap('relationship', 'Supplier.rated_by', { leftOut: 'filter' })],
    };
    expect(derive(answerMetadata(baseSql(), { extra: partial })).missing).toEqual([missing('attribute', 'Supplier.risk_level'), missing('relationship', 'Supplier.rated_by')]);
  });

  it('a value type is the attribute that uses it', () => {
    expect(missingElements({ cannotAnswer: { concepts: [{ name: 'RiskLevel' }, { name: 'Supplier.risk_level' }] } }, ITEMS)).toEqual([missing('attribute', 'Supplier.risk_level')]);
  });

  it('changes nothing else of the record: pattern, key, status, elements', () => {
    const plain = derive(answerMetadata(baseSql()));
    expect(plain).not.toHaveProperty('missing');
    const { missing: found, ...rest } = derive(answerMetadata(baseSql(), { extra: { dataGaps: [gap('concept', 'Supplier')] } }));
    expect(found).toHaveLength(1);
    expect(rest).toEqual(plain);
  });

  it('stores no name the business model does not have, and nothing when it was not read', () => {
    const metadata = { cannotAnswer: { concepts: [{ name: 'secret phrase' }, { name: 'supplier' }] } };
    expect(derive(metadata)).not.toHaveProperty('missing');
    expect(derive({ cannotAnswer: { concepts: [{ name: 'Supplier' }] } }, null)).not.toHaveProperty('missing');
  });

  it.each([
    null, 'text', 7, [], {}, { cannotAnswer: 'no', dataGaps: 'x', partialGaps: { a: 1 } }, { cannotAnswer: { concepts: [null, 1, 'Supplier', { name: 3 }, { name: '' }] } },
    { dataGaps: [null, 'Supplier', { name: 'Supplier' }, gap('dataset', 'Supplier'), { kind: 'concept' }, { kind: ['concept'], name: 'Supplier' }] },
  ])('ignores another shape: %j', (metadata) => {
    expect(missingNames(metadata)).toEqual([]);
    expect(() => derive(metadata)).not.toThrow();
  });
});
