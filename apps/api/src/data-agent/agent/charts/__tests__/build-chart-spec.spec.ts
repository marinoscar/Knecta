import {
  buildChartSpec,
  chartMissingCaveat,
  CHART_COLUMNS_CHOSEN_CAVEAT,
  chooseFallbackIntent,
  dropPlaceholderSeries,
  validateChartIntent,
  toNumber,
  toLabel,
  ChartIntent,
  ChartIntentSchema,
  MAX_BAR_CATEGORIES,
  MAX_PIE_SLICES,
  chartAlternatives,
} from '../build-chart-spec';
import { ChartSpecSchema } from '../../nodes/executor.node';
import type { NumberFormat } from '../../../../common/format/number-format';

function ok(result: ReturnType<typeof buildChartSpec>) {
  if (!result.ok) throw new Error(`expected ok, got error: ${result.error}`);
  return result;
}

const intent = (over: Partial<ChartIntent>): ChartIntent => ({
  type: 'bar',
  x: 'region',
  y: ['revenue'],
  title: 'Revenue by region',
  ...over,
});

describe('toNumber', () => {
  it.each([
    [12, 12],
    [-3.5, -3.5],
    ['42', 42],
    [' 1.25 ', 1.25],
    ['-0.5', -0.5],
    ['1e3', 1000],
    ['1,234.50', 1234.5],
    [BigInt(9007), 9007],
  ])('parses %p', (input, expected) => {
    expect(toNumber(input)).toBe(expected);
  });

  it('parses decimal objects through toString', () => {
    expect(toNumber({ toString: () => '99.95' })).toBe(99.95);
  });

  it('returns null for null, undefined and empty strings', () => {
    expect(toNumber(null)).toBeNull();
    expect(toNumber(undefined)).toBeNull();
    expect(toNumber('  ')).toBeNull();
  });

  it('returns NaN for non-numeric values', () => {
    expect(toNumber('North')).toBeNaN();
    expect(toNumber(true)).toBeNaN();
    expect(toNumber(new Date())).toBeNaN();
    expect(toNumber(Infinity)).toBeNaN();
    expect(toNumber('12abc')).toBeNaN();
  });
});

describe('toLabel', () => {
  it('formats midnight dates as YYYY-MM-DD', () => {
    expect(toLabel(new Date('2025-03-01T00:00:00Z'))).toBe('2025-03-01');
    expect(toLabel('2025-03-01T00:00:00.000Z')).toBe('2025-03-01');
    expect(toLabel('2025-03-01 00:00:00')).toBe('2025-03-01');
  });

  it('formats date-times with a time as YYYY-MM-DD HH:mm', () => {
    expect(toLabel(new Date('2025-03-01T14:30:00Z'))).toBe('2025-03-01 14:30');
    expect(toLabel('2025-03-01T14:30:15')).toBe('2025-03-01 14:30');
    expect(toLabel('2025-03-01T16:30:00+02:00')).toBe('2025-03-01 14:30');
  });

  it('keeps plain strings and stringifies numbers', () => {
    expect(toLabel('North')).toBe('North');
    expect(toLabel('2025-03')).toBe('2025-03');
    expect(toLabel(2024)).toBe('2024');
    expect(toLabel(null)).toBeNull();
  });
});

describe('buildChartSpec — bar', () => {
  const columns = ['region', 'revenue', 'cost'];
  const rows = [
    ['North', '100.50', 60],
    ['South', 80, '40'],
    ['East', 120, 70],
  ];

  it('builds categories and one series per y column', () => {
    const { spec, notes } = ok(buildChartSpec(intent({ y: ['revenue', 'cost'] }), columns, rows));
    expect(spec.type).toBe('bar');
    expect(spec.categories).toEqual(['North', 'South', 'East']);
    expect(spec.series).toEqual([
      { label: 'revenue', data: [100.5, 80, 120] },
      { label: 'cost', data: [60, 40, 70] },
    ]);
    expect(spec.layout).toBe('vertical');
    expect(spec.xAxisLabel).toBe('region');
    expect(spec.yAxisLabel).toBeNull();
    expect(notes).toEqual([]);
    expect(ChartSpecSchema.safeParse(spec).success).toBe(true);
  });

  it('uses intent labels and horizontal layout', () => {
    const { spec } = ok(
      buildChartSpec(intent({ layout: 'horizontal', xAxisLabel: 'Region', yAxisLabel: 'Revenue ($)' }), columns, rows),
    );
    expect(spec.layout).toBe('horizontal');
    expect(spec.xAxisLabel).toBe('Region');
    expect(spec.yAxisLabel).toBe('Revenue ($)');
  });

  it('matches column names case-insensitively (Snowflake upper-cases)', () => {
    const { spec } = ok(buildChartSpec(intent({}), ['REGION', 'REVENUE'], [['North', 1], ['South', 2]]));
    expect(spec.series![0].data).toEqual([1, 2]);
  });

  it('skips rows with null category or measure and records it', () => {
    const { spec, notes } = ok(
      buildChartSpec(intent({}), ['region', 'revenue'], [['North', 10], [null, 5], ['South', null], ['East', 3]]),
    );
    expect(spec.categories).toEqual(['North', 'East']);
    expect(spec.series![0].data).toEqual([10, 3]);
    expect(notes).toContain('2 rows with null values left out of the chart');
  });

  it('adds repeated categories together and records it', () => {
    const { spec, notes } = ok(buildChartSpec(intent({}), ['region', 'revenue'], [['N', 1], ['N', 2], ['S', 4]]));
    expect(spec.categories).toEqual(['N', 'S']);
    expect(spec.series![0].data).toEqual([3, 4]);
    expect(notes[0]).toMatch(/repeated category/);
  });

  it('keeps the top 50 categories by value and records the cut', () => {
    const rows60 = Array.from({ length: 60 }, (_, i) => [`c${i}`, i]);
    const { spec, notes } = ok(buildChartSpec(intent({}), ['region', 'revenue'], rows60));
    expect(spec.categories).toHaveLength(MAX_BAR_CATEGORIES);
    // c0..c9 are the smallest and are cut; original order kept
    expect(spec.categories![0]).toBe('c10');
    expect(spec.categories![49]).toBe('c59');
    expect(spec.series![0].data[0]).toBe(10);
    expect(notes).toContain('Chart shows the top 50 of 60 categories by value');
  });

  it('truncates long titles to 60 characters', () => {
    const { spec } = ok(buildChartSpec(intent({ title: 'x'.repeat(100) }), columns, rows));
    expect(spec.title.length).toBeLessThanOrEqual(60);
    expect(ChartSpecSchema.safeParse(spec).success).toBe(true);
  });

  it('derives a title when the intent title is empty', () => {
    const { spec } = ok(buildChartSpec(intent({ title: '' }), columns, rows));
    expect(spec.title).toBe('revenue by region');
  });
});

describe('buildChartSpec — pivot by series', () => {
  const columns = ['month', 'region', 'revenue'];
  const rows = [
    ['2025-01-01T00:00:00Z', 'North', 10],
    ['2025-01-01T00:00:00Z', 'South', 20],
    ['2025-02-01T00:00:00Z', 'North', 15],
    ['2025-02-01T00:00:00Z', 'South', 25],
    ['2025-03-01T00:00:00Z', 'North', 12],
  ];

  it('creates one series per distinct series value', () => {
    const { spec, notes } = ok(
      buildChartSpec(intent({ type: 'line', x: 'month', series: 'region' }), columns, rows),
    );
    expect(spec.type).toBe('line');
    expect(spec.categories).toEqual(['2025-01-01', '2025-02-01', '2025-03-01']);
    expect(spec.series).toEqual([
      { label: 'North', data: [10, 15, 12] },
      { label: 'South', data: [20, 25, 0] },
    ]);
    expect(spec.yAxisLabel).toBe('revenue');
    expect(spec.layout).toBeUndefined();
    expect(notes).toContain('1 missing value shown as 0 in the chart');
  });

  it('keeps the top 10 series', () => {
    const many = Array.from({ length: 12 }, (_, i) => ['2025-01', `s${i}`, i + 1]);
    const { spec, notes } = ok(buildChartSpec(intent({ x: 'month', series: 'region' }), columns, many));
    expect(spec.series).toHaveLength(10);
    expect(spec.series!.map((s) => s.label)).not.toContain('s0');
    expect(notes.some((n) => n.includes('top 10 of 12 series'))).toBe(true);
  });

  it('errors when the series column is missing', () => {
    const r = buildChartSpec(intent({ x: 'month', series: 'country' }), columns, rows);
    expect(r).toEqual({ ok: false, error: 'Chart column "country" is not in the query result' });
  });
});

describe('buildChartSpec — line', () => {
  it('keeps all categories (no 50 cut) and preserves time order', () => {
    const rows = Array.from({ length: 80 }, (_, i) => [new Date(Date.UTC(2020, 0, 1 + i)), 80 - i]);
    const { spec, notes } = ok(buildChartSpec(intent({ type: 'line', x: 'day', y: ['n'] }), ['day', 'n'], rows));
    expect(spec.categories).toHaveLength(80);
    expect(spec.categories![0]).toBe('2020-01-01');
    expect(spec.categories![79]).toBe('2020-03-20');
    expect(notes).toEqual([]);
  });
});

describe('buildChartSpec — pie', () => {
  it('builds slices sorted by value', () => {
    const { spec } = ok(
      buildChartSpec(intent({ type: 'pie' }), ['region', 'revenue'], [['A', 30], ['B', '70'], ['C', 10]]),
    );
    expect(spec).toEqual({
      type: 'pie',
      title: 'Revenue by region',
      slices: [
        { label: 'B', value: 70 },
        { label: 'A', value: 30 },
        { label: 'C', value: 10 },
      ],
      alternatives: ['bar', 'pie'],
    });
  });

  it('groups more than 8 slices into "Other"', () => {
    const rows = Array.from({ length: 12 }, (_, i) => [`s${i}`, i + 1]);
    const { spec, notes } = ok(buildChartSpec(intent({ type: 'pie' }), ['region', 'revenue'], rows));
    expect(spec.slices).toHaveLength(8);
    expect(spec.slices![0]).toEqual({ label: 's11', value: 12 });
    // s0..s4 (values 1..5) grouped: 15
    expect(spec.slices![7]).toEqual({ label: 'Other', value: 15 });
    expect(notes).toContain('5 smallest slices grouped as "Other"');
    expect(ChartSpecSchema.safeParse(spec).success).toBe(true);
  });

  it('uses only the first y column', () => {
    const { spec } = ok(
      buildChartSpec(intent({ type: 'pie', y: ['revenue', 'cost'] }), ['region', 'revenue', 'cost'], [['A', 1, 100]]),
    );
    expect(spec.slices).toEqual([{ label: 'A', value: 1 }]);
  });

  it('leaves out zero and negative values with a note', () => {
    const { spec, notes } = ok(
      buildChartSpec(intent({ type: 'pie' }), ['region', 'revenue'], [['A', 5], ['B', 0], ['C', -2]]),
    );
    expect(spec.slices).toEqual([{ label: 'A', value: 5 }]);
    expect(notes[0]).toMatch(/2 zero or negative values/);
  });

  it('errors when no value is positive', () => {
    const r = buildChartSpec(intent({ type: 'pie' }), ['region', 'revenue'], [['A', -1]]);
    expect(r.ok).toBe(false);
  });
});

describe('buildChartSpec — scatter', () => {
  const columns = ['product', 'price', 'qty'];
  const rows = [
    ['A', '9.99', 100],
    ['B', 20, '50'],
    ['C', null, 10],
  ];

  it('builds points from two numeric columns with an optional label', () => {
    const { spec, notes } = ok(
      buildChartSpec(intent({ type: 'scatter', x: 'price', y: ['qty'], series: 'product' }), columns, rows),
    );
    expect(spec.points).toEqual([
      { x: 9.99, y: 100, label: 'A' },
      { x: 20, y: 50, label: 'B' },
    ]);
    expect(spec.xAxisLabel).toBe('price');
    expect(spec.yAxisLabel).toBe('qty');
    expect(notes).toContain('1 row with null values left out of the chart');
    expect(ChartSpecSchema.safeParse(spec).success).toBe(true);
  });

  it('errors when x is not numeric', () => {
    const r = buildChartSpec(intent({ type: 'scatter', x: 'product', y: ['qty'] }), columns, rows);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/scatter chart needs two numeric columns/);
  });
});

describe('buildChartSpec — errors', () => {
  it('returns an error for a column missing from the result', () => {
    expect(buildChartSpec(intent({ x: 'country' }), ['region', 'revenue'], [['N', 1]])).toEqual({
      ok: false,
      error: 'Chart column "country" is not in the query result',
    });
    expect(buildChartSpec(intent({ y: ['profit'] }), ['region', 'revenue'], [['N', 1]])).toEqual({
      ok: false,
      error: 'Chart column "profit" is not in the query result',
    });
  });

  it('returns an error for a non-numeric measure', () => {
    const r = buildChartSpec(intent({ y: ['region'] }), ['region', 'revenue'], [['North', 1]]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Column "region" is not numeric/);
  });

  it('returns an error for an all-null measure', () => {
    const r = buildChartSpec(intent({}), ['region', 'revenue'], [['North', null]]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/no numeric values/);
  });

  it('returns an error for an empty result', () => {
    expect(buildChartSpec(intent({}), ['region', 'revenue'], []).ok).toBe(false);
  });

  it('never throws on malformed input', () => {
    expect(buildChartSpec(null as any, [], [[1]]).ok).toBe(false);
    expect(buildChartSpec(intent({ y: [] }), ['region'], [['a']]).ok).toBe(false);
    expect(buildChartSpec(intent({ type: 'heatmap' as any }), ['region', 'revenue'], [['a', 1]]).ok).toBe(false);
  });
});

describe('buildChartSpec — chart values equal result values (property-style)', () => {
  // Small deterministic PRNG so the test is reproducible.
  function rng(seed: number) {
    let s = seed;
    return () => {
      s = (s * 1664525 + 1013904223) % 4294967296;
      return s / 4294967296;
    };
  }

  it('bar/line series hold exactly the result values for unique categories', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const rand = rng(seed);
      const n = 1 + Math.floor(rand() * 45);
      const ys = 1 + Math.floor(rand() * 3);
      const columns = ['cat', ...Array.from({ length: ys }, (_, i) => `m${i}`)];
      const rows = Array.from({ length: n }, (_, r) => [
        `k${r}`,
        ...Array.from({ length: ys }, () => {
          const v = Math.round((rand() * 2000 - 1000) * 100) / 100;
          // Mix representations: numbers, numeric strings
          return rand() < 0.5 ? v : String(v);
        }),
      ]);
      const type = rand() < 0.5 ? 'bar' : 'line';
      const { spec } = ok(buildChartSpec({ type, x: 'cat', y: columns.slice(1), title: 't' }, columns, rows));
      expect(spec.categories).toEqual(rows.map((r) => r[0]));
      spec.series!.forEach((s, i) => {
        expect(s.label).toBe(columns[i + 1]);
        expect(s.data).toEqual(rows.map((r) => Number(r[i + 1])));
      });
    }
  });

  it('pie slices sum to the result total of positive values', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const rand = rng(seed + 100);
      const n = 1 + Math.floor(rand() * 20);
      const rows = Array.from({ length: n }, (_, r) => [`k${r}`, Math.round(rand() * 1000) + 1]);
      const { spec } = ok(buildChartSpec({ type: 'pie', x: 'cat', y: ['v'], title: 't' }, ['cat', 'v'], rows));
      const total = rows.reduce((s, r) => s + (r[1] as number), 0);
      expect(spec.slices!.reduce((s, x) => s + x.value, 0)).toBeCloseTo(total, 6);
      expect(spec.slices!.length).toBeLessThanOrEqual(8);
    }
  });

  it('scatter points hold exactly the result pairs', () => {
    const rand = rng(7);
    const rows = Array.from({ length: 40 }, () => [rand() * 100, rand() * 100]);
    const { spec } = ok(buildChartSpec({ type: 'scatter', x: 'a', y: ['b'], title: 't' }, ['a', 'b'], rows));
    expect(spec.points).toEqual(rows.map(([x, y]) => ({ x, y })));
  });
});

describe('validateChartIntent', () => {
  it('accepts an intent whose columns are in expectedColumns', () => {
    expect(validateChartIntent(intent({}), ['region', 'revenue'])).toBeNull();
    expect(validateChartIntent(intent({}), ['REGION', 'REVENUE'])).toBeNull();
  });

  it('rejects a column not in expectedColumns', () => {
    expect(validateChartIntent(intent({ y: ['profit'] }), ['region', 'revenue'])).toMatch(/"profit"/);
    expect(validateChartIntent(intent({ series: 'country' }), ['region', 'revenue'])).toMatch(/"country"/);
  });

  it('rejects missing or malformed intents', () => {
    expect(validateChartIntent(null, ['a'])).toBe('no chart intent');
    expect(validateChartIntent({ type: 'bar', x: 'a', y: [] } as any, ['a'])).toBe('chart intent is malformed');
  });

  it('skips the expected-columns check when none are declared', () => {
    expect(validateChartIntent(intent({}), [])).toBeNull();
  });

  it('schema accepts null optionals (OpenAI strict output)', () => {
    expect(
      ChartIntentSchema.safeParse({ ...intent({}), series: null, xAxisLabel: null, yAxisLabel: null, layout: null }).success,
    ).toBe(true);
  });
});

describe('chooseFallbackIntent', () => {
  it('time-like column with numeric columns gives a line chart', () => {
    const r = chooseFallbackIntent('bar', ['order_month', 'revenue', 'orders'], [['2025-01-01', '10.5', 3]], 'Trend');
    expect(r).toEqual({ type: 'line', x: 'order_month', y: ['revenue', 'orders'], series: null, title: 'Trend' });
  });

  it('treats Date values and integer year columns as time', () => {
    expect(chooseFallbackIntent('bar', ['d', 'v'], [[new Date(), 1]], 't')!.type).toBe('line');
    expect(chooseFallbackIntent('bar', ['year', 'v'], [[2024, 1.5]], 't')).toMatchObject({ type: 'line', x: 'year', y: ['v'] });
  });

  it('does not treat days_to_ship as time', () => {
    expect(chooseFallbackIntent('bar', ['region', 'days_to_ship'], [['N', 3]], 't')).toMatchObject({
      type: 'bar',
      x: 'region',
      y: ['days_to_ship'],
    });
  });

  it('time column with one text column pivots by it', () => {
    expect(chooseFallbackIntent('line', ['month', 'region', 'revenue'], [['2025-01', 'N', 1]], 't')).toEqual({
      type: 'line',
      x: 'month',
      y: ['revenue'],
      series: 'region',
      title: 't',
    });
  });

  it('one text column with numeric columns gives a bar chart', () => {
    expect(chooseFallbackIntent('bar', ['region', 'revenue'], [['N', 1]], '')).toEqual({
      type: 'bar',
      x: 'region',
      y: ['revenue'],
      title: 'revenue by region',
    });
  });

  it('honours a requested pie for one text column', () => {
    expect(chooseFallbackIntent('pie', ['region', 'revenue', 'cost'], [['N', 1, 2]], 't')).toEqual({
      type: 'pie',
      x: 'region',
      y: ['revenue'],
      title: 't',
    });
  });

  it('honours a requested scatter with two numeric columns', () => {
    expect(chooseFallbackIntent('scatter', ['price', 'qty'], [[1.5, 2]], 't')).toMatchObject({
      type: 'scatter',
      x: 'price',
      y: ['qty'],
    });
  });

  it('returns null otherwise', () => {
    expect(chooseFallbackIntent('bar', ['a', 'b'], [['x', 'y']], 't')).toBeNull(); // no numeric
    expect(chooseFallbackIntent('bar', ['a', 'b', 'v'], [['x', 'y', 1]], 't')).toBeNull(); // two text columns
    expect(chooseFallbackIntent('bar', ['v'], [], 't')).toBeNull(); // no rows
  });
});

describe('dropPlaceholderSeries (#953)', () => {
  const columns = ['region', 'revenue'];

  it.each(['NULL', 'null', '', '  ', 'None', 'n/a'])('reads series %p as none, so the intent is valid', (series) => {
    const read = dropPlaceholderSeries(intent({ series }), columns, columns)!;
    expect(read).toEqual({ ...intent({}), series: null });
    expect(validateChartIntent(read, columns)).toBeNull();
    expect(ok(buildChartSpec(read, columns, [['N', 1]])).spec.categories).toEqual(['N']);
  });

  it('keeps a real but unknown series, which is refused', () => {
    const read = dropPlaceholderSeries(intent({ series: 'country' }), columns, columns);
    expect(read!.series).toBe('country');
    expect(validateChartIntent(read, columns)).toMatch(/"country"/);
  });

  it('keeps a series that names an expected or a result column', () => {
    expect(dropPlaceholderSeries(intent({ series: 'NA' }), [...columns, 'na'], columns)!.series).toBe('NA');
    expect(dropPlaceholderSeries(intent({ series: 'None' }), columns, [...columns, 'None'])!.series).toBe('None');
  });

  it('never guesses for x or y', () => {
    const x = dropPlaceholderSeries(intent({ x: 'NULL', series: 'NULL' }), columns, columns);
    expect(validateChartIntent(x, columns)).toMatch(/"NULL"/);
    const y = dropPlaceholderSeries(intent({ y: ['NULL'] }), columns, columns);
    expect(validateChartIntent(y, columns)).toMatch(/"NULL"/);
  });

  it('passes an absent intent through', () => {
    expect(dropPlaceholderSeries(null, columns, columns)).toBeNull();
  });
});

describe('chooseFallbackIntent — identifier category (#953)', () => {
  const columns = ['salesperson_id', 'times_met_quota'];
  const rows = [
    [280, '5'],
    [283, '3'],
  ];

  it('takes the only group-by column as the category of a requested bar', () => {
    const r = chooseFallbackIntent('bar', columns, rows, '', ['SALESPERSON_ID'])!;
    expect(r).toEqual({ type: 'bar', x: 'salesperson_id', y: ['times_met_quota'], title: 'times_met_quota by salesperson_id' });
    const { spec } = ok(buildChartSpec(r, columns, rows));
    expect(spec.categories).toEqual(['280', '283']);
    expect(spec.series).toEqual([{ label: 'times_met_quota', data: [5, 3] }]);
  });

  it('takes it for a requested pie, with one measure', () => {
    expect(chooseFallbackIntent('pie', [...columns, 'quota'], [[280, '5', 1]], 't', ['salesperson_id'])).toEqual({
      type: 'pie',
      x: 'salesperson_id',
      y: ['times_met_quota'],
      title: 't',
    });
  });

  it.each([
    ['no group-by columns are known', undefined],
    ['the step groups by nothing', []],
    ['the step groups by two columns', ['salesperson_id', 'region_id']],
    ['the group-by column is not in the result', ['region_id']],
  ])('gives no chart when %s', (_why, groupBy) => {
    expect(chooseFallbackIntent('bar', columns, rows, 't', groupBy)).toBeNull();
  });

  it('gives no chart without a measure, for a fractional column, or for another chart type', () => {
    expect(chooseFallbackIntent('bar', ['id'], [[1], [2]], 't', ['id'])).toBeNull();
    expect(chooseFallbackIntent('bar', ['rate', 'n'], [[0.5, 1]], 't', ['rate'])).toBeNull();
    expect(chooseFallbackIntent('line', columns, rows, 't', ['salesperson_id'])).toBeNull();
  });

  it('leaves the other choices as they were', () => {
    const named = chooseFallbackIntent('bar', ['id', 'name', 'n'], [[1, 'A', 2]], 't', ['id']);
    expect(named).toEqual(chooseFallbackIntent('bar', ['id', 'name', 'n'], [[1, 'A', 2]], 't'));
    expect(chooseFallbackIntent('bar', ['year', 'n'], [[2024, 2]], 't', ['year'])).toMatchObject({ type: 'line', x: 'year' });
  });
});

describe('chart caveats (#953)', () => {
  const missing = (over: Partial<ChartIntent>, rows: unknown[][]) => {
    const r = buildChartSpec(intent(over), ['region', 'revenue'], rows);
    if (r.ok) throw new Error('expected no chart');
    return chartMissingCaveat(r.cause);
  };

  it('says in plain words why a chart is missing', () => {
    const noColumns = 'No chart is shown: the result has no columns that suit one.';
    expect(missing({ x: 'NULL' }, [['N', 1]])).toBe(noColumns);
    expect(missing({ y: ['NULL'] }, [['N', 1]])).toBe(noColumns);
    expect(missing({}, [['N', 'secret']])).toBe(noColumns);
    expect(missing({}, [])).toBe('No chart is shown: the query returned no rows.');
    expect(missing({}, [['N', null]])).toBe('No chart is shown: the result has no values to draw.');
    expect(missing({}, [[null, 1]])).toBe('No chart is shown: the result has no values to draw.');
    expect(missing({ type: 'scatter', x: 'revenue' }, [['N', null]])).toBe('No chart is shown: the result has no values to draw.');
    expect(missing({ type: 'pie' }, [['N', 0]])).toBe(
      'No chart is shown: a pie chart needs values above zero, and the result has none.',
    );
    expect(chartMissingCaveat('no_result')).toBe('No chart is shown: there is no result to draw one from.');
    expect(chartMissingCaveat('failed')).toBe('No chart is shown: it could not be drawn.');
    expect(CHART_COLUMNS_CHOSEN_CAVEAT).not.toMatch(/expected columns|intent|null/i);
  });
});

describe('chartAlternatives (DA4.21)', () => {
  const rows = [
    ['Permian', 128],
    ['Eagle Ford', 97],
    ['Bakken', 64],
  ];

  it('offers bar, line and pie for one positive series of few categories', () => {
    const r = buildChartSpec({ type: 'bar', x: 'region', y: ['orders'], title: 'Orders' }, ['region', 'orders'], rows);
    expect(r.ok && r.spec.alternatives).toEqual(['bar', 'line', 'pie']);
  });

  it('leaves out pie for several series, a zero or negative value, or too many categories', () => {
    const two = buildChartSpec({ type: 'line', x: 'r', y: ['a', 'b'], title: 't' }, ['r', 'a', 'b'], [['x', 1, 2], ['y', 3, 4]]);
    expect(two.ok && two.spec.alternatives).toEqual(['bar', 'line']);
    const zero = buildChartSpec({ type: 'bar', x: 'r', y: ['a'], title: 't' }, ['r', 'a'], [['x', 0], ['y', 3]]);
    expect(zero.ok && zero.spec.alternatives).toEqual(['bar', 'line']);
    const many = Array.from({ length: MAX_PIE_SLICES + 1 }, (_, i) => [`c${i}`, i + 1]);
    const wide = buildChartSpec({ type: 'bar', x: 'r', y: ['a'], title: 't' }, ['r', 'a'], many);
    expect(wide.ok && wide.spec.alternatives).toEqual(['bar', 'line']);
  });

  it('a pie can be a bar; a scatter stays a scatter', () => {
    const pie = buildChartSpec({ type: 'pie', x: 'region', y: ['orders'], title: 'Orders' }, ['region', 'orders'], rows);
    expect(pie.ok && pie.spec.alternatives).toEqual(['bar', 'pie']);
    const scatter = buildChartSpec({ type: 'scatter', x: 'a', y: ['b'], title: 't' }, ['a', 'b'], [[1, 2], [3, 4]]);
    expect(scatter.ok && scatter.spec.alternatives).toEqual(['scatter']);
  });

  it('chartAlternatives always includes the spec type', () => {
    expect(chartAlternatives({ type: 'pie', title: 't', slices: [] })).toEqual(['pie']);
  });
});

describe('number formats of a chart (NF.3, #1487)', () => {
  const amount: NumberFormat = { kind: 'amount', decimals: 2, currency: 'USD', source: 'model' };
  const count: NumberFormat = { kind: 'count', decimals: 0, source: 'sql' };
  const columns = ['region', 'revenue', 'orders', 'month'];
  const rows = [
    ['North', '12480350.75', 120, 1],
    ['South', '15906120.40', 80, 2],
  ];
  const formats = [null, amount, count, null];
  const built = (over: Partial<ChartIntent>, f: Array<NumberFormat | null> = formats) =>
    ok(buildChartSpec(intent(over), columns, rows, f)).spec;

  it.each(['bar', 'line', 'pie'] as const)('states the measure format of a %s chart and keeps the raw numbers', (type) => {
    const spec = built({ type });
    expect(spec.valueFormat).toEqual(amount);
    expect(spec.xFormat).toBeUndefined();
    const numbers = type === 'pie' ? spec.slices!.map((s) => s.value) : spec.series![0].data;
    expect([...numbers].sort()).toEqual([12480350.75, 15906120.4]);
    expect(spec.series?.[0].format).toBeUndefined();
  });

  it('takes the format of the first measure and marks only the series that differ', () => {
    const spec = built({ y: ['revenue', 'orders'] });
    expect(spec.valueFormat).toEqual(amount);
    expect(spec.series![0]).not.toHaveProperty('format');
    expect(spec.series![1].format).toEqual(count);
  });

  it('does not mark a series whose format writes the same, whatever rule decided it', () => {
    const spec = built({ y: ['revenue', 'orders'] }, [null, amount, { ...amount, source: 'sql' }, null]);
    expect(spec.series![1]).not.toHaveProperty('format');
  });

  it('gives every series of a pivot the one measure format', () => {
    const spec = built({ x: 'month', series: 'region' });
    expect(spec.valueFormat).toEqual(amount);
    expect(spec.series).toHaveLength(2);
    for (const s of spec.series!) expect(s).not.toHaveProperty('format');
  });

  it('states the format of both axes of a scatter', () => {
    const spec = built({ type: 'scatter', x: 'orders', y: ['revenue'] });
    expect(spec.xFormat).toEqual(count);
    expect(spec.valueFormat).toEqual(amount);
  });

  it('keeps the format on the alternatives-bearing spec and adds nothing without formats', () => {
    const unformatted = ok(buildChartSpec(intent({}), columns, rows)).spec;
    for (const spec of [unformatted, built({}, []), built({ type: 'scatter', x: 'orders' }, [null, null, null, null])]) {
      expect(spec).not.toHaveProperty('valueFormat');
      expect(spec).not.toHaveProperty('xFormat');
    }
  });
});
