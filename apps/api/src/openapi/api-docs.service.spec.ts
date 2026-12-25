import { Logger } from '@nestjs/common';
import { API_DOCS_CACHE_MS, ApiDocsService } from './api-docs.service';

describe('ApiDocsService (#808)', () => {
  let read: jest.Mock;
  let changed: () => void;
  let service: ApiDocsService;

  beforeEach(() => {
    jest.useFakeTimers();
    read = jest.fn().mockResolvedValue(true);
    service = new ApiDocsService({ getApiDocsSetting: read, onChange: (fn: () => void) => (changed = fn) } as any);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('keeps the value for a few seconds, then reads it again', async () => {
    expect(await service.isEnabled()).toBe(true);
    read.mockResolvedValue(false); // changed by another process
    jest.advanceTimersByTime(API_DOCS_CACHE_MS - 1);
    expect(await service.isEnabled()).toBe(true);
    jest.advanceTimersByTime(1);
    expect(await service.isEnabled()).toBe(false);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('reads again at once after a change in this process', async () => {
    await service.isEnabled();
    read.mockResolvedValue(false);
    changed();
    expect(await service.isEnabled()).toBe(false);
  });

  it('does not cache a read that a change overtook', async () => {
    let finish!: (value: boolean) => void;
    read.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const before = service.isEnabled();
    changed();
    finish(true);
    await before;
    read.mockResolvedValue(false);
    expect(await service.isEnabled()).toBe(false);
  });

  it('a failed read is off, not cached, and logged without details', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    read.mockRejectedValueOnce(new Error('password=secret'));
    expect(await service.isEnabled()).toBe(false);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret');
    expect(await service.isEnabled()).toBe(true);
  });
});
