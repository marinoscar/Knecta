import { Logger } from '@nestjs/common';
import type { NeededConcepts } from './partial-answer';
import { SUPPLIER_NAMES } from './partial-answer.fixture';
import { DATA_GAPS_LIMIT_MS, DataGapsService, neededConcepts } from './data-gaps.service';

const QUESTION = 'SECRET: list the suppliers with their risk level';
const PACK: any = { datasets: [{ name: 'suppliers', yaml: 'name: suppliers', description: '' }], metrics: [], relationships: [], warnings: [] };
const NEEDED: NeededConcepts = {
  requiredConcepts: [
    { phrase: 'suppliers', kind: 'entity', mappedTo: 'suppliers', derivedFrom: [] },
    { phrase: 'risk level', kind: 'attribute', mappedTo: null, derivedFrom: [] },
  ],
  pack: PACK,
  question: QUESTION,
};
const GAP = { kind: 'attribute', name: 'Supplier.risk_level', displayName: 'Supplier · Risk level', definition: 'How likely a supplier is to fail.' };
const never = () => new Promise<never>(() => undefined);

function setup(read: () => Promise<unknown> = async () => [SUPPLIER_NAMES], write: () => Promise<number> = async () => 1) {
  const prisma = { $executeRaw: jest.fn(write) };
  const business = { attributesNamed: jest.fn(read) };
  const service = new DataGapsService(prisma as any, business as any);
  service.limitMs = 30;
  return { service, prisma, business };
}

describe('DataGapsService (BF.6, #1233)', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => (warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)));
  afterEach(() => jest.restoreAllMocks());

  it('records the gap in one statement that adds one key to an answer that has ended', async () => {
    const { service, prisma, business } = setup();
    await expect(service.record('ont-1', 'msg-1', NEEDED)).resolves.toEqual([GAP]);
    expect(business.attributesNamed).toHaveBeenCalledWith('ont-1', ['risk level'], QUESTION);
    const [sql, ...values] = prisma.$executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(sql.join('?').replace(/\s+/g, ' ')).toContain(
      "SET metadata = metadata || jsonb_build_object('dataGaps', ?::jsonb) WHERE id = ?::uuid AND status = 'complete' AND jsonb_typeof(metadata) = 'object'",
    );
    expect(values).toEqual([JSON.stringify([GAP]), 'msg-1']);
    expect(warn).not.toHaveBeenCalled();
  });

  it('says that nothing was recorded when the message is gone', async () => {
    const { service } = setup(undefined, async () => 0);
    await expect(service.record('ont-1', 'msg-1', NEEDED)).resolves.toEqual([]);
  });

  it('writes nothing when there is no gap: an empty business model, or an attribute with data', async () => {
    const mapped = { ...SUPPLIER_NAMES, attributes: SUPPLIER_NAMES.attributes.map((a) => ({ ...a, status: 'mapped' })) };
    for (const concepts of [[], [mapped]]) {
      const { service, prisma } = setup(async () => concepts);
      await expect(service.record('ont-1', 'msg-1', NEEDED)).resolves.toEqual([]);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
    }
  });

  it.each(['business_terms_failed', 'business_terms_unavailable'])('reads and writes nothing after a failed business read (%s)', async (warning) => {
    const { service, prisma, business } = setup();
    const needed = { ...NEEDED, pack: { ...PACK, warnings: [warning] } };
    expect(neededConcepts(needed.requiredConcepts, needed.pack, QUESTION)).toBeNull();
    await expect(service.record('ont-1', 'msg-1', needed)).resolves.toEqual([]);
    expect(business.attributesNamed).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it.each<[string, () => Promise<unknown>, (() => Promise<number>) | undefined, string]>([
    ['a read that throws', async () => { throw Object.assign(new Error('SECRET value'), { code: 'P2010' }); }, undefined, 'Error P2010'],
    ['a read that never ends', never, undefined, 'time limit'],
    ['a write that throws', async () => [SUPPLIER_NAMES], async () => { throw new TypeError('SECRET'); }, 'TypeError'],
    ['a write that never ends', async () => [SUPPLIER_NAMES], never, 'time limit'],
  ])('%s: records nothing, never rejects, and logs one warning with ids only', async (_what, read, write, why) => {
    const { service } = setup(read, write);
    await expect(service.record('ont-1', 'msg-1', NEEDED)).resolves.toEqual([]);
    expect(warn.mock.calls).toEqual([[`Data gaps of answer msg-1 not recorded (${why})`]]);
  });

  it('writes nothing when a slow read ends after the limit', async () => {
    let end!: (v: unknown) => void;
    const { service, prisma } = setup(() => new Promise((resolve) => (end = resolve)));
    await service.record('ont-1', 'msg-1', NEEDED);
    end([SUPPLIER_NAMES]);
    await new Promise((r) => setTimeout(r, 20));
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('gives mode on no gaps when they cannot be read', async () => {
    await expect(setup().service.gapsFor('ont-1', 'msg-1', NEEDED)).resolves.toMatchObject([{ phrase: 'risk level', gap: GAP }]);
    await expect(setup(never).service.gapsFor('ont-1', 'msg-1', NEEDED)).resolves.toEqual([]);
    expect(warn.mock.calls).toEqual([['Data gaps of answer msg-1 not read (time limit)']]);
  });

  it('has a time limit of two seconds', () => expect(DATA_GAPS_LIMIT_MS).toBe(2000));

  it('needs a list with something unresolved', () => {
    expect(neededConcepts(NEEDED.requiredConcepts, PACK, QUESTION)).toEqual(NEEDED);
    expect(neededConcepts(undefined, PACK, QUESTION)).toBeNull();
    expect(neededConcepts([], PACK, QUESTION)).toBeNull();
    expect(neededConcepts((NEEDED.requiredConcepts as unknown[]).slice(0, 1), PACK, QUESTION)).toBeNull();
    expect(neededConcepts([{ get phrase() { throw new Error('x'); } }], PACK, QUESTION)).toBeNull();
  });
});
