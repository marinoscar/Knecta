/** #1349: new sessions are marked only while query history is on for the system, asked at most every 30 s. */
import { sessionsAreTagged } from '../../drivers/session-tag';
import { SessionTagSwitch } from '../session-tag-switch';

describe('SessionTagSwitch (#1349)', () => {
  let changed: () => void;
  const settings = { onChange: jest.fn((listener: () => void) => (changed = listener)), getSettings: jest.fn() };
  const on = (enabled: boolean) => ({ semanticModel: { evidence: { queryHistory: { enabled } } } });
  const clock = jest.spyOn(Date, 'now');
  let tags: SessionTagSwitch;

  beforeEach(() => {
    settings.getSettings.mockReset().mockResolvedValue(on(true));
    clock.mockReturnValue(1_000);
    tags = new SessionTagSwitch(settings as never);
    tags.onModuleInit();
  });
  afterEach(() => tags.onModuleDestroy());
  afterAll(() => clock.mockRestore());

  it('reads the setting once for many sessions, and again after 30 seconds or a change', async () => {
    await expect(Promise.all([sessionsAreTagged(), sessionsAreTagged()])).resolves.toEqual([true, true]);
    settings.getSettings.mockResolvedValue(on(false));
    clock.mockReturnValue(30_999);
    await expect(sessionsAreTagged()).resolves.toBe(true);
    expect(settings.getSettings).toHaveBeenCalledTimes(1);

    clock.mockReturnValue(31_000);
    await expect(sessionsAreTagged()).resolves.toBe(false);

    settings.getSettings.mockResolvedValue(on(true));
    changed();
    await expect(sessionsAreTagged()).resolves.toBe(true);
    expect(settings.getSettings).toHaveBeenCalledTimes(3);
  });

  it('is off when the setting cannot be read, without asking again for each session', async () => {
    settings.getSettings.mockRejectedValue(new Error('no database'));

    await expect(sessionsAreTagged()).resolves.toBe(false);
    await expect(sessionsAreTagged()).resolves.toBe(false);
    expect(settings.getSettings).toHaveBeenCalledTimes(1);
  });

  it('marks nothing once the application is gone', async () => {
    tags.onModuleDestroy();

    await expect(sessionsAreTagged()).resolves.toBe(false);
    expect(settings.getSettings).not.toHaveBeenCalled();
  });
});
