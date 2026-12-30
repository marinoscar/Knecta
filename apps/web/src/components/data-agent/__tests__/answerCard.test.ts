import { describe, it, expect } from 'vitest';
import {
  cellText,
  chartTable,
  chartTypesOf,
  compareCells,
  convertChartSpec,
  displayLabel,
  fileNameFrom,
  isCardAnswer,
  sortRows,
  splitHeadline,
  tableSteps,
  toCsv,
  toTsv,
} from '../answerCard';
import type { ChartSpec, DataChatMessage, ResultColumn } from '../../../types';

const columns: ResultColumn[] = [
  { name: 'region', label: 'Region', type: 'string' },
  { name: 'overdue_orders', label: 'overdue_orders', type: 'number' },
  { name: 'first_due', label: 'First due date', type: 'date' },
];

function message(over: Partial<DataChatMessage> = {}, metadata: DataChatMessage['metadata'] = {}): DataChatMessage {
  return {
    id: 'm1',
    chatId: 'c1',
    role: 'assistant',
    content: 'Answer',
    status: 'complete',
    createdAt: '2026-12-21T00:00:00Z',
    metadata,
    ...over,
  } as DataChatMessage;
}

const withRows = {
  stepResults: [
    {
      stepId: 1,
      description: 'Overdue by region',
      strategy: 'sql',
      sqlResult: { rowCount: 2, columns: ['region', 'overdue_orders', 'first_due'], data: '', rows: [['Permian', 128, null]] },
      columns,
    },
  ],
};

describe('isCardAnswer', () => {
  it('is true for a completed data answer with stored rows', () => {
    expect(isCardAnswer(message({}, withRows))).toBe(true);
  });

  it('is false for older messages, conversational and information answers, and unfinished ones', () => {
    const old = { stepResults: [{ stepId: 1, description: 'x', strategy: 'sql', sqlResult: { rowCount: 1, columns: ['a'], data: 'a\n---\n1' } }] };
    expect(isCardAnswer(message({}, old))).toBe(false);
    expect(isCardAnswer(message({}, { ...withRows, plan: { complexity: 'conversational', intent: '', steps: [] } }))).toBe(false);
    expect(isCardAnswer(message({}, { ...withRows, plan: { complexity: 'information', intent: '', steps: [] } }))).toBe(false);
    expect(isCardAnswer(message({ status: 'generating' }, withRows))).toBe(false);
    expect(isCardAnswer(message({ role: 'user' }, withRows))).toBe(false);
  });

  it('falls back to the column names when a step has no labelled columns', () => {
    const meta = { stepResults: [{ ...withRows.stepResults[0], columns: undefined }] };
    expect(tableSteps(message({}, meta))[0].columns.map((c) => c.label)).toEqual(['region', 'overdue_orders', 'first_due']);
  });
});

describe('splitHeadline', () => {
  it('takes the first plain paragraph as the headline', () => {
    expect(splitHeadline('Permian leads: **128**.\n\nEagle Ford follows.')).toEqual({
      headline: 'Permian leads: **128**.',
      rest: 'Eagle Ford follows.',
    });
  });

  it('keeps a heading, table or list first block in the narrative', () => {
    expect(splitHeadline('# Title\n\ntext').headline).toBeNull();
    expect(splitHeadline('| a |\n|---|\n| 1 |').headline).toBeNull();
    expect(splitHeadline('- one\n- two').headline).toBeNull();
    expect(splitHeadline('')).toEqual({ headline: null, rest: '' });
  });
});

describe('displayLabel', () => {
  it('keeps a business label and humanizes a bare column name', () => {
    expect(displayLabel(columns[0])).toBe('Region');
    expect(displayLabel({ name: 'avg_days_overdue', label: 'avg_days_overdue', type: 'number' })).toBe('Avg days overdue');
    expect(displayLabel({ name: 't.orderMonth', label: 't.orderMonth', type: 'date' })).toBe('Order month');
  });
});

describe('sorting', () => {
  it('sorts numbers numerically, text naturally and dates by time, with nulls last', () => {
    expect(sortRows([[10], [9], [null], ['100']], 0, 'number', 'asc')).toEqual([[9], [10], ['100'], [null]]);
    expect(sortRows([[10], [9], [null], ['100']], 0, 'number', 'desc')).toEqual([['100'], [10], [9], [null]]);
    expect(sortRows([['b'], ['A'], ['a10'], ['a9']], 0, 'string', 'asc')).toEqual([['A'], ['a9'], ['a10'], ['b']]);
    expect(
      sortRows([['2026-12-03'], ['2026-01-15T10:00:00Z'], [null], ['2025-12-31']], 0, 'date', 'desc'),
    ).toEqual([['2026-12-03'], ['2026-01-15T10:00:00Z'], ['2025-12-31'], [null]]);
  });

  it('is stable and returns the original order without a column', () => {
    const rows = [['x', 1], ['y', 1], ['z', 0]];
    expect(sortRows(rows, 1, 'number', 'desc')).toEqual([['x', 1], ['y', 1], ['z', 0]]);
    expect(sortRows(rows, null, 'number', 'asc')).toBe(rows);
    expect(compareCells(null, null, 'string', 'asc')).toBe(0);
  });
});

describe('export', () => {
  const rows = [
    ['Permian', 128, '2026-12-01T00:00:00.000Z'],
    ['Gulf, "Coast"', -3.5, null],
    ['=SUM(A1)', 0, null],
  ];

  it('copies tab-separated text with the labels as header', () => {
    expect(toTsv(columns, rows).split('\n')).toEqual([
      'Region\tOverdue orders\tFirst due date',
      'Permian\t128\t2026-12-01T00:00:00.000Z',
      'Gulf, "Coast"\t-3.5\t',
      '=SUM(A1)\t0\t',
    ]);
  });

  it('writes CSV with column names, quoting and a formula guard', () => {
    expect(toCsv(columns, rows).split('\r\n')).toEqual([
      'region,overdue_orders,first_due',
      'Permian,128,2026-12-01T00:00:00.000Z',
      '"Gulf, ""Coast""",-3.5,',
      "'=SUM(A1),0,",
    ]);
  });

  it('formats cells for display', () => {
    expect(cellText('2026-12-01T00:00:00.000Z', { type: 'date' })).toBe('2026-12-01');
    expect(cellText(null, { type: 'string' })).toBe('');
    expect(cellText('Permian', { type: 'string' })).toBe('Permian');
    expect(fileNameFrom('Overdue work orders by region', 'x')).toBe('overdue-work-orders-by-region');
    expect(fileNameFrom('', 'result')).toBe('result');
  });
});

describe('chart switch', () => {
  const bar: ChartSpec = {
    type: 'bar',
    title: 'Overdue by region',
    xAxisLabel: 'Region',
    yAxisLabel: 'Orders',
    categories: ['Permian', 'Bakken'],
    series: [{ label: 'Orders', data: [128, 64] }],
    layout: 'horizontal',
    alternatives: ['bar', 'line', 'pie'],
  };

  it('offers only the types the API listed', () => {
    expect(chartTypesOf(bar)).toEqual(['bar', 'line', 'pie']);
    expect(chartTypesOf({ ...bar, alternatives: undefined })).toEqual(['bar']);
    expect(chartTypesOf({ type: 'scatter', title: 't', points: [], alternatives: ['scatter'] })).toEqual(['scatter']);
  });

  it('converts bar to line and pie, and refuses a type not listed', () => {
    expect(convertChartSpec(bar, 'line')).toMatchObject({ type: 'line', categories: ['Permian', 'Bakken'], series: bar.series });
    expect(convertChartSpec(bar, 'pie')).toMatchObject({ type: 'pie', slices: [{ label: 'Permian', value: 128 }, { label: 'Bakken', value: 64 }] });
    expect(convertChartSpec(bar, 'scatter')).toBe(bar);
    const pie: ChartSpec = { type: 'pie', title: 'Share', slices: [{ label: 'A', value: 3 }], alternatives: ['bar', 'pie'] };
    expect(convertChartSpec(pie, 'bar')).toMatchObject({ type: 'bar', categories: ['A'], series: [{ data: [3] }] });
  });

  it('gives the chart data as a table', () => {
    expect(chartTable(bar)).toMatchObject({ header: ['Region', 'Orders'], rows: [['Permian', 128], ['Bakken', 64]] });
    expect(chartTable({ type: 'pie', title: 't', slices: [{ label: 'A', value: 1 }] })).toMatchObject({ header: ['Category', 'Value'], rows: [['A', 1]] });
  });
});
