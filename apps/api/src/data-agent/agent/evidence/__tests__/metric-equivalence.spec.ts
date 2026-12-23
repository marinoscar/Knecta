/** #564: formulas that mean the same count as applied as defined. */
import { metricUsage } from '../build-evidence';

const C = 'FAILURE.IS_EQUIPMENT_FAILURE = TRUE';
const X = 'FAILURE.DOWNTIME_HOURS';
const usage = (definition: string, computed: string) =>
  metricUsage([`SELECT SITE, ${computed} AS downtime FROM OPS.FAILURE GROUP BY SITE`], [{ name: 'downtime', expression: definition }])[0]?.usage;

describe('metric conformance equivalences', () => {
  const definitions = [`SUM(${X}) FILTER (WHERE ${C})`, `SUM(CASE WHEN ${C} THEN ${X} END)`];
  const computed = [
    `COALESCE(SUM(CASE WHEN ${C} THEN ${X} END), 0)`,
    `SUM(IFF(${C}, ${X}, 0))`,
    `SUM(IFF((${C}), ${X}, NULL))`,
    `SUM(CASE WHEN ${C} THEN ${X} ELSE 0 END)`,
    `NVL(SUM(CASE WHEN (${C}) THEN (${X}) ELSE 0.0 END), 0)`,
    `SUM(${X}) FILTER (WHERE ${C})`,
    `SUM(CASE WHEN f.IS_EQUIPMENT_FAILURE = TRUE THEN f."DOWNTIME_HOURS" ELSE 0 END)`,
    `ROUND(COALESCE(SUM(CASE WHEN ${C} THEN ${X} END), 0), 2)`,
  ];
  it.each(definitions.flatMap((d) => computed.map((c) => [d, c])))('%s = %s', (d, c) => {
    expect(usage(d, c)).toBe('verbatim');
  });

  it('a definition with ELSE 0 matches SQL without it', () => {
    expect(usage(`SUM(CASE WHEN ${C} THEN ${X} ELSE 0 END)`, `SUM(CASE WHEN ${C} THEN ${X} END)`)).toBe('verbatim');
  });

  it('works inside a ratio', () => {
    const d = `SUM(${X}) FILTER (WHERE ${C}) / NULLIF(COUNT(*) FILTER (WHERE ${C}), 0)`;
    expect(usage(d, `COALESCE(SUM(IFF(${C}, ${X}, 0)), 0) / NULLIF(COUNT(CASE WHEN ${C} THEN 1 ELSE NULL END), 0)`)).toBe('verbatim');
  });

  it.each(['AVG', 'MIN', 'MAX', 'COUNT'])('ELSE 0 changes %s: not the same', (fn) => {
    const d = `${fn}(${X}) FILTER (WHERE ${C})`;
    expect(usage(d, `${fn}(CASE WHEN ${C} THEN ${X} ELSE 0 END)`)).toBe('adapted');
    expect(usage(d, `${fn}(IFF(${C}, ${X}, 0))`)).toBe('adapted');
    expect(usage(d, `${fn}(CASE WHEN ${C} THEN ${X} END)`)).toBe('verbatim');
  });

  it('another condition, another default or no condition is not the same', () => {
    const d = definitions[0];
    expect(usage(d, `SUM(CASE WHEN FAILURE.IS_PLANNED = TRUE THEN ${X} END)`)).toBe('adapted');
    expect(usage(d, `SUM(CASE WHEN ${C} THEN ${X} ELSE 1 END)`)).toBe('adapted');
    expect(usage(d, `SUM(${X})`)).toBe('adapted');
  });

  it('text that cannot be read never throws', () => {
    expect(usage(definitions[0], `SUM(CASE WHEN ${C} THEN ${X} END`)).toBe('adapted');
    expect(metricUsage(["SELECT 'open"], [{ name: 'a', expression: 'SUM(x' }])).toEqual([]);
  });
});
