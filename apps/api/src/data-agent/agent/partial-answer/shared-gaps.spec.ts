import { DataAgentService } from '../../data-agent.service';

const GAP = { kind: 'attribute', name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: 'How likely a supplier is to fail.' };
const PRIVATE = { id: 'PRIVATE', status: 'PRIVATE', phrase: 'PRIVATE' };

/** The share of a message with this metadata, as the public route returns it. */
const share = (metadata: object) =>
  (Object.create(DataAgentService.prototype) as any).sanitizeMessageForShare({
    role: 'assistant', content: 'the answer', status: 'complete', createdAt: new Date(0), metadata, llmTraces: [],
  });

describe('missing items in a shared chat (BF.6, #1233)', () => {
  const answer = { plan: { steps: [] }, caveats: ['a caveat'], durationMs: 5 };
  const refusal = { ...answer, cannotAnswer: { reason: 'no_data_yet', missingConcepts: ['spend'] } };

  it('an ordinary answer with data gaps shares exactly what it shares without them', () => {
    expect(JSON.stringify(share({ ...answer, dataGaps: [GAP] }))).toBe(JSON.stringify(share(answer)));
    expect(share(answer).metadata).toEqual(answer);
  });

  it('a refusal shares its data gaps, contract fields only', () => {
    expect(share({ ...refusal, dataGaps: [{ ...GAP, ...PRIVATE }] }).metadata).toEqual({ ...refusal, dataGaps: [GAP] });
  });

  it('a partial answer shares what it left out, contract fields only', () => {
    const partialGaps = [{ ...GAP, leftOut: 'filter' }];
    const shared = share({ ...answer, dataGaps: [GAP], partialGaps: [{ ...partialGaps[0], ...PRIVATE }] });
    expect(shared.metadata).toEqual({ ...answer, partialGaps });
    expect(JSON.stringify(shared)).not.toContain('PRIVATE');
    const both = { ...partialGaps[0], notShown: true };
    expect(share({ ...answer, partialGaps: [both] }).metadata.partialGaps).toEqual([both]);
    expect(share({ ...answer, partialGaps: [{ ...both, notShown: 'PRIVATE' }] }).metadata.partialGaps).toEqual(partialGaps);
  });

  it('a business-only answer says that it is one', () => {
    expect(share({ ...refusal, businessOnly: true }).metadata).toEqual({ ...refusal, businessOnly: true });
    expect(share({ ...refusal, businessOnly: { note: 'PRIVATE' } }).metadata).toEqual(refusal);
  });

  it('drops what does not have the shape of the contract, and cuts a long definition', () => {
    const bad = [null, 'text', { ...GAP, kind: 'table' }, { ...GAP, name: 7 }, { ...GAP, displayName: null }];
    expect(share({ ...refusal, dataGaps: bad, partialGaps: [GAP, { ...GAP, leftOut: 'row' }] }).metadata).toEqual(refusal);
    expect(share({ ...refusal, dataGaps: 'PRIVATE', partialGaps: {} }).metadata).toEqual(refusal);
    const [item] = share({ ...refusal, dataGaps: [{ ...GAP, definition: 'x'.repeat(900) }] }).metadata.dataGaps;
    expect(item.definition).toHaveLength(600);
    expect(share({ ...refusal, dataGaps: [{ ...GAP, definition: { note: 'PRIVATE' } }] }).metadata.dataGaps).toEqual([{ ...GAP, definition: null }]);
  });
});
