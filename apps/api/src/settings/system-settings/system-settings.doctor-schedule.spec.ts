/** TZ.8 (#1158): PUT and PATCH of the Ontology Doctor schedule through the service. */
import { createMockPrismaService, MockPrismaService } from '../../../test/mocks/prisma.mock';
import { DEFAULT_SYSTEM_SETTINGS } from '../../common/types/settings.types';
import { patchSystemSettingsSchema, updateSystemSettingsSchema } from '../dto/update-system-settings.dto';
import { SystemSettingsService } from './system-settings.service';

const USER = 'writer-1';
const THEN = '2026-11-01T00:00:00.000Z';
const STAMPS = { quickChangedByUserId: 'earlier', quickChangedAt: THEN, fullChangedByUserId: 'earlier', fullChangedAt: THEN };
const FORGED = { quickChangedByUserId: 'forged', quickChangedAt: '1999-01-01T00:00:00.000Z', fullChangedByUserId: 'forged', fullChangedAt: '1999-01-01T00:00:00.000Z' };
const SET = {
  quickTime: '07:00',
  quickTimeZone: 'Asia/Kolkata',
  fullWeekday: 2,
  fullTime: '03:00',
  fullTimeZone: 'Asia/Tokyo',
};

describe('SystemSettingsService: Ontology Doctor schedule', () => {
  let prisma: MockPrismaService;
  let service: SystemSettingsService;
  let row: any;

  const store = (schedule?: object) => {
    row = {
      id: 'settings-1',
      key: 'global',
      value: { ...DEFAULT_SYSTEM_SETTINGS, ...(schedule ? { ontologyDoctor: { schedule } } : {}) },
      version: 1,
      updatedAt: new Date(),
      updatedByUser: null,
    };
  };
  const zone = (timeZone?: string) => prisma.userSettings.findUnique.mockResolvedValue({ value: { timeZone } } as any);
  const stored = () => row.value.ontologyDoctor.schedule;

  // Through the request schemas, as the validation pipe does
  const patch = (schedule: object) =>
    service.patchSettings(patchSystemSettingsSchema.parse({ ontologyDoctor: { schedule } }) as any, USER);
  const put = (schedule: object) =>
    service.replaceSettings(updateSystemSettingsSchema.parse({ ...DEFAULT_SYSTEM_SETTINGS, ontologyDoctor: { schedule } }) as any, USER);

  beforeEach(() => {
    prisma = createMockPrismaService();
    service = new SystemSettingsService(prisma as never);
    store();
    zone('America/Bogota');
    prisma.systemSettings.findUnique.mockImplementation((async () => row) as any);
    (prisma.systemSettings.update as jest.Mock).mockImplementation(async ({ data }: any) => (row = { ...row, value: data.value }));
    (prisma.systemSettings.upsert as jest.Mock).mockImplementation(async ({ update }: any) => (row = { ...row, value: update.value }));
    prisma.auditEvent.create.mockResolvedValue({} as any);
  });

  describe.each([
    ['PATCH', patch],
    ['PUT', put],
  ])('%s', (_method, write) => {
    it('gives a default schedule the writer profile zone and records who and when', async () => {
      const result = await write({ quickTime: '08:00' });
      expect(prisma.userSettings.findUnique).toHaveBeenCalledWith({ where: { userId: USER }, select: { value: true } });
      expect(stored()).toMatchObject({
        quickTime: '08:00',
        quickTimeZone: 'America/Bogota',
        quickChangedByUserId: USER,
        quickChangedAt: expect.any(String),
        quickTimeUtc: '13:00',
        fullTimeZone: 'UTC',
      });
      expect(stored().fullChangedAt).toBeUndefined();
      expect(result.ontologyDoctor.schedule).toMatchObject({ quickTimeZone: 'America/Bogota', quickTimeUtc: '13:00' });
    });

    it.each([undefined, 'CST'])('gives UTC when the profile zone is %s', async (profile) => {
      zone(profile);
      await write({ quickTime: '08:00' });
      expect(stored().quickTimeZone).toBe('UTC');
    });

    it('keeps the zone of a set schedule', async () => {
      store({ ...SET, ...STAMPS });
      await write({ ...SET, quickTime: '09:00', quickTimeZone: undefined });
      expect(stored()).toMatchObject({ quickTime: '09:00', quickTimeZone: 'Asia/Kolkata', quickChangedByUserId: USER });
      expect(stored()).toMatchObject({ fullChangedByUserId: 'earlier', fullChangedAt: THEN });
    });

    it('preserves who and when, whatever the client sends, when nothing changes', async () => {
      store({ ...SET, ...STAMPS });
      await write({ ...SET, ...FORGED });
      expect(stored()).toMatchObject({ ...SET, ...STAMPS });
    });

    it('takes a legacy write as UTC', async () => {
      store({ ...SET, ...STAMPS });
      await write({ fullWeekday: 2, quickTimeUtc: '08:00', fullTimeUtc: '04:00' });
      expect(stored()).toMatchObject({ quickTime: '08:00', quickTimeZone: 'UTC', fullTime: '04:00', fullTimeZone: 'UTC' });
    });
  });

  it('PATCH of a get response sent back whole changes nothing (old and new keys)', async () => {
    store({ ...SET, ...STAMPS });
    const read = (await service.getSettings()).ontologyDoctor.schedule;
    await patch(read);
    expect(stored()).toMatchObject({ ...SET, ...STAMPS });
  });

  it('PATCH of another block keeps the schedule and its names', async () => {
    store({ ...SET, ...STAMPS });
    await service.patchSettings({ ui: { allowUserThemeOverride: false } } as any, USER);
    expect(stored()).toMatchObject({ ...SET, ...STAMPS });
  });

  it('a save over an old row stores the new keys beside the old ones', async () => {
    store({ quickTimeUtc: '07:15', fullWeekday: 3, fullTimeUtc: '03:30' });
    await service.patchSettings({ ui: { allowUserThemeOverride: false } } as any, USER);
    expect(stored()).toMatchObject({
      quickTime: '07:15',
      quickTimeZone: 'UTC',
      quickTimeUtc: '07:15',
      fullTime: '03:30',
      fullTimeZone: 'UTC',
      fullTimeUtc: '03:30',
    });
    expect(stored().quickChangedAt).toBeUndefined();
  });
});
