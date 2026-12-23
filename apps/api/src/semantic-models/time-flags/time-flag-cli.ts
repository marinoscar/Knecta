/** Arguments and output of `cli/fix-time-flags.ts` (#561). Pure. */
import type { TimeFlagFixResult } from './time-flag-fix.service';

export const FIX_TIME_FLAGS_USAGE = 'Usage: fix-time-flags [--model <id>] [--dry-run]';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Throws on anything it does not know: a mistyped `--dry-run` must not write. */
export function parseFixTimeFlagsArgs(argv: readonly string[]): { modelId?: string; dryRun: boolean } {
  let modelId: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--model' || arg.startsWith('--model=')) {
      const value = arg === '--model' ? argv[++i] : arg.slice('--model='.length);
      if (!value || !UUID.test(value)) throw new Error('--model needs the id of a semantic model');
      modelId = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { ...(modelId ? { modelId } : {}), dryRun };
}

/** One line per flagged field, by `dataset.field` and reason; never a value. */
export function formatFixTimeFlagsResult(result: TimeFlagFixResult, dryRun: boolean): string[] {
  const lines = [`semantic models scanned: ${result.scanned}${dryRun ? ' (dry run, nothing written)' : ''}`];
  for (const m of result.models) {
    if (m.fields.length === 0) continue;
    const of = (decision: string) => m.fields.filter((f) => f.decision === decision);
    const clear = of('clear');
    const left = of('left');
    lines.push(
      `${m.modelId}: ${dryRun ? 'would clear' : 'cleared'} ${clear.length}, kept ${of('keep').length}, left ${left.length}` +
        (m.written ? ` (version ${m.modelVersion})` : ''),
    );
    for (const f of clear) lines.push(`  ${dryRun ? 'would clear' : 'cleared'} ${f.key} (${f.reason})`);
    for (const f of of('keep')) lines.push(`  kept ${f.key} (${f.reason})`);
    for (const f of left) lines.push(`  left ${f.key} (${f.reason})`);
  }
  for (const f of result.failed) lines.push(`FAILED ${f.modelId}: ${f.reason}`);
  if (result.models.some((m) => m.written)) {
    lines.push('Rebuild the ontologies of the changed models for the Data Agent to use the change.');
  }
  return lines;
}
