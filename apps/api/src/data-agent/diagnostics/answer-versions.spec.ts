import { AnswerVersionReader } from './answer-versions';
import { hashSemanticModel } from '../../semantic-models/utils/semantic-model-hash';

// The real hash, as a jest.fn so its calls can be counted
jest.mock('../../semantic-models/utils/semantic-model-hash', () => {
  const actual = jest.requireActual('../../semantic-models/utils/semantic-model-hash');
  return { ...actual, hashSemanticModel: jest.fn(actual.hashSemanticModel) };
});

const MODEL = { semantic_model: [{ name: 'Shop', datasets: [{ name: 'orders' }] }] };
const HASH = hashSemanticModel(MODEL);
const AT = new Date('2026-12-01T00:00:00Z');

const settle = () => new Promise((r) => setImmediate(r));
const row = (over = {}) => ({ model: MODEL, modelVersion: 4, updatedAt: AT, ...over });
const input = (over = {}) => ({
  ontologyId: 'o1',
  sourceModelHash: HASH as string | null,
  semanticModel: { id: 'sm1', modelVersion: 4, updatedAt: AT },
  ...over,
});

describe('AnswerVersionReader (DIAG2.1, #543)', () => {
  let findUnique: jest.Mock;
  let getLayerVersion: jest.Mock;
  let reader: AnswerVersionReader;

  beforeEach(() => {
    (hashSemanticModel as jest.Mock).mockClear();
    findUnique = jest.fn().mockResolvedValue(row());
    getLayerVersion = jest.fn().mockResolvedValue(7);
    reader = new AnswerVersionReader({ semanticModel: { findUnique } } as any, { getLayerVersion } as any);
  });

  it('returns at once with what the run knows and fills in the rest', async () => {
    const v = reader.start(input());
    expect(v).toEqual({
      semanticModelId: 'sm1',
      semanticModelVersion: 4,
      ontologySourceModelHash: HASH,
      ontologyOutOfDate: null,
      businessLayerVersion: null,
      graphVersion: null,
    });
    await settle();
    expect(v).toMatchObject({ ontologyOutOfDate: false, businessLayerVersion: 7 });
  });

  it('says out of date when the model changed after the graph was built', async () => {
    const v = reader.start(input({ sourceModelHash: 'sha256:older' }));
    await settle();
    expect(v.ontologyOutOfDate).toBe(true);
  });

  it('is unknown, not up to date, without a recorded hash, and reads no model', async () => {
    const v = reader.start(input({ sourceModelHash: null }));
    await settle();
    expect(v).toMatchObject({ ontologySourceModelHash: null, ontologyOutOfDate: null });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('hashes one model version once, also for answers that start together, and again when it changes', async () => {
    const hash = hashSemanticModel as jest.Mock;
    reader.start(input());
    reader.start(input());
    await settle();
    reader.start(input());
    await settle();
    expect(hash).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledTimes(1);

    findUnique.mockResolvedValue(row({ modelVersion: 5, model: {} }));
    const v = reader.start(input({ semanticModel: { id: 'sm1', modelVersion: 5, updatedAt: AT } }));
    await settle();
    expect(hash).toHaveBeenCalledTimes(2);
    expect(v.ontologyOutOfDate).toBe(true);
  });

  it('does not attribute a model edited after the run started: null, and nothing is cached', async () => {
    findUnique.mockResolvedValue(row({ modelVersion: 5 }));
    const v = reader.start(input());
    await settle();
    expect(v).toMatchObject({ semanticModelVersion: 4, ontologyOutOfDate: null });
    findUnique.mockResolvedValue(row());
    const next = reader.start(input());
    await settle();
    expect(next.ontologyOutOfDate).toBe(false);
  });

  it('leaves null for a read that fails, and tries again for the next answer', async () => {
    findUnique.mockRejectedValueOnce(new Error('db down'));
    getLayerVersion.mockRejectedValueOnce(new Error('db down'));
    const v = reader.start(input());
    await settle();
    expect(v).toMatchObject({ semanticModelVersion: 4, ontologyOutOfDate: null, businessLayerVersion: null });
    const next = reader.start(input());
    await settle();
    expect(next).toMatchObject({ ontologyOutOfDate: false, businessLayerVersion: 7 });
  });

  it('works without the business read service', async () => {
    const v = new AnswerVersionReader({ semanticModel: { findUnique } } as any).start(input());
    await settle();
    expect(v).toMatchObject({ ontologyOutOfDate: false, businessLayerVersion: null });
  });
});
