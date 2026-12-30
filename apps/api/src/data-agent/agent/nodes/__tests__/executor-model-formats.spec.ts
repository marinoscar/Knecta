/**
 * NF.4 (#1488): the Executor gives a step's result columns the format the
 * semantic model states.
 */
import { createExecutorNode } from '../executor.node';
import { DataAgentStateType } from '../../state';
import { modelFormats } from '../../utils/model-formats';

const format = { kind: 'amount', decimals: 2, currency: 'USD' };

const model = {
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        {
          name: 'sales',
          source: 'db.public.sales',
          fields: [
            {
              name: 'net_amount',
              expression: { dialects: [{ dialect: 'ANSI_SQL', expression: 'net_amount' }] },
              custom_extensions: [{ vendor_name: 'COMMON', data: JSON.stringify({ knecta: { number_format: format } }) }],
            },
          ],
        },
      ],
    },
  ],
};

it('stores the format of the model on a sum of the field', async () => {
  const discovery = {
    validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: {} }),
    executeQuery: jest.fn().mockResolvedValueOnce({ data: { rowCount: 1, columns: ['total'], rows: [['12.5']], truncated: false }, timings: {} }),
  };
  const node = createExecutorNode(
    {}, {}, discovery as any, {} as any, 'conn-1', 'db', () => undefined, { trace: jest.fn() } as any,
    null, {}, null, false, 100, null, null, null, null,
    modelFormats(model, [{ key: 'a', connectionId: 'conn-1', databaseName: 'db' } as any]),
  );

  const out = await node({
    userQuestion: 'Total sales',
    databaseType: 'postgresql',
    plan: { complexity: 'simple', ambiguities: [], steps: [{ id: 1, description: 'Total', strategy: 'sql', dependsOn: [], datasets: ['sales'], expectedOutput: 'table' }] },
    joinPlan: null,
    querySpecs: [{ stepId: 1, description: 'Total', fullSql: 'SELECT SUM(net_amount) AS total FROM public.sales', expectedColumns: [], notes: '' }],
    toolCalls: [],
    tokensUsed: { prompt: 0, completion: 0, total: 0 },
  } as unknown as DataAgentStateType);

  expect(out.stepResults![0].columns![0].format).toEqual({ ...format, source: 'model' });
});
