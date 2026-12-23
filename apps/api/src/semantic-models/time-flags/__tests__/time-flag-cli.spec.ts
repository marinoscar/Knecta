import { formatFixTimeFlagsResult, parseFixTimeFlagsArgs } from '../time-flag-cli';

const ID = '123e4567-e89b-12d3-a456-4266141740dd';

describe('fix-time-flags command (#561)', () => {
  it('reads --model and --dry-run', () => {
    expect(parseFixTimeFlagsArgs([])).toEqual({ dryRun: false });
    expect(parseFixTimeFlagsArgs(['--dry-run', '--model', ID])).toEqual({ modelId: ID, dryRun: true });
    expect(parseFixTimeFlagsArgs([`--model=${ID}`])).toEqual({ modelId: ID, dryRun: false });
  });

  it.each([[['--dryrun']], [['--model']], [['--model', '--dry-run']], [['--model', 'abc']], [[ID]]])('refuses %j', (argv) => {
    expect(() => parseFixTimeFlagsArgs(argv)).toThrow();
  });

  it('prints fields by name and reason, and the rebuild hint only after a write', () => {
    const model = {
      modelId: ID,
      modelVersion: 5,
      written: true,
      fields: [
        { key: 'events.discount', decision: 'clear' as const, reason: 'not_a_date_type' as const },
        { key: 'events.created', decision: 'keep' as const, reason: 'date_type' as const },
        { key: 'events.broken', decision: 'left' as const, reason: 'probe_failed' as const },
      ],
    };
    const failed = [{ modelId: 'x', reason: 'Error' }];
    expect(formatFixTimeFlagsResult({ scanned: 2, models: [model], failed }, false)).toEqual([
      'semantic models scanned: 2',
      `${ID}: cleared 1, kept 1, left 1 (version 5)`,
      '  cleared events.discount (not_a_date_type)',
      '  kept events.created (date_type)',
      '  left events.broken (probe_failed)',
      'FAILED x: Error',
      expect.stringContaining('Rebuild the ontologies'),
    ]);
    const dry = formatFixTimeFlagsResult({ scanned: 1, models: [{ ...model, written: false }], failed: [] }, true);
    expect(dry[0]).toContain('dry run, nothing written');
    expect(dry).toContain('  would clear events.discount (not_a_date_type)');
    expect(dry.join('\n')).not.toContain('Rebuild');
  });
});
