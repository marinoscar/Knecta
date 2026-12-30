/** #1349: what decides whether a run reads a query history, and from where. Times of two servers are never compared in order. */
import { RunHistoryService } from '../run-history.service';

const settingsAt = new Date('2026-12-20T10:00:00.000Z');
const minutes = (n: number) => new Date(settingsAt.getTime() + n * 60_000);

describe('RunHistoryService (#1349)', () => {
  const prisma = {
    semanticModelRun: { findUnique: jest.fn() },
    connectionQueryHistory: { findUnique: jest.fn() },
    semanticModelHistoryWatermark: { findUnique: jest.fn() },
  };
  const store = { readClaims: jest.fn(), needsFullRead: jest.fn() };
  const systemSettings = { getSettings: jest.fn() };
  const service = new RunHistoryService(prisma as never, store as never, systemSettings as never);
  const system = (evidence: object) => systemSettings.getSettings.mockResolvedValue({ semanticModel: { evidence } });

  beforeEach(() => {
    jest.resetAllMocks();
    system({ queryHistory: { enabled: true } });
    prisma.semanticModelRun.findUnique.mockResolvedValue({ queryHistory: null });
    prisma.connectionQueryHistory.findUnique.mockResolvedValue({ connectionId: 'c1', enabled: true, days: 30, excludeLogins: ['ETL_NOCHE'], updatedAt: settingsAt });
  });

  describe('connectionOf', () => {
    it('gives the settings of the connection, with the switches as they are at each call', async () => {
      await expect(service.connectionOf('r1', 'c1')).resolves.toEqual({ connectionId: 'c1', days: 30, excludeLogins: ['ETL_NOCHE'], settingsAt });

      system({ queryHistory: { enabled: false } });
      await expect(service.connectionOf('r1', 'c1')).resolves.toBeNull();
    });

    it.each([
      ['no evidence is collected', () => system({ enabled: false, queryHistory: { enabled: true } })],
      ['nothing is set: off by default', () => systemSettings.getSettings.mockResolvedValue({})],
      ['the connection has it off', () => prisma.connectionQueryHistory.findUnique.mockResolvedValue({ enabled: false })],
      ['the connection was never configured', () => prisma.connectionQueryHistory.findUnique.mockResolvedValue(null)],
      ['the run leaves it out', () => prisma.semanticModelRun.findUnique.mockResolvedValue({ queryHistory: { c1: false } })],
    ])('is null when %s', async (_, arrange) => {
      arrange();
      await expect(service.connectionOf('r1', 'c1')).resolves.toBeNull();
    });
  });

  describe('storedOf', () => {
    const connection = { connectionId: 'c1', days: 30, excludeLogins: [], settingsAt };
    const watermark = { readUntil: minutes(-120), settingsAt, windowDays: 30, tables: ['t1'], updatedAt: minutes(1) };
    const claims = [{ sourceKey: 'a' }, { sourceKey: 'other' }];
    const stored = (over: object | null, windowDays: number | null = 30) => {
      prisma.semanticModelHistoryWatermark.findUnique.mockResolvedValue(over && { ...watermark, ...over });
      return service.storedOf('m1', connection, ['a'], windowDays);
    };

    beforeEach(() => {
      store.readClaims.mockResolvedValue(claims);
      store.needsFullRead.mockResolvedValue(false);
    });

    it('goes on from a read with the same settings, whenever the watermark says it was written', async () => {
      const expected = { claims: [claims[0]], readUntil: watermark.readUntil, tables: ['t1'] };
      await expect(stored({})).resolves.toEqual(expected);
      await expect(stored({ updatedAt: minutes(-600) })).resolves.toEqual(expected);
    });

    it('takes nothing from a read with other settings, also when the clocks make them look older than the read', async () => {
      const nothing = { claims: [], readUntil: null, tables: [] };
      // The watermark was written by a server that is five minutes ahead, the settings by one that is behind
      await expect(stored({ settingsAt: minutes(-3), updatedAt: minutes(5) })).resolves.toEqual(nothing);
      await expect(stored({ settingsAt: minutes(3), updatedAt: minutes(5) })).resolves.toEqual(nothing);
      await expect(stored(null)).resolves.toEqual(nothing);
    });

    it('reads all again, and keeps the claims until then, after a shorter window or an older parser', async () => {
      await expect(stored({ windowDays: 7 })).resolves.toMatchObject({ claims: [claims[0]], readUntil: null });
      await expect(stored({ windowDays: 7 }, null)).resolves.toMatchObject({ readUntil: watermark.readUntil });
      store.needsFullRead.mockResolvedValue(true);
      await expect(stored({})).resolves.toMatchObject({ claims: [claims[0]], readUntil: null });
    });
  });
});
