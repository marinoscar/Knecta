import { buildValuesSection, ValueContext } from '../values.prompt';
import { buildPlannerPrompt } from '../planner.prompt';
import { buildSqlBuilderPrompt } from '../sql-builder.prompt';
import type { SemanticContext } from '../metrics.prompt';

const values: ValueContext = {
  matches: [
    { phrase: 'california', dataset: 'customers', field: 'state', value: 'CA', matchType: 'exact' },
    { phrase: 'electronic', dataset: 'products', field: 'category', value: 'Electronics', matchType: 'prefix' },
  ],
  fieldValues: [
    { dataset: 'orders', field: 'status', values: ['open', 'shipped', 'O\'Hara "quoted"'], distinctCount: 3 },
    { dataset: 'products', field: 'tier', values: ['gold'], distinctCount: 1 },
  ],
};

describe('buildValuesSection', () => {
  it('lists matches and small-field values with the filter-literal rule', () => {
    const section = buildValuesSection(values);
    expect(section).toContain('## Column Values (from the value index)');
    expect(section).toContain('MUST be one of the values listed for it');
    expect(section).toContain('say so in your assumptions');
    expect(section).toContain('- "california" → customers.state = "CA" (exact)');
    expect(section).toContain('"Electronics" (prefix, check that this is what the user means)');
    expect(section).toContain('- orders.status: "open", "shipped", "O\'Hara \\"quoted\\""');
  });

  it('keeps only datasets in scope', () => {
    const section = buildValuesSection(values, ['orders', 'customers']);
    expect(section).toContain('orders.status');
    expect(section).toContain('customers.state');
    expect(section).not.toContain('products.');
  });

  it('is empty without values', () => {
    expect(buildValuesSection(null)).toBe('');
    expect(buildValuesSection({ matches: [], fieldValues: [] })).toBe('');
    expect(buildValuesSection(values, ['regions'])).toBe('');
  });
});

describe('Planner and SQL Builder prompts with values', () => {
  const details = [{ name: 'orders', description: 'Orders', source: 'db.public.orders', yaml: 'name: orders' }];
  const context: SemanticContext = { metrics: [], modelContext: null, values };
  const plan: any = { steps: [{ id: 1, description: 'x', strategy: 'sql', dependsOn: [], datasets: ['orders'], expectedOutput: 'y' }] };
  const joinPlan: any = { relevantDatasets: details, joinPaths: [], notes: '' };

  it('the planner prompt has every value; the SQL builder only those of its datasets', () => {
    const planner = buildPlannerPrompt('', ['orders'], details, [], 0, false, context, 'postgresql');
    expect(planner).toContain('customers.state = "CA"');
    expect(planner).toContain('orders.status');

    const sql = buildSqlBuilderPrompt(plan, joinPlan, 'postgresql', null, false, context);
    expect(sql).toContain('orders.status: "open"');
    expect(sql).not.toContain('customers.state');
  });

  it('prompts are unchanged when the context has no values', () => {
    const empty: SemanticContext = { metrics: [], modelContext: null };
    expect(buildSqlBuilderPrompt(plan, joinPlan, 'postgresql', null, false, empty)).toBe(
      buildSqlBuilderPrompt(plan, joinPlan, 'postgresql', null, false, null),
    );
  });
});
