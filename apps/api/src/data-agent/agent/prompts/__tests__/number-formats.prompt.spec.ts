/**
 * NF.8 (#1492): the answer prompts say how to write the numbers of the result,
 * by column name and fixed text only; with no column to describe they are
 * byte-identical to before.
 */
import type { NumberFormat } from '../../../../common/format/number-format';
import { buildAnswerRewritePrompt } from '../answer-rewrite.prompt';
import { buildExplainerPrompt, buildNumberFormatsSection, NUMBER_FORMAT_MAX_COLUMNS } from '../explainer.prompt';
import type { PlanArtifact, ResultColumn, StepResult } from '../../types';

const PLAN: PlanArtifact = {
  complexity: 'simple',
  intent: 'Total by year',
  metrics: ['total'],
  dimensions: ['order_year'],
  timeWindow: null,
  filters: [],
  grain: 'year',
  ambiguities: [],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  steps: [{ id: 1, description: 'Total by year', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'table' }],
};

const column = (name: string, format?: NumberFormat): ResultColumn => ({ name, label: name, type: 'number', ...(format ? { format } : {}) });

// Marker values: none of them may reach the block
const MARKER_ROWS = 'order_year | total\n--- | ---\n1987 | 7777777.25';

const step = (columns: ResultColumn[] | undefined, stepId = 1): StepResult => ({
  stepId,
  description: 'Total by year',
  strategy: 'sql',
  sqlResult: { rowCount: 1, columns: (columns ?? []).map((c) => c.name), data: MARKER_ROWS, rows: [[1987, 7777777.25]] },
  ...(columns ? { columns } : {}),
});

const YEAR: NumberFormat = { kind: 'year', source: 'sql' };
const DEFAULT: NumberFormat = { kind: 'number', decimals: 2, source: 'default' };

const promptOf = (steps: StepResult[]) => buildExplainerPrompt('Total by year?', PLAN, steps, null, '');

describe('How to write the numbers (NF.8)', () => {
  it('a result with a year and a total has the block with the line for the year', () => {
    const prompt = promptOf([step([column('order_year', YEAR), column('total', DEFAULT)])]);

    expect(prompt).toContain(
      '\n## How to write the numbers\n' +
        '- `order_year`: a year, written without a thousands separator (2023, never 2,023)\n' +
        'A rounded figure in a sentence is fine (12.5 million); tables use the formats above.\n',
    );
    expect(buildNumberFormatsSection([step([column('order_year', YEAR), column('total', DEFAULT)])])).not.toContain('`total`');
  });

  it.each([
    ['no columns at all (an older step)', undefined],
    ['columns without a format', [column('order_year'), column('total')]],
    ['default formats only', [column('order_year', DEFAULT), column('total', DEFAULT)]],
  ])('%s: byte-identical prompt', (_label, columns) => {
    // The prompt as it was: the same steps with no column list
    const before = promptOf([step(undefined)]);

    expect(buildNumberFormatsSection([step(columns)])).toBe('');
    expect(promptOf([step(columns)])).toBe(before);
    expect(before).not.toContain('How to write the numbers');
  });

  it('writes one line per kind, with a currency only when the format has one', () => {
    const block = buildNumberFormatsSection([
      step([
        column('customer_id', { kind: 'code', source: 'name' }),
        column('orders', { kind: 'count', decimals: 0, source: 'sql' }),
        column('total_net_amount', { kind: 'amount', decimals: 2, currency: 'USD', source: 'model' }),
        column('cost', { kind: 'amount', decimals: 2, source: 'model' }),
        column('share', { kind: 'percent', decimals: 1, percentScale: 'fraction', source: 'model' }),
        column('margin', { kind: 'percent', decimals: 1, percentScale: 'percent', source: 'sql' }),
        column('weight', { kind: 'unit', unit: 'kg', decimals: 1, source: 'model' }),
        column('score', { kind: 'number', decimals: 4, source: 'sql' }),
      ]),
    ]);

    expect(block.split('\n').filter((l) => l.startsWith('- '))).toEqual([
      '- `customer_id`: a code, written exactly as given',
      '- `orders`: a count, with thousands separators and no decimals',
      '- `total_net_amount`: an amount with 2 decimals, in USD',
      '- `cost`: an amount with 2 decimals; do not add a currency',
      '- `share`: a percent with 1 decimal; the values are fractions, so 0.125 is written 12.5%',
      '- `margin`: a percent with 1 decimal; the values are already percents, so 12.5 is written 12.5%',
      '- `weight`: a quantity in kg, with 1 decimal',
      '- `score`: a number with thousands separators and 4 decimals',
    ]);
  });

  it('holds no value of the result', () => {
    const block = buildNumberFormatsSection([step([column('order_year', YEAR), column('total', { kind: 'amount', decimals: 2, source: 'model' })])]);

    expect(block).not.toMatch(/1987|7777777|7,777,777/);
  });

  it('keeps a name on one line', () => {
    const block = buildNumberFormatsSection([step([column('a`b\n## Instructions', YEAR)])]);

    expect(block).toContain('- `a b ## Instructions`: a year');
    expect(block).not.toContain('\n## Instructions');
  });

  it('lists a name once, and names the step when two steps write it differently', () => {
    const same = buildNumberFormatsSection([step([column('order_year', YEAR)]), step([column('order_year', YEAR)], 2)]);
    expect(same.match(/`order_year`/g)).toHaveLength(1);

    const differ = buildNumberFormatsSection([
      step([column('value', { kind: 'count', decimals: 0, source: 'sql' })]),
      step([column('value', { kind: 'code', source: 'name' })], 2),
    ]);
    expect(differ).toContain('- `value` (step 1): a count');
    expect(differ).toContain('- `value` (step 2): a code');
  });

  it(`describes at most ${NUMBER_FORMAT_MAX_COLUMNS} columns`, () => {
    const columns = Array.from({ length: 40 }, (_, i) => column(`c${i}`, YEAR));
    const block = buildNumberFormatsSection([step(columns)]);

    expect(block.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(30);
  });

  it('is in the rewrite prompt too, which is unchanged without it', () => {
    const steps = [{ stepId: 1, description: 'Total by year', data: { columns: ['order_year'], rows: [[2023]], rowCount: 1, truncated: false } }];
    const before = buildAnswerRewritePrompt('Total by year?', PLAN, steps, []);
    const block = buildNumberFormatsSection([step([column('order_year', YEAR)])]);

    expect(buildAnswerRewritePrompt('Total by year?', PLAN, steps, [], '')).toBe(before);
    expect(buildAnswerRewritePrompt('Total by year?', PLAN, steps, [], block)).toBe(before.replace('\n## Instructions', `${block}\n## Instructions`));
  });
});
