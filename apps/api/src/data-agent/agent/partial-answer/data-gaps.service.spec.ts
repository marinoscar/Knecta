import { Logger } from '@nestjs/common';
import type { NeededConcepts } from './partial-answer';
import * as partialAnswer from './partial-answer';
import { attribute, SUPPLIER_NAMES } from './partial-answer.fixture';
import { DATA_GAPS_LIMIT_MS, DataGapsService, neededConcepts } from './data-gaps.service';

/** As it is, but open to a spy. */
jest.mock('./partial-answer', () => ({ __esModule: true, ...jest.requireActual('./partial-answer') }));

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

/** What the service gives `neededConcepts` of a question that asks for data. */
const run = (requiredConcepts?: unknown) => ({ plan: { complexity: 'simple' as const, ...(requiredConcepts ? { requiredConcepts: requiredConcepts as any } : {}) }, routing: { tier: 'simple' as const } });
const ASKED = { unresolved: [{ phrase: 'risk level', kind: 'attribute' as const, mappedTo: null, derivedFrom: [] }], pack: PACK, question: QUESTION };

function setup(read: () => Promise<unknown> = async () => [SUPPLIER_NAMES], write: () => Promise<number> = async () => 1) {
  /** The statements of the write; the time limit of its transaction is not one. */
  const prisma: any = { $executeRaw: jest.fn(async (sql: TemplateStringsArray) => (/UPDATE/.test(sql.join('')) ? write() : 0)) };
  prisma.$transaction = jest.fn((work: (tx: any) => Promise<unknown>) => work(prisma));
  const writes = () => prisma.$executeRaw.mock.calls.filter(([sql]: [TemplateStringsArray]) => /UPDATE/.test(sql.join('')));
  const business = { attributesNamed: jest.fn(read) };
  const service = new DataGapsService(prisma as any, business as any);
  service.limitMs = 30;
  return { service, prisma, business, writes };
}

describe('DataGapsService (BF.6, #1233)', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => (warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)));
  afterEach(() => jest.restoreAllMocks());

  it('records the gap in one statement that adds one key to an answer that has ended', async () => {
    const { service, prisma, business, writes } = setup();
    await expect(service.record('ont-1', 'msg-1', NEEDED)).resolves.toEqual([GAP]);
    expect(business.attributesNamed).toHaveBeenCalledWith('ont-1', ['risk level'], QUESTION);
    const [sql, ...values] = writes()[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(sql.join('?').replace(/\s+/g, ' ')).toContain(
      "SET metadata = metadata || jsonb_build_object('dataGaps', ?::jsonb) WHERE id = ?::uuid AND status = 'complete' AND jsonb_typeof(metadata) = 'object'",
    );
    expect(values).toEqual([JSON.stringify([GAP]), 'msg-1']);
    // In one transaction with a limit the database keeps
    expect(prisma.$transaction.mock.calls).toEqual([[expect.any(Function), { maxWait: 300, timeout: 800 }]]);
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
    expect(neededConcepts(run(needed.requiredConcepts), needed.pack, QUESTION)).toBeNull();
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

  it('tells mode on when they cannot be read, which is not the same as none', async () => {
    await expect(setup().service.gapsFor('ont-1', 'msg-1', ASKED)).resolves.toMatchObject({ gaps: [{ phrase: 'risk level', gap: GAP }], uncertain: [] });
    await expect(setup(never).service.gapsFor('ont-1', 'msg-1', ASKED)).resolves.toBeNull();
    expect(warn.mock.calls).toEqual([['Data gaps of answer msg-1 not read (time limit)']]);
    await expect(setup().service.gapsFor('ont-1', 'msg-1', { ...ASKED, pack: { ...PACK, warnings: ['business_terms_failed'] } })).resolves.toBeNull();
  });

  describe('with the largest business model and list it looks up', () => {
    const concepts = Array.from({ length: 200 }, (_, i) => ({
      ...SUPPLIER_NAMES,
      key: `E${i}`,
      title: `Entity ${i}`,
      names: [`Entity ${i}`, `Thing ${i}`],
      attributes: Array.from({ length: 15 }, (_a, j) => attribute(`E${i}.a${j}`, `Risk level ${j}`, { names: Array.from({ length: 6 }, (_n, k) => `risk level ${i} ${j} ${k}`) })),
    }));
    const needed: NeededConcepts = { ...NEEDED, requiredConcepts: Array.from({ length: 10 }, (_, i) => ({ phrase: `high risk level ${i}`, kind: 'attribute', mappedTo: null, derivedFrom: [] })) };

    it('lets other work run while names are compared', async () => {
      const { service } = setup(async () => concepts);
      service.limitMs = 20_000;
      let turns = 0;
      let running = true;
      const turn = () => {
        turns += 1;
        if (running) setImmediate(turn);
      };
      setImmediate(turn);
      await service.record('ont-1', 'msg-1', needed);
      running = false;
      expect(turns).toBeGreaterThan(5);
      expect(warn).not.toHaveBeenCalled();
    });

    it('stops at the time limit, also the comparison itself', async () => {
      const { service, prisma } = setup(async () => concepts);
      service.limitMs = 15;
      const steps = jest.spyOn(partialAnswer, 'matchingAttributes');
      await expect(service.record('ont-1', 'msg-1', needed)).resolves.toEqual([]);
      expect(warn.mock.calls).toEqual([['Data gaps of answer msg-1 not recorded (time limit)']]);
      await new Promise((r) => setTimeout(r, 50));
      // Ended with an error, not left waiting: the next answer is looked up
      expect((service as any).running).toBe(0);
      expect(steps).toHaveBeenCalledTimes(1);
      expect(prisma.$executeRaw).not.toHaveBeenCalled();
    });
  });

  it('has a time limit of two seconds', () => expect(DATA_GAPS_LIMIT_MS).toBe(2000));

  it('looks up one answer at a time, and does not wait for the one before: also when that one is not waited for any more', async () => {
    let end!: (v: unknown) => void;
    const { service, business } = setup(() => new Promise((resolve) => (end = resolve)));
    const first = service.record('ont-1', 'msg-1', NEEDED);
    await expect(service.record('ont-1', 'msg-2', NEEDED)).resolves.toEqual([]);
    await first;
    await service.record('ont-1', 'msg-3', NEEDED);
    expect(business.attributesNamed).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      'Data gaps of answer msg-2 not recorded (busy)',
      'Data gaps of answer msg-1 not recorded (time limit)',
      'Data gaps of answer msg-3 not recorded (busy)',
    ]);
    // The read has ended: the next answer is looked up again
    end([SUPPLIER_NAMES]);
    await new Promise((r) => setTimeout(r, 5));
    business.attributesNamed.mockResolvedValue([SUPPLIER_NAMES]);
    await expect(service.record('ont-1', 'msg-4', NEEDED)).resolves.toEqual([GAP]);
  });

  it('needs a question for data with an attribute or a filter; what of it has data is told after the answer', async () => {
    const needed = (list: unknown, over: object = {}) => neededConcepts({ ...run(list), ...over }, PACK, QUESTION);
    const list = NEEDED.requiredConcepts as unknown[];
    expect(needed(list)).toEqual(NEEDED);
    expect(neededConcepts({ ...run(), routerConcepts: list }, PACK, QUESTION)).toEqual(NEEDED);
    for (const none of [undefined, [], list.slice(0, 1), 'text', [null]]) expect(needed(none)).toBeNull();
    for (const tier of ['information', 'conversational'] as const) expect(needed(list, { routing: { tier } })).toBeNull();

    const mapped = { requiredConcepts: [{ ...(list[1] as object), mappedTo: 'suppliers' }], pack: PACK, question: QUESTION };
    const { service, business, prisma } = setup();
    await expect(service.record('ont-1', 'msg-1', mapped)).resolves.toEqual([]);
    expect(business.attributesNamed).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not read the pack before the answer is stored', () => {
    const pack = { ...PACK, get datasets(): never { throw new Error('read'); } };
    expect(neededConcepts(run(NEEDED.requiredConcepts), pack, QUESTION)).toMatchObject({ question: QUESTION });
  });
});
