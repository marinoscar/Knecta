/**
 * The number axes of a chart (NF.3): short tick labels that do not read the
 * same, a width that holds the longest of them, and full values elsewhere.
 */
import type { AxisValueFormatterContext } from '@mui/x-charts';
import type { NumberFormat } from '../../types';
import { formatNumberCell, tickLabeller } from '../../ui/numberFormat';

const CHARACTER_WIDTH = 7;
/** Room for the rotated axis title and the tick marks. */
const TITLE_ROOM = 36;
const TICK_ROOM = 14;
const MIN_WIDTH = 45;
const MAX_WIDTH = 120;

/** The full value, as the result table writes it; nothing for no value. */
export const fullValue = (format: NumberFormat) => (value: number | null | undefined) =>
  value === null || value === undefined ? '' : formatNumberCell(value, format);

/** About the ticks the chart will draw from `low` to `high`: steps of 1, 2 or 5, about five of them. */
export function roughTicks(low: number, high: number): number[] {
  if (!Number.isFinite(low) || !Number.isFinite(high)) return [];
  const span = high - low;
  if (span <= 0) return [low];
  const power = 10 ** Math.floor(Math.log10(span / 5));
  const error = span / 5 / power;
  const step = power * (error >= 7.5 ? 10 : error >= 3.5 ? 5 : error >= 1.5 ? 2 : 1);
  const first = Math.floor(low / step);
  const last = Math.ceil(high / step);
  return Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)));
}

/** The width of a vertical number axis: its longest tick label plus room for the title. */
export function axisWidth(values: number[], format: NumberFormat, titled: boolean, fromZero = false): number {
  let low = fromZero ? 0 : Infinity;
  let high = fromZero ? 0 : -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    low = Math.min(low, v);
    high = Math.max(high, v);
  }
  const ticks = roughTicks(low, high);
  const label = tickLabeller(ticks, format);
  // The ends of the data too: the chart may draw closer steps than these
  const longest = Math.max(0, ...[...ticks, ...(ticks.length ? [low, high] : [])].map((v) => label(v).length));
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest * CHARACTER_WIDTH + (titled ? TITLE_ROOM : TICK_ROOM)));
}

/** A tick is short (and unlike its neighbours); a tooltip has the full value. */
export function axisValueFormatter(format: NumberFormat) {
  return (value: number, context: AxisValueFormatterContext): string => {
    if (context.location !== 'tick') return fullValue(format)(value);
    const scale = context.scale as { ticks?: (count?: unknown) => number[] };
    const ticks = scale.ticks?.(context.tickNumber) ?? [];
    return tickLabeller(ticks, format)(value);
  };
}

interface ValueAxisOptions {
  label?: string | null;
  format: NumberFormat;
  values: number[];
  /** Bars start at zero. */
  fromZero?: boolean;
  /** False for a horizontal axis, which takes no width. */
  sized?: boolean;
}

/** The configuration of an axis of numbers. */
export function valueAxis({ label, format, values, fromZero, sized = true }: ValueAxisOptions) {
  return {
    label: label ?? undefined,
    valueFormatter: axisValueFormatter(format),
    // A count has no half steps
    ...(format.kind === 'count' ? { tickMinStep: 1 } : {}),
    ...(sized ? { width: axisWidth(values, format, Boolean(label), fromZero) } : {}),
  };
}
