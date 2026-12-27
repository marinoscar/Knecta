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

const OLD = { quickTimeUtc: '08:00', fullTimeUtc: '04:00' };
const noOldKeys = (...schedules: object[]) => expect(JSON.stringify(schedules)).not.toMatch(/quickTimeUtc|fullTimeUtc/);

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
        fullTimeZone: 'UTC',
      });
      expect(stored().fullChangedAt).toBeUndefined();
      expect(result.ontologyDoctor.schedule).toMatchObject({ quickTime: '08:00', quickTimeZone: 'America/Bogota' });
      noOldKeys(stored(), result.ontologyDoctor.schedule);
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

    it('treats the former UTC keys as not sent, and neither stores nor returns them', async () => {
      store({ ...SET, ...STAMPS });
      await write({ fullWeekday: 2 });
      const without = stored();

      store({ ...SET, ...STAMPS });
      const result = await write({ fullWeekday: 2, ...OLD });
      // PUT restamps the times it resets, so the dates are those of each write
      expect(stored()).toEqual({
        ...without,
        ...(without.quickChangedAt === THEN ? {} : { quickChangedAt: expect.any(String) }),
        ...(without.fullChangedAt === THEN ? {} : { fullChangedAt: expect.any(String) }),
      });
      noOldKeys(stored(), result.ontologyDoctor.schedule);
    });
  });

  it('PATCH with only the former UTC keys changes nothing', async () => {
    store({ ...SET, ...STAMPS });
    await patch(OLD);
    expect(stored()).toMatchObject({ ...SET, ...STAMPS });
    noOldKeys(stored());
  });

  it('PUT with only the former UTC keys resets the times to the defaults, as an empty schedule does', async () => {
    store({ ...SET, ...STAMPS });
    await put(OLD);
    expect(stored()).toMatchObject({ quickTime: '06:00', quickTimeZone: 'Asia/Kolkata', fullTime: '02:00', fullTimeZone: 'Asia/Tokyo' });
    noOldKeys(stored());
  });

  it('PATCH of a get response sent back whole changes nothing, also with the former keys beside it', async () => {
    store({ ...SET, ...STAMPS });
    const read = (await service.getSettings()).ontologyDoctor.schedule;
    noOldKeys(read);
    await patch({ ...read, ...OLD });
    expect(stored()).toMatchObject({ ...SET, ...STAMPS });
  });

  it('PATCH of another block keeps the schedule and its names', async () => {
    store({ ...SET, ...STAMPS });
    await service.patchSettings({ ui: { allowUserThemeOverride: false } } as any, USER);
    expect(stored()).toMatchObject({ ...SET, ...STAMPS });
  });

  it('a get of an old row returns its times as UTC, without the former keys, and writes nothing', async () => {
    store({ quickTimeUtc: '07:15', fullWeekday: 3, fullTimeUtc: '03:30' });
    const read = (await service.getSettings()).ontologyDoctor.schedule;
    expect(read).toMatchObject({ quickTime: '07:15', quickTimeZone: 'UTC', fullTime: '03:30', fullTimeZone: 'UTC' });
    noOldKeys(read);
    expect(prisma.systemSettings.update).not.toHaveBeenCalled();
    expect(prisma.systemSettings.upsert).not.toHaveBeenCalled();
  });

  it('a save over an old row stores the new keys and drops the old ones', async () => {
    store({ quickTimeUtc: '07:15', fullWeekday: 3, fullTimeUtc: '03:30' });
    await service.patchSettings({ ui: { allowUserThemeOverride: false } } as any, USER);
    expect(stored()).toMatchObject({
      quickTime: '07:15',
      quickTimeZone: 'UTC',
      fullTime: '03:30',
      fullTimeZone: 'UTC',
    });
    noOldKeys(stored());
    expect(stored().quickChangedAt).toBeUndefined();
  });
});
