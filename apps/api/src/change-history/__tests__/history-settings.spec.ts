import { Logger } from '@nestjs/common';
import { SCHEDULE_INTERVAL_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';
import { fullCopyEvery, historyRetentionDays, setFullCopyEvery } from '../history-settings';
import { HistorySettingsService } from '../history-settings.service';

/** #1171: the settings as the recorders and the read routes see them. */
describe('change history settings', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => (warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)));
  afterEach(() => {
    setFullCopyEvery(25);
    jest.restoreAllMocks();
  });

  function setup(...reads: (number | Error)[]) {
    const getChangeHistorySettings = jest.fn();
    for (const read of reads) {
      if (typeof read === 'number') getChangeHistorySettings.mockResolvedValueOnce({ retentionDays: 365, fullCopyEvery: read });
      else getChangeHistorySettings.mockRejectedValueOnce(read);
    }
    return new HistorySettingsService({ getChangeHistorySettings } as any);
  }

  it('is 25 until the setting is read, then what is stored, also after a change', async () => {
    const service = setup(10, 50);
    expect(await fullCopyEvery()).toBe(25);
    await service.onModuleInit();
    expect(await fullCopyEvery()).toBe(10);
    await service.refresh();
    expect(await fullCopyEvery()).toBe(50);
  });

  it('is read once a minute', () => {
    expect(Reflect.getMetadata(SCHEDULE_INTERVAL_OPTIONS, HistorySettingsService.prototype.refresh)).toEqual({ timeout: 60_000 });
  });

  it('keeps the last value when the setting cannot be read, and never throws', async () => {
    const service = setup(10, new Error('PLANTED'));
    await service.refresh();
    await expect(service.refresh()).resolves.toBeUndefined();
    expect(await fullCopyEvery()).toBe(10);
    expect(warn.mock.calls.flat().join()).not.toContain('PLANTED');
  });

  it.each([
    [null, 365],
    [{ value: {} }, 365],
    [{ value: { changeHistory: { retentionDays: 0 } } }, 0],
    [{ value: { changeHistory: { retentionDays: 90 } } }, 90],
  ])('the days that a list answers, from %p', async (row, days) => {
    expect(await historyRetentionDays({ systemSettings: { findUnique: jest.fn().mockResolvedValue(row) } } as any)).toBe(days);
  });
});
