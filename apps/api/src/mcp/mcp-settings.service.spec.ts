import { McpSettingsService } from './mcp-settings.service';

describe('McpSettingsService', () => {
  const build = (getSettings: jest.Mock) =>
    new McpSettingsService({ getSettings } as any);

  it('defaults when the mcp block is absent', async () => {
    const s = await build(jest.fn().mockResolvedValue({ ui: {} })).get();
    expect(s).toEqual({ sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 120 });
  });

  it('reads and clamps the mcp block (timeout max 220 s)', async () => {
    const s = await build(
      jest.fn().mockResolvedValue({
        mcp: { sessionIdleMinutes: 10, askQuestionTimeoutSeconds: 999 },
      }),
    ).get();
    expect(s).toEqual({ sessionIdleMinutes: 10, askQuestionTimeoutSeconds: 220 });
  });

  it('ignores invalid values and unreadable settings', async () => {
    expect(
      await build(
        jest.fn().mockResolvedValue({ mcp: { sessionIdleMinutes: 'x', askQuestionTimeoutSeconds: -4 } }),
      ).get(),
    ).toEqual({ sessionIdleMinutes: 30, askQuestionTimeoutSeconds: 1 });
    expect(await build(jest.fn().mockRejectedValue(new Error('db'))).get()).toEqual({
      sessionIdleMinutes: 30,
      askQuestionTimeoutSeconds: 120,
    });
  });
});
