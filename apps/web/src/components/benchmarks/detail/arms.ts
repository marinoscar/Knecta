// An arm's identity on the detail page (issue #253): its letter and colour
// follow the arm in its configured order, never its rank, so the same arm keeps
// the same colour while a live ranking changes. A control (schema-only) arm is
// the neutral grey. Colours come from the theme's series tokens (`BRAND_SERIES`).
import { useTheme } from '@mui/material';
import { useMemo } from 'react';

import { BRAND_SERIES } from '../../../theme';
import type { BenchmarkArmMode, BenchmarkScorecard } from '../../../types/benchmark-scorecard';
import type { BenchmarkArmSummary } from '../../../types/benchmarks';
import { armLetter, armText } from '../format';

export interface ArmInfo {
  ref: string;
  /** With the display name of its registered model (`armText`). */
  label: string;
  /** "A", "B", …: the configured order. */
  letter: string;
  mode: BenchmarkArmMode;
  control: boolean;
  color: string;
}

/**
 * The arms in configured order (`detail.arms`), plus any arm only the
 * scorecard knows. Non-control arms take the series colours in turn; control
 * arms take the neutral grey.
 */
export function buildArms(
  configured: readonly BenchmarkArmSummary[],
  scorecard: BenchmarkScorecard | null | undefined,
  palette: { series: readonly string[]; neutral: string },
): ArmInfo[] {
  const scored = new Map((scorecard?.arms ?? []).map((a) => [a.ref, a]));
  const order: Array<{ ref: string; label: string; mode: BenchmarkArmMode }> = configured.map((a) => ({
    ref: a.ref,
    label: armText({ label: scored.get(a.ref)?.label ?? a.label, modelName: a.modelName }),
    mode: a.mode,
  }));
  for (const a of scorecard?.arms ?? []) {
    if (!order.some((o) => o.ref === a.ref)) order.push({ ref: a.ref, label: a.label, mode: a.mode });
  }
  let next = 0;
  return order.map((a, i) => {
    const control = scored.get(a.ref)?.control ?? a.mode === 'schema_only';
    const color = control ? palette.neutral : palette.series[next++ % palette.series.length];
    return { ...a, letter: armLetter(i), control, color };
  });
}

export function useArms(configured: readonly BenchmarkArmSummary[] | undefined, scorecard: BenchmarkScorecard | null | undefined): ArmInfo[] {
  const mode = useTheme().palette.mode;
  return useMemo(() => buildArms(configured ?? [], scorecard, BRAND_SERIES[mode]), [configured, scorecard, mode]);
}

/** A colour square that names nothing by itself (the label beside it does). */
export function swatchSx(color: string, size = 12) {
  return { width: size, height: size, borderRadius: 0.5, bgcolor: color, flexShrink: 0, display: 'inline-block' } as const;
}
