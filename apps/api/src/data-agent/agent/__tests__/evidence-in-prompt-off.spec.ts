/**
 * DA4.4 (#337): with `dataAgent.evidence.inPrompt` off (the default) the
 * Explainer's data-answer prompt is byte-identical to before the evidence
 * receipt existed.
 *
 * The snapshot in `__snapshots__/evidence-in-prompt-off.spec.ts.snap` was
 * recorded on the code before DA4.4 (epic branch at DA4.3) and must not change.
 */
import { buildExplainerPrompt } from '../prompts/explainer.prompt';
import type { PlanArtifact, StepResult, VerificationReport } from '../types';

const PLAN: PlanArtifact = {
  complexity: 'simple',
  intent: 'Net revenue by region for 2024',
  metrics: ['net_revenue'],
  dimensions: ['region'],
  timeWindow: '2024',
  filters: ['order year is 2024'],
  grain: 'region',
  ambiguities: [{ question: 'Which date?', assumption: 'order date' }],
  acceptanceChecks: [],
  shouldClarify: false,
  clarificationQuestions: [],
  confidenceLevel: 'high',
  steps: [{ id: 1, description: 'Net revenue by region', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'table' }],
};

const STEPS: StepResult[] = [
  {
    stepId: 1,
    description: 'Net revenue by region',
    strategy: 'sql',
    sqlResult: { rowCount: 2, columns: ['region', 'net_revenue'], data: 'region | net_revenue\n--- | ---\nEast | 10\nWest | 20' },
    chartSpec: { type: 'bar', title: 'Net revenue by region', categories: ['East', 'West'], series: [{ label: 'net_revenue', data: [10, 20] }] },
  },
];

const REPORT: VerificationReport = {
  status: 'passed',
  passed: true,
  checks: [{ name: 'row_count', passed: true, message: 'Rows returned', outcome: 'ok', source: 'code' }],
  diagnosis: '',
  recommendedTarget: null,
};

describe('Explainer prompt with dataAgent.evidence.inPrompt off (DA4.4)', () => {
  it('is byte-identical to the prompt before the evidence receipt', () => {
    const prompt = buildExplainerPrompt(
      'What was net revenue by region in 2024?',
      PLAN,
      STEPS,
      REPORT,
      'User asked about orders before.',
      [{ key: 'currency', value: 'USD' }],
      false,
      ['Assumption: order date'],
    );
    expect(prompt).toMatchSnapshot();
  });

  it('is byte-identical without caveats, preferences or verification', () => {
    const prompt = buildExplainerPrompt('How many orders?', PLAN, STEPS, null, '', [], true, []);
    expect(prompt).toMatchSnapshot();
  });
});
